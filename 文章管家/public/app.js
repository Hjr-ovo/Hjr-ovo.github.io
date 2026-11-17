// 文章管家 · 前端逻辑（原生 JS，无框架）
//
// 界面三条规矩（2026-10-31 按用户要求重做）：
//   1. 中间**始终**是全部文章的格子墙，切导航不会把它换走
//   2. 入库和编辑是盖在中间的悬浮窗，不是"页面"
//   3. 标签 / 分类是第二列抽屉，可以拖东西进去，也可以从里面拖出来
//
// 数据依旧全部来自后端现读磁盘，前端只留「哪篇开着、开着的哈希」这类临时状态。

const $ = (id) => document.getElementById(id);

/** 光标是不是正在某个输入框里打字 —— 这类情况下不抢 Esc / 方向键 */
function isTyping() {
  const el = document.activeElement;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
}

const state = {
  view: 'posts', // 'posts' | 'edit'（整页编辑界面，2026-11-17）
  posts: [],
  trash: [],
  meta: null, // 分类 / 标签候选
  current: null, // 编辑界面里打开的那篇已发布文章（含 hash，用于冲突检测）
  dirty: false,
  // 「更新日期」是否还归自动逻辑管（打开时 true，用户动过这个字段就 false）
  updatedAuto: true,
  // 编辑界面当前打开的东西：src = 'post'（已发布）| 'draft'（入库队列里还没写的）
  editor: { src: 'post', key: null, body: null },
  batch: [], // 入库队列：[{ id, filename, raw, plan, form, status, error }]
  batchSel: null, // 队列里选中的那一篇的 id
  drawer: null, // null | 'tags' | 'categories' | 'trash'
  selected: null, // { kind, name } 抽屉里点中的那一项
  drag: null, // { type:'term'|'post', ... } 当前正在拖的东西
  // 原文与预览的滚动是否联动（顶部按钮切换，记在 localStorage）
  scrollSync: localStorage.getItem('mgr.scrollSync') !== '0',
};

// ---------- 列宽 ----------

const LIMIT = { side: [150, 320], drawer: [140, 380] };
const layout = {
  side: Number(localStorage.getItem('mgr.sideW')) || 188,
  drawer: Number(localStorage.getItem('mgr.drawerW')) || 0, // 0 = 还没单独调过
};

function applyLayout() {
  const root = document.documentElement.style;
  root.setProperty('--side-w', `${layout.side}px`);
  // 没单独调过时就跟左侧栏一样宽（用户要求"新弹出的这一列和原左侧栏大小相同"）
  root.setProperty('--drawer-w', `${layout.drawer || layout.side}px`);
}

/** 绑定一个拖动把手；双击复位 */
function bindResizer(el, key) {
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = key === 'side' ? layout.side : layout.drawer || layout.side;
    const [min, max] = LIMIT[key];

    el.classList.add('active');
    document.body.classList.add('resizing');

    const move = (ev) => {
      const next = Math.min(max, Math.max(min, startW + (ev.clientX - startX)));
      layout[key] = Math.round(next);
      applyLayout();
    };
    const up = () => {
      el.classList.remove('active');
      document.body.classList.remove('resizing');
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      localStorage.setItem(`mgr.${key}W`, String(layout[key]));
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });

  el.addEventListener('dblclick', () => {
    layout[key] = key === 'side' ? 188 : layout.side;
    applyLayout();
    localStorage.setItem(`mgr.${key}W`, String(layout[key]));
  });
}

// ---------- 基础 ----------

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `请求失败（${res.status}）`);
    err.code = data.code;
    err.problems = data.problems;
    throw err;
  }
  return data;
}

let toastTimer = 0;
function toast(msg, bad = false) {
  const el = $('toast');
  el.textContent = msg;
  el.className = 'toast show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.className = 'toast';
  }, 2600);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// 今天的日期（YYYY-MM-DD）。不能用 toISOString()：那是 UTC，
// 北京时间凌晨 0-8 点会算成前一天。
function todayStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const KIND_CN = { tags: '标签', categories: '分类' };

// ---------- 分类 / 标签输入框（chips + 下拉候选 + 新建提示） ----------
//
// 用户要求（2026-11-01）：有下拉可选，也能按输入匹配；
// 输入的东西不存在时要明确告诉用户「正在新建」。
//
// 所以这里的候选菜单最后一行永远是 `＋ 新建分类「xxx」`（输入框有内容时），
// 已经加进去、但磁盘上还不存在的项，chip 会带虚线圈和提示 ——
// 保存后才真的建出来，界面上要先说清楚。

const TERMS = {};

function mountTerms(el) {
  const kind = el.dataset.kind; // 'tags' | 'categories'
  const cn = KIND_CN[kind];

  el.innerHTML =
    '<div class="terms-box"><span class="terms-chips"></span>' +
    `<input class="terms-input" type="text" autocomplete="off" spellcheck="false" placeholder="${esc(el.dataset.placeholder || '')}" />` +
    '</div><div class="terms-menu" hidden></div>';

  const box = el.querySelector('.terms-box');
  const chipsEl = el.querySelector('.terms-chips');
  const input = el.querySelector('.terms-input');
  const menu = el.querySelector('.terms-menu');

  let values = [];
  let options = []; // [{ name, count }]
  let rows = []; // 菜单当前渲染的项
  let active = -1;
  const listeners = [];

  const isNew = (name) => !options.some((o) => o.name === name);

  function renderChips() {
    chipsEl.innerHTML = values
      .map((v) => {
        const fresh = isNew(v);
        return (
          `<span class="chip${fresh ? ' is-new' : ''}"${fresh ? ` title="新建${cn}「${esc(v)}」——保存后才会真正建出来"` : ''}>` +
          `${esc(v)}<button type="button" data-remove="${esc(v)}" title="移除">×</button></span>`
        );
      })
      .join('');
  }

  function closeMenu() {
    menu.hidden = true;
    active = -1;
    rows = [];
  }

  function renderMenu() {
    if (rows.length === 0) return closeMenu();
    menu.innerHTML = rows
      .map((r, i) => {
        const cls = 'terms-row' + (r.type === 'new' ? ' is-new' : '') + (i === active ? ' active' : '');
        if (r.type === 'new') return `<div class="${cls}" data-idx="${i}"><span class="plus">＋</span>新建${cn}「${esc(r.name)}」</div>`;
        return `<div class="${cls}" data-idx="${i}"><span class="nm">${esc(r.name)}</span><span class="cnt">${r.count}</span></div>`;
      })
      .join('');
    menu.hidden = false;

    // 弹窗的 .modal-body 是 overflow:auto，菜单朝下展开会被裁掉一截。
    // 下面放不下、上面放得下时，翻到输入框上方。
    menu.classList.remove('up');
    const rect = el.getBoundingClientRect();
    const h = menu.scrollHeight || 208;
    if (window.innerHeight - rect.bottom < h + 16 && rect.top > h + 16) menu.classList.add('up');
  }

  function openMenu() {
    const q = input.value.trim().toLowerCase();
    const chosen = new Set(values);
    const hits = options.filter((o) => !chosen.has(o.name) && (!q || o.name.toLowerCase().includes(q)));
    rows = hits.map((o) => ({ type: 'pick', name: o.name, count: o.count }));

    const typed = input.value.trim();
    if (typed && !chosen.has(typed) && !options.some((o) => o.name === typed)) {
      // 「新建」放**最后**：打字时多半是在找已有的那个（输「双」是想找「双指针」），
      // 把它顶到第一行会让人习惯性回车就误建一个新标签。
      rows.push({ type: 'new', name: typed });
    }

    active = rows.length > 0 ? 0 : -1;
    renderMenu();
  }

  function commit(name) {
    const v = String(name ?? '').trim();
    input.value = '';
    if (!v) return closeMenu();
    if (!values.includes(v)) {
      values.push(v);
      renderChips();
      listeners.forEach((fn) => fn());
    }
    closeMenu();
    if (document.activeElement === input) openMenu();
  }

  input.addEventListener('focus', openMenu);
  input.addEventListener('input', () => {
    // 逗号 = 上一个词说完了（中英文逗号、顿号都认），直接落成 chip
    if (/[,，、]/.test(input.value)) {
      const parts = input.value.split(/[,，、]/);
      const tail = parts.pop();
      parts.forEach((p) => {
        const v = p.trim();
        if (v && !values.includes(v)) values.push(v);
      });
      input.value = tail;
      renderChips();
      listeners.forEach((fn) => fn());
    }
    openMenu();
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (menu.hidden) return openMenu();
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length;
      renderMenu();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!menu.hidden && active >= 0 && rows[active]) commit(rows[active].name);
      else commit(input.value);
      return;
    }
    if (e.key === 'Escape') {
      if (!menu.hidden) {
        e.stopPropagation(); // 有菜单时 Esc 先关菜单，别顺手把整个悬浮窗关了
        closeMenu();
        return;
      }
      if (input.value) {
        e.stopPropagation();
        input.value = '';
      }
      return;
    }
    if (e.key === 'Backspace' && input.value === '' && values.length > 0) {
      values.pop();
      renderChips();
      listeners.forEach((fn) => fn());
    }
  });

  input.addEventListener('blur', () => {
    // 输入完直接点别处：把没确认的文字也收下，别让用户白打一遍
    if (input.value.trim()) commit(input.value);
    else closeMenu();
  });

  // 用 mousedown 而不是 click：click 之前 blur 已经把菜单关了
  menu.addEventListener('mousedown', (e) => {
    const row = e.target.closest('.terms-row');
    if (!row) return;
    e.preventDefault();
    commit(rows[Number(row.dataset.idx)]?.name);
    input.focus();
  });

  chipsEl.addEventListener('mousedown', (e) => {
    const btn = e.target.closest('[data-remove]');
    if (!btn) return;
    e.preventDefault();
    values = values.filter((v) => v !== btn.dataset.remove);
    renderChips();
    listeners.forEach((fn) => fn());
    input.focus();
  });

  const api = {
    get: () => values.slice(),
    set(list) {
      values = (Array.isArray(list) ? list : list ? [list] : []).map(String).map((s) => s.trim()).filter(Boolean);
      renderChips();
    },
    setOptions(list) {
      options = (list || []).map((o) => (typeof o === 'string' ? { name: o, count: 0 } : o));
      renderChips(); // 「新建」标记要跟着候选名单重算
      if (!menu.hidden) openMenu();
    },
    onChange(fn) {
      listeners.push(fn);
    },
    focus: () => input.focus(),
  };

  TERMS[el.id] = api;
  renderChips();
  return api;
}

/** 把最新的分类 / 标签候选喂给所有输入框 */
function syncTermOptions() {
  if (!state.meta) return;
  for (const id of ['gCats', 'edCats']) TERMS[id]?.setOptions(state.meta.categories || []);
  for (const id of ['gTags', 'edTags']) TERMS[id]?.setOptions(state.meta.tags || []);
}

// ---------- 白天 / 黑夜 ----------

const THEME_KEY = 'mgr.theme';

function currentTheme() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

/** 切换主题。persist=false 用于「跟随系统」，此时不写 localStorage */
function applyTheme(theme, persist = true) {
  document.documentElement.dataset.theme = theme;
  const next = theme === 'dark' ? '切换到白天' : '切换到黑夜';
  const btn = $('btnTheme');
  btn.title = next;
  btn.setAttribute('aria-label', next);
  if (persist) {
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* 存不了就算了，本次会话内仍然有效 */
    }
  }
}

function bindTheme() {
  applyTheme(currentTheme(), false); // 把 title 同步成当前状态，别写 localStorage

  $('btnTheme').addEventListener('click', () => {
    applyTheme(currentTheme() === 'dark' ? 'light' : 'dark');
  });

  // 用户从没手动选过的时候跟着系统走；一旦点过按钮就以他的选择为准
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  mq.addEventListener('change', () => {
    let saved = null;
    try {
      saved = localStorage.getItem(THEME_KEY);
    } catch {
      /* 忽略 */
    }
    if (saved !== 'light' && saved !== 'dark') applyTheme(mq.matches ? 'dark' : 'light', false);
  });
}

