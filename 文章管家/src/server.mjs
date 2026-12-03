// 文章管家的本地服务（零依赖，只用 Node 内置模块）
//
// 只监听 127.0.0.1，只给自己用。不做登录 —— 它就是一个「能点按钮的文件编辑器」。
// 用 IP 而不是 localhost：Windows 上 localhost 可能先解析成 ::1，
// 而这里监听的是 IPv4，会连不上（BUG-007 踩过）。

import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec, execSync } from 'node:child_process';

import { listPosts, readPost, savePost, updateTerms, taxonomy, createTerm, renameTerm, deleteTerm, setCategoryDesc, moveToTrash, listTrash, restoreTrash, purgeTrash } from './posts.mjs';
import { analyze, writePost, existingCategories } from './ingest.mjs';
import { translateTitles } from './translate.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 5678);
const BLOG_URL = 'http://localhost:4321';
const PREVIEW_BAT = path.resolve(__dirname, '../../预览.bat');
const REPO_ROOT = path.resolve(__dirname, '../..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// ---------- 小工具 ----------

function json(res, status, payload) {
  const text = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('内容太大了'), { code: 'TOO_LARGE' }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('请求内容不是合法 JSON'), { code: 'BAD_JSON' }));
      }
    });
    req.on('error', reject);
  });
}

