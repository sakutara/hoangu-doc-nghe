import { describe, expect, it } from 'vitest';
import coreSource from '../extension/core.js?raw';
import JSZip from 'jszip';
import { expectValidEpub } from './epubValidate';

// core.js là classic script của Chrome extension → nạp bằng eval để gắn globalThis.HNCore.
// eslint-disable-next-line no-new-func
new Function(coreSource)();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const C = (globalThis as any).HNCore;
type Row = { title: string; pos: number | null; vol: string | null; v: number; key: string; at: string | null };

const HAN = '这是一段足够长的中文正文内容用来通过检测';
const doc = (html: string, title = '测试小说 - 第1章 开始 - 站点') => {
  const d = document.implementation.createHTMLDocument(title);
  d.body.innerHTML = html;
  return d;
};

describe('extension core', () => {
  it('trích chương: tiêu đề, đoạn, link 下一章 và link mục lục', () => {
    const d = doc(`<a href="/b/index.html">目录</a><h1>第1章 开始</h1><div id="content"><p>${HAN}一</p><p>${HAN}二<br/>${HAN}三</p><div class="ads">广告</div></div><a href="/b/2.html">下一章</a>`);
    const p = C.extractPage(d, 'https://x.test/b/1.html');
    expect(p.title).toBe('第1章 开始');
    expect(p.paragraphs).toHaveLength(3);
    expect(p.next).toBe('https://x.test/b/2.html');
    expect(C.findTocUrl(d, 'https://x.test/b/1.html')).toBe('https://x.test/b/index.html');
  });

  it('danh mục: lấy ảnh bìa + thể loại, EPUB ghi bìa và dc:subject', async () => {
    const d = doc('<div class="info">分类：玄幻</div>');
    d.head.innerHTML = '<meta property="og:image" content="/img/c.jpg"><meta property="og:novel:category" content="玄幻,修真">';
    const m = C.parseCatalogMeta(d, 'https://x.test/b/');
    expect(m.coverUrl).toBe('https://x.test/img/c.jpg');
    expect(m.genres).toEqual(['玄幻', '修真']);
    const fb = C.parseCatalogMeta(doc('<div class="book-img"><img src="c.png"></div><p>类型：都市</p>'), 'https://x.test/b/');
    expect(fb).toEqual({ coverUrl: 'https://x.test/b/c.png', genres: ['都市'], description: '' });
    const bytes = await C.buildEpub({ title: 'T', genres: m.genres, cover: { mime: 'image/png', data: new Uint8Array([1, 2, 3]) }, chapters: [{ url: 'https://x.test/1', title: '第1章', paragraphs: [HAN] }] });
    const opf = await (await JSZip.loadAsync(bytes)).file('OEBPS/content.opf')!.async('string');
    expect(opf).toContain('<dc:subject>玄幻</dc:subject><dc:subject>修真</dc:subject>');
    expect(opf).toContain('properties="cover-image"');
    expect((await C.parseEpub(bytes)).genres).toEqual(['玄幻', '修真']);
  });

  it('bỏ link 下一章 trỏ về mục lục / khác origin', () => {
    const toc = C.extractPage(doc(`<div id="content"><p>${HAN}</p></div><a href="/b/">下一章</a>`), 'https://x.test/b/9.html');
    expect(toc.next).toBeUndefined();
    const ext = C.extractPage(doc(`<div id="content"><p>${HAN}</p></div><a href="https://evil.test/2.html">下一章</a>`), 'https://x.test/b/9.html');
    expect(ext.next).toBeUndefined();
  });

  it('tự tải lại trang: lùi dần, giới hạn mỗi chương và mỗi lượt', () => {
    const R = C.RELOAD;
    const zero = () => 0;
    let job = { failUrl: null, failCount: 0, reloads: 0 };
    const d1 = C.reloadDecision(job, 'u1', zero);
    expect(d1).toMatchObject({ reload: true, delay: R.baseMs, failUrl: 'u1', failCount: 1, reloads: 1 });
    job = { ...job, ...d1 };
    const d2 = C.reloadDecision(job, 'u1', zero);
    expect(d2).toMatchObject({ reload: true, delay: R.baseMs * 2, failCount: 2, reloads: 2 });
    job = { ...job, ...d2, ...C.reloadDecision({ ...job, ...d2 }, 'u1', zero) };
    expect(C.reloadDecision(job, 'u1', zero)).toMatchObject({ reload: false, reason: 'chapter', tries: R.perChapter });
    // chương khác → đếm lại từ đầu
    expect(C.reloadDecision(job, 'u2', zero)).toMatchObject({ reload: true, delay: R.baseMs, failCount: 1, reloads: 4 });
    // trần cả lượt
    expect(C.reloadDecision({ failUrl: null, failCount: 0, reloads: R.perRun }, 'u3', zero)).toMatchObject({ reload: false, reason: 'run' });
    // thời gian chờ có trần + ngẫu nhiên
    const big = C.reloadDecision({ failUrl: 'u', failCount: 2, reloads: 0 }, 'u', () => 0.999);
    expect(big.delay).toBeLessThanOrEqual(R.maxMs + R.jitterMs);
    expect(big.delay).toBeGreaterThanOrEqual(R.baseMs * 4);
  });

  it('nhận diện tài liệu đang là trang chặn (không nhầm mục lục / chương có chữ captcha)', () => {
    expect(C.isBlockedDoc(doc('<form id="challenge-form"></form>', 'Just a moment...'), 'https://x.test/b/2.html')).toBe(true);
    expect(C.isBlockedDoc(doc(`<div id="content"><p>${HAN}</p></div><script>var captcha=1</script>`), 'https://x.test/b/2.html')).toBe(false);
    const links = Array.from({ length: 10 }, (_, i) => `<li><a href="/b/${i + 1}.html">第${i + 1}章 标题</a></li>`).join('');
    expect(C.isBlockedDoc(doc(`<ul>${links}</ul><script>captcha</script>`, '测试小说 目录'), 'https://x.test/b/')).toBe(false);
  });

  it('nhận diện trang challenge', () => {
    const p = C.extractPage(doc('<title>Just a moment...</title><form id="challenge-form"></form>', 'Just a moment...'), 'https://x.test/b/2.html');
    expect(p.challenge).toBe(true);
    expect(C.isChallengeHtml('<div class="cf-chl-x">')).toBe(true);
  });

  it('parseToc: theo mẫu 第N章, bỏ trùng; dự phòng theo nhóm link', () => {
    const items = Array.from({ length: 4 }, (_, i) => `<li><a href="/b/${i + 1}.html#x">第${i + 1}章 t</a></li>`).join('');
    const d = doc(`<a href="/">首页</a><ul>${items}<li><a href="/b/1.html">第1章 t</a></li></ul>`);
    const toc = C.parseToc(d, 'https://x.test/b/index.html');
    expect(toc.map((c: { url: string }) => c.url)).toEqual([1, 2, 3, 4].map((n) => `https://x.test/b/${n}.html`));
    const plain = Array.from({ length: 6 }, (_, i) => `<dd><a href="/b/p${i}.html">序章${i}</a></dd>`).join('');
    expect(C.parseToc(doc(`<a href="/">首页</a><dl>${plain}</dl>`), 'https://x.test/b/index.html')).toHaveLength(6);
    expect(C.parseToc(doc('<a href="/a">x</a>'), 'https://x.test/b/index.html')).toHaveLength(0);
  });

  it('trang mục lục “小说目录” có nhiều chữ Hán vẫn được nhận là mục lục', () => {
    const items = Array.from({ length: 12 }, (_, i) => `<dd><a href="/b/${i + 1}.html">第${i + 1}章 ${HAN}</a></dd>`).join('');
    const toc = doc(`<h2>小说目录</h2><a href="/b/">小说目录</a><div id="list"><dl>${items}</dl></div>`);
    expect(C.looksLikeToc(toc, 'https://x.test/b/index.html')).toBe(true);
    const chap = doc(`<a href="/b/index.html">小说目录</a><div id="content"><p>${HAN}${HAN}${HAN}${HAN}${HAN}${HAN}</p></div><a href="/b/2.html">下一章</a>`);
    expect(C.looksLikeToc(chap, 'https://x.test/b/1.html')).toBe(false);
    expect(C.findTocUrl(chap, 'https://x.test/b/1.html')).toBe('https://x.test/b/index.html');
  });

  it('tên sách / tên file', async () => {
    expect(C.guessBookTitle('书名 - 第1章 开始 - 站点', '第1章 开始')).toBe('书名');
    // trang mục lục: h1 = tên truyện, các phần còn lại là khẩu hiệu/tên site
    expect(C.guessBookTitle('太白金星有点烦 - 小说在线阅读 - 马伯庸 - 努努书坊', '')).toBe('太白金星有点烦');
    expect(C.guessBookTitle('太白金星有点烦 - 正文 第一章 by 马伯庸 - 努努书坊 - 小说在线阅读', '太白金星有点烦 正文 第一章')).toBe('太白金星有点烦');
    // hetushu: tiêu đề chứa hậu tố “最新章节” và tên tác giả (link /author/)
    const hd = new DOMParser().parseFromString('<html><body><a href="/author/x.html">唐家三少</a></body></html>', 'text/html');
    expect(C.guessBookTitle('斗罗大陆最新章节_斗罗大陆全文阅读_唐家三少_和图书', '', hd)).toBe('斗罗大陆');
    expect(C.guessBookTitle('唐家三少_斗罗大陆_和图书', '', hd)).toBe('斗罗大陆');
    // breadcrumb + alt bìa + h2 đối chiếu; “免费” không dính vào tên
    const bd = new DOMParser().parseFromString('<html><body><div class="crumb"><a>和图书</a> &gt; <a>小说</a> &gt; <a>玄幻小说</a> &gt; 雪鹰领主</div><div class="book_info"><img alt="雪鹰领主" src="x.jpg"><h2>雪鹰领主</h2><a href="/author/y.html">我吃西红柿</a></div></body></html>', 'text/html');
    expect(C.guessBookTitle('雪鹰领主免费_我吃西红柿_和图书', '', bd)).toBe('雪鹰领主');
    expect(C.guessBookTitle('雪鹰领主-免费小说-和图书', '', bd)).toBe('雪鹰领主');
    // hetushu: giới thiệu nằm trong .book_info
    const cd = new DOMParser().parseFromString('<html><body><div class="book_info"><img src="/c.jpg" alt="雪鹰领主"><h2>雪鹰领主</h2><p>作者：我吃西红柿</p><p>状态：完结</p><div class="intro">简介：一个少年在雪鹰领主的庇护下成长，踏上了通往强者之路的漫长旅途。</div></div></body></html>', 'text/html');
    const cm = C.parseCatalogMeta(cd, 'https://hetushu.com/book/1/index.html');
    expect(cm.description).toBe('一个少年在雪鹰领主的庇护下成长，踏上了通往强者之路的漫长旅途。');
    expect(cm.coverUrl).toBe('https://hetushu.com/c.jpg');
    const ep = await C.parseEpub(await C.buildEpub({ title: 'T', description: '简介内容很长很长很长很长', chapters: [{ url: 'u', title: 'c', paragraphs: ['x'] }] }));
    expect(ep.description).toBe('简介内容很长很长很长很长');
    expect(C.safeName('a/b:c')).toBe('a_b_c');
  });

  it('dọn nội dung: bỏ mọi khoảng trắng (trừ sau dấu ;) rồi mới dọn link / hetushu / .com', () => {
    expect(C.squeezeSpaces('他 走 了　过 去\n了')).toBe('他走了过去了');
    expect(C.squeezeSpaces('甲； 乙;  丙 丁')).toBe('甲； 乙; 丙丁');
    expect(C.squeezeSpaces('他说。 然后， 走 了. 好, 的\n行')).toBe('他说。 然后， 走了. 好, 的行');
    expect(C.cleanText('访问 www.hetushu.com 继续')).toBe('访问继续');
    expect(C.cleanText(`${HAN} https://www.hetushu.com/book/1.html 后`)).toBe(`${HAN}后`);
    expect(C.cleanText('h e t u s h u 书 x . c o m')).toBe('书x');
    expect(C.cleanText('访问 hetushu.com 。 继续')).toBe('访问。 继续');
    expect(C.cleanText('甲； hetushu乙')).toBe('甲； 乙');
    expect(C.cleanText('HeTuShu.COM')).toBe('');
  });

  it('watermark: dạng full-width / dấu • / https lẫn chữ, tên site chữ Hán, dòng đầu trang', () => {
    expect(C.cleanText('前文ｍ•ｈｅtｕshu.cｏm.cｏm后文')).toBe('前文后文');
    expect(C.cleanText('前文ｈｔtps://ｍ•ｈｅｔｕshｕ.ｃｏm.ｃｏｍ后文')).toBe('前文后文');
    expect(C.cleanText('前文m.ｈｅｔｕshｕ.cｏｍ•cｏm后文')).toBe('前文后文');
    expect(C.cleanText('老老和图书实实')).toBe('老老实实');
    expect(C.cleanText('他去了和图书馆')).toBe('他去了和图书馆');
    expect(C.cleanText('某某书名免费在线阅读 · 1/2451')).toBe('某某书名·1/2451');
    expect(C.cleanText('前文费在线阅读后文')).toBe('前文后文');
  });

  it('tiêu đề: bỏ 免费在线阅读 / watermark nhưng giữ khoảng trắng; áp dụng cho tiêu đề chương và mục lục', () => {
    expect(C.cleanTitle('第一章 山边小村 免费在线阅读')).toBe('第一章 山边小村');
    expect(C.cleanTitle('书名免费在线阅读 · 1/2451')).toBe('书名 · 1/2451');
    expect(C.cleanTitle('第二章ｍ•ｈｅtｕshu.cｏm.cｏm 开始')).toBe('第二章 开始');
    const d = doc('<h1>第一章 山边小村免费在线阅读</h1><div id="content"><p>' + HAN + '</p></div>');
    expect(C.extractPage(d, 'http://s/1.html').title).toBe('第一章 山边小村');
    const toc = doc('<a href="/b/1.html">第1章 开始免费在线阅读</a><a href="/b/2.html">第2章 继续</a><a href="/b/3.html">第3章 三</a>');
    expect(C.parseToc(toc, 'http://s/b/index.html').map((c: { title: string }) => c.title)).toEqual(['第1章 开始', '第2章 继续', '第3章 三']);
  });

  it('bỏ đoạn lặp dài trong cùng chương, giữ đoạn ngắn lặp', () => {
    const a = `${HAN}甲`;
    const out = C.dedupeBlocks([{ tag: 'p', text: a }, { tag: 'p', text: '……' }, { tag: 'p', text: a }, { tag: 'p', text: '……' }, { tag: 'h2', text: a }]);
    expect(out.map((b: { text: string }) => b.text)).toEqual([a, '……', '……', a]);
  });

  it('trích chương áp dụng quy trình dọn; bỏ đoạn chỉ chứa link', () => {
    const d = doc(`<h1>第1章 开始</h1><div id="content"><p>${HAN} 一 https://www.hetushu.com/</p><p>https://www.hetushu.com/</p><p>www. hetushu .com</p></div>`);
    const p = C.extractPage(d, 'http://s/1.html');
    expect(p.paragraphs).toEqual([`${HAN}一`]);
  });

  it('bỏ thẻ p ẩn; nhận diện trang cần script (meta chứa khóa base64); chữ ký nội dung đổi khi script sắp lại', () => {
    const d = doc(`<meta name="k" content="QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9w"><div id="content"><p>${HAN}一</p><p style="display:none">${HAN}rác</p><p hidden>${HAN}ẩn</p><p>${HAN}二</p></div>`);
    expect(C.needsScripts(d)).toBe(true);
    expect(C.extractPage(d, 'http://s/1.html').paragraphs).toEqual([`${HAN}一`, `${HAN}二`]);
    const before = C.contentSignature(d);
    const c = d.querySelector('#content')!;
    c.insertBefore(c.lastElementChild!, c.firstElementChild);
    expect(C.contentSignature(d)).not.toBe(before);
    expect(C.needsScripts(doc('<div id="content"></div>'))).toBe(false);
    const j = doc('<div id="content"></div>');
    j.body.setAttribute('data-randomtype', 'substep');
    expect(C.needsScripts(j)).toBe(true);
  });

  it('hetushu: sắp lại thẻ theo khóa base64 (như section.js) và lấy nguồn khóa', () => {
    const d = doc('<div id="content"><div class="mask mask2"></div><h2>第一季</h2><h2 class="h2">第一节</h2>' + [0, 1, 2, 3, 4, 5, 6].map((i) => `<div>${HAN}${i}</div>`).join('') + '</div>');
    d.body.setAttribute('data-randomtype', 'substep');
    d.body.setAttribute('data-doctype', 'json');
    expect(C.scrambleKeySource(d, 'https://www.hetushu.com/book/93/69188.html')).toEqual({ url: 'https://www.hetushu.com/book/93/r69188.json' });
    expect(C.descramble(d, btoa('5X%6X%0X%1X%2X%3X%4'))).toBe(true);
    expect(C.extractPage(d, 'http://s/1.html').paragraphs.filter((t: string) => t.startsWith(HAN)).map((t: string) => t.slice(-1))).toEqual(['2', '3', '4', '5', '6', '0', '1']);
    expect(C.descramble(doc('<div id="content"><h2>t</h2><div>x</div></div>'), btoa('1X%2'))).toBe(false);
  });

  it('hetushu: thẻ inline nhiễu (dfn/samp/bdo/q/u), 和*图*书, tiêu đề từ #ctitle bỏ h2 lặp', () => {
    const d = doc(`<div id="ctitle"><div class="title">第一季 第一节  以卡为生</div></div><div id="content"><div class="mask mask2"></div><h2>第一季</h2><h2 class="h2">第一节  以卡为生</h2><div>${HAN}蹲<dfn>和图书</dfn>下<samp>和*图*书</samp>去<bdo>wｗw•ｈｅｔusｈu•com•cｏｍ</bdo>来<q>https://www.hetushu.com.com</q>了<u>和-图-书</u>。</div></div>`);
    const p = C.extractPage(d, 'http://s/1.html');
    expect(p.title).toBe('第一季 第一节 以卡为生');
    expect(p.paragraphs).toEqual([`${HAN}蹲下去来了。`]);
    expect(C.cleanText('前和*图*书后')).toBe('前后');
    expect(C.cleanText('笑咪|咪地看着 a|b')).toBe('笑咪咪地看着a|b');
  });

  it('EPUB: xuất (có bìa, URL gốc) → nhập lại đúng thứ tự, tiêu đề, khối, bìa', async () => {
    const cover = { mime: 'image/png', data: new Uint8Array([137, 80, 78, 71, 1, 2, 3]) };
    const bytes = await C.buildEpub({
      title: '书 & <名>', bookKey: 'https://x.test/b/', cover,
      chapters: [
        { url: 'https://x.test/b/1.html', title: '第1章 开始', blocks: [{ tag: 'h2', text: '小节' }, { tag: 'p', text: HAN }] },
        { url: 'https://x.test/b/2.html', title: '第2章', paragraphs: [`${HAN}二`, '二 hetushu.com 三'] },
      ],
    });
    const back = await C.parseEpub(bytes);
    expect(back.title).toBe('书 & <名>');
    expect(back.cover.mime).toBe('image/png');
    expect([...back.cover.data]).toEqual([...cover.data]);
    expect(back.chapters.map((c: { url: string; title: string }) => [c.url, c.title])).toEqual([['https://x.test/b/1.html', '第1章 开始'], ['https://x.test/b/2.html', '第2章']]);
    expect(back.chapters[0].blocks).toEqual([{ tag: 'h2', text: '小节' }, { tag: 'p', text: HAN }]);
    expect(back.chapters[1].paragraphs).toEqual([`${HAN}二`, '二三']);
  });

  it('EPUB: content.opf dùng namespace OPF 2007 (Calibre không báo Spineless)', async () => {
    const bytes = await C.buildEpub({ title: 'T', chapters: [{ url: 'u', title: 'C', paragraphs: ['x'] }] });
    const opf = await (await expectValidEpub(bytes)).file('OEBPS/content.opf')!.async('string');
    expect(opf).toContain('<package xmlns="http://www.idpf.org/2007/opf"');
    expect(opf).not.toContain('idpf.org/2005/opf');
    const cover = { mime: 'image/png', data: new Uint8Array([137, 80, 78, 71]) };
    await expectValidEpub(await C.buildEpub({ title: 'T', cover, chapters: [{ url: 'u', title: 'Q', vol: '第一卷', paragraphs: ['x'] }] }));
  });

  it('EPUB: không có chương nào → báo lỗi thay vì xuất EPUB spine rỗng', async () => {
    await expect(C.buildEpub({ title: 'T', chapters: [] })).rejects.toThrow('Không có chương nào');
    await expect(C.buildEpub({ title: 'T' })).rejects.toThrow('Không có chương nào');
  });

  it('EPUB: đọc được file cũ mang namespace OPF 2005 (do bản trước/package_epub.py tạo)', async () => {
    const z = new JSZip();
    z.file('mimetype', 'application/epub+zip');
    z.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
    z.file('OEBPS/content.opf', '<package xmlns="http://www.idpf.org/2005/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>旧书</dc:title></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>');
    z.file('OEBPS/c1.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>第一章</h1><p>${HAN}</p></body></html>`);
    const back = await C.parseEpub(new Uint8Array(await z.generateAsync({ type: 'uint8array' })));
    expect(back.title).toBe('旧书');
    expect(back.chapters).toHaveLength(1);
    expect(back.chapters[0].paragraphs).toEqual([HAN]);
  });

  it('EPUB: mục lục 2 tầng Quyển → Chương, playOrder tăng dần', async () => {
    const bytes = await C.buildEpub({
      title: 'T',
      chapters: [
        { url: 'u1', title: '第一章 山边小村', vol: '第一卷 七玄门风云', paragraphs: ['甲'] },
        { url: 'u2', title: '第一卷 七玄门风云 第二章 三叔', paragraphs: ['乙'] },
        { url: 'u3', title: '第二卷 神手谷 第三章 新', paragraphs: ['丙'] },
        { url: 'u4', title: '番外', paragraphs: ['丁'] },
      ],
    });
    const z = await JSZip.loadAsync(bytes);
    const nav = await z.file('OEBPS/nav.xhtml')!.async('string');
    expect(nav).toContain('<li><a href="ch0001.xhtml">第一卷 七玄门风云</a><ol><li><a href="ch0001.xhtml">第一章 山边小村</a></li><li><a href="ch0002.xhtml">第二章 三叔</a></li></ol></li>');
    expect(nav).toContain('<a href="ch0003.xhtml">第二卷 神手谷</a><ol><li><a href="ch0003.xhtml">第三章 新</a></li></ol>');
    expect(nav).toContain('<li><a href="ch0004.xhtml">番外</a></li>');
    const ncx = await z.file('OEBPS/toc.ncx')!.async('string');
    expect([...ncx.matchAll(/playOrder="(\d+)"/g)].map((m) => +m[1])).toEqual([1, 2, 3, 4, 5, 6]);
    expect(ncx.indexOf('第一卷')).toBeLessThan(ncx.indexOf('第一章'));
  });

  it('parseToc: gán quyển theo tiêu đề dt đứng trước', () => {
    const d = new DOMParser().parseFromString('<dl><dt>第一卷 七玄门风云</dt><dd><a href="/b/1.html">第一章 山边小村</a></dd><dd><a href="/b/2.html">第二章 三叔</a></dd><dt>第二卷 神手谷</dt><dd><a href="/b/3.html">第三章 新</a></dd></dl>', 'text/html');
    expect(C.parseToc(d, 'https://x.test/b/').map((c: { vol: string }) => c.vol)).toEqual(['第一卷 七玄门风云', '第一卷 七玄门风云', '第二卷 神手谷']);
  });

  const dir99 = `<dl id="dir"><dt>第一章 领导都想用自己熟悉的人</dt><dd><a href="/book/5048/1.htm">祝焱走了，谁来当县委书记</a></dd><dd><a href="/book/5048/2.htm">尘埃落定</a></dd><dt>第二章 没有闲职</dt>${
    Array.from({ length: 8 }, (_, i) => `<dd><a href="/book/5048/${i + 3}.htm">${i === 3 ? '第八章 招待省委书记夫人' : i === 4 ? '第九章 县长侄子' : i === 5 ? '第十章 让领导' : `普通${i}`}</a></dd>`).join('')}</dl>`;

  it('parseToc: tên chương trơn, chỉ vài chương khớp 第N章 → vẫn lấy đủ nhóm dd (99csw)', () => {
    const toc = C.parseToc(doc(`<div class="nav"><a href="/book/5048/1.htm">点击阅读</a></div>${dir99}`), 'https://www.99csw.com/book/5048/index.htm');
    expect(toc).toHaveLength(10);
    expect(toc[0]).toMatchObject({ title: '祝焱走了，谁来当县委书记', vol: '第一章 领导都想用自己熟悉的人' });
    expect(toc[9].vol).toBe('第二章 没有闲职');
  });

  it('parsePastedToc: HTML giữ link, văn bản trần theo dòng, bỏ link khác site', () => {
    const base = 'https://www.99csw.com/book/5048/index.htm';
    expect(C.parsePastedToc(dir99, '', base)).toHaveLength(10);
    const txt = ['祝焱走了 https://www.99csw.com/book/5048/1.htm', '/book/5048/2.htm 尘埃落定', '第三章', 'https://www.99csw.com/book/5048/3.htm', 'x https://other.test/a.htm', '没有链接的行'].join('\n');
    expect(C.parsePastedToc('', txt, base).map((c: { title: string; url: string }) => [c.title, c.url])).toEqual([
      ['祝焱走了', 'https://www.99csw.com/book/5048/1.htm'], ['尘埃落定', 'https://www.99csw.com/book/5048/2.htm'], ['第三章', 'https://www.99csw.com/book/5048/3.htm'],
    ]);
    expect(C.parsePastedToc('<a href="/book/5048/9.htm">甲</a>', '', base)).toEqual([{ title: '甲', url: 'https://www.99csw.com/book/5048/9.htm' }]);
  });

  it('EPUB: đọc file nén deflate từ trình tạo khác, không có URL gốc, bỏ qua nav', async () => {
    const z = new JSZip();
    z.file('mimetype', 'application/epub+zip');
    z.file('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
    z.file('OPS/book.opf', '<package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>外书</dc:title></metadata><manifest><item id="n" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="a" href="t/a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="n"/><itemref idref="a"/></spine></package>');
    z.file('OPS/nav.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><body><nav><ol><li>x</li></ol></nav></body></html>');
    z.file('OPS/t/a.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title></head><body><h2>第一章</h2><p>${HAN} 甲</p><p>乙<br/>丙</p></body></html>`);
    const bytes = new Uint8Array(await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    const back = await C.parseEpub(bytes);
    expect(back.title).toBe('外书');
    expect(back.cover).toBeNull();
    expect(back.chapters).toHaveLength(1);
    expect(back.chapters[0]).toMatchObject({ url: '', title: '第一章', paragraphs: [`${HAN}甲`, '乙', '丙'] });
    await expect(C.parseEpub(new Uint8Array([1, 2, 3]))).rejects.toThrow('ZIP');
  });

  it('EPUB xuất ra được nén: mimetype không nén ở đầu file, nhỏ hơn bản không nén, nhập lại nguyên vẹn', async () => {
    const para = '韩立睁开双眼，看着四周陌生的山村，心中暗自盘算着下一步该怎么走。'.repeat(20);
    const chapters = Array.from({ length: 30 }, (_, i) => ({ url: `u${i}`, title: `第${i + 1}章`, paragraphs: [para, `${para}${i}`] }));
    const cover = { mime: 'image/png', data: new Uint8Array(200).map((_, i) => i) };
    const bytes = await C.buildEpub({ title: 'T', cover, chapters });
    const raw = chapters.reduce((n, c) => n + c.paragraphs.join('').length * 3, 0);
    expect(bytes.length).toBeLessThan(raw / 3);
    expect(new TextDecoder().decode(bytes.subarray(30, 38))).toBe('mimetype'); // mimetype đầu tiên
    expect(new TextDecoder().decode(bytes.subarray(38, 58))).toBe('application/epub+zip'); // và không nén
    const zip = await JSZip.loadAsync(bytes);
    expect(await zip.file('OEBPS/ch0030.xhtml')!.async('string')).toContain('第30章');
    const back = await C.parseEpub(bytes);
    expect(back.chapters).toHaveLength(30);
    expect(back.chapters[29].paragraphs).toEqual([para, `${para}29`]);
    expect([...back.cover.data]).toEqual([...cover.data]);
  });

  it('EPUB xuất ra mở được bằng trình đọc ZIP chuẩn (mimetype đứng đầu)', async () => {
    const bytes = await C.buildEpub({ title: 'T', chapters: [{ url: 'u', title: 'C', paragraphs: ['x'] }] });
    const zip = await JSZip.loadAsync(bytes);
    expect(Object.keys(zip.files)[0]).toBe('mimetype');
    expect(await zip.file('mimetype')!.async('string')).toBe('application/epub+zip');
    expect(await zip.file('OEBPS/ch0001.xhtml')!.async('string')).toContain('data-hn-url="u"');
  });

  it('reloadUrl: bỏ hash và param __cf_chl_*, giữ param khác; URL không hợp lệ → null', () => {
    expect(C.reloadUrl('https://www.hetushu.com/book/1/2.html?__cf_chl_tk=abc&__cf_chl_rt_tk=x#top')).toBe('https://www.hetushu.com/book/1/2.html');
    expect(C.reloadUrl('https://x.test/a?p=2&__cf_chl_f_tk=z&q=3')).toBe('https://x.test/a?p=2&q=3');
    expect(C.reloadUrl('https://x.test/b/1.html')).toBe('https://x.test/b/1.html');
    expect(C.reloadUrl('chrome://extensions')).toBeNull();
    expect(C.reloadUrl('not a url')).toBeNull();
  });
});

describe('quản lý kho (ADR-012)', () => {
  const B = 'https://x.test/b';

  it('chapterBodyKey: ưu tiên c.k; bản cũ theo số n; còn lại theo URL', () => {
    expect(C.chapterBodyKey('B', { k: 'hn:body:B#abc', n: 3 }, `${B}/1.html`)).toBe('hn:body:B#abc');
    expect(C.chapterBodyKey('B', { n: 3 }, `${B}/1.html`)).toBe('hn:body:B#3');
    expect(C.chapterBodyKey('B', { n: 0 }, `${B}/1.html`)).toBe('hn:body:B#0');
    expect(C.chapterBodyKey('B', {}, `${B}/1.html`)).toBe(`hn:body:B@${B}/1.html`);
    expect(C.chapterBodyKey('B', null, `${B}/1.html`)).toBe(`hn:body:B@${B}/1.html`);
  });

  it('orderChapters: theo mục lục (1-based), gán vol, chương ngoài mục lục xếp sau theo thời điểm lưu', () => {
    const toc = [{ url: `${B}/1.html`, vol: 'Quyển 1' }, { url: `${B}/2.html` }, { url: `${B}/3.html`, vol: 'Quyển 2' }];
    const chap = {
      [`${B}/3.html`]: { t: 'Chương 3', at: '2026-01-03T00:00:00Z', k: 'hn:body:B#k3' },
      [`${B}/1.html#frag`]: { t: 'Chương 1', at: '2026-01-05T00:00:00Z' }, // hash bị bỏ khi khớp mục lục
      [`${B}/9.html`]: { t: 'Ngoài sau', at: '2026-02-01T00:00:00Z' },
      [`${B}/8.html`]: { at: '2026-01-15T00:00:00Z' }, // không có tiêu đề → dùng URL
    };
    const rows = C.orderChapters('B', chap, toc);
    expect(rows.map((r: Row) => r.title)).toEqual(['Chương 1', 'Chương 3', `${B}/8.html`, 'Ngoài sau']);
    expect(rows.map((r: Row) => r.pos)).toEqual([1, 3, null, null]);
    expect(rows.map((r: Row) => r.vol)).toEqual(['Quyển 1', 'Quyển 2', null, null]);
    expect(rows[0].key).toBe(`hn:body:B@${B}/1.html#frag`);
    expect(rows[1].key).toBe('hn:body:B#k3');
    expect(rows[2].v).toBe(0);
    expect(rows[2].at).toBe('2026-01-15T00:00:00Z');
  });

  it('orderChapters: không có mục lục → mọi chương xếp theo thời điểm lưu', () => {
    const rows = C.orderChapters('B', { [`${B}/b`]: { t: 'B', at: '2026-03-01' }, [`${B}/a`]: { t: 'A', at: '2026-02-01' } }, undefined);
    expect(rows.map((r: Row) => r.title)).toEqual(['A', 'B']);
    expect(rows.every((r: Row) => r.pos === null && r.vol === null)).toBe(true);
  });

  it('sortChapters: quyển trước chương sau, số Hán, chương không số đi theo chương trước', () => {
    const mk = (title: string, vol?: string) => ({ title, url: title + (vol || ''), ...(vol ? { vol } : {}) });
    const toc = [mk('第二章 b', '第二卷'), mk('第十章 j', '第一卷'), mk('第一章 a', '第二卷'), mk('第二章 b', '第一卷'), mk('第一百零一章 z', '第一卷'), mk('第一章 a', '第一卷')];
    const r = C.sortChapters(toc);
    expect(r.list.map((c: { vol?: string; title: string }) => `${c.vol} ${c.title}`)).toEqual(['第一卷 第一章 a', '第一卷 第二章 b', '第一卷 第十章 j', '第一卷 第一百零一章 z', '第二卷 第一章 a', '第二卷 第二章 b']);
    // quyển nằm trong tiêu đề
    expect(C.sortChapters([mk('第2卷 x 第1章 c'), mk('第1卷 y 第2章 b'), mk('第1卷 y 第1章 a')]).list.map((c: { title: string }) => c.title.slice(-1))).toEqual(['a', 'b', 'c']);
    // 序章 lên đầu, 后记 xuống cuối, chương không số bám theo chương trước
    expect(C.sortChapters([mk('后记'), mk('第2章'), mk('第1章'), mk('请假条'), mk('序章')]).list.map((c: { title: string }) => c.title)).toEqual(['序章', '第1章', '请假条', '第2章', '后记']);
    expect(C.sortChapters([mk('10. x'), mk('9. y')]).list.map((c: { title: string }) => c.title)).toEqual(['9. y', '10. x']);
    expect(C.sortChapters([mk('第1章'), mk('第1章 ')]).duplicates).toBe(1);
    expect(C.parseCnNumber('两千零五')).toBe(2005);
    expect(C.parseCnNumber('十二')).toBe(12);
    // hoàn tác: đúng thứ tự cũ, chương thêm sau nằm cuối
    const added = mk('第99章');
    expect(C.restoreOrder([...r.list, added], toc.map((c) => c.url))).toEqual([...toc, added]);
  });

  it('batchFor: mặc định 30, uukanshu.cc = 2, người dùng đã lưu được ưu tiên, giới hạn 1–50', () => {
    expect(C.BATCH_DEFAULT).toBe(30);
    expect(C.batchFor('https://hetushu.com', {})).toBe(30);
    expect(C.batchFor('https://uukanshu.cc', {})).toBe(2);
    expect(C.batchFor('https://www.uukanshu.cc', {})).toBe(2);
    expect(C.batchFor('https://uukanshu.cc', { 'https://uukanshu.cc': 7 })).toBe(7);
    expect(C.batchFor('https://hetushu.com', { 'https://uukanshu.cc': 7 })).toBe(30);
    expect(C.clampBatch(0)).toBe(30);
    expect(C.clampBatch(999)).toBe(C.BATCH_MAX);
    expect(C.clampBatch('abc')).toBe(30);
  });

  it('ixdzs8: nhận mã truyện và dựng mục lục từ API theo ordernum, không theo thứ tự mảng', () => {
    expect(C.ixdzsBookId('https://ixdzs8.com/read/619456/')).toBe('619456');
    expect(C.ixdzsBookId('https://ixdzs8.com/read/619456/p509.html')).toBe('619456');
    expect(C.ixdzsBookId('https://ixdzs8.com/read/619456/p509.html?x=1#a')).toBe('619456');
    expect(C.ixdzsBookId('https://ixdzs8.com/sort/12/')).toBeNull();
    expect(C.ixdzsBookId('https://x.test/read/619456/')).toBeNull();
    const json = { rs: 200, data: [
      { ctype: '0', ordernum: '3', title: '第3章 丙' }, { ctype: '0', ordernum: '1', title: '第1章 甲' },
      { ctype: '0', ordernum: '10', title: '第10章 癸' }, { ctype: '0', ordernum: '2', title: '第2章 乙' },
      { ctype: '0', ordernum: '2', title: '第2章 乙（重复）' }, { ctype: '0', ordernum: 'x', title: '坏' }, { ctype: '0', ordernum: '4', title: '' },
    ] };
    const toc = C.parseIxdzsToc(json, '619456', 'https://ixdzs8.com');
    expect(toc.map((c: { title: string }) => c.title)).toEqual(['第1章 甲', '第2章 乙', '第3章 丙', '第10章 癸']);
    expect(toc[3].url).toBe('https://ixdzs8.com/read/619456/p10.html');
    expect(C.parseIxdzsToc(null, '1', 'https://ixdzs8.com')).toEqual([]);
  });

  it('kanunu8 mục lục dạng bảng: chỉ lấy chương của truyện, giữ quyển, không lấy menu', () => {
    const nav = Array.from({ length: 16 }, (_, i) => `<li><a href="/files/${i + 1}.html">分类${i}</a></li>`).join('');
    const row = (ids: number[], names: string[]) => `<tr>${ids.map((id, i) => `<td><a href="${id}.html">${names[i]}</a></td>`).join('')}</tr>`;
    const d = doc(`<ul>${nav}</ul><a href="/book3/7087/index.html">亵渎</a><table><tr><td colspan="4"><strong>卷一</strong></td></tr>${row([1, 2, 3, 4], ['序章 相约', '章一 断肠', '章二 逆缘', '章三 道途'])}<tr><td colspan="4"><strong>卷二</strong></td></tr>${row([5, 6], ['章一 知返　上', '章一 知返（中）'])}</table>`);
    const toc = C.parseToc(d, 'https://www.kanunu8.com/book3/7086/index.html');
    expect(toc.map((c: { title: string }) => c.title.replace(/\s+/g, ' '))).toEqual(['序章 相约', '章一 断肠', '章二 逆缘', '章三 道途', '章一 知返 上', '章一 知返（中）']);
    expect(toc.map((c: { vol: string }) => c.vol)).toEqual(['卷一', '卷一', '卷一', '卷一', '卷二', '卷二']);
    const sorted = C.sortChapters([...toc].reverse());
    expect(sorted.list.map((c: { url: string }) => c.url)).toEqual(toc.map((c: { url: string }) => c.url));
    expect(sorted.duplicates).toBe(0);
    const sub = doc(`<a href="/files/7.html">港台</a>${[1, 2, 3].map((i) => `<a href="2574/${i}.html">第0${i}回</a>`).join('')}`);
    expect(C.parseToc(sub, 'https://www.kanunu8.com/files/old/2011/2574.html')).toHaveLength(3);
  });

  it('truyện ngắn kanunu8: tên từ breadcrumb, tác giả, nội dung, EPUB 1 chương', async () => {
    const nav = Array.from({ length: 12 }, (_, i) => `<a href="/files/${i}.html">分类${i}</a>`).join('');
    const d = doc(`<div><div class="nav">${nav}</div></div><div class="path"><div class="crumb"><a href="/">努努书坊</a> &gt; <a href="./index.html">某某中篇作品</a> &gt;  诺亚的烦恼</div></div><div class="content"><h1>某某中篇作品  诺亚的烦恼</h1><div class="neirong" id="neirong"><p>&nbsp;&nbsp;${HAN}一<br /><br />&nbsp;&nbsp;${HAN}二</p></div></div><a href="114120.html">下一章</a>`, '某某中篇作品 -  诺亚的烦恼 by 马伯庸 - 努努书坊 - 小说在线阅读');
    const url = 'https://www.kanunu8.com/book3/6489/114119.html';
    const st = C.shortStory(d, url);
    expect(st).toMatchObject({ title: '诺亚的烦恼', author: '马伯庸', url });
    expect(st.paragraphs).toEqual([`${HAN}一`, `${HAN}二`]);
    expect(C.shortStory(d, 'https://www.kanunu8.com/book3/6489/index.html')).toBeNull();
    expect(C.shortStory(d, 'https://x.test/book3/6489/114119.html')).toBeNull();
    const bytes = await C.buildEpub({ title: st.title, author: st.author, bookKey: st.url, chapters: [st] });
    await expectValidEpub(bytes);
    const opf = await (await JSZip.loadAsync(bytes)).file('OEBPS/content.opf')!.async('string');
    expect(opf).toContain('<dc:creator>马伯庸</dc:creator>');
    expect((await C.parseEpub(bytes)).chapters).toHaveLength(1);
  });

  it('kanunu8: mục lục lấy từ .mulu-list, không lẫn menu', () => {
    const nav = Array.from({ length: 12 }, (_, i) => `<a href="/files/${i}.html">分类${i}</a>`).join('');
    const d = doc(`<div><div>${nav}</div></div><div class="mulu-list"><ul><li><a href="1.html">甲</a></li><li><a href="2.html">乙</a></li></ul></div>`);
    expect(C.parseToc(d, 'https://www.kanunu8.com/book3/6489/index.html').map((c: { title: string }) => c.title)).toEqual(['甲', '乙']);
  });

  it('decodeHtml: theo charset của header hoặc thẻ meta (GBK)', () => {
    const gbk = new Uint8Array([...new TextEncoder().encode('<meta charset="gbk">'), 0xd6, 0xd0, 0xce, 0xc4]);
    expect(C.decodeHtml(gbk.buffer, 'text/html')).toContain('中文');
    expect(C.decodeHtml(new TextEncoder().encode('中文').buffer, 'text/html; charset=utf-8')).toBe('中文');
  });

  it('bookStorageKeys: gồm meta, mục lục, bìa, bộ đệm và mọi key nội dung chương', () => {
    expect(C.bookStorageKeys('B', {
      [`${B}/1.html`]: { n: 1 },
      [`${B}/2.html`]: { k: 'hn:body:B#x' },
    })).toEqual([
      'hn:book:B', 'hn:chap:B', 'hn:toc:B', 'hn:buf:B', 'hn:cover:B', 'hn:tocUndo:B',
      'hn:body:B#1', 'hn:body:B#x',
    ]);
    expect(C.bookStorageKeys('B', null)).toEqual(['hn:book:B', 'hn:chap:B', 'hn:toc:B', 'hn:buf:B', 'hn:cover:B', 'hn:tocUndo:B']);
  });

  it('pruneIndex: chỉ bỏ URL trỏ về đúng truyện; có danh sách URL thì chỉ bỏ những URL đó; không sửa bản gốc', () => {
    const idx = { 'u1': 'B', 'u2': 'B', 'u3': 'C' };
    const snapshot = { ...idx };
    expect(C.pruneIndex(idx, 'B')).toEqual({ u3: 'C' });
    expect(C.pruneIndex(idx, 'B', ['u1'])).toEqual({ u2: 'B', u3: 'C' });
    expect(C.pruneIndex(idx, 'B', ['u3'])).toEqual({ u1: 'B', u2: 'B', u3: 'C' }); // u3 thuộc truyện khác
    expect(idx).toEqual(snapshot);
    expect(C.pruneIndex(null, 'B')).toEqual({});
  });

  it('orphanBodyKeys: chỉ trả key hn:body:* không thuộc chương nào của bất kỳ truyện nào', () => {
    const allKeys = ['hn:body:B#1', 'hn:body:B#2', 'hn:body:C@https://c.test/1', 'hn:body:D#9', 'hn:book:B', 'hn:idx'];
    const books = { B: { [`${B}/1.html`]: { n: 1 } }, C: { 'https://c.test/1': {} } };
    expect(C.orphanBodyKeys(allKeys, books)).toEqual(['hn:body:B#2', 'hn:body:D#9']);
    expect(C.orphanBodyKeys(allKeys, {})).toEqual(['hn:body:B#1', 'hn:body:B#2', 'hn:body:C@https://c.test/1', 'hn:body:D#9']);
    expect(C.orphanBodyKeys(undefined, undefined)).toEqual([]);
  });

  it('fmtBytes: 0 B, byte lẻ, KB một chữ số thập phân, MB làm tròn', () => {
    expect(C.fmtBytes(0)).toBe('0 B');
    expect(C.fmtBytes(-5)).toBe('0 B');
    expect(C.fmtBytes(undefined)).toBe('0 B');
    expect(C.fmtBytes(512)).toBe('512 B');
    expect(C.fmtBytes(1536)).toBe('1.5 KB');
    expect(C.fmtBytes(10 * 1024 * 1024)).toBe('10 MB');
    expect(C.fmtBytes(10.5 * 1024 * 1024)).toBe('11 MB');
  });

  it('52shuku: trang truyện có mục lục “第N页”, tên truyện cắt từ h1, bỏ quảng cáo cuối trang', () => {
    const links = Array.from({ length: 6 }, (_, i) => `<li class="mulu"><a href="https://www.52shuku.net/k/17_b/bjUdp_${i + 2}.html">第${i + 1}页</a></li>`).join('');
    const intro = `<link rel="canonical" href="https://www.52shuku.net/k/17_b/bjUdp.html"><h1 class="article-title">猎罪神探_道门老九【完结】</h1><article class="article-content"><p>小说简介：</p><p>${HAN}${HAN}${HAN}</p><ul class="list">${links}</ul></article>`;
    const d = doc(intro, '猎罪神探_道门老九【完结】在线阅读_52书库');
    const url = 'https://www.52shuku.net/k/17_b/bjUdp.html';
    expect(C.looksLikeToc(d, url)).toBe(true);
    const toc = C.parseToc(d, url);
    expect(toc).toHaveLength(6);
    expect(toc[0]).toEqual({ title: '第1页', url: 'https://www.52shuku.net/k/17_b/bjUdp_2.html' });
    expect(C.guessBookTitle(d.title, '', d)).toBe('猎罪神探');
    const ch = doc(`<link rel="canonical" href="https://www.52shuku.net/k/17_b/bjUdp_2.html"><h1 class="article-title">猎罪神探_道门老九【完结】(2)</h1><article class="article-content"><p>${HAN}一</p><div class="pagination2"><ul><a href="/k/17_b/bjUdp.html">目录</a><a href="/k/17_b/bjUdp_3.html">下一页</a></ul></div><p>哦豁，小伙伴们如果觉得52书库不错，记得收藏网址</p><p>传送门：<a href="/Top/">排行榜单</a></p></article>`, '猎罪神探_道门老九【完结】(2)在线阅读_52书库');
    expect(C.guessBookTitle(ch.title, '猎罪神探_道门老九【完结】(2)', ch)).toBe('猎罪神探');
    const page = C.extractPage(ch, 'https://www.52shuku.net/k/17_b/bjUdp_2.html');
    expect(page.paragraphs).toEqual([`${HAN}一`]);
  });
});