// 退出管家（2026-11-06）。
// 启动器把控制台藏了，这个按钮就是唯一的停止入口 —— 点完服务端 process.exit，
// 页面这边再点任何东西都是「无法连接」，所以退出后直接把内容换成一句话。
function bindQuit() {
  const btn = $('btnQuit');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    if (!confirm('退出后这个页面就打不开了。要再开请双击「文章管家.bat」。')) return;
    // 有没存的改动就先别退，跟侧栏切页的处理保持一致
    if (state.dirty && !confirm('当前这篇还没保存，退出后改动会丢。确定退出？')) return;
    btn.disabled = true;
    try {
      await api('/api/quit', { method: 'POST' });
    } catch {
      /* 服务端可能已经先断开了，下面这句提示照旧 */
    }
    document.body.innerHTML =
      '<div class="empty" style="margin:auto;padding:64px 24px;text-align:center">' +
      '文章管家已退出<br><br>这个标签页可以关掉了。' +
      '</div>';
  });
}

// 关掉浏览器就停（2026-11-06）。
//
// 卸载时打一枪 /api/bye，服务端不立刻退，先等 5 秒。这 5 秒里页面要是重新
// 加载了（刷新、前进后退、从 bfcache 回来），新页面一上来就调 /api/alive
// 把这一脚刹车踩回去 —— 所以只有「真的关了标签」才会走到退出。
// 开着第二个标签时：被关的那个广播一声，活着的那个替它踩刹车。
function bindLifecycle() {
  const alive = () => api('/api/alive', { method: 'POST' }).catch(() => {});
  alive();

  let bus = null;
  try {
    bus = new BroadcastChannel('mgr-lifecycle');
  } catch {
    /* 老浏览器没有 BroadcastChannel：多标签同时开时会跟着退，单标签不受影响 */
  }
  if (bus) {
    bus.addEventListener('message', (e) => {
      if (e.data === 'bye') alive();
    });
  }

  const bye = () => {
    try {
      // sendBeacon 在页面已经销毁时也发得出去，fetch 不行
      navigator.sendBeacon('/api/bye');
    } catch {
      /* 发不出去就留着后台，下次双击会复用 */
    }
    try {
      bus && bus.postMessage('bye');
    } catch {
      /* 同上 */
    }
  };

  // pagehide 比 beforeunload 覆盖得全：关标签、刷新、bfcache 都会走
  window.addEventListener('pagehide', bye);
  // 从 bfcache 回来的页面不会重跑脚本，得自己再报一次到
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) alive();
  });
}

// ---------- 状态栏 ----------

async function loadStatus() {
  try {
    const s = await api('/api/status');
    $('devDot').className = 'dot ' + (s.dev ? 'on' : 'off');
    $('devText').textContent = s.dev ? '站点运行中' : '站点未运行';
    $('devText').parentElement.title = s.dev ? s.blogUrl || '' : '';
    // 整串路径太长会在侧栏折成两行，只显示末两段，完整路径放 title
    const parts = String(s.postsDir || '').split(/[\\/]/);
    $('dirHint').textContent = parts.slice(-2).join('/');
    $('dirHint').title = s.postsDir;
  } catch {
    $('devText').textContent = '服务异常';
  }
}

// ---------- 文章格子墙 ----------

async function loadPosts() {
  try {
    const data = await api('/api/posts');
    state.posts = data.posts || [];
    renderStats();
    renderList();
  } catch (err) {
    $('postGrid').innerHTML = `<div class="empty">读取失败：${err.message}</div>`;
  }
}

function renderStats() {
  const total = state.posts.length;
  const drafts = state.posts.filter((p) => p.draft).length;
  const broken = state.posts.filter((p) => p.broken).length;
  $('stats').textContent = `${total} 篇${drafts ? ` · ${drafts} 草稿` : ''}${broken ? ` · ${broken} 异常` : ''}`;
}

function matches(p, sel) {
  if (!sel) return false;
  return (sel.kind === 'tags' ? p.tags : p.categories).includes(sel.name);
}

function cardHtml(p) {
  const cats = p.categories.map((c) => `<span class="chip accent">${esc(c)}</span>`).join('');
  const head = p.tags.slice(0, 3).map((t) => `<span class="chip">${esc(t)}</span>`).join('');
  const more = p.tags.length > 3 ? `<span class="chip">+${p.tags.length - 3}</span>` : '';
  return `
    <article class="card${matches(p, state.selected) ? ' match' : ''}" draggable="true" data-slug="${esc(p.slug)}">
      <div class="card-head">
        <h3 class="card-title" data-edit="${esc(p.slug)}">${esc(p.title)}</h3>
        ${p.draft ? '<span class="badge draft">草稿</span>' : ''}
        ${p.broken ? `<span class="badge error" title="${esc(p.broken)}">解析失败</span>` : ''}
      </div>
      ${p.description ? `<p class="card-desc">${esc(p.description)}</p>` : ''}
      <div class="card-meta">
        <span class="card-date">${esc(p.pubDate || '无日期')}</span>
        <span class="card-count">· ${p.chars} 字</span>
        ${cats}${head}${more}
        <span class="card-actions">
          <button class="btn" data-edit="${esc(p.slug)}">编辑</button>
          <button class="btn" data-open="${esc(p.slug)}">打开</button>
          <button class="btn danger" data-del="${esc(p.slug)}" title="移入回收箱">删除</button>
        </span>
      </div>
    </article>`;
}

function renderList() {
  const q = $('search').value.trim().toLowerCase();
  const sort = $('sortBy').value;

  let list = state.posts.filter((p) => {
    if (!q) return true;
    return [p.title, p.slug, ...p.tags, ...p.categories].join(' ').toLowerCase().includes(q);
  });

  if (sort === 'title') list = list.slice().sort((a, b) => a.title.localeCompare(b.title, 'zh'));
  if (sort === 'chars') list = list.slice().sort((a, b) => b.chars - a.chars);

  // 选中某个分类 / 标签时，把命中的文章排到最前面（各自内部仍按上面的排序）。
  // 灰化由 .grid.filtering .card 负责，这里只动顺序，不改变「谁被选中」这件事。
  if (state.selected) {
    const hit = [];
    const rest = [];
    for (const p of list) (matches(p, state.selected) ? hit : rest).push(p);
    list = hit.concat(rest);
  }

  const grid = $('postGrid');
  grid.classList.toggle('filtering', !!state.selected);

  if (list.length === 0) {
    grid.innerHTML = `<div class="empty">${
      state.posts.length === 0
        ? '站里还没有文章。<br><br><button class="btn primary" id="emptyIngest">拖一篇进来</button>'
        : '没有匹配的文章'
    }</div>`;
    const b = $('emptyIngest');
    if (b) b.addEventListener('click', () => openModal('ingest'));
    return;
  }

  grid.innerHTML = list.map(cardHtml).join('');
}

// ---------- 第二列：标签 / 分类抽屉 ----------

function openDrawer(kind) {
  state.drawer = kind;
  state.selected = null;
  $('drawerTitle').textContent = kind === 'trash' ? '回收箱' : KIND_CN[kind];
  // 换抽屉就把搜索条件清掉：从「标签」切到「分类」还留着上一个关键词只会让人困惑
  $('drawerSearch').value = '';
  $('drawerSearch').placeholder = kind === 'trash' ? '搜索回收箱' : `搜索${KIND_CN[kind]}`;

  // 「新建 / 改名 / 删除」全在右键菜单里（回收箱没有这套），这里不用管按钮
  $('drawer').hidden = false;
  $('resizerDrawer').hidden = false;
  // 宽度不用管：applyLayout 里 --drawer-w 取 layout.drawer || layout.side，
  // 没单独调过就自动等于左侧栏 —— 别在这里把当时的 side 写死，
  // 否则用户之后拖宽左栏，抽屉会僵在旧宽度上不跟。
  renderDrawer();
  syncNav();
  if (kind === 'trash') loadTrash();
}

function closeDrawer() {
  state.drawer = null;
  state.selected = null;
  state.drag = null;
  closeCtx(); // 抽屉都收了，右键菜单别留在屏幕上
  $('drawer').hidden = true;
  $('resizerDrawer').hidden = true;
  renderList();
  syncNav();
}

function renderDrawer() {
  const kind = state.drawer;
  if (!kind) return;
  if (kind === 'trash') return renderTrash();

  const box = $('drawerList');
  const all = (state.meta && state.meta[kind]) || [];
  const raw = $('drawerSearch').value.trim();
  const q = raw.toLowerCase();
  const list = q ? all.filter((it) => it.name.toLowerCase().includes(q)) : all;

  // 只在搜索时报匹配数；平时留空 —— 界面上不写「怎么用」的说明，靠控件自己说
  $('drawerHint').textContent = q
    ? `匹配 ${list.length} / ${all.length} 个${KIND_CN[kind]}`
    : '';

  if (all.length === 0) {
    box.innerHTML = `<div class="drawer-empty">还没有${KIND_CN[kind]}</div>`;
    return;
  }
  if (list.length === 0) {
    box.innerHTML = `<div class="drawer-empty">没有匹配「${esc(raw)}」的${KIND_CN[kind]}</div>`;
    return;
  }

  const descs = (state.meta && state.meta.descs) || {};

  box.innerHTML = list
    .map((it) => {
      const sel = state.selected && state.selected.kind === kind && state.selected.name === it.name;
      // 有简介的分类把简介挂进 title：抽屉很窄，不适合再塞一行字
      const desc = kind === 'categories' ? descs[it.name] : '';
      const tip = desc || '';
      return `<div class="drawer-item${sel ? ' selected' : ''}" draggable="true" data-kind="${kind}" data-term="${esc(it.name)}" title="${esc(tip)}">
        <i class="mark"></i><span class="name">${esc(it.name)}</span><span class="count">${it.count}</span>
      </div>`;
    })
    .join('');
}

// ---------- 新建 / 重命名 / 删除 分类、标签 ----------
//
// 用浏览器原生的 prompt / confirm，和「删除文章」那套确认保持一致，不额外造弹窗。
// 分类 / 标签没有独立数据：改名和删除会扫全部文章，把引用一起改掉。

async function createTerm(kind) {
  const name = prompt(`新建${KIND_CN[kind]}：`);
  if (name === null) return;
  const term = name.trim();
  if (!term) return;
  try {
    await api('/api/taxonomy', {
      method: 'POST',
      body: JSON.stringify({ action: 'create', kind, name: term }),
    });
    toast(`已新建${KIND_CN[kind]}「${term}」`);
    // 新建后直接选中它，并清掉搜索，免得刚建的就因为搜索词看不见
    $('drawerSearch').value = '';
    state.selected = { kind, name: term };
    await refreshMeta();
    renderList();
    syncNav();
  } catch (err) {
    toast(err.message, true);
  }
}

async function renameTerm(kind, oldName) {
  const name = prompt(`把${KIND_CN[kind]}「${oldName}」改成：`, oldName);
  if (name === null) return;
  const term = name.trim();
  if (!term || term === oldName) return;
  try {
    const res = await api('/api/taxonomy', {
      method: 'POST',
      body: JSON.stringify({ action: 'rename', kind, oldName, newName: term }),
    });
    toast(res.affected ? `已改名，更新了 ${res.affected} 篇文章` : '已改名');
    if (state.selected && state.selected.kind === kind && state.selected.name === oldName) {
      state.selected = { kind, name: term };
    }
    await Promise.all([loadPosts(), refreshMeta()]);
    syncNav();
  } catch (err) {
    toast(err.message, true);
  }
}

async function removeTerm(kind, name) {
  const item = ((state.meta && state.meta[kind]) || []).find((x) => x.name === name);
  const count = item ? item.count : 0;
  const ok = confirm(
    `删除${KIND_CN[kind]}「${name}」？\n\n` +
      (count > 0
        ? `· ${count} 篇文章会失去这个${KIND_CN[kind]}\n· 文章本身不会被删，只是不再归在这一类\n· 这一步没法撤销`
        : '· 它现在没有挂任何文章\n· 删掉后列表里就看不到了'),
  );
  if (!ok) return;
  try {
    const res = await api('/api/taxonomy', {
      method: 'POST',
      body: JSON.stringify({ action: 'delete', kind, name }),
    });
    toast(res.affected ? `已删除，${res.affected} 篇文章已移出该${KIND_CN[kind]}` : '已删除');
    if (state.selected && state.selected.kind === kind && state.selected.name === name) {
      state.selected = null;
    }
    await Promise.all([loadPosts(), refreshMeta()]);
    syncNav();
  } catch (err) {
    toast(err.message, true);
  }
}

