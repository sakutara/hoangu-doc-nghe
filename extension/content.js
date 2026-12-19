/* Panel “HoaNgữ – Tải truyện”: duyệt mục lục, tải tuần tự từng chương bằng chính trình duyệt của bạn
 * (đã qua kiểm tra bot như người đọc bình thường), xuất EPUB (có ảnh bìa) và nhớ chương đã lưu theo URL.
 * Không giải/vượt challenge: gặp trang kiểm tra bot là DỪNG. */
(function () {
  if (window.__hoanguPanel) { window.__hoanguPanel.toggle(); return; }

  const C = window.HNCore;
  const READ_BATCH = 200; // số chương đọc từ storage mỗi lượt khi gom file
  const DELAY_MIN = 300; // nghỉ ngẫu nhiên 0,3–0,5s giữa các lượt tải
  const DELAY_JITTER = 200;
  const { BATCH_MAX, clampBatch } = C; // số chương tải đồng thời: cấu hình theo từng trang (xem core.js batchFor)
  const LIST_PAGE = 200;
  const UNDO_MAX = 10; // số lần sắp xếp có thể hoàn tác
  // Phiên bản cách cào: 2 = đã xử lý xáo trộn/đoạn nhiễu của hetushu (chờ script, bỏ thẻ ẩn, tự giải mã). Chương lưu trước đó (không có v) có thể sai thứ tự/lẫn đoạn clone.
  const SCRAPE_V = 2;
  const isOld = (c) => !c || (c.v || 0) < SCRAPE_V;

  // ---------- lưu trữ (chrome.storage.local + unlimitedStorage) ----------
  const store = {
    async get(k, d) { const r = await chrome.storage.local.get(k); return r[k] === undefined ? d : r[k]; },
    set(k, v) { return chrome.storage.local.set({ [k]: v }); },
    remove(k) { return chrome.storage.local.remove(k); },
  };
  const K = {
    book: (b) => `hn:book:${b}`, chap: (b) => `hn:chap:${b}`, body: (b, n) => `hn:body:${b}#${n}`, bodyUrl: (b, u) => `hn:body:${b}@${u}`, buf: (b) => `hn:buf:${b}`, ui: 'hn:ui', cover: (b) => `hn:cover:${b}`, toc: (b) => `hn:toc:${b}`, tocUndo: (b) => `hn:tocUndo:${b}`, idx: 'hn:idx', reg: 'hn:books',
  };

  // ---------- trạng thái ----------
  const here = C.stripHash(location.href);
  const s = {
    bookKey: '', tocUrl: null, info: null, chap: {}, toc: [], livePage: null, isTocPage: false,
    short: null, running: false, stop: false, from: 1, count: '', offset: 0, filter: '', msg: '',
    sel: new Set(), lastClick: -1, cover: null, editing: null, tab: 'dl', current: null, follow: false, rangeOpen: false, pasteOpen: false, pasteText: '', pasteHtml: '',
    autoReload: true, batch: C.batchFor(location.origin, {}), batchBy: {}, job: null, undo: [],
  };
  /** Nhắn background (giữ lượt tải dở qua lần tải lại trang). */
  const bg = (m) => chrome.runtime.sendMessage(m).catch(() => null);
  /** Key chứa nội dung một chương: bản mới lưu theo URL (không thể đè nhau); bản cũ theo số thứ tự n. */
  const bodyKey = (c, url) => c.k || (c.n != null ? K.body(s.bookKey, c.n) : K.bodyUrl(s.bookKey, url));

  // ---------- UI (shadow DOM để không đụng CSS của trang; kiểu dáng Tailwind biên dịch sẵn ở panel.css) ----------
  const host = document.createElement('div');
  host.id = 'hoangu-panel-host';
  host.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647';
  const sh = host.attachShadow({ mode: 'open' });
  sh.innerHTML = `<div class="hn-shadow flex max-h-[88vh] w-[372px] flex-col overflow-hidden rounded-xl border-2 border-brand bg-paper text-[13px] text-neutral-800" style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif">
    <div class="flex items-center gap-2 bg-brand px-3 py-2 text-white">
      <b class="text-sm tracking-wide">HoaNgữ</b>
      <div class="ml-1 flex flex-1 rounded-md bg-black/20 p-0.5" role="tablist">
        <button data-t="dl" role="tab" class="flex-1 cursor-pointer rounded px-2 py-1 text-xs font-semibold">Tải truyện</button>
        <button data-t="read" role="tab" class="flex-1 cursor-pointer rounded px-2 py-1 text-xs font-semibold">Đọc truyện</button>
      </div>
      <button data-a="hide" aria-label="Đóng panel" title="Đóng panel" class="grid size-7 cursor-pointer place-items-center rounded-md hover:bg-black/20"></button>
    </div>
    <div class="bd hn-scroll flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3"></div>
    <div class="ft hidden flex-col gap-2 border-t border-brand/25 bg-white px-3 py-2"></div>
  </div>`;
  document.documentElement.appendChild(host);
  // CSS: nạp panel.css (web_accessible_resources) qua stylesheet nhận nuôi → không vướng CSP của trang.
  fetch(chrome.runtime.getURL('panel.css')).then((r) => r.text()).then((css) => {
    try { const ss = new CSSStyleSheet(); ss.replaceSync(css); sh.adoptedStyleSheets = [ss]; } catch (e) { const st = document.createElement('style'); st.textContent = css; sh.prepend(st); }
  }).catch(() => { /* không có CSS vẫn dùng được, chỉ xấu */ });
  const bd = sh.querySelector('.bd');
  const ft = sh.querySelector('.ft');
  const HN = () => window.HNReader;

  // Biểu tượng (Lucide, nét 2px).
  const ICONS = {
    image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
    pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    lifebuoy: '<circle cx="12" cy="12" r="10"/><path d="m4.93 4.93 4.24 4.24"/><path d="m14.83 9.17 4.24-4.24"/><path d="m14.83 14.83 4.24 4.24"/><path d="m9.17 14.83-4.24 4.24"/><circle cx="12" cy="12" r="4"/>',
    clipboard: '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>',
    filter: '<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>',
    stop: '<rect width="14" height="14" x="5" y="5" rx="1"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    left: '<path d="m15 18-6-6 6-6"/>',
    right: '<path d="m9 18 6-6-6-6"/>',
    skip: '<polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/>',
    volume: '<path d="M11 5 6 9H2v6h4l5 4V5Z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>',
    sort: '<path d="m3 16 4 4 4-4"/><path d="M7 20V4"/><path d="m21 8-4-4-4 4"/><path d="M17 4v16"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    library: '<path d="m16 6 4 14"/><path d="M12 6v14"/><path d="M8 8v12"/><path d="M4 4v16"/>',
    star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  };
  const icon = (name, cls = 'size-4') => {
    const e = document.createElement('span');
    e.className = `inline-flex shrink-0 ${cls}`;
    e.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="size-full" aria-hidden="true">${ICONS[name] || ''}</svg>`;
    return e;
  };
  sh.querySelector('[data-a="hide"]').append(icon('x'));
  sh.querySelector('[data-a="hide"]').onclick = () => { host.style.display = 'none'; };
  sh.querySelectorAll('[data-t]').forEach((b) => {
    b.onclick = () => { s.tab = b.getAttribute('data-t'); saveUi(); render(); };
  });
  const saveUi = () => store.set(K.ui, { tab: s.tab, reader: HN().state.on, mode: HN().state.mode, autoReload: s.autoReload, batchBy: s.batchBy });

  const BTN = {
    pri: 'inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md bg-brand px-3 py-1.5 font-semibold text-white hover:bg-brand-dark disabled:pointer-events-none disabled:opacity-40',
    sec: 'inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-brand bg-white px-2.5 py-1.5 font-medium text-brand hover:bg-brand-soft disabled:pointer-events-none disabled:opacity-40',
    ico: 'grid size-7 cursor-pointer place-items-center rounded-md text-neutral-600 hover:bg-brand-soft hover:text-brand disabled:pointer-events-none disabled:opacity-40',
    chip: 'cursor-pointer rounded-full border border-neutral-300 bg-white px-2 py-0.5 text-xs hover:border-brand hover:text-brand disabled:pointer-events-none disabled:opacity-40',
    over: 'grid size-6 cursor-pointer place-items-center rounded-full bg-black/60 text-white hover:bg-brand disabled:pointer-events-none disabled:opacity-40',
    field: 'rounded-md border border-neutral-300 bg-white px-2 py-1 outline-none focus:border-brand',
  };

  function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => { if (k === 'class') e.className = v; else if (k.startsWith('on')) e[k] = v; else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v); });
    kids.flat().forEach((c) => e.append(c));
    return e;
  }
  /** Nút chỉ có biểu tượng (có tooltip + nhãn cho trình đọc màn hình). */
  const ibtn = (name, label, onclick, opts = {}) => el('button', { class: opts.class || BTN.ico, title: label, 'aria-label': label, onclick, disabled: opts.disabled }, icon(name, opts.size));

  function render() {
    sh.querySelectorAll('[data-t]').forEach((b) => {
      const on = b.getAttribute('data-t') === s.tab;
      b.setAttribute('aria-selected', String(on));
      b.classList.toggle('bg-white', on); b.classList.toggle('text-brand', on);
      b.classList.toggle('text-white', !on); b.classList.toggle('hover:bg-white/15', !on);
    });
    if (s.tab === 'read') renderRead(); else renderDownload();
  }

  // ---------- tab “Đọc truyện” ----------
  function renderRead() {
    const R = HN();
    const st = R.state;
    const dict = { idle: '', loading: 'Đang tải từ điển CC-CEDICT…', ready: `Từ điển sẵn sàng (+${st.count.toLocaleString('vi-VN')} mục CC-CEDICT, cùng từ điển lõi & giáo trình của app).`, error: '⚠ Không nạp được CC-CEDICT — chỉ dùng từ điển lõi & giáo trình.' }[st.dict];
    const saved = R.getSaved();
    const seg = (mode, label, hint) => el('button', {
      class: `flex-1 cursor-pointer rounded px-2 py-1 text-xs font-medium ${st.mode === mode ? 'bg-brand text-white' : 'text-neutral-700 hover:bg-brand-soft'}`, title: hint, role: 'radio', 'aria-checked': String(st.mode === mode),
      onclick: () => { R.setMode(mode); saveUi(); render(); },
    }, label);
    ft.className = 'ft hidden'; ft.replaceChildren();
    bd.replaceChildren(
      el('button', { class: 'flex cursor-pointer items-center gap-3 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-left font-semibold', role: 'switch', 'aria-checked': String(st.on), onclick: () => setReader(!st.on) },
        el('span', { class: `relative h-5 w-9 shrink-0 rounded-full transition-colors ${st.on ? 'bg-green-600' : 'bg-neutral-400'}` },
          el('span', { class: `absolute top-0.5 size-4 rounded-full bg-white transition-all ${st.on ? 'left-[18px]' : 'left-0.5'}` })),
        el('span', { class: 'flex-1' }, st.on ? 'Tra từ: BẬT' : 'Tra từ: TẮT')),
      el('div', { class: 'flex flex-col gap-1' },
        el('span', { class: 'text-xs font-semibold text-neutral-600' }, 'Cách mở popup tra từ'),
        el('div', { class: 'flex gap-0.5 rounded-md border border-neutral-200 bg-white p-0.5', role: 'radiogroup' },
          seg('alt', 'Giữ Alt + bấm', 'Bấm bình thường vẫn dùng được mọi tính năng của trang'),
          seg('click', 'Bấm vào chữ', 'Mọi cú bấm vào chữ Hán đều mở popup (trừ link/nút)')),
        el('small', { class: 'text-xs text-neutral-500' }, st.mode === 'alt'
          ? 'Bấm bình thường không bị can thiệp — tính năng bấm của trang (menu, lật trang…) vẫn dùng được. Giữ Alt (⌥ trên Mac) rồi bấm vào chữ Hán để tra.'
          : 'Bấm vào chữ Hán bất kỳ để tra; link, nút và vùng có con trỏ bấm của trang được bỏ qua. Nếu vẫn vướng, chuyển sang “Giữ Alt + bấm” hoặc tắt Tra từ.')),
      dict ? el('div', { class: `rounded-md border px-2 py-1 text-xs ${dict.startsWith('⚠') ? 'border-brand text-brand' : 'border-neutral-200 bg-white text-neutral-600'}` }, dict) : '',
      el('div', { class: 'flex items-baseline justify-between' }, el('b', null, `Từ đã lưu (${saved.length})`), el('small', { class: 'text-xs text-neutral-500' }, 'Esc để đóng popup')),
      saved.length ? el('div', { class: 'max-h-[300px] overflow-auto rounded-md border border-neutral-200 bg-white' }, saved.map((w) => el('div', { class: 'flex items-baseline gap-2 border-b border-neutral-100 px-2 py-1', title: w.meanings.join('; ') },
        el('b', { class: 'text-[15px]', lang: 'zh-CN' }, w.simplified), el('small', { class: 'text-xs text-neutral-500' }, w.pinyin), el('span', { class: 'min-w-0 flex-1 truncate' }, w.meanings[0] || ''),
        ibtn('x', 'Bỏ lưu', () => R.removeSaved(w.simplified), { class: 'grid size-5 cursor-pointer place-items-center rounded text-neutral-500 hover:bg-brand-soft hover:text-brand', size: 'size-3.5' }))))
        : el('small', { class: 'text-xs text-neutral-500' }, 'Chưa lưu từ nào — bấm “Lưu từ” trong popup.'),
      el('small', { class: 'text-xs text-neutral-500' }, 'Công tắc chỉ có hiệu lực trên tab này; sang trang khác (bấm 下一章…) cần bấm lại biểu tượng extension để mở panel — trạng thái được nhớ.'),
    );
  }

  async function setReader(on) {
    const R = HN();
    if (on) await R.enable(); else R.disable();
    await saveUi();
    render();
  }

  function renderDownload() {
    const savedCount = Object.keys(s.chap).length;
    const total = s.toc.length;
    const items = s.toc.map((c, i) => ({ ...c, n: i + 1 }));
    const f = s.filter.trim().toLowerCase();
    const view = f ? items.filter((c) => c.title.toLowerCase().includes(f)) : items;
    const off = Math.min(s.offset, Math.max(0, view.length - 1));
    const page = view.slice(off, off + LIST_PAGE);
    const selUrls = [...s.sel];
    const selSaved = selUrls.filter((u) => s.chap[u]).length;
    const oldCount = s.toc.filter((c) => s.chap[c.url] && isOld(s.chap[c.url])).length;
    const pct = total ? Math.min(100, Math.round((Object.keys(s.chap).filter((u) => s.toc.some((c) => c.url === u)).length / total) * 100)) : 0;

    const oldList = bd.querySelector('.hn-list');
    const listTop = oldList ? oldList.scrollTop : 0;
    const bdTop = bd.scrollTop;

    // --- thẻ truyện: bìa (nút bấm nằm trên bìa) + tên + tiến độ + xuất ---
    const cover = el('div', { class: 'group relative h-[104px] w-[78px] shrink-0 overflow-hidden rounded-md border border-neutral-300 bg-brand-soft' },
      s.cover
        ? el('img', { src: s.cover.url, alt: 'Bìa', class: 'size-full object-cover' })
        : el('div', { class: 'flex size-full flex-col items-center justify-center gap-1 text-xs text-brand/80', title: 'Bìa được tự lấy từ trang danh mục khi tải mục lục' }, icon('image', 'size-6'), 'Chưa có bìa'));

    const head = el('div', { class: 'flex gap-3' }, cover,
      el('div', { class: 'flex min-w-0 flex-1 flex-col gap-1.5' },
        s.editing === BOOK_EDIT ? editBox(s.info.title, (v) => saveBookTitle(v))
          : el('div', { class: 'group flex items-start gap-1' },
            el('b', { class: 'line-clamp-2 min-w-0 flex-1 text-[15px] leading-snug' }, s.info ? s.info.title : '…'),
            ibtn('pencil', 'Sửa tên truyện', () => startEdit(BOOK_EDIT), { class: 'grid size-6 shrink-0 cursor-pointer place-items-center rounded text-neutral-400 hover:bg-brand-soft hover:text-brand', size: 'size-3.5' })),
        el('div', { class: 'h-1.5 overflow-hidden rounded-full bg-neutral-200', title: `${pct}% mục lục đã lưu` }, el('div', { class: 'h-full rounded-full bg-green-600', style: `width:${pct}%` })),
        s.info && s.info.genres && s.info.genres.length ? el('small', { class: 'line-clamp-1 text-xs text-brand/80', title: s.info.genres.join(', ') }, s.info.genres.join(' · ')) : '',
        s.info && s.info.description ? el('small', { class: 'line-clamp-2 text-xs text-neutral-500', title: s.info.description }, s.info.description) : '',
        el('small', { class: 'text-xs text-neutral-600' }, `${savedCount} chương đã lưu · ${total || '?'} trong mục lục`),
        el('button', { class: `${BTN.pri} mt-auto`, onclick: () => exportBook(), disabled: s.running || !savedCount }, icon('download'), `Tải EPUB (${savedCount})`)));

    // --- công cụ: dãy nút biểu tượng ---
    const tools = el('div', { class: 'flex items-center gap-0.5 rounded-md border border-neutral-200 bg-white px-1 py-0.5' },
      ibtn('refresh', total ? 'Làm mới mục lục' : 'Tải mục lục', () => loadToc(true), { disabled: s.running }),
      ibtn('sort', 'Sắp xếp chương theo tên — quyển trước, số chương sau (hoàn tác được)', () => sortToc(), { disabled: s.running || total < 2 }),
      ibtn('undo', s.undo.length ? `Hoàn tác sắp xếp (còn ${s.undo.length} bước)` : 'Chưa có lần sắp xếp nào để hoàn tác', () => undoSort(), { disabled: s.running || !s.undo.length }),
      ibtn('upload', 'Nhập EPUB — đổ chương trong EPUB vào kho + mục lục để tải lại / xử lý lại', () => pickFile('.epub,application/epub+zip', importEpub), { disabled: s.running }),
      ibtn('clipboard', 'Dán mục lục thủ công — copy vùng mục lục trên trang (giữ link) rồi dán vào để tạo hàng đợi tải', () => { s.pasteOpen = !s.pasteOpen; render(); }, { disabled: s.running }),
      ibtn('lifebuoy', 'Khôi phục chương mất — quét kho extension, nhặt lại chương còn nội dung nhưng mất khỏi danh sách', () => recover(), { disabled: s.running }),
      ibtn('filter', 'Lọc lại nội dung đã lưu — bỏ khoảng trắng (trừ sau dấu ;) rồi dọn link, “hetushu”, “.com” khỏi các chương đã lưu', () => refilter(), { disabled: s.running || !savedCount }),
      el('span', { class: 'flex-1' }),
      ibtn('library', 'Kho truyện — duyệt, xuất và xoá dữ liệu mọi truyện đã cào (mở tab mới)', () => bg({ type: 'open:manage' })),
      ibtn('trash', 'Xoá dữ liệu truyện này', () => forget(), { disabled: s.running, class: 'grid size-7 cursor-pointer place-items-center rounded-md text-neutral-500 hover:bg-red-100 hover:text-red-700 disabled:pointer-events-none disabled:opacity-40' }));

    // --- danh sách chương ---
    let lastVol = null;
    const rows = [];
    page.forEach((c) => {
      if (!f && c.vol && c.vol !== lastVol) {
        const vol = c.vol;
        rows.push(el('div', { class: 'sticky top-0 z-10 flex cursor-pointer items-center gap-1 border-b border-brand/20 bg-brand-soft px-2 py-1 text-xs font-semibold text-brand-dark', title: 'Bấm để chọn / bỏ chọn cả quyển', onclick: () => toggleVolume(vol) }, el('span', { class: 'truncate' }, vol)));
      }
      lastVol = c.vol || lastVol;
      const isCur = s.current === c.url;
      const saved = s.chap[c.url];
      const sel = s.sel.has(c.url);
      const status = isCur ? el('span', { class: 'flex w-3 shrink-0 justify-center', title: 'Đang tải' }, el('span', { class: 'hn-pulse size-2 rounded-full bg-amber-500' }))
        : saved ? (isOld(saved) ? el('span', { class: 'w-3 shrink-0 text-center text-amber-600', title: 'Lưu bằng bản cũ — có thể sai thứ tự/lẫn đoạn nhiễu, nên tải lại' }, '△') : icon('check', 'size-3 text-green-600'))
          : el('span', { class: 'w-3 shrink-0' });
      rows.push(el('div', {
        class: `group flex cursor-pointer items-center gap-2 border-b border-neutral-100 px-2 py-1 ${isCur ? 'bg-amber-100' : sel ? 'bg-red-100' : 'hover:bg-brand-soft'}`, title: c.title, 'data-u': c.url,
        onclick: (e) => toggleSel(c, view, e.shiftKey),
      }, el('input', { type: 'checkbox', checked: sel, class: 'pointer-events-none size-3.5 shrink-0 accent-[#b91c1c]', tabindex: '-1' }), status,
      el('span', { class: 'w-8 shrink-0 text-right text-xs tabular-nums text-neutral-400' }, String(c.n)),
      s.editing === c.url ? editBox(c.title, (v) => saveChapterTitle(c.url, v))
        : [el('span', { class: 'min-w-0 flex-1 truncate' }, c.title),
          el('button', { class: 'grid size-5 shrink-0 cursor-pointer place-items-center rounded text-neutral-400 opacity-0 hover:bg-white hover:text-brand group-hover:opacity-100', title: 'Sửa tiêu đề', 'aria-label': 'Sửa tiêu đề', onclick: (e) => { e.stopPropagation(); startEdit(c.url); } }, icon('pencil', 'size-3'))]));
    });

    const chapters = total ? el('div', { class: 'flex flex-col gap-2' },
      el('div', { class: 'relative' },
        el('span', { class: 'pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-neutral-400' }, icon('search', 'size-3.5')),
        el('input', { class: `${BTN.field} wide w-full pl-7`, placeholder: 'Lọc theo tiêu đề…', value: s.filter, oninput: (e) => { s.filter = e.target.value; s.offset = 0; render(); sh.querySelector('input.wide').focus(); } })),
      el('div', { class: 'flex flex-wrap items-center gap-1.5' },
        el('button', { class: BTN.chip, onclick: () => { selectUnsaved(); render(); } }, 'Chưa tải'),
        el('button', { class: BTN.chip, onclick: () => { s.toc.forEach((c) => s.sel.add(c.url)); render(); } }, 'Tất cả'),
        el('button', { class: BTN.chip, onclick: () => selectOld(), title: 'Tick các chương đã lưu bằng bản cào cũ (△) rồi bấm “Tải lại”' }, `Bản cũ (${oldCount})`),
        el('button', { class: BTN.chip, onclick: () => { s.sel.clear(); render(); } }, 'Bỏ chọn'),
        el('small', { class: 'ml-auto text-xs text-neutral-500' }, `${selUrls.length} chọn · ${selSaved} đã lưu`)),
      el('details', { class: 'text-xs', open: s.rangeOpen, ontoggle: (e) => { s.rangeOpen = e.target.open; } },
        el('summary', { class: 'cursor-pointer select-none text-neutral-600 hover:text-brand' }, 'Chọn theo khoảng'),
        el('div', { class: 'mt-1.5 flex items-center gap-1.5' },
          'Từ #', el('input', { type: 'number', min: 1, class: `${BTN.field} w-16`, value: String(s.from), onchange: (e) => { s.from = Number(e.target.value) || 1; } }),
          'số chương', el('input', { type: 'number', min: 1, class: `${BTN.field} w-20`, placeholder: 'đến hết', value: s.count, onchange: (e) => { s.count = e.target.value; } }),
          el('button', { class: BTN.chip, onclick: () => selectRange() }, 'Chọn'))),
      el('div', { class: 'hn-list hn-scroll relative max-h-[230px] overflow-auto rounded-md border border-neutral-200 bg-white' }, rows),
      total > LIST_PAGE || f ? el('div', { class: 'flex items-center justify-center gap-2' },
        ibtn('left', 'Trang trước', () => { s.offset = Math.max(0, off - LIST_PAGE); render(); }, { disabled: off === 0 }),
        el('small', { class: 'text-xs text-neutral-500' }, `${view.length ? off + 1 : 0}–${Math.min(off + LIST_PAGE, view.length)} / ${view.length}`),
        ibtn('right', 'Trang sau', () => { s.offset = off + LIST_PAGE; render(); }, { disabled: off + LIST_PAGE >= view.length })) : '')
      : el('div', { class: 'rounded-md border border-dashed border-neutral-300 bg-white px-3 py-4 text-center text-xs text-neutral-500' }, 'Chưa có mục lục. Bấm ', el('b', null, '↻'), ' ở dãy công cụ để tải mục lục, hoặc dùng “Từ trang này” ở dưới.');

    const pasteBox = s.pasteOpen ? el('div', { class: 'flex flex-col gap-1.5 rounded-md border border-brand/40 bg-white p-2' },
      el('small', { class: 'text-xs text-neutral-600' }, 'Bôi đen phần mục lục trên trang rồi copy (Ctrl/Cmd+C) và dán vào đây — giữ nguyên link. Hoặc dán mỗi dòng “tiêu đề URL”.'),
      (() => {
        const ta = el('textarea', {
          class: `${BTN.field} w-full`, style: 'height:90px;resize:vertical', placeholder: 'Dán mục lục…',
          onpaste: (e) => { s.pasteHtml = (e.clipboardData && e.clipboardData.getData('text/html')) || ''; s.pasteFresh = true; },
          oninput: (e) => { s.pasteText = e.target.value; if (s.pasteFresh) s.pasteFresh = false; else s.pasteHtml = ''; },
        });
        ta.value = s.pasteText;
        return ta;
      })(),
      el('div', { class: 'flex flex-wrap items-center gap-1.5' },
        el('button', { class: BTN.chip, onclick: () => applyPastedToc(false), title: 'Thêm các chương mới vào cuối mục lục hiện có' }, 'Thêm vào mục lục'),
        el('button', { class: BTN.chip, onclick: () => applyPastedToc(true), title: 'Thay mục lục bằng danh sách vừa dán (chương đã lưu vẫn giữ)' }, 'Thay mục lục'),
        el('button', { class: BTN.chip, onclick: () => { s.pasteOpen = false; s.pasteText = ''; s.pasteHtml = ''; render(); } }, 'Đóng'))) : '';

    // --- truyện ngắn: trang đang mở tự là một truyện trọn vẹn ---
    const shortBox = s.short ? el('div', { class: 'flex flex-col gap-1.5 rounded-md border border-brand/40 bg-white p-2' },
      el('small', { class: 'text-xs font-semibold text-neutral-600' }, 'Truyện ngắn ở trang này'),
      el('b', { class: 'line-clamp-2 text-[15px] leading-snug' }, s.short.title),
      s.short.author ? el('small', { class: 'text-xs text-neutral-500' }, s.short.author) : '',
      el('button', { class: BTN.pri, onclick: () => exportShort(), disabled: s.running, title: 'Xuất riêng truyện ở trang này thành một file EPUB' }, icon('download'), 'Tải EPUB (1 chương)')) : '';

    bd.replaceChildren(shortBox, head, tools, pasteBox, chapters);

    // --- thanh thao tác cố định phía dưới ---
    const warn = s.msg.startsWith('⚠');
    ft.className = 'ft flex flex-col gap-2 border-t border-brand/25 bg-white px-3 py-2';
    ft.replaceChildren(
      el('div', { class: `flex max-h-[72px] items-start gap-1.5 overflow-auto whitespace-pre-wrap rounded-md border px-2 py-1 text-xs ${warn ? 'border-brand bg-brand-soft text-brand-dark' : 'border-neutral-200 bg-neutral-50 text-neutral-600'}`, role: 'status' },
        warn ? icon('alert', 'mt-px size-3.5') : '', el('span', { class: 'min-w-0 flex-1' }, s.msg || 'Sẵn sàng. Tiến độ được lưu theo URL truyện, tải lại trang không mất.')),
      s.livePage || !total ? '' : el('small', { class: 'text-xs text-neutral-500' }, 'Trang này không phải chương — chọn chương trong mục lục.'),
      el('label', { class: 'flex items-center gap-1.5 text-xs text-neutral-600', title: `Số chương tải song song mỗi lượt, cấu hình riêng cho trang này (${location.host}), 1–${BATCH_MAX}; 1 = lần lượt từng chương. Số lớn nhanh hơn nhưng dễ bị site chặn.` },
        'Số chương tải đồng thời (trang này)',
        el('input', { type: 'number', min: 1, max: BATCH_MAX, class: `${BTN.field} w-16`, value: String(s.batch), disabled: s.running, onchange: (e) => { s.batch = clampBatch(e.target.value); s.batchBy = { ...s.batchBy, [location.origin]: s.batch }; e.target.value = String(s.batch); saveUi(); } })),
      el('label', { class: 'flex cursor-pointer items-center gap-1.5 text-xs text-neutral-600', title: 'Chương bị chặn/không đọc được → tải lại cả trang để trình duyệt lấy phiên mới rồi tự tải tiếp (tối đa 3 lần mỗi chương, 30 lần mỗi lượt). Không tự bấm captcha.' },
        el('input', { type: 'checkbox', checked: s.autoReload, class: 'size-3.5 accent-[#b91c1c]', onchange: (e) => { s.autoReload = e.target.checked; saveUi(); } }),
        'Tự tải lại trang khi bị chặn rồi tải tiếp'),
      el('div', { class: 'flex flex-wrap gap-1.5' },
        total ? el('button', { class: BTN.pri, onclick: () => startSelected(false), disabled: s.running || selUrls.length === selSaved, title: 'Tải các chương đã chọn mà chưa lưu' }, icon('download'), 'Tải chưa lưu') : '',
        total ? el('button', { class: BTN.sec, onclick: () => startSelected(true), disabled: s.running || !selUrls.length, title: 'Tải lại và ghi đè các chương đã chọn' }, icon('refresh'), 'Tải lại') : '',
        total ? el('button', { class: BTN.sec, onclick: () => exportBook(selUrls), disabled: s.running || !selSaved, title: 'Xuất EPUB chỉ gồm các chương đã chọn và đã lưu' }, icon('upload'), `Xuất chọn (${selSaved})`) : '',
        el('button', { class: total ? BTN.sec : BTN.pri, onclick: () => startFollow(), disabled: s.running || !s.livePage, title: 'Tải trang này rồi lần theo link 下一章 (chương kế)' }, icon('skip'), 'Từ trang này'),
        s.running ? el('button', { class: 'inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-neutral-800 px-3 py-1.5 font-semibold text-white hover:bg-black', onclick: () => { s.stop = true; bg({ type: 'job:clear' }); say('Đang dừng…'); } }, icon('stop', 'size-3.5'), 'Dừng') : ''));

    // replaceChildren dựng lại DOM → giữ vị trí cuộn; riêng khi đang tải thì cuộn tới chương đang tải (một lần mỗi chương).
    const newList = bd.querySelector('.hn-list');
    if (newList) {
      newList.scrollTop = listTop;
      if (s.follow) {
        s.follow = false;
        const row = [...newList.querySelectorAll('[data-u]')].find((r) => r.getAttribute('data-u') === s.current);
        if (row) newList.scrollTop = Math.max(0, row.offsetTop - newList.clientHeight / 2 + row.offsetHeight / 2);
      }
    }
    bd.scrollTop = bdTop;
  }
  const say = (m) => { s.msg = m; render(); };

  // ---------- sửa tiêu đề ----------
  const BOOK_EDIT = '\u0000book';
  /** Ô nhập tại chỗ: Enter/ra ngoài = lưu, Esc = hủy. */
  function editBox(value, onSave) {
    let done = false;
    const finish = (save, v) => { if (done) return; done = true; if (save) onSave(v); else { s.editing = null; render(); } };
    return el('input', {
      class: `edit ${BTN.field} min-w-0 flex-1`, value, onclick: (e) => e.stopPropagation(),
      onkeydown: (e) => { if (e.key === 'Enter') finish(true, e.target.value); else if (e.key === 'Escape') finish(false); },
      onblur: (e) => finish(true, e.target.value),
    });
  }
  function startEdit(key) {
    s.editing = key;
    render();
    const inp = sh.querySelector('input.edit');
    if (inp) { inp.focus(); inp.select(); }
  }
  async function saveBookTitle(v) {
    const t = C.cleanTitle(v);
    s.editing = null;
    if (t && t !== s.info.title) { s.info.title = t; await persistMeta(); say(`Đã đổi tên truyện: ${t}`); } else render();
  }
  /** Đổi tiêu đề chương trong mục lục và trong nội dung đã lưu (nếu có) — EPUB xuất ra dùng tiêu đề mới. */
  async function saveChapterTitle(url, v) {
    const t = C.cleanTitle(v);
    s.editing = null;
    const item = s.toc.find((c) => c.url === url);
    if (!t || !item || t === item.title) { render(); return; }
    item.title = t;
    await store.set(K.toc(s.bookKey), s.toc);
    const c = s.chap[url];
    if (c) {
      const k = bodyKey(c, url);
      const b = (await chrome.storage.local.get(k))[k];
      if (b) await chrome.storage.local.set({ [k]: { ...b, title: t } });
      c.t = t;
      await persistMeta();
    }
    say(`Đã đổi tiêu đề: ${t}`);
  }

  /** Mở hộp chọn file tạm (input không gắn vào giao diện để render() không làm mất nó). */
  function pickFile(accept, handler) {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = accept; inp.style.display = 'none';
    inp.onchange = () => { const f = inp.files && inp.files[0]; inp.remove(); if (f) handler(f); };
    document.body.appendChild(inp);
    inp.click();
  }

  // ---------- ảnh bìa ----------
  const toB64 = (u8) => { let bin = ''; for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(bin); };
  const fromB64 = (b64) => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));

  async function loadCover() {
    const c = await store.get(K.cover(s.bookKey), null);
    s.cover = c ? { mime: c.mime, b64: c.b64, url: `data:${c.mime};base64,${c.b64}` } : null;
  }
  async function saveCover(mime, u8) {
    const b64 = toB64(u8);
    await store.set(K.cover(s.bookKey), { mime, b64 });
    s.cover = { mime, b64, url: `data:${mime};base64,${b64}` };
  }
  /** Tự lấy ảnh bìa + thể loại từ trang danh mục (doc đã parse). Lỗi mạng/CORS thì bỏ qua, không chặn việc tải. */
  async function applyCatalogMeta(d, pageUrl) {
    try {
      const m = C.parseCatalogMeta(d, pageUrl);
      let changed = false;
      if (m.description && m.description !== s.info.description) { s.info.description = m.description; changed = true; }
      if (m.genres.length && JSON.stringify(m.genres) !== JSON.stringify(s.info.genres || [])) { s.info.genres = m.genres; changed = true; }
      if (m.coverUrl && !s.cover) {
        try {
          const res = await fetch(m.coverUrl, { credentials: 'include' });
          const blob = res.ok ? await res.blob() : null;
          const mime = blob && (blob.type || '').split(';')[0];
          if (blob && /^image\/(jpeg|png|gif|webp)$/.test(mime) && blob.size <= 8 * 1024 * 1024) { await saveCover(mime, new Uint8Array(await blob.arrayBuffer())); changed = true; }
        } catch (e) { /* ảnh khác origin bị CORS chặn — bỏ qua */ }
      }
      if (changed) await persistMeta();
      return changed;
    } catch (e) { return false; }
  }

  function toggleSel(c, view, shift) {
    const i = view.findIndex((x) => x.url === c.url);
    if (shift && s.lastClick >= 0 && s.lastClick < view.length) {
      const [a, b] = [Math.min(s.lastClick, i), Math.max(s.lastClick, i)];
      const on = !s.sel.has(c.url);
      for (let j = a; j <= b; j += 1) { if (on) s.sel.add(view[j].url); else s.sel.delete(view[j].url); }
    } else if (s.sel.has(c.url)) s.sel.delete(c.url); else s.sel.add(c.url);
    s.lastClick = i;
    render();
  }

  /** Bấm tiêu đề quyển: chọn cả quyển, hoặc bỏ chọn nếu đã chọn đủ. */
  function toggleVolume(vol) {
    const urls = s.toc.filter((c) => c.vol === vol).map((c) => c.url);
    const all = urls.every((u) => s.sel.has(u));
    urls.forEach((u) => { if (all) s.sel.delete(u); else s.sel.add(u); });
    render();
  }

  /** Tick các chương đã lưu bằng bản cào cũ (bỏ chương nhập từ EPUB vì không có link gốc để tải lại). */
  function selectOld() {
    s.sel.clear();
    s.toc.forEach((c) => { if (s.chap[c.url] && isOld(s.chap[c.url]) && !c.url.startsWith('epub://')) s.sel.add(c.url); });
    say(s.sel.size ? `Đã chọn ${s.sel.size} chương lưu bằng bản cũ — bấm “Tải lại đã chọn”.` : 'Không có chương nào lưu bằng bản cũ.');
  }

  /** Tick mọi chương chưa lưu (bỏ chương nhập từ EPUB — không có link web). @returns số chương đang chọn. */
  function selectUnsaved() {
    s.toc.forEach((c) => { if (!s.chap[c.url] && !c.url.startsWith('epub://')) s.sel.add(c.url); });
    return s.sel.size;
  }

  function selectRange() {
    const lo = Math.max(1, Number(s.from) || 1);
    const end = s.count === '' ? s.toc.length : Math.min(s.toc.length, lo + Number(s.count) - 1);
    s.toc.slice(lo - 1, end).forEach((c) => s.sel.add(c.url));
    render();
  }

  // ---------- tải trang ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const htmlOf = async (res) => C.decodeHtml(await res.arrayBuffer(), res.headers.get('content-type'));

  /** Đợi script của trang (xáo trộn rồi sắp lại / xóa thẻ p thừa) chạy xong, tối đa 12s.
   *  Trang hetushu (body[data-randomtype]): script xóa khối .mask rồi sắp lại ĐỒNG BỘ → thấy .mask biến mất là xong, chỉ đợi thêm 300ms cho chắc.
   *  Trang khác: tải xong + nội dung không đổi liên tục ~1,2s. */
  async function settle(d) {
    const t0 = Date.now();
    const left = () => Date.now() - t0 < 12000;
    const quiet = async (ms) => {
      let sig = C.contentSignature(d);
      let since = Date.now();
      while (Date.now() - since < ms && left()) {
        await sleep(100);
        const cur = C.contentSignature(d);
        if (cur !== sig) { sig = cur; since = Date.now(); }
      }
    };
    if (d.body && d.body.hasAttribute('data-randomtype')) {
      while (d.readyState === 'loading' && left()) await sleep(50);
      while (d.querySelector('#content > .mask') && left()) await sleep(50);
      await quiet(300);
      return;
    }
    while (d.readyState !== 'complete' && left()) await sleep(200);
    await quiet(1200);
  }

  async function loadViaFetch(url) {
    const res = await fetch(url, { credentials: 'include' });
    const html = await htmlOf(res);
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    if (C.needsScripts(parsed)) {
      // Script của trang không chạy trong DOMParser → tự sắp lại theo khóa (cùng thuật toán section.js); khóa không khớp thì không tin.
      const src = C.scrambleKeySource(parsed, url);
      if (!src) return null;
      let key = src.key;
      if (src.url) {
        const kr = await fetch(src.url, { credentials: 'include' });
        if (!kr.ok) return null;
        key = await kr.text();
      }
      if (!key || !C.descramble(parsed, key)) return null;
    }
    const page = C.extractPage(parsed, url);
    if (!page.paragraphs.length && (res.status === 403 || res.status === 429 || res.status === 503 || C.isChallengeHtml(html))) {
      return { title: '', paragraphs: [], blocks: [], challenge: true };
    }
    return page;
  }

  function loadViaFrame(url) {
    return new Promise((resolve) => {
      const fr = document.createElement('iframe');
      fr.style.cssText = 'position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none';
      let done = false;
      const finish = (v) => { if (done) return; done = true; fr.remove(); resolve(v); };
      setTimeout(() => finish(null), 45000);
      // Không đợi onload (ảnh, quảng cáo, analytics): thăm dò ngay, có nội dung rồi thì settle() lo phần đợi script.
      const started = Date.now();
      const poll = () => {
        if (done) return;
        let d = null;
        try { d = fr.contentDocument; } catch (e) { d = null; }
        if (!d) { loadViaFetch(url).then(finish, () => finish(null)); return; }
        const page = C.extractPage(d, url);
        if (page.challenge) { finish(page); return; }
        if (C.han(page.paragraphs.join('')) > 20) { settle(d).then(() => finish(C.extractPage(d, url)), () => finish(null)); return; }
        if (Date.now() - started > 20000) { finish(page); return; }
        setTimeout(poll, 150);
      };
      fr.src = url;
      document.body.appendChild(fr);
      setTimeout(poll, 150);
    });
  }

  const sameText = (a, b) => a.paragraphs.join('\n') === b.paragraphs.join('\n');

  /** Đường nhanh: fetch HTML + tự giải mã (không mở iframe, không đợi tải trang). Chỉ dùng khi đã TỰ KIỂM CHỨNG:
   *  chương đầu của mỗi lượt (và cứ 20 chương một lần) tải cả hai đường, so từng đoạn; lệch dù chỉ một đoạn → tắt đường nhanh, dùng iframe. */
  async function loadPage(url) {
    const f = s.fast;
    f.n += 1;
    const verify = f.ok === null || (f.ok && f.n % 20 === 0);
    if (f.ok && !verify) {
      try {
        const pre = s.prefetch && s.prefetch.get(url);
        if (pre) s.prefetch.delete(url);
        const p = await (pre || loadViaFetch(url));
        if (p && !p.challenge && p.paragraphs.length) { f.pending.push(url); f.last = { url, page: p }; f.lastUrl = url; return p; }
      } catch (e) { /* rơi về iframe */ }
    }
    let framed = null;
    const preF = s.prefetchFrame && s.prefetchFrame.get(url);
    if (preF) s.prefetchFrame.delete(url);
    try { framed = await (preF || loadViaFrame(url)); } catch (e) { framed = null; }
    if (verify && framed && !framed.challenge && framed.paragraphs.length) {
      let fp = null;
      try { fp = await loadViaFetch(url); } catch (e) { fp = null; }
      const was = f.ok;
      f.ok = !!(fp && !fp.challenge && fp.paragraphs.length && sameText(fp, framed));
      f.why = f.ok ? '' : !fp ? 'fetch không giải mã được trang' : (fp.challenge || !fp.paragraphs.length) ? 'fetch bị chặn/rỗng' : 'nội dung fetch khác iframe';
      if (was && !f.ok) await repairPending(); // lệch giữa chừng → các chương đã lưu bằng đường nhanh từ lần kiểm trước đều bị nghi
      else if (f.ok) f.pending = [];
    }
    return framed;
  }

  /** Tải lại bằng iframe (đường chuẩn) các chương đã lưu bằng đường nhanh mà chưa được kiểm chứng; không tải được thì hạ về “bản cũ” (△) để chọn tải lại sau. */
  async function repairPending() {
    const urls = s.fast.pending.splice(0);
    let fixed = 0;
    for (let i = 0; i < urls.length; i += 1) {
      say(`Phát hiện đường nhanh lệch — tải lại chương đã lưu bằng đường chuẩn (${i + 1}/${urls.length})…`);
      await sleep(DELAY_MIN + Math.floor(Math.random() * DELAY_JITTER));
      let p = null;
      try { p = await loadViaFrame(urls[i]); } catch (e) { p = null; }
      if (p && !p.challenge && p.paragraphs.length) { await saveChapter(urls[i], p); fixed += 1; } else if (s.chap[urls[i]]) s.chap[urls[i]].v = 1;
    }
    await persistMeta();
    s.fastNote = `Đường nhanh bị lệch: đã tải lại ${fixed}/${urls.length} chương đã lưu bằng đường chuẩn${fixed < urls.length ? `, ${urls.length - fixed} chương hạ về △ (chọn “Chọn chương bản cũ” để tải lại)` : ''}.`;
  }

  /** Cuối lượt: kiểm lại chương nhanh gần nhất bằng đường chuẩn để các chương cuối (chưa tới mốc kiểm 10) cũng được xác nhận. */
  async function finalCheck() {
    const f = s.fast;
    const lastUrl = f.last ? f.last.url : f.lastUrl; // sau khi tải lại trang chỉ còn URL (nội dung không mang qua)
    if (!f.ok || !f.pending.length || !lastUrl) return;
    say('Đang kiểm tra lại chương cuối bằng đường chuẩn…');
    let framed = null;
    try { framed = await loadViaFrame(lastUrl); } catch (e) { framed = null; }
    if (!framed || framed.challenge || !framed.paragraphs.length) return; // không kiểm được → giữ nguyên, không kết luận
    let fast = f.last ? f.last.page : null;
    if (!fast) { try { fast = await loadViaFetch(lastUrl); } catch (e) { fast = null; } }
    if (!fast || fast.challenge || !fast.paragraphs.length) return;
    if (sameText(fast, framed)) f.pending = [];
    else { f.ok = false; await repairPending(); }
  }

  // ---------- lưu chương / xuất file ----------
  async function persistMeta() {
    s.info.updatedAt = new Date().toISOString();
    // Gộp với bản đang lưu: tab/panel khác (hoặc lượt chạy cũ) không được ghi đè mất chương của nhau.
    const stored = await store.get(K.chap(s.bookKey), {});
    s.chap = { ...stored, ...s.chap };
    await store.set(K.book(s.bookKey), s.info);
    await store.set(K.chap(s.bookKey), s.chap);
    const reg = await loadRegistry();
    if (!reg.includes(s.bookKey)) await store.set(K.reg, [...reg, s.bookKey]);
  }

  /** Danh sách bookKey đã lưu. Dữ liệu từ bản cũ chưa có sổ đăng ký → quét một lần theo tiền tố key. */
  async function loadRegistry() {
    const reg = await store.get(K.reg, null);
    if (reg) return reg;
    const all = await chrome.storage.local.get(null);
    const keys = Object.keys(all).filter((k) => k.startsWith('hn:book:')).map((k) => k.slice('hn:book:'.length));
    await store.set(K.reg, keys);
    return keys;
  }

  const normKey = (u) => u.replace(/#.*$/, '').replace(/index\.html?$/i, '').replace(/\/+$/, '');

  /** Thư mục chứa trang: https://x/book/38/24781.html và https://x/book/38/index.html đều → https://x/book/38/ (null nếu là gốc site). */
  function dirOf(u) {
    try {
      const url = new URL(u);
      const dir = url.pathname.replace(/[^/]*$/, '');
      return dir.length > 1 ? `${url.origin}${dir}` : null;
    } catch (e) { return null; }
  }

  /** Nhận diện truyện đang mở theo link và tên, theo thứ tự tin cậy:
   *  1) chương này đã từng lưu; 2) link 目录 của trang; 3) cùng thư mục /book/<id>/; 4) mục lục đã lưu có chứa trang này; 5) cùng tên truyện. */
  async function resolveBookKey() {
    const reg = await loadRegistry();
    const idx = await store.get(K.idx, {});
    if (!s.isTocPage && idx[here] && reg.includes(idx[here])) return idx[here];
    const tocUrl = s.isTocPage ? here : s.tocUrl;
    if (tocUrl) {
      const hit = reg.find((k) => normKey(k) === normKey(tocUrl));
      if (hit) return hit;
    }
    const dir = dirOf(here);
    // Mục lục là một file nằm ngay trong thư mục (52shuku: /kongbulingyi/<id>.html) → thư mục dùng chung cho nhiều truyện, không nhận diện truyện theo thư mục.
    const sharedDir = !!dir && !!tocUrl && dirOf(tocUrl) === dir && normKey(tocUrl) !== normKey(dir);
    if (dir && !sharedDir) {
      const hit = reg.find((k) => normKey(k) === normKey(dir) || normKey(dirOf(k) || '') === normKey(dir));
      if (hit) return hit;
    }
    if (!s.isTocPage) {
      for (const k of reg) {
        const toc = await store.get(K.toc(k), []);
        if (toc.some((c) => C.stripHash(c.url) === here)) return k;
      }
    }
    const name = s.pageTitle;
    if (name && name !== 'Truyện') {
      for (const k of reg) {
        const info = await store.get(K.book(k), null);
        if (info && info.origin === location.origin && info.title === name) return k;
      }
    }
    return tocUrl || (dir ? `${dir}index.html` : here);
  }

  /** Nội dung chương nằm trong storage của extension (mỗi chương một key) → tải thêm hay xuất file lúc nào cũng được. */
  async function saveChapter(url, page) {
    const title = page.title || `Chương ${Object.keys(s.chap).length + 1}`;
    const old = s.chap[url];
    const k = old ? bodyKey(old, url) : K.bodyUrl(s.bookKey, url); // tải lại → ghi đè đúng chỗ cũ
    await store.set(k, { url, title, paragraphs: page.paragraphs, blocks: page.blocks });
    s.chap[url] = { t: title, k, at: new Date().toISOString(), v: SCRAPE_V };
    const idx = await store.get(K.idx, {});
    idx[url] = s.bookKey;
    await store.set(K.idx, idx);
    await persistMeta();
  }

  function download(fileName, data, mime) {
    const u = URL.createObjectURL(new Blob([data], { type: mime }));
    const a = document.createElement('a');
    a.href = u; a.download = fileName;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 15000);
  }

  /** Gom các chương đã lưu (tất cả, hoặc chỉ những URL được chọn) thành MỘT file .epub theo thứ tự mục lục; chương ngoài mục lục theo thứ tự lưu. */
  async function exportBook(onlyUrls) {
    await verifyChapters();
    const only = onlyUrls && new Set(onlyUrls);
    const entries = Object.entries(s.chap).filter(([u]) => !only || only.has(u));
    if (!entries.length) return;
    const order = new Map(s.toc.map((c, i) => [C.stripHash(c.url), i]));
    entries.sort(([ua, a], [ub, b]) => {
      const oa = order.has(ua); const ob = order.has(ub);
      if (oa && ob) return order.get(ua) - order.get(ub);
      if (oa !== ob) return oa ? -1 : 1;
      return String(a.at).localeCompare(String(b.at));
    });
    say('Đang gom file…');
    const chapters = [];
    let missing = 0;
    for (let i = 0; i < entries.length; i += READ_BATCH) {
      const keys = entries.slice(i, i + READ_BATCH).map(([u, c]) => bodyKey(c, u));
      const got = await chrome.storage.local.get(keys);
      keys.forEach((k, j) => {
        const want = entries[i + j][0];
        if (got[k] && C.stripHash(got[k].url) === want) chapters.push(got[k]); else missing += 1;
      });
    }
    if (!chapters.length) { say(`⚠ Cả ${missing} chương đều mất nội dung — bấm “Khôi phục chương mất” rồi tải lại.`); return; }
    const suffix = only ? `-${chapters.length}ch` : '';
    const fileName = `${C.safeName(s.info.title)}${suffix}.epub`;
    const cover = s.cover ? { mime: s.cover.mime, data: fromB64(s.cover.b64) } : null;
    const volByUrl = new Map(s.toc.map((c) => [C.stripHash(c.url), c.vol]));
    chapters.forEach((c) => { const v = volByUrl.get(C.stripHash(c.url)); if (v) c.vol = v; });
    const bytes = await C.buildEpub({ title: s.info.title, bookKey: s.bookKey, genres: s.info.genres, description: s.info.description, cover, chapters });
    download(fileName, bytes, 'application/epub+zip');
    say(`Đã xuất ${chapters.length} chương → ${fileName}${missing ? `\n⚠ ${missing} chương mất nội dung — bấm “Khôi phục chương mất” rồi tải lại chúng.` : '\nDữ liệu vẫn còn trong extension, có thể tải thêm chương rồi xuất lại.'}`);
  }

  /** Truyện ngắn: đóng gói riêng trang đang mở thành EPUB 1 chương — không đụng kho/mục lục của truyện (tuyển tập) đang theo dõi. */
  async function exportShort() {
    const st = s.short;
    try {
      const bytes = await C.buildEpub({ title: st.title, author: st.author, bookKey: st.url, chapters: [st] });
      const fileName = `${C.safeName(st.title)}.epub`;
      download(fileName, bytes, 'application/epub+zip');
      say(`Đã xuất truyện ngắn (1 chương) → ${fileName}`);
    } catch (err) {
      say(`⚠ Không xuất được EPUB: ${err.message}`);
    }
  }

  // ---------- nhập EPUB ----------
  /** Đổ chương của một EPUB vào kho + mục lục. Chương đã lưu được giữ nguyên; chương chưa có thì thêm; mục lục chưa có thì lấy theo EPUB.
   *  Khớp chương theo URL gốc (EPUB do extension xuất), không có thì theo tiêu đề mục lục; còn lại thêm cuối mục lục với URL tạm. */
  async function importEpub(file) {
    s.running = true;
    try {
      say(`Đang đọc “${file.name}”…`);
      const book = await C.parseEpub(new Uint8Array(await file.arrayBuffer()));
      if (!book.chapters.length) { say('⚠ Không thấy chương nào trong EPUB này.'); s.running = false; return; }
      const tocByUrl = new Map(s.toc.map((c) => [C.stripHash(c.url), c]));
      const normTitle = (x) => C.squeezeSpaces(x);
      const tocByTitle = new Map();
      s.toc.forEach((c) => { const k = normTitle(c.title); if (!tocByTitle.has(k)) tocByTitle.set(k, c); });
      const used = new Set();
      const tag = (C.cleanText(s.bookKey).length * 7919 + book.chapters.length).toString(36);
      const items = [];
      book.chapters.forEach((ch, i) => {
        let url = ch.url ? C.stripHash(ch.url) : '';
        if (!url || !tocByUrl.has(url)) {
          const hit = !url ? tocByTitle.get(normTitle(ch.title)) : null;
          if (hit && !used.has(C.stripHash(hit.url))) url = C.stripHash(hit.url);
          else if (!url) url = `epub://${tag}/${i + 1}`;
        }
        if (used.has(url)) return;
        used.add(url);
        items.push({ url, title: ch.title, paragraphs: ch.paragraphs, blocks: ch.blocks });
      });
      let added = 0;
      let skipped = 0;
      let newToc = 0;
      for (let i = 0; i < items.length; i += 50) {
        const part = items.slice(i, i + 50);
        const out = {};
        part.forEach((it) => {
          if (s.chap[it.url]) { skipped += 1; return; }
          const k = K.bodyUrl(s.bookKey, it.url);
          out[k] = { url: it.url, title: it.title, paragraphs: it.paragraphs, blocks: it.blocks };
          s.chap[it.url] = { t: it.title, k, at: new Date().toISOString() };
          added += 1;
        });
        if (Object.keys(out).length) await chrome.storage.local.set(out);
        say(`Đang nhập EPUB… ${Math.min(i + 50, items.length)}/${items.length}`);
      }
      // Mục lục: giữ mục lục hiện có, thêm các chương EPUB chưa có (cuối danh sách).
      const toc = s.toc.slice();
      items.forEach((it) => { if (!tocByUrl.has(it.url)) { toc.push({ title: it.title, url: it.url }); newToc += 1; } });
      s.toc = toc;
      await store.set(K.toc(s.bookKey), toc);
      const idx = await store.get(K.idx, {});
      items.forEach((it) => { idx[it.url] = s.bookKey; });
      await store.set(K.idx, idx);
      if (!s.info.title || s.info.title === 'Truyện') s.info.title = book.title || s.info.title;
      if (book.cover && !s.cover) await saveCover(book.cover.mime, book.cover.data);
      if (book.genres && book.genres.length && !(s.info.genres || []).length) s.info.genres = book.genres;
      if (book.description && !s.info.description) s.info.description = book.description;
      await persistMeta();
      s.running = false;
      const missing = s.toc.filter((c) => !s.chap[c.url]).length;
      say(`Đã nhập EPUB: +${added} chương mới, ${skipped} chương đã có (giữ nguyên), +${newToc} mục mới trong mục lục.\n${missing ? `Còn ${missing} chương chưa có nội dung — chọn “Chọn chưa tải” rồi tải.` : 'Mục lục đã đủ chương.'}`);
    } catch (err) {
      s.running = false;
      say(`⚠ Không nhập được EPUB: ${err.message}`);
    }
  }

  /** Đối chiếu danh sách chương với nội dung thật trong kho: bỏ mục không còn nội dung (để tải lại được),
   *  nhặt lại nội dung mồ côi (của truyện này hoặc khớp mục lục) bị mất khỏi danh sách. */
  /** Đọc lại nội dung thật của từng chương “đã lưu”: thiếu / sai URL / rỗng → bỏ khỏi danh sách (mất dấu ✓). Trả về số mục bị bỏ. */
  async function verifyChapters() {
    const ents = Object.entries(s.chap);
    let dropped = 0;
    for (let i = 0; i < ents.length; i += READ_BATCH) {
      const part = ents.slice(i, i + READ_BATCH);
      const keys = part.map(([u, c]) => bodyKey(c, u));
      const got = await chrome.storage.local.get(keys);
      part.forEach(([u], j) => {
        const b = got[keys[j]];
        if (!b || C.stripHash(b.url) !== u || !b.paragraphs || !b.paragraphs.length) { delete s.chap[u]; dropped += 1; }
      });
    }
    if (dropped) await store.set(K.chap(s.bookKey), s.chap);
    return dropped;
  }

  /** Chạy lại quy trình xử lý (bỏ khoảng trắng → dọn link) trên nội dung đã lưu; ghi lại chương thay đổi, bỏ đoạn rỗng. */
  async function refilter() {
    s.running = true;
    let changed = 0;
    let removed = 0;
    try {
      say('Đang lọc lại nội dung đã lưu…');
      const ents = Object.entries(s.chap);
      for (let i = 0; i < ents.length; i += READ_BATCH) {
        const part = ents.slice(i, i + READ_BATCH);
        const keys = part.map(([u, c]) => bodyKey(c, u));
        const got = await chrome.storage.local.get(keys);
        const out = {};
        keys.forEach((k) => {
          const b = got[k];
          if (!b) return;
          let blocks = (b.blocks && b.blocks.length ? b.blocks : (b.paragraphs || []).map((text) => ({ tag: 'p', text })))
            .map((x) => ({ tag: x.tag, text: C.cleanText(x.text) })).filter((x) => x.text);
          blocks = C.dedupeBlocks(blocks);
          const title = C.cleanTitle(b.title || '') || b.title;
          const same = title === b.title && blocks.length === (b.paragraphs || []).length && blocks.every((x, j) => x.text === b.paragraphs[j]);
          if (same) return;
          removed += (b.paragraphs || []).length - blocks.length;
          changed += 1;
          out[k] = { ...b, title, paragraphs: blocks.map((x) => x.text), blocks };
        });
        if (changed) await chrome.storage.local.set(out);
      }
      // Tiêu đề trong mục lục, tên truyện và nhãn chương cũng được dọn.
      let titles = 0;
      s.toc.forEach((c) => { const n = C.cleanTitle(c.title) || c.title; if (n !== c.title) { c.title = n; titles += 1; } });
      Object.values(s.chap).forEach((c) => { if (c.t) c.t = C.cleanTitle(c.t) || c.t; });
      const bt = C.cleanTitle(s.info.title) || s.info.title;
      if (bt !== s.info.title) { s.info.title = bt; titles += 1; }
      if (titles) { await store.set(K.toc(s.bookKey), s.toc); await persistMeta(); }
      say(`Đã lọc xong: sửa ${changed} chương, bỏ ${removed} đoạn rỗng.${titles ? ` Dọn ${titles} tiêu đề.` : ''} Xuất lại EPUB để có bản sạch.`);
    } catch (err) {
      say(`⚠ Lỗi khi lọc: ${err.message}`);
    }
    s.running = false;
    render();
  }

  async function recover() {
    s.running = true;
    try {
      say('Đang quét kho extension…');
      const ls = chrome.storage.local;
      const dropped = await verifyChapters();
      const all = ls.getKeys ? await ls.getKeys() : Object.keys(await ls.get(null));
      const bodies = all.filter((k) => k.startsWith('hn:body:'));
      const mine = `hn:body:${s.bookKey}`;
      const tocUrls = new Set(s.toc.map((c) => C.stripHash(c.url)));
      let found = 0;
      for (let i = 0; i < bodies.length; i += READ_BATCH) {
        const keys = bodies.slice(i, i + READ_BATCH);
        const got = await ls.get(keys);
        keys.forEach((k) => {
          const b = got[k];
          if (!b || !b.url) return;
          const u = C.stripHash(b.url);
          if (s.chap[u]) return;
          if (k.startsWith(`${mine}#`) || k.startsWith(`${mine}@`) || tocUrls.has(u)) {
            s.chap[u] = { t: b.title, k, at: new Date().toISOString() };
            found += 1;
          }
        });
      }
      await persistMeta();
      s.running = false;
      say(`Khôi phục xong: nhặt lại ${found} chương, bỏ ${dropped} mục mất nội dung (sẽ hiện chưa ✓ để tải lại).`);
    } catch (err) {
      s.running = false;
      say(`⚠ Lỗi khi khôi phục: ${err.message}`);
    }
  }

  // ---------- vòng tải tuần tự ----------
  /** Đánh dấu chương đang tải: danh sách tự nhảy sang đúng trang (nếu phân trang) và cuộn tới dòng đó. */
  function markCurrent(url) {
    s.current = url;
    s.follow = true;
    const i = s.toc.findIndex((c) => c.url === url);
    if (i >= 0 && !s.filter.trim()) s.offset = Math.floor(i / LIST_PAGE) * LIST_PAGE;
  }

  /** Một lượt tải là một “job” tuần tự hoá được (lưu qua background khi phải tải lại trang):
   *  mode 'list' → queue các chương còn lại (chương đầu là chương đang tải); mode 'follow' → followUrl + seen (lần theo 下一章). */
  function newJob(mode, extra) {
    return { v: 1, mode, bookKey: s.bookKey, origin: location.origin, got: 0, reloads: 0, failUrl: null, failCount: 0, ...extra };
  }
  function nextTask(job) {
    const url = job.mode === 'list' ? (job.queue[0] && job.queue[0].url) : job.followUrl;
    if (!url) return null;
    const title = job.mode === 'list' ? job.queue[0].title : '';
    return { url, title, force: !!job.force, live: C.stripHash(url) === here && !!s.livePage };
  }
  function advance(job, page) {
    if (job.mode === 'list') { job.queue.shift(); return; }
    job.seen = [...(job.seen || []), job.followUrl].slice(-300);
    job.followUrl = page.next && !job.seen.includes(page.next) ? page.next : null;
  }

  /** Chờ `ms` (bấm Dừng thì thôi), mỗi giây cập nhật dòng trạng thái. @returns false nếu đã dừng. */
  async function countdown(ms, text) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (s.stop) return false;
      say(text(Math.ceil((until - Date.now()) / 1000)));
      await sleep(Math.min(1000, until - Date.now()));
    }
    return !s.stop;
  }

  /** Lưu job rồi nhờ background tải lại cả tab. @returns true nếu trang sắp tải lại (vòng tải hiện tại kết thúc tại đây). */
  async function reloadForSession(job, d, blocked) {
    Object.assign(job, { failUrl: d.failUrl, failCount: d.failCount, reloads: d.reloads });
    job.fast = { ok: s.fast.ok, pending: s.fast.pending, lastUrl: s.fast.last ? s.fast.last.url : s.fast.lastUrl };
    const why = blocked ? 'Bị trang kiểm tra bot chặn' : 'Không đọc được chương';
    const ok = await countdown(d.delay, (sec) => `${why} — tải lại trang để lấy phiên mới sau ${sec}s (lần ${d.failCount}/${C.RELOAD.perChapter} cho chương này)…`);
    if (!ok) return false;
    job.reloadAt = Date.now();
    say('Đang tải lại trang…');
    job.reloadUrl = C.reloadUrl(location.href);
    const r = await bg({ type: 'job:reload', job, url: job.reloadUrl });
    if (!r || r.error) { say(`⚠ Không tải lại được trang: ${(r && r.error) || 'background không phản hồi'}`); return false; }
    return true;
  }

  async function runLoop(job) {
    s.running = true; s.stop = false; s.job = job; s.prefetch = new Map(); s.prefetchFrame = new Map();
    const fj = job.fast;
    // Sau khi tải lại trang: đường nhanh đang bật thì kiểm lại ngay ở chương kế (n=19 → mốc 20), chương chờ kiểm vẫn được giữ.
    s.fast = fj ? { ok: fj.ok, n: fj.ok ? 19 : 0, pending: fj.pending || [], last: null, lastUrl: fj.lastUrl || null } : { ok: null, n: 0, pending: [], last: null, lastUrl: null };
    s.fastNote = '';
    let got = job.got || 0;
    let reason = '';
    let first = true;
    try {
      while (true) {
        const t = nextTask(job);
        if (!t) { reason = job.doneNote || 'Hết danh sách.'; break; }
        if (s.stop) { reason = 'Đã dừng.'; break; }
        let page = null;
        if (t.live) {
          markCurrent(t.url); await settle(document); page = C.extractPage(document, here); s.livePage = page;
          if (page.challenge || !page.paragraphs.length) page = null;
        }
        if (!page) {
          const prefetched = s.prefetch.has(t.url) || s.prefetchFrame.has(t.url);
          if (!first && !prefetched) await sleep(DELAY_MIN + Math.floor(Math.random() * DELAY_JITTER));
          if (s.stop) { reason = 'Đã dừng.'; break; }
          // Đường nhanh + danh sách: bắn song song cả lượt 10 chương, các chương sau lấy từ bộ nhớ đệm (nghỉ ngẫu nhiên chỉ giữa các lượt).
          if (job.mode === 'list' && s.fast.ok && !prefetched && (s.fast.n + 1) % 20 !== 0) {
            s.prefetch.clear();
            job.queue.slice(0, s.batch).forEach((c, i) => {
              if (i > 0 && (s.fast.n + 1 + i) % 20 === 0) return; // chương tới mốc kiểm chứng sẽ đi đường chuẩn
              if (C.stripHash(c.url) === here || (s.chap[c.url] && !job.force)) return;
              s.prefetch.set(c.url, loadViaFetch(c.url).catch(() => null));
            });
          } else if (job.mode === 'list' && s.fast.ok === false && !prefetched) {
            // Đường nhanh tắt (fetch không giải mã được) → mở song song tối đa s.batch iframe, các chương sau lấy kết quả từ đây.
            s.prefetchFrame.clear();
            job.queue.slice(0, s.batch).forEach((c) => {
              if (C.stripHash(c.url) === here || (s.chap[c.url] && !job.force)) return;
              s.prefetchFrame.set(c.url, loadViaFrame(c.url).catch(() => null));
            });
          }
          markCurrent(t.url);
          say(`Đang tải: ${t.title || t.url}`);
          page = await loadPage(t.url);
          first = false;
          if (!page || page.challenge || !page.paragraphs.length) {
            const blocked = !!(page && page.challenge);
            if (s.autoReload) {
              const d = C.reloadDecision(job, t.url);
              if (d.reload) {
                job.got = got;
                if (await reloadForSession(job, d, blocked)) return; // trang đang tải lại → bản chèn mới sẽ tải tiếp
                reason = s.stop ? 'Đã dừng.' : s.msg;
                break;
              }
              reason = d.reason === 'chapter'
                ? `⚠ Đã tải lại trang ${d.tries} lần mà chương này vẫn ${blocked ? 'bị chặn' : 'không đọc được'} — đã dừng.`
                : `⚠ Đã tải lại trang ${C.RELOAD.perRun} lần trong lượt này — đã dừng để tránh lặp vô hạn.`;
            } else {
              reason = blocked
                ? '⚠ Gặp trang kiểm tra bot — đã dừng. Hãy mở trang, qua kiểm tra như bình thường rồi bấm tải tiếp.'
                : '⚠ Không đọc được chương này (rỗng/lỗi) — đã dừng.';
            }
            break;
          }
        }
        first = false;
        if (!s.chap[t.url] || t.force) { await saveChapter(t.url, page); got += 1; }
        s.sel.delete(t.url); // đã tải xong → tự bỏ chọn
        if (job.failUrl === t.url) { job.failUrl = null; job.failCount = 0; }
        advance(job, page);
        say(`Đã lưu ${got} chương mới… (${Object.keys(s.chap).length} tổng)${s.fast.ok ? ` · chế độ nhanh (${s.batch} chương/lượt)` : s.fast.ok === false ? ` · iframe song song ${s.batch} chương/lượt (${s.fast.why || 'đường nhanh tắt'})` : ''}${job.reloads ? ` · đã tải lại trang ${job.reloads} lần` : ''}`);
      }
    } catch (err) {
      reason = `⚠ Lỗi: ${err && err.message ? err.message : err}`;
    }
    try { await finalCheck(); } catch (err) { /* kiểm cuối lỗi → bỏ qua */ }
    s.prefetch.clear(); s.prefetchFrame.clear();
    bg({ type: 'job:clear' });
    s.running = false;
    s.current = null;
    s.job = null;
    say(`${reason} (+${got} chương, đã lưu trong extension)${s.fastNote ? `\n${s.fastNote}` : ''}`.trim());
  }

  /** Bản chèn sau khi tự tải lại trang: đợi trang kiểm tra (nếu có) của site chạy xong rồi tải tiếp job.
   *  Kiểm tra cần người thao tác (captcha) thì báo và chờ người dùng — extension không bấm hộ. */
  async function resumeJob(job) {
    s.running = true; s.stop = false; s.job = job;
    while (C.isBlockedDoc(document, here)) {
      const waited = Date.now() - (job.reloadAt || 0);
      if (s.stop) { await bg({ type: 'job:clear' }); s.running = false; s.job = null; say('Đã dừng.'); return; }
      if (waited > C.RELOAD.resumeTimeoutMs) {
        await bg({ type: 'job:clear' }); s.running = false; s.job = null;
        say('⚠ Trang kiểm tra vẫn chưa qua sau 3 phút — đã dừng. Qua kiểm tra rồi bấm tải tiếp (chương đã lưu được bỏ qua).');
        return;
      }
      say(waited > C.RELOAD.needUserMs
        ? '⚠ Trang đang hiện kiểm tra bot cần bạn thao tác — hãy qua kiểm tra, extension sẽ tự tải tiếp.'
        : 'Đã tải lại trang — đang chờ kiểm tra của site chạy xong…');
      await sleep(1000);
    }
    // Trang bình thường trở lại: bỏ job khỏi background (người dùng có đi trang khác cũng không bị chèn lại), giữ trong bộ nhớ để tải tiếp.
    await bg({ type: 'job:clear' });
    say(`Đã tải lại trang (lần ${job.reloads}) — tải tiếp…`);
    runLoop(job);
  }

  /** Tải các chương đang tick (theo thứ tự mục lục). force=true → tải lại và ghi đè cả chương đã lưu. */
  async function startSelected(force) {
    if (!force) { s.running = true; say('Đang kiểm tra nội dung các chương đã lưu…'); const d = await verifyChapters(); s.running = false; if (d) say(`Đã bỏ ${d} chương mất nội dung khỏi danh sách đã lưu.`); }
    const all = s.toc.filter((c) => s.sel.has(c.url) && (force || !s.chap[c.url]));
    const queue = all.filter((c) => !c.url.startsWith('epub://')); // chương nhập từ EPUB không có link web để tải lại
    if (all.length > queue.length) say(`Bỏ qua ${all.length - queue.length} chương nhập từ EPUB (không có link gốc).`);
    if (!queue.length) { say('Không có chương nào cần tải trong phần đã chọn.'); return; }
    runLoop(newJob('list', { queue: queue.map((c) => ({ url: c.url, title: c.title })), force: !!force, doneNote: 'Xong các chương đã chọn.' }));
  }

  function startFollow() {
    runLoop(newJob('follow', { followUrl: here, seen: [], doneNote: 'Hết truyện (không còn link “下一章”).' }));
  }

  // ---------- mục lục ----------
  /** Dán mục lục thủ công → ghép/thay vào mục lục, tick sẵn các chương chưa tải (= hàng đợi tải). */
  async function applyPastedToc(replace) {
    const list = C.parsePastedToc(s.pasteHtml, s.pasteText, here);
    if (!list.length) { say('⚠ Không nhận ra chương nào (cần link cùng trang web). Copy cả vùng mục lục trên trang — không copy bằng “Chọn tất cả” văn bản trần.'); return; }
    const old = new Map(s.toc.map((c) => [c.url, c]));
    let added = 0;
    if (replace) {
      s.toc = list.map((c) => { const o = old.get(c.url); return o ? { ...o, title: c.title, ...(c.vol ? { vol: c.vol } : {}) } : (added += 1, c); });
      await clearUndo();
    } else {
      const toc = s.toc.slice();
      list.forEach((c) => { if (!old.has(c.url)) { toc.push(c); added += 1; } });
      s.toc = toc;
    }
    await store.set(K.toc(s.bookKey), s.toc);
    const idx = await store.get(K.idx, {});
    s.toc.forEach((c) => { idx[c.url] = s.bookKey; });
    await store.set(K.idx, idx);
    await persistMeta();
    s.sel.clear();
    const queued = selectUnsaved();
    s.pasteOpen = false; s.pasteText = ''; s.pasteHtml = '';
    const firstUnsaved = s.toc.findIndex((c) => !s.chap[c.url]);
    s.from = firstUnsaved >= 0 ? firstUnsaved + 1 : 1;
    say(`Đã dán ${list.length} chương (${added} mới) → mục lục ${s.toc.length} chương. Hàng đợi: ${queued} chương chưa tải đã được tick — bấm “Tải” để bắt đầu.`);
  }

  // ---------- sắp xếp chương ----------
  async function setTocOrder(list) {
    s.toc = list;
    s.lastClick = -1; s.offset = 0;
    await store.set(K.toc(s.bookKey), list);
    const u = list.findIndex((c) => !s.chap[c.url]);
    s.from = u >= 0 ? u + 1 : 1;
  }
  async function clearUndo() { s.undo = []; await store.remove(K.tocUndo(s.bookKey)); }

  async function sortToc() {
    const r = C.sortChapters(s.toc);
    if (!r.numbered) { say('⚠ Không đọc được số chương trong tên nào — giữ nguyên thứ tự.'); return; }
    if (!r.moved) { say('Mục lục đã đúng thứ tự theo tên chương.'); return; }
    if (r.duplicates > r.numbered * 0.1 && !confirm(`${r.duplicates} chương trùng số trong cùng một quyển — có thể thiếu thông tin quyển nên các quyển sẽ bị trộn vào nhau. Vẫn sắp xếp? (Có thể hoàn tác.)`)) return;
    s.undo = [...s.undo, s.toc.map((c) => c.url)].slice(-UNDO_MAX);
    await store.set(K.tocUndo(s.bookKey), s.undo); // lưu bản cũ TRƯỚC khi ghi đè
    await setTocOrder(r.list);
    say(`Đã sắp xếp lại mục lục: ${r.moved} chương đổi vị trí${r.numbered < s.toc.length ? ` · ${s.toc.length - r.numbered} chương không có số đi theo chương đứng trước` : ''}. Sai thì bấm “Hoàn tác sắp xếp”.`);
  }

  async function undoSort() {
    if (!s.undo.length) return;
    const urls = s.undo[s.undo.length - 1];
    await setTocOrder(C.restoreOrder(s.toc, urls));
    s.undo = s.undo.slice(0, -1);
    await store.set(K.tocUndo(s.bookKey), s.undo);
    say(`Đã khôi phục thứ tự trước lần sắp xếp${s.undo.length ? ` (còn hoàn tác được ${s.undo.length} bước)` : ''}.`);
  }

  async function loadToc(force) {
    if (!force && s.toc.length) return;
    let list = [];
    let catDoc = null; let catUrl = here;
    const ixBid = C.ixdzsBookId(here);
    try {
      if (ixBid) { // ixdzs8: HTML chỉ có chương mới nhất + chương mẫu → lấy mục lục đầy đủ từ API
        say('Đang tải mục lục…');
        const res = await fetch('/novel/clist/', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `bid=${ixBid}` });
        if (res.status === 403 || res.status === 429) { say('⚠ Trang bị kiểm tra bot — hãy qua kiểm tra rồi bấm lại.'); return; }
        list = C.parseIxdzsToc(await res.json(), ixBid, location.origin);
        if (s.isTocPage) catDoc = document;
        else if (s.tocUrl) { // trang chương: lấy thêm trang truyện chỉ để đọc bìa/giới thiệu/thể loại (không bắt buộc)
          try { catDoc = new DOMParser().parseFromString(await htmlOf(await fetch(s.tocUrl, { credentials: 'include' })), 'text/html'); catUrl = s.tocUrl; } catch (e) { catDoc = null; }
        }
      } else if (s.isTocPage) { list = C.parseToc(document, here); catDoc = document; }
      else if (s.tocUrl) {
        say('Đang tải mục lục…');
        const res = await fetch(s.tocUrl, { credentials: 'include' });
        const html = await htmlOf(res);
        if (res.status === 403 || res.status === 429 || C.isChallengeHtml(html)) { say('⚠ Trang mục lục bị kiểm tra bot — hãy mở nó, qua kiểm tra rồi bấm lại.'); return; }
        catDoc = new DOMParser().parseFromString(html, 'text/html'); catUrl = s.tocUrl;
        list = C.parseToc(catDoc, s.tocUrl);
      } else { say('Không tìm thấy link mục lục (目录) ở trang này — mở trang mục lục rồi bấm lại.'); return; }
    } catch (err) { say(`⚠ Không tải được mục lục: ${err.message}`); return; }
    if (!list.length) { say('Không nhận ra danh sách chương trong mục lục này.'); return; }
    s.toc = list;
    await store.set(K.toc(s.bookKey), list);
    await clearUndo();
    const firstUnsaved = list.findIndex((c) => !s.chap[c.url]);
    s.from = firstUnsaved >= 0 ? firstUnsaved + 1 : 1;
    if (catDoc) await applyCatalogMeta(catDoc, catUrl);
    say(`Mục lục: ${list.length} chương${s.info.genres && s.info.genres.length ? ` · ${s.info.genres.join(', ')}` : ''}${s.cover ? ' · đã có bìa' : ''}${s.info.description ? ' · đã có giới thiệu' : ''}.`);
  }

  async function forget() {
    if (!confirm('Xóa toàn bộ chương đã lưu của truyện này khỏi extension? (File đã tải xuống không bị xóa)')) return;
    const bodyKeys = Object.entries(s.chap).map(([u, c]) => bodyKey(c, u));
    await chrome.storage.local.remove(bodyKeys);
    await Promise.all([K.book, K.chap, K.buf, K.toc, K.tocUndo].map((k) => store.remove(k(s.bookKey))));
    await store.set(K.reg, (await loadRegistry()).filter((k) => k !== s.bookKey));
    s.chap = {}; s.toc = []; s.undo = [];
    say('Đã xóa dữ liệu truyện.');
  }

  // ---------- khởi tạo ----------
  async function init() {
    const ui = await store.get(K.ui, {});
    if (ui.tab === 'read' || ui.tab === 'dl') s.tab = ui.tab;
    if (ui.autoReload === false) s.autoReload = false;
    s.batchBy = ui.batchBy && typeof ui.batchBy === 'object' ? ui.batchBy : {};
    s.batch = C.batchFor(location.origin, s.batchBy);
    let job = await bg({ type: 'job:get' });
    if (job && (job.origin !== location.origin || !job.bookKey)) { await bg({ type: 'job:clear' }); job = null; } // người dùng đã sang site khác
    HN().onChange(() => { if (s.tab === 'read') render(); });
    if (ui.mode) HN().setMode(ui.mode);
    if (ui.reader) HN().enable();
    await settle(document);
    const page = C.extractPage(document, here);
    s.isTocPage = C.looksLikeToc(document, here);
    const hasContent = !s.isTocPage && C.han(page.paragraphs.join('')) > 100;
    s.livePage = hasContent ? page : null;
    s.short = C.shortStory(document, here);
    s.tocUrl = hasContent ? C.findTocUrl(document, here) : null;
    if (s.tocUrl === here) { s.isTocPage = true; s.livePage = null; s.tocUrl = null; }
    s.pageTitle = C.guessBookTitle(document.title, s.isTocPage ? '' : page.title, document); // trang mục lục: h1 chính là tên truyện, không phải tên chương
    s.bookKey = job ? job.bookKey : await resolveBookKey(); // tải lại giữa lượt: giữ đúng truyện (trang kiểm tra không cho biết truyện nào)
    s.info = await store.get(K.book(s.bookKey), null) || {
      title: s.pageTitle, origin: location.origin, bookKey: s.bookKey, parts: 0,
    };
    s.chap = await store.get(K.chap(s.bookKey), {});
    await loadCover();
    // Di trú bộ đệm của bản cũ (chương chờ xuất) vào kho chương.
    const legacy = await store.get(K.buf(s.bookKey), []);
    for (const c of legacy) if (!s.chap[c.url]) await saveChapter(c.url, c);
    if (legacy.length) await store.remove(K.buf(s.bookKey));
    s.toc = await store.get(K.toc(s.bookKey), []);
    s.undo = await store.get(K.tocUndo(s.bookKey), []);
    if (s.isTocPage && !s.toc.length) await loadToc(false);
    else if (!job && !s.cover && (s.isTocPage || s.tocUrl)) { // bắt đầu truyện đã có mục lục nhưng chưa có bìa/thể loại
      try {
        if (s.isTocPage) await applyCatalogMeta(document, here);
        else { const r = await fetch(s.tocUrl, { credentials: 'include' }); const h = await htmlOf(r); if (r.ok && !C.isChallengeHtml(h)) await applyCatalogMeta(new DOMParser().parseFromString(h, 'text/html'), s.tocUrl); }
      } catch (e) { /* bỏ qua */ }
    }
    const here1 = s.toc.findIndex((c) => C.stripHash(c.url) === here);
    if (here1 >= 0) s.from = here1 + 1;
    else if (s.toc.length) { const u = s.toc.findIndex((c) => !s.chap[c.url]); s.from = u >= 0 ? u + 1 : 1; }
    const lost = await verifyChapters();
    if (lost) s.msg = `Đã kiểm tra: ${lost} chương mất nội dung → bỏ dấu ✓, hãy chọn lại để tải. Bấm “Khôi phục chương mất” để nhặt lại nếu còn trong kho.`;
    else if (Object.keys(s.chap).length) s.msg = `Đã có ${Object.keys(s.chap).length} chương lưu trong extension — tải thêm hoặc bấm “Tải xuống truyện”.`;
    const picked = selectUnsaved();
    if (picked && !job) s.msg = `${s.msg ? `${s.msg}\n` : ''}Đã tự chọn ${picked} chương chưa tải — bấm tải để bắt đầu.`;
    if (job) { s.tab = 'dl'; resumeJob(job); return; }
    render();
  }

  window.__hoanguPanel = { toggle() { host.style.display = host.style.display === 'none' ? '' : 'none'; } };
  init();
}());
