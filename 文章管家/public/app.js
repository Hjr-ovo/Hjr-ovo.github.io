// 文章管家 · 前端逻辑（原生 JS，无框架）
//
// 界面三条规矩（2026-10-31 按用户要求重做）：
//   1. 中间**始终**是全部文章的格子墙，切导航不会把它换走
//   2. 编辑（含入库）是整页界面，2026-11-17 起不再有悬浮窗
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

/**
 * 第二列当前的宽度。没单独拖过就按场景给缺省值 ——
 * 标签 / 分类那列跟左侧栏一样宽，编辑时那列要装文章标题，得宽一档。
 */
function drawerWidth() {
  if (layout.drawer) return layout.drawer;
  return state && state.view === 'edit' ? 240 : layout.side;
}

function applyLayout() {
  const root = document.documentElement.style;
  root.setProperty('--side-w', `${layout.side}px`);
  // 没单独调过时：标签 / 分类那列跟左侧栏一样宽（用户要求"新弹出的这一列和原左侧栏大小相同"），
  // 编辑时那列加宽到 240（文章标题比分类名长）
  root.setProperty('--drawer-w', `${drawerWidth()}px`);
}

/** 绑定一个拖动把手；双击复位 */
function bindResizer(el, key) {
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = key === 'side' ? layout.side : drawerWidth();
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
    // 抽屉复位成 0 = 回到「按场景走缺省值」（标签用左栏宽、编辑用 240），
    // 直接写死成 layout.side 会让编辑模式永远回不到 240
    layout[key] = key === 'side' ? 188 : 0;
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

// ---------- 同步 GitHub（2026-12-03）----------
//
// 两步：先推（拿回提交号），再拿号问构建结果。
// 轮询放在前端而不是服务端：管家关掉、页面刷新，都不会留一个孤儿请求在那儿转。

const SYNC_POLL_MS = 4000;
// 排队 + 构建一般一分钟内完事，超过 5 分钟基本是卡住了，没必要一直等
const SYNC_GIVE_UP_MS = 5 * 60 * 1000;

function setSyncState(text, kind, url) {
  const el = $('syncState');
  if (!text) {
    el.hidden = true;
    el.textContent = '';
    el.className = 'status sync-state';
    return;
  }
  el.hidden = false;
  el.className = 'status sync-state' + (kind ? ` ${kind}` : '');
  // 有链接就做成可点的：构建失败时直接点开看日志
  if (url) {
    el.innerHTML = `<a href="${esc(url)}" target="_blank" rel="noreferrer">${esc(text)}</a>`;
  } else {
    el.textContent = text;
  }
}

function pollBuild(sha, fallbackUrl) {
  const started = Date.now();
  return new Promise((resolve) => {
    const tick = async () => {
      if (Date.now() - started > SYNC_GIVE_UP_MS) {
        setSyncState('构建超时', 'bad', fallbackUrl);
        resolve();
        return;
      }
      try {
        const s = await api('/api/sync-status?sha=' + encodeURIComponent(sha));
        if (s.state === 'success') {
          setSyncState('已上线', 'ok');
          resolve();
          return;
        }
        if (s.state === 'failure' || s.state === 'cancelled') {
          setSyncState(s.state === 'cancelled' ? '构建取消' : '构建失败', 'bad', s.url);
          resolve();
          return;
        }
        if (s.state === 'unknown') {
          // 问不到（gh 没登录之类）。不空转，就报推过了，链接留着让人自己看
          setSyncState('已推送', '', fallbackUrl);
          resolve();
          return;
        }
      } catch {
        /* 网络抖一下就下一轮再问 */
      }
      setTimeout(tick, SYNC_POLL_MS);
    };
    tick();
  });
}

async function syncGitHub() {
  const btn = $('btnSync');
  if (btn.disabled) return;

  // 编辑器里没保存的内容不会进这次提交。先拦住，
  // 否则推上去的是旧版，而人以为推的是眼前这一版。
  if (state.dirty) {
    toast('有未保存的改动，先按 Ctrl+S', true);
    return;
  }

  btn.disabled = true;
  setSyncState('推送中…');
  try {
    const r = await api('/api/sync', { method: 'POST', body: JSON.stringify({}) });
    if (!r.pushed) {
      setSyncState('没有改动');
      setTimeout(() => setSyncState(''), 2500);
      return;
    }
    setSyncState('部署中…', '', r.url);
    await pollBuild(r.sha, r.url);
    await loadPosts();
  } catch (e) {
    setSyncState(e.code === 'NEED_PULL' ? '需要先拉取' : '推送失败', 'bad');
    toast(e.message || '推送失败', true);
  } finally {
    btn.disabled = false;
  }
}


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
  TERMS.edCats?.setOptions(state.meta.categories || []);
  TERMS.edTags?.setOptions(state.meta.tags || []);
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
    if (b) b.addEventListener('click', () => openEditor('draft'));
    return;
  }

  grid.innerHTML = list.map(cardHtml).join('');
}