// ---------- 分类简介 ----------
//
// 简介不属于文章，存在博客仓库的 site/src/data/categories.ts；
// 保存后 dev 会自动刷新，正式站要重新构建才看得到。
//
// 用 prompt 而不是自定义弹窗：和「重命名」一致，而且是一句话的东西。
// 预填当前值，直接回车不改；清空则删掉这条简介。

async function editCategoryDesc(name) {
  const cur = (state.meta && state.meta.descs && state.meta.descs[name]) || '';
  const text = prompt(`分类「${name}」的简介（留空即不要）：`, cur);
  if (text === null) return;

  try {
    const res = await api('/api/taxonomy', {
      method: 'POST',
      body: JSON.stringify({ action: 'desc', name, desc: text }),
    });
    if (!res.changed) toast('简介没有变化');
    else if (!res.desc) toast(`已清空「${name}」的简介`);
    else toast(`已保存「${name}」的简介`);
    await refreshMeta(); // 里面会重绘抽屉，title 上的简介跟着更新
  } catch (err) {
    toast(err.message, true);
  }
}

// ---------- 右键菜单：新建 / 改名 / 删除 ----------
//
// 2026-11-03 用户要求：抽屉里不放小按钮，改成右键唤出。
// 菜单只有几种动作，直接拆 DOM 拼，不引组件。
// 用 fixed + 贴边夹取：抽屉窄，靠屏幕右边 / 底边右键也能完整看到。
//
// ctxTarget 记住「右键点的是哪一项」：name 为 null 表示点的是空白区（只能新建）。

let ctxTarget = null;

function closeCtx() {
  const m = $('ctxMenu');
  if (!m || m.hidden) return false;
  m.hidden = true;
  ctxTarget = null;
  return true;
}

function openCtx(x, y, rows) {
  const m = $('ctxMenu');
  if (!m) return;
  m.innerHTML = rows
    .map((r) =>
      r.sep
        ? '<div class="ctx-sep"></div>'
        : `<button type="button" class="ctx-item${r.danger ? ' danger' : ''}" data-ctx-act="${r.id}">${esc(r.label)}</button>`,
    )
    .join('');
  m.hidden = false;
  // 先量再夹：内容撑出来的宽高只有在显示后才知道
  const { width, height } = m.getBoundingClientRect();
  m.style.left = `${Math.max(8, Math.min(x, window.innerWidth - width - 8))}px`;
  m.style.top = `${Math.max(8, Math.min(y, window.innerHeight - height - 8))}px`;
}

function bindCtx() {
  const list = $('drawerList');

  list.addEventListener('contextmenu', (e) => {
    const kind = state.drawer;
    if (!KIND_CN[kind]) return; // 回收箱没有分类 / 标签这套
    e.preventDefault();
    const item = e.target.closest('.drawer-item');
    if (item) {
      ctxTarget = { kind, name: item.dataset.term };
      const hasDesc = kind === 'categories' && !!(state.meta.descs && state.meta.descs[item.dataset.term]);
      openCtx(e.clientX, e.clientY, [
        // 简介只有分类有：站点的标签页没有「简介」这个概念
        ...(kind === 'categories' ? [{ id: 'desc', label: hasDesc ? '编辑简介' : '写简介' }] : []),
        { id: 'rename', label: '重命名' },
        { id: 'delete', label: '删除', danger: true },
        { sep: true },
        { id: 'create', label: `新建${KIND_CN[kind]}` },
      ]);
    } else {
      // 空白处右键：只给「新建」，其它两个没有对象
      ctxTarget = { kind, name: null };
      openCtx(e.clientX, e.clientY, [{ id: 'create', label: `新建${KIND_CN[kind]}` }]);
    }
  });

  $('ctxMenu').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ctx-act]');
    if (!btn || !ctxTarget) return;
    const { kind, name } = ctxTarget;
    const act = btn.dataset.ctxAct;
    closeCtx();
    if (act === 'create') return createTerm(kind);
    if (act === 'desc' && name) return editCategoryDesc(name);
    if (act === 'rename' && name) return renameTerm(kind, name);
    if (act === 'delete' && name) return removeTerm(kind, name);
  });

  // 点别处 / 滚动 / 改窗口大小都收起来，免得菜单飘在内容上
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('#ctxMenu')) closeCtx();
  });
  document.addEventListener('scroll', closeCtx, true);
  window.addEventListener('resize', closeCtx);
  window.addEventListener('blur', closeCtx);
}

// ---------- 回收箱 ----------
//
// 删除分两级（2026-11-01 用户要求）：
//   卡片上「删除」→ 文件移到 文章管家/回收箱/，博客上立刻消失，可以恢复
//   回收箱里再删 → 交给 Windows 回收站
// 回收箱在 site/ 之外，所以 Astro 根本扫不到，也用不着在构建时排除。

async function loadTrash() {
  try {
    const data = await api('/api/trash');
    state.trash = data.items || [];
  } catch {
    state.trash = [];
  }
  if (state.drawer === 'trash') renderTrash();
}

