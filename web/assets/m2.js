/* 番茄书库 · 手机版（m2.js）
   一页一屏：所有操作都在页面里完成，没有弹层、没有遮罩。 */
(function () {
  'use strict';

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function fmtNum(n) {
    n = Number(n || 0);
    if (n >= 10000) return (n / 10000).toFixed(n >= 100000 ? 0 : 1) + ' 万';
    return String(n);
  }
  function fmtBytes(n) {
    n = Number(n || 0);
    if (!n) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }
  function fmtWhen(ms) {
    var n = Number(ms || 0);
    if (!n) return '';
    var d = new Date(n);
    function p(x) { return (x < 10 ? '0' : '') + x; }
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function relTime(ms) {
    var n = Number(ms || 0);
    if (!n) return '';
    var diff = Date.now() - n;
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
    return fmtWhen(n);
  }
  function encodePath(p) {
    return String(p || '').split('/').map(encodeURIComponent).join('/');
  }
  function joinPath(base, name) { return base ? base + '/' + name : name; }
  function stemOf(name) { return String(name || '').replace(/\.[^.]+$/, ''); }
  function imgProxy(url, w) {
    if (!url) return '';
    if (/^data:/i.test(url)) return url;
    if (/^https?:/i.test(url)) return '/img?u=' + encodeURIComponent(url) + '&w=' + (w || 200);
    return url;
  }
  function stripHTML(v) { return String(v == null ? '' : v).replace(/<[^>]*>/g, ''); }

  /* ---------------- 网络 ---------------- */
  function authError(e) { return e && (e.status === 401 || e.status === 403); }

  async function api(path, opts) {
    opts = opts || {};
    var init = { method: opts.method || 'GET', credentials: 'same-origin', cache: 'no-store', headers: {} };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    var res = await fetch(path, init);
    var text = await res.text();
    var data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
    if (!res.ok) {
      var msg = (data && (data.error || data.message)) || ('请求失败 ' + res.status);
      var err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  /* ---------------- toast ---------------- */
  var toastTimer = null;
  function toast(msg, kind) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = String(msg || '');
    el.className = 'toast on' + (kind === 'bad' ? ' bad' : '');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'toast'; }, 2200);
  }

  /* ---------------- 状态 ---------------- */
  var S = {
    route: { view: 'search', id: '', query: {} },
    local: null,
    config: null,
    status: null,
    q: '',
    results: [],
    searching: false,
    alt: '',
    note: '',
    error: '',
    recent: [],
    book: null,
    bookItem: null,
    preview: null,
    pLoading: false,
    pError: '',
    fmt: 'epub',
    audio: false,
    descOpen: false,
    jobs: [],
    jobsLoaded: false,
    jobTimer: null,
    lib: { path: '', items: [], loaded: false, running: false, error: '', filter: '' },
    history: { items: [], loaded: false, error: '' }
  };

  /* ---------------- 路由 ---------------- */
  function parseHash() {
    var raw = String(location.hash || '').replace(/^#\/?/, '');
    var qsIdx = raw.indexOf('?');
    var qs = '';
    if (qsIdx >= 0) { qs = raw.slice(qsIdx + 1); raw = raw.slice(0, qsIdx); }
    var parts = raw.split('/').filter(Boolean);
    var query = {};
    qs.split('&').forEach(function (pair) {
      if (!pair) return;
      var i = pair.indexOf('=');
      var k = i < 0 ? pair : pair.slice(0, i);
      var v = i < 0 ? '' : decodeURIComponent(pair.slice(i + 1));
      query[k] = v;
    });
    var view = parts[0] || 'search';
    var id = parts[1] || '';
    if (['search', 'book', 'tasks', 'library', 'phone', 'history', 'settings', 'menu'].indexOf(view) < 0) {
      view = 'search';
      id = '';
    }
    return { view: view, id: id, query: query };
  }

  function go(hash) {
    if (location.hash === hash) { route(); return; }
    location.hash = hash;
  }

  var TITLES = {
    search: ['找书', '书名、作者、番茄链接或书籍 ID'],
    book: ['书籍详情', ''],
    tasks: ['下载任务', '同一时间只跑一本'],
    library: ['书库', '点文件名直接存到这台手机'],
    phone: ['手机与内网', '同一 Wi-Fi 下直接访问'],
    history: ['下载记录', ''],
    settings: ['设置', '输出与网络'],
    menu: ['全部功能', '']
  };

  function setBar() {
    var meta = TITLES[S.route.view] || TITLES.search;
    var title = meta[0];
    var sub = meta[1] || '';
    if (S.route.view === 'book' && S.bookItem) title = S.bookItem.title || '书籍详情';
    if (S.route.view === 'library' && S.lib.path) {
      var seg = S.lib.path.split('/');
      title = seg[seg.length - 1];
      sub = '书库 / ' + S.lib.path;
    }
    $('#barTitle').textContent = title;
    $('#barSub').textContent = sub || '';
    $('#barSub').style.display = sub ? '' : 'none';
    var home = (S.route.view === 'search' || S.route.view === 'menu');
    $('#barLeft').hidden = home;
    $('#barLeft').textContent = home ? '' : '←';
    $('#barMenu').hidden = false;
    document.title = title + ' · 番茄书库';
  }

  function render() {
    setBar();
    var el = $('#view');
    if (!el) return;
    var v = S.route.view;
    if (v === 'search') el.innerHTML = searchHTML();
    else if (v === 'book') el.innerHTML = bookHTML();
    else if (v === 'tasks') el.innerHTML = tasksHTML();
    else if (v === 'library') el.innerHTML = libraryHTML();
    else if (v === 'phone') el.innerHTML = phoneHTML();
    else if (v === 'history') el.innerHTML = historyHTML();
    else if (v === 'settings') el.innerHTML = settingsHTML();
    else el.innerHTML = menuHTML();
    window.scrollTo(0, 0);
  }

  /* ---------------- 找书 ---------------- */
  /* 错字回救：形近 / 同音字簇，搜不到时按这些方向重试 */
  var TWIN_GROUPS = '的得地|己已巳|未末|日曰|士土|干千|天夭|兔免|拔拨|辨辩辫|采彩|查察|常长|场厂|成城|承乘|戴载|道到|第弟|叠迭|订定|渡度|段断|反返|分份|付副|复覆|感敢|刚钢|工功|惯贯|含涵|和合|洪宏鸿|计记纪|佳嘉|检捡|建健|决绝|刻克|蓝篮|历厉|练炼|梁粱|令另|漫慢|密蜜|明名|慕幕|哪那|脑恼|盘磐|陪赔|蓬篷|漂飘|洽恰|歉欠|曲屈|券卷|撒洒|声生|时实|受授|梳疏|帅率|索锁|塌蹋|题提|帖贴|庭廷|投头|拖托|玩完|惟唯|委萎|纹文|勿务|希稀|袭席|显现|销消|休修|须需|验沿|洋阳|依衣|已以|意议|应映|优忧|由尤|鱼渔|与于|元圆园|原源|愿怨|越跃|在再|责则|占站|帐账|折拆|真珍|镇振|证正|支枝|直值|指纸|至致|治制|中忠|州洲|住注|装庄|状壮|资姿|子仔|自字|组祖|坐座|诡鬼|秘蜜|萧箫|晴清|锋峰|姗珊|蓝兰';

  var TWIN_MAP = (function () {
    var map = {};
    TWIN_GROUPS.split('|').forEach(function (group) {
      var chars = group.split('');
      chars.forEach(function (ch) {
        (map[ch] = map[ch] || []).push.apply(map[ch], chars.filter(function (c) { return c !== ch; }));
      });
    });
    return map;
  })();

  function cleanQuery(q) {
    return String(q || '').replace(/[《》“”"'‘’·•、，。！？：；\s\-_/\\|()（）\[\]【】]+/g, '').trim();
  }

  function typoVariants(q) {
    var base = String(q || '').trim();
    var out = [];
    function push(v) {
      var s = String(v || '').trim();
      if (!s || s === base || s.length < 2 || out.indexOf(s) >= 0) return;
      out.push(s);
    }
    var clean = cleanQuery(base);
    push(clean);
    var chars = clean.split('');
    if (chars.length >= 4) { push(chars.slice(0, -1).join('')); push(chars.slice(1).join('')); }
    for (var i = 0; i < chars.length - 1 && out.length < 4; i++) {
      if (chars[i] === chars[i + 1]) continue;
      var sw = chars.slice();
      var t = sw[i]; sw[i] = sw[i + 1]; sw[i + 1] = t;
      push(sw.join(''));
    }
    if (chars.length >= 6) push(chars.slice(0, 5).join(''));
    var tried = 0;
    for (var j = 0; j < chars.length && tried < 6; j++) {
      var alts = TWIN_MAP[chars[j]];
      if (!alts) continue;
      for (var k = 0; k < alts.length && k < 2; k++) {
        var v = chars.slice();
        v[j] = alts[k];
        push(v.join(''));
        tried += 1;
      }
    }
    return out.slice(0, 6);
  }

  function searchHTML() {
    var list;
    if (S.searching) {
      list = '<div class="card"><div class="tiny">正在找…</div></div>';
    } else if (S.alt) {
      list = '<div class="card"><div class="tiny">原词没找到，正在按 <b>' + esc(S.alt) + '</b> 再试一次…</div></div>';
    } else if (S.results.length) {
      list = '<div class="list">' + S.results.map(resultRow).join('') + '</div>';
    } else if (S.error) {
      list = '<div class="errbox"><div class="grow"><b>没搜到</b>' + esc(S.error) + '</div></div>';
    } else if (S.q) {
      list = '<div class="card"><div class="tiny">「' + esc(S.q) + '」没有结果。换个说法，或者只打书名里的两三个字。</div></div>';
    } else {
      list = lastSearchCard();
    }

    var note = '';
    if (S.note) note = '<p class="hint">' + esc(S.note) + '</p>';

    return '<div class="page">' +
      '<h1 class="h1">想找哪本？</h1>' +
      '<p class="sub">书名、作者、番茄链接或书籍 ID 都行。搜不到会自动按形近字、漏字再试几轮。</p>' +
      '<form class="sform" data-act="searchForm">' +
        '<input id="q" type="search" enterkeyhint="search" autocomplete="off" placeholder="输入书名或作者" value="' + esc(S.q) + '">' +
        '<button type="submit">搜索</button>' +
      '</form>' +
      note + list +
      '<div class="card tight" style="margin-top:12px">' +
        '<div class="tiny" style="margin-bottom:8px">去哪儿</div>' +
        '<div class="btn-row">' +
          '<button class="btn" data-act="go" data-to="#/library">书库</button>' +
          '<button class="btn" data-act="go" data-to="#/tasks">任务</button>' +
          '<button class="btn" data-act="go" data-to="#/phone">手机</button>' +
          '<button class="btn" data-act="go" data-to="#/settings">设置</button>' +
        '</div>' +
      '</div>' +
      '<div class="diag">番茄书库 · 本机服务</div>' +
      '</div>';
  }

  function lastSearchCard() {
    var recent = S.recent.slice(0, 6);
    var chips = recent.length
      ? '<div class="tags" style="margin-top:6px">' + recent.map(function (r) {
          return '<span style="padding:6px 11px;font-size:12px"><button data-act="recent" data-q="' + esc(r) + '">' + esc(r) + '</button></span>';
        }).join('') + '</div>'
      : '';
    return '<div class="card">' +
      '<b style="font-size:14px">从第一个名字开始</b>' +
      '<p class="sub" style="margin:6px 0 0">找到书 → 看简介和章节 → 选格式 → 下载。下载好的书在「书库」，点文件名就存到这台手机。</p>' +
      (recent.length ? '<div class="tiny" style="margin-top:12px">最近搜过</div>' + chips : '') +
      '</div>';
  }

  function resultRow(item, idx) {
    var raw = item.raw || {};
    var thumb = raw.thumb_url || raw.detail_page_thumb_url || raw.expand_thumb_url || '';
    var title = item.title || raw.book_name || '未命名';
    var author = item.author || raw.author || '佚名';
    var cover = thumb
      ? '<img src="' + esc(imgProxy(thumb, 140)) + '" alt="" onerror="this.style.display=\'none\'">'
      : '<div class="ph">' + esc(title.slice(0, 10)) + '</div>';
    return '<button class="item" data-act="openBook" data-id="' + esc(item.book_id) + '" data-idx="' + idx + '">' +
      '<span class="thumb">' + cover + '</span>' +
      '<span class="grow">' +
        '<span class="t" style="display:block">' + esc(title) + '</span>' +
        '<span class="m" style="display:block">' + esc(author) + (item.book_id ? ' · ' + esc(item.book_id) : '') + '</span>' +
      '</span>' +
      '<span class="go">›</span>' +
      '</button>';
  }

  function extractBookId(q) {
    var s = String(q || '').trim();
    var m = s.match(/^\d{8,}$/);
    if (m) return m[0];
    m = s.match(/[?&](?:book_id|bookId|id)=(\d{6,})/i);
    if (m) return m[1];
    m = s.match(/\/page\/(\d{6,})/);
    if (m) return m[1];
    return '';
  }

  function saveRecent(q) {
    q = String(q || '').trim();
    if (!q || q.length > 40) return;
    S.recent = [q].concat(S.recent.filter(function (x) { return x !== q; })).slice(0, 8);
  }

  async function doSearch(q) {
    q = String(q || '').trim();
    if (!q) { var inp = $('#q'); if (inp) inp.focus(); return; }
    S.q = q;
    S.searching = true; S.error = ''; S.note = ''; S.results = []; S.alt = '';
    saveRecent(q);
    render();
    var id = extractBookId(q);
    if (id) {
      S.searching = false;
      S.note = '已按书籍 ID 打开';
      S.bookItem = { book_id: id, title: '书籍 ' + id, author: '', raw: {} };
      go('#/book/' + id);
      return;
    }
    try {
      var data = await api('/api/search?q=' + encodeURIComponent(q));
      var items = (data && data.items) || [];
      var alt = '';
      if (!items.length) {
        var guesses = typoVariants(q);
        for (var i = 0; i < guesses.length; i++) {
          S.alt = guesses[i];
          render();
          try {
            var retry = await api('/api/search?q=' + encodeURIComponent(guesses[i]));
            if (retry && retry.items && retry.items.length) { items = retry.items; alt = guesses[i]; break; }
          } catch (e) { if (authError(e)) throw e; }
        }
      }
      S.alt = '';
      S.results = items;
      if (items.length && alt) S.note = '按相似字「' + alt + '」找到';
      else if (data && data.error) S.error = data.error;
    } catch (e) {
      if (!authError(e)) S.error = e.message || '搜索失败';
    }
    S.searching = false;
    render();
  }

  /* ---------------- 详情 ---------------- */
  function coverOf(title, coverURL) {
    var t = String(title || '书');
    return coverURL
      ? '<img src="' + esc(coverURL) + '" alt="" onerror="this.style.display=\'none\'">'
      : '<div class="ph">' + esc(t.slice(0, 14)) + '</div>';
  }

  function descOf(p, item) {
    var raw = (item && item.raw) || {};
    var list = [p && p.description, p && p.abstract, p && p.book_abstract, raw.abstract,
      raw.book_abstract_v2, raw.book_abstract, raw.description];
    for (var i = 0; i < list.length; i++) {
      var s = stripHTML(list[i]).trim();
      if (s) return s;
    }
    return '';
  }

  function tagsOf(p, item) {
    var raw = (item && item.raw) || {};
    var vals = [];
    [p && p.tags, raw.tags, p && p.category, raw.category].forEach(function (v) {
      if (!v) return;
      var arr = Array.isArray(v) ? v : String(v).split(/[,，、/|]+/);
      arr.forEach(function (x) { var s = String(x).trim(); if (s) vals.push(s); });
    });
    var uniq = [];
    vals.forEach(function (v) { if (uniq.indexOf(v) < 0) uniq.push(v); });
    return uniq.slice(0, 4);
  }

  function bookHTML() {
    var item = S.bookItem;
    if (!item) return '<div class="page"><div class="card"><div class="tiny">正在打开书籍…</div></div></div>';
    var p = S.preview || {};
    var title = p.book_name || item.title || '书籍 ' + item.book_id;
    var author = p.author || item.author || '佚名';
    var desc = descOf(p, item);
    var tags = tagsOf(p, item);
    var chapterCount = Number(p.chapter_count || 0);
    var wordCount = p.word_count || (item.raw && item.raw.word_number) || 0;
    var score = p.score || (item.raw && item.raw.score) || '';
    var readText = p.read_count_text || (item.raw && item.raw.read_count_text) || '';
    var finished = p.finished;
    var coverURL = p.cover_url ? imgProxy(p.cover_url, 400) : '';
    var saveDir = (S.local && S.local.downloads) || '';

    var fmt = S.fmt;
    function seg(v, label) {
      return '<button data-act="format" data-v="' + v + '" class="' + (fmt === v ? 'on' : '') + '">' + label + '</button>';
    }

    return '<div class="page page-book">' +
      '<div class="bk-col">' +
      '<div class="hero">' +
        '<div class="cover">' + coverOf(title, coverURL) + '</div>' +
        '<div class="info">' +
          '<h1>' + esc(title) + '</h1>' +
          '<div class="who">' + esc(author) + ' · ' + esc(item.book_id) + '</div>' +
          '<div class="tags">' +
            tags.map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('') +
            (finished === true ? '<span class="hot">已完结</span>' : finished === false ? '<span>连载中</span>' : '') +
          '</div>' +
        '</div>' +
      '</div>' +

      (S.pError ? '<div class="errbox"><div class="grow"><b>目录没读回来</b>' + esc(S.pError) + '</div>' +
        '<button class="btn sm" data-act="retryPreview">重试</button></div>' : '') +
      (S.pLoading ? '<div class="card tight"><div class="tiny">正在读取目录与封面…</div></div>' : '') +

      '<div class="stats">' +
        '<div><div class="k">章节</div><div class="v">' + (chapterCount ? fmtNum(chapterCount) : '—') + '<em>章</em></div></div>' +
        '<div><div class="k">字数</div><div class="v">' + (wordCount ? esc(fmtNum(wordCount)) : '—') + '</div></div>' +
        '<div><div class="k">评分</div><div class="v">' + (score ? esc(score) : '—') + '<em>/10</em></div></div>' +
        '<div><div class="k">热度</div><div class="v" style="font-size:13px">' + (readText ? esc(readText) : '—') + '</div></div>' +
      '</div>' +

      '</div>' +

      '<div class="bk-col bk-ctrl">' +

      '<div class="card">' +
        '<div class="blocklabel"><b>输出格式</b><i>会同步到设置</i></div>' +
        '<div class="seg">' + seg('txt', 'TXT') + seg('epub', 'EPUB') + seg('pdf', 'PDF') + seg('bulk', '散装') + '</div>' +
      '</div>' +

      '<div class="card">' +
        '<div class="blocklabel"><b>章节范围</b><i>' + (chapterCount ? '共 ' + fmtNum(chapterCount) + ' 章' : '留空即全本') + '</i></div>' +
        '<div class="range">' +
          '<input id="r1" type="number" inputmode="numeric" min="1" placeholder="起始">' +
          '<span>到</span>' +
          '<input id="r2" type="number" inputmode="numeric" min="1" placeholder="结束">' +
        '</div>' +
        '<div class="tiny" style="margin-top:8px">都留空就是从第一章下到最后。只补一段时，两头都要填。</div>' +
      '</div>' +

      '<div class="card sw">' +
        '<div class="ls"><b>同时生成有声书</b><span>' + (S.audio ? '已开启，下载时一起生成音频' : '使用设置里的声音与语速') + '</span></div>' +
        '<button class="toggle ' + (S.audio ? 'on' : '') + '" data-act="audio" aria-label="有声书开关"></button>' +
      '</div>' +

      (desc ? '<div class="card">' +
        '<div class="blocklabel"><b>简介</b></div>' +
        '<div class="desc ' + (S.descOpen ? '' : 'clip') + '">' + esc(desc) + '</div>' +
        (desc.length > 120 ? '<button class="desc-toggle" data-act="desc">' + (S.descOpen ? '收起' : '展开简介') + '</button>' : '') +
        '</div>' : '') +

      '<button class="btn primary block big" data-act="download">' +
        (chapterCount ? '下载整本' : '加入下载任务') + '</button>' +
      '<div class="note">' + (saveDir ? '保存到 ' + esc(saveDir) : '下载完成后在书库里找到') + ' · 只读取本机网络</div>' +
      '</div>' +
      '</div>';
  }

  async function loadBook(id) {
    if (!id) { go('#/search'); return; }
    if (S.book !== id) {
      S.book = id;
      S.preview = null;
      S.pError = '';
      S.descOpen = false;
      var cached = S.results.filter(function (r) { return String(r.book_id) === String(id); })[0];
      S.bookItem = cached || { book_id: id, title: '书籍 ' + id, author: '', raw: {} };
    }
    if (!S.config) { try { S.config = await api('/api/config'); } catch (e) { S.config = {}; } }
    S.fmt = S.config.bulk_files ? 'bulk' : (S.config.novel_format || 'epub');
    S.audio = !!S.config.enable_audiobook;
    render();
    if (S.preview) return;
    S.pLoading = true;
    render();
    try {
      var p = await api('/api/preview/' + encodeURIComponent(id));
      S.preview = p || {};
    } catch (e) {
      if (!authError(e)) S.pError = e.message || '读取目录失败';
    }
    S.pLoading = false;
    if (S.route.view === 'book') render();
  }

  async function pickFormat(v) {
    var body = v === 'bulk' ? { bulk_files: true, novel_format: 'txt' } : { bulk_files: false, novel_format: v };
    try {
      await api('/api/config', { method: 'POST', body: body });
      S.config = Object.assign({}, S.config, body);
      S.fmt = v;
      render();
      toast('格式：' + (v === 'bulk' ? '散装章节' : v.toUpperCase()));
    } catch (e) { toast(e.message || '格式没保存', 'bad'); }
  }

  async function toggleAudio() {
    var next = !S.audio;
    try {
      await api('/api/config', { method: 'POST', body: { enable_audiobook: next } });
      S.audio = next;
      S.config = Object.assign({}, S.config, { enable_audiobook: next });
      render();
      toast(next ? '已开启有声书' : '已关闭有声书');
    } catch (e) { toast(e.message || '开关没保存', 'bad'); }
  }

  async function download() {
    if (!S.bookItem) return;
    var a = $('#r1') ? $('#r1').value.trim() : '';
    var b = $('#r2') ? $('#r2').value.trim() : '';
    if ((a && !b) || (!a && b)) { toast('起止章节要一起填', 'bad'); return; }
    if (a && b && Number(a) > Number(b)) { toast('起始不能大于结束', 'bad'); return; }
    var body = { book_id: String(S.bookItem.book_id) };
    if (a) body.range_start = Number(a);
    if (b) body.range_end = Number(b);
    try {
      await api('/api/jobs', { method: 'POST', body: body });
      toast('已加入下载任务');
      go('#/tasks');
    } catch (e) { toast(e.message || '加入下载失败', 'bad'); }
  }

  /* ---------------- 任务 ---------------- */
  function jobPct(j) {
    var p = j.progress || j.percent;
    if (p == null) return 0;
    var n = Number(p);
    if (!isFinite(n)) return 0;
    if (n > 0 && n <= 1) n = n * 100;
    return clamp(Math.round(n), 0, 100);
  }

  function jobStage(j) {
    return j.stage || j.phase || j.message || (j.state === 'done' ? '已完成' : '');
  }

  function jobTitle(j) {
    return j.book_name || j.title || ('书籍 ' + j.book_id);
  }

  function activeJob() {
    return S.jobs.filter(function (j) { return j.state === 'running' || j.state === 'queued'; })[0] || null;
  }

  function tasksHTML() {
    var act = activeJob();
    var html = '<div class="page"><h1 class="h1">下载任务</h1>' +
      '<p class="sub">同一时间只跑一本，页面会自己刷新。下载完的书在「书库」里。</p>';

    if (!S.jobsLoaded) {
      html += '<div class="card"><div class="tiny">正在读取任务…</div></div>';
    } else if (act) {
      var pc = jobPct(act);
      html += '<div class="card job">' +
        '<div class="jt"><div class="grow"><b>' + esc(jobTitle(act)) + '</b>' +
          '<div class="meta">' + (act.state === 'queued' ? '排队中' : '下载中') + ' · ' + esc(jobStage(act) || '') + '</div>' +
        '</div><div class="pct">' + pc + '<em>%</em></div></div>' +
        '<div class="bar2"><i style="width:' + pc + '%"></i></div>' +
        '<div class="btn-row"><button class="btn sm" data-act="cancelJob" data-id="' + esc(act.id) + '">取消任务</button>' +
        '<button class="btn sm" data-act="go" data-to="#/library">去书库</button></div>' +
        '</div>';
    } else {
      html += '<div class="card"><b style="font-size:14px">现在没有下载任务</b>' +
        '<p class="sub" style="margin:6px 0 10px">在「找书」里挑一本，点下载就会出现在这里。</p>' +
        '<button class="btn primary" data-act="go" data-to="#/search">去找一本</button></div>';
    }

    var rows = S.jobs.slice().sort(function (a, b) {
      return (b.updated_ms || b.created_ms || 0) - (a.updated_ms || a.created_ms || 0);
    });
    if (rows.length) {
      html += '<div class="tiny" style="margin:16px 0 8px">全部记录 · ' + rows.length + ' 条</div>';
      html += '<div class="list">' + rows.map(function (j) {
        var pc2 = jobPct(j);
        var label = { running: '进行中', queued: '等待中', done: '已完成', failed: '失败', canceled: '已取消' }[j.state] || j.state;
        var canCancel = j.state === 'running' || j.state === 'queued';
        var canRetry = j.state === 'failed' || j.state === 'canceled';
        return '<div class="item" style="flex-wrap:wrap;align-items:flex-start">' +
          '<span class="grow">' +
            '<span class="t" style="display:block">' + esc(jobTitle(j)) + '</span>' +
            '<span class="m" style="display:block"><span class="state ' + esc(j.state) + '">' + esc(label) + '</span>' +
              (j.state === 'running' || j.state === 'queued' ? pc2 + '% · ' : '') + esc(jobStage(j) || '') +
              (j.updated_ms ? ' · ' + relTime(j.updated_ms) : '') + '</span>' +
            '<span style="display:block;margin-top:8px">' +
              (canCancel ? '<button class="btn sm" data-act="cancelJob" data-id="' + esc(j.id) + '">取消</button> ' : '') +
              (canRetry ? '<button class="btn sm" data-act="retryJob" data-id="' + esc(j.id) + '">重试</button> ' : '') +
              (j.book_id ? '<button class="btn sm" data-act="openBook" data-id="' + esc(j.book_id) + '">详情</button> ' : '') +
              (!canCancel ? '<button class="btn sm" data-act="deleteJob" data-id="' + esc(j.id) + '">删除记录</button>' : '') +
            '</span>' +
          '</span>' +
          '</div>';
      }).join('') + '</div>';
    }
    return html + '</div>';
  }

  async function refreshJobs() {
    try {
      var data = await api('/api/jobs');
      S.jobs = (data && data.items) || [];
      S.jobsLoaded = true;
    } catch (e) {
      S.jobsLoaded = true;
      if (!authError(e)) S.jobs = S.jobs || [];
    }
    if (S.route.view === 'tasks') render();
  }

  function startJobPolling() {
    stopJobPolling();
    S.jobTimer = setInterval(function () {
      if (S.route.view !== 'tasks') return;
      api('/api/jobs').then(function (data) {
        S.jobs = (data && data.items) || [];
        S.jobsLoaded = true;
        if (S.route.view === 'tasks') render();
      }).catch(function () {});
    }, 3000);
  }
  function stopJobPolling() {
    if (S.jobTimer) { clearInterval(S.jobTimer); S.jobTimer = null; }
  }

  async function cancelJob(id) {
    if (!confirm('取消这个下载任务？已下载的章节会保留。')) return;
    try { await api('/api/jobs/' + encodeURIComponent(id) + '/cancel', { method: 'POST', body: {} }); toast('任务已取消'); refreshJobs(); }
    catch (e) { toast(e.message || '取消失败', 'bad'); }
  }
  async function retryJob(id) {
    var job = S.jobs.filter(function (j) { return String(j.id) === String(id); })[0];
    if (!job) return;
    try {
      await api('/api/jobs', { method: 'POST', body: { book_id: String(job.book_id) } });
      toast('已重新加入');
      refreshJobs();
    } catch (e) { toast(e.message || '重试失败', 'bad'); }
  }
  async function deleteJob(id) {
    if (!confirm('删除这条任务记录？不会删除已经下载的书。')) return;
    try { await api('/api/jobs/' + encodeURIComponent(id), { method: 'DELETE' }); toast('记录已删除'); refreshJobs(); }
    catch (e) { toast(e.message || '删除失败', 'bad'); }
  }

  /* ---------------- 书库 ---------------- */
  function libraryHTML() {
    var L = S.lib;
    var html = '<div class="page">' +
      '<h1 class="h1">' + (L.path ? esc(L.path.split('/').pop()) : '书库') + '</h1>' +
      '<p class="sub">点文件名直接存到这台手机，电脑上的原件不动。文件夹可以点进去。</p>';

    if (L.path) {
      html += '<div class="crumb"><button data-act="libRoot">书库</button>' +
        L.path.split('/').map(function (seg, i, arr) {
          var p = arr.slice(0, i + 1).join('/');
          return '<i>/</i><button data-act="libGo" data-p="' + esc(p) + '">' + esc(seg) + '</button>';
        }).join('') + '</div>';
    }

    html += '<input class="filter" id="libFilter" placeholder="在当前目录筛选" value="' + esc(L.filter) + '">';

    if (L.error) {
      html += '<div class="errbox"><div class="grow"><b>这个目录没读出来</b>' + esc(L.error) + '</div>' +
        '<button class="btn sm" data-act="libReload">重试</button></div>';
    }
    if (!L.loaded) html += '<div class="card"><div class="tiny">正在扫描…</div></div>';
    html += '<div id="libList">' + libListHTML() + '</div>';
    html += '<div class="btn-row" style="margin-top:14px">' +
      '<button class="btn sm" data-act="libReload">刷新</button>' +
      '<button class="btn sm" data-act="go" data-to="#/phone">手机传书</button>' +
      '</div>';
    return html + '</div>';
  }

  function libListHTML() {
    var L = S.lib;
    if (!L.loaded) return '';
    var kw = String(L.filter || '').trim().toLowerCase();
    var items = L.items.filter(function (it) {
      return !kw || String(it.name || '').toLowerCase().indexOf(kw) >= 0;
    });
    if (!items.length) {
      return '<div class="card"><div class="tiny">' + (kw ? '没有匹配的文件' : '这里还是空的，先去下载一本') + '</div></div>';
    }
    items.sort(function (a, b) {
      if (!!b.is_dir - !!a.is_dir) return (!!b.is_dir) - (!!a.is_dir);
      return String(a.name).localeCompare(String(b.name), 'zh');
    });
    return '<div class="list">' + items.map(function (it) {
      var rel = joinPath(L.path, it.name);
      var ext = it.is_dir ? 'DIR' : String((it.name.split('.').pop() || 'FILE')).toUpperCase().slice(0, 4);
      return '<button class="item frow" data-act="' + (it.is_dir ? 'libGo' : 'saveFile') + '" data-p="' + esc(rel) + '">' +
        '<span class="ext' + (it.is_dir ? ' dir' : '') + '">' + esc(ext) + '</span>' +
        '<span class="grow"><span class="t ell" style="display:block">' + esc(it.name) + '</span>' +
          '<span class="m">' + (it.is_dir ? '文件夹' : fmtBytes(it.size) + (it.modified_ms ? ' · ' + fmtWhen(it.modified_ms) : '')) + '</span>' +
        '</span>' +
        '<span class="go">' + (it.is_dir ? '›' : '↓') + '</span>' +
        '</button>';
    }).join('') + '</div>';
  }

  function renderLibList() {
    var box = $('#libList');
    if (box) box.innerHTML = libListHTML();
  }

  async function loadLibrary(path) {
    S.lib.path = path || '';
    S.lib.loaded = false;
    S.lib.running = true;
    S.lib.error = '';
    S.lib.items = [];
    S.lib.filter = '';
    render();
    try {
      var data = await api('/api/library?path=' + encodeURIComponent(S.lib.path) + '&start=true');
      S.lib.items = (data && data.items) || [];
      S.lib.running = !!(data && data.running);
      S.lib.loaded = true;
      S.lib.error = (data && data.error) || '';
    } catch (e) {
      S.lib.loaded = true;
      S.lib.running = false;
      if (!authError(e)) S.lib.error = e.message || '读取书库失败';
    }
    if (S.route.view === 'library') {
      render();
      if (S.lib.running) setTimeout(function () { pollLibrary(); }, 900);
    }
  }

  async function pollLibrary() {
    if (!S.lib.running || S.route.view !== 'library') return;
    try {
      var data = await api('/api/library?path=' + encodeURIComponent(S.lib.path) + '&start=false');
      S.lib.items = (data && data.items) || [];
      S.lib.running = !!(data && data.running);
      S.lib.error = (data && data.error) || '';
      render();
      if (S.lib.running) setTimeout(function () { pollLibrary(); }, 900);
    } catch (e) { S.lib.running = false; }
  }

  function saveFile(rel) {
    var a = document.createElement('a');
    a.href = '/files/' + encodePath(rel);
    a.download = String(rel).split('/').pop();
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('开始下载到手机');
  }

  /* ---------------- 手机 / 内网 ---------------- */
  function phoneHTML() {
    var L = S.local || {};
    var lanOn = !!L.lan;
    var files = (S.lib.items || []).filter(function (x) { return !x.is_dir; }).slice(0, 10);
    var qr = lanOn && L.mobile_url
      ? '<div class="qr"><img src="/local/qr.svg?u=' + encodeURIComponent(L.mobile_url) + '" alt="扫码打开"></div>'
      : '';

    return '<div class="page">' +
      '<h1 class="h1">手机与内网</h1>' +
      '<p class="sub">手机和电脑连同一个 Wi-Fi。开着内网访问时，用手机打开下面的地址就能用这套界面。</p>' +

      '<div class="card">' +
        '<div class="sw"><div class="ls"><b>内网访问</b><span>' + (lanOn ? '已开启 · 同一 Wi-Fi 可访问' : '未开启，只有本机能打开') + '</span></div>' +
        '<button class="toggle ' + (lanOn ? 'on' : '') + '" data-act="toggleLan"></button></div>' +
      '</div>' +

      (lanOn ? '<div class="card">' +
        '<div class="addr"><div class="k">手机访问地址</div><div class="v">' + esc(L.mobile_url || '') + '</div></div>' +
        '<div class="addr"><div class="k">访问码</div><div class="v token">' + esc(L.token || '') + '</div></div>' +
        '<div class="btn-row"><button class="btn sm" data-act="copyAddr">复制地址</button>' +
        '<button class="btn sm" data-act="copyToken">复制访问码</button></div>' +
        qr +
        '</div>' : '') +

      '<div class="tiny" style="margin:18px 0 8px">先把书存到这台手机</div>' +
      '<div class="card" style="padding:6px 10px">' +
        (files.length
          ? files.map(function (f) {
              var rel = joinPath(S.lib.path, f.name);
              return '<button class="item frow" data-act="saveFile" data-p="' + esc(rel) + '" style="padding:10px 2px">' +
                '<span class="ext">' + esc(String(f.name.split('.').pop() || 'FILE').toUpperCase().slice(0, 4)) + '</span>' +
                '<span class="grow"><span class="t ell" style="display:block">' + esc(f.name) + '</span>' +
                '<span class="m">' + fmtBytes(f.size) + '</span></span><span class="go">↓</span></button>';
            }).join('')
          : '<div class="tiny" style="padding:10px 2px">书库根目录还没有文件，先下载一本。</div>') +
      '</div>' +
      '<div class="btn-row" style="margin-top:12px">' +
        '<button class="btn sm" data-act="go" data-to="#/library">打开书库</button>' +
        '<button class="btn sm" data-act="copyAddr">复制地址</button>' +
      '</div>' +
      '<p class="tiny" style="margin-top:14px;line-height:1.7">访问码只对这个局域网有效，换个 Wi-Fi 地址会变。第一次开内网时 Windows 防火墙可能弹窗，允许「专用网络」即可。</p>' +
      '</div>';
  }

  /* ---------------- 历史 ---------------- */
  function historyHTML() {
    var H = S.history;
    var html = '<div class="page"><h1 class="h1">下载记录</h1>' +
      '<p class="sub">下载过的书都留在这里，方便回头找。</p>';
    if (!H.loaded) return html + '<div class="card"><div class="tiny">正在读取…</div></div></div>';
    if (H.error) return html + '<div class="errbox"><div class="grow"><b>记录没读出来</b>' + esc(H.error) + '</div>' +
      '<button class="btn sm" data-act="reloadHistory">重试</button></div></div>';
    if (!H.items.length) return html + '<div class="card"><div class="tiny">还没有下载记录</div></div></div>';
    html += '<div class="list">' + H.items.map(function (it) {
      var name = it.book_name || it.title || it.book_id || '未命名';
      var when = it.timestamp || it.time || it.created_at;
      return '<div class="item">' +
        '<span class="grow"><span class="t" style="display:block">' + esc(name) + '</span>' +
        '<span class="m">' + esc(it.author || '') + (it.progress ? ' · ' + esc(it.progress) : '') +
        (it.status ? ' · ' + esc(it.status) : '') + '</span></span>' +
        '<span class="tiny">' + esc(typeof when === 'number' ? fmtWhen(when) : String(when || '')) + '</span>' +
        '</div>';
    }).join('') + '</div></div>';
    return html;
  }

  /* ---------------- 设置 ---------------- */
  function settingsHTML() {
    var L = S.local || {};
    var cfg = S.config || {};
    var openLocal = (L.default_open || 'local') !== 'lan';
    var fmt = cfg.bulk_files ? 'bulk' : (cfg.novel_format || 'epub');
    function seg(v, label) {
      return '<button data-act="format" data-v="' + v + '" class="' + (fmt === v ? 'on' : '') + '">' + label + '</button>';
    }
    var screenW = Math.min(window.screen.width || 0, window.screen.height || 0);
    var vw = document.documentElement.clientWidth;

    return '<div class="page">' +
      '<h1 class="h1">设置</h1>' +
      '<p class="sub">手机上只留最常用的几项，其它在电脑上改。</p>' +

      '<div class="card">' +
        '<div class="blocklabel"><b>启动时打开</b><i>电脑上的番茄书库</i></div>' +
        '<div class="seg">' +
          '<button data-act="prefs" data-v="local" class="' + (openLocal ? 'on' : '') + '">本机地址</button>' +
          '<button data-act="prefs" data-v="lan" class="' + (openLocal ? '' : 'on') + '">内网地址</button>' +
        '</div>' +
      '</div>' +

      '<div class="card sw">' +
        '<div class="ls"><b>内网访问</b><span>' + (L.lan ? '已开启' : '未开启') + '</span></div>' +
        '<button class="toggle ' + (L.lan ? 'on' : '') + '" data-act="toggleLan"></button>' +
      '</div>' +

      '<div class="card">' +
        '<div class="blocklabel"><b>输出格式</b><i>下载时默认用这个</i></div>' +
        '<div class="seg">' + seg('txt', 'TXT') + seg('epub', 'EPUB') + seg('pdf', 'PDF') + seg('bulk', '散装') + '</div>' +
      '</div>' +

      '<div class="card sw">' +
        '<div class="ls"><b>同时生成有声书</b><span>' + (cfg.enable_audiobook ? '已开启' : '已关闭') + '</span></div>' +
        '<button class="toggle ' + (cfg.enable_audiobook ? 'on' : '') + '" data-act="audio"></button>' +
      '</div>' +

      '<div class="card">' +
        '<div class="addr"><div class="k">保存目录</div><div class="v" style="font-family:inherit;font-size:12.5px">' + esc(L.downloads || '—') + '</div></div>' +
        '<div class="addr"><div class="k">下载服务</div><div class="v" style="font-family:inherit;font-size:12.5px">' +
          (L.backend_version ? 'v' + esc(L.backend_version) : '未连接') + ' · 端口 ' + esc(L.backend_port || '—') + '</div></div>' +
        '<div class="addr"><div class="k">番茄书库</div><div class="v" style="font-family:inherit;font-size:12.5px">v' + esc(L.version || '—') + '</div></div>' +
      '</div>' +

      '<div class="btn-row"><button class="btn sm" data-act="go" data-to="#/menu">全部功能</button>' +
      '<button class="btn sm" data-act="go" data-to="#/phone">手机传书</button></div>' +

      '<div class="diag">屏幕 ' + (screenW || '—') + ' · 视口 ' + (vw || '—') + ' · ' + (window.devicePixelRatio || 1).toFixed(2) + 'x</div>' +
      '</div>';
  }

  /* ---------------- 菜单 ---------------- */
  function menuHTML() {
    var items = [
      ['#/search', '找书', '搜书名、作者或链接'],
      ['#/library', '书库', '存到手机'],
      ['#/tasks', '任务', '下载进度'],
      ['#/phone', '手机与内网', '地址与二维码'],
      ['#/history', '下载记录', '翻旧账'],
      ['#/settings', '设置', '格式与网络']
    ];
    return '<div class="page">' +
      '<h1 class="h1">全部功能</h1>' +
      '<p class="sub">这一页就是导航，不用找底栏。</p>' +
      '<div class="menu">' + items.map(function (it) {
        return '<button data-act="go" data-to="' + it[0] + '"><b>' + it[1] + '</b><span>' + it[2] + '</span></button>';
      }).join('') + '</div>' +
      '<div class="card" style="margin-top:16px">' +
        '<div class="tiny">在电脑上可以打开完整版：更多设置、更新检查、批量操作。</div>' +
      '</div>' +
      '<div class="btn-row" style="margin-top:12px">' +
        '<button class="btn sm" data-act="desktop">切到电脑版</button>' +
        '<button class="btn sm" data-act="go" data-to="#/search">回到找书</button>' +
      '</div>' +
      '<div class="diag">番茄书库手机版 · 屏幕 ' + (Math.min(window.screen.width || 0, window.screen.height || 0) || '—') +
        ' · 视口 ' + (document.documentElement.clientWidth || '—') + '</div>' +
      '</div>';
  }

  /* ---------------- 基础数据 ---------------- */
  async function ensureLocal() {
    try {
      var r = await fetch('/local/info', { credentials: 'same-origin', cache: 'no-store' });
      if (r.ok) S.local = await r.json();
    } catch (e) { /* 可选 */ }
  }
  async function ensureConfig() {
    if (S.config) return;
    try { S.config = await api('/api/config'); } catch (e) { S.config = null; }
  }
  async function ensureHistory() {
    if (S.history.loaded) return;
    try {
      var data = await api('/api/history?limit=200&q=');
      S.history.items = Array.isArray(data) ? data : ((data && (data.items || data.records)) || []);
      S.history.loaded = true;
    } catch (e) {
      S.history.loaded = true;
      if (!authError(e)) S.history.error = e.message || '读取失败';
    }
    if (S.route.view === 'history') render();
  }

  async function toggleLan() {
    var next = !(S.local && S.local.lan);
    try {
      await api('/local/lan', { method: 'POST', body: { enabled: next } });
      await ensureLocal();
      if (S.route.view === 'phone' || S.route.view === 'settings') render();
      toast(next ? '内网访问已开启' : '内网访问已关闭');
      if (next) {
        try { S.lib.items = ((await api('/api/library?path=&start=false')) || {}).items || S.lib.items; } catch (e) {}
      }
    } catch (e) { toast(e.message || '开关没生效', 'bad'); }
  }

  async function setPrefs(v) {
    try {
      await api('/local/prefs', { method: 'POST', body: { default_open: v } });
      S.local = Object.assign({}, S.local, { default_open: v });
      render();
      toast(v === 'lan' ? '默认打开内网地址' : '默认打开本机地址');
    } catch (e) { toast(e.message || '偏好没保存', 'bad'); }
  }

  function copyText(text, msg) {
    var ok = function () { toast(msg || '已复制'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(ok, function () { legacyCopy(text, ok); });
    } else legacyCopy(text, ok);
  }
  function legacyCopy(text, done) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { toast('复制失败，请手动长按选择', 'bad'); }
    ta.remove();
  }

  /* ---------------- 路由入口 ---------------- */
  async function route() {
    S.route = parseHash();
    var v = S.route.view;

    if (v === 'tasks') { stopJobPolling(); refreshJobs(); startJobPolling(); }
    else stopJobPolling();

    if (v === 'search') { render(); return; }

    if (v === 'book') {
      render();
      await ensureConfig();
      await loadBook(S.route.id);
      return;
    }

    if (v === 'library') {
      var target = S.route.query.p || '';
      render();
      await loadLibrary(target);
      return;
    }

    if (v === 'phone') {
      render();
      await ensureLocal();
      if (!S.lib.loaded) { try { await loadLibrary(S.lib.path || ''); } catch (e) {} }
      render();
      return;
    }

    if (v === 'history') { render(); await ensureHistory(); return; }
    if (v === 'settings') { render(); await Promise.all([ensureLocal(), ensureConfig()]); render(); return; }

    render();
  }

  /* ---------------- 事件 ---------------- */
  document.addEventListener('submit', function (e) {
    var f = e.target.closest('[data-act="searchForm"]');
    if (!f) return;
    e.preventDefault();
    var input = f.querySelector('input');
    doSearch(input ? input.value : '');
  });

  document.addEventListener('input', function (e) {
    if (e.target.id !== 'libFilter') return;
    S.lib.filter = e.target.value;
    renderLibList();
  });

  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-act]');
    if (!btn) return;
    var act = btn.getAttribute('data-act');

    if (act === 'go') { go(btn.getAttribute('data-to')); return; }
    if (act === 'openBook') {
      var id = btn.getAttribute('data-id');
      var idx = Number(btn.getAttribute('data-idx') || -1);
      if (idx >= 0 && S.results[idx]) S.bookItem = S.results[idx];
      if (!S.results.length) S.bookItem = { book_id: id, title: '书籍 ' + id, author: '', raw: {} };
      go('#/book/' + id);
      return;
    }
    if (act === 'recent') { doSearch(btn.getAttribute('data-q')); return; }
    if (act === 'format') { pickFormat(btn.getAttribute('data-v')); return; }
    if (act === 'audio') { toggleAudio(); return; }
    if (act === 'download') { download(); return; }
    if (act === 'desc') { S.descOpen = !S.descOpen; render(); return; }
    if (act === 'retryPreview') { S.preview = null; S.pError = ''; loadBook(S.book); return; }
    if (act === 'cancelJob') { cancelJob(btn.getAttribute('data-id')); return; }
    if (act === 'retryJob') { retryJob(btn.getAttribute('data-id')); return; }
    if (act === 'deleteJob') { deleteJob(btn.getAttribute('data-id')); return; }
    if (act === 'libGo') { var p = btn.getAttribute('data-p'); go('#/library?p=' + encodeURIComponent(p)); return; }
    if (act === 'libRoot') { go('#/library'); return; }
    if (act === 'libReload') { loadLibrary(S.lib.path); return; }
    if (act === 'saveFile') { saveFile(btn.getAttribute('data-p')); return; }
    if (act === 'toggleLan') { toggleLan(); return; }
    if (act === 'prefs') { setPrefs(btn.getAttribute('data-v')); return; }
    if (act === 'copyAddr') { copyText((S.local && S.local.mobile_url) || '', '地址已复制'); return; }
    if (act === 'copyToken') { copyText((S.local && S.local.token) || '', '访问码已复制'); return; }
    if (act === 'reloadHistory') { S.history.loaded = false; ensureHistory(); return; }
    if (act === 'desktop') { location.href = '/?ui=desktop'; return; }
  });

  function bindBar() {
    $('#barLeft').addEventListener('click', function () {
      if (S.route.view === 'book' && S.route.id) {
        try { history.back(); } catch (e) { go('#/search'); }
      } else go('#/search');
    });
    $('#barMenu').addEventListener('click', function () { go('#/menu'); });
    window.addEventListener('hashchange', route);
  }

  /* ---------------- 启动 ---------------- */
  function boot() {
    bindBar();
    ensureLocal().then(function () {
      if (S.route.view === 'phone' || S.route.view === 'settings') render();
    });
    route();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