/** 探测站点 dev 是否在跑 */
function probeDev() {
  return new Promise((resolve) => {
    const req = http.get(BLOG_URL + '/', { timeout: 1500 }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

// ---------- 收摊 ----------
//
// 2026-11-06：管家和博客预览都不再占窗口，于是「关掉窗口」这个停止动作消失了。
// 现在有三条收尾路径，都走 shutdown()：页面上的「退出」按钮、关掉浏览器标签、
// 以及（启动器那边）进程被直接结束。
//
// 博客预览是启动脚本用隐藏方式拉起来的，属于「这次打开带起来的东西」，
// 管家收摊时一起关掉，不然会留一个谁也看不见的 node 常驻。
// 按端口找而不是记 PID：npm.cmd → cmd → node 中间隔了两层，记下来的 PID 是壳，
// 壳死了子进程还活着。4321 上只会有一个 astro dev（启动前查过）。

// 刷新页面也会触发卸载事件，所以退出要留出几秒让人撤回
const EXIT_GRACE = 5000;
let exitTimer = null;

function scheduleExit() {
  if (exitTimer) return;
  exitTimer = setTimeout(() => shutdown(0), EXIT_GRACE);
  // 定时器不该拖住进程退出
  if (typeof exitTimer.unref === 'function') exitTimer.unref();
}

function cancelExit() {
  if (!exitTimer) return;
  clearTimeout(exitTimer);
  exitTimer = null;
}

function stopDev() {
  let out = '';
  try {
    out = execSync('netstat -ano -p TCP', { encoding: 'utf8', windowsHide: true });
  } catch {
    return;
  }
  const pids = new Set();
  for (const line of out.split(/\r?\n/)) {
    if (!/LISTENING/i.test(line) || !/:4321\s/.test(line)) continue;
    const pid = line.trim().split(/\s+/).pop();
    if (pid && pid !== '0') pids.add(pid);
  }
  for (const pid of pids) {
    try {
      // /T 连子进程一起杀：只杀监听的那个，npm 起的中间层还留着
      execSync(`taskkill /T /F /PID ${pid}`, { stdio: 'ignore', windowsHide: true });
    } catch {
      /* 已经没了 */
    }
  }
}

function shutdown(code = 0) {
  cancelExit();
  stopDev();
  process.exit(code);
}

// ---------- 同步 GitHub（2026-12-03）----------
//
// 为什么是手动一步、不是保存就推：push 是**对外**动作，一保存就把内容发到公网，
// 写错的句子没有反悔的余地。所以留成一个明确的按钮。
//
// 为什么拆成两个接口：GitHub Pages 构建实测 41~47 秒，把一个长轮询塞进同一个
// 请求里，中途刷新页面就全丢了。这里只做「提交 + 推送」并立刻返回提交号，
// 构建状态由前端拿着号来问（见 handleSyncStatus）。

// 只提交这两处：文章本体，加上改文件名时管家里维护的重定向表。
// 不写 `git add -A`：管家目录、文档目录平时也有未提交的改动，
// 手点一下就把一堆跟文章无关的东西推上去，事后很难解释。
const SYNC_PATHS = ['site/src/content/posts', 'site/src/data/redirects.json'];
const SYNC_BRANCH = 'main';

// 同时点两次会打出两个提交，第二个还会撞成 non-fast-forward
let syncBusy = false;

/**
 * 跑一条 git / gh 命令。失败不抛异常，返回 { ok, code, out, err } ——
 * 这几种失败各有各的话要说，统一抛出去反而把 stderr 丢了。
 */
function run(cmd, opts = {}) {
  return new Promise((resolve) => {
    exec(
      cmd,
      {
        cwd: REPO_ROOT,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        timeout: 120000,
        // 少了这两个变量，git 碰到要凭据的情况会挂在那儿等输入，
        // 而管家没有终端可以打字 —— 按钮就那么一直转。
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
        ...opts,
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err ? (err.code ?? 1) : 0,
          out: String(stdout || '').trim(),
          err: String(stderr || '').trim(),
        });
      }
    );
  });
}

/** origin 的 owner/repo，用来拼 Actions 地址；仓库改名也不用改代码 */
async function repoSlug() {
  const r = await run('git remote get-url origin');
  const m = r.out.match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/);
  return m ? `${m[1]}/${m[2]}` : '';
}

async function handleSync(note) {
  if (syncBusy) return { status: 409, payload: { error: '正在同步，稍等' } };
  syncBusy = true;
  try {
    return await doSync(note);
  } finally {
    syncBusy = false;
  }
}

async function doSync(note) {
  const paths = SYNC_PATHS.join(' ');

  const changed = await run(`git -c core.quotepath=false status --porcelain -- ${paths}`);
  if (!changed.ok) {
    return { status: 500, payload: { error: '读不到仓库状态', detail: changed.err } };
  }
  if (!changed.out) {
    return { status: 200, payload: { pushed: false, reason: 'nothing', files: [] } };
  }
  // porcelain 每行固定前两列是状态码、第三列是空格
  const files = changed.out.split('\n').map((l) => l.slice(3)).filter(Boolean);

  const added = await run(`git add -A -- ${paths}`);
  if (!added.ok) return { status: 500, payload: { error: '暂存失败', detail: added.err } };

  // 提交信息走临时文件：cmd.exe 传参的编码在中文上不可靠，
  // 直接 -m "中文" 可能落进仓库变成乱码。
  const msgFile = path.join(os.tmpdir(), `mgr-sync-${Date.now()}.txt`);
  const body = String(note || '').trim();
  const text = body ? `content: 更新文章\n\n${body}\n` : 'content: 更新文章\n';
  await fs.writeFile(msgFile, text, 'utf8');
  let commit;
  try {
    commit = await run(`git commit -F "${msgFile}"`);
  } finally {
    await fs.unlink(msgFile).catch(() => {});
  }
  if (!commit.ok) {
    return { status: 500, payload: { error: '提交失败', detail: commit.err || commit.out } };
  }

  const sha = (await run('git rev-parse HEAD')).out;
  const short = (await run('git rev-parse --short HEAD')).out;

  let push = await run(`git push origin ${SYNC_BRANCH}`);
  if (!push.ok) {
    const blob = `${push.out}\n${push.err}`.trim();
    // 远程有新提交时 push 会被拒。这里**不自动 pull --rebase** 兜底：
    // 工作区可能还压着别的未提交改动，自动 rebase 容易把仓库留在半截状态，
    // 那种情况让人（或我）看一眼再处理更安全。
    const rejected = /rejected|non-fast-forward|fetch first|\[remote rejected\]/i.test(blob);
    return {
      status: 500,
      payload: {
        error: rejected ? '远程有新的提交，需要先拉取' : '推送失败',
        code: rejected ? 'NEED_PULL' : 'PUSH_FAILED',
        detail: blob,
        // 提交已经在本地了，别让人以为白点了一次
        committed: true,
        sha,
        short,
      },
    };
  }

  // 远程引用要自己对齐，否则 git status 会一直假报「领先 1 个提交」
  await run('git update-ref refs/remotes/origin/main HEAD');

  const slug = await repoSlug();
  return {
    status: 200,
    payload: {
      pushed: true,
      sha,
      short,
      files,
      url: slug ? `https://github.com/${slug}/actions` : '',
    },
  };
}

async function handleSyncStatus(sha) {
  if (!/^[0-9a-f]{40}$/i.test(sha)) {
    return { status: 400, payload: { error: '提交号不对' } };
  }

  const r = await run(
    `gh run list --branch ${SYNC_BRANCH} --limit 15 --json databaseId,headSha,status,conclusion,url`
  );
  // gh 没装 / 没登录，不算出错：只是这条路上问不到，前端按「等不到」处理
  if (!r.ok) return { status: 200, payload: { state: 'unknown', detail: r.err } };

  let runs = [];
  try {
    runs = JSON.parse(r.out);
  } catch {
    return { status: 200, payload: { state: 'unknown' } };
  }

  const hit = Array.isArray(runs) ? runs.find((x) => x.headSha === sha) : null;
  // Actions 收到 push 到真正建出 run 有十几秒延迟，没找到就是还在排队
  if (!hit) return { status: 200, payload: { state: 'waiting' } };
  if (hit.status !== 'completed') {
    return { status: 200, payload: { state: 'running', url: hit.url } };
  }

  const map = { success: 'success', failure: 'failure', cancelled: 'cancelled', skipped: 'skipped' };
  return {
    status: 200,
    payload: {
      state: map[hit.conclusion] || 'failure',
      conclusion: hit.conclusion,
      runId: hit.databaseId,
      url: hit.url,
    },
  };
}

// ---------- 路由 ----------

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', 'posts', slug?]

  if (req.method === 'GET' && url.pathname === '/api/status') {
    const [dev, tx] = await Promise.all([probeDev(), taxonomy()]);
    return json(res, 200, { dev, blogUrl: BLOG_URL, today: tx.today, postsDir: (await import('./posts.mjs')).POSTS_DIR });
  }

  // 退出管家（2026-11-06）。
  // 窗口藏起来之后就没有「关掉这个窗口」这个动作了，页面右上角要留一个出口，
  // 否则只剩任务管理器一条路。先回包再退出，不然浏览器会看到连接被掐断。
  if (req.method === 'POST' && url.pathname === '/api/quit') {
    json(res, 200, { ok: true });
    setTimeout(() => shutdown(0), 200);
    return;
  }

  // 关掉浏览器就停（2026-11-06）。页面卸载时 sendBeacon 一枪，这里不立刻退，
  // 先挂一个几秒的定时器 —— 刷新也会触发卸载，新页面加载时会调 /api/alive 把它撤掉。
  // 没撤掉就说明标签是真关了，到点收摊。
  if (req.method === 'POST' && url.pathname === '/api/bye') {
    json(res, 200, { ok: true });
    scheduleExit();
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/alive') {
    cancelExit();
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/posts') {
    const data = await listPosts();
    return json(res, 200, data);
  }

  if (req.method === 'GET' && url.pathname === '/api/taxonomy') {
    return json(res, 200, await taxonomy());
  }

  // 分类 / 标签的增删改（drawer 里的「新建 / 重命名 / 删除」）
  // action=desc 是分类简介，落在博客仓库的 site/src/data/categories.ts
  if (req.method === 'POST' && url.pathname === '/api/taxonomy') {
    const body = await readBody(req);
    try {
      let result;
      if (body.action === 'create') result = await createTerm(body.kind, body.name);
      else if (body.action === 'rename') result = await renameTerm(body.kind, body.oldName, body.newName);
      else if (body.action === 'delete') result = await deleteTerm(body.kind, body.name);
      else if (body.action === 'desc') result = await setCategoryDesc(body.name, body.desc);
      else return json(res, 400, { error: '未知操作', code: 'INVALID' });
      return json(res, 200, result);
    } catch (err) {
      const status = err.code === 'EXISTS' ? 409 : err.code === 'NOT_FOUND' ? 404 : err.code === 'INVALID' ? 422 : 500;
      return json(res, status, { error: err.message, code: err.code });
    }
  }

  if (parts[0] === 'api' && parts[1] === 'posts' && parts.length === 3) {
    const slug = decodeURIComponent(parts[2]);

    if (req.method === 'GET') {
      try {
        const post = await readPost(slug);
        return json(res, 200, post);
      } catch (err) {
        return json(res, err.code === 'NOT_FOUND' ? 404 : 500, { error: err.message, code: err.code });
      }
    }

    if (req.method === 'PUT' || req.method === 'POST') {
      const body = await readBody(req);
      try {
        const result = await savePost(slug, body);
        return json(res, 200, result);
      } catch (err) {
        const status = err.code === 'NOT_FOUND' ? 404 : err.code === 'CONFLICT' ? 409 : err.code === 'INVALID' ? 422 : 500;
        return json(res, status, { error: err.message, code: err.code, problems: err.problems });
      }
    }
  }

  // 拖拽：给某篇加 / 删一个标签或分类
  if (parts[0] === 'api' && parts[1] === 'posts' && parts[3] === 'terms' && parts.length === 4) {
    if (req.method !== 'POST') return json(res, 405, { error: '不支持的方法' });
    const slug = decodeURIComponent(parts[2]);
    const body = await readBody(req);
    try {
      const result = await updateTerms(slug, body.kind, body.name, body.action || 'add');
      return json(res, 200, result);
    } catch (err) {
      const status = err.code === 'NOT_FOUND' ? 404 : err.code === 'INVALID' ? 422 : 500;
      return json(res, status, { error: err.message, code: err.code });
    }
  }

  // 删除第一步：文章 → 回收箱（站上立刻消失，可恢复）
  if (parts[0] === 'api' && parts[1] === 'posts' && parts[3] === 'trash' && parts.length === 4) {
    if (req.method !== 'POST') return json(res, 405, { error: '不支持的方法' });
    const slug = decodeURIComponent(parts[2]);
    try {
      return json(res, 200, await moveToTrash(slug));
    } catch (err) {
      const status = err.code === 'NOT_FOUND' ? 404 : 500;
      return json(res, status, { error: err.message, code: err.code });
    }
  }

  // 回收箱列表
  if (req.method === 'GET' && url.pathname === '/api/trash') {
    return json(res, 200, await listTrash());
  }

  // 回收箱：恢复 / 彻底删除
  if (parts[0] === 'api' && parts[1] === 'trash' && parts.length >= 3) {
    const slug = decodeURIComponent(parts[2]);

    if (parts[3] === 'restore' && parts.length === 4) {
      if (req.method !== 'POST') return json(res, 405, { error: '不支持的方法' });
      try {
        return json(res, 200, await restoreTrash(slug));
      } catch (err) {
        return json(res, err.code === 'NOT_FOUND' ? 404 : 500, { error: err.message, code: err.code });
      }
    }

    if (parts.length === 3) {
      if (req.method !== 'DELETE') return json(res, 405, { error: '不支持的方法' });
      try {
        return json(res, 200, await purgeTrash(slug));
      } catch (err) {
        const status = err.code === 'NOT_FOUND' ? 404 : 500;
        return json(res, status, { error: err.message, code: err.code });
      }
    }
  }

  // 入库：批量预翻译文件名
  // 前端是一篇一篇分析的，而模型每次加载要 1.3 秒 —— 六篇就是六次。
  // 这里先把整批标题一次翻完写进缓存，后面每篇 analyze 都直接命中。
  if (req.method === 'POST' && url.pathname === '/api/prewarm-slugs') {
    const body = await readBody(req);
    const titles = Array.isArray(body.titles)
      ? body.titles.filter((t) => typeof t === 'string' && t.trim())
      : [];
    if (titles.length > 0) await translateTitles(titles);
    return json(res, 200, { ok: true, count: titles.length });
  }

  // 入库：先诊断
  if (req.method === 'POST' && url.pathname === '/api/analyze') {
    const body = await readBody(req);
    if (typeof body.raw !== 'string') return json(res, 400, { error: '缺少文件内容' });
    const result = await analyze(body.raw, {
      filename: body.filename,
      existingCategories: await existingCategories(),
      // 同一批入库还没落盘的名字：批量拖进来时，磁盘上查不到重名，
      // 不带上这份名单六篇会拿到同一个文件名
      reserved: Array.isArray(body.reserved)
        ? body.reserved.filter((s) => typeof s === 'string' && s !== '')
        : [],
    });
    return json(res, 200, result);
  }

  // 入库：真的写
  if (req.method === 'POST' && url.pathname === '/api/ingest') {
    const body = await readBody(req);
    try {
      const result = await writePost(body);
      return json(res, 200, result);
    } catch (err) {
      const status = err.code === 'EXISTS' || err.code === 'BAD_SLUG' || err.code === 'INVALID' ? 422 : 500;
      return json(res, status, { error: err.message, code: err.code });
    }
  }

  // 批量入库：一次提交多篇，**逐篇写、互不牵连**
  // 某篇写失败（摘要空、文件名非法…）只把这笔记成失败，后面照写 ——
  // 否则十篇里有一篇不对，用户得从头再来一遍。
  // 上限 50 篇：一次拖进整个文件夹的情况得有个刹车，正常写文章用不到这么多。
  if (req.method === 'POST' && url.pathname === '/api/ingest-batch') {
    const body = await readBody(req, 32 * 1024 * 1024);
    const items = Array.isArray(body.items) ? body.items.slice(0, 50) : [];
    if (items.length === 0) return json(res, 400, { error: '没有要写入的内容' });

    const results = [];
    for (const item of items) {
      try {
        results.push({ ok: true, ...(await writePost(item)) });
      } catch (err) {
        results.push({ ok: false, error: err.message || String(err), code: err.code });
      }
    }
    return json(res, 200, { results, total: items.length });
  }

  // 打开预览：交给根目录 预览.bat，不自己起进程（避免和 bat 抢端口）
  if (req.method === 'POST' && url.pathname === '/api/open-dev') {
    exec(`start "" "${PREVIEW_BAT}"`, { windowsHide: true }, () => {});
    return json(res, 200, { launched: true });
  }

  // 同步 GitHub 第一步：提交 + 推送，立刻返回提交号
  if (req.method === 'POST' && url.pathname === '/api/sync') {
    const body = await readBody(req);
    const r = await handleSync(body.note);
    return json(res, r.status, r.payload);
  }

  // 同步 GitHub 第二步：拿上一步的提交号问构建结果
  if (req.method === 'GET' && url.pathname === '/api/sync-status') {
    const r = await handleSyncStatus(url.searchParams.get('sha') || '');
    return json(res, r.status, r.payload);
  }

  return json(res, 404, { error: '没有这个接口' });
}