function shortDateTime(iso) {
  // ISO → 11-01 14:30（只取月日时，年份对回收箱没意义）
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function renderTrash() {
  const box = $('drawerList');
  const all = state.trash;
  const raw = $('drawerSearch').value.trim();
  const q = raw.toLowerCase();
  const list = q ? all.filter((t) => `${t.title} ${t.slug}`.toLowerCase().includes(q)) : all;

  $('drawerHint').textContent = q
    ? `匹配 ${list.length} / ${all.length} 篇回收箱里的文章`
    : '';

  if (all.length === 0) {
    box.innerHTML = '<div class="drawer-empty">回收箱是空的</div>';
    return;
  }
  if (list.length === 0) {
    box.innerHTML = `<div class="drawer-empty">没有匹配「${esc(raw)}」的文章</div>`;
    return;
  }

  box.innerHTML = list
    .map(
      (t) => `<div class="trash-row">
        <div class="trash-title" title="${esc(t.slug)}.md">${esc(t.title)}</div>
        <div class="trash-meta">${esc(t.pubDate || '无日期')} · 删于 ${esc(shortDateTime(t.deletedAt))}</div>
        <div class="trash-btns">
          <button class="btn tiny" data-restore="${esc(t.slug)}">恢复</button>
          <button class="btn tiny danger" data-purge="${esc(t.slug)}">彻底删除</button>
        </div>
      </div>`,
    )
    .join('');
}

async function trashPost(slug) {
  const post = state.posts.find((p) => p.slug === slug);
  const name = post ? post.title : slug;
  const ok = confirm(
    `把《${name}》移进回收箱？\n\n· 博客上会立刻看不到它\n· 文件还在「回收箱」里，随时可以恢复\n· 想彻底删掉，要在回收箱里再删一次`,
  );
  if (!ok) return;

  try {
    const res = await api(`/api/posts/${encodeURIComponent(slug)}/trash`, { method: 'POST' });
    // 正在编辑界面打开的那篇被删了：退回文章墙，别让编辑区对着一个不存在的文件
    if (state.current && state.current.slug === slug) {
      state.dirty = false;
      leaveEditor();
    }
    toast(`已移入回收箱：${res.trashedAs}.md`);
    await Promise.all([loadPosts(), refreshMeta(), loadTrash()]);
  } catch (err) {
    toast(err.message, true);
  }
}

async function restorePost(slug) {
  try {
    const res = await api(`/api/trash/${encodeURIComponent(slug)}/restore`, { method: 'POST' });
    toast(res.renamed ? `已恢复，站里已有同名，改名为 ${res.slug}.md` : `已恢复 ${res.slug}.md`);
    await Promise.all([loadPosts(), refreshMeta(), loadTrash()]);
  } catch (err) {
    toast(err.message, true);
  }
}

async function purgePost(slug) {
  const item = state.trash.find((t) => t.slug === slug);
  const name = item ? item.title : slug;
  const ok = confirm(
    `彻底删除《${name}》？\n\n文件会被放进**电脑的回收站**（不是永久删除），要彻底清掉得自己去清空系统回收站。\n\n在文章管家里，这一步之后就没法撤销了。`,
  );
  if (!ok) return;

  try {
    await api(`/api/trash/${encodeURIComponent(slug)}`, { method: 'DELETE' });
    toast('已放进电脑回收站');
    await loadTrash();
  } catch (err) {
    toast(err.message, true);
  }
}

function syncNav() {
  const editing = state.view === 'edit';
  document.querySelectorAll('.nav-item').forEach((b) => {
    const k = b.dataset.nav;
    let cur;
    if (k === 'editor') cur = editing;
    else if (editing) cur = false;
    else cur = k === 'posts' ? !state.drawer : k === state.drawer;
    b.setAttribute('aria-current', String(cur));
  });

  if (editing) {
    const t = $('edTitle').value.trim();
    const name = state.editor.key == null ? '' : state.editor.src === 'draft' ? t || '草稿' : t || state.editor.key;
    $('pageTitle').textContent = name ? `编辑 · ${name}` : '编辑';
    return;
  }

  $('pageTitle').textContent = state.selected
    ? `全部文章 · ${KIND_CN[state.selected.kind]}「${state.selected.name}」`
    : '全部文章';
}

// ---------- 拖拽：标签 / 分类 ⇄ 文章 ----------

function clearDropMarks() {
  document.querySelectorAll('.drop-ok').forEach((el) => el.classList.remove('drop-ok'));
  document.querySelectorAll('.card.dragging').forEach((el) => el.classList.remove('dragging'));
}

function markOnly(el) {
  document.querySelectorAll('.drop-ok').forEach((x) => {
    if (x !== el) x.classList.remove('drop-ok');
  });
  if (el) el.classList.add('drop-ok');
}

async function addTerm(slug, kind, name) {
  const post = state.posts.find((p) => p.slug === slug);
  if (!post) return;
  const has = (kind === 'tags' ? post.tags : post.categories).includes(name);
  if (has) {
    toast(`「${post.title}」已经有${KIND_CN[kind]}「${name}」了`);
    return;
  }

  try {
    const res = await api(`/api/posts/${encodeURIComponent(slug)}/terms`, {
      method: 'POST',
      body: JSON.stringify({ kind, name, action: 'add' }),
    });
    if (!res.changed) {
      toast('没有变化');
      return;
    }
    toast(`已给「${post.title}」加上${KIND_CN[kind]}「${name}」`);
    await Promise.all([loadPosts(), refreshMeta()]);
  } catch (err) {
    toast(err.message, true);
  }
}

function bindDrag() {
  const grid = $('postGrid');
  const list = $('drawerList');

  // --- 从文章开始拖 ---
  grid.addEventListener('dragstart', (e) => {
    const card = e.target.closest('.card');
    if (!card) return;
    state.drag = { type: 'post', slug: card.dataset.slug };
    card.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('text/plain', card.dataset.slug); // Firefox 不设就不开始拖
  });

  // --- 从抽屉开始拖 ---
  list.addEventListener('dragstart', (e) => {
    const item = e.target.closest('.drawer-item');
    if (!item) return;
    state.drag = { type: 'term', kind: item.dataset.kind, name: item.dataset.term };
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('text/plain', item.dataset.term);
  });

  document.addEventListener('dragend', () => {
    state.drag = null;
    clearDropMarks();
  });

  // --- 标签 / 分类 → 文章 ---
  grid.addEventListener('dragover', (e) => {
    if (!state.drag || state.drag.type !== 'term') return;
    const card = e.target.closest('.card');
    if (!card) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    markOnly(card);
  });

  grid.addEventListener('drop', async (e) => {
    if (!state.drag || state.drag.type !== 'term') return;
    const card = e.target.closest('.card');
    if (!card) return;
    e.preventDefault();
    const { kind, name } = state.drag;
    state.drag = null;
    clearDropMarks();
    await addTerm(card.dataset.slug, kind, name);
  });

  // --- 文章 → 抽屉里的某一项 ---
  list.addEventListener('dragover', (e) => {
    if (!state.drag || state.drag.type !== 'post') return;
    const item = e.target.closest('.drawer-item');
    if (!item) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    markOnly(item);
  });

  list.addEventListener('drop', async (e) => {
    if (!state.drag || state.drag.type !== 'post') return;
    const item = e.target.closest('.drawer-item');
    if (!item) return;
    e.preventDefault();
    const slug = state.drag.slug;
    state.drag = null;
    clearDropMarks();
    await addTerm(slug, item.dataset.kind, item.dataset.term);
  });

  // --- 抽屉项点击：高亮同类文章，再点取消 ---
  list.addEventListener('click', (e) => {
    const item = e.target.closest('.drawer-item');
    if (!item) return;
    const kind = item.dataset.kind;
    const name = item.dataset.term;
    const same = state.selected && state.selected.kind === kind && state.selected.name === name;
    state.selected = same ? null : { kind, name };
    renderDrawer();
    renderList();
    syncNav();
  });
}

// ---------- 悬浮窗 ----------

const MODAL_ID = { ingest: 'modalIngest' };

function openModal(name) {
  const el = $(MODAL_ID[name]);
  if (!el) return;
  el.hidden = false;
  document.body.style.overflow = 'hidden';
}

function closeModal(name) {
  const el = $(MODAL_ID[name]);
  if (!el) return;
  el.hidden = true;
  if (!document.querySelector('.modal:not([hidden])')) document.body.style.overflow = '';
}

function closeTopModal() {
  const open = [...document.querySelectorAll('.modal')].filter((m) => !m.hidden);
  if (open.length === 0) return false;
  // 只剩入库这一个悬浮窗了（编辑已改成整页界面）
  if (!confirmLeaveIngest()) return true;
  resetIngest();
  closeModal('ingest');
  return true;
}

// ---------- 编辑（整页界面，2026-11-17）----------
//
// 原来是个悬浮窗，2026-11-17 按用户要求拆成整页：左侧导航「编辑」进来。
// 能打开两类东西，共用同一块编辑区和同一套源码编辑器：
//   post   已发布文章 —— 保存走 PUT /api/posts/:slug，写回 site/src/content/posts/
//   draft  入库队列里还没写盘的草稿 —— 保存只改内存里的队列项，
//          还要回「入库」点「写入全部」才真的落盘
// 拖进来的那个 .md 源文件自始至终一个字节都不动。

/** 进整页编辑界面。给了 key 就打开那一篇，没给就打开列表第一篇 */
async function openEditor(src = 'post', key = null) {
  enterEditorView(src);
  renderEditorList();

  if (key == null) key = firstEditorKey();
  if (key == null) return clearEditorPane();
  await pickEditorItem(state.editor.src, key);
}

function enterEditorView(src) {
  if (src) state.editor.src = src === 'draft' ? 'draft' : 'post';
  state.view = 'edit';
  $('mainCol').dataset.view = 'edit';
  $('editorView').hidden = false;
  if (state.drawer) closeDrawer();
  syncNav();
}

/** 回文章墙。有没保存的改动先问一句 */
function leaveEditor() {
  if (state.view !== 'edit') return true;
  if (state.dirty && !confirm('当前这篇还没保存，离开后改动会丢。确定离开？')) return false;
  state.view = 'posts';
  $('mainCol').dataset.view = 'posts';
  $('editorView').hidden = true;
  state.current = null;
  state.dirty = false;
  syncNav();
  return true;
}

function firstEditorKey() {
  if (state.editor.src === 'draft') return state.batch.length ? state.batch[0].id : null;
  return state.posts.length ? state.posts[0].slug : null;
}

/** 切来源（已发布 / 入库草稿）；当前这篇有改动时先问一句 */
function switchEditorSource(src) {
  if (state.editor.src === src) return;
  if (state.dirty && !confirm('当前这篇还没保存，切走改动会丢。继续？')) return;
  state.dirty = false;
  state.editor.src = src;
  state.editor.key = null;
  state.editor.body = null;
  renderEditorList();
  const first = firstEditorKey();
  if (first == null) return clearEditorPane();
  return pickEditorItem(src, first);
}

async function pickEditorItem(src, key) {
  if (state.dirty && !confirm('当前这篇还没保存，切走改动会丢。继续？')) return;
  try {
    if (src === 'draft') return loadEditorDraft(key);
    await loadEditorPost(key);
  } catch (err) {
    toast(err.message, true);
  }
}

/** 打开一篇已发布的 */
async function loadEditorPost(slug) {
  const post = await api(`/api/posts/${encodeURIComponent(slug)}`);
  const d = post.data;

  state.current = post;
  state.dirty = false;
  // 更新日期先按文件里的原值显示，等真的动了内容再说（见 autoStampUpdated）：
  // 打开看一眼就切走，不该把「更新日期」改成今天
  state.updatedAuto = true;
  state.editor = { src: 'post', key: slug, body: post.body };

  $('edTitle').value = d.title ?? '';
  $('edDesc').value = d.description ?? d.explain ?? '';
  $('edDate').value = String(d.pubDate ?? d.date ?? d.created ?? '').slice(0, 10);
  $('edUpdated').value = String(d.updatedDate ?? '').slice(0, 10);
  TERMS.edCats.set(Array.isArray(d.categories) ? d.categories : d.categories ? [d.categories] : []);
  TERMS.edTags.set(Array.isArray(d.tags) ? d.tags : d.tags ? [d.tags] : []);
  $('edDraft').checked = d.draft === true;
  $('edSeries').value = d.series ?? '';
  $('edSeriesOrder').value = d.seriesOrder ?? '';

  // 已发布那篇的文件名就是身份，不让在这里改（要改名得走别处，否则站内链接全断）
  $('edSlugField').hidden = true;
  $('evSlug').textContent = `${slug}.md`;
  $('edSource').value = post.body;

  showEditorPane();
  setEvState('没有改动');
  syncSourceStats();
  renderEditorPreview(true);
  renderEditorList();
  syncNav();
}

/** 打开一篇还在入库队列里的草稿（没有落盘，改的只是内存里的那一份） */
function loadEditorDraft(id) {
  const it = batchItem(id);
  if (!it) return clearEditorPane();
  const f = it.form || {};
  const body = typeof it.body === 'string' ? it.body : previewSource(it);

  state.current = null;
  state.dirty = false;
  state.updatedAuto = true;
  state.editor = { src: 'draft', key: id, body };

  $('edTitle').value = f.title || '';
  $('edDesc').value = f.desc || '';
  $('edDate').value = f.date || todayStr();
  $('edUpdated').value = '';
  TERMS.edCats.set(f.cats || []);
  TERMS.edTags.set(f.tags || []);
  $('edDraft').checked = f.draft === true;
  $('edSeries').value = f.series || '';
  $('edSeriesOrder').value = f.seriesOrder || '';

  // 草稿还没定名，文件名可以在这里改
  $('edSlugField').hidden = false;
  $('edSlug').value = f.slug || '';
  $('evSlug').textContent = `${f.slug || '还没起名'}.md`;
  $('edSource').value = body;

  showEditorPane();
  setEvState(it.error ? `这篇没分析成功：${it.error}` : '没有改动');
  syncSourceStats();
  renderEditorPreview(true);
  renderEditorList();
  syncNav();
}

function showEditorPane() {
  $('evEmpty').hidden = true;
  $('evFields').hidden = false;
}

function clearEditorPane() {
  state.current = null;
  state.dirty = false;
  state.editor = { src: state.editor.src, key: null, body: null };
  $('evFields').hidden = true;
  $('evEmpty').hidden = false;
  $('evSlug').textContent = '';
  setEvState('');
  syncNav();
}

function setEvState(text, dirty = false) {
  const el = $('evState');
  el.textContent = text;
  el.className = 'state' + (dirty ? ' dirty' : '');
}

// 更新日期自动跟着「真的改了内容」走（2026-11-06 用户要求）。
//
// 只在第一次动任何字段时盖章一次，之后一直停在今天：
// 它不是「每次按键都刷新」，而是「这篇文章今天被改过」。
// 用户自己动过这个字段（state.updatedAuto = false）就不再盖 ——
// 手动填的日期比自动的优先。
function autoStampUpdated() {
  if (!state.updatedAuto) return;
  const today = todayStr();
  if ($('edUpdated').value === today) return;
  $('edUpdated').value = today;
}

function markDirty() {
  state.dirty = true;
  autoStampUpdated();
  setEvState('有未保存的改动（Ctrl+S 保存）', true);
}

/** 整页编辑界面的源码改动：记账 + 延迟重画预览。
 *  每敲一键重排一次长文档会卡，160ms 攒一批。 */
function onEditorInput() {
  if (state.editor.key == null) return;
  state.editor.body = $('edSource').value;
  markDirty();
  clearTimeout(sourceTimer);
  sourceTimer = setTimeout(() => renderEditorPreview(true), 160);
}

let evPreviewKey = '';

// ---- 原文 / 预览滚动同步（2026-11-17）----
//
// 只按滚动比例同步会漂：原文一行挤得下三十多个汉字，预览一行才二十几个，
// 两边同一段内容占的高度不一样，差距会一路累积到文末。
// 所以渲染时把「每个顶级块在源码里的字符位置」和「它在预览里的像素位置」
// 记成锚点，滚动时先判断落在哪两个锚点之间，再在段内线性插值 ——
// 跨段不累积误差，段内误差又肉眼看不出来。
const ANCHORS = new WeakMap(); // 预览滚动容器 -> { total, list: [{src, top}] }
const SYNCED = new WeakSet();

/** 渲染 markdown 到 body，并把锚点记在 preview 这个滚动容器名下 */
function renderMarkdown(src, body, preview) {
  if (!window.marked) {
    body.innerHTML = `<pre>${esc(src)}</pre>`;
    ANCHORS.delete(preview);
    return;
  }
  const opts = { gfm: true, breaks: false };
  const md = obsidianToMd(src);
  const tokens = window.marked.lexer(md, opts);
  const keep = preview.scrollTop;
  body.innerHTML = sanitizePreview(window.marked.parser(tokens, opts));
  // 锚点必须在插进 DOM 之后量；容器不可见时 rect 全是 0，这一轮就不记（同步会退回纯比例）
  const list = [];
  if (preview.getClientRects().length) {
    // 元素在「滚动内容」里的坐标 = 它相对容器可视顶部的偏移 + 容器当前滚了多少。
    // 这里不能省掉 +scrollTop：重画时滚动条可能停在半截，量出来的全是负值，锚点会整体错位。
    const pr = preview.getBoundingClientRect();
    const kids = body.children;
    let offset = 0;
    let ni = 0;
    for (const t of tokens) {
      const start = offset;
      offset += (t.raw || '').length;
      if (t.type === 'space') continue; // 空行不产生元素
      if (ni >= kids.length) break;
      const el = kids[ni++];
      list.push({ src: start, top: el.getBoundingClientRect().top - pr.top + preview.scrollTop });
    }
    // 元素数对不上（比如一段原始 HTML 生成多个节点）就别硬套，宁可纯比例
    const want = tokens.filter((t) => t.type !== 'space').length;
    if (list.length !== want) list.length = 0;
  }
  ANCHORS.set(preview, { total: Math.max(1, md.length), list });
  preview.scrollTop = keep;
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** 源码字符位置 -> 预览像素位置（段内插值） */
function topOfSrc(list, c) {
  if (!list.length) return null;
  if (c <= list[0].src) return list[0].top;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].src <= c) {
      const a = list[i];
      const b = list[i + 1];
      if (!b) return a.top;
      const t = (c - a.src) / Math.max(1, b.src - a.src);
      return a.top + (b.top - a.top) * t;
    }
  }
  return list[0].top;
}

/** 预览像素位置 -> 源码字符位置（段内插值） */
function srcOfTop(list, top) {
  if (!list.length) return null;
  if (top <= list[0].top) return list[0].src;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].top <= top) {
      const a = list[i];
      const b = list[i + 1];
      if (!b) return a.src;
      const t = (top - a.top) / Math.max(1, b.top - a.top);
      return a.src + (b.src - a.src) * t;
    }
  }
  return list[0].src;
}

