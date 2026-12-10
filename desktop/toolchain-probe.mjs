/**
 * desktop/toolchain-probe.mjs — 五工具链探测（v1.5-W2 真机适配）
 * 与 desktop/main.mjs 同构；可供只读单测共享。
 * 红线：execFile 参数数组 + shell:false + sanitizedEnv；严禁字符串拼接命令。
 */
import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { promisify } from 'node:util';
import path from 'node:path';
import os from 'node:os';

const execFileAsync = promisify(execFile);

/** 子进程环境：剥离 API_KEY / SECRET / TOKEN / BYO_KEY */
export function sanitizedEnv() {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/API_KEY|SECRET|TOKEN|BYO_KEY/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}

async function tryVersion(cmd, args, timeoutMs = 8000) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      shell: false,
      timeout: timeoutMs,
      windowsHide: true,
      env: sanitizedEnv(),
    });
    const text = `${stdout ?? ''}\n${stderr ?? ''}`.trim();
    return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || 'ok';
  } catch {
    return null;
  }
}

/** .bat：经 cmd.exe /c 参数数组（仍 shell:false） */
async function tryBat(pathBat, args, timeoutMs = 15000) {
  return tryVersion('cmd.exe', ['/c', pathBat, ...args], timeoutMs);
}

// ── Python ─────────────────────────────────────────────
export async function detectPython() {
  let v = await tryVersion('python', ['--version']);
  if (v && !/WindowsApps|商店|not recognized/i.test(v)) return v;
  v = await tryVersion('py', ['-3', '--version']);
  if (v) return v;
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const pyRoot = path.join(localApp, 'Programs', 'Python');
  if (existsSync(pyRoot)) {
    for (const ent of readdirSync(pyRoot)) {
      const exe = path.join(pyRoot, ent, 'python.exe');
      if (existsSync(exe)) {
        v = await tryVersion(exe, ['--version']);
        if (v) return v;
      }
    }
  }
  return null;
}

// ── Gmsh ───────────────────────────────────────────────
export async function detectGmsh() {
  let v = await tryVersion('gmsh', ['--version'])
    || await tryVersion('gmsh.bat', ['--version']);
  if (v) return v;
  v = await tryVersion('python', ['-c', 'import gmsh; print("gmsh-py", getattr(gmsh, "__version__", "ok"))']);
  if (v) return v;
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const pyRoot = path.join(localApp, 'Programs', 'Python');
  if (existsSync(pyRoot)) {
    for (const ent of readdirSync(pyRoot)) {
      const scripts = path.join(pyRoot, ent, 'Scripts');
      for (const name of ['gmsh.bat', 'gmsh.exe', 'gmsh']) {
        const g = path.join(scripts, name);
        if (!existsSync(g)) continue;
        v = name.endsWith('.bat') ? await tryBat(g, ['--version'], 10000) : await tryVersion(g, ['--version']);
        if (v) return v;
      }
    }
  }
  return null;
}

// ── ABAQUS ─────────────────────────────────────────────
export async function detectAbaqus() {
  const envBat = process.env.ABAQUS_BAT;
  const guesses = [
    ...(envBat ? [envBat] : []),
    'D:\\SIMULIA\\Commands\\abaqus.bat',
    'C:\\SIMULIA\\Commands\\abaqus.bat',
    path.join('D:', 'SIMULIA', 'Commands', 'abaqus.bat'),
    path.join('C:', 'SIMULIA', 'Commands', 'abaqus.bat'),
  ];
  const seen = new Set();
  const candidates = guesses.filter((g) => {
    const k = path.resolve(g);
    if (seen.has(k)) return false;
    seen.add(k);
    return existsSync(g);
  });
  // PATH 上的 abaqus/abaqus.bat 优先（若存在）
  const pathHit = await tryBat('abaqus', ['information=release'], 15000);
  if (pathHit) return extractAbaqusVersion(pathHit);
  for (const g of candidates) {
    const out = await tryBat(g, ['information=release'], 15000);
    if (out) return extractAbaqusVersion(out);
  }
  return null;
}

function extractAbaqusVersion(line) {
  // 只 tryBat 返回首行；首行可能是 "Abaqus JOB abaqus"——需完整输出
  // 由 detectAbaqus 的 tryBat 封装改为完整输出后提取
  const m = /^Abaqus\s+\d{4}\b.*$/im.exec(line);
  return m ? m[0].trim() : line;
}

/** 完整输出版（供 detectAbaqus 升级：取多行） */
async function tryBatFull(pathBat, args, timeoutMs = 15000) {
  try {
    const { stdout, stderr } = await execFileAsync('cmd.exe', ['/c', pathBat, ...args], {
      shell: false, timeout: timeoutMs, windowsHide: true, env: sanitizedEnv(),
    });
    return `${stdout ?? ''}\n${stderr ?? ''}`;
  } catch {
    return null;
  }
}