// ---------- 第二列：标签 / 分类 / 编辑时的文章列表 ----------
//
// 2026-11-17：编辑界面的文章列表从「编辑器内部的一列」搬到这里，
// 和标签 / 分类共用同一个抽屉壳子 —— 一列、可拖宽、可收起。
// 抽屉里有两套内容（#drawerBody / #evDrawer），同一时刻只显示一套。

const DRAWER_EDITOR = 'editor';

function openDrawer(kind) {
  state.drawer = kind;

  const isEditor = kind === DRAWER_EDITOR;
  $('drawerBody').hidden = isEditor;
  $('evDrawer').hidden = !isEditor;
  $('drawer').hidden = false;
  $('resizerDrawer').hidden = false;
  // 宽度缺省值跟着场景走（编辑 240 / 标签 188），换抽屉要重算一次
  applyLayout();

  if (isEditor) {
    $('drawerTitle').textContent = '文章';
    renderEditorList();
    syncNav();
    return;
  }

  state.selected = null;
  $('drawerTitle').textContent = kind === 'trash' ? '回收箱' : KIND_CN[kind];
  // 换抽屉就把搜索条件清掉：从「标签」切到「分类」还留着上一个关键词只会让人困惑
  $('drawerSearch').value = '';
  $('drawerSearch').placeholder = kind === 'trash' ? '搜索回收箱' : `搜索${KIND_CN[kind]}`;

  // 「新建 / 改名 / 删除」全在右键菜单里（回收箱没有这套），这里不用管按钮
  // 宽度不用管：applyLayout 里没单独调过时按场景取缺省值 —— 别在这里把当时的宽度写死，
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
  if (!kind || kind === DRAWER_EDITOR) return; // 编辑那套由 renderEditorList 负责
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

// ---------- 编辑（整页界面，2026-11-17）----------
//
// 2026-11-17 按用户要求从悬浮窗拆成整页：左侧导航「编辑」进来。
// 能打开两类东西，共用同一块编辑区和同一套源码编辑器：
//   post   已发布文章 —— 保存走 PUT /api/posts/:slug，写回 site/src/content/posts/
//   draft  拖进来还没写盘的草稿 —— 改动直接进内存里的队列项，
//          点「写入全部」才真的落盘
// 拖进来的那个 .md 源文件自始至终一个字节都不动。

/** 进整页编辑界面。给了 key 就打开那一篇，没给就接着上次那篇。
 *  不给 src 就留在原来那一栏 —— 改草稿时切去文章墙看一眼再回来，
 *  不该被弹回「已发布」。草稿队列空了才退回已发布。 */
async function openEditor(src = null, key = null) {
  if (src == null && state.editor.src === 'draft' && state.batch.length === 0) src = 'post';
  enterEditorView(src);
  renderEditorList();

  if (key == null) {
    const kept = state.editor.key;
    const alive =
      kept != null &&
      (state.editor.src === 'draft' ? !!batchItem(kept) : state.posts.some((p) => p.slug === kept));
    key = alive ? kept : firstEditorKey();
  }
  if (key == null) return clearEditorPane();
  await pickEditorItem(state.editor.src, key);
}

function enterEditorView(src) {
  if (src) state.editor.src = src === 'draft' ? 'draft' : 'post';
  state.view = 'edit';
  syncEditorMode();
  $('mainCol').dataset.view = 'edit';
  $('editorView').hidden = false;
  // 列表在第二列的抽屉里（2026-11-17）：进来就把它带上，
  // 不再像以前那样把「已经开着的标签抽屉」关掉
  openDrawer(DRAWER_EDITOR);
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
  // 抽屉里装的是文章列表，回文章墙就没意义了；顺手收掉再按新场景算宽度
  if (state.drawer === DRAWER_EDITOR) closeDrawer();
  else applyLayout();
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
  syncEditorMode();
  renderDraftChecks(null);
  $('edPickSlug').innerHTML = '';
  $('edPickTitle').innerHTML = '';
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

  const p = it.plan || {};
  $('edPickSlug').innerHTML = (p.slugCandidates || [])
    .filter((x) => x !== f.slug)
    .map((x) => `<span class="chip click" data-slug="${esc(x)}">${esc(x)}</span>`)
    .join('');
  $('edPickTitle').innerHTML = (p.altTitles || [])
    .filter((x) => x.value !== f.title)
    .map((x) => `<span class="chip click" data-title="${esc(x.value)}">${esc(x.label)}</span>`)
    .join('');

  showEditorPane();
  syncEditorMode();
  renderDraftChecks(it);
  setEvState(
    it.status === 'analyzing'
      ? '正在分析…'
      : it.status === 'error'
        ? '这篇没分析成功，改完标题摘要也能写'
        : '改动直接进队列，点「写入」才落盘',
  );
  syncSourceStats();
  renderEditorPreview(true);
  renderEditorList();
  updateDraftButtons();
  syncNav();
}

function showEditorPane() {
  $('evEmpty').hidden = true;
  $('evFields').hidden = false;
}

/** 两个来源的按钮组不一样：
 *  已发布 —— 重新读盘 / 在站点打开 / 保存；
 *  草稿   —— 清空队列 / 写入这一篇 / 写入全部。
 *  同步滚动两边都要，留着不动。 */
function syncEditorMode() {
  const draft = state.editor.src === 'draft';
  $('btnEvReload').hidden = draft;
  $('btnEvOpenSite').hidden = draft;
  $('btnEvSave').hidden = draft;
  // 草稿还没发出去，没有「更新日期」这回事，这一格让给文件名
  $('edUpdatedField').hidden = draft;
  $('btnDraftClear').hidden = !draft;
  $('btnDraftOne').hidden = !draft;
  $('btnDraftAll').hidden = !draft;
  $('evDrop').classList.toggle('on', draft);
  if (!draft) updateDraftButtons();
}

function clearEditorPane() {
  state.current = null;
  state.dirty = false;
  state.editor = { src: state.editor.src, key: null, body: null };
  $('evFields').hidden = true;
  $('evEmpty').hidden = false;
  $('evSlug').textContent = '';
  renderDraftChecks(null);
  syncEditorMode();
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

/** 草稿改了就直接进队列：它本来就在内存里，没有「保存」这一步。
 *  标题 / 摘要 / 文件名会影响左列那一行，所以顺带重画列表。 */
function onDraftChange() {
  const it = flushEditorDraft();
  if (!it) return;
  it.rev = (it.rev || 0) + 1;
  state.dirty = false;
  $('evSlug').textContent = `${it.form.slug || '还没起名'}.md`;
  setEvState('改动直接进队列，点「写入」才落盘');
  renderEditorList();
  updateDraftButtons();
}

/** 从队列里拿掉一篇。正开着的那篇被拿掉就换下一篇，队列空了就清空右栏 */
async function removeDraft(id) {
  const idx = state.batch.findIndex((x) => x.id === id);
  if (idx < 0) return;
  const wasOpen = state.editor.key === id;
  state.batch.splice(idx, 1);
  const next = state.batch[Math.min(idx, state.batch.length - 1)];
  if (wasOpen) {
    state.dirty = false;
    await pickEditorItem('draft', next ? next.id : null);
  }
  renderEditorList();
  updateDraftButtons();
}

/** 整页编辑界面的源码改动：记账 + 延迟重画预览。
 *  每敲一键重排一次长文档会卡，160ms 攒一批。 */
function onEditorInput() {
  if (state.editor.key == null) return;
  state.editor.body = $('edSource').value;

  const it = draftItem();
  if (it) {
    // 草稿没有「保存」：正文直接进队列里那一份。列表只在「正文已改」
    // 这个标记第一次出现时重画，否则每敲一键都重建一遍左列，看着闪
    const first = typeof it.body !== 'string';
    it.body = state.editor.body;
    it.rev = (it.rev || 0) + 1;
    state.dirty = false;
    setEvState('改动直接进队列，点「写入」才落盘');
    if (first) renderEditorList();
  } else {
    markDirty();
  }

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

/** 草稿：只改内存里那一项，不碰磁盘。编辑时已经在实时回写了，
 *  这里主要给 Ctrl+S 一个着落 —— 点了就把最新值再按一遍、给个反馈。 */
function saveDraft() {
  const it = flushEditorDraft();
  if (!it) return;
  it.rev = (it.rev || 0) + 1;
  state.dirty = false;

  $('evSlug').textContent = `${it.form.slug || '还没起名'}.md`;
  setEvState('已存进队列，点「写入」才落盘');
  renderEditorList();
  updateDraftButtons();
  toast('草稿已存入队列');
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

/** 抽屉里的文章列表：来源标签 + 搜索 + 篇目 */
function renderEditorList() {
  const src = state.editor.src;
  const q = $('evSearch').value.trim().toLowerCase();
  $('evDraftCount').textContent = String(state.batch.length);
  document.querySelectorAll('[data-ev-src]').forEach((b) => {
    b.setAttribute('aria-current', String(b.dataset.evSrc === src));
  });

  const all = src === 'draft' ? state.batch : state.posts;
  let rows;
  if (src === 'draft') {
    const dupes = batchDupes();
    rows = state.batch
      .filter((it) => {
        if (!q) return true;
        return `${(it.form && it.form.title) || ''} ${it.filename}`.toLowerCase().includes(q);
      })
      .map((it) => ({
        key: String(it.id),
        name: (it.form && it.form.title) || it.filename,
        // 副标题按「最需要知道的事」排：状态 > 文件名 > 摘要。这列窄，后半截会被截掉
        sub:
          it.status === 'analyzing'
            ? '正在分析…'
            : it.status === 'error'
              ? '没分析成功'
              : it.status === 'done'
                ? '已写入'
                : [
                    typeof it.body === 'string' ? '正文已改' : '',
                    it.form.slug || '还没起名',
                    it.form.desc ? '有摘要' : '缺摘要',
                    dupes.has(it.form.slug) ? '同批重名' : '',
                  ]
                    .filter(Boolean)
                    .join(' · '),
        removable: true,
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

  // 只在搜索时报匹配数；平时留空 —— 界面上不写「怎么用」的说明
  $('evHint').textContent = q ? `匹配 ${rows.length} / ${all.length} 篇` : '';

  if (!rows.length) {
    $('evList').innerHTML = `<div class="ev-list-empty">${src === 'draft' ? '队列里还没有草稿' : '没有文章'}</div>`;
    return;
  }

  const cur = state.editor.key == null ? '' : String(state.editor.key);
  $('evList').innerHTML = rows
    .map((r) => {
      const body =
        `<button type="button" class="ev-open" data-ev-key="${esc(r.key)}"${r.key === cur ? ' aria-current="true"' : ''}>` +
        `<span class="nm">${esc(r.name)}</span><span class="sub">${esc(r.sub)}</span></button>`;
      // 草稿那栏每行给个 ×：拖错一篇不用清空整个队列
      const x = r.removable
        ? `<span class="ev-x" data-ev-remove="${esc(r.key)}" title="从队列移除">×</span>`
        : '';
      return `<div class="ev-item${r.key === cur ? ' on' : ''}">${body}${x}</div>`;
    })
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

// ---------- 入库草稿 ----------
//
// 2026-11-04 起一次可以拖多篇，2026-11-17 起整个入库流程并进「编辑」页：
//   拖 .md 进左列 → 入队分析 → 在右边改元数据和正文 → 「写入全部」落盘。
//   1. 队列在左列、详情在右边，切走再切回来不丢
//   2. 分析串行（一篇一篇来）：列表里「分析中」逐个变成「待写入」
//   3. 写入走 /api/ingest-batch，服务端逐篇写 —— 一篇不合格不影响其余
//
// 队列项状态：analyzing（分析中）→ ready（待写入）→ done（已写入）／ error（没成功）

let batchSeq = 0;

function renderChecks(box, checks) {
  const markOf = { error: '错误', warn: '注意', info: '说明', ok: '正常' };
  box.innerHTML = checks
    .map((c) => `<div class="check ${c.level}"><span class="mark">${markOf[c.level] || '·'}</span><span>${esc(c.text)}</span></div>`)
    .join('');
}

function batchItem(id) {
  return state.batch.find((x) => x.id === id) || null;
}

/** 编辑界面正打开的那篇草稿（没开草稿时是 null） */
function draftItem() {
  return state.editor.src === 'draft' ? batchItem(state.editor.key) : null;
}

/** 本批里出现两次以上的文件名。写的时候服务端会自动加 -2，列表里先提醒一句 */
function batchDupes() {
  const count = new Map();
  for (const it of state.batch) {
    if (it.status !== 'ready' || !it.form.slug) continue;
    count.set(it.form.slug, (count.get(it.form.slug) || 0) + 1);
  }
  return new Set([...count].filter(([, n]) => n > 1).map(([s]) => s));
}

/** 草稿的诊断项：状态问题排最前，然后是分析给出的检查 */
function draftChecks(it) {
  const list = [];
  if (it.status === 'error' && it.error) list.push({ level: 'error', text: it.error });
  if (it.status === 'analyzing') list.push({ level: 'info', text: '正在分析…' });
  if (typeof it.body === 'string') list.push({ level: 'info', text: '正文改过，检查结果仍按原文算' });
  for (const c of (it.plan && it.plan.checks) || []) list.push(c);
  return list;
}

/** 折叠条上的摘要：有错误 / 注意时把条数顶出来，平时只说多少项 */
function renderDraftChecks(it) {
  const wrap = $('edChecksBox');
  if (!it) {
    wrap.hidden = true;
    $('edChecks').innerHTML = '';
    return;
  }
  wrap.hidden = false;
  const list = draftChecks(it);
  const bad = list.filter((c) => c.level === 'error').length;
  const warn = list.filter((c) => c.level === 'warn').length;
  wrap.dataset.level = bad ? 'error' : warn ? 'warn' : 'ok';
  $('edChecksSum').textContent = bad
    ? `${bad} 个错误 · 共 ${list.length} 项`
    : warn
      ? `${warn} 条注意 · 共 ${list.length} 项`
      : `检查 ${list.length} 项`;
  renderChecks($('edChecks'), list);
}

/** 写入按钮与左列篇数：任何会影响「能不能写」的动作之后都要过一遍 */
function updateDraftButtons() {
  const ready = state.batch.filter((x) => x.status === 'ready');
  const cur = draftItem();
  $('evDraftCount').textContent = String(state.batch.length);
  $('btnDraftOne').disabled = !(cur && cur.status === 'ready');
  $('btnDraftAll').disabled = ready.length === 0;
  $('btnDraftAll').textContent = ready.length > 1 ? `写入全部（${ready.length} 篇）` : '写入站点';
}

/** 把右边表单和正文写回当前草稿。草稿只在内存里，改了就该立刻进队列，
 *  否则「切走再切回来」和「直接点写入」都会拿到旧的。 */
function flushEditorDraft() {
  const it = draftItem();
  if (!it) return null;
  if (it.status === 'done') return it; // 已写入的不再改，免得显示的和文件里的对不上
  it.form = {
    ...it.form,
    slug: $('edSlug').value.trim() || it.form.slug,
    title: $('edTitle').value.trim(),
    desc: $('edDesc').value.trim(),
    date: $('edDate').value,
    cats: TERMS.edCats.get(),
    tags: TERMS.edTags.get(),
    draft: $('edDraft').checked,
    series: $('edSeries').value.trim(),
    seriesOrder: $('edSeriesOrder').value === '' ? '' : Number($('edSeriesOrder').value),
  };
  // 只有真在源码栏里动过才把正文换成新的一份：
  // 打开草稿时会把它铺进编辑器，那不算改动，原样递 raw 才能逐字节不变
  const loaded = previewSource(it);
  if (typeof state.editor.body === 'string' && state.editor.body !== loaded) {
    it.body = state.editor.body;
  }
  return it;
}

/** 队列里还有没写进站点的东西，离开 / 关页之前提醒一句 —— 拖进来的原文不落盘，一关就没了 */
function pendingDrafts() {
  return state.batch.filter((x) => x.status === 'ready' || x.status === 'analyzing').length;
}

function clearDrafts() {
  state.batch = [];
  state.editor.body = null;
  state.editor.key = state.editor.src === 'draft' ? null : state.editor.key;
  $('fileInput').value = '';
  if (state.editor.src === 'draft') {
    renderEditorList();
    clearEditorPane();
  }
  updateDraftButtons();
}

// ---- 正文预览（2026-11-13）----
// 导入时把 md 渲染成排版，确认标题层级 / 表格 / 代码块 / 图片没乱。
// 渲染放在浏览器里做：marked 是 public/vendor/ 下的静态 UMD 文件，
// 不进 package.json，切篇也不用再跑一趟服务端。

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

/** 源码框。整页编辑界面是唯一入口。 */
function srcBox() {
  return $('edSource');
}

/** 源码栏右下角的字数行，跟正文长度实时对得上 —— 改完一眼知道删多了还是写长了 */
function syncSourceStats() {
  const text = srcBox().value;
  const box = $('edStats');
  if (!text.trim()) {
    box.textContent = '';
    return;
  }
  const chars = text.replace(/\s/g, '').length;
  box.textContent = `${chars} 字 · ${text.split('\n').length} 行`;
}

// ---- 源码编辑器（2026-11-17）----
// 「原文」这一栏是真能改的：工具条包记号、Tab 缩进、回车续列表。
// 改完不直接重排预览 —— 每敲一键重排一次，长文档会卡，160ms 攒一下够了。
let sourceTimer = 0;

/** 源码改动统一从这里过：记账 + 字数 + 延迟重画预览 */
function onSourceInput() {
  syncSourceStats();
  onEditorInput();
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

/** 给源码框挂上工具条 / Tab / 续列表 / 快捷键。
 *  只有一个框（#edSource），已发布和入库草稿共用这一套。 */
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

  bindScrollSync(el, $('edPreview'));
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
  // 正在改一篇已发布文章时拖文件会切到草稿栏，先把没保存的改动问清楚
  if (state.view === 'edit' && state.editor.src === 'post' && state.dirty) {
    if (!confirm('当前这篇还没保存，导入后会切到草稿栏。继续？')) return;
    state.dirty = false; // 已经确认过了，别再让 pickEditorItem 拦一次
  }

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

  // 拖进来就直接落到「入库草稿」这一栏，第一篇自动打开
  enterEditorView('draft');
  renderEditorList();
  updateDraftButtons();
  await pickEditorItem('draft', added[0].id);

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
    renderEditorList();
    updateDraftButtons();
    // 正在看的就是这一篇，而且没在动手改：把分析结果铺上去
    if (item.id === state.editor.key && !state.dirty && document.activeElement !== $('edSource')) {
      loadEditorDraft(item.id);
    }
  }
}

/**
 * 写入一批。传入的每一项都得是 status === 'ready' 的。
 * 服务端逐篇写、失败不中断，所以这里按顺序把结果贴回队列项。
 */
async function ingestDrafts(items) {
  if (!items.length) return;
  flushEditorDraft();

  // 本地先挡一遍：这几样不合格，服务端只会笼统退回一个错，不如直接跳到那一篇
  for (const it of items) {
    const f = it.form;
    const jump = () => pickEditorItem('draft', it.id);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(f.slug)) {
      await jump();
      toast(`「${it.filename}」的文件名只能用英文小写、数字、短横线`, true);
      $('edSlug').focus();
      return;
    }
    if (!String(f.desc || '').trim()) {
      await jump();
      toast('摘要不能空着（会显示在列表和搜索结果里）', true);
      $('edDesc').focus();
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) {
      await jump();
      toast('发布日期要填完整（YYYY-MM-DD）', true);
      $('edDate').focus();
      return;
    }
    // 源码栏可能被整篇删空，空正文照样能写进去，但那篇发出来就是白页
    const bodyText = typeof it.body === 'string' ? it.body : stripFm(it.raw);
    if (!bodyText.trim()) {
      await jump();
      toast(`「${it.filename}」的正文是空的`, true);
      $('edSource').focus();
      return;
    }
  }

  $('btnDraftAll').disabled = true;
  $('btnDraftOne').disabled = true;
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

    await Promise.all([refreshMeta(), loadPosts()]);

    // 写完的不再留在队列里：它们已经是「已发布」那一栏的文章了
    const doneIds = new Set(items.filter((it) => it.status === 'done').map((it) => it.id));
    state.batch = state.batch.filter((it) => !doneIds.has(it.id));
    state.dirty = false;

    if (bad === 0) {
      const firstSlug = (res.results || []).find((r) => r.ok && r.slug)?.slug;
      if (state.batch.length === 0 && firstSlug) {
        // 全写完了：直接站到「已发布」看刚写进去那篇，别让人对着空队列发呆
        toast(ok > 1 ? `已写入 ${ok} 篇，源文件请留在 Obsidian` : '已写入，源文件请留在 Obsidian，以后改站点这一份');
        await openEditor('post', firstSlug);
        return;
      }
      await pickEditorItem('draft', state.batch.length ? state.batch[0].id : null);
      toast(ok > 1 ? `已写入 ${ok} 篇，源文件请留在 Obsidian` : '已写入，源文件请留在 Obsidian，以后改站点这一份');
    } else {
      const firstBad = state.batch.find((it) => it.status === 'error');
      await pickEditorItem('draft', firstBad ? firstBad.id : null);
      toast(`${ok} 篇写入成功，${bad} 篇没成功（左边标红了）`, true);
    }
    renderEditorList();
    updateDraftButtons();
  } catch (err) {
    toast(err.message, true);
  } finally {
    updateDraftButtons();
  }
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
        // 已经在编辑界面：再点一下是把那一列收起来 / 放出来，不是重开一遍
        if (state.view === 'edit') {
          if (state.drawer === DRAWER_EDITOR) return closeDrawer();
          return openDrawer(DRAWER_EDITOR);
        }
        return openEditor();
      }
      // 从编辑界面切走时先问一句，有改动别默默丢掉
      if (!leaveEditor()) return;
      if (k === 'posts') return closeDrawer();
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
  // 「导入 .md」：进编辑界面站到草稿栏，顺手把选文件的窗开起来
  $('btnOpenIngest').addEventListener('click', () => {
    openEditor('draft');
    $('fileInput').click();
  });

  document.addEventListener('click', (e) => {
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

    const slugPick = e.target.closest('[data-slug]');
    if (slugPick) {
      $('edSlug').value = slugPick.dataset.slug;
      onDraftChange();
    }

    const titlePick = e.target.closest('[data-title]');
    if (titlePick) {
      $('edTitle').value = titlePick.dataset.title;
      onDraftChange();
    }
  });

  // 工具栏
  $('search').addEventListener('input', renderList);
  $('sortBy').addEventListener('change', renderList);
  $('btnReload').addEventListener('click', async () => {
    await Promise.all([loadPosts(), loadStatus(), refreshMeta()]);
    toast('已重新读盘');
  });

  // 顶栏：提交文章改动 → 推送 → 等构建
  $('btnSync').addEventListener('click', syncGitHub);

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
      toast('草稿还没写进站点，先点「写入」', true);
      return;
    }
    if (state.current) openInSite(state.current.slug, true);
  });

  for (const id of ['edTitle', 'edDesc', 'edDate', 'edSeries', 'edSeriesOrder', 'edSlug']) {
    $(id).addEventListener('input', () => {
      // 标题 / 摘要 直接决定预览头部和顶栏，改一个字就跟上
      if (id === 'edTitle' || id === 'edDesc') {
        renderEditorPreview();
        syncNav();
      }
      // 草稿没有「保存」这一步：改了就直接进队列（只在内存里）
      if (state.editor.src === 'draft') return onDraftChange();
      markDirty();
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
  const onMetaChange = () => (state.editor.src === 'draft' ? onDraftChange() : markDirty());
  TERMS.edCats.onChange(onMetaChange);
  TERMS.edTags.onChange(onMetaChange);
  $('edDraft').addEventListener('change', onMetaChange);

  // 来源切换、列表点击、搜索
  document.querySelectorAll('[data-ev-src]').forEach((b) =>
    b.addEventListener('click', () => switchEditorSource(b.dataset.evSrc)),
  );
  $('evSearch').addEventListener('input', renderEditorList);
  $('evList').addEventListener('click', (e) => {
    // × 要先判：它在行里面，不先判会连带把那一篇打开
    const rm = e.target.closest('[data-ev-remove]');
    if (rm) return removeDraft(Number(rm.dataset.evRemove));
    const btn = e.target.closest('[data-ev-key]');
    if (!btn) return;
    const raw = btn.dataset.evKey;
    // 草稿的 key 是数字 id，文章的 key 是 slug 字符串
    pickEditorItem(state.editor.src, state.editor.src === 'draft' ? Number(raw) : raw);
  });

  // 拖 .md：编辑界面下整屏都能接（列表在抽屉里、编辑器在主区，两边都要收），
  // 松手就入队。用 document 是因为抽屉不在 #editorView 里面了。
  // 只认带 Files 的拖拽 —— 文章卡片、标签行是拖文本的，不能一并拦下。
  const isFileDrag = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');

  for (const ev of ['dragenter', 'dragover']) {
    document.addEventListener(ev, (e) => {
      if (state.view !== 'edit' || !isFileDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      $('evDrop').classList.add('over');
    });
  }
  document.addEventListener('dragleave', (e) => {
    // 离开窗口时 relatedTarget 才是 null；掠过子元素不算离开
    if (!e.relatedTarget) $('evDrop').classList.remove('over');
  });
  document.addEventListener('drop', (e) => {
    if (state.view !== 'edit' || !isFileDrag(e)) return;
    e.preventDefault();
    $('evDrop').classList.remove('over');
    handleFiles(e.dataTransfer.files);
  });
  $('evDrop').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', (e) => {
    handleFiles(e.target.files);
    e.target.value = ''; // 清掉才能把同一批文件再选一次
  });

  bindSourceEditor($('edSource'), $('edTools'));

  // 写入：一次一篇或全部待写的
  $('btnDraftAll').addEventListener('click', () =>
    ingestDrafts(state.batch.filter((x) => x.status === 'ready')),
  );
  $('btnDraftOne').addEventListener('click', () => {
    const it = draftItem();
    if (it && it.status === 'ready') ingestDrafts([it]);
  });
  $('btnDraftClear').addEventListener('click', () => {
    if (state.batch.length > 0 && !confirm('清空队列？已经写入的文章不受影响。')) return;
    clearDrafts();
    toast('队列已清空');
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
    // 没保存的改动、还没写进站点的草稿，关页都留不住
    if (state.dirty || pendingDrafts() > 0) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

// ---------- 启动 ----------

(async function init() {
  applyLayout();
  // 分类 / 标签输入框要先建好，bind() 里会给它们挂「有改动」的回调
  for (const id of ['edCats', 'edTags']) mountTerms($(id));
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
  } else if (hash === '#/ingest' || hash === '#/drafts') {
    await openEditor('draft');
  } else if (hash === '#/tags' || hash === '#/categories' || hash === '#/trash') {
    openDrawer(hash.slice(2));
  }

  setInterval(loadStatus, 30000);
})();