// 程序设置对面滚动条也会触发对面的 scroll 事件，得认得出「这不是人滚的」。
// 两个方向各一把锁：滚原文不锁原文自己，否则连续滚动时第二帧就被自己拦掉。
let lockSrc = 0;
let lockPv = 0;

/** 把 srcEl 的位置推给 previewEl（dir='src'），或者反过来（dir='pv'） */
function syncFollow(srcEl, previewEl, dir) {
  const a = ANCHORS.get(previewEl);
  const maxS = srcEl.scrollHeight - srcEl.clientHeight;
  const maxP = previewEl.scrollHeight - previewEl.clientHeight;
  if (!a || maxS <= 0 || maxP <= 0) return;

  if (dir === 'src') {
    const c = clamp01(srcEl.scrollTop / maxS) * a.total;
    const top = topOfSrc(a.list, c);
    lockPv = performance.now() + 140;
    previewEl.scrollTop = Math.max(0, Math.min(maxP, top == null ? (c / a.total) * maxP : top));
  } else {
    const c = srcOfTop(a.list, previewEl.scrollTop);
    lockSrc = performance.now() + 140;
    const ratio = c == null ? clamp01(previewEl.scrollTop / maxP) : clamp01(c / a.total);
    srcEl.scrollTop = ratio * maxS;
  }
}

function bindScrollSync(srcEl, previewEl) {
  if (SYNCED.has(srcEl)) return;
  SYNCED.add(srcEl);

  // 一帧最多算一次：scroll 事件比帧还密，每次都量就白烧 CPU
  let rafS = 0;
  let rafP = 0;
  srcEl.addEventListener(
    'scroll',
    () => {
      if (!state.scrollSync || rafS || performance.now() < lockSrc) return;
      rafS = requestAnimationFrame(() => {
        rafS = 0;
        syncFollow(srcEl, previewEl, 'src');
      });
    },
    { passive: true },
  );
  previewEl.addEventListener(
    'scroll',
    () => {
      if (!state.scrollSync || rafP || performance.now() < lockPv) return;
      rafP = requestAnimationFrame(() => {
        rafP = 0;
        syncFollow(srcEl, previewEl, 'pv');
      });
    },
    { passive: true },
  );
}

/** 开关按钮：切换联动，重新打开时立刻把预览对到原文当前位置 */
function setScrollSync(on) {
  state.scrollSync = on;
  localStorage.setItem('mgr.scrollSync', on ? '1' : '0');
  const btn = $('btnEvSync');
  if (btn) btn.setAttribute('aria-pressed', String(on));
  if (on) syncFollow($('edSource'), $('edPreview'), 'src');
}

function renderEditorPreview(force = false) {
  const box = $('edPreviewBody');
  const src = typeof state.editor.body === 'string' ? state.editor.body : '';
  // 切篇 / 切来源才需要整块重画；同一个编辑器里的改动由 force 一路触发
  const key = `${state.editor.src}|${state.editor.key}`;
  if (force || key !== evPreviewKey) {
    renderMarkdown(src, box, $('edPreview'));
    evPreviewKey = key;
  }
  $('edPreviewTitle').textContent = $('edTitle').value.trim() || '(无标题)';
  $('edPreviewDesc').textContent = $('edDesc').value.trim();
}

/** 保存：来源不同，落点不同 */
async function editorSave(force = false) {
  if (state.editor.src === 'draft') return saveDraft();
  return savePost(force);
}

/** 草稿：只改队列里那一项，不碰磁盘 */
function saveDraft() {
  const it = batchItem(state.editor.key);
  if (!it) return;

  const slug = $('edSlug').value.trim();
  it.form = {
    ...it.form,
    slug: slug || it.form.slug,
    title: $('edTitle').value.trim(),
    desc: $('edDesc').value.trim(),
    date: $('edDate').value,
    cats: TERMS.edCats.get(),
    tags: TERMS.edTags.get(),
    draft: $('edDraft').checked,
    series: $('edSeries').value.trim(),
    seriesOrder: $('edSeriesOrder').value === '' ? '' : Number($('edSeriesOrder').value),
  };
  it.body = state.editor.body;
  it.rev = (it.rev || 0) + 1;
  state.dirty = false;

  $('evSlug').textContent = `${it.form.slug}.md`;
  setEvState('已存进队列，回「入库」点写入才落盘');
  renderEditorList();
  // 入库弹窗里那一份也跟着更新，切回去看到的是改后的
  if (!$('modalIngest').hidden) {
    renderBatch();
    if (state.batchSel === it.id) fillBatchForm(it);
  }
  toast('草稿已更新');
}

/** 已发布：写回 site/src/content/posts/ 那份 md */
async function savePost(force = false) {
  if (!state.current) return;
  const meta = {
    title: $('edTitle').value,
    description: $('edDesc').value,
    pubDate: $('edDate').value,
    updatedDate: $('edUpdated').value || undefined,
    categories: TERMS.edCats.get(),
    tags: TERMS.edTags.get(),
    draft: $('edDraft').checked,
    // 序号留空传空串，服务端会把整行删掉（空值在站点侧是非法数字）
    series: $('edSeries').value.trim(),
    seriesOrder: $('edSeriesOrder').value === '' ? '' : Number($('edSeriesOrder').value),
  };

  $('btnEvSave').disabled = true;
  try {
    const res = await api(`/api/posts/${encodeURIComponent(state.current.slug)}`, {
      method: 'PUT',
      body: JSON.stringify({
        meta,
        body: $('edSource').value,
        baseHash: force ? undefined : state.current.hash,
      }),
    });

    // 存完重读一次，拿新哈希
    const fresh = await api(`/api/posts/${encodeURIComponent(state.current.slug)}`);
    state.current = fresh;
    state.dirty = false;
    setEvState(
      res.saved
        ? `已保存${res.changed && res.changed.length ? `（改了 ${res.changed.join('、')}）` : ''}${res.bodyChanged ? '（含正文）' : ''}`
        : '没有变化，未写文件',
    );
    toast(res.saved ? '已保存，站点会自动热更新' : '没有变化');
    await Promise.all([loadStatus(), refreshMeta(), loadPosts()]);
    renderEditorList();
  } catch (err) {
    if (err.code === 'CONFLICT') {
      const cover = confirm(
        '磁盘上的文件比这里打开时的版本新（可能刚在 Obsidian 或编辑器里改过）。\n\n点「确定」用这里的版本覆盖磁盘；点「取消」放弃本次保存。',
      );
      if (cover) {
        $('btnEvSave').disabled = false;
        return savePost(true);
      }
      setEvState('保存已取消（磁盘版本更新）');
      return;
    }
    toast(err.message, true);
    setEvState('保存失败：' + err.message, true);
  } finally {
    $('btnEvSave').disabled = false;
  }
}

/** 左边那一列：来源标签 + 篇目列表 */
function renderEditorList() {
  const src = state.editor.src;
  const q = $('evSearch').value.trim().toLowerCase();
  $('evDraftCount').textContent = String(state.batch.length);
  document.querySelectorAll('[data-ev-src]').forEach((b) => {
    b.setAttribute('aria-current', String(b.dataset.evSrc === src));
  });

  let rows;
  if (src === 'draft') {
    rows = state.batch
      .filter((it) => {
        if (!q) return true;
        return `${(it.form && it.form.title) || ''} ${it.filename}`.toLowerCase().includes(q);
      })
      .map((it) => ({
        key: String(it.id),
        name: (it.form && it.form.title) || it.filename,
        sub:
          it.status === 'analyzing'
            ? '分析中'
            : it.status === 'done'
              ? '已写入'
              : typeof it.body === 'string'
                ? '正文已改'
                : '待写入',
      }));
  } else {
    rows = state.posts
      .filter((p) => !q || `${p.title} ${p.slug}`.toLowerCase().includes(q))
      .map((p) => ({
        key: p.slug,
        name: p.title || p.slug,
        sub: `${p.pubDate || '无日期'} · ${p.chars} 字${p.draft ? ' · 草稿' : ''}`,
      }));
  }

  if (!rows.length) {
    $('evList').innerHTML = `<div class="ev-list-empty">${src === 'draft' ? '队列里还没有草稿' : '没有文章'}</div>`;
    return;
  }

  const cur = state.editor.key == null ? '' : String(state.editor.key);
  $('evList').innerHTML = rows
    .map(
      (r) =>
        `<button type="button" class="ev-item" data-ev-key="${esc(r.key)}"${r.key === cur ? ' aria-current="true"' : ''}>` +
        `<span class="nm">${esc(r.name)}</span><span class="sub">${esc(r.sub)}</span></button>`,
    )
    .join('');
}


async function refreshMeta() {
  try {
    state.meta = await api('/api/taxonomy');
    syncTermOptions();
    if (state.drawer) renderDrawer();
  } catch {
    /* 分类候选拿不到不影响主流程 */
  }
}

// ---------- 入库（批量） ----------
//
// 2026-11-04 起一次可以拖多篇。三件事要照顾到：
//   1. 队列和详情分开：左边挑一篇、右边改它的标题摘要分类标签，切走再切回来不丢
//   2. 分析串行（一篇一篇来）：队列里能看见「分析中」逐个变成「待写入」
//   3. 写入走 /api/ingest-batch，服务端逐篇写 —— 一篇不合格不影响其余
//
// 队列项状态：analyzing（分析中）→ ready（待写入）→ done（已写入）／ error（没成功）

let batchSeq = 0;

function renderChecks(checks) {
  const markOf = { error: '错误', warn: '注意', info: '说明', ok: '正常' };
  $('checks').innerHTML = checks
    .map((c) => `<div class="check ${c.level}"><span class="mark">${markOf[c.level] || '·'}</span><span>${esc(c.text)}</span></div>`)
    .join('');
}

function batchItem(id) {
  return state.batch.find((x) => x.id === id) || null;
}

function currentBatchItem() {
  return batchItem(state.batchSel);
}

/** 本批里出现两次以上的文件名。写的时候服务端会自动加 -2，队列里先提醒一句 */
function batchDupes() {
  const count = new Map();
  for (const it of state.batch) {
    if (it.status !== 'ready' || !it.form.slug) continue;
    count.set(it.form.slug, (count.get(it.form.slug) || 0) + 1);
  }
  return new Set([...count].filter(([, n]) => n > 1).map(([s]) => s));
}

function renderBatch() {
  const dupes = batchDupes();
  $('batchList').innerHTML = state.batch
    .map((it) => {
      const title = it.form.title || it.filename;
      let sub;
      if (it.status === 'done') sub = `已写入 /posts/${esc(it.form.slug)}/`;
      else if (it.status === 'error') sub = esc(it.error || '没成功');
      else if (it.status === 'analyzing') sub = '正在分析…';
      else {
        // 「正文已改」放最前：队列这一列窄，副标题后半截常被截掉
        const bits = [];
        if (typeof it.body === 'string') bits.push('正文已改');
        bits.push(esc(it.form.slug || '还没起名'), it.form.desc ? '有摘要' : '缺摘要');
        sub = bits.join(' · ');
      }
      const dupe = dupes.has(it.form.slug) ? ' <span class="bi-warn">同批重名，写时加序号</span>' : '';
      return `<div class="batch-item ${it.id === state.batchSel ? 'active' : ''} ${it.status}" data-batch-item="${it.id}">
        <span class="bi-dot"></span>
        <div class="bi-text">
          <div class="bi-title">${esc(title)}</div>
          <div class="bi-sub">${sub}${dupe}</div>
        </div>
        <button class="bi-x" data-batch-remove="${it.id}" title="从队列移除">×</button>
      </div>`;
    })
    .join('');
  $('batchCount').textContent = String(state.batch.length);
  updateIngestButtons();
}