export async function detectAbaqusFull() {
  const envBat = process.env.ABAQUS_BAT;
  const guesses = [
    ...(envBat ? [envBat] : []),
    'D:\\SIMULIA\\Commands\\abaqus.bat',
    'C:\\SIMULIA\\Commands\\abaqus.bat',
    path.join('D:', 'SIMULIA', 'Commands', 'abaqus.bat'),
    path.join('C:', 'SIMULIA', 'Commands', 'abaqus.bat'),
  ];
  const seen = new Set();
  const candidates = guesses.filter((g) => {
    const k = path.resolve(g);
    if (seen.has(k)) return false;
    seen.add(k);
    return existsSync(g);
  });
  // 先试 PATH
  const viaPath = await tryBatFull('abaqus', ['information=release']);
  if (viaPath) {
    const ver = extractAbaqusVersion(viaPath);
    if (ver) return ver;
  }
  for (const g of candidates) {
    const out = await tryBatFull(g, ['information=release']);
    if (!out) continue;
    const ver = extractAbaqusVersion(out);
    if (ver) return ver;
  }
  return null;
}

// ── COMSOL（盘上存在性，避免 JVM 挂起）────────────────
export async function detectComsol() {
  const envBatch = process.env.COMSOL_BATCH || process.env.COMSOL_COMPILE;
  const roots = [
    ...(envBatch ? [path.dirname(path.dirname(path.dirname(path.resolve(envBatch))))] : []),
    'D:\\Program Files\\COMSOL',
    'C:\\Program Files\\COMSOL',
    'D:\\Program Files\\COMSOL Multiphysics',
    'C:\\Program Files\\COMSOL Multiphysics',
    path.join(os.homedir(), 'Program Files', 'COMSOL'),
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    let ents = [];
    try { ents = readdirSync(root); } catch { continue; }
    for (const ent of ents) {
      for (const exeName of ['comsolbatch.exe', 'comsol.exe', 'comsolcompile.exe']) {
        const exe = path.join(root, ent, 'Multiphysics', 'bin', 'win64', exeName);
        if (!existsSync(exe)) continue;
        // 不调用 -version（JVM >12s）；由目录名解析版本
        const ver = parseComsolVersionFromDir(ent) || 'COMSOL (installed)';
        return `${ver} (${exeName})`;
      }
    }
  }
  // env 显式指定的 exe
  if (envBatch && existsSync(envBatch)) {
    return `COMSOL (installed) (${path.basename(envBatch)})`;
  }
  // PATH 短超时兜底（未命中安装目录时）
  const viaPath = await tryVersion('comsol', ['-version'], 3000);
  return viaPath;
}

export function parseComsolVersionFromDir(dirName) {
  // COMSOL62 → COMSOL 6.2
  const m = /^COMSOL(\d)(\d+)$/i.exec(dirName);
  if (m) return `COMSOL ${m[1]}.${m[2]}`;
  const m2 = /(\d)\.(\d+)/.exec(dirName);
  if (m2) return `COMSOL ${m2[1]}.${m2[2]}`;
  return null;
}

// ── OpenFOAM（仅解析 stdout，忽略 WSL UTF-16LE 噪音）───
export async function detectOpenfoam() {
  const local = await tryVersion('simpleFoam', ['-help'], 10000);
  if (local) return local;
  if (process.platform === 'win32') {
    const cmd = 'command -v simpleFoam || ls -d /opt/openfoam*/bin/simpleFoam /opt/openfoam* 2>/dev/null | head -1';
    try {
      const { stdout } = await execFileAsync('wsl.exe', ['-e', 'sh', '-lc', cmd], {
        shell: false,
        timeout: 20000,
        windowsHide: true,
        env: sanitizedEnv(),
      });
      // 完全忽略 stderr（WSL localhost 代理 UTF-16LE 噪音）
      const cleaned = String(stdout ?? '').replace(/\0/g, '');
      const line = cleaned.split(/\r?\n/).map((l) => l.trim())
        .find((l) => /\/opt\/openfoam\S*|simpleFoam/i.test(l));
      if (line) {
        return `WSL OpenFOAM (${line})`;
      }
    } catch {
      /* 无 WSL 或超时 */
    }
  }
  return null;
}

// ── 汇总（Promise.all 并行）────────────────────────────
export async function probeLocalToolchain() {
  const [pyVer, gmshVer, abqVer, ofVer, comsolVer] = await Promise.all([
    detectPython(),
    detectGmsh(),
    detectAbaqusFull(),
    detectOpenfoam(),
    detectComsol(),
  ]);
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
