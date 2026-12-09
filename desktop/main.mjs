/**
 * main.mjs — TPMS Explorer Electron 主进程（M3 桌面壳 + Antigravity 返工）
 *
 * 安全红线（验收一票否决）：
 *  - webPreferences: contextIsolation:true / nodeIntegration:false / sandbox:true
 *  - 仅 preload 白名单 IPC；所有路径规范化 + 越界校验
 *  - 子进程一律 execFile/spawn 传参数组，shell:false，严禁字符串拼接
 *  - 退出时关闭 HTTP 服务并清理 cae-daemon / CLI 子进程
 */
import { app, BrowserWindow, Menu, dialog, ipcMain, shell, screen } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

/** 允许读写根：仓库根 + 用户临时目录 + 用户主目录（对话框选择后的工程目录动态加入） */
const allowedRoots = new Set([
  path.resolve(REPO_ROOT),
  path.resolve(os.tmpdir()),
  path.resolve(os.homedir()),
]);

let mainWindow = null;
let projectPath = null;
let projectDirty = false;
let closeAfterSave = false;
let caeDaemon = null;
let caeDaemonUrl = null;
let appUiRoot = null;
let appOrigin = null;
let staticServer = null;
const liveChildren = new Set();

// ── 路径安全 ─────────────────────────────────────────────
function normKey(p) {
  const abs = path.resolve(p);
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

function normalizeSafe(p, { mustExist = false } = {}) {
  if (typeof p !== 'string' || !p || p.includes('\0')) {
    throw new Error('非法路径');
  }
  if (p.includes('..')) {
    throw new Error('路径禁止包含 ..（目录穿越）');
  }
  const abs = path.resolve(p);
  const absKey = normKey(abs);
  const ok = [...allowedRoots].some((root) => {
    const rootKey = normKey(root);
    return absKey === rootKey || absKey.startsWith(rootKey + path.sep);
  });
  if (!ok) {
    throw new Error(`路径越界：${abs}`);
  }
  if (mustExist && !fs.existsSync(abs)) {
    throw new Error(`路径不存在：${abs}`);
  }
  return abs;
}

function allowPathRoot(p) {
  try {
    const abs = path.resolve(p);
    allowedRoots.add(abs);
    allowedRoots.add(path.dirname(abs));
  } catch { /* ignore */ }
}

function trackChild(child) {
  liveChildren.add(child);
  const done = () => liveChildren.delete(child);
  child.once('exit', done);
  child.once('error', done);
  return child;
}

function killTracked() {
  for (const c of liveChildren) {
    try { c.kill('SIGTERM'); } catch { /* already gone */ }
  }
  liveChildren.clear();
  if (caeDaemon) {
    try { caeDaemon.kill('SIGTERM'); } catch { /* ignore */ }
    caeDaemon = null;
    caeDaemonUrl = null;
  }
}

/** 子进程环境：剥离 API_KEY / SECRET / TOKEN / BYO_KEY 类敏感键 */
function sanitizedEnv() {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/API_KEY|SECRET|TOKEN|BYO_KEY/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}

// ── UI 根与进程内静态 HTTP（P0：file:// 会触发 3D 遮罩）──
function resolveAppUiRoot() {
  // 打包版优先 resourcesPath（始终加载自己的 resources/app-ui）；开发态回落仓库
  const packagedFirst = app.isPackaged;
  const candidates = packagedFirst
    ? [
      path.join(process.resourcesPath || '', 'app-ui'),
      path.join(REPO_ROOT, 'docs', 'platform'),
      path.join(REPO_ROOT, 'tpms', 'tpms-platform', 'dist'),
    ]
    : [
      path.join(REPO_ROOT, 'docs', 'platform'),
      path.join(REPO_ROOT, 'tpms', 'tpms-platform', 'dist'),
      path.join(process.resourcesPath || '', 'app-ui'),
    ];
  for (const c of candidates) {
    if (c && fs.existsSync(path.join(c, 'index.html'))) return path.resolve(c);
  }
  throw new Error('未找到前端构建产物（请先在 tpms/tpms-platform 执行 npx vite build）');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

function startStaticServer(uiRoot) {
  const root = path.resolve(uiRoot);
  const rootKey = normKey(root);
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/') rel = '/index.html';
      if (rel.includes('\0') || rel.includes('..')) {
        res.writeHead(400).end('bad path');
        return;
      }
      const abs = path.resolve(path.join(root, rel.replace(/^[/\\]+/, '')));
      const absKey = normKey(abs);
      if (absKey !== rootKey && !absKey.startsWith(rootKey + path.sep)) {
        res.writeHead(403).end('forbidden');
        return;
      }
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        res.writeHead(404).end('not found');
        return;
      }
      const ext = path.extname(abs).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(abs).pipe(res);
    } catch {
      res.writeHead(500).end('error');
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    // 仅本机回环；端口 0 = 随机空闲端口
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, origin: `http://127.0.0.1:${port}` });
    });
  });
}

function closeStaticServer() {
  if (staticServer) {
    try { staticServer.close(); } catch { /* ignore */ }
    staticServer = null;
    appOrigin = null;
  }
}

function repoTpmCli() {
  const packagedFirst = app.isPackaged;
  const a = path.join(REPO_ROOT, 'tpms', 'agent', 'tpms.mjs');
  const b = path.join(process.resourcesPath || '', 'tpms', 'agent', 'tpms.mjs');
  const candidates = packagedFirst ? [b, a] : [a, b];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('未找到 tpms/agent/tpms.mjs');
}

function repoCaeDaemon() {
  const packagedFirst = app.isPackaged;
  const a = path.join(REPO_ROOT, 'tpms', 'agent', 'cae-daemon.mjs');
  const b = path.join(process.resourcesPath || '', 'tpms', 'agent', 'cae-daemon.mjs');
  const candidates = packagedFirst ? [b, a] : [a, b];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('未找到 tpms/agent/cae-daemon.mjs');
}

