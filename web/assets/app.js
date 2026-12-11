/* 番茄书库 · Tomato Desk — front-end
   Talks to Tomato-Novel-Downloader's local web API through the launcher proxy. */

(() => {
  'use strict';

  /* ---------- tiny helpers ---------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const stripHTML = (v) => String(v ?? '').replace(/<[^>]*>/g, '');
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  const VIEW_META = {
    search: ['找书', '发现'],
    tasks: ['任务', '下载队列'],
    library: ['书库', '本地文件'],
    phone: ['手机', '内网访问'],
    updates: ['更新', '追更检查'],
    history: ['历史', '下载记录'],
    settings: ['设置', '输出与网络'],
  };
  const VIEWS = Object.keys(VIEW_META);

  // 两套页面共用这套逻辑：mobile.html 是手机版骨架，窄屏行为一律按「抽屉」处理。
  const isMobileUi = () => (document.body && document.body.dataset.ui) === 'mobile';
  const isNarrow = () => (isMobileUi()
    ? window.innerWidth < 1024
    : window.matchMedia('(max-width: 760px)').matches);

  function copyText(text, msg = '已复制') {
    const done = () => toast(msg, 'ok');
    const fallback = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, ta.value.length);
        document.execCommand('copy');
        ta.remove();
        done();
      } catch (err) {
        toast('复制失败，请手动选择链接', 'bad');
      }
    };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else {
      fallback();
    }
  }

  const PALETTES = [
    { bg: '#14231C', ink: '#ECEFE4', line: 'rgba(236,239,228,.30)' },
    { bg: '#22392C', ink: '#F0EBDD', line: 'rgba(240,235,221,.28)' },
    { bg: '#3A2A24', ink: '#F4E9D9', line: 'rgba(244,233,217,.26)' },
    { bg: '#1E2C3A', ink: '#E9EEF2', line: 'rgba(233,238,242,.26)' },
    { bg: '#3B2433', ink: '#F1E7EE', line: 'rgba(241,231,238,.25)' },
    { bg: '#2E2A1F', ink: '#F2EDD8', line: 'rgba(242,237,216,.28)' },
  ];

  const S = {
    view: 'search',
    status: null,
    local: null,
    config: null,
    jobs: [],
    jobsLoaded: false,
    selected: null,
    preview: null,
    previewLoading: false,
    previewError: '',
    previewToken: 0,
    results: [],
    searchQuery: '',
    searching: false,
    searchError: '',
    searchNote: '',
    searchAlt: '',
    sheet: false,
    library: { path: '', items: [], running: false, loaded: false, error: '', filter: '', view: localStorage.getItem('td.libview') || 'grid', token: 0, total: 0 },
    updates: { data: null, loading: false, error: '', token: 0, startedOnce: false },
    history: { items: [], loading: false, error: '', q: '', token: 0 },
    settings: null,
    draft: null,
    settingsLoading: false,
    settingsError: '',
    settingsDirty: false,
    needRestart: false,
    gate: false,
    activeJobId: null,
    toastTimer: {},
  };

  const isAuthError = (e) => e && e.status === 401;

  class ApiError extends Error {
    constructor(message, status, payload) {
      super(message);
      this.status = status;
      this.payload = payload;
    }
  }

  async function api(path, opts = {}) {
    const { method = 'GET', body, headers = {}, ...rest } = opts;
    const h = { Accept: 'application/json', ...headers };
    let payloadBody;
    if (body !== undefined) {
      h['Content-Type'] = 'application/json';
      payloadBody = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetch(path, { method, body: payloadBody, headers: h, credentials: 'same-origin', ...rest });
    } catch (e) {
      throw new ApiError('无法连接本地服务', 0, null);
    }
    if (res.status === 401) {
      showGate();
      throw new ApiError('服务已上锁，请输入访问密码', 401, null);
    }
    const ct = res.headers.get('content-type') || '';
    let data = null;
    try { data = ct.includes('json') ? await res.json() : await res.text(); } catch { data = null; }
    if (!res.ok) {
      const msg = (data && (data.error || data.message)) || (typeof data === 'string' && data) || `请求失败（${res.status}）`;
      throw new ApiError(String(msg), res.status, data);
    }
    return data;
  }

  /* ---------- icons ---------- */
  function icon(name, cls = '') {
    const set = (typeof ICONS !== 'undefined' && ICONS) || (typeof window !== 'undefined' && window.ICONS) || {};
    const body = set[name] || '';
    return `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
  }
  function fillIcons(root = document) {
    $$('[data-icon]', root).forEach(el => {
      if (el.dataset.filled === '1') return;
      const name = el.dataset.icon;
      if (ICONS[name]) { el.innerHTML = icon(name); el.dataset.filled = '1'; }
    });
  }

  /* ---------- formatters ---------- */
  const fmtNum = (n) => {
    const x = Number(n);
    return Number.isFinite(x) ? x.toLocaleString('zh-CN') : '—';
  };
  const fmtWords = (n) => {
    const x = Number(n);
    if (!Number.isFinite(x) || x <= 0) return '—';
    if (x >= 1e8) return `${(x / 1e8).toFixed(x >= 1e9 ? 0 : 1)} 亿字`;
    if (x >= 1e4) return `${(x / 1e4).toFixed(x >= 1e5 ? 0 : 1)} 万字`;
    return `${x.toLocaleString('zh-CN')} 字`;
  };
  const fmtBytes = (n) => {
    const x = Number(n);
    if (!Number.isFinite(x) || x < 0) return '—';
    if (x < 1024) return `${x} B`;
    if (x < 1024 ** 2) return `${(x / 1024).toFixed(1)} KB`;
    if (x < 1024 ** 3) return `${(x / 1024 ** 2).toFixed(1)} MB`;
    return `${(x / 1024 ** 3).toFixed(2)} GB`;
  };
  const fmtScore = (v) => {
    const x = Number(v);
    if (!Number.isFinite(x) || x <= 0) return '';
    return x.toFixed(1);
  };
  const fmtWhen = (v) => {
    if (!v) return '—';
    let d;
    if (typeof v === 'number') d = new Date(v < 1e12 ? v * 1000 : v);
    else d = new Date(v);
    if (Number.isNaN(d.getTime())) return String(v);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  const relTime = (ms) => {
    if (!ms) return '—';
    const t = Number(ms) < 1e12 ? Number(ms) * 1000 : Number(ms);
    const diff = Date.now() - t;
    if (!Number.isFinite(diff)) return '—';
    if (diff < 60e3) return '刚刚';
    if (diff < 3600e3) return `${Math.floor(diff / 60e3)} 分钟前`;
    if (diff < 86400e3) return `${Math.floor(diff / 3600e3)} 小时前`;
    if (diff < 7 * 86400e3) return `${Math.floor(diff / 86400e3)} 天前`;
    return fmtWhen(t).slice(0, 10);
  };
  const pct = (a, b) => (b > 0 ? clamp(Math.round((a / b) * 100), 0, 100) : 0);

  function hashStr(str) {
    let h = 2166136261;
    for (let i = 0; i < String(str).length; i++) {
      h ^= String(str).charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /* ---------- typographic covers ---------- */
  function typoCover(title, author, opts = {}) {
    const t = String(title || '未命名').trim();
    const a = String(author || '佚名').trim();
    const h = hashStr(t + '|' + a);
    const p = PALETTES[h % PALETTES.length];
    const pattern = ['p1', 'p2', 'p3', 'p4'][h % 4];
    const size = opts.titleSize || 'clamp(13px, 1.2vw, 17px)';
    const num = String((h % 997) + 1).padStart(3, '0');
    return `<div class="typo-cover ${pattern}" style="--tc-bg:${p.bg};--tc-ink:${p.ink};--tc-line:${p.line};--tc-title-size:${size}">
      <div class="tc-kicker">TOMATO LIBRARY</div>
      <div class="tc-title">${esc(t)}</div>
      <div class="tc-author">${esc(a)}</div>
      <div class="tc-foot"><i></i><span>${num}</span></div>
    </div>`;
  }

  function coverHTML(title, author, realURL, opts = {}) {
    const fallback = typoCover(title, author, opts);
    const img = realURL ? `<img src="${esc(realURL)}" alt="" loading="lazy" onerror="this.closest('.cover').classList.add('no-img')">` : '';
    return `<div class="cover ${realURL ? '' : 'no-img'}">${img}<div class="fallback">${fallback}</div></div>`;
  }

  function miniCover(item) {
    const raw = item.raw || {};
    const color = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(raw.color_dominate || '')) ? raw.color_dominate : 'var(--world-3)';
    const title = item.title || raw.book_name || '书';
    const thumb = raw.thumb_url || raw.detail_page_thumb_url || raw.expand_thumb_url || '';
    const url = thumb ? imgProxy(thumb, 120) : '';
    return `<div class="mini-cover" style="--mc:${esc(color)}">
      ${url ? `<img src="${esc(url)}" alt="" loading="lazy" onerror="this.style.display='none'">` : ''}
      <span>${esc(String(title).slice(0, 2))}</span>
    </div>`;
  }

  function imgProxy(url, w) {
    if (!url) return '';
    if (/^data:/i.test(url)) return url;
    if (/^https?:/i.test(url)) return `/img?u=${encodeURIComponent(url)}&w=${w || 160}`;
    return url;
  }

  /* ---------- descriptions ---------- */
  function descriptionOf(preview, item) {
    const raw = (item && item.raw) || {};
    const list = [
      preview && preview.description,
      preview && preview.abstract,
      preview && preview.book_abstract,
      raw.abstract,
      raw.book_abstract_v2,
      raw.book_abstract,
      raw.description,
    ];
    for (const v of list) {
      const s = stripHTML(v).trim();
      if (s) return s;
    }
    return '';
  }
  function tagsOf(preview, item) {
    const raw = (item && item.raw) || {};
    const values = [preview && preview.tags, raw.tags, preview && preview.category, raw.category]
      .filter(Boolean)
      .flatMap(v => (Array.isArray(v) ? v : String(v).split(/[,，、/|]+/)))
      .map(v => String(v).trim())
      .filter(Boolean);
    return Array.from(new Set(values)).slice(0, 4);
  }

  /* ---------- boot ---------- */
  document.addEventListener('DOMContentLoaded', init);

  // 软键盘弹出时 layout viewport 不一定缩，用 visualViewport 给底部抽屉一个真实可用高度。
  function bindViewport() {
    const vv = window.visualViewport;
    if (!vv) return;
    const sync = () => {
      document.documentElement.style.setProperty('--vvh', Math.round(vv.height) + 'px');
    };
    sync();
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    try {
      const mq = window.matchMedia('(max-width: 760px)');
      mq.addEventListener('change', (e) => {
        if (!e.matches && S.sheet) { S.sheet = false; renderPlateArea(); }
      });
    } catch (e) { /* older browsers */ }
  }

  // 手机版：右上角汉堡打开的抽屉菜单。
  function mDrawer(open) {
    const d = $('#mDrawer'), s = $('#mScrim');
    if (!d) return;
    d.classList.toggle('open', open);
    d.setAttribute('aria-hidden', open ? 'false' : 'true');
    if (s) s.hidden = !open;
    document.documentElement.classList.toggle('drawer-open', open);
  }

  // 手机版顶栏：向下滚动收起、向上滚动回来，横屏矮屏也不占地方。
  function bindMobileChrome() {
    const bar = $('#mBar');
    if (!bar) return;
    let last = window.scrollY || 0;
    let hidden = false;
    window.addEventListener('scroll', () => {
      const y = window.scrollY || 0;
      const d = $('#mDrawer');
      if (d && d.classList.contains('open')) return;
      const typing = document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
      bar.classList.toggle('scrolled', y > 4);
      if (typing) { if (hidden) { bar.classList.remove('tuck'); hidden = false; } last = y; return; }
      if (y > 110 && y > last + 8 && !hidden) { bar.classList.add('tuck'); hidden = true; }
      else if ((y < last - 8 || y < 60) && hidden) { bar.classList.remove('tuck'); hidden = false; }
      last = y;
    }, { passive: true });

    // 抽屉里点空白、点导航之后都不该留着遮罩。
    window.addEventListener('resize', () => {
      if (window.innerWidth > 1024) mDrawer(false);
    });
  }

  async function init() {
    fillIcons();
    bindEvents();
    bindViewport();
    bindMobileChrome();
    const route = readRoute();
    S.view = route.view;

    await Promise.allSettled([loadLocalInfo(), refreshStatus(true)]);
    if (!S.gate) {
      try { S.config = await api('/api/config'); } catch (e) { /* leave null */ }
      await refreshJobs(true);
    }
    render();
    ensureViewData(S.view);
    setTimeout(() => $('#boot')?.classList.add('out'), 450);
    setTimeout(() => $('#boot')?.remove(), 1000);
    startPollers();

    if (route.bookId) {
      selectById(route.bookId);
    }
  }

  function readRoute() {
    const raw = location.hash.replace(/^#\/?/, '');
    const parts = raw.split('/').filter(Boolean);
    if (parts[0] === 'book' && parts[1]) return { view: 'search', bookId: parts[1] };
    if (VIEWS.includes(parts[0])) return { view: parts[0] };
    return { view: 'search' };
  }

  function bindEvents() {
    document.addEventListener('click', onDocumentClick);
    document.addEventListener('submit', onDocumentSubmit);
    document.addEventListener('input', onDocumentInput);
    document.addEventListener('change', onDocumentChange);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('popstate', () => {
      const r = readRoute();
      if (r.view !== S.view) { S.view = r.view; render(); ensureViewData(S.view); }
      if (r.bookId) selectById(r.bookId);
    });
  }

  function onKeyDown(e) {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '');
    if (e.key === 'Escape') {
      if ($('#mDrawer.open')) { mDrawer(false); return; }
      if ($('.modal')) closeModal();
      else if (S.sheet && S.selected) { S.sheet = false; renderPlateArea(); }
      if (typing && e.target.id === 'searchInput') { e.target.value = ''; e.target.blur(); }
      return;
    }
    if (e.key === '/' && !typing) {
      if (S.view !== 'search') setView('search');
      setTimeout(() => $('#searchInput')?.focus(), 30);
      e.preventDefault();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      if (S.view === 'search' && $('#searchInput')) { doSearch($('#searchInput').value); e.preventDefault(); }
    }
  }

  function onDocumentClick(e) {
    const nav = e.target.closest('.nav-item[data-view]');
    if (nav) { mDrawer(false); setView(nav.dataset.view); return; }

    const act = e.target.closest('[data-act]');
    if (act) { handleAction(act.dataset.act, act, e); return; }

    const resultRow = e.target.closest('.result-row[data-book-id]');
    if (resultRow) {
      const idx = Number(resultRow.dataset.idx || 0);
      if (S.results[idx]) selectBook(S.results[idx]);
      return;
    }

    const crumb = e.target.closest('[data-lib-path]');
    if (crumb) { loadLibrary(crumb.dataset.libPath || '', true); return; }

    const shelf = e.target.closest('[data-shelf-open]');
    if (shelf) { openShelfItem(shelf.dataset.shelfOpen); return; }

    const localSeg = e.target.closest('.seg[data-local] button');
    if (localSeg) {
      $$('button', localSeg.closest('.seg')).forEach(b => b.classList.toggle('on', b === localSeg));
      setDefaultOpen(localSeg.dataset.value);
      return;
    }

    const lanSwitch = e.target.closest('[data-lan-switch]');
    if (lanSwitch) { toggleLan(); return; }

    const seg = e.target.closest('.seg[data-seg] button');
    if (seg) {
      const group = seg.closest('.seg');
      $$('button', group).forEach(b => b.classList.toggle('on', b === seg));
      setDraft(group.dataset.seg, seg.dataset.value);
      return;
    }

    const sw = e.target.closest('[data-switch]');
    if (sw) {
      const field = sw.dataset.switch;
      const next = !sw.classList.contains('on');
      sw.classList.toggle('on', next);
      setDraft(field, next);
      return;
    }

    if (e.target.closest('#btnOpenRoot')) { openDownloadFolder(); return; }
    if (e.target.closest('#btnTrayInfo')) { openAboutService(); return; }
    if (e.target.closest('#serviceChip')) { onServiceChip(); return; }
  }

  function onDocumentSubmit(e) {
    const form = e.target;
    if (form.id === 'searchForm') {
      e.preventDefault();
      doSearch($('#searchInput')?.value || '');
      return;
    }
    if (form.id === 'gateForm') {
      e.preventDefault();
      submitGate($('#gatePass')?.value || '');
      return;
    }
    if (form.id === 'choiceForm') {
      e.preventDefault();
      submitChoice();
      return;
    }
  }

  function onDocumentInput(e) {
    const t = e.target;
    if (t.id === 'searchInput') {
      const clear = $('#searchClear');
      if (clear) clear.classList.toggle('show', !!t.value);
      return;
    }
    if (t.id === 'libFilter') {
      S.library.filter = t.value;
      renderLibraryBody();
      return;
    }
    if (t.id === 'histSearch') {
      S.history.q = t.value;
      clearTimeout(S.historyTimer);
      S.historyTimer = setTimeout(() => loadHistory(S.history.q), 320);
      return;
    }
    if (t.dataset && t.dataset.field) {
      const field = t.dataset.field;
      const type = t.type;
      let v = t.value;
      if (t.dataset.list === '1') v = String(v).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      else if (type === 'number') v = v === '' ? 0 : Number(v);
      else if (type === 'checkbox') v = t.checked;
      setDraft(field, v, true);
      return;
    }
  }

  function onDocumentChange(e) {
    const t = e.target;
    if (t.dataset && t.dataset.field) {
      let v = t.value;
      if (t.dataset.list === '1') v = String(v).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      else if (t.type === 'number') v = v === '' ? 0 : Number(v);
      setDraft(t.dataset.field, v, true);
    }
  }

  /* ---------- shell ---------- */
  function render() {
    const meta = VIEW_META[S.view] || VIEW_META.search;
    const nav = $$('.nav-item');
    nav.forEach(n => n.classList.toggle('on', n.dataset.view === S.view));
    const main = $('#crumbMain'), sub = $('#crumbSub'), sep = $('#crumbSep');
    if (main) main.textContent = meta[0];
    if (sep) sep.hidden = !meta[1];
    if (sub) { sub.textContent = meta[1]; sub.hidden = !meta[1]; }
    document.title = `${meta[0]} · 番茄书库`;

    const el = $('#view');
    if (!el) return;
    if (S.view === 'search') renderSearchPage(el);
    else if (S.view === 'tasks') renderTasksPage(el);
    else if (S.view === 'library') renderLibraryPage(el);
    else if (S.view === 'phone') renderPhonePage(el);
    else if (S.view === 'updates') renderUpdatesPage(el);
    else if (S.view === 'history') renderHistoryPage(el);
    else if (S.view === 'settings') renderSettingsPage(el);
    else renderSearchPage(el);
    fillIcons(el);
    updateServiceChip();
  }

  function setView(view, push = true) {
    if (!VIEWS.includes(view)) view = 'search';
    if (view !== 'search') S.sheet = false;
    if (S.view === view) { render(); ensureViewData(view); return; }
    S.view = view;
    if (push) {
      try { history.pushState({ view }, '', '#/' + view); } catch { location.hash = '#/' + view; }
    }
    render();
    ensureViewData(view);
  }

  function ensureViewData(view) {
    if (view === 'library' && !S.library.loaded) loadLibrary(S.library.path || '', true);
    if (view === 'phone') ensurePhoneData().then(() => { if (S.view === 'phone') render(); });
    if (view === 'updates' && !S.updates.startedOnce) loadUpdates(true);
    if (view === 'history' && !S.history.items.length) loadHistory(S.history.q);
    if (view === 'settings') ensureSettings();
  }

  /* ---------- local info / status ---------- */
  async function loadLocalInfo() {
    try {
      const r = await fetch('/local/info', { credentials: 'same-origin' });
      if (!r.ok) return;
      S.local = await r.json();
      if (S.local && S.local.backend_version) {
        const ev = $('#engineVer');
        if (ev) ev.textContent = `v${S.local.backend_version}`;
      }
    } catch { /* not launched by tray */ }
  }

  async function refreshStatus(initial = false) {
    try {
      const r = await fetch('/api/status', { credentials: 'same-origin' });
      if (r.status === 401) {
        setConn(false, '已上锁');
        showGate();
        return null;
      }
      if (!r.ok) throw new Error('status ' + r.status);
      S.status = await r.json();
      S.gate = false;
      setConn(true, '已连接 · 就绪');
      const ev = $('#engineVer');
      if (ev && S.status.version) ev.textContent = `v${S.status.version}`;
      return S.status;
    } catch (e) {
      S.status = null;
      setConn(false, '未连接');
      return null;
    }
  }

  function setConn(ok, text) {
    const dot = $('#connDot');
    if (dot) dot.className = 'conn-dot ' + (ok ? 'ok' : 'bad');
    const t = $('#connSub'); if (t) t.textContent = text || (ok ? '就绪' : '未连接');
    const title = $('#connTitle'); if (title) title.textContent = ok ? '下载服务' : '服务未连接';
    const sig = $('#signalDot'); if (sig) sig.className = 'signal ' + (ok ? 'ok' : 'bad');
    const chip = $('#serviceChip'); if (chip) chip.classList.toggle('bad', !ok);
    const st = $('#serviceText'); if (st) st.textContent = ok ? '本地服务在线' : '点击重连';
    updateServiceChip();
  }

  function updateServiceChip() {
    const chip = $('#serviceChip');
    if (!chip) return;
    const ok = !!S.status;
    chip.classList.toggle('bad', !ok);
  }

  async function onServiceChip() {
    if (S.status) {
      toast(`本地服务在线 · ${S.status.version || ''}`, 'info');
      return;
    }
    const r = await refreshStatus();
    if (r) toast('已连接下载服务');
    else {
      const local = S.local;
      if (local) toast('服务未响应，正在尝试重启', 'info');
      await restartService(true);
    }
  }

  async function openAboutService() {
    if (!S.local) { toast('当前不是由托盘启动器打开，无法查看服务信息', 'info'); return; }
    const l = S.local;
    openModal({
      title: '本地服务',
      bodyHTML: `<dl class="about-grid" style="margin-top:4px">
        <div><dt>启动器</dt><dd>${esc(l.app)} ${esc(l.version || '')}</dd></div>
        <div><dt>下载内核</dt><dd>${esc(l.backend_version || '—')}</dd></div>
        <div><dt>服务地址</dt><dd>127.0.0.1:${esc(l.backend_port)}</dd></div>
        <div><dt>界面地址</dt><dd>${esc(l.ui_url || location.origin)}</dd></div>
        <div><dt>运行方式</dt><dd>${l.attached ? '连接已有实例' : '托盘托管'}</dd></div>
        <div><dt>下载目录</dt><dd>${esc(l.downloads || l.library_root || '—')}</dd></div>
      </dl>`,
      actions: [
        { label: '打开下载目录', kind: 'ghost', onClick: openDownloadFolder },
        { label: '打开日志', kind: 'ghost', onClick: () => openLocalFolder({ which: 'logs' }) },
        { label: '重启服务', kind: 'primary', onClick: () => restartService(false) },
      ],
    });
  }

  /* ---------- pollers ---------- */
  function startPollers() {
    setInterval(() => {
      if (S.view === 'tasks') refreshJobs(true);
    }, 1600);
    setInterval(() => {
      if (S.view !== 'tasks') refreshJobs(true);
    }, 7000);
    setInterval(() => { if (!S.gate) refreshStatus(false); }, 30000);
  }

  async function refreshJobs(silent = false) {
    if (S.gate) return;
    try {
      const data = await api('/api/jobs');
      S.jobs = Array.isArray(data) ? data : (data.items || data.jobs || []);
      S.jobsLoaded = true;
      const active = S.jobs.find(j => j.state === 'running' || j.state === 'queued');
      S.activeJobId = active ? active.id : null;
      updateTaskBadge();
      if (S.view === 'tasks') renderTasksLive();
    } catch (e) {
      if (!silent && !isAuthError(e)) toast(e.message || '任务读取失败', 'bad');
    }
  }

  function updateTaskBadge() {
    const badge = $('#taskBadge');
    if (!badge) return;
    const active = S.jobs.filter(j => j.state === 'running' || j.state === 'queued').length;
    badge.hidden = active === 0;
    badge.textContent = String(active);
  }

  /* ---------- search ---------- */
  function renderSearchPage(el) {
    const recent = loadRecent();
    const q = S.searchQuery;
    el.innerHTML = `<section class="page search-page">
      <div class="search-head">
        <div>
          <h1 class="page-title">今天想读什么？</h1>
          <p class="page-sub">书名、作者、番茄小说链接或书籍 ID 都可以。书会留在你自己的硬盘里。</p>
        </div>
        <div class="page-aside">
          <span class="head-note">${icon('shield')}<span>全程本地 · 不上传书稿</span></span>
        </div>
      </div>

      <form class="searchbar" id="searchForm" autocomplete="off">
        <span class="lead-ico">${icon('search', 'lg')}</span>
        <input id="searchInput" name="q" value="${esc(q)}" placeholder="输入书名、作者，或粘贴 https://fanqienovel.com/page/…" spellcheck="false">
        <button type="button" class="clear ${q ? 'show' : ''}" id="searchClear" data-act="clearSearch" title="清空">${icon('close')}</button>
        <button class="btn primary" type="submit">${icon('search')}<span>搜索</span></button>
      </form>

      <div class="search-notes">
        <span class="tip">${icon('link')}<span>粘贴链接也能直接识别</span></span>
        <span class="dot"></span>
        <span class="tip">${icon('keyboard')}<span>按 / 聚焦搜索</span></span>
        ${recent.length ? `<span class="dot"></span><span class="recent">${recent.map(x => `<button data-act="recent" data-q="${esc(x)}">${esc(x)}</button>`).join('')}</span>` : ''}
      </div>

      <div class="search-layout">
        <div class="results-panel" id="resultsPanel">${searchResultsHTML()}</div>
        <aside class="plate-wrap" id="plateWrap">${plateHTML()}</aside>
      </div>
    </section>`;
    fillIcons(el);
  }

  function searchResultsHTML() {
    if (S.searchAlt) {
      return `<div class="results-head"><h2>没找到，换个写法</h2><span class="count">错字回救</span></div>
        <div class="empty"><span class="spinner"></span><b>「${esc(S.searchQuery)}」没有结果</b>
        <span>正在按相似字「${esc(S.searchAlt)}」再找一次…</span></div>`;
    }
    if (S.searching) {
      return `<div class="results-head"><h2>正在找书</h2><span class="count">请稍等</span></div>
        <div class="results-body">${Array.from({ length: 5 }).map(() => `
          <div class="result-row"><span class="mini-cover" style="--mc:var(--panel-3)"></span>
            <div class="result-copy"><span class="skel-line w70"></span><span class="skel-line w40" style="margin:0"></span></div>
          </div>`).join('')}</div>`;
    }
    if (S.searchError) {
      return `<div class="results-head"><h2>搜索中断</h2><span class="spacer"></span></div>
        <div style="padding:22px"><div class="error-box">${icon('warning')}<div><b>没有完成这次搜索</b><span>${esc(S.searchError)}</span></div>
        <button class="btn sm" data-act="retrySearch">重试</button></div></div>`;
    }
    if (S.searchQuery && !S.results.length) {
      return `<div class="results-head"><h2>搜索结果</h2><span class="count">0 条</span><span class="spacer"></span>
        <button class="btn sm" data-act="clearSearch">重新搜索</button></div>
        <div class="empty">${searchEmptyArt()}<b>没有找到这本书</b><span>换个书名或作者再试。也可以直接粘贴番茄小说的书籍链接。</span></div>`;
    }
    if (S.results.length) {
      return `<div class="results-head">
        <h2>搜索结果</h2><span class="count">${S.results.length} 条</span>
        <span class="spacer"></span>
        ${S.searchNote ? `<span class="tag green">${esc(S.searchNote)}</span>` : ''}
        <button class="btn sm" data-act="clearSearch">${icon('close')}清空</button>
      </div>
      <div class="results-body">${S.results.map((item, i) => resultRowHTML(item, i)).join('')}</div>`;
    }
    return `<div class="guide">
      <span class="guide-watermark" aria-hidden="true">讀</span>
      <div class="guide-inner">
        <h2>从一个名字开始</h2>
        <p>番茄书库只做三件事：把书找出来、把目录读回来、按你的格式存到本地。没有账号，没有云端书架。</p>
        <div class="steps">
          <div class="step"><span class="n">01</span><div><b>搜索或粘贴链接</b><span>支持书名、作者、书籍 ID，以及 fanqienovel.com 的分享链接。</span></div></div>
          <div class="step"><span class="n">02</span><div><b>在右页预览目录</b><span>先看清章节数、简介和更新状态，再决定下载多少。</span></div></div>
          <div class="step"><span class="n">03</span><div><b>选范围与格式</b><span>TXT、EPUB、PDF 或散装章节，也可以顺手生成有声书。</span></div></div>
        </div>
        <div class="guide-actions">
          <button class="btn primary" data-act="focusSearch">${icon('search')}开始找书</button>
          <button class="btn ghost" data-act="openLibrary">看看本地书库</button>
        </div>
      </div>
    </div>`;
  }

  function resultRowHTML(item, i) {
    const raw = item.raw || {};
    const meta = [];
    if (raw.category) meta.push(raw.category);
    if (raw.word_number) meta.push(fmtWords(raw.word_number));
    if (raw.read_count_text) meta.push(raw.read_count_text);
    if (raw.serial_count) meta.push(`${fmtNum(raw.serial_count)} 章`);
    const scoreValue = fmtScore(raw.score);
    const score = scoreValue ? `<span class="result-score">${icon('star')}${esc(scoreValue)}</span>` : '';
    const on = S.selected && S.selected.book_id === item.book_id ? ' on' : '';
    return `<div class="result-row${on}" data-book-id="${esc(item.book_id)}" data-idx="${i}">
      <div style="position:relative">${miniCover(item)}</div>
      <div class="result-copy">
        <div class="result-title">${esc(item.title || raw.book_name || '未命名')}</div>
        <div class="result-meta">${esc(item.author || raw.author || '佚名')}${meta.length ? `<span class="sep"></span>${meta.map(esc).join('<span class="sep"></span>')}` : ''}${score ? `<span class="sep"></span>${score}` : ''}</div>
      </div>
      <span class="result-arrow">${icon('chevron')}</span>
    </div>`;
  }

  function searchEmptyArt() {
    return `<div class="empty-art"><svg viewBox="0 0 120 100" fill="none">
      <path d="M22 30h56a8 8 0 0 1 8 8v48H30a8 8 0 0 1-8-8V30Z" stroke="currentColor" stroke-width="1.2"/>
      <path d="M30 30V22a6 6 0 0 1 6-6h46a6 6 0 0 1 6 6v56" stroke="currentColor" stroke-width="1.2" opacity=".5"/>
      <path d="M38 42h36M38 52h28M38 62h32" stroke="currentColor" stroke-width="1" opacity=".55"/>
      <circle cx="92" cy="22" r="10" stroke="currentColor" stroke-width="1.3"/>
      <path d="M92 18v8M88 22h8" stroke="currentColor" stroke-width="1.1"/>
    </svg></div>`;
  }

  function plateHTML() {
    if (!S.selected) {
      return `<div class="plate idle">
        <div class="idle-art">${bookStackArt()}</div>
        <h3>选一本书，翻到它的扉页</h3>
        <p>左边挑一本，这里会展开简介、目录和下载选项。</p>
        <div class="quote">“书是把别人的梦，<br>装进自己的抽屉。”</div>
      </div>`;
    }
    const item = S.selected;
    const p = S.preview || {};
    const raw = item.raw || {};
    const title = p.book_name || item.title || raw.book_name || `书籍 ${item.book_id}`;
    const author = p.author || item.author || raw.author || '佚名';
    const desc = descriptionOf(S.preview, item);
    const tags = tagsOf(S.preview, item);
    const chapterCount = Number(p.chapter_count || 0);
    const wordCount = p.word_count || raw.word_number;
    const score = p.score || raw.score;
    const readText = p.read_count_text || raw.read_count_text;
    const finished = p.finished;
    const coverURL = p.cover_url ? imgProxy(p.cover_url, 480) : '';
    const cfg = S.config || {};
    const fmt = cfg.bulk_files ? 'bulk' : (cfg.novel_format || 'epub');
    const audioOn = !!cfg.enable_audiobook;
    const saveDir = S.status && S.status.save_dir ? S.status.save_dir : '';

    return `<article class="plate" id="bookPlate">
      ${isNarrow() && S.sheet ? `<button class="plate-close" data-act="closePlate" aria-label="关闭">${icon('close')}</button>` : ''}
      <div class="plate-top">
        <div class="plate-cover">${coverHTML(title, author, coverURL, { titleSize: '17px' })}${finished === true ? '<span class="seal">完结</span>' : finished === false ? '<span class="seal">连载</span>' : ''}</div>
        <div class="plate-copy">
          <div class="plate-kicker">BOOK PLATE${S.searchNote ? ' · 链接识别' : ''}</div>
          <div class="plate-title">${esc(title)}</div>
          <div class="plate-author"><span>${esc(author)}</span><span class="dot"></span><span class="id">${esc(item.book_id)}</span></div>
          <div class="plate-tags">
            ${tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}
            ${finished === true ? '<span class="tag green">已完结</span>' : finished === false ? '<span class="tag amber">连载中</span>' : ''}
          </div>
        </div>
      </div>

      <div class="plate-controls">
        <div class="control-block">
          <div class="control-label"><span>输出格式</span><span class="hint">会同步到设置</span></div>
          <div class="format-seg" id="formatSeg">
            <button data-act="pickFormat" data-value="txt" class="${fmt === 'txt' ? 'on' : ''}">${icon('file')}TXT</button>
            <button data-act="pickFormat" data-value="epub" class="${fmt === 'epub' ? 'on' : ''}">${icon('book-open')}EPUB</button>
            <button data-act="pickFormat" data-value="pdf" class="${fmt === 'pdf' ? 'on' : ''}">${icon('file-text')}PDF</button>
            <button data-act="pickFormat" data-value="bulk" class="${fmt === 'bulk' ? 'on' : ''}">${icon('books')}散装</button>
          </div>
        </div>

        <div class="control-block">
          <div class="control-label"><span>章节范围</span><span class="hint">${chapterCount ? `共 ${fmtNum(chapterCount)} 章` : '留空即全本'}</span></div>
          <div class="range-row">
            <input class="field" id="rangeStart" type="number" min="1" max="${chapterCount || ''}" placeholder="起始" inputmode="numeric">
            <span class="to">TO</span>
            <input class="field" id="rangeEnd" type="number" min="1" max="${chapterCount || ''}" placeholder="结束" inputmode="numeric">
          </div>
          <div class="range-hint">留空从第一章下到最后一章；也可以只补一段。</div>
        </div>

        <div class="audiobook-row">
          <div class="audiobook-copy"><b>同时生成有声书</b><span>${audioOn ? `已开启 · ${esc(cfg.audiobook_format || 'mp3')} 音频` : '使用设置里的声音与语速'}</span></div>
          <button class="switch ${audioOn ? 'on' : ''}" data-act="toggleAudio" role="switch" aria-checked="${audioOn}"></button>
        </div>

        <div class="download-row">
          <button class="btn primary lg" data-act="download" ${S.searching ? 'disabled' : ''}>
            ${icon('download')}<span id="downloadLabel">${chapterCount ? '下载整本' : '加入下载任务'}</span>
          </button>
          <button class="btn icon" data-act="copyBook" title="复制书籍链接">${icon('link')}</button>
        </div>
        <div class="plate-note">${saveDir ? `保存到 ${esc(shortPath(saveDir))}` : '下载完成后可在书库里找到'} · 只读取本机网络</div>
      </div>

      <div class="plate-stats">
        <div class="stat"><div class="k">章节</div><div class="v">${chapterCount ? fmtNum(chapterCount) : '—'}<em>章</em></div></div>
        <div class="stat"><div class="k">字数</div><div class="v" style="font-size:16px">${esc(fmtWords(wordCount))}</div></div>
        <div class="stat"><div class="k">评分</div><div class="v">${esc(fmtScore(score) || '—')}<em>/ 10</em></div></div>
        <div class="stat"><div class="k">热度</div><div class="v" style="font-size:13px">${esc(readText || '—')}</div></div>
      </div>

      ${desc ? `<div class="plate-desc" id="plateDesc"><p>${esc(desc)}</p><button class="desc-toggle" data-act="toggleDesc">展开简介</button></div>` : ''}

      ${S.previewLoading ? `<div class="plate-loading"><span class="spinner"></span><span>正在读取目录与封面…</span></div>` : ''}
      ${S.previewError ? `<div class="error-box" style="margin-top:16px">${icon('warning')}<div><b>目录没读回来</b><span>${esc(S.previewError)}</span></div><button class="btn sm" data-act="retryPreview">重试</button></div>` : ''}
    </article>`;
  }

  function bookStackArt() {
    return `<svg viewBox="0 0 140 130" fill="none">
      <path d="M20 72h100a4 4 0 0 1 4 4v12H24a4 4 0 0 1-4-4v-12Z" fill="var(--world-3)" opacity=".9"/>
      <path d="M16 92h108a4 4 0 0 1 4 4v10H20a4 4 0 0 1-4-4v-10Z" fill="var(--world-2)"/>
      <path d="M26 110h88a4 4 0 0 1 4 4v2H26Z" fill="var(--world)"/>
      <path d="M30 76h70M27 96h76M32 114h58" stroke="var(--cream-3)" stroke-width="1" opacity=".45"/>
      <circle cx="94" cy="33" r="22" stroke="var(--world-3)" stroke-width="1.4" fill="none"/>
      <path d="M94 15c-3-5-8-7-12-6 2 4 5 7 9 8M94 15c3-5 8-7 12-6-2 4-5 7-9 8M94 15V8" stroke="var(--world-3)" stroke-width="1.2"/>
      <path d="M82 36c0 10 5 16 12 16s12-6 12-16" stroke="var(--world-3)" stroke-width="1" opacity=".45"/>
    </svg>`;
  }

  function shortPath(p) {
    const s = String(p || '').replace(/\\/g, '/').replace(/\/$/, '');
    const parts = s.split('/');
    if (parts.length <= 3) return s;
    return `…/${parts.slice(-2).join('/')}`;
  }

  /* ---------- 错字回救：搜不到时按相似字重试 ---------- */
  const TWIN_GROUPS = '的得地|己已巳|未末|日曰|士土|干千|天夭|兔免|拔拨|辨辩辫|采彩|查察|常长|场厂|成城|承乘|戴载|道到|第弟|叠迭|订定|渡度|段断|反返|分份|付副|复覆|感敢|刚钢|工功|惯贯|含涵|和合|洪宏鸿|计记纪|佳嘉|检捡|建健|决绝|刻克|蓝篮|历厉|练炼|梁粱|令另|漫慢|密蜜|明名|慕幕|哪那|脑恼|盘磐|陪赔|蓬篷|漂飘|洽恰|歉欠|曲屈|券卷|撒洒|声生|时实|受授|梳疏|帅率|索锁|塌蹋|题提|帖贴|庭廷|投头|拖托|玩完|惟唯|委萎|纹文|勿务|希稀|袭席|显现|销消|休修|须需|验沿|洋阳|依衣|已以|意议|应映|优忧|由尤|鱼渔|与于|元圆园|原源|愿怨|越跃|在再|责则|占站|帐账|折拆|真珍|镇振|证正|支枝|直值|指纸|至致|治制|中忠|州洲|住注|装庄|状壮|资姿|子仔|自字|组祖|坐座|诡鬼|秘蜜|萧箫|晴清|锋峰|姗珊|蓝兰';

  const TWIN_MAP = (() => {
    const map = new Map();
    TWIN_GROUPS.split('|').forEach(group => {
      const chars = [...group];
      chars.forEach(ch => {
        const others = chars.filter(c => c !== ch);
        map.set(ch, (map.get(ch) || []).concat(others));
      });
    });
    return map;
  })();

  const cleanQuery = (q) => String(q || '').replace(/[《》“”"'‘’·•、，。！？：；\s\-_/\\|()（）\[\]【】]+/g, '').trim();

  // 原词没有结果时，按「多打一个字 / 打反了 / 只记得前半段 / 形近音近字」生成候选。
  function typoVariants(q) {
    const base = String(q || '').trim();
    const out = [];
    const push = (v) => {
      const s = String(v || '').trim();
      if (!s || s === base || s.length < 2 || out.includes(s)) return;
      out.push(s);
    };
    const clean = cleanQuery(base);
    push(clean);
    const chars = [...clean];
    if (chars.length >= 4) {
      push(chars.slice(0, -1).join(''));
      push(chars.slice(1).join(''));
    }
    for (let i = 0; i < chars.length - 1 && out.length < 4; i++) {
      if (chars[i] === chars[i + 1]) continue;
      const swapped = chars.slice();
      [swapped[i], swapped[i + 1]] = [swapped[i + 1], swapped[i]];
      push(swapped.join(''));
    }
    if (chars.length >= 6) push(chars.slice(0, 5).join(''));
    let tried = 0;
    for (let i = 0; i < chars.length && tried < 6; i++) {
      const alts = TWIN_MAP.get(chars[i]);
      if (!alts) continue;
      for (const alt of alts.slice(0, 2)) {
        const v = chars.slice();
        v[i] = alt;
        push(v.join(''));
        tried += 1;
      }
    }
    return out.slice(0, 6);
  }

  async function doSearch(q) {
    q = String(q || '').trim();
    if (!q) { $('#searchInput')?.focus(); return; }
    S.searchQuery = q;
    S.searching = true;
    S.searchError = '';
    S.searchNote = '';
    S.results = [];
    S.selected = null;
    S.preview = null;
    S.previewError = '';
    S.searching = true;
    saveRecent(q);
    renderSearchResults();
    if ($('#searchClear')) $('#searchClear').classList.add('show');
    renderPlateArea();

    const bookId = extractBookId(q);
    if (bookId) {
      S.searchNote = '已从链接识别';
      S.results = [{ book_id: bookId, title: `书籍 ${bookId}`, author: '', raw: {} }];
      S.searching = false;
      renderSearchResults();
      selectBook(S.results[0], false);
      return;
    }

    try {
      const data = await api('/api/search?q=' + encodeURIComponent(q));
      let items = data.items || [];
      let alt = '';
      if (!items.length) {
        for (const guess of typoVariants(q)) {
          S.searchAlt = guess;
          renderSearchResults();
          try {
            const retry = await api('/api/search?q=' + encodeURIComponent(guess));
            if ((retry.items || []).length) {
              items = retry.items;
              alt = guess;
              break;
            }
          } catch (e) {
            if (isAuthError(e)) throw e;
          }
        }
      }
      S.searchAlt = '';
      S.results = items;
      if (items.length && alt) S.searchNote = `相似字 · 按「${alt}」找到`;
      else if (data.error && !S.results.length) S.searchError = data.error;
      else if (data.error) S.searchNote = data.error;
      if (S.results.length) selectBook(S.results[0], false);
    } catch (e) {
      if (!isAuthError(e)) S.searchError = e.message || '搜索失败';
    } finally {
      S.searchAlt = '';
      S.searching = false;
      renderSearchResults();
      renderPlateArea();
    }
  }

  function extractBookId(q) {
    const s = String(q || '');
    let m = s.match(/(?:page|book|bookId|book_id)\/?\s*[:=]?\s*(\d{8,})/i);
    if (m) return m[1];
    if (/^\d{8,}$/.test(s.trim())) return s.trim();
    return '';
  }

  function selectBook(item, openSheet = true) {
    if (!item || !item.book_id) return;
    if (S.selected && S.selected.book_id === item.book_id && (S.preview || S.previewLoading)) {
      if (openSheet) S.sheet = true;
      renderPlateArea();
      return;
    }
    S.selected = item;
    S.preview = null;
    S.previewError = '';
    S.previewLoading = true;
    S.sheet = isNarrow() && openSheet;
    renderSearchResults();
    renderPlateArea();
    loadPreview(item);
  }

  function selectById(id) {
    if (!id) return;
    S.view = 'search';
    const stub = { book_id: String(id), title: `书籍 ${id}`, author: '', raw: {} };
    if (!S.results.length) { S.results = [stub]; S.searchNote = '已从链接打开'; }
    selectBook(stub);
    render();
  }

  async function loadPreview(item) {
    const token = ++S.previewToken;
    S.previewLoading = true;
    S.previewError = '';
    renderPlateArea();
    try {
      const p = await api('/api/preview/' + encodeURIComponent(item.book_id));
      if (token !== S.previewToken) return;
      S.preview = p || {};
      S.previewLoading = false;
    } catch (e) {
      if (token !== S.previewToken) return;
      if (!isAuthError(e)) S.previewError = e.message || '读取目录失败';
      S.previewLoading = false;
    }
    renderPlateArea();
  }

  function renderSearchResults() {
    const p = $('#resultsPanel');
    if (!p) return;
    p.innerHTML = searchResultsHTML();
    fillIcons(p);
  }

  function renderPlateArea() {
    const p = $('#plateWrap');
    if (!p) return;
    const sheet = isNarrow() && S.sheet && !!S.selected;
    p.classList.toggle('sheet', sheet);
    document.documentElement.classList.toggle('sheet-open', sheet);
    // 遮罩单独挂在 body 上：跟着 #plateWrap 里会被父级层级压到抽屉上面。
    let scrim = $('#sheetScrim');
    if (sheet && !scrim) {
      scrim = document.createElement('div');
      scrim.id = 'sheetScrim';
      scrim.className = 'sheet-scrim';
      scrim.dataset.act = 'closePlate';
      document.body.appendChild(scrim);
    } else if (!sheet && scrim) {
      scrim.remove();
    }
    p.innerHTML = plateHTML();
    fillIcons(p);
    bindPlateRange();
  }

  function bindPlateRange() {
    const s = $('#rangeStart'), e = $('#rangeEnd');
    if (!s || !e) return;
    const sync = () => {
      const lbl = $('#downloadLabel');
      if (!lbl) return;
      const a = Number(s.value), b = Number(e.value);
      if (a && b) lbl.textContent = `下载 ${a}–${b} 章`;
      else lbl.textContent = (S.preview && S.preview.chapter_count) ? '下载整本' : '加入下载任务';
    };
    s.addEventListener('input', sync);
    e.addEventListener('input', sync);
  }

  /* ---------- tasks ---------- */
  function renderTasksPage(el) {
    el.innerHTML = `<section class="page">
      <div class="page-head">
        <div>
          <h1 class="page-title">下载任务</h1>
          <p class="page-sub">同一时间只跑一本，进度会自己刷新。下载完的书会出现在「书库」。</p>
        </div>
        <div class="page-aside">
          <span class="head-note">${icon('pulse')}<span>实时更新</span></span>
          <button class="btn sm" data-act="openLibrary">${icon('books')}去书库</button>
        </div>
      </div>
      <div id="taskHeroSlot">${taskHeroHTML()}</div>
      <div class="job-list-panel" id="taskListSlot">${jobListHTML()}</div>
    </section>`;
    fillIcons(el);
  }

  function renderTasksLive() {
    const hero = $('#taskHeroSlot'), list = $('#taskListSlot');
    if (!hero || !list) return;
    hero.innerHTML = taskHeroHTML();
    list.innerHTML = jobListHTML();
    fillIcons(hero);
    fillIcons(list);
    updateTaskBadge();
  }

  function activeJob() {
    return S.jobs.find(j => j.state === 'running' || j.state === 'queued') || null;
  }

  function jobById(id) {
    return S.jobs.find(j => String(j.id) === String(id)) || null;
  }

  function jobPending(job) {
    return !!((job.book_name_options && job.book_name_options.length) || (job.format_options && job.format_options.length));
  }

  function jobPct(job) {
    const p = job.progress || {};
    if (job.state === 'done') return 100;
    return pct(p.saved_chapters || 0, p.chapter_total || 0);
  }

  function jobStage(job) {
    if (jobPending(job)) {
      return job.book_name_options && job.book_name_options.length ? '等待确认书名' : '等待选择格式';
    }
    const p = job.progress || {};
    if (job.state === 'queued') return '等待开始';
    if (job.state === 'failed') return p.error || '下载失败';
    if (job.state === 'canceled') return '已取消';
    if (job.state === 'done') return '已完成';
    if (job.state === 'running') {
      if (String(p.save_phase || '') === 'Audiobook') return '生成有声书';
      if ((p.comment_total || 0) > 0 && (p.comment_fetched || 0) < (p.comment_total || 0)) return '抓取段评';
      return '下载正文';
    }
    return job.state;
  }

  function taskHeroHTML() {
    const j = activeJob();
    if (!j) {
      const lastDone = S.jobs.filter(x => x.state === 'done')[0];
      return `<div class="idle-hero">
        <span class="idle-mark">${icon('tray')}</span>
        <div><h2>书桌安静着</h2><p>${lastDone ? `上一本《${esc(lastDone.book_name || lastDone.title || '未命名')}》已经收好。` : '还没有任务。去「找书」挑一本，下载会在这里排队。'}</p></div>
        <button class="btn primary" data-act="openSearch">${icon('search')}去找书</button>
      </div>`;
    }
    const p = j.progress || {};
    const done = jobPct(j);
    const pending = jobPending(j);
    const chTotal = p.chapter_total || 0;
    const saved = p.saved_chapters || 0;
    const meta = [];
    if (chTotal) meta.push(`<span>${icon('book-open')}<b>${fmtNum(saved)}</b> / ${fmtNum(chTotal)} 章</span>`);
    if (p.group_total > 1) meta.push(`<span>分组 <b>${p.group_done || 0}</b> / ${p.group_total}</span>`);
    if (p.audiobook_generated) meta.push(`<span>音频 <b>${fmtNum(p.audiobook_generated)}</b> 段</span>`);
    if (p.comment_total) meta.push(`<span>段评 <b>${fmtNum(p.comment_saved || 0)}</b> / ${fmtNum(p.comment_total)}</span>`);
    const title = j.book_name || j.title || (S.selected && S.selected.book_id === j.book_id ? S.selected.title : '') || `书籍 ${j.book_id}`;
    return `<div class="job-hero">
      <div class="hero-top">
        <div class="hero-copy">
          <div class="hero-eyebrow">${j.state === 'queued' ? 'QUEUED · 等待中' : (String(p.save_phase || '') === 'Audiobook' ? 'AUDIOBOOK · 有声书' : 'DOWNLOADING · 下载中')}</div>
          <div class="hero-title">${esc(title)}</div>
          <div class="hero-sub">
            <span>${esc(jobStage(j))}</span><span class="dot"></span>
            <span>更新于 ${relTime(j.updated_ms || j.created_ms)}</span>
            ${j.format ? `<span class="dot"></span><span>${esc(String(j.format).toUpperCase())}</span>` : ''}
          </div>
        </div>
        <div class="hero-pct">${done}<em>%</em></div>
      </div>
      <div class="hero-bar ${j.state === 'running' ? 'run' : ''}"><i style="width:${done}%"></i></div>
      <div class="hero-meta">${meta.join('<span class="dot"></span>')}<span class="spacer" style="margin-left:auto"></span></div>
      <div class="hero-actions">
        <button class="btn" data-act="cancelJob" data-id="${esc(j.id)}">${icon('pause')}取消</button>
        <button class="btn" data-act="openLibrary">${icon('books')}书库</button>
      </div>
      ${pending ? `<div class="hero-pending">${icon('warning')}<div><b>${j.book_name_options && j.book_name_options.length ? '这本书有多个书名版本' : '下载前需要确认输出格式'}</b><span>选一下，任务才会继续。</span></div><button class="btn" data-act="jobChoice" data-id="${esc(j.id)}">去选择</button></div>` : ''}
    </div>`;
  }

  function jobListHTML() {
    if (!S.jobsLoaded) {
      return `<div class="job-list-head"><h2>任务记录</h2><span class="count">读取中</span></div><div style="padding:20px">${'<span class="skel-line w70"></span><span class="skel-line w55"></span>'}</div>`;
    }
    if (!S.jobs.length) {
      return `<div class="job-list-head"><h2>任务记录</h2><span class="count">0 条</span></div>
      <div class="empty job-empty">${taskEmptyArt()}<b>还没有下载任务</b><span>在「找书」里选中一本，点下载，就会出现在这里。</span>
      <button class="btn primary sm" data-act="openSearch" style="margin-top:8px">去找一本</button></div>`;
    }
    const rows = S.jobs.slice().sort((a, b) => (b.updated_ms || b.created_ms || 0) - (a.updated_ms || a.created_ms || 0));
    return `<div class="job-list-head"><h2>任务记录</h2><span class="count">${S.jobs.length} 条 · 只显示最近</span><span class="spacer"></span>
      <button class="btn sm" data-act="refreshJobs">${icon('refresh')}刷新</button></div>
      <table class="tbl"><thead><tr><th>状态</th><th>书名</th><th>进度</th><th>阶段</th><th></th></tr></thead><tbody>
      ${rows.map(j => {
        const pc = jobPct(j);
        const stateCls = ['running', 'queued', 'done', 'failed', 'canceled'].includes(j.state) ? j.state : 'queued';
        const stateLabel = { running: '进行中', queued: '等待中', done: '已完成', failed: '失败', canceled: '已取消' }[j.state] || j.state;
        const state = jobPending(j) ? '<span class="state pending">待确认</span>' : `<span class="state ${esc(stateCls)}">${esc(stateLabel)}</span>`;
        return `<tr>
          <td>${state}</td>
          <td><div class="name">${esc(j.book_name || j.title || (S.selected && S.selected.book_id === j.book_id ? S.selected.title : '') || `书籍 ${j.book_id}`)}</div><span class="sub">${esc(j.book_id)}</span></td>
          <td><span class="mini-bar"><i style="width:${pc}%"></i></span><span class="mono">${pc}%</span></td>
          <td>${esc(jobStage(j))}</td>
          <td class="acts">
            ${(j.state === 'running' || j.state === 'queued') ? `<button class="btn" data-act="cancelJob" data-id="${esc(j.id)}">取消</button>` : ''}
            ${jobPending(j) ? `<button class="btn" data-act="jobChoice" data-id="${esc(j.id)}">配置</button>` : ''}
            ${(j.state === 'failed' || j.state === 'canceled') ? `<button class="btn" data-act="retryJob" data-id="${esc(j.id)}">重试</button>` : ''}
            ${(j.state !== 'running' && j.state !== 'queued') ? `<button class="btn" data-act="deleteJob" data-id="${esc(j.id)}" title="删除记录">${icon('trash')}</button>` : ''}
          </td>
        </tr>`;
      }).join('')}
      </tbody></table>`;
  }

  function taskEmptyArt() {
    return `<div class="empty-art"><svg viewBox="0 0 120 100" fill="none">
      <rect x="24" y="20" width="64" height="66" rx="4" stroke="currentColor" stroke-width="1.2"/>
      <path d="M36 36h40M36 46h30M36 56h34M36 66h22" stroke="currentColor" stroke-width="1" opacity=".55"/>
      <path d="M88 54v20M88 74l-7-7M88 74l7-7" stroke="currentColor" stroke-width="1.4"/>
      <circle cx="88" cy="44" r="13" stroke="currentColor" stroke-width="1" opacity=".4"/>
    </svg></div>`;
  }

  async function createJob(bookId, rangeStart, rangeEnd) {
    const body = { book_id: String(bookId) };
    if (rangeStart) body.range_start = Number(rangeStart);
    if (rangeEnd) body.range_end = Number(rangeEnd);
    const job = await api('/api/jobs', { method: 'POST', body });
    toast('已加入下载任务', 'ok');
    await refreshJobs(true);
    if (S.view !== 'tasks') setView('tasks');
    else renderTasksLive();
    return job;
  }

  async function cancelJob(id) {
    const ok = await confirmDialog('取消这个任务？', '已经下载的章节会保留，下次可以接着下。', '取消任务', true);
    if (!ok) return;
    try { await api('/api/jobs/' + encodeURIComponent(id) + '/cancel', { method: 'POST', body: {} }); toast('任务已取消'); await refreshJobs(true); if (S.view === 'tasks') renderTasksLive(); }
    catch (e) { toast(e.message || '取消失败', 'bad'); }
  }

  async function deleteJob(id) {
    const ok = await confirmDialog('删除这条任务记录？', '只删除记录，不会删除已经下载的书。', '删除', true);
    if (!ok) return;
    try { await api('/api/jobs/' + encodeURIComponent(id), { method: 'DELETE' }); toast('记录已删除'); await refreshJobs(true); if (S.view === 'tasks') renderTasksLive(); }
    catch (e) { toast(e.message || '删除失败', 'bad'); }
  }

  async function retryJob(id) {
    const job = jobById(id);
    if (!job) return;
    try { await createJob(job.book_id, job.range_start, job.range_end); }
    catch (e) { toast(e.message || '重试失败', 'bad'); }
  }

  /* ---------- choice modal ---------- */
  let choiceJob = null;
  let choiceValues = { book: '', format: '' };

  function openJobChoice(jobId) {
    const job = jobById(jobId);
    if (!job) return;
    choiceJob = job;
    const bookOpts = job.book_name_options || [];
    const fmtOpts = job.format_options || [];
    choiceValues = { book: bookOpts[0]?.value || '', format: fmtOpts[0]?.value || '' };
    const groups = [];
    if (bookOpts.length) {
      groups.push(`<div style="margin-top:16px"><div class="section-label">书名版本</div>
        <div class="choice-list">${bookOpts.map((o, i) => choiceHTML('book', o, i === 0)).join('')}</div></div>`);
    }
    if (fmtOpts.length) {
      groups.push(`<div style="margin-top:16px"><div class="section-label">输出格式</div>
        <div class="choice-list">${fmtOpts.map((o, i) => choiceHTML('format', o, i === 0)).join('')}</div></div>`);
    }
    openModal({
      title: '下载前，确认一下',
      bodyHTML: `<div class="modal-body">这本书需要你做一个选择。选完后任务会继续，不用重新下载。</div>
        <form id="choiceForm">${groups.join('')}</form>`,
      actions: [
        { label: '稍后再说', kind: 'ghost', onClick: closeModal },
        { label: '继续下载', kind: 'primary', onClick: submitChoice },
      ],
      after: () => {
        $$('#choiceForm .choice').forEach(el => {
          el.addEventListener('click', () => {
            const group = el.dataset.group, val = el.dataset.value;
            choiceValues[group] = val;
            $$(`#choiceForm .choice[data-group="${group}"]`).forEach(x => x.classList.toggle('on', x === el));
          });
        });
      },
    });
  }

  function choiceHTML(group, opt, on) {
    return `<button type="button" class="choice ${on ? 'on' : ''}" data-group="${group}" data-value="${esc(opt.value)}">
      <span class="radio"></span><span class="ls"><b>${esc(opt.label || opt.value)}</b><span>${esc(opt.value)}</span></span>
    </button>`;
  }

  async function submitChoice() {
    if (!choiceJob) return;
    const job = choiceJob;
    try {
      if (choiceValues.book) {
        await api(`/api/jobs/${encodeURIComponent(job.id)}/book_name`, { method: 'POST', body: { value: choiceValues.book } });
      }
      if (choiceValues.format) {
        await api(`/api/jobs/${encodeURIComponent(job.id)}/format`, { method: 'POST', body: { value: choiceValues.format } });
      }
      closeModal();
      choiceJob = null;
      toast('已确认，任务继续');
      await refreshJobs(true);
      renderTasksLive();
    } catch (e) {
      toast(e.message || '提交失败', 'bad');
    }
  }

  /* ---------- library ---------- */
  function renderLibraryPage(el) {
    const lib = S.library;
    el.innerHTML = `<section class="page">
      <div class="page-head">
        <div>
          <h1 class="page-title">本地书库</h1>
          <p class="page-sub">${S.status && S.status.library_root ? `正在查看 ${esc(S.status.library_root)}` : '你下载完成的书、音频和散装章节都放在这里。'}</p>
        </div>
        <div class="page-aside">
          <button class="btn sm" data-act="refreshLibrary">${icon('refresh')}重新扫描</button>
          <button class="btn primary sm" data-act="openDownloadFolder">${icon('folder')}打开目录</button>
        </div>
      </div>
      <div class="library-toolbar">
        ${crumbsHTML(lib.path)}
        <span class="grow"></span>
        <span class="lib-hint">${lib.running ? '<span class="spinner" style="width:12px;height:12px"></span> 正在扫描' : (lib.loaded ? `共 ${lib.items.length} 项` : '')}</span>
        <div class="lib-filter">${icon('search')}<input class="field" id="libFilter" value="${esc(lib.filter)}" placeholder="在当前目录筛选"></div>
        <div class="seg" id="libViewSeg">
          <button data-act="libView" data-value="grid" class="${lib.view === 'grid' ? 'on' : ''}" title="网格">${icon('grid')}</button>
          <button data-act="libView" data-value="list" class="${lib.view === 'list' ? 'on' : ''}" title="列表">${icon('list')}</button>
        </div>
      </div>
      <div id="libBody">${libraryBodyHTML()}</div>
    </section>`;
    fillIcons(el);
  }

  function crumbsHTML(path) {
    const parts = String(path || '').split('/').filter(Boolean);
    let acc = '';
    const items = [`<button data-lib-path="">书库</button>`];
    parts.forEach(p => {
      acc = acc ? `${acc}/${p}` : p;
      items.push(`<span class="sep">/</span><button data-lib-path="${esc(acc)}">${esc(p)}</button>`);
    });
    return `<div class="crumbs">${items.join('')}</div>`;
  }

  function libraryBodyHTML() {
    const lib = S.library;
    if (lib.error) {
      return `<div class="error-box">${icon('warning')}<div><b>这个目录没读出来</b><span>${esc(lib.error)}</span></div><button class="btn sm" data-act="refreshLibrary">重试</button></div>`;
    }
    if (!lib.loaded && !lib.items.length) {
      return `<div class="book-grid">${Array.from({ length: 8 }).map(() => `<div style="aspect-ratio:2/3.45;border-radius:18px;background:var(--panel-2);animation:shimmer 1.4s linear infinite"></div>`).join('')}</div>`;
    }
    const filtered = filteredLibraryItems();
    if (!filtered.length) {
      const isFiltering = !!lib.filter.trim();
      return `<div class="empty">${bookStackArt()}<b>${isFiltering ? '没有匹配的条目' : '书架还空着'}</b><span>${isFiltering ? '换个词试试，或清空筛选。' : '去「找书」下载一本，文件会自动出现在这里。'}</span>
        ${isFiltering ? '<button class="btn sm" data-act="clearLibFilter">清空筛选</button>' : '<button class="btn primary sm" data-act="openSearch">去找书</button>'}</div>`;
    }
    if (lib.view === 'list') {
      return `<div class="lib-list-panel"><table class="tbl">
        <thead><tr><th>名称</th><th>类型</th><th>大小</th><th>修改时间</th><th></th></tr></thead>
        <tbody>${filtered.map(it => {
          const rel = joinPath(lib.path, it.name);
          const type = itemType(it);
          return `<tr>
            <td class="name">${esc(it.name)}</td>
            <td><span class="tag">${esc(type)}</span></td>
            <td class="mono">${it.is_dir ? '—' : fmtBytes(it.size)}</td>
            <td class="mono">${fmtWhen(it.modified_ms)}</td>
            <td class="acts row-actions">
              ${it.is_dir ? `<button class="btn" data-act="zipPath" data-path="${esc(rel)}">打包</button><button class="btn" data-act="enterDir" data-path="${esc(rel)}">打开</button>` : `<button class="btn" data-act="downloadPath" data-path="${esc(rel)}">${isNarrow() ? '存到手机' : '下载'}</button><button class="btn" data-act="revealPath" data-path="${esc(rel)}">定位</button>`}
            </td>
          </tr>`;
        }).join('')}</tbody></table>
        <div class="lib-foot"><span>${filtered.length} 项${lib.items.length > filtered.length ? `（已筛选，共 ${lib.items.length}）` : ''}</span><span class="spacer"></span><span>${lib.running ? '扫描中…' : '扫描完成'}</span></div>
      </div>`;
    }
    const cards = filtered.map(it => {
      const rel = joinPath(lib.path, it.name);
      if (it.is_dir) {
        const isAudio = /_audio|audio|有声/i.test(it.name);
        return `<div class="shelf-card folder-card" data-shelf-open="${esc(rel)}">
          <div class="folder-visual">${icon(isAudio ? 'headphones' : 'folder', 'xl')}<span class="format-label">${isAudio ? 'AUDIO BOOK' : 'FOLDER'}</span></div>
          <div class="shelf-name">${esc(it.name)}</div>
          <div class="shelf-meta"><span class="tag">${isAudio ? '有声书' : '文件夹'}</span><span>${fmtWhen(it.modified_ms)}</span></div>
          <div class="shelf-acts"><button class="btn" data-act="zipPath" data-path="${esc(rel)}">${icon('download')}打包</button><span class="spacer"></span><button class="btn" data-act="revealPath" data-path="${esc(rel)}" title="定位">${icon('external')}</button></div>
        </div>`;
      }
      const ext = extOf(it.name);
      const cover = `<div class="shelf-cover"><div class="cover no-img">${typoCover(stemOf(it.name), '本地 · ' + (ext || '文件'), { titleSize: '14px' })}</div></div>`;
      return `<div class="shelf-card">
        <div data-act="downloadPath" data-path="${esc(rel)}" style="cursor:pointer">${cover}</div>
        <div class="shelf-name" title="${esc(it.name)}">${esc(stemOf(it.name))}</div>
        <div class="shelf-meta"><span class="tag mono">${esc(ext || 'FILE')}</span><span>${fmtBytes(it.size)}</span><span>${fmtWhen(it.modified_ms).slice(5, 10)}</span></div>
        <div class="shelf-acts"><button class="btn" data-act="downloadPath" data-path="${esc(rel)}">${icon('download')}${isNarrow() ? '存到手机' : '下载'}</button><span class="spacer"></span><button class="btn" data-act="revealPath" data-path="${esc(rel)}" title="定位">${icon('external')}</button></div>
      </div>`;
    }).join('');
    return `<div class="book-grid">${cards}</div>`;
  }

  function filteredLibraryItems() {
    const lib = S.library;
    const q = lib.filter.trim().toLowerCase();
    let items = lib.items.slice();
    if (q) items = items.filter(x => x.name.toLowerCase().includes(q));
    items.sort((a, b) => {
      if (!!b.is_dir - !!a.is_dir) return (!!b.is_dir) - (!!a.is_dir);
      return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
    });
    return items.slice(0, 300);
  }

  function renderLibraryBody() {
    const b = $('#libBody');
    if (!b) return;
    b.innerHTML = libraryBodyHTML();
    fillIcons(b);
    const hint = $('.lib-hint'); if (hint) hint.innerHTML = S.library.running ? '<span class="spinner" style="width:12px;height:12px"></span> 正在扫描' : (S.library.loaded ? `共 ${S.library.items.length} 项` : '');
  }

  function itemType(it) {
    if (it.is_dir) return /_audio|audio|有声/i.test(it.name) ? '有声书' : '文件夹';
    return (extOf(it.name) || '文件').toUpperCase();
  }
  function extOf(name) { const m = String(name).match(/\.([a-z0-9]{1,6})$/i); return m ? m[1].toLowerCase() : ''; }
  function stemOf(name) { return String(name).replace(/\.([a-z0-9]{1,6})$/i, ''); }
  function joinPath(base, name) { return base ? `${base}/${name}` : name; }
  function encodePath(p) { return String(p || '').split('/').map(encodeURIComponent).join('/'); }

  async function loadLibrary(path, start = true) {
    const token = ++S.library.token;
    S.library.path = path || '';
    S.library.items = [];
    S.library.loaded = false;
    S.library.error = '';
    S.library.running = true;
    S.library.filter = '';
    if (S.view !== 'library') { setView('library'); return; }
    render();
    try {
      const data = await api(`/api/library?path=${encodeURIComponent(path || '')}&start=${start ? 'true' : 'false'}`);
      if (token !== S.library.token) return;
      applyLibraryData(data);
    } catch (e) {
      if (token !== S.library.token) return;
      if (!isAuthError(e)) S.library.error = e.message || '读取书库失败';
      S.library.running = false;
      S.library.loaded = true;
      renderLibraryBody();
      if (e.status === 429) toast('扫描太频繁，等几秒再试', 'bad');
      return;
    }
    if (S.library.running) scheduleLibraryPoll(token);
    else renderLibraryBody();
  }

  function applyLibraryData(data) {
    S.library.items = data.items || [];
    S.library.running = !!data.running;
    S.library.loaded = true;
    S.library.error = data.error || '';
    S.library.total = data.total || S.library.items.length;
    renderLibraryBody();
  }

  function scheduleLibraryPoll(token) {
    setTimeout(async () => {
      if (token !== S.library.token || !S.library.running) return;
      try {
        const data = await api(`/api/library?path=${encodeURIComponent(S.library.path)}&start=false`);
        if (token !== S.library.token) return;
        applyLibraryData(data);
        if (S.library.running) scheduleLibraryPoll(token);
      } catch (e) {
        if (token !== S.library.token) return;
        S.library.running = false;
        if (!isAuthError(e)) S.library.error = e.message || '扫描中断';
        renderLibraryBody();
      }
    }, 900);
  }

  function openShelfItem(rel) {
    if (!rel) return;
    const item = S.library.items.find(x => joinPath(S.library.path, x.name) === rel);
    if (item && item.is_dir) { loadLibrary(rel, true); return; }
    downloadPath(rel);
  }

  async function refreshLibrary() {
    await loadLibrary(S.library.path || '', true);
  }

  function downloadPath(rel) {
    if (!rel) return;
    const a = document.createElement('a');
    a.href = '/files/' + encodePath(rel);
    a.download = rel.split('/').pop();
    document.body.appendChild(a); a.click(); a.remove();
  }
  function zipPath(rel) {
    if (!rel) return;
    const a = document.createElement('a');
    a.href = '/download-zip/' + encodePath(rel);
    a.download = (rel.split('/').pop() || 'book') + '.zip';
    document.body.appendChild(a); a.click(); a.remove();
  }

  async function openLocalFolder(payload) {
    try {
      const data = await api('/local/open-folder', { method: 'POST', body: payload });
      if (data && data.ok === false) toast(data.error || '没有打开目录', 'bad');
    } catch (e) { toast('仅托盘启动器可以打开本机目录', 'bad'); }
  }
  async function revealPath(rel) {
    try {
      const data = await api('/local/reveal', { method: 'POST', body: { path: rel } });
      if (data && data.ok === false) toast(data.error || '没有找到文件', 'bad');
    } catch (e) { toast('仅托盘启动器可以定位文件', 'bad'); }
  }
  function openDownloadFolder() {
    if (!S.local) { toast('当前不是由托盘启动器打开', 'info'); return; }
    openLocalFolder({ which: 'downloads' });
  }

  /* ---------- phone / LAN ---------- */
  async function ensurePhoneData() {
    try {
      const r = await fetch('/local/info', { credentials: 'same-origin', cache: 'no-store' });
      if (r.ok) S.local = await r.json();
    } catch { /* keep old info */ }
    if (!S.library.loaded) {
      try {
        const data = await api('/api/library?path=&start=false');
        S.library.items = data.items || [];
        S.library.path = '';
        S.library.loaded = true;
        S.library.running = false;
      } catch { /* engine may still be starting */ }
    }
  }

  async function toggleLan() {
    const next = !(S.local && S.local.lan);
    try {
      const data = await api('/local/lan', { method: 'POST', body: { enabled: next } });
      S.local = Object.assign({}, S.local || {}, data.info || {}, { lan: next });
      try {
        const r = await fetch('/local/info', { credentials: 'same-origin', cache: 'no-store' });
        if (r.ok) S.local = await r.json();
      } catch { /* keep current state */ }
      toast(next ? '内网访问已开启' : '内网访问已关闭', next ? 'ok' : 'info');
      render();
      if (next) {
        const url = S.local.mobile_url || '';
        if (url) setTimeout(() => toast('手机访问地址已准备好', 'ok'), 600);
      }
    } catch (e) {
      toast(e.message || '切换失败', 'bad');
    }
  }

  async function setDefaultOpen(mode) {
    const want = mode === 'lan' ? 'lan' : 'local';
    try {
      const data = await api('/local/prefs', { method: 'POST', body: { default_open: want } });
      S.local = Object.assign({}, S.local || {}, data.info || {}, {
        default_open: data.default_open,
        open_url: data.open_url,
      });
      if (want === 'lan' && !(S.local && S.local.lan)) toast('已记住内网地址，但内网访问还没开启', 'info');
      else toast(want === 'lan' ? '以后启动打开内网地址' : '以后启动打开本机地址', 'ok');
      render();
    } catch (e) {
      toast(e.message || '保存失败', 'bad');
    }
  }

  async function refreshPhone() {
    await ensurePhoneData();
    await refreshStatus();
    if (S.view === 'phone') render();
    toast('已刷新');
  }

  function lanOrigin() {
    return (S.local && S.local.lan_url ? String(S.local.lan_url).replace(/\/$/, '') : location.origin);
  }

  function copyFileLink(rel) {
    if (!rel) return;
    const token = (S.local && S.local.token) || '';
    const url = `${lanOrigin()}/files/${encodePath(rel)}${token ? `?k=${encodeURIComponent(token)}` : ''}`;
    copyText(url, '下载链接已复制，发到手机上即可');
  }

  function renderPhonePage(el) {
    const l = S.local || {};
    const lan = !!l.lan;
    const mobile = l.mobile_url || '';
    const token = l.token || '';
    const files = (S.library.items || []).filter(x => !x.is_dir).slice(0, 12);
    const pathLabel = S.library.path ? `当前目录 /${esc(S.library.path)}` : '书库根目录';
    const hereOnPhone = isNarrow();

    el.innerHTML = `<section class="page phone-page">
      <div class="page-head">
        <div>
          <h1 class="page-title">手机与平板</h1>
          <p class="page-sub">同一 Wi-Fi 下打开地址或扫码，就能在手机上看书库、把书直接存进手机。电脑上的原件不会移动，也不会被替换。</p>
        </div>
        <div class="page-aside">
          <button class="btn sm" data-act="refreshPhone">${icon('refresh')}刷新</button>
          <button class="btn ${lan ? 'danger' : 'primary'} sm" data-act="toggleLan">${icon('mobile')}${lan ? '关闭内网访问' : '开启内网访问'}</button>
        </div>
      </div>

      <div class="phone-layout">
        <div class="phone-card">
          <div class="phone-headline">
            <span class="conn-dot ${lan ? 'on' : ''}"></span>
            <b>${lan ? '内网入口已开启' : '内网入口未开启'}</b>
            <span class="tag ${lan ? 'green' : ''}">${lan ? '需要访问码' : '仅本机'}</span>
          </div>
          ${lan ? `
            <div class="phone-field"><span class="k">手机访问地址</span><span class="v mono" id="phoneUrl">${esc(mobile || '没有检测到局域网地址')}</span></div>
            <div class="phone-field"><span class="k">访问码</span><span class="v mono token">${esc(token)}</span></div>
            <div class="phone-actions">
              <button class="btn sm primary" data-act="copyLan">${icon('copy')}复制链接</button>
              <button class="btn sm" data-act="openLan">${icon('external')}在本机打开</button>
            </div>
            <p class="soft-note" style="margin-top:12px">第一次在手机上打开会要求输入访问码；扫码会自动带上。地址只在当前局域网有效，换 Wi-Fi 后会变。</p>
          ` : `
            <p class="phone-empty">开启后，本机会在局域网里开一个受访问码保护的书库入口。只有同一 Wi-Fi 下的设备能看到。</p>
            <ul class="phone-tips">
              <li>手机和电脑连同一个 Wi-Fi；</li>
              <li>在手机上打开地址，或直接扫右边的二维码；</li>
              <li>在书库里点「存到手机」，文件就会保存到手机本地。</li>
            </ul>
            <div class="phone-actions"><button class="btn sm primary" data-act="toggleLan">${icon('mobile')}开启内网访问</button></div>
          `}
        </div>
        <div class="phone-qr-card">
          ${lan ? `
            <div class="qr-box"><img src="/local/qr.svg?ts=${Date.now()}" alt="手机访问二维码" width="220" height="220"></div>
            <div class="qr-caption">扫码打开手机书库</div>
          ` : `<div class="qr-off">${icon('mobile', 'xl')}<span>开启内网后显示二维码</span></div>`}
        </div>
      </div>

      <div class="phone-card" style="margin-top:18px">
        <div class="phone-headline">
          <b>从书库发到手机</b>
          <span class="spacer"></span>
          <span class="soft-note">${esc(pathLabel)} · ${files.length ? `${files.length} 个文件` : '暂无文件'}</span>
        </div>
        ${hereOnPhone ? `<p class="soft-note" style="margin-top:6px">你正在手机上浏览。下面的「存到手机」会直接保存到这台设备。</p>` : `<p class="soft-note" style="margin-top:6px">复制链接发到手机聊天窗口，点开就能下载；也可以在手机上打开书库页直接取书。</p>`}
        <div class="phone-file-list">
          ${files.length ? files.map(it => {
            const rel = joinPath(S.library.path, it.name);
            const ext = (extOf(it.name) || 'FILE').toUpperCase();
            return `<div class="phone-file">
              <span class="pf-ext">${esc(ext)}</span>
              <div class="pf-copy"><b>${esc(stemOf(it.name))}</b><span>${fmtBytes(it.size)} · ${fmtWhen(it.modified_ms)}</span></div>
              <div class="pf-acts">
                <button class="btn sm" data-act="copyFileLink" data-path="${esc(rel)}">${icon('link')}复制链接</button>
                <a class="btn sm primary" href="/files/${encodePath(rel)}" download="${esc(it.name)}">${icon('download')}存到手机</a>
              </div>
            </div>`;
          }).join('') : `<div class="phone-empty-list">${icon('books')}<b>书库还空着</b><span>先下载一本书，再回来发到手机。</span><button class="btn sm primary" data-act="openSearch">去找一本</button></div>`}
        </div>
      </div>

      <p class="soft-note" style="margin-top:14px">如果手机打不开地址，检查 Windows 防火墙第一次弹窗时是否允许了「专用网络」，并确认手机与电脑在同一网段。</p>
    </section>`;
    fillIcons(el);
  }

  /* ---------- updates ---------- */
  function renderUpdatesPage(el) {
    const u = S.updates;
    const d = u.data || {};
    const updates = d.updates || [];
    const noUpdates = d.no_updates || [];
    const scanned = d.scanned || 0, total = d.total || 0;
    const running = !!d.running;
    el.innerHTML = `<section class="page">
      <div class="page-head">
        <div>
          <h1 class="page-title">追更检查</h1>
          <p class="page-sub">扫描本地已经下载的书，看看远端有没有新章节。只检查目录，不会重新下载旧章节。</p>
        </div>
        <div class="page-aside">
          <span class="head-note">${icon('timer')}<span>${d.error ? '扫描中断' : running ? '扫描中' : (d.scanned ? '扫描完成' : '尚未扫描')}</span></span>
          <button class="btn primary sm" data-act="refreshUpdates" ${running ? 'disabled' : ''}>${icon('refresh')}${d.scanned ? '重新扫描' : '开始扫描'}</button>
        </div>
      </div>
      <div class="scan-strip">
        <div class="scan-stat"><span class="k">有更新</span><span class="v accent">${updates.length}</span><span class="k">本</span></div>
        <div class="scan-stat"><span class="k">已最新</span><span class="v">${noUpdates.length}</span><span class="k">本</span></div>
        <div class="scan-stat"><span class="k">已检查</span><span class="v mono" style="font-size:15px">${fmtNum(scanned)} / ${fmtNum(total || '—')}</span></div>
        <span class="spacer"></span>
        <div class="scan-progress"><div class="mini-bar"><i style="width:${total ? pct(scanned, total) : 0}%"></i></div><span>${running ? '正在读取本地书目与远端目录…' : (d.error ? esc(d.error) : '扫描是只读的，不会改动书稿')}</span></div>
      </div>
      ${u.error ? `<div class="error-box" style="margin-bottom:16px">${icon('warning')}<div><b>扫描没有完成</b><span>${esc(u.error)}</span></div><button class="btn sm" data-act="refreshUpdates">重试</button></div>` : ''}
      ${updates.length ? `<div class="update-panel"><header><h2>有新章节</h2><span class="count">${updates.length} 本</span></header>
        ${updates.map(row => updateRowHTML(row, true)).join('')}</div>` : ''}
      ${noUpdates.length ? `<div class="update-panel"><header><h2>已经追上</h2><span class="count">${noUpdates.length} 本</span></header>
        ${noUpdates.map(row => updateRowHTML(row, false)).join('')}</div>` : ''}
      ${(!updates.length && !noUpdates.length) ? `<div class="update-panel"><div class="empty">${updatesArt()}<b>${running ? '正在检查' : '还没有可追更的书'}</b><span>${running ? '扫描本地书目需要一点时间，进度会自己更新。' : '先在书库里放几本下载完成的书，再回来检查。'}</span>${running ? '' : '<button class="btn primary sm" data-act="openSearch" style="margin-top:6px">去找一本</button>'}</div></div>` : ''}
    </section>`;
    fillIcons(el);
  }

  function updateRowHTML(row, hasUpdate) {
    const newCount = Number(row.new_count || Math.max(0, (row.remote_total || 0) - (row.local_total || 0)));
    return `<div class="update-row">
      <div><div class="update-title">${esc(row.book_name || `书籍 ${row.book_id}`)}</div><div class="update-sub">${esc(row.folder || row.book_id)}</div></div>
      <div class="update-nums">
        <span>本地 <b>${fmtNum(row.local_total || 0)}</b></span>
        <span>远端 <b>${fmtNum(row.remote_total || 0)}</b></span>
        ${hasUpdate && newCount ? `<span class="new">+${fmtNum(newCount)}</span>` : ''}
      </div>
      <div class="update-actions">
        ${row.is_ignored ? '<span class="tag">已忽略</span>' : hasUpdate ? `<button class="btn sm" data-act="updateNow" data-book="${esc(row.book_id)}">${icon('download')}更新</button>` : '<span class="tag green">已最新</span>'}
      </div>
    </div>`;
  }

  function updatesArt() {
    return `<div class="empty-art"><svg viewBox="0 0 120 100" fill="none">
      <path d="M30 22h52a8 8 0 0 1 8 8v50H38a8 8 0 0 1-8-8V22Z" stroke="currentColor" stroke-width="1.2"/>
      <path d="M42 40h34M42 50h26M42 60h30" stroke="currentColor" stroke-width="1" opacity=".5"/>
      <circle cx="88" cy="70" r="14" stroke="currentColor" stroke-width="1.2"/>
      <path d="M88 64v6l4 3" stroke="currentColor" stroke-width="1.2"/>
    </svg></div>`;
  }

  async function loadUpdates(start = false) {
    const token = ++S.updates.token;
    S.updates.startedOnce = true;
    S.updates.loading = true;
    S.updates.error = '';
    if (S.view === 'updates') render();
    try {
      const data = await api(`/api/updates?start=${start ? 'true' : 'false'}`);
      if (token !== S.updates.token) return;
      S.updates.data = data;
      S.updates.loading = false;
      if (S.view === 'updates') render();
      const newBooks = (data.updates || []).reduce((sum, x) => sum + Number(x.new_count || 0), 0);
      const dot = $('#updateDot');
      if (dot) dot.hidden = !(newBooks > 0);
    } catch (e) {
      if (token !== S.updates.token) return;
      S.updates.loading = false;
      if (!isAuthError(e)) { S.updates.error = e.message || '扫描失败'; toast(S.updates.error, 'bad'); }
      if (S.view === 'updates') render();
      return;
    }
    if (S.updates.data && S.updates.data.running) {
      setTimeout(() => { if (token === S.updates.token) loadUpdates(false); }, 1100);
    }
  }

  async function updateNow(bookId) {
    try { await createJob(bookId); }
    catch (e) { toast(e.message || '加入更新任务失败', 'bad'); }
  }

  /* ---------- history ---------- */
  function renderHistoryPage(el) {
    const h = S.history;
    el.innerHTML = `<section class="page">
      <div class="page-head">
        <div>
          <h1 class="page-title">下载记录</h1>
          <p class="page-sub">成功与失败都留在这里，方便回头找一本书，或排查一次中断。</p>
        </div>
        <div class="page-aside">
          <button class="btn sm" data-act="exportHistory" ${h.items.length ? '' : 'disabled'}>${icon('download')}导出 CSV</button>
        </div>
      </div>
      <div class="history-toolbar">
        <div class="hist-search">${icon('search')}<input class="field" id="histSearch" value="${esc(h.q)}" placeholder="按书名或书籍 ID 筛选"></div>
        <span class="grow"></span>
        <span class="soft-note">${h.loading ? '读取中…' : `${h.items.length} 条记录`}</span>
        <button class="btn sm" data-act="refreshHistory">${icon('refresh')}刷新</button>
      </div>
      ${h.error ? `<div class="error-box" style="margin-bottom:16px">${icon('warning')}<div><b>记录没读出来</b><span>${esc(h.error)}</span></div></div>` : ''}
      <div class="history-panel" id="historyBody">${historyBodyHTML()}</div>
    </section>`;
    fillIcons(el);
  }

  function historyBodyHTML() {
    const h = S.history;
    if (h.loading && !h.items.length) return `<div style="padding:20px">${'<span class="skel-line w70"></span><span class="skel-line w55"></span><span class="skel-line w40"></span>'}</div>`;
    if (!h.items.length) return `<div class="empty">${historyArt()}<b>还没有下载记录</b><span>完成或失败的任务都会被记在这里，最多保留最近的记录。</span></div>`;
    return `<table class="tbl">
      <thead><tr><th>时间</th><th>书名</th><th>进度</th><th>状态</th><th>书籍 ID</th></tr></thead>
      <tbody>${h.items.map(it => {
        const ok = String(it.status || '').toLowerCase() === 'success';
        return `<tr>
          <td class="when">${fmtWhen(it.timestamp || it.time || it.created_at)}</td>
          <td><div class="book">${esc(it.book_name || '未命名')}</div><span class="id">${esc(it.author || '')}</span></td>
          <td class="mono">${esc(it.progress || '—')}</td>
          <td><span class="state ${ok ? 'done' : 'failed'}">${ok ? '成功' : '失败'}</span></td>
          <td class="mono">${esc(it.book_id || '—')}</td>
        </tr>`;
      }).join('')}</tbody>
    </table>
    <div class="history-foot"><span>最近 ${h.items.length} 条</span><span class="spacer"></span><span>来自本地下载内核</span></div>`;
  }

  function historyArt() {
    return `<div class="empty-art"><svg viewBox="0 0 120 100" fill="none">
      <path d="M26 24h68v62H26z" stroke="currentColor" stroke-width="1.2"/>
      <path d="M36 40h44M36 50h38M36 60h30" stroke="currentColor" stroke-width="1" opacity=".5"/>
      <path d="M70 70l6 6 10-12" stroke="currentColor" stroke-width="1.4"/>
    </svg></div>`;
  }

  async function loadHistory(q = '') {
    const token = ++S.history.token;
    S.history.q = q;
    S.history.loading = true;
    S.history.error = '';
    if (S.view === 'history') render();
    try {
      const data = await api(`/api/history?limit=300&q=${encodeURIComponent(q)}`);
      if (token !== S.history.token) return;
      S.history.items = Array.isArray(data) ? data : (data.items || data.records || []);
      S.history.loading = false;
    } catch (e) {
      if (token !== S.history.token) return;
      S.history.loading = false;
      if (!isAuthError(e)) S.history.error = e.message || '读取记录失败';
    }
    if (S.view === 'history') render();
  }

  function exportHistoryCSV() {
    const rows = [['时间', '书名', '作者', '进度', '状态', '书籍ID']];
    S.history.items.forEach(it => rows.push([
      fmtWhen(it.timestamp || it.time || it.created_at),
      it.book_name || '',
      it.author || '',
      it.progress || '',
      it.status || '',
      it.book_id || '',
    ]));
    const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `番茄书库-下载记录-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  /* ---------- settings ---------- */
  async function ensureSettings() {
    if (S.settings) { if (S.view === 'settings') render(); return; }
    if (S.settingsLoading) return;
    S.settingsLoading = true;
    S.settingsError = '';
    renderSettingsPage($('#view'));
    try {
      const data = await api('/api/config/full');
      S.settings = data;
      S.draft = JSON.parse(JSON.stringify(data));
      try {
        const r = await fetch('/local/info', { credentials: 'same-origin', cache: 'no-store' });
        if (r.ok) S.local = await r.json();
      } catch { /* launch settings are optional */ }
      S.settingsLoading = false;
      S.settingsDirty = false;
    } catch (e) {
      S.settingsLoading = false;
      if (!isAuthError(e)) S.settingsError = e.message || '读取设置失败';
    }
    if (S.view === 'settings') render();
  }

  function renderSettingsPage(el) {
    if (!el) return;
    if (S.settingsLoading && !S.settings) {
      el.innerHTML = `<section class="page"><h1 class="page-title">设置</h1><div style="margin-top:28px">${'<span class="skel-line w40"></span><span class="skel-line w60"></span><span class="skel-line w50"></span>'}</div></section>`;
      return;
    }
    if (S.settingsError && !S.settings) {
      el.innerHTML = `<section class="page"><div class="page-head"><div><h1 class="page-title">设置</h1><p class="page-sub">读取配置失败。</p></div></div>
        <div class="error-box">${icon('warning')}<div><b>无法读取配置</b><span>${esc(S.settingsError)}</span></div><button class="btn sm" data-act="reloadSettings">重试</button></div></section>`;
      fillIcons(el);
      return;
    }
    const c = S.draft || S.settings;
    if (!c) return;
    const sec = settingsSections(c);
    el.innerHTML = `<section class="page">
      <div class="page-head">
        <div>
          <h1 class="page-title">设置</h1>
          <p class="page-sub">输出格式、并发、有声书与段评。改动会写回下载内核的 config.yml。</p>
        </div>
        <div class="page-aside">
          <button class="btn sm" data-act="reloadSettings">${icon('refresh')}重新读取</button>
        </div>
      </div>
      <div class="settings-layout">
        <nav class="settings-index">
          <div class="label">SECTIONS</div>
          ${sec.index.map(x => `<button data-act="scrollSettings" data-target="${x.id}">${esc(x.label)}</button>`).join('')}
        </nav>
        <div class="settings-main" id="settingsMain">
          ${sec.html}
          <div class="settings-savebar ${S.settingsDirty ? 'dirty' : ''}" id="saveBar">
            <span class="dirty">有未保存的改动</span>
            <span class="spacer"></span>
            <button class="btn sm" data-act="reloadSettings">放弃改动</button>
            <button class="btn primary" data-act="saveSettings">${icon('check')}保存设置</button>
          </div>
        </div>
      </div>
    </section>`;
    fillIcons(el);
  }

  function settingsSections(c) {
    const index = [
      { id: 'sec-launch', label: '启动与访问' },
      { id: 'sec-output', label: '输出与命名' },
      { id: 'sec-path', label: '保存位置' },
      { id: 'sec-network', label: '网络与重试' },
      { id: 'sec-audio', label: '有声书' },
      { id: 'sec-media', label: '段评与媒体' },
      { id: 'sec-advanced', label: '高级' },
      { id: 'sec-about', label: '关于服务' },
    ];
    const num = (field, label, unit = '', attrs = '') => `<div class="form-row"><label>${label}${unit ? `<span class="unit">${unit}</span>` : ''}</label><input class="field" type="number" data-field="${field}" value="${esc(c[field] ?? '')}" ${attrs}></div>`;
    const txt = (field, label, placeholder = '') => `<div class="form-row"><label>${label}</label><input class="field" data-field="${field}" value="${esc(c[field] ?? '')}" placeholder="${esc(placeholder)}"></div>`;
    const sw = (field, title, desc) => `<div class="switch-row"><div class="copy"><b>${title}</b><span>${desc}</span></div><button class="switch ${c[field] ? 'on' : ''}" data-switch="${field}" role="switch" aria-checked="${!!c[field]}"></button></div>`;
    const sel = (field, label, options) => `<div class="form-row"><label>${label}</label><select class="field" data-field="${field}">${options.map(o => {
      const v = typeof o === 'string' ? o : o.value, l = typeof o === 'string' ? o : o.label;
      return `<option value="${esc(v)}" ${String(c[field]) === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
    }).join('')}</select></div>`;

    const l = S.local || {};
    const openMode = l.default_open === 'lan' ? 'lan' : 'local';
    const launch = `<section class="settings-section" id="sec-launch">
      <h2>启动与访问</h2><p class="sec-desc">双击 TomatoDesk.exe 时浏览器打开哪个地址；手机、平板要连进来，先开内网访问。改完立即生效。</p>
      <div class="form-row full" style="margin-top:10px"><label style="margin-bottom:9px">启动时打开</label>
        <div class="seg" data-local="default_open">
          <button data-value="local" class="${openMode === 'local' ? 'on' : ''}">本机地址</button>
          <button data-value="lan" class="${openMode === 'lan' ? 'on' : ''}">内网地址</button>
        </div>
      </div>
      <div class="switch-row"><div class="copy"><b>内网访问</b><span>同一 Wi-Fi 下的手机、平板可以打开这个书库。</span></div>
        <button class="switch ${l.lan ? 'on' : ''}" data-lan-switch role="switch" aria-checked="${!!l.lan}"></button></div>
      <div class="help" style="margin-top:12px">启动会打开 <code style="font-family:var(--font-mono);font-size:9.5px">${esc(l.open_url || location.origin)}</code></div>
      ${l.lan && l.mobile_url ? `<div class="help" style="margin-top:6px">手机地址 <code style="font-family:var(--font-mono);font-size:9.5px">${esc(l.mobile_url)}</code></div>` : ''}
    </section>`;

    const output = `<section class="settings-section" id="sec-output">
      <h2>输出与命名</h2><p class="sec-desc">决定下载完成后留下什么文件。散装模式会把每一章单独存成文件，适合再加工。</p>
      <div class="form-grid">
        <div class="form-row full"><label>默认输出格式<span class="unit">散装会覆盖格式</span></label>
          <div class="seg" data-seg="novel_format" data-kind="format">
            ${['txt', 'epub', 'pdf'].map(v => `<button data-value="${v}" class="${!c.bulk_files && c.novel_format === v ? 'on' : ''}">${v.toUpperCase()}</button>`).join('')}
            <button data-value="bulk" class="${c.bulk_files ? 'on' : ''}">散装章节</button>
          </div></div>
        ${sw('bulk_files', '散装保存', '每章一个文件，不合并成整本。')}
        ${sw('ask_format_after_download', '下载前询问格式', '在任务里弹一次格式选择，适合临时换格式。')}
        ${sel('preferred_book_name_field', '书名优先字段', [
          { value: 'book_name', label: '平台书名（推荐）' },
          { value: 'original_book_name', label: '原始书名' },
          { value: 'book_short_name', label: '短书名' },
          { value: 'ask_after_download', label: '下载后再问' },
        ])}
        ${sw('allow_overwrite_files', '覆盖同名文件', '关闭时，遇到同名文件会保留旧版本。')}
        ${sw('auto_open_downloaded_files', '完成后自动打开文件夹', '适合第一次试书，日常下载建议关闭。')}
        ${txt('pdf_font_path', 'PDF 字体路径', '留空自动检测系统中文字体')}
      </div>
    </section>`;

    const path = `<section class="settings-section" id="sec-path">
      <h2>保存位置</h2><p class="sec-desc">书库扫描的就是这个目录。改完需要重启下载服务，书库才会切过去。</p>
      <div class="path-row"><input class="field" data-field="save_path" value="${esc(c.save_path || '')}" placeholder="留空 = 启动器旁的 downloads 目录">
        <button class="btn" data-act="selectFolder">${icon('folder')}选择</button>
        <button class="btn" data-act="openDownloadFolder">${icon('external')}打开</button></div>
      <div class="help" style="font-size:9.5px;color:var(--ink-4);margin-top:6px">当前运行目录：${esc(S.status?.library_root || S.status?.save_dir || '—')}</div>
      ${S.needRestart ? `<div class="notice">${icon('warning')}<div><b>保存目录已改，重启后生效。</b> 书库仍在旧目录读取，直到服务重启。</div><button class="btn" data-act="restartService">现在重启</button></div>` : ''}
    </section>`;

    const network = `<section class="settings-section" id="sec-network">
      <h2>网络与重试</h2><p class="sec-desc">抓取正文的并发和退避。并发不是越大越好，番茄对同一 IP 有节流。</p>
      <div class="form-grid three">
        ${num('max_workers', '正文并发', '个', 'min="1" max="32"')}
        ${num('request_timeout', '请求超时', '秒', 'min="5" max="300"')}
        ${num('max_retries', '最大重试', '次', 'min="0" max="20"')}
        ${num('min_wait_time', '最短等待', '毫秒', 'min="0" max="10000"')}
        ${num('max_wait_time', '最长等待', '毫秒', 'min="0" max="20000"')}
        ${num('min_connect_timeout', '连接超时', '秒', 'min="1" max="60" step="0.5"')}
      </div>
      ${sw('auto_clear_dump', '自动清理临时抓取文件', '下载完成后删除中间的 dump 文件，省空间。')}
    </section>`;

    const audio = `<section class="settings-section" id="sec-audio">
      <h2>有声书</h2><p class="sec-desc">用 Edge TTS 或第三方接口把正文读成音频。长书会跑很久，建议先下载正文。</p>
      <div class="form-grid">
        ${sw('enable_audiobook', '默认生成有声书', '每次下载任务都会顺带生成音频。')}
        ${sel('audiobook_format', '音频格式', ['mp3', 'wav', 'm4a', 'aac', 'flac'])}
        ${txt('audiobook_voice', '音色', '例如 zh-CN-XiaoxiaoNeural')}
        ${txt('audiobook_rate', '语速', '+0%')}
        ${txt('audiobook_volume', '音量', '+0%')}
        ${txt('audiobook_pitch', '音调', '+0Hz')}
        ${num('audiobook_concurrency', '音频并发', '个', 'min="1" max="16"')}
        ${sel('audiobook_tts_provider', 'TTS 提供方', [{ value: 'edge', label: 'Edge TTS（免费）' }, { value: 'third_party', label: '第三方接口' }])}
      </div>
      ${c.audiobook_tts_provider === 'third_party' ? `<div class="form-grid" style="margin-top:4px">
        <div class="form-row full">${txt('audiobook_tts_api_url', '接口地址', 'https://…')}</div>
        ${txt('audiobook_tts_api_token', '接口 Token', '本地保存')}
        ${txt('audiobook_tts_model', '模型名', '例如 tts-1')}
      </div>` : ''}
    </section>`;

    const media = `<section class="settings-section" id="sec-media">
      <h2>段评与媒体</h2><p class="sec-desc">段评只在 EPUB 里保留得最好。图片和头像会明显增加体积，按需打开。</p>
      <div class="form-grid">
        ${sw('enable_segment_comments', '抓取段评', '把章节里的热门段评一起保存。')}
        ${sw('segment_comments_popup', '保留段评弹幕样式', '阅读器里以弹层形式显示。')}
        ${sw('segment_comments_sort_by_likes', '按点赞排序', '优先保留高赞段评。')}
        ${num('segment_comments_top_n', '每章最多段评', '条', 'min="1" max="200"')}
        ${num('segment_comments_workers', '段评并发', '个', 'min="1" max="16"')}
        ${num('media_download_workers', '媒体并发', '个', 'min="1" max="16"')}
        ${sw('download_comment_images', '下载段评图片', '会增加体积，但排版更完整。')}
        ${sw('download_comment_avatars', '下载评论头像', '小头像，通常可以关掉。')}
        ${num('jpeg_quality', 'JPEG 质量', '1–100', 'min="1" max="100"')}
        ${num('first_line_indent_em', '首行缩进', 'em', 'min="0" max="4" step="0.1"')}
        ${num('media_max_dimension_px', '图片最大边长', 'px', 'min="200" max="4000"')}
        ${num('media_limit_per_chapter', '每章图片上限', '张', 'min="0" max="200"')}
        ${sw('convert_heic_to_jpeg', 'HEIC 转 JPEG', '兼容性更好，编辑推荐。')}
        ${sw('force_convert_images_to_jpeg', '强制全部转 JPEG', '会损失一点透明通道。')}
        ${sw('keep_heic_original', '保留 HEIC 原图', '会多占一份空间。')}
      </div>
    </section>`;

    const advanced = `<section class="settings-section" id="sec-advanced">
      <h2>高级</h2><p class="sec-desc">官方 API 开关与备用接口列表。改这些之前，确认你知道自己在做什么。</p>
      <div class="form-grid">
        ${sw('use_official_api', '使用官方 API', '关闭后走备用接口，通常更慢，但可能绕过限制。')}
        <div class="form-row full"><label>备用接口列表<span class="unit">每行一个</span></label>
          <textarea class="field" data-field="api_endpoints" data-list="1" rows="5" placeholder="https://…">${esc((c.api_endpoints || []).join('\n'))}</textarea>
          <div class="help">留空使用程序内置的接口顺序。</div></div>
      </div>
      <div class="notice">${icon('info')}<div>修改 <b>保存目录</b>、<b>官方 API</b> 和 <b>并发</b> 后，正在运行的任务不会改变；新任务才会用新配置。</div></div>
    </section>`;

    const about = `<section class="settings-section" id="sec-about">
      <h2>关于服务</h2><p class="sec-desc">这是一个本地工具。关掉浏览器不会停止下载，服务会留在托盘里继续跑。</p>
      <dl class="about-grid">
        <div><dt>启动器版本</dt><dd>${esc(S.local?.version || '—')}</dd></div>
        <div><dt>下载内核</dt><dd>${esc(S.status?.version || S.local?.backend_version || '—')}</dd></div>
        <div><dt>端口（界面 / 内核）</dt><dd>${esc(S.local?.ui_port || '—')} / ${esc(S.local?.backend_port || '—')}</dd></div>
        <div><dt>书库目录</dt><dd>${esc(S.local?.library_root || S.status?.library_root || S.status?.save_dir || '—')}</dd></div>
        <div><dt>配置目录</dt><dd>${esc(S.local?.data_dir || '—')}</dd></div>
        <div><dt>运行方式</dt><dd>${S.local?.tray ? '托盘托管' : (S.local?.attached ? '连接已有实例' : '开发模式')}</dd></div>
      </dl>
      <div class="about-actions">
        <button class="btn sm" data-act="openDownloadFolder">${icon('folder')}打开书库</button>
        <button class="btn sm" data-act="openLogs">${icon('file')}查看日志</button>
        <button class="btn sm" data-act="restartService">${icon('refresh')}重启服务</button>
        <button class="btn sm danger" data-act="quitApp">${icon('power')}退出番茄书库</button>
      </div>
      <div class="help" style="margin-top:14px">配置文件：<code style="font-family:var(--font-mono);font-size:9.5px">${esc(S.local?.config_file || 'data/engine/config.yml')}</code></div>
    </section>`;

    return { index, html: launch + output + path + network + audio + media + advanced + about };
  }

  function setDraft(field, value, dirty = true) {
    if (!S.draft) return;
    if (field === 'novel_format' && value === 'bulk') {
      S.draft.bulk_files = true;
      S.draft.novel_format = 'txt';
      $$('.seg[data-seg="novel_format"] button').forEach(b => b.classList.toggle('on', b.dataset.value === 'bulk'));
    } else if (field === 'novel_format') {
      S.draft.novel_format = value;
      S.draft.bulk_files = false;
    } else {
      S.draft[field] = value;
    }
    if (dirty) {
      S.settingsDirty = true;
      const bar = $('#saveBar'); if (bar) bar.classList.add('dirty');
    }
  }

  async function saveSettings() {
    if (!S.draft) return;
    const payload = JSON.parse(JSON.stringify(S.draft));
    // normalize a few fields the backend validates strictly
    payload.novel_format = String(payload.novel_format || 'epub').toLowerCase();
    payload.preferred_book_name_field = String(payload.preferred_book_name_field || 'book_name').toLowerCase();
    payload.api_endpoints = (payload.api_endpoints || []).map(s => String(s).trim()).filter(Boolean);
    ['max_workers', 'request_timeout', 'max_retries', 'max_wait_time', 'min_wait_time', 'segment_comments_top_n', 'segment_comments_workers', 'media_download_workers', 'jpeg_quality', 'media_max_dimension_px', 'media_limit_per_chapter', 'audiobook_concurrency'].forEach(k => {
      payload[k] = Number(payload[k]);
      if (!Number.isFinite(payload[k])) payload[k] = 0;
    });
    payload.min_connect_timeout = Number(payload.min_connect_timeout);
    payload.first_line_indent_em = Number(payload.first_line_indent_em);
    try {
      const res = await api('/api/config/full', { method: 'POST', body: payload });
      const beforePath = String(S.settings?.save_path || '');
      const afterPath = String(payload.save_path || '');
      S.needRestart = beforePath !== afterPath;
      toast(S.needRestart ? '设置已保存，保存目录需要重启后生效' : '设置已保存', S.needRestart ? 'info' : 'ok');
      S.settings = payload;
      S.draft = JSON.parse(JSON.stringify(payload));
      S.settingsDirty = false;
      try { S.config = await api('/api/config'); } catch { /* ignore */ }
      if (S.view === 'settings') render();
    } catch (e) {
      toast(e.message || '保存失败', 'bad');
    }
  }

  async function selectFolder() {
    try {
      const data = await api('/local/select-folder', { method: 'POST', body: {} });
      if (data && data.path) {
        S.draft.save_path = data.path;
        S.settingsDirty = true;
        render();
        toast('已选择目录，记得保存');
      } else if (data && data.error) {
        toast(data.error, 'bad');
      }
    } catch (e) {
      toast('仅托盘启动器可以打开目录选择器', 'bad');
    }
  }

  async function restartService(silent = false) {
    if (!S.local) { toast('当前不是由托盘启动器打开，无法重启', 'info'); return; }
    if (!silent) {
      const ok = await confirmDialog('重启下载服务？', '正在下载的任务会中断，但已完成的章节会保留。', '重启', false);
      if (!ok) return;
    }
    try {
      toast('正在重启下载服务…', 'info');
      const data = await api('/local/restart', { method: 'POST', body: {} });
      if (data && data.ok === false) { toast(data.error || '重启失败', 'bad'); return; }
      await waitForService();
      toast('服务已重启');
      await refreshStatus();
      S.settings = null; S.draft = null; S.needRestart = false;
      if (S.view === 'settings') ensureSettings();
      if (S.view === 'tasks') refreshJobs(true);
    } catch (e) { toast(e.message || '重启失败', 'bad'); }
  }

  async function waitForService() {
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 700));
      try {
        const r = await fetch('/api/status', { credentials: 'same-origin', cache: 'no-store' });
        if (r.ok) return true;
      } catch { /* keep waiting */ }
    }
    throw new Error('服务没有在预期时间内回来');
  }

  async function quitApp() {
    const ok = await confirmDialog('退出番茄书库？', '下载服务会停止，托盘图标也会消失。未完成的任务下次可以继续。', '退出', true);
    if (!ok) return;
    try {
      await api('/local/quit', { method: 'POST', body: {} });
      toast('已退出，托盘里的书桌收起来了');
      showFarewell();
    } catch (e) { toast(e.message || '退出失败', 'bad'); }
  }

  function showFarewell() {
    const gate = document.createElement('div');
    gate.className = 'gate';
    gate.innerHTML = `<div class="gate-card"><div class="gate-mark">${icon('book-open')}</div>
      <h2>书桌收好了</h2><p>番茄书库已经退出。下次从系统托盘或根目录的 TomatoDesk.exe 重新打开。</p></div>`;
    document.body.appendChild(gate);
  }

  /* ---------- scroll settings ---------- */
  function scrollSettings(id) {
    const sec = document.getElementById(id);
    if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    $$('.settings-index button').forEach(b => b.classList.toggle('on', b.dataset.target === id));
  }

  /* ---------- modal / toast / gate ---------- */
  let modalState = null;

  function openModal({ title, bodyHTML, actions = [], after = null, onClose = null }) {
    closeModal();
    const root = $('#modalRoot');
    const scrim = document.createElement('div');
    scrim.className = 'scrim';
    scrim.addEventListener('click', closeModal);
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.innerHTML = `<div class="modal-head"><h3>${esc(title)}</h3><button class="modal-close" data-close="1" aria-label="关闭">${icon('close')}</button></div>
      <div class="modal-body">${bodyHTML}</div>
      <div class="modal-actions">${actions.map((a, i) => `<button class="btn ${a.kind || 'ghost'}" data-action="${i}">${esc(a.label)}</button>`).join('')}</div>`;
    root.appendChild(scrim);
    root.appendChild(modal);
    modal.querySelector('[data-close]').addEventListener('click', closeModal);
    $$('[data-action]', modal).forEach((btn, i) => btn.addEventListener('click', () => {
      const a = actions[i];
      if (a.onClick) a.onClick();
    }));
    modalState = { scrim, modal, onClose };
    fillIcons(modal);
    setTimeout(() => {
      const first = modal.querySelector('input, [data-action="0"], .modal-close');
      if (first) first.focus();
    }, 60);
    if (after) after();
  }

  function closeModal() {
    if (!modalState) return;
    const { scrim, modal, onClose } = modalState;
    modalState = null;
    scrim.remove();
    modal.remove();
    if (onClose) onClose();
  }

  function confirmDialog(title, body, confirmLabel = '确定', danger = false) {
    return new Promise(resolve => {
      let settled = false;
      const finish = (v) => { if (settled) return; settled = true; closeModal(); resolve(v); };
      openModal({
        title,
        bodyHTML: `<div class="modal-body">${esc(body)}</div>`,
        actions: [
          { label: '先不', kind: 'ghost', onClick: () => finish(false) },
          { label: confirmLabel, kind: danger ? 'primary danger-solid' : 'primary', onClick: () => finish(true) },
        ],
        onClose: () => finish(false),
      });
    });
  }

  function toast(msg, kind = 'ok') {
    const root = $('#toastRoot');
    if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast ' + (kind === 'bad' ? 'bad' : kind === 'info' ? 'info' : '');
    el.innerHTML = `${icon(kind === 'bad' ? 'warning' : kind === 'info' ? 'info' : 'check-circle')}<span>${esc(msg)}</span>`;
    root.appendChild(el);
    while (root.children.length > 3) root.firstElementChild.remove();
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 220); }, 2400);
  }

  /* ---------- gate ---------- */
  async function showGate() {
    if (S.gate) return;
    S.gate = true;
    let root = $('#gateRoot');
    if (!root) {
      root = document.createElement('div');
      root.id = 'gateRoot';
      document.body.appendChild(root);
    }
    root.innerHTML = `<div class="gate"><form class="gate-card" id="gateForm">
      <div class="gate-mark">${icon('lock')}</div>
      <h2>书桌上了锁</h2>
      <p>这个下载服务在启动时设置了访问密码。<br>输入密码，继续整理你的书库。</p>
      <input class="field" id="gatePass" type="password" placeholder="访问密码" autocomplete="current-password">
      <div class="err" id="gateErr"></div>
      <button class="btn primary" type="submit">${icon('arrow-right')}进入书桌</button>
    </form></div>`;
    fillIcons(root);
    setTimeout(() => $('#gatePass')?.focus(), 60);
  }

  async function submitGate(password) {
    const err = $('#gateErr');
    if (!password) { if (err) err.textContent = '先输入密码'; return; }
    try {
      const res = await fetch('/api/login', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) {
        if (err) err.textContent = res.status === 429 ? '尝试太频繁，等一会儿' : '密码不对，再试一次';
        return;
      }
      S.gate = false;
      $('#gateRoot')?.remove();
      toast('已进入书桌');
      await refreshStatus();
      try { S.config = await api('/api/config'); } catch { /* ignore */ }
      await refreshJobs(true);
      render();
    } catch (e) {
      if (err) err.textContent = '服务暂时没有响应';
    }
  }

  /* ---------- actions router ---------- */
  async function handleAction(act, el, e) {
    switch (act) {
      case 'clearSearch':
        S.searchQuery = ''; S.results = []; S.selected = null; S.preview = null; S.searchError = ''; S.searchNote = ''; S.searchAlt = ''; S.sheet = false;
        if ($('#searchInput')) $('#searchInput').value = '';
        renderSearchPage($('#view'));
        $('#searchInput')?.focus();
        break;
      case 'closePlate':
        S.sheet = false;
        renderPlateArea();
        break;
      case 'mDrawerOpen':
        mDrawer(true);
        break;
      case 'mDrawerClose':
        mDrawer(false);
        break;
      case 'mSetUi': {
        const ui = act.dataset.ui === 'desktop' ? 'desktop' : 'mobile';
        location.href = '/?ui=' + ui;
        break;
      }
      case 'focusSearch':
        $('#searchInput')?.focus();
        break;
      case 'recent': {
        const q = el.dataset.q || '';
        if ($('#searchInput')) $('#searchInput').value = q;
        doSearch(q);
        break;
      }
      case 'retrySearch':
        doSearch(S.searchQuery);
        break;
      case 'clearLibFilter':
        S.library.filter = '';
        if ($('#libFilter')) $('#libFilter').value = '';
        renderLibraryBody();
        break;
      case 'toggleDesc': {
        const box = $('#plateDesc');
        if (box) {
          box.classList.toggle('open');
          el.textContent = box.classList.contains('open') ? '收起简介' : '展开简介';
        }
        break;
      }
      case 'retryPreview':
        if (S.selected) loadPreview(S.selected);
        break;
      case 'pickFormat':
        await pickFormat(el.dataset.value);
        break;
      case 'toggleAudio':
        await toggleAudio();
        break;
      case 'download':
        await downloadSelected();
        break;
      case 'copyBook':
        copyBookLink();
        break;
      case 'openSearch':
        setView('search');
        setTimeout(() => $('#searchInput')?.focus(), 40);
        break;
      case 'openLibrary':
        setView('library');
        if (!S.library.loaded) loadLibrary(S.library.path || '', true);
        break;
      case 'refreshJobs':
        await refreshJobs(false);
        if (S.view === 'tasks') renderTasksLive();
        break;
      case 'cancelJob':
        await cancelJob(el.dataset.id);
        break;
      case 'deleteJob':
        await deleteJob(el.dataset.id);
        break;
      case 'retryJob':
        await retryJob(el.dataset.id);
        break;
      case 'jobChoice':
        openJobChoice(el.dataset.id);
        break;
      case 'refreshLibrary':
        refreshLibrary();
        break;
      case 'openDownloadFolder':
        openDownloadFolder();
        break;
      case 'libView':
        S.library.view = el.dataset.value;
        localStorage.setItem('td.libview', S.library.view);
        render();
        break;
      case 'enterDir':
        loadLibrary(el.dataset.path, true);
        break;
      case 'downloadPath':
        downloadPath(el.dataset.path);
        break;
      case 'zipPath':
        zipPath(el.dataset.path);
        break;
      case 'revealPath':
        revealPath(el.dataset.path);
        break;
      case 'refreshUpdates':
        loadUpdates(true);
        break;
      case 'updateNow':
        updateNow(el.dataset.book);
        break;
      case 'refreshHistory':
        loadHistory(S.history.q);
        break;
      case 'exportHistory':
        exportHistoryCSV();
        break;
      case 'reloadSettings':
        S.settings = null; S.settingsDirty = false; S.needRestart = false; ensureSettings();
        break;
      case 'saveSettings':
        await saveSettings();
        break;
      case 'selectFolder':
        await selectFolder();
        break;
      case 'scrollSettings':
        scrollSettings(el.dataset.target);
        break;
      case 'openLogs':
        if (S.local) openLocalFolder({ which: 'logs' }); else toast('当前不是由托盘启动器打开', 'info');
        break;
      case 'restartService':
        await restartService(false);
        break;
      case 'quitApp':
        await quitApp();
        break;
      case 'toggleLan':
        await toggleLan();
        break;
      case 'refreshPhone':
        await refreshPhone();
        break;
      case 'copyLan':
        copyText((S.local && S.local.mobile_url) || '', '手机访问链接已复制');
        break;
      case 'openLan':
        if (S.local && S.local.mobile_url) window.open(S.local.mobile_url, '_blank');
        else toast('先开启内网访问', 'info');
        break;
      case 'copyFileLink':
        copyFileLink(el.dataset.path || '');
        break;
      default:
        break;
    }
  }

  /* ---------- plate actions ---------- */
  async function pickFormat(value) {
    if (!S.config) S.config = {};
    const body = value === 'bulk'
      ? { bulk_files: true, novel_format: 'txt' }
      : { bulk_files: false, novel_format: value };
    try {
      await api('/api/config', { method: 'POST', body });
      S.config = { ...S.config, ...body };
      renderPlateArea();
      toast(`输出格式：${value === 'bulk' ? '散装章节' : value.toUpperCase()}`, 'info');
    } catch (e) { toast(e.message || '格式没有保存', 'bad'); }
  }

  async function toggleAudio() {
    const next = !(S.config && S.config.enable_audiobook);
    try {
      await api('/api/config', { method: 'POST', body: { enable_audiobook: next } });
      S.config = { ...(S.config || {}), enable_audiobook: next };
      renderPlateArea();
      toast(next ? '已开启：下载时生成有声书' : '已关闭有声书', 'info');
    } catch (e) { toast(e.message || '开关没有保存', 'bad'); }
  }

  async function downloadSelected() {
    if (!S.selected) return;
    const startRaw = $('#rangeStart')?.value.trim() || '';
    const endRaw = $('#rangeEnd')?.value.trim() || '';
    if ((startRaw && !endRaw) || (!startRaw && endRaw)) { toast('起止章节要一起填，或者都留空', 'bad'); return; }
    const start = startRaw ? Number(startRaw) : 0;
    const end = endRaw ? Number(endRaw) : 0;
    if (startRaw && (!Number.isFinite(start) || start < 1 || !Number.isFinite(end) || end < start)) { toast('章节范围不对', 'bad'); return; }
    const chapterTotal = Number(S.preview?.chapter_count || 0);
    if (chapterTotal && end > chapterTotal) { toast(`这本书只有 ${chapterTotal} 章`, 'bad'); return; }
    const btn = $('#downloadLabel')?.closest('.btn');
    if (btn) { btn.disabled = true; $('#downloadLabel').textContent = '正在创建任务…'; }
    try {
      await createJob(S.selected.book_id, startRaw ? start : null, endRaw ? end : null);
    } catch (e) {
      toast(e.message || '任务没有创建成功', 'bad');
      if (btn) { btn.disabled = false; }
      if ($('#downloadLabel')) $('#downloadLabel').textContent = chapterTotal ? '下载整本' : '加入下载任务';
    }
  }

  function copyBookLink() {
    if (!S.selected) return;
    const url = `${location.origin}${location.pathname}#/book/${S.selected.book_id}`;
    navigator.clipboard?.writeText(url).then(() => toast('书籍链接已复制'), () => toast('复制失败', 'bad'));
  }

  /* ---------- recent searches ---------- */
  function loadRecent() {
    try { return JSON.parse(localStorage.getItem('td.recent') || '[]').slice(0, 6); } catch { return []; }
  }
  function saveRecent(q) {
    try {
      const list = loadRecent().filter(x => x !== q);
      list.unshift(q);
      localStorage.setItem('td.recent', JSON.stringify(list.slice(0, 6)));
    } catch { /* ignore */ }
  }

  /* ---------- boot fallback ---------- */
  window.addEventListener('load', () => {
    setTimeout(() => {
      const boot = $('#boot');
      if (boot) { boot.classList.add('out'); setTimeout(() => boot.remove(), 800); }
    }, 1200);
  });
})();