function updateIngestButtons() {
  const ready = state.batch.filter((x) => x.status === 'ready');
  const cur = currentBatchItem();

  $('btnIngest').disabled = ready.length === 0;
  $('btnIngest').textContent = ready.length > 1 ? `写入全部（${ready.length} 篇）` : '写入站点';
  $('btnIngestOne').disabled = !(cur && cur.status === 'ready');

  const analyzing = state.batch.filter((x) => x.status === 'analyzing').length;
  const done = state.batch.filter((x) => x.status === 'done').length;
  const bad = state.batch.filter((x) => x.status === 'error').length;

  const parts = [];
  if (state.batch.length === 0) parts.push('还没有文件');
  else {
    parts.push(`队列 ${state.batch.length} 篇`);
    if (analyzing) parts.push(`分析中 ${analyzing}`);
    parts.push(`待写 ${ready.length}`);
    if (done) parts.push(`已写 ${done}`);
    if (bad) parts.push(`有问题 ${bad}`);
  }
  const el = $('ingestState');
  el.textContent = parts.join(' · ');
  el.className = 'state' + (bad ? ' dirty' : '');
}

/** 把表单当前值写回选中那一篇（切走、写入前都要先做这一步） */
function flushBatchForm() {
  const item = currentBatchItem();
  if (!item || !item.plan || item.status === 'done') return;
  item.form = {
    slug: $('gSlug').value.trim(),
    title: $('gTitle').value,
    desc: $('gDesc').value,
    date: $('gDate').value,
    cats: TERMS.gCats.get(),
    tags: TERMS.gTags.get(),
    draft: $('gDraft').checked,
    series: $('gSeries').value.trim(),
    seriesOrder: $('gSeriesOrder').value,
  };
}

// ---- 正文预览（2026-11-13）----
// 导入时把 md 渲染成排版，确认标题层级 / 表格 / 代码块 / 图片没乱。
// 渲染放在浏览器里做：marked 是 public/vendor/ 下的静态 UMD 文件，
// 不进 package.json，切篇也不用再跑一趟服务端。
//
// ⚠️ 两种「实时」要分开处理：
//   1. 换篇、分析结果回来 → 整块正文重渲染；
//   2. 改标题 / 摘要 → 只动头部两个节点。整体重渲染会把预览的滚动位置冲掉，
//      打字时每敲一键都跳回顶部，比不实时还难受。
let previewKey = '';

/** 把原文切成「frontmatter 头」与「正文」两截。
 *  编辑器只改正文、frontmatter 原样留住，所以不能只有一个 stripFm。 */
function splitRaw(raw) {
  const text = String(raw || '').replace(/^\uFEFF/, '');
  const none = { head: '', body: text };
  const lines = text.split(/\r?\n/);
  if (lines[0].trim() !== '---') return none;
  for (let i = 1; i < lines.length; i++) {
    if (/^\s*(---|\.\.\.)\s*$/.test(lines[i])) {
      return {
        head: lines.slice(0, i + 1).join('\n'),
        // frontmatter 后面那一个空行是分隔用的，不算正文，切掉
        body: lines.slice(i + 1).join('\n').replace(/^\n/, ''),
      };
    }
  }
  return none;
}

/** 剥掉 frontmatter：不剥的话那几行 `key: value` 会被当成正文渲染出来 */
function stripFm(raw) {
  return splitRaw(raw).body;
}

/** 把改过的正文拼回原文。frontmatter 保持原样 —— 入库时服务端会按规范重排，
 *  这里留着只是让 raw 仍是结构完整的 md。 */
function withBody(raw, body) {
  const { head } = splitRaw(raw);
  return head ? `${head}\n\n${body}` : body;
}

/** Obsidian 的两个私有写法：==高亮== 与 [!NOTE] 提示块。
 *  只在围栏代码块之外替换，否则示例代码里的 == 会被吃掉。 */
function obsidianToMd(md) {
  // 正文里写了 h1 就整体降一级 —— 站点的 remark-obsidian 也是这么处理的。
  // 预览头部已经占了一个 h1，不降的话一篇里会冒出好几个同字号大标题。
  // h6 保持不动（再降就超出六级的范围了）。
  const demote = /^\s{0,3}#\s/m.test(md);
  return md
    .split(/(```[\s\S]*?```)/g)
    .map((part, i) => {
      if (i % 2 === 1) return part;
      let out = part
        .replace(/==([^=\n]+)==/g, '<mark>$1</mark>')
        .replace(/^([ \t]*>[ \t]*)\[!(\w+)\]([+-]?)[ \t]*/gm, '$1**$2**  ');
      if (demote) out = out.replace(/^(\s{0,3})(#{1,5})(\s+)/gm, '$1#$2$3');
      return out;
    })
    .join('');
}

/** md 是本地文件，但仍挡一道：原始 HTML 里可能夹着脚本 / 事件属性 */
function sanitizePreview(html) {
  const doc = new DOMParser().parseFromString(`<div id="pv">${html}</div>`, 'text/html');
  const root = doc.getElementById('pv');
  root
    .querySelectorAll('script, style, iframe, object, embed, link, meta, form')
    .forEach((n) => n.remove());
  for (const el of root.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      const name = a.name.toLowerCase();
      if (name.startsWith('on')) el.removeAttribute(a.name);
      else if ((name === 'href' || name === 'src') && /^\s*javascript:/i.test(a.value))
        el.removeAttribute(a.name);
    }
  }
  return root.innerHTML;
}

function previewSource(item) {
  // 用户改过正文就用改过的（2026-11-17 起原文可编辑）；
  // 没改过时 analyze 回来就用服务端剥好的 body，还没回来就用本地剥的原文，
  // 拖进来那一秒就能看见内容，不用等翻译模型
  if (typeof item.body === 'string') return item.body;
  return item.plan && typeof item.plan.body === 'string' ? item.plan.body : stripFm(item.raw);
}

/** 当前活跃的源码框（2026-11-17）：整页编辑界面开着就用它那个，
 *  否则是入库弹窗右栏那个。两处共用一套工具条 / Tab / 续列表逻辑，
 *  差别只在往哪儿写 —— 所以下面这些函数都问它要元素，不再写死 id。 */
function srcBox() {
  return state.view === 'edit' ? $('edSource') : $('bodySource');
}

/** 源码栏右下角的字数行，跟正文长度实时对得上 —— 改完一眼知道删多了还是写长了 */
function syncSourceStats() {
  const editing = state.view === 'edit';
  const text = srcBox().value;
  const box = $(editing ? 'edStats' : 'srcStats');
  if (!text.trim()) {
    box.textContent = '';
    return;
  }
  const chars = text.replace(/\s/g, '').length;
  box.textContent = `${chars} 字 · ${text.split('\n').length} 行`;
}

function updatePreviewHead() {
  const item = currentBatchItem();
  $('previewTitle').textContent =
    $('gTitle').value.trim() ||
    (item ? item.filename.replace(/\.(md|markdown)$/i, '') : '');
  $('previewDesc').textContent = $('gDesc').value.trim();
}

function renderBodyPreview(force = false) {
  const body = $('previewBody');
  const item = currentBatchItem();
  if (!item) {
    body.innerHTML = '';
    $('previewTitle').textContent = '';
    $('previewDesc').textContent = '';
    previewKey = '';
    return;
  }
  const src = previewSource(item);
  // 同一篇内容没变就别重画，滚动位置才留得住。
  // 用 rev 而不是长度判断：改一个字长度可能不变，用长度会漏掉这次改动
  const key = `${item.id}|${item.plan ? 1 : 0}|${item.rev || 0}`;
  if (force || key !== previewKey) {
    // 滚动条在 .md-preview 上，不在里面的 .md-body 上 —— 保住的是外层那个
    renderMarkdown(src, body, $('bodyPreview'));
    previewKey = key;
  }
  updatePreviewHead();
}

// ---- 源码编辑器（2026-11-17）----
// 「原文」这一栏是真能改的：工具条包记号、Tab 缩进、回车续列表。
// 改完不直接重排预览 —— 每敲一键重排一次，长文档会卡，160ms 攒一下够了。
let sourceTimer = 0;

/** 源码改动统一从这里过：记账 + 字数 + 延迟重画预览 */
function onSourceInput() {
  syncSourceStats();
  // 整页编辑界面和入库弹窗共用这一段：先按当前视图分流，再各记各的账
  if (state.view === 'edit') return onEditorInput();

  const item = currentBatchItem();
  const el = srcBox();
  if (!item) return;

  const firstEdit = typeof item.body !== 'string';
  item.body = el.value;
  item.rev = (item.rev || 0) + 1;

  if (firstEdit) {
    // 第一次动正文：队列副标题补上「正文已改」，诊断区顶上说明检查结果没跟着重算。
    // 只走一次，后面每敲一键都不再重建队列
    const p = item.plan || {};
    renderChecks([
      { level: 'info', text: '正文改过，检查结果仍按原文算' },
      ...(p.checks || []),
    ]);
    renderBatch();
  }

  clearTimeout(sourceTimer);
  sourceTimer = setTimeout(() => renderBodyPreview(true), 160);
}

/** 替换一段文字。
 *  走 execCommand('insertText') 而不是直接改 value：后者会把浏览器的撤销栈清掉，
 *  点一下工具条之后 Ctrl+Z 就撤不回来了。insertText 会自己触发一次 input，
 *  onSourceInput 不用在这里重复调用；失败（某些环境禁用了这个命令）才退回赋值。 */
function replaceRange(el, start, end, text) {
  el.focus();
  el.setSelectionRange(start, end);
  let ok = false;
  try {
    ok = document.execCommand('insertText', false, text);
  } catch {
    ok = false;
  }
  if (!ok) {
    const v = el.value;
    el.value = v.slice(0, start) + text + v.slice(end);
    onSourceInput();
  }
}

/** 拿选中文字包一对记号；没选中就插一对占位词，光标停在中间 */
function wrapSelection(before, after, placeholder) {
  const el = srcBox();
  const s = el.selectionStart;
  const e = el.selectionEnd;
  const picked = el.value.slice(s, e) || placeholder || '';
  replaceRange(el, s, e, before + picked + after);
  const caret = s + before.length;
  el.setSelectionRange(caret, caret + picked.length);
}

/** 对选中的每一行套一个函数（引用、列表、标题这类整行操作） */
function mapLines(fn) {
  const el = srcBox();
  const v = el.value;
  const s = el.selectionStart;
  const e = el.selectionEnd;
  const lineStart = v.lastIndexOf('\n', s - 1) + 1;
  let lineEnd = v.indexOf('\n', e);
  if (lineEnd < 0) lineEnd = v.length;

  const out = v
    .slice(lineStart, lineEnd)
    .split('\n')
    .map(fn)
    .join('\n');

  replaceRange(el, lineStart, lineEnd, out);
  el.setSelectionRange(lineStart, lineStart + out.length);
}

/** 整块缩进 / 反缩进两格 */
function indentSelection(outdent) {
  mapLines((line) => (outdent ? line.replace(/^ {1,2}/, '') : `  ${line}`));
}

/** 工具条与快捷键都落到这五个动作上 */
const MD_ACTIONS = {
  bold: () => wrapSelection('**', '**', '粗体'),
  italic: () => wrapSelection('*', '*', '斜体'),
  code: () => wrapSelection('`', '`', '代码'),
  link: () => wrapSelection('[', '](https://)', '链接文字'),
  quote: () =>
    mapLines((line) =>
      /^\s*>\s?/.test(line) ? line.replace(/^(\s*)>\s?/, '$1') : line.replace(/^(\s*)/, '$1> '),
    ),
  ul: () =>
    mapLines((line) =>
      /^\s*[-*+]\s+/.test(line) ? line.replace(/^(\s*)[-*+]\s+/, '$1') : line.replace(/^(\s*)/, '$1- '),
    ),
  ol: () =>
    mapLines((line, i) => {
      const indent = line.match(/^\s*/)[0];
      const bare = line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '');
      return `${indent}${i + 1}. ${bare}`;
    }),
  h2: () =>
    mapLines((line) => line.replace(/^\s*#{1,6}\s+/, '').replace(/^(\s*)/, '$1## ')),
};

/** 回车时把列表接着往下写；空项回车就退出列表 —— 没有这条，敲列表得手打记号 */
function continueList(e) {
  const el = srcBox();
  const v = el.value;
  const pos = el.selectionStart;
  if (pos !== el.selectionEnd) return false;

  const lineStart = v.lastIndexOf('\n', pos - 1) + 1;
  const line = v.slice(lineStart, pos);
  const m = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
  if (!m) return false;

  e.preventDefault();
  if (!m[3].trim()) {
    // 这一项已经空了，再回车就是把记号也删掉
    replaceRange(el, lineStart, pos, '');
    el.setSelectionRange(lineStart, lineStart);
    return true;
  }
  const next = /^\d/.test(m[2]) ? `${parseInt(m[2], 10) + 1}. ` : `${m[2]} `;
  const insert = `\n${m[1]}${next}`;
  replaceRange(el, pos, pos, insert);
  const caret = pos + insert.length;
  el.setSelectionRange(caret, caret);
  return true;
}

/** 给一个源码框挂上工具条 / Tab / 续列表 / 快捷键。
 *  入库弹窗和整页编辑界面各有一个框，共用这一套（2026-11-17）。 */
function bindSourceEditor(el, toolsEl) {
  el.addEventListener('input', onSourceInput);

  el.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      indentSelection(e.shiftKey);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && continueList(e)) return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;

    const k = e.key.toLowerCase();
    if (k === 'b' || k === 'i' || k === 'k') {
      e.preventDefault();
      MD_ACTIONS[k === 'b' ? 'bold' : k === 'i' ? 'italic' : 'link']();
    }
  });

  toolsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-md]');
    if (!btn) return;
    const act = MD_ACTIONS[btn.dataset.md];
    if (act) act();
    el.focus();
  });

  // 两个界面各有一套「源码 + 预览」，绑到各自的预览容器上
  bindScrollSync(el, el.id === 'edSource' ? $('edPreview') : $('bodyPreview'));
}