/** 若 CLI 同目录存在预编译核心，注入 TPMS_PREBUNDLED_CORE（独立包零编译税） */
function prebundledCoreEnvFor(cliPath) {
  const bundle = path.join(path.dirname(cliPath), 'tpms-core.bundle.mjs');
  if (fs.existsSync(bundle)) {
    return { TPMS_PREBUNDLED_CORE: bundle };
  }
  return {};
}

// ── 标题栏 ─────────────────────────────────────────────
function refreshTitle() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const name = projectPath ? path.basename(projectPath) : '未命名工程';
  const dirty = projectDirty ? ' *' : '';
  mainWindow.setTitle(`${name}${dirty} — TPMS Explorer`);
}

// ── 工具链探测（P1：工位机路径兼容，shell:false）────────
async function tryVersion(cmd, args) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      shell: false,
      timeout: 8000,
      windowsHide: true,
      env: sanitizedEnv(),
    });
    const text = `${stdout ?? ''}\n${stderr ?? ''}`.trim();
    return text.split(/\r?\n/)[0]?.slice(0, 120) || 'ok';
  } catch {
    return null;
  }
}

/** .bat 需经 cmd.exe /c（仍为参数数组，无 shell 字符串拼接） */
async function tryBat(pathBat, args) {
  return tryVersion('cmd.exe', ['/c', pathBat, ...args]);
}

async function detectGmsh() {
  let v = (await tryVersion('gmsh', ['--version']))
    || (await tryVersion('gmsh.bat', ['--version']));
  if (!v) {
    v = await tryVersion('python', ['-c', 'import gmsh; print("gmsh-py", getattr(gmsh, "__version__", "ok"))']);
  }
  if (!v) {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const pyRoot = path.join(localApp, 'Programs', 'Python');
    if (fs.existsSync(pyRoot)) {
      for (const ent of fs.readdirSync(pyRoot)) {
        const scripts = path.join(pyRoot, ent, 'Scripts');
        for (const name of ['gmsh.bat', 'gmsh.exe', 'gmsh']) {
          const g = path.join(scripts, name);
          if (!fs.existsSync(g)) continue;
          v = name.endsWith('.bat') ? await tryBat(g, ['--version']) : await tryVersion(g, ['--version']);
          if (v) break;
        }
        if (v) break;
      }
    }
  }
  return v;
}

async function detectAbaqus() {
  // PATH 中的 abaqus / abaqus.bat
  let v = await tryVersion('abaqus', ['information=release'])
    || await tryBat('abaqus', ['information=release']);
  if (v) return v;
  const guesses = [
    'D:\\SIMULIA\\Commands\\abaqus.bat',
    'C:\\SIMULIA\\Commands\\abaqus.bat',
    path.join('D:', 'SIMULIA', 'Commands', 'abaqus.bat'),
    path.join('C:', 'SIMULIA', 'Commands', 'abaqus.bat'),
  ];
  for (const g of guesses) {
    if (!fs.existsSync(g)) continue;
    v = await tryBat(g, ['information=release']);
    if (v) return v;
  }
  return null;
}

async function detectComsol() {
  let v = await tryVersion('comsol', ['-version']);
  if (v) return v;
  const roots = [
    'D:\\Program Files\\COMSOL',
    'C:\\Program Files\\COMSOL',
    'C:\\Program Files\\COMSOL Multiphysics',
    path.join(os.homedir(), 'Program Files', 'COMSOL'),
  ];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const ent of fs.readdirSync(root)) {
      const exe = path.join(root, ent, 'Multiphysics', 'bin', 'win64', 'comsol.exe');
      if (fs.existsSync(exe)) {
        v = await tryVersion(exe, ['-version']);
        if (v) return v;
      }
    }
  }
  return null;
}

async function detectOpenfoam() {
  let v = await tryVersion('simpleFoam', ['-help']);
  if (v) return v;
  // Windows：WSL 只读检查（短超时；无 WSL 快速回落）
  if (process.platform === 'win32') {
    v = await tryVersion('wsl.exe', ['-e', 'sh', '-lc', 'command -v simpleFoam || ls -d /opt/openfoam* 2>/dev/null | head -1']);
    if (v && !/not recognized|failed|WSL/i.test(v)) return v;
  }
  return null;
}

async function probeLocalToolchain() {
  const pyVer = await tryVersion('python', ['--version']);
  const gmshVer = await detectGmsh();
  const abqVer = await detectAbaqus();
  const ofVer = await detectOpenfoam();
  const comsolVer = await detectComsol();
  return [
    {
      id: 'python',
      label: 'Python',
      available: !!pyVer,
      version: pyVer ?? undefined,
      note: pyVer ? '可执行' : '未检测到 python',
    },
    {
      id: 'gmsh',
      label: 'Gmsh',
      available: !!gmshVer,
      version: gmshVer ?? undefined,
      note: gmshVer ? '可执行' : '未检测到 gmsh',
    },
    {
      id: 'abaqus',
      label: 'ABAQUS',
      available: !!abqVer,
      version: abqVer ?? undefined,
      note: abqVer ? '可执行' : '未安装（如实显示）',
    },
    {
      id: 'openfoam',
      label: 'OpenFOAM',
      available: !!ofVer,
      version: ofVer ?? undefined,
      note: ofVer ? '可执行' : '未安装（如实显示）',
    },
    {
      id: 'comsol',
      label: 'COMSOL',
      available: !!comsolVer,
      version: comsolVer ?? undefined,
      note: comsolVer ? '可执行' : '未安装（如实显示）',
    },
  ];
}

