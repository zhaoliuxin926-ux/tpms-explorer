/**
 * main.mjs — TPMS Explorer Electron 主进程（M3 桌面壳）
 *
 * 安全红线（验收一票否决）：
 *  - webPreferences: contextIsolation:true / nodeIntegration:false / sandbox:true
 *  - 仅 preload 白名单 IPC；所有路径规范化 + 越界校验
 *  - 子进程一律 execFile/spawn 传参数组，shell:false，严禁字符串拼接
 *  - 退出时清理 cae-daemon / CLI 子进程，零僵尸
 */
import { app, BrowserWindow, Menu, dialog, ipcMain, shell } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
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
let caeDaemon = null;
let caeDaemonUrl = null;
const liveChildren = new Set();

// ── 路径安全 ─────────────────────────────────────────────
function normalizeSafe(p, { mustExist = false } = {}) {
  if (typeof p !== 'string' || !p || p.includes('\0')) {
    throw new Error('非法路径');
  }
  if (p.includes('..')) {
    throw new Error('路径禁止包含 ..（目录穿越）');
  }
  const abs = path.resolve(p);
  const ok = [...allowedRoots].some((root) => abs === root || abs.startsWith(root + path.sep));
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

// ── UI 加载 ─────────────────────────────────────────────
function uiIndexHtml() {
  const candidates = [
    path.join(REPO_ROOT, 'docs', 'platform', 'index.html'),
    path.join(REPO_ROOT, 'tpms', 'tpms-platform', 'dist', 'index.html'),
    path.join(process.resourcesPath || '', 'app-ui', 'index.html'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  throw new Error('未找到前端构建产物（请先在 tpms/tpms-platform 执行 npx vite build）');
}

function uiHarnessHtml() {
  const candidates = [
    path.join(REPO_ROOT, 'docs', 'platform', 'harness.html'),
    path.join(REPO_ROOT, 'tpms', 'tpms-platform', 'dist', 'harness.html'),
    path.join(process.resourcesPath || '', 'app-ui', 'harness.html'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

function repoTpmCli() {
  const candidates = [
    path.join(REPO_ROOT, 'tpms', 'agent', 'tpms.mjs'),
    path.join(process.resourcesPath || '', 'tpms', 'agent', 'tpms.mjs'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('未找到 tpms/agent/tpms.mjs');
}

function repoCaeDaemon() {
  const candidates = [
    path.join(REPO_ROOT, 'tpms', 'agent', 'cae-daemon.mjs'),
    path.join(process.resourcesPath || '', 'tpms', 'agent', 'cae-daemon.mjs'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('未找到 tpms/agent/cae-daemon.mjs');
}

// ── 标题栏 ─────────────────────────────────────────────
function refreshTitle() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const name = projectPath ? path.basename(projectPath) : '未命名工程';
  const dirty = projectDirty ? ' *' : '';
  mainWindow.setTitle(`${name}${dirty} — TPMS Explorer`);
}

// ── 工具链探测 ─────────────────────────────────────────
async function tryVersion(cmd, args) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      shell: false,
      timeout: 8000,
      windowsHide: true,
      env: { ...process.env },
    });
    const text = `${stdout ?? ''}\n${stderr ?? ''}`.trim();
    return text.split(/\r?\n/)[0]?.slice(0, 120) || 'ok';
  } catch {
    return null;
  }
}

async function probeLocalToolchain() {
  const pyVer = await tryVersion('python', ['--version']);
  // Gmsh：可执行名可能是 gmsh / gmsh.bat，或仅以 Python 包形式存在
  let gmshVer = (await tryVersion('gmsh', ['--version']))
    || (await tryVersion('gmsh.bat', ['--version']));
  if (!gmshVer && pyVer) {
    gmshVer = await tryVersion('python', ['-c', 'import gmsh; print("gmsh-py", getattr(gmsh, "__version__", "ok"))']);
  }
  if (!gmshVer) {
    // 常见 Python Scripts 目录兜底（Windows 安装布局）
    const pyRoots = [
      path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python'),
      'C:\\Users\\Administrator\\AppData\\Local\\Programs\\Python',
    ];
    for (const root of pyRoots) {
      if (!fs.existsSync(root)) continue;
      for (const ent of fs.readdirSync(root)) {
        const scripts = path.join(root, ent, 'Scripts');
        for (const name of ['gmsh.bat', 'gmsh.exe', 'gmsh']) {
          const g = path.join(scripts, name);
          if (fs.existsSync(g)) {
            // .bat 需经 cmd /c 执行；仍为参数数组，无字符串拼接
            gmshVer = await tryVersion(process.platform === 'win32' ? 'cmd.exe' : g,
              process.platform === 'win32' ? ['/c', g, '--version'] : ['--version']);
            if (gmshVer) break;
          }
        }
        if (gmshVer) break;
      }
      if (gmshVer) break;
    }
  }
  const abqVer = await tryVersion('abaqus', ['information=release']);
  const ofVer = await tryVersion('simpleFoam', ['-help']);
  const comsolVer = await tryVersion('comsol', ['-version']);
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
      env: { ...process.env, CAE_DAEMON_PORT: String(port), ELECTRON_RUN_AS_NODE: '1' },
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
    // 轻量就绪探测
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
        if (r.canceled || !r.filePath) return { ok: false, canceled: true };
        target = r.filePath;
        allowPathRoot(target);
      }
      const abs = normalizeSafe(target);
      fs.writeFileSync(abs, content, 'utf8');
      projectPath = abs;
      projectDirty = false;
      refreshTitle();
      return { ok: true, path: abs };
    } catch (e) {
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
      if (/[\\/:*?"<>|]/.test(path.basename(defaultName))) {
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
        const out = path.join(dir, defaultName);
        const abs = normalizeSafe(out);
        fs.writeFileSync(abs, buf);
        return { ok: true, path: abs };
      }
      // 无工程时与 Web 下载对等：直接落到固定导出目录（不弹对话框打断流程）
      const dir = path.join(app.getPath('documents'), 'TPMS Exports', subDir || '');
      fs.mkdirSync(dir, { recursive: true });
      allowPathRoot(dir);
      const abs = normalizeSafe(path.join(dir, defaultName));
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
      if (!type || !Number.isFinite(porosity) || !Number.isFinite(periods) || !Number.isFinite(resolution)) {
        return { ok: false, summary: '参数不完整' };
      }
      if (!Number.isInteger(periods) || periods < 1 || periods > 12) {
        return { ok: false, summary: 'periods 须为 1~12 整数' };
      }
      if (!Number.isInteger(resolution) || resolution < 48 || resolution > 128) {
        return { ok: false, summary: 'resolution 须为 48~128 整数（CLI 帽）' };
      }
      const mode = String(params?.mode ?? 'solid_network');
      const container = String(params?.container ?? 'cube');
      const specimen = params?.specimenSizeMm == null ? null : Number(params?.specimenSizeMm);
      const suggested = String(params?.suggestedName ?? `tpms-${type}-R${resolution}.stl`);

      // 输出目录：工程 exports/ 或临时目录
      let outDir;
      if (projectPath) {
        outDir = path.join(path.dirname(projectPath), 'exports');
        fs.mkdirSync(outDir, { recursive: true });
      } else {
        outDir = path.join(os.tmpdir(), 'tpms-desktop-exports');
        fs.mkdirSync(outDir, { recursive: true });
      }
      allowPathRoot(outDir);
      const safeName = path.basename(suggested).replace(/[\\/:*?"<>|]/g, '_');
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
      if (specimen != null && Number.isFinite(specimen)) {
        args.push('--specimen-size', String(specimen));
      }

      const result = await new Promise((resolve) => {
        // shell:false + 参数数组（严禁拼接命令行字符串）
        const child = spawn(process.execPath, args, {
          shell: false,
          cwd: path.dirname(cli),
          env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: '1',
            // 剥离 key 类环境变量，防泄漏进子进程
            OPENAI_API_KEY: '',
            ANTHROPIC_API_KEY: '',
            BYO_KEY: '',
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

  ipcMain.handle('tpms:markDirty', (_e, opts) => {
    projectDirty = !!opts?.dirty;
    refreshTitle();
    return { ok: true };
  });

  ipcMain.handle('tpms:setProjectLabel', (_e, opts) => {
    const label = String(opts?.label ?? '');
    if (label) {
      allowPathRoot(label);
      try { projectPath = normalizeSafe(label); } catch { /* keep old */ }
    }
    refreshTitle();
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

// ── 菜单 ───────────────────────────────────────────────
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
            mainWindow?.webContents.reload();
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
          label: '工程探索器',
          accelerator: 'CmdOrCtrl+1',
          click: () => { mainWindow?.webContents.send('tpms:navigate', 'explorer'); },
        },
        {
          label: 'AI / CAE 驾驶舱',
          accelerator: 'CmdOrCtrl+2',
          click: () => { mainWindow?.webContents.send('tpms:navigate', 'harness'); },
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

// ── 窗口 ───────────────────────────────────────────────
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#0b1220',
    title: '未命名工程 — TPMS Explorer',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
      webviewTag: false,
      spellcheck: false,
    },
  });

  // 外链一律交系统浏览器
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (e, url) => {
    // 仅允许本地 file 导航（探索器 ↔ 驾驶舱）
    if (!url.startsWith('file://')) e.preventDefault();
  });

  const index = uiIndexHtml();
  void mainWindow.loadFile(index);
  refreshTitle();

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ── 渲染进程菜单消息 ───────────────────────────────────
// menu-save / menu-save-as / project-loaded 均经 preload 转发到 window 自定义事件，
// 供共享前端 runtime-adapter / main.ts 消费（sandbox 下渲染进程无 ipcRenderer）。

// ── app 生命周期 ───────────────────────────────────────
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    registerIpc();
    buildMenu();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    killTracked();
    stopCaeDaemon();
  });

  process.on('exit', killTracked);
}