/** 右列高度按弹窗正文区的实际可用空间算。
 *  CSS 的 vh 只认视口，认不出「弹窗头 + 底部按钮 + 拖拽条」吃掉了多少，
 *  写死的话在 900 高的屏幕上正好差 60 多像素，预览底部被裁掉还不能滚到。
 *  只在没滚动时量：滚动之后右列是 sticky 的，量到的是固定后的位置。 */
function fitEditCol() {
  const mb = document.querySelector('#modalIngest .modal-body');
  const col = document.querySelector('.edit-col');
  if (!mb || !col || !col.offsetParent || mb.scrollTop > 0) return;

  const h =
    mb.clientHeight - (col.getBoundingClientRect().top - mb.getBoundingClientRect().top) - 10;
  if (h > 200) {
    document.documentElement.style.setProperty('--edit-col-h', `${Math.round(h)}px`);
  }
}

/** 把某一篇的值铺到右边表单上 */
function fillBatchForm(item) {
  $('batchEmpty').hidden = true;
  $('batchDetail').hidden = false;

  const p = item.plan || {};
  const f = item.form;
  const checks = [
    ...(p.checks || (item.status === 'analyzing' ? [{ level: 'info', text: '正在分析…' }] : [])),
  ];
  // 正文改过之后下面的图片、h1、字数都还是按拖进来那份算的，先说清楚免得看岔
  if (typeof item.body === 'string') {
    checks.unshift({ level: 'info', text: '正文改过，检查结果仍按原文算' });
  }
  renderChecks(checks);

  $('gSlug').value = f.slug || '';
  $('gTitle').value = f.title || '';
  $('gDesc').value = f.desc || '';
  $('gDate').value = f.date || todayStr();
  TERMS.gCats.set(f.cats || []);
  TERMS.gTags.set(f.tags || []);
  $('gDraft').checked = f.draft === true;
  $('gSeries').value = f.series || '';
  $('gSeriesOrder').value = f.seriesOrder || '';

  $('pickSlug').innerHTML = (p.slugCandidates || [])
    .map((s) => `<span class="chip click" data-slug="${esc(s)}">${esc(s)}</span>`)
    .join('');

  $('pickTitle').innerHTML = (p.altTitles || [])
    .map((t) => `<span class="chip click" data-title="${esc(t.value)}">${esc(t.label)}</span>`)
    .join('');

  $('descHint').textContent = p.descFromFile
    ? '来自原文'
    : item.status === 'analyzing'
      ? ''
      : '原文未写，已取正文首段';

  updateSlugPreview();

  // 源码栏铺当前正文。分析结果回来时也会走这里，但用户可能正在里面打字 ——
  // 有焦点就别碰，否则光标和没提交的那半个字一起没了
  const srcEl = $('bodySource');
  if (document.activeElement !== srcEl) {
    srcEl.value = typeof item.body === 'string' ? item.body : previewSource(item);
  }
  syncSourceStats();

  renderBodyPreview(true);

  // 已写入的那篇锁成只读：这里再改也写不进文件，不如直接拦住，别让人白改一场
  $('batchDetail').classList.toggle('locked', item.status === 'done');

  // 等这一帧铺完再量高度，否则拿到的还是隐藏状态下的 0
  requestAnimationFrame(fitEditCol);
}

function selectBatch(id) {
  if (state.batchSel === id) return;
  flushBatchForm();
  state.batchSel = id;

  const item = batchItem(id);
  // 分析结果还没回来也先把详情铺出来：原文在内存里，预览可以立刻显示，
  // 不必等翻译模型跑完（切篇前的 flushBatchForm 遇 analyzing 会直接跳过，不会覆盖）
  if (item) fillBatchForm(item);
  else {
    $('batchDetail').hidden = true;
    $('batchEmpty').hidden = false;
  }
  renderBatch();
}

function removeBatchItem(id) {
  const idx = state.batch.findIndex((x) => x.id === id);
  if (idx < 0) return;

  state.batch.splice(idx, 1);
  if (state.batchSel === id) {
    state.batchSel = null;
    const next = state.batch[Math.min(idx, state.batch.length - 1)];
    if (next) selectBatch(next.id);
    else {
      $('batchDetail').hidden = true;
      $('batchEmpty').hidden = false;
    }
  }
  if (state.batch.length === 0) resetIngest();
  else {
    renderBatch();
    updateIngestButtons();
  }
}

/**
 * 队列里**已经分到名字**的篇目（不含自己）。
 *
 * 分析是一篇一篇来的，前一篇分到名字时它还没落盘，服务端只查磁盘看不到。
 * 把这份名单递过去，同一批里就不会出现六篇都叫 post-2026-11-06。
 */
function reservedSlugs(exceptId) {
  return state.batch
    .filter((it) => it.id !== exceptId && it.form && it.form.slug)
    .map((it) => it.form.slug);
}

/** 拖进来 / 选中一批文件：先全部入队，再一篇一篇分析 */
async function handleFiles(fileList) {
  const all = [...fileList];
  const files = all.filter((f) => /\.(md|markdown)$/i.test(f.name));
  if (files.length === 0) {
    toast('只认 .md / .markdown 文件', true);
    return;
  }
  if (files.length < all.length) toast(`跳过 ${all.length - files.length} 个不是 .md 的文件`);

  const added = [];
  for (const file of files) {
    const item = {
      id: ++batchSeq,
      filename: file.name,
      raw: await file.text(),
      plan: null,
      // 分析还没回来时先用文件名占位，队列里不至于是一片空白。
      // 日期直接先填今天：分析失败时这一栏也不是空的，改完还能写进去
      form: {
        slug: '',
        title: file.name.replace(/\.(md|markdown)$/i, ''),
        desc: '',
        date: todayStr(),
        cats: [],
        tags: [],
        draft: false,
        series: '',
        seriesOrder: '',
      },
      // body 为 null = 正文没动过，入库时原样写；一旦在源码栏改过就存成字符串，
      // 入库时用它替换原文正文（frontmatter 仍由表单决定）
      body: null,
      rev: 0,
      status: 'analyzing',
      error: '',
      result: null,
    };
    state.batch.push(item);
    added.push(item);
  }

  $('ingestBody').hidden = false;
  $('drop').classList.add('compact');
  selectBatch(added[0].id);
  renderBatch();

  // 先把这一批的文件名一次性翻成英文写进缓存。
  // 下面的分析是一篇一篇走的，每篇都单独起一次本地翻译模型要 1.3 秒，
  // 六篇就白等八秒；先批量翻好，后面每篇都是直接命中。
  try {
    await api('/api/prewarm-slugs', {
      method: 'POST',
      body: JSON.stringify({
        titles: added.map((it) => String(it.filename || '').replace(/\.(md|markdown)$/i, '')),
      }),
    });
  } catch (e) {
    // 翻不出来不影响入库，后面会退回词表或按日期起名
  }

  // 串行分析：一篇一篇来，队列里能看见进度，也不会一次糊十个请求给本地服务
  for (const item of added) {
    try {
      const plan = await api('/api/analyze', {
        method: 'POST',
        body: JSON.stringify({
          raw: item.raw,
          filename: item.filename,
          reserved: reservedSlugs(item.id),
        }),
      });
      item.plan = plan;
      item.form = {
        slug: plan.slug || (plan.slugCandidates || [])[0] || '',
        title: plan.meta ? plan.meta.title || '' : item.form.title,
        desc: plan.meta ? plan.meta.description || '' : '',
        date: plan.meta ? plan.meta.pubDate || todayStr() : todayStr(),
        cats: plan.meta ? plan.meta.categories || [] : [],
        tags: plan.meta ? plan.meta.tags || [] : [],
        draft: plan.meta ? plan.meta.draft === true : false,
        // 从原文件里带出来的系列设定，弹窗里可以改
        series: plan.meta ? plan.meta.series || '' : '',
        seriesOrder: plan.meta ? plan.meta.seriesOrder || '' : '',
      };
      if (!plan.meta) {
        item.status = 'error';
        item.error = '没有可用的标题 —— 文件名和 frontmatter 里都没有';
      } else {
        item.status = 'ready';
      }
    } catch (err) {
      item.status = 'error';
      item.error = err.message;
    }
    renderBatch();
    if (item.id === state.batchSel) fillBatchForm(item);
  }
}

function updateSlugPreview() {
  const s = $('gSlug').value.trim();
  $('slugPreview').textContent = s ? `最终地址：/posts/${s}/` : '还没填文件名';
}

/**
 * 写入一批。传入的每一项都得是 status === 'ready' 的。
 * 服务端逐篇写、失败不中断，所以这里按顺序把结果贴回队列项。
 */
async function runIngest(items) {
  if (!items.length) return;
  flushBatchForm();

  // 本地先挡一遍：这三样不合格，服务端只会笼统退回一个错，不如直接跳到那一篇
  for (const it of items) {
    const f = it.form;
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(f.slug)) {
      selectBatch(it.id);
      toast(`「${it.filename}」的文件名只能用英文小写、数字、短横线`, true);
      $('gSlug').focus();
      return;
    }
    if (!f.desc.trim()) {
      selectBatch(it.id);
      toast('摘要不能空着（会显示在列表和搜索结果里）', true);
      $('gDesc').focus();
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) {
      selectBatch(it.id);
      toast('发布日期要填完整（YYYY-MM-DD）', true);
      $('gDate').focus();
      return;
    }
    // 源码栏可能被整篇删空，空正文照样能写进去，但那篇发出来就是白页
    const bodyText = typeof it.body === 'string' ? it.body : stripFm(it.raw);
    if (!bodyText.trim()) {
      selectBatch(it.id);
      toast(`「${it.filename}」的正文是空的`, true);
      $('bodySource').focus();
      return;
    }
  }

  $('btnIngest').disabled = true;
  $('btnIngestOne').disabled = true;
  try {
    const res = await api('/api/ingest-batch', {
      method: 'POST',
      body: JSON.stringify({
        items: items.map((it) => ({
          // 正文改过就用改过的，没改过把原文一个字不动递过去
          raw: typeof it.body === 'string' ? withBody(it.raw, it.body) : it.raw,
          slug: it.form.slug,
          meta: {
            title: it.form.title,
            description: it.form.desc,
            pubDate: it.form.date,
            categories: it.form.cats,
            tags: it.form.tags,
            draft: it.form.draft,
            series: it.form.series,
            seriesOrder: it.form.seriesOrder,
          },
        })),
      }),
    });

    let ok = 0;
    let bad = 0;
    (res.results || []).forEach((r, i) => {
      const it = items[i];
      if (!it) return;
      if (r.ok) {
        it.status = 'done';
        it.result = r;
        it.form.slug = r.slug; // 重名被服务端改成 -2，这里跟着更新，不然显示的还是旧名字
        ok++;
      } else {
        it.status = 'error';
        it.error = r.error || '写入失败';
        bad++;
      }
    });

    renderBatch();
    const cur = currentBatchItem();
    if (cur) fillBatchForm(cur);
    await Promise.all([refreshMeta(), loadPosts()]);

    if (bad === 0) {
      toast(ok > 1 ? `已写入 ${ok} 篇，源文件请留在 Obsidian` : '已写入，源文件请留在 Obsidian，以后改站点这一份');
      if (state.batch.every((x) => x.status === 'done')) {
        resetIngest();
        closeModal('ingest');
      }
    } else {
      toast(`${ok} 篇写入成功，${bad} 篇没成功（左边标红了）`, true);
      const firstBad = state.batch.find((x) => x.status === 'error');
      if (firstBad) selectBatch(firstBad.id);
    }
  } catch (err) {
    toast(err.message, true);
  } finally {
    updateIngestButtons();
  }
}