// ── cae-daemon 生命周期 ────────────────────────────────
async function startCaeDaemon() {
  if (caeDaemon && caeDaemonUrl) return { ok: true, baseUrl: caeDaemonUrl };
  try {
    const daemon = repoCaeDaemon();
    const port = 4830;
    const child = spawn(process.execPath, [daemon], {
      shell: false,
      cwd: path.dirname(daemon),
      env: { ...sanitizedEnv(), CAE_DAEMON_PORT: String(port), ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    trackChild(child);
    caeDaemon = child;
    caeDaemonUrl = `http://127.0.0.1:${port}`;
    child.stderr?.on('data', () => { /* keep pipe drained */ });
    child.stdout?.on('data', () => { /* keep pipe drained */ });
    child.once('exit', () => {
      if (caeDaemon === child) {
        caeDaemon = null;
        caeDaemonUrl = null;
      }
    });
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 150));
      try {
        const r = await fetch(`${caeDaemonUrl}/api/cae/env`);
        if (r.ok) return { ok: true, baseUrl: caeDaemonUrl };
      } catch { /* not ready */ }
    }
    return { ok: true, baseUrl: caeDaemonUrl, error: 'daemon 已拉起但 /api/cae/env 未就绪（可稍后再探）' };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

function stopCaeDaemon() {
  if (caeDaemon) {
    try { caeDaemon.kill('SIGTERM'); } catch { /* ignore */ }
    caeDaemon = null;
    caeDaemonUrl = null;
  }
}

// ── IPC 处理器（白名单 + 校验）────────────────────────
function registerIpc() {
  ipcMain.handle('tpms:getVersion', () => app.getVersion());

  ipcMain.handle('tpms:saveProject', async (_e, opts) => {
    try {
      const content = String(opts?.content ?? '');
      const suggested = String(opts?.suggestedName ?? 'project.tpmsproj');
      if (content.length > 50 * 1024 * 1024) return { ok: false, error: '工程文件过大' };
      const saveAs = opts?.saveAs === true || !projectPath;
      let target = projectPath;
      if (saveAs) {
        const r = await dialog.showSaveDialog(mainWindow, {
          title: '保存 TPMS 工程',
          defaultPath: suggested.endsWith('.tpmsproj') ? suggested : `${suggested}.tpmsproj`,
          filters: [{ name: 'TPMS 工程', extensions: ['tpmsproj', 'json'] }],
        });
        if (r.canceled || !r.filePath) {
          closeAfterSave = false; // 用户取消对话框：保留窗口
          return { ok: false, canceled: true };
        }
        target = r.filePath;
        // 仅主进程原生对话框可写入 allowedRoots / projectPath
        allowPathRoot(target);
      }
      const abs = normalizeSafe(target);
      fs.writeFileSync(abs, content, 'utf8');
      projectPath = abs;
      projectDirty = false;
      refreshTitle();
      // 关闭确认「保存」分支：写盘成功后才关窗；取消/失败则保留窗口
      if (closeAfterSave) {
        closeAfterSave = false;
        setImmediate(() => {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
        });
      }
      return { ok: true, path: abs };
    } catch (e) {
      closeAfterSave = false;
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  ipcMain.handle('tpms:openProject', async () => {
    try {
      const r = await dialog.showOpenDialog(mainWindow, {
        title: '打开 TPMS 工程',
        filters: [{ name: 'TPMS 工程', extensions: ['tpmsproj', 'json'] }],
        properties: ['openFile'],
      });
      if (r.canceled || !r.filePaths?.[0]) return { ok: false, canceled: true };
      const abs = r.filePaths[0];
      // 仅主进程原生对话框可写入 allowedRoots / projectPath
      allowPathRoot(abs);
      const text = fs.readFileSync(normalizeSafe(abs, { mustExist: true }), 'utf8');
      projectPath = abs;
      projectDirty = false;
      refreshTitle();
      return { ok: true, path: abs, text };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  ipcMain.handle('tpms:exportFile', async (_e, opts) => {
    try {
      const defaultName = String(opts?.defaultName ?? 'export.bin');
      const safeName = path.basename(defaultName);
      // 强制 basename；带目录分隔或非法名直接拒
      if (defaultName !== safeName || safeName === '.' || safeName === '..' || !safeName) {
        return { ok: false, error: '文件名非法（须为纯文件名，不含路径分隔符）' };
      }
      if (/[\\/:*?"<>|]/.test(safeName)) {
        return { ok: false, error: '文件名含非法字符' };
      }
      const subDir = String(opts?.subDir ?? 'exports').replace(/[\\/]/g, '');
      const b64 = opts?.contentBase64;
      const text = opts?.contentText;
      let buf;
      if (typeof b64 === 'string' && b64.length) {
        buf = Buffer.from(b64, 'base64');
      } else if (typeof text === 'string') {
        buf = Buffer.from(text, 'utf8');
      } else {
        return { ok: false, error: '缺少文件内容' };
      }
      if (buf.length > 500 * 1024 * 1024) return { ok: false, error: '导出内容过大' };

      if (projectPath) {
        const dir = path.join(path.dirname(projectPath), subDir);
        fs.mkdirSync(dir, { recursive: true });
        allowPathRoot(dir);
        const out = path.join(dir, safeName);
        const abs = normalizeSafe(out);
        fs.writeFileSync(abs, buf);
        return { ok: true, path: abs };
      }
      // 无工程时与 Web 下载对等：落到固定导出目录（不弹对话框打断流程）
      const docsRoot = app.getPath('documents');
      allowPathRoot(docsRoot);
      const dir = path.join(docsRoot, 'TPMS Exports', subDir || '');
      fs.mkdirSync(dir, { recursive: true });
      allowPathRoot(dir);
      const abs = normalizeSafe(path.join(dir, safeName));
      fs.writeFileSync(abs, buf);
      return { ok: true, path: abs };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  ipcMain.handle('tpms:probeLocalToolchain', () => probeLocalToolchain());
  ipcMain.handle('tpms:getCaeDaemonBaseUrl', () => caeDaemonUrl);
  ipcMain.handle('tpms:startCaeDaemon', () => startCaeDaemon());
  ipcMain.handle('tpms:stopCaeDaemon', () => { stopCaeDaemon(); return { ok: true }; });

  ipcMain.handle('tpms:exportHighResViaCli', async (_e, params) => {
    try {
      const type = String(params?.type ?? '');
      const porosity = Number(params?.porosity);
      const periods = Number(params?.periods);
      const resolution = Number(params?.resolution);
      const mode = String(params?.mode ?? 'solid_network');
      const container = String(params?.container ?? 'cube');
      // 枚举型参数白名单字符集（防注入）
      const tokenRe = /^[a-z0-9_-]{1,40}$/i;
      if (!tokenRe.test(type) || !tokenRe.test(mode) || !tokenRe.test(container)) {
        return { ok: false, summary: 'type/mode/container 参数非法' };
      }
      if (!Number.isFinite(porosity) || !Number.isFinite(periods) || !Number.isFinite(resolution)) {
        return { ok: false, summary: '参数不完整' };
      }
      if (!Number.isInteger(periods) || periods < 1 || periods > 12) {
        return { ok: false, summary: 'periods 须为 1~12 整数' };
      }
      if (!Number.isInteger(resolution) || resolution < 48 || resolution > 128) {
        return { ok: false, summary: 'resolution 须为 48~128 整数（CLI 帽）' };
      }
      const specimen = params?.specimenSizeMm == null ? null : Number(params?.specimenSizeMm);
      const suggested = String(params?.suggestedName ?? `tpms-${type}-R${resolution}.stl`);

      // R1：isoGrad / hybrid 严格白名单 + 互斥 + solid_network 限定
      const adv = validateAdvancedCliFlags(params, mode);
      if (!adv.ok) return { ok: false, summary: adv.error };

      let outDir;
      if (projectPath) {
        outDir = path.join(path.dirname(projectPath), 'exports');
        fs.mkdirSync(outDir, { recursive: true });
      } else {
        outDir = path.join(os.tmpdir(), 'tpms-desktop-exports');
        fs.mkdirSync(outDir, { recursive: true });
      }
      allowPathRoot(outDir);
      const rawName = path.basename(suggested);
      const safeName = rawName.replace(/[\\/:*?"<>|]/g, '_');
      if (!safeName || safeName === '.' || safeName === '..') {
        return { ok: false, summary: '输出文件名非法' };
      }
      const outFile = normalizeSafe(path.join(outDir, safeName));

      const cli = repoTpmCli();
      const args = [
        cli, 'mesh',
        '--type', type,
        '--porosity', String(porosity),
        '--periods', String(periods),
        '--resolution', String(resolution),
        '--mode', mode,
        '--container', container,
        '--out', outFile,
        '--json',
      ];
      if (adv.isoGrad) args.push('--iso-grad', adv.isoGrad);
      if (adv.hybrid) args.push('--hybrid', adv.hybrid);
      if (specimen != null && Number.isFinite(specimen)) {
        args.push('--specimen-size', String(specimen));
      }

      const result = await new Promise((resolve) => {
        const child = spawn(process.execPath, args, {
          shell: false,
          cwd: path.dirname(cli),
          env: {
            ...sanitizedEnv(),
            ...prebundledCoreEnvFor(cli),
            ELECTRON_RUN_AS_NODE: '1',
          },
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        trackChild(child);
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d) => { stdout += d.toString(); });
        child.stderr.on('data', (d) => { stderr += d.toString(); });
        child.on('error', (err) => resolve({ code: -1, stdout, stderr: stderr + String(err) }));
        child.on('exit', (code) => resolve({ code: code ?? -1, stdout, stderr }));
      });

      let parsed = null;
      try {
        const jsonStart = result.stdout.indexOf('{');
        if (jsonStart >= 0) parsed = JSON.parse(result.stdout.slice(jsonStart));
      } catch { /* 非 JSON 输出 */ }

      const watertight = parsed?.watertight === true;
      const audit = parsed?.audit;
      const ok = result.code === 0 && fs.existsSync(outFile) && watertight;
      return {
        ok,
        file: ok ? outFile : undefined,
        fileBytes: parsed?.fileBytes ?? (ok ? fs.statSync(outFile).size : undefined),
        watertight,
        audit,
        summary: ok
          ? `CLI 已产出水密 STL（R${resolution}）→ ${outFile}`
          : `CLI 失败（exit=${result.code}）：${(result.stderr || result.stdout || '').slice(0, 300)}`,
        stdout: result.stdout.slice(0, 2000),
        stderr: result.stderr.slice(0, 2000),
      };
    } catch (e) {
      return { ok: false, summary: e instanceof Error ? e.message : String(e) };
    }
  });

  // ── P2 骨支架算例包 / Gmsh 质检（白名单 + normalizeSafe + shell:false）──
  const SCAFFOLD_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,60}$/i;
  const TYPE_RE = /^[a-z0-9_-]{1,40}$/i;
  // R1：CLI 高级参数白名单（与 frontend serializeCliAdvancedFlags 同口径）
  const ISO_GRAD_RE = /^-?\d+(?:\.\d+)?(?:,-?\d+(?:\.\d+)?){1,5}(?:@\d+(?:\.\d+)?)?$/;
  const HYBRID_RE = /^[a-z0-9_-]{1,32}(?::(?:linear|sigmoid)(?::-?\d+(?:\.\d+)?(?::\d+(?:\.\d+)?(?::(?:x|y|z|radial))?)?)?)?$/i;

  /** 校验并归一 isoGrad/hybrid；返回 { ok:false, error } 或 { ok:true, isoGrad?, hybrid? } */
  function validateAdvancedCliFlags(params, mode) {
    const isoGrad = params?.isoGrad == null || params?.isoGrad === '' ? null : String(params.isoGrad);
    const hybrid = params?.hybrid == null || params?.hybrid === '' ? null : String(params.hybrid);
    if (isoGrad && hybrid) {
      return { ok: false, error: '不可同时指定 isoGrad 与 hybrid' };
    }
    if (isoGrad) {
      if (!ISO_GRAD_RE.test(isoGrad)) return { ok: false, error: 'isoGrad 参数非法' };
      if (mode !== 'solid_network') return { ok: false, error: 'isoGrad 仅支持 solid_network 模式' };
    }
    if (hybrid) {
      if (!HYBRID_RE.test(hybrid)) return { ok: false, error: 'hybrid 参数非法' };
      if (mode !== 'solid_network') return { ok: false, error: 'hybrid 仅支持 solid_network 模式' };
    }
    return { ok: true, isoGrad: isoGrad || undefined, hybrid: hybrid || undefined };
  }

  ipcMain.handle('tpms:exportScaffoldCase', async (_e, params) => {
    try {
      const type = String(params?.type ?? '');
      const porosity = Number(params?.porosity);
      const periods = Number(params?.periods);
      const mode = String(params?.mode ?? 'solid_network');
      const container = String(params?.container ?? 'cube');
      const scaffoldName = String(params?.scaffoldName ?? 'scaffold-case');
      if (!TYPE_RE.test(type) || !TYPE_RE.test(mode) || !TYPE_RE.test(container)) {
        return { ok: false, error: 'type/mode/container 参数非法' };
      }
      if (!SCAFFOLD_NAME_RE.test(scaffoldName)) return { ok: false, error: 'scaffoldName 非法' };
      if (!Number.isFinite(porosity) || !Number.isInteger(periods) || periods < 1 || periods > 12) {
        return { ok: false, error: 'porosity/periods 非法' };
      }
      const specimen = params?.specimenSizeMm == null ? null : Number(params?.specimenSizeMm);

      // R1：isoGrad / hybrid 严格白名单 + 互斥 + solid_network 限定
      const adv = validateAdvancedCliFlags(params, mode);
      if (!adv.ok) return { ok: false, error: adv.error };

      // 落盘目录：工程 sim-cases/<name>/ 或 Documents/TPMS Exports/sim-cases/<name>/
      let baseDir;
      if (projectPath) {
        baseDir = path.join(path.dirname(projectPath), 'sim-cases');
      } else {
        const docsRoot = app.getPath('documents');
        allowPathRoot(docsRoot);
        baseDir = path.join(docsRoot, 'TPMS Exports', 'sim-cases');
      }
      fs.mkdirSync(baseDir, { recursive: true });
      allowPathRoot(baseDir);
      const outDir = path.join(baseDir, path.basename(scaffoldName));
      fs.mkdirSync(outDir, { recursive: true });
      const absDir = normalizeSafe(outDir);
      const stlPath = normalizeSafe(path.join(absDir, 'scaffold.stl'));

      // 1) 水密 STL（CLI mesh，fail-closed）
      const cli = repoTpmCli();
      const meshArgs = [
        cli, 'mesh',
        '--type', type,
        '--porosity', String(porosity),
        '--periods', String(periods),
        '--resolution', '96',
        '--mode', mode,
        '--container', container,
        '--out', stlPath,
        '--json',
      ];
      if (adv.isoGrad) meshArgs.push('--iso-grad', adv.isoGrad);
      if (adv.hybrid) meshArgs.push('--hybrid', adv.hybrid);
      if (specimen != null && Number.isFinite(specimen)) {
        meshArgs.push('--specimen-size', String(specimen));
      }
      const meshRes = await new Promise((resolve) => {
        const child = spawn(process.execPath, meshArgs, {
          shell: false,
          cwd: path.dirname(cli),
          env: { ...sanitizedEnv(), ...prebundledCoreEnvFor(cli), ELECTRON_RUN_AS_NODE: '1' },
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        trackChild(child);
        let stdout = '', stderr = '';
        child.stdout.on('data', (d) => { stdout += d.toString(); });
        child.stderr.on('data', (d) => { stderr += d.toString(); });
        child.on('error', (err) => resolve({ code: -1, stdout, stderr: stderr + String(err) }));
        child.on('exit', (code) => resolve({ code: code ?? -1, stdout, stderr }));
      });
      let meshJson = null;
      try {
        const i = meshRes.stdout.indexOf('{');
        if (i >= 0) meshJson = JSON.parse(meshRes.stdout.slice(i));
      } catch { /* ignore */ }
      const watertight = meshJson?.watertight === true;
      if (meshRes.code !== 0 || !watertight) {
        return {
          ok: false,
          error: `STL 水密门未过（exit=${meshRes.code}）：${(meshRes.stderr || meshRes.stdout || '').slice(0, 280)}`,
          watertight: false,
        };
      }

      // 2) case-manifest.json（设计参数 + 形态学摘要若 CLI 给出 + 水密审计）
      const manifest = {
        format: 'tpms-scaffold-case/1.0',
        savedAt: new Date().toISOString(),
        design: {
          type, porosity, periods, mode, container,
          specimenSizeMm: specimen,
          isoGrad: adv.isoGrad ?? null,
          hybrid: adv.hybrid ?? null,
        },
        mesh: {
          file: 'scaffold.stl',
          bytes: meshJson?.fileBytes ?? (fs.existsSync(stlPath) ? fs.statSync(stlPath).size : 0),
          watertight,
          audit: meshJson?.audit ?? null,
          resolution: 96,
        },
        morphometry: {
          note: 'Tb.Th/Tb.Sp/BV/TV 请在平台「制造检查」跑形态学直方图后回填；此处记录 STL 水密审计与设计参数',
          porosityEstimate: meshJson?.porosityEstimate ?? null,
        },
        pipeline: {
          fea: 'run_abaqus_compression.bat',
          cfdOf: 'run_cfd_openfoam.sh',
          cfdComsol: 'run_cfd_comsol.bat',
        },
      };
      fs.writeFileSync(path.join(absDir, 'case-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

      // 3) 预填管线脚本（参数数组写盘，无 shell 注入）
      const specMm = specimen != null && Number.isFinite(specimen) ? specimen : periods;
      const boxMm = (2 * Math.PI * Number(periods)).toFixed(2);
      // 解析真实 sim 目录（优先 resources，其次仓库），写入可覆盖的 TPMS_SIM_DIR
      const simDirCandidates = [
        path.join(process.resourcesPath || '', 'sim'),
        path.join(REPO_ROOT, 'sim'),
        path.join(REPO_ROOT, '..', 'sim'),
      ];
      const simDir = simDirCandidates.find((c) => c && fs.existsSync(path.join(c, 'p1_mesh.py'))) || 'sim';
      const simDirBat = simDir.replace(/\//g, '\\');
      const bat = [
        '@echo off',
        'REM TPMS scaffold FEA pipeline（预填当前 STL 与试样尺寸）',
        'REM 安全：ABAQUS 会把进程环境转储进 <job>.env — 启动前剥离 key 类环境变量',
        'set OPENAI_API_KEY=',
        'set ANTHROPIC_API_KEY=',
        'set BYO_KEY=',
        'set ROOT=%~dp0',
        'if not defined TPMS_SIM_DIR set "TPMS_SIM_DIR=' + simDirBat + '"',
        'python "%TPMS_SIM_DIR%\\p1_mesh.py" "%ROOT%scaffold.stl" --lmax 0.5',
        'python "%TPMS_SIM_DIR%\\p2_static_setup.py" "%ROOT%scaffold.inp"',
        'abaqus job=scaffold_static input="%ROOT%scaffold_static.inp" cpus=4 interactive',
        'python "%TPMS_SIM_DIR%\\p2_extract_csv.py" --odb scaffold_static.odb --h ' + boxMm + ' --w ' + boxMm + ' --out "%ROOT%scaffold.csv"',
        'REM 试样总宽 mm（specimen）：' + specMm,
        '',
      ].join('\r\n');
      fs.writeFileSync(path.join(absDir, 'run_abaqus_compression.bat'), bat, 'utf8');
      const sh = [
        '#!/usr/bin/env bash',
        '# TPMS scaffold CFD (OpenFOAM) 预填模板',
        'set -euo pipefail',
        'ROOT="$(cd "$(dirname "$0")" && pwd)"',
        'TPMS_SIM_DIR="${TPMS_SIM_DIR:-' + simDir + '}"',
        '# 剥离 key 类环境变量后再调求解器',
        'unset OPENAI_API_KEY ANTHROPIC_API_KEY BYO_KEY || true',
        'python "$TPMS_SIM_DIR/p3_fluid_domain.py" "$ROOT/scaffold.stl" --out "$ROOT/cfd"',
        '# 可选：p3_openfoam_solve.py（需本机 OpenFOAM）',
        '',
      ].join('\n');
      fs.writeFileSync(path.join(absDir, 'run_cfd_openfoam.sh'), sh, { encoding: 'utf8', mode: 0o755 });
      const batCfd = [
        '@echo off',
        'REM TPMS scaffold CFD (COMSOL) 预填模板',
        'set OPENAI_API_KEY=',
        'set ANTHROPIC_API_KEY=',
        'set BYO_KEY=',
        'set ROOT=%~dp0',
        'if not defined TPMS_SIM_DIR set "TPMS_SIM_DIR=' + simDirBat + '"',
        'python "%TPMS_SIM_DIR%\\p3_fluid_domain.py" "%ROOT%scaffold.stl" --out "%ROOT%cfd"',
        'python "%TPMS_SIM_DIR%\\p4_comsol_setup.py" --stl "%ROOT%scaffold.stl"',
        '',
      ].join('\r\n');
      fs.writeFileSync(path.join(absDir, 'run_cfd_comsol.bat'), batCfd, 'utf8');

      const files = fs.readdirSync(absDir);
      return { ok: true, dir: absDir, files, watertight: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  ipcMain.handle('tpms:runGeomCheck', async (_e, opts) => {
    try {
      const rel = String(opts?.path ?? '');
      if (!rel || rel.includes('\0')) return { ok: false, error: '路径非法' };
      // 严格白名单：可选 <dir>/ + <name>.stl
      const safeRel = rel.replace(/\\/g, '/');
      const relRe = /^([a-z0-9][a-z0-9_-]{0,60}\/)?[a-z0-9][a-z0-9_.-]{0,80}\.stl$/i;
      if (!relRe.test(safeRel) || safeRel.includes('..')) {
        return { ok: false, error: '路径非法（须为 sim-cases 相对 *.stl）' };
      }

      // 定位 STL：工程 sim-cases 或 Documents/TPMS Exports/sim-cases
      let baseDir;
      if (projectPath) baseDir = path.join(path.dirname(projectPath), 'sim-cases');
      else {
        const docsRoot = app.getPath('documents');
        allowPathRoot(docsRoot);
        baseDir = path.join(docsRoot, 'TPMS Exports', 'sim-cases');
      }
      allowPathRoot(baseDir);
      const stlAbs = normalizeSafe(path.join(baseDir, safeRel), { mustExist: true });

      // 打包版优先 resources/sim
      const aSim = path.join(REPO_ROOT, 'sim', 'p1_geom_check.py');
      const bSim = path.join(process.resourcesPath || '', 'sim', 'p1_geom_check.py');
      const cSim = path.join(REPO_ROOT, '..', 'sim', 'p1_geom_check.py');
      const geomCandidates = app.isPackaged
        ? [bSim, aSim, cSim]
        : [aSim, bSim, cSim];
      const script = geomCandidates.find((c) => c && fs.existsSync(c)) || null;
      if (!script) return { ok: false, error: 'p1_geom_check.py 不存在' };

      return await new Promise((resolve) => {
        const child = spawn(process.platform === 'win32' ? 'python' : 'python3', [script, stlAbs], {
          shell: false,
          cwd: path.dirname(script),
          env: sanitizedEnv(),
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        trackChild(child);
        let stdout = '', stderr = '';
        const timer = setTimeout(() => {
          try { child.kill('SIGTERM'); } catch { /* ignore */ }
          resolve({ ok: false, error: '质检超时（120s）', stdout, stderr });
        }, 120_000);
        child.stdout.on('data', (d) => { stdout += d.toString(); });
        child.stderr.on('data', (d) => { stderr += d.toString(); });
        child.on('error', (err) => {
          clearTimeout(timer);
          resolve({ ok: false, error: String(err), stdout, stderr });
        });
        child.on('exit', (code) => {
          clearTimeout(timer);
          resolve({ ok: code === 0, stdout, stderr, error: code === 0 ? undefined : `exit=${code}` });
        });
      });
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });

  ipcMain.handle('tpms:markDirty', (_e, opts) => {
    projectDirty = !!opts?.dirty;
    refreshTitle();
    return { ok: true };
  });

  // 安全：禁止渲染进程改 projectPath / allowedRoots；仅更新展示标题中的文件名
  ipcMain.handle('tpms:setProjectLabel', (_e, opts) => {
    const label = String(opts?.label ?? '');
    // 仅取 basename 作为展示名，绝不 allowPathRoot / 绝不改 projectPath
    const base = label ? path.basename(label) : '';
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: true };
    const dirty = projectDirty ? ' *' : '';
    const name = base || (projectPath ? path.basename(projectPath) : '未命名工程');
    mainWindow.setTitle(`${name}${dirty} — TPMS Explorer`);
    return { ok: true };
  });

  ipcMain.handle('tpms:showItemInFolder', (_e, opts) => {
    try {
      const abs = normalizeSafe(String(opts?.path ?? ''), { mustExist: true });
      shell.showItemInFolder(abs);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
}

// ── 菜单（P1：主进程直接 loadURL，保证 harness ↔ explorer 双向）──
function navigateApp(target) {
  if (!mainWindow || mainWindow.isDestroyed() || !appOrigin) return;
  const file = target === 'harness' ? 'harness.html' : 'index.html';
  void mainWindow.loadURL(`${appOrigin}/${file}`);
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: '文件(&F)',
      submenu: [
        {
          label: '新建工程',
          accelerator: 'CmdOrCtrl+N',
          click: () => {
            projectPath = null;
            projectDirty = false;
            refreshTitle();
            navigateApp('explorer');
          },
        },
        {
          label: '打开工程…',
          accelerator: 'CmdOrCtrl+O',
          click: async () => {
            const dlg = await dialog.showOpenDialog(mainWindow, {
              title: '打开 TPMS 工程',
              filters: [{ name: 'TPMS 工程', extensions: ['tpmsproj', 'json'] }],
              properties: ['openFile'],
            });
            if (dlg.canceled || !dlg.filePaths?.[0]) return;
            const abs = dlg.filePaths[0];
            allowPathRoot(abs);
            try {
              const text = fs.readFileSync(normalizeSafe(abs, { mustExist: true }), 'utf8');
              projectPath = abs;
              projectDirty = false;
              refreshTitle();
              mainWindow?.webContents.send('tpms:project-loaded', { path: abs, text });
            } catch (e) {
              dialog.showErrorBox('打开失败', e instanceof Error ? e.message : String(e));
            }
          },
        },
        {
          label: '保存工程',
          accelerator: 'CmdOrCtrl+S',
          click: () => { mainWindow?.webContents.send('tpms:menu-save'); },
        },
        {
          label: '另存为…',
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => { mainWindow?.webContents.send('tpms:menu-save-as'); },
        },
        { type: 'separator' },
        { label: '退出', role: 'quit' },
      ],
    },
    {
      label: '视图(&V)',
      submenu: [
        {
          id: 'nav-explorer',
          label: '工程探索器',
          accelerator: 'CmdOrCtrl+1',
          click: () => navigateApp('explorer'),
        },
        {
          id: 'nav-harness',
          label: 'AI / CAE 驾驶舱',
          accelerator: 'CmdOrCtrl+2',
          click: () => navigateApp('harness'),
        },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: '工具(&T)',
      submenu: [
        {
          label: '探测本机工具链',
          click: async () => {
            const list = await probeLocalToolchain();
            const lines = list.map((t) => `${t.available ? '✓' : '✗'} ${t.label}${t.version ? ' — ' + t.version : ''}`);
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: '本机工具链',
              message: '工具链探测结果',
              detail: lines.join('\n'),
            });
          },
        },
        {
          label: '启动 cae-daemon',
          click: async () => {
            const r = await startCaeDaemon();
            dialog.showMessageBox(mainWindow, {
              type: r.ok ? 'info' : 'warning',
              title: 'cae-daemon',
              message: r.ok ? `已启动：${r.baseUrl}` : `启动失败：${r.error}`,
            });
          },
        },
        {
          label: '停止 cae-daemon',
          click: () => {
            stopCaeDaemon();
            dialog.showMessageBox(mainWindow, { type: 'info', title: 'cae-daemon', message: '已停止' });
          },
        },
      ],
    },
    {
      label: '帮助(&H)',
      submenu: [
        {
          label: '关于 TPMS Explorer',
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: '关于',
              message: `TPMS Explorer Desktop ${app.getVersion()}`,
              detail: '一源双端：Electron 壳 + 共享 Web 前端。\n本地 CLI 高清导出 / 工程文件 / 工具链探测。',
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ── 窗口状态记忆 ───────────────────────────────────────
function windowStatePath() {
  return path.join(app.getPath('userData'), 'window-state.json');
}
function loadWindowState() {
  const def = { width: 1440, height: 900, x: undefined, y: undefined, maximized: false };
  try {
    const raw = JSON.parse(fs.readFileSync(windowStatePath(), 'utf8'));
    if (raw && typeof raw === 'object') {
      return {
        width: Number.isFinite(raw.width) ? Math.max(800, Math.min(4000, raw.width)) : def.width,
        height: Number.isFinite(raw.height) ? Math.max(600, Math.min(3000, raw.height)) : def.height,
        x: Number.isFinite(raw.x) ? raw.x : undefined,
        y: Number.isFinite(raw.y) ? raw.y : undefined,
        maximized: !!raw.maximized,
      };
    }
  } catch { /* 损坏 JSON 静默回落 */ }
  return def;
}
function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const b = mainWindow.getBounds();
    const st = {
      width: b.width, height: b.height, x: b.x, y: b.y,
      maximized: mainWindow.isMaximized(),
    };
    fs.writeFileSync(windowStatePath(), JSON.stringify(st), 'utf8');
  } catch { /* userData 只读时忽略 */ }
}

/** 校验窗口矩形与当前显示器工作区有交集（防拔显示器后飞出屏外） */
function clampToVisibleDisplay(rect) {
  try {
    const display = screen.getDisplayMatching({
      x: rect.x ?? 80, y: rect.y ?? 60,
      width: rect.width, height: rect.height,
    });
    const wa = display.workArea;
    const x = rect.x ?? wa.x + 40;
    const y = rect.y ?? wa.y + 40;
    const overlap = x < wa.x + wa.width && x + rect.width > wa.x
      && y < wa.y + wa.height && y + rect.height > wa.y;
    if (!overlap) {
      return { ...rect, x: wa.x + 40, y: wa.y + 40 };
    }
    return { ...rect, x, y };
  } catch {
    return { ...rect, x: rect.x ?? 80, y: rect.y ?? 60 };
  }
}

// ── .tpmsproj 命令行 / 双击关联打开 ─────────────────────
let pendingProjectPayload = null;

/** 仅接受后缀 .tpmsproj 且真实存在的普通文件 */
function extractProjectArg(argv) {
  for (const a of argv) {
    if (typeof a !== 'string' || a.startsWith('--')) continue;
    if (!a.toLowerCase().endsWith('.tpmsproj')) continue;
    if (a.includes('\0') || a.includes('..')) continue;
    try {
      const abs = path.resolve(a);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
      allowPathRoot(abs);
      const text = fs.readFileSync(normalizeSafe(abs, { mustExist: true }), 'utf8');
      return { path: abs, text };
    } catch { /* 跳过非法路径 */ }
  }
  return null;
}

function pushProjectToRenderer(payload) {
  if (!payload || !mainWindow || mainWindow.isDestroyed()) return;
  projectPath = payload.path;
  projectDirty = false;
  refreshTitle();
  mainWindow.webContents.send('tpms:project-loaded', { path: payload.path, text: payload.text });
}

// ── 窗口 ───────────────────────────────────────────────
function resolveAppIcon() {
  const candidates = app.isPackaged
    ? [
      path.join(process.resourcesPath || '', 'app.asar.unpacked', 'assets', 'icon.ico'),
      path.join(process.resourcesPath || '', 'assets', 'icon.ico'),
    ]
    : [
      path.join(__dirname, 'assets', 'icon.ico'),
    ];
  return candidates.find((c) => c && fs.existsSync(c)) || undefined;
}

function createWindow() {
  const st = clampToVisibleDisplay(loadWindowState());
  const icon = resolveAppIcon();
  mainWindow = new BrowserWindow({
    width: st.width,
    height: st.height,
    ...(st.x !== undefined ? { x: st.x } : {}),
    ...(st.y !== undefined ? { y: st.y } : {}),
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#0b1220',
    title: '未命名工程 — TPMS Explorer',
    ...(icon ? { icon } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
      webviewTag: false,
      spellcheck: false,
    },
  });
  if (st.maximized) mainWindow.maximize();

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // 仅允许同源 appOrigin 内导航（explorer ↔ harness）
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!appOrigin || !url.startsWith(appOrigin + '/')) {
      e.preventDefault();
    }
  });

  if (!appUiRoot || !appOrigin) throw new Error('app UI HTTP 服务未就绪');
  // 冷启动命令行/双击工程：加载完成后再推送
  mainWindow.webContents.once('did-finish-load', () => {
    if (pendingProjectPayload) {
      pushProjectToRenderer(pendingProjectPayload);
      pendingProjectPayload = null;
    }
  });
  void mainWindow.loadURL(`${appOrigin}/index.html`);
  projectDirty = false;
  refreshTitle();

  // 防抖保存窗口状态
  let saveTimer = null;
  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveWindowState, 300);
  };
  mainWindow.on('resize', scheduleSave);
  mainWindow.on('move', scheduleSave);
  mainWindow.on('maximize', scheduleSave);
  mainWindow.on('unmaximize', scheduleSave);

  // 未保存关闭确认（TPMS_SKIP_CLOSE_CONFIRM=1 跳过以防阻塞自动化）
  mainWindow.on('close', (e) => {
    saveWindowState();
    if (process.env.TPMS_SKIP_CLOSE_CONFIRM === '1') return;
    if (!projectDirty) return;
    e.preventDefault();
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: ['保存', '放弃改动', '取消'],
      defaultId: 0,
      cancelId: 2,
      title: '未保存的工程',
      message: '当前工程有未保存的改动。',
      detail: '保存后退出、放弃改动直接退出，或取消返回编辑。',
    });
    if (choice === 2) return; // 取消
    if (choice === 0) {
      // 保存后关窗：由 saveProject 成功回调触发 destroy，避免 400ms 强杀丢稿
      closeAfterSave = true;
      mainWindow.webContents.send('tpms:menu-save');
      return;
    }
    // 放弃改动
    projectDirty = false;
    mainWindow.destroy();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ── app 生命周期 ───────────────────────────────────────
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  // 冷启动命令行/双击关联
  pendingProjectPayload = extractProjectArg(process.argv.slice(1));

  app.on('second-instance', (_e, argv) => {
    const p = extractProjectArg(argv.slice(1));
    if (p) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
        pushProjectToRenderer(p);
      } else {
        pendingProjectPayload = p;
      }
    } else if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    appUiRoot = resolveAppUiRoot();
    const { server, origin } = await startStaticServer(appUiRoot);
    staticServer = server;
    appOrigin = origin;
    registerIpc();
    buildMenu();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }).catch((e) => {
    dialog.showErrorBox('启动失败', e instanceof Error ? e.message : String(e));
    app.quit();
  });

  app.on('window-all-closed', () => {
    saveWindowState();
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    killTracked();
    stopCaeDaemon();
    closeStaticServer();
  });

  process.on('exit', () => {
    killTracked();
    closeStaticServer();
  });
}