async function serveStatic(res, pathname) {
  const clean = path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = path.join(PUBLIC_DIR, clean === '/' ? 'index.html' : clean);

  // 防目录穿越
  if (!file.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('forbidden');
  }

  try {
    const stat = await fs.stat(file);
    if (stat.isDirectory()) file = path.join(file, 'index.html');
    const buf = await fs.readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(buf);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET') return json(res, 405, { error: '不支持的方法' });
    return await serveStatic(res, url.pathname);
  } catch (err) {
    json(res, 500, { error: err.message || String(err), code: err.code });
  }
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  文章管家已启动');
  console.log(`  地址：http://${HOST}:${PORT}/`);
  // 窗口现在是隐藏的（启动器见根目录 launch-hidden.vbs），
  // 所以别再提示「关掉窗口」—— 停靠关浏览器标签，或者点页面右上角的「退出」。
  console.log('  停止：关掉浏览器标签，或点页面右上角的「退出」。');
  console.log('');

  // 端口真的就绪之后才开浏览器（bat 里设 OPEN_BROWSER=1）。
  // 反过来先开浏览器的话，会看到「无法连接」，还得手动刷新。
  if (process.env.OPEN_BROWSER === '1') {
    exec(`start "" "http://${HOST}:${PORT}/"`, { windowsHide: true }, () => {});
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    // 管家已经在别处开着（多半就是上一次双击没关）。
    // 窗口藏起来之后没人能看见这段文字，报错弹窗只会让人以为坏了 ——
    // 直接把已有的那个页面调出来，然后以 0 退出，启动器那边就不弹提示了。
    console.error(`\n  端口 ${PORT} 已被占用，应该已经开着一个了。`);
    console.error(`  已帮你打开 http://${HOST}:${PORT}/\n`);
    exec(`start "" "http://${HOST}:${PORT}/"`, { windowsHide: true }, () => {});
    process.exit(0);
  }
  console.error('\n  启动失败：', err.message, '\n');
  process.exit(1);
});

// 可见模式（cmd /c 文章管家.bat --run）里 Ctrl+C 也要把博客预览一起收掉，
// 否则那个隐藏的 dev 会留在后台没人管。
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => shutdown(0));
}