/** 队列里还有没写进站点的东西，关窗之前问一句 —— 拖进来的原文不落盘，一关就没了 */
function confirmLeaveIngest() {
  const pending = state.batch.filter((x) => x.status === 'ready' || x.status === 'analyzing').length;
  if (pending === 0) return true;
  return confirm(`队列里还有 ${pending} 篇没写进站点，关掉就清空了。确定关？`);
}

function resetIngest() {
  state.batch = [];
  state.batchSel = null;

  $('ingestBody').hidden = true;
  $('batchDetail').hidden = true;
  $('batchDetail').classList.remove('locked');
  $('batchEmpty').hidden = false;
  $('batchList').innerHTML = '';
  $('batchCount').textContent = '0';
  $('checks').innerHTML = '';
  $('previewBody').innerHTML = '';
  $('previewTitle').textContent = '';
  $('previewDesc').textContent = '';
  $('bodySource').value = '';
  $('srcStats').textContent = '';
  previewKey = '';
  $('fileInput').value = '';
  $('drop').classList.remove('over', 'compact');

  TERMS.gCats.set([]);
  TERMS.gTags.set([]);
  updateIngestButtons();
}

// ---------- 打开站点 ----------

async function openInSite(slug, askLaunch = false) {
  try {
    const st = await api('/api/status');
    if (st.dev) {
      window.open(`${st.blogUrl}/posts/${slug}/`, '_blank');
      return;
    }
    if (!askLaunch) {
      toast('站点没在运行 —— 双击根目录的 预览.bat', true);
      return;
    }
    if (!confirm('站点没在运行。要现在启动预览吗？（会打开一个新窗口跑 dev）')) return;
    await api('/api/open-dev', { method: 'POST' });
    toast('正在启动站点，等几秒后刷新');
  } catch (err) {
    toast(err.message, true);
  }
}

// ---------- 事件绑定 ----------

function bind() {
  // 导航
  document.querySelectorAll('.nav-item').forEach((b) =>
    b.addEventListener('click', () => {
      const k = b.dataset.nav;
      if (k === 'editor') {
        // 入库弹窗盖在上面时先收掉，不然编辑界面在底下看不见
        if (!$('modalIngest').hidden) {
          if (!confirmLeaveIngest()) return;
          resetIngest();
          closeModal('ingest');
        }
        return openEditor();
      }
      // 从编辑界面切走时先问一句，有改动别默默丢掉
      if (!leaveEditor()) return;
      if (k === 'posts') return closeDrawer();
      if (k === 'ingest') return openModal('ingest');
      if (state.drawer === k) return closeDrawer(); // 再点一次收起
      openDrawer(k);
      $('drawerSearch').focus(); // 打开就是来搜或来拖的，光标直接落在搜索框
    }),
  );

  $('drawerClose').addEventListener('click', closeDrawer);

  $('drawerSearch').addEventListener('input', renderDrawer);
  $('drawerSearch').addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !e.target.value) return;
    e.stopPropagation(); // 有搜索词时 Esc 先清搜索，别顺手把整个抽屉关了
    e.target.value = '';
    renderDrawer();
  });
  $('btnOpenIngest').addEventListener('click', () => openModal('ingest'));

  // 悬浮窗关闭（遮罩、× 按钮、底部按钮都走 data-close）
  document.addEventListener('click', (e) => {
    const closer = e.target.closest('[data-close]');
    if (closer) {
      const name = closer.dataset.close;
      if (name === 'ingest') {
        if (!confirmLeaveIngest()) return;
        resetIngest();
      }
      return closeModal(name);
    }

    const edit = e.target.closest('[data-edit]');
    if (edit) return openEditor('post', edit.dataset.edit);

    const open = e.target.closest('[data-open]');
    if (open) return openInSite(open.dataset.open);

    const del = e.target.closest('[data-del]');
    if (del) return trashPost(del.dataset.del);

    const restore = e.target.closest('[data-restore]');
    if (restore) return restorePost(restore.dataset.restore);

    const purge = e.target.closest('[data-purge]');
    if (purge) return purgePost(purge.dataset.purge);

    // 入库队列：× 要先判（它在 item 里面），否则点 × 也会切到那一篇
    const batchRemove = e.target.closest('[data-batch-remove]');
    if (batchRemove) return removeBatchItem(Number(batchRemove.dataset.batchRemove));

    const batchPick = e.target.closest('[data-batch-item]');
    if (batchPick) return selectBatch(Number(batchPick.dataset.batchItem));

    const slugPick = e.target.closest('[data-slug]');
    if (slugPick) {
      $('gSlug').value = slugPick.dataset.slug;
      updateSlugPreview();
      flushBatchForm();
      renderBatch();
    }

    const titlePick = e.target.closest('[data-title]');
    if (titlePick) {
      $('gTitle').value = titlePick.dataset.title;
      flushBatchForm();
      renderBatch();
    }
  });

  // 工具栏
  $('search').addEventListener('input', renderList);
  $('sortBy').addEventListener('change', renderList);
  $('btnReload').addEventListener('click', async () => {
    await Promise.all([loadPosts(), loadStatus(), refreshMeta()]);
    toast('已重新读盘');
  });

  // 编辑界面（整页）
  $('btnEvSave').addEventListener('click', () => editorSave());

  $('btnEvSync').addEventListener('click', () => setScrollSync(!state.scrollSync));

  $('btnEvReload').addEventListener('click', async () => {
    if (state.editor.key == null) return;
    if (state.editor.src === 'draft') {
      toast('草稿还没落盘，没有可重读的文件');
      return;
    }
    if (state.dirty && !confirm('重新读盘会丢掉当前未保存的改动，继续？')) return;
    state.dirty = false;
    await pickEditorItem('post', state.editor.key);
    toast('已从磁盘重读');
  });

  $('btnEvOpenSite').addEventListener('click', () => {
    if (state.editor.src === 'draft') {
      toast('草稿还没写进站点，先在「入库」里点写入', true);
      return;
    }
    if (state.current) openInSite(state.current.slug, true);
  });

  for (const id of ['edTitle', 'edDesc', 'edDate', 'edSeries', 'edSeriesOrder', 'edSlug']) {
    $(id).addEventListener('input', () => {
      markDirty();
      // 标题 / 摘要 直接决定预览头部和顶栏，改一个字就跟上
      if (id === 'edTitle' || id === 'edDesc') {
        renderEditorPreview();
        syncNav();
      }
    });
  }
  // 更新日期是自动盖章的（见 autoStampUpdated）。用户一动它，
  // 就说明这一篇要自己定日期，之后不再被自动逻辑覆盖 ——
  // 包括清空（= 这篇不标更新日期）
  for (const ev of ['input', 'change']) {
    $('edUpdated').addEventListener(ev, () => {
      state.updatedAuto = false;
      markDirty();
    });
  }
  TERMS.edCats.onChange(markDirty);
  TERMS.edTags.onChange(markDirty);
  $('edDraft').addEventListener('change', markDirty);

  // 来源切换、列表点击、搜索
  document.querySelectorAll('[data-ev-src]').forEach((b) =>
    b.addEventListener('click', () => switchEditorSource(b.dataset.evSrc)),
  );
  $('evSearch').addEventListener('input', renderEditorList);
  $('evList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ev-key]');
    if (!btn) return;
    const raw = btn.dataset.evKey;
    // 草稿的 key 是数字 id，文章的 key 是 slug 字符串
    pickEditorItem(state.editor.src, state.editor.src === 'draft' ? Number(raw) : raw);
  });

  // 入库（批量）
  const drop = $('drop');
  drop.addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', (e) => {
    handleFiles(e.target.files);
    e.target.value = ''; // 清掉才能把同一批文件再选一次
  });
  ['dragenter', 'dragover'].forEach((ev) =>
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.add('over');
    }),
  );
  ['dragleave', 'drop'].forEach((ev) =>
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.remove('over');
    }),
  );
  drop.addEventListener('drop', (e) => handleFiles(e.dataTransfer.files));

  $('gSlug').addEventListener('input', () => {
    updateSlugPreview();
    flushBatchForm();
    renderBatch();
  });
  // 改标题 / 摘要 / 日期时顺手同步回队列，左边那条的标题跟着变
  for (const id of ['gTitle', 'gDesc', 'gDate', 'gSeries', 'gSeriesOrder']) {
    $(id).addEventListener('input', () => {
      flushBatchForm();
      renderBatch();
      // 预览头部跟着标题 / 摘要实时变；只动这两个节点，正文和滚动位置都不碰
      if (id === 'gTitle' || id === 'gDesc') updatePreviewHead();
    });
  }
  TERMS.gCats.onChange(() => {
    flushBatchForm();
    renderBatch();
  });
  TERMS.gTags.onChange(() => {
    flushBatchForm();
    renderBatch();
  });
  $('gDraft').addEventListener('change', () => {
    flushBatchForm();
    renderBatch();
  });

  bindSourceEditor($('bodySource'), document.getElementById('modalIngest').querySelector('.md-tools'));
  bindSourceEditor($('edSource'), $('edTools'));

  // 窗口尺寸变了，右列可用高度跟着变
  window.addEventListener('resize', fitEditCol);

  $('btnIngest').addEventListener('click', () => runIngest(state.batch.filter((x) => x.status === 'ready')));
  $('btnIngestOne').addEventListener('click', () => {
    const it = currentBatchItem();
    if (it && it.status === 'ready') runIngest([it]);
  });
  $('btnClearBatch').addEventListener('click', () => {
    if (state.batch.length > 0 && !confirm('清空队列？已经写入的文章不受影响。')) return;
    resetIngest();
  });

  bindResizer($('resizerSide'), 'side');
  bindResizer($('resizerDrawer'), 'drawer');
  bindDrag();
  bindCtx();
  bindTheme();
  bindQuit();
  bindLifecycle();

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (closeCtx()) return; // 右键菜单开着时，Esc 先收菜单
      if (closeTopModal()) return;
      if (state.drawer) return closeDrawer();
      // 编辑界面按 Esc 退回文章墙；但光标在输入框里时不拦，
      // 打字时误触一下就被弹走太气人
      if (state.view === 'edit' && !isTyping()) return leaveEditor();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (state.view === 'edit') editorSave();
    }
  });

  window.addEventListener('beforeunload', (e) => {
    if (state.dirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

// ---------- 启动 ----------

(async function init() {
  applyLayout();
  // 分类 / 标签输入框要先建好，bind() 里会给它们挂「有改动」的回调
  for (const id of ['gCats', 'gTags', 'edCats', 'edTags']) mountTerms($(id));
  bind();
  $('btnEvSync').setAttribute('aria-pressed', String(state.scrollSync));
  await refreshMeta();
  await loadStatus();
  await loadPosts();
  await loadTrash();

  // 直接用地址进来：/#/edit/<文件名> 、/#/ingest 、/#/tags 、/#/categories
  const hash = decodeURIComponent(location.hash || '');
  if (hash.startsWith('#/edit/')) {
    await openEditor('post', hash.slice('#/edit/'.length));
  } else if (hash === '#/ingest') {
    openModal('ingest');
  } else if (hash === '#/tags' || hash === '#/categories' || hash === '#/trash') {
    openDrawer(hash.slice(2));
  }

  setInterval(loadStatus, 30000);
})();
