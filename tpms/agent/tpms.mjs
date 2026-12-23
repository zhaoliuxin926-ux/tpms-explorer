#!/usr/bin/env node
// tpms.mjs —— TPMS Agent CLI（M0：纯数学层，无浏览器依赖）
//
// 定位：专业 Agent 路线的工具层起点——把平台确定性内核暴露为可脚本化命令。
// 诚实边界（继承项目文化）：本层只做材料级数学近似，几何相关指标
//（比表面积/渗透率/孔径）需网格管线，属 M1 范围，此处不臆造。
//
// 用法：
//   node tpms.mjs list
//   node tpms.mjs estimate --type gyroid --porosity 0.65 [--material tc4] [--json]
import { loadCore } from './core-loader.mjs';
import { writeFileSync, existsSync, readFileSync, renameSync, statSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// ── A2 孔隙率精确求解器（解析积分口径 + 一轮割线校正）──
// 方法对标 RegionTPMS（SoftwareX 2021）：在解析曲面上数值积分求 iso*，使
// 解析孔隙率 = 目标；再经网格实测做一轮割线校正（补偿 surface-nets 网格
// 体积损耗）。确定性：固定种子 LCG，同参数输出逐位一致。
let _lcg = 0x9e3779b9;
function _rnd() { _lcg = (_lcg * 1664525 + 1013904223) >>> 0; return _lcg / 4294967296; }

function porAnalytic(core, type, iso, W, N = 200000, isoGrad = null) {
  // 数学单一来源：core.porAnalytic（platform/src/core/porosity-solver.ts），
  // 避免 CLI/UI 两套 MC 积分漂移。core 由 loadCore() 注入。
  const f = core.getTpmsFunction(type);
  return core.porAnalytic(f, iso, W, N, isoGrad);
}

/** C1 三区平台折线：values → [z, off] stops（n 平台等距中心 + 过渡带 half=band/2 线性过渡，z 域 [-1,1]）。
 *  例 values=[-0.1,0,0.1] band=0.4 → 平台 0（z∈[-1,-0.2]）→ 过渡 → 平台 0.6 带宽 → 过渡 → 平台 a2。
 *  折线点恒升序（边界钳制后可能产生相邻等值点，插值区间不存在除零）。 */
function gradStops(values, band) {
  const n = values.length;
  const half = Math.max(0, Math.min(band / 2, 1 / (n - 1)));
  const stops = [[-1, values[0]]];
  for (let i = 1; i < n; i++) {
    const c = -1 + (2 * i) / (n - 1);
    const lo = Math.max(-1, c - half), hi = Math.min(1, c + half);
    if (lo > stops[stops.length - 1][0]) stops.push([lo, values[i - 1]]);
    if (hi > stops[stops.length - 1][0]) stops.push([hi, values[i]]);
  }
  if (1 > stops[stops.length - 1][0]) stops.push([1, values[n - 1]]);
  return stops;
}

/** 解析 --iso-grad 参数："<v0,v1,...>[@band]"（z 向三区平台+过渡带；band 默认 0.4）。
 *  返回 buildSurface/porAnalytic 同构的 { dir:'z', stops } 结构。 */
function parseIsoGrad(str, usage) {
  const m = String(str ?? '').match(/^(-?[\d.]+(?:\s*,\s*-?[\d.]+)+)(?:@([\d.]+))?$/);
  if (!m) die(`--iso-grad 格式须为 "<v0,v1,...>[@band]"，如 -0.1,0,0.1@0.4（z 向梯度，值=各平台 iso 偏移）`, usage);
  const values = m[1].split(',').map(Number);
  if (values.some((v) => !Number.isFinite(v))) die('--iso-grad 值须全为有限数字', usage);
  if (values.some((v) => v < -1.5 || v > 1.5)) die('--iso-grad 平台值须在 [-1.5, 1.5]（超出平台 iso 可用域）', usage);
  if (values.length < 2 || values.length > 6) die('--iso-grad 须 2~6 个平台值（1 值无梯度意义；>6 超出支架语义）', usage);
  const band = m[2] !== undefined ? Number(m[2]) : 0.4;
  if (!Number.isFinite(band) || band < 0 || band > 2) die('--iso-grad 过渡带 band 须 0 ≤ b ≤ 2', usage);
  return { dir: 'z', stops: gradStops(values, band), values, band };
}

/** 解析 --hybrid 参数（C1 第二批异族拼接）："<typeB>[:<blend>[:<center>[:<width>[:<axis>]]]]"。
 *  blend ∈ linear|sigmoid（默认 linear=两区平台+线性过渡带——凸组合场连续，零面闭合⇒跨族水密缝合）；
 *  axis ∈ x|y|z|radial（默认 x）。返回 BuildParams.hybrid 同构对象（enabled: true）。 */
function parseHybrid(str, usage) {
  const parts = String(str ?? '').split(':');
  const typeB = parts[0] ?? '';
  if (!BUILTIN_TYPES.includes(typeB)) die(`--hybrid typeB "${typeB}" 不在 ${BUILTIN_TYPES.join('/')}`, usage);
  const blendFunction = parts[1] === undefined || parts[1] === '' ? 'linear' : parts[1];
  if (blendFunction !== 'linear' && blendFunction !== 'sigmoid') die('--hybrid blend 须 linear|sigmoid', usage);
  const blendCenter = parts[2] === undefined || parts[2] === '' ? 0 : Number(parts[2]);
  if (!Number.isFinite(blendCenter) || blendCenter < -1 || blendCenter > 1) die('--hybrid center 须 -1 ≤ c ≤ 1（phys 域）', usage);
  const blendWidth = parts[3] === undefined || parts[3] === '' ? 0.6 : Number(parts[3]);
  if (!Number.isFinite(blendWidth) || blendWidth <= 0 || blendWidth > 2) die('--hybrid width 须 0 < w ≤ 2', usage);
  const axis = parts[4] === undefined || parts[4] === '' ? 'x' : parts[4];
  if (!['x', 'y', 'z', 'radial'].includes(axis)) die('--hybrid axis 须 x|y|z|radial', usage);
  return { enabled: true, typeB, blendFunction, blendCenter, blendWidth, axis };
}

// iso* 跨进程缓存：固定种子 + 固定样本数下 iso*(type,pf) 是确定值，按 key 落盘复用
// （审查 2 节：省 ~0.2s/次；确定性语义不变——同 key 必命中同一结果）。
// key 含四要素（2026-09-06 终审加固）：类型|目标孔隙率|权重|公式指纹(源哈希:样本数)——
// 公式实现或样本量变更后旧缓存自动失活，不静默命中陈旧 iso*。
const ISO_CACHE = new URL('./.iso-cache.json', import.meta.url);
const ISO_CACHE_TMP = new URL('./.iso-cache.json.tmp', import.meta.url);
const MC_BISECT_N = 60000; // 终审实测 30k 固定种子噪声最差 0.235pp 超宣称口径，60k 减半仍省一半采样

/** 解析预编译核心（独立打包态）；与 core-loader.resolvePrebundledCore 同语义 */
function resolvePrebundledCoreFile() {
  const envPath = process.env.TPMS_PREBUNDLED_CORE;
  if (envPath && existsSync(envPath)) return envPath;
  const sibling = new URL('./tpms-core.bundle.mjs', import.meta.url);
  const src = new URL('../tpms-platform/src', import.meta.url);
  if (existsSync(fileURLToPath(sibling)) && !existsSync(fileURLToPath(src))) {
    return fileURLToPath(sibling);
  }
  return null;
}

/** 指纹源：优先源码；独立态改对预编译 bundle 取 sha1（避免 nosrc:nosolver 静态键撞缓存） */
function fingerprintOf(srcUrl, prebundledFile, fallbackTag) {
  try {
    const src = readFileSync(srcUrl);
    return createHash('sha1').update(src).digest('hex').slice(0, 8);
  } catch {
    if (prebundledFile) {
      try {
        const bundle = readFileSync(prebundledFile);
        return 'b' + createHash('sha1').update(bundle).digest('hex').slice(0, 8);
      } catch { /* fall through */ }
    }
    return fallbackTag;
  }
}

let _formulaFp = null;
function formulaFingerprint() {
  if (_formulaFp) return _formulaFp;
  const pre = resolvePrebundledCoreFile();
  _formulaFp = fingerprintOf(
    new URL('../tpms-platform/src/core/tpms-functions.ts', import.meta.url),
    pre,
    'nosrc',
  );
  return _formulaFp;
}
// 【2026-10-03 结构化防毒】求解器源码哈希掺 key：porosity-solver.ts（solveIsoAnalytic/
// fieldRange/porAnalytic 的唯一实现源，经 core-loader 打包进本 CLI）任何改动→指纹变→
// 旧条目自动失活。终结"改求解器忘 bump 手动版本号"事故形态（v2→v3 缝 band 事故的教训）。
let _solverFp = null;
function solverFingerprint() {
  if (_solverFp) return _solverFp;
  const pre = resolvePrebundledCoreFile();
  _solverFp = fingerprintOf(
    new URL('../tpms-platform/src/core/porosity-solver.ts', import.meta.url),
    pre,
    'nosolver',
  );
  return _solverFp;
}

/** 缓存落盘路径：目录只读时安全降级 os.tmpdir() */
function isoCachePaths() {
  try {
    const dir = dirname(fileURLToPath(import.meta.url));
    const probe = join(dir, '.iso-cache.probe');
    writeFileSync(probe, '1');
    rmSync(probe, { force: true });
    return {
      cache: ISO_CACHE,
      tmp: ISO_CACHE_TMP,
    };
  } catch {
    const t = tmpdir();
    return {
      cache: pathToFileURL(join(t, 'tpms-iso-cache.json')),
      tmp: pathToFileURL(join(t, 'tpms-iso-cache.json.tmp')),
    };
  }
}
const ISO_PATHS = isoCachePaths();
function solveIsoAnalytic(core, type, target, W, isoGrad = null) {
  const gradKey = isoGrad ? 'G' + JSON.stringify(isoGrad.stops) : '';
  // 键构成：类型|目标|权重|公式指纹:求解器指纹（两个指纹均盖源码——公式/求解器/样本数
  // 任何源级变化都会改指纹，结构性失活旧条目；不再拼独立样本数段——core 侧 N 变化会
  // 随 solverFingerprint 失活，独立常量反而可能脱钩撒谎。P4 自审收尾）
  const key = `${type}|${target.toFixed(6)}|${W.join(',')}|${formulaFingerprint()}:${solverFingerprint()}${gradKey}`;
  let cache = {};
  try { cache = JSON.parse(readFileSync(ISO_PATHS.cache, 'utf8')); } catch { /* 首次无缓存 */ }
  if (cache[key]) return cache[key];
  // 【复审 L1 归一】数学单一来源=core.solveIsoAnalytic（porosity-solver.ts）——此前 CLI
  // 内嵌手工拷贝，"只改 core 修 bug"时 CLI 漂移（指纹盖 core 源却盖不住拷贝，键声称新
  // 值是旧行为）。CLI 现在只是磁盘缓存壳：miss 即调 core，键/值同源。
  const result = core.solveIsoAnalytic(core.getTpmsFunction(type), target, W, isoGrad ?? undefined, `cli:${type}`);
  cache[key] = result;
  // 原子写（终审：直写被并发/中断截断会丢整个缓存）：temp + rename
  try { writeFileSync(ISO_PATHS.tmp, JSON.stringify(cache, null, 1)); renameSync(ISO_PATHS.tmp, ISO_PATHS.cache); } catch { /* 只读环境忽略 */ }
  return result;
}

/**
 * 精确孔隙率求解：解析求根 iso* → build → 网格实测 → 一轮割线校正。
 * 已知物理边界（实测登记）：R48 网格对 iso 的响应含不可约非线性（顶点投影
 * 混沌敏感性），单轮后 diamond ~5pp / gyroid ~2pp；R96 ≤0.1pp。
 */
function solveExactPorosity(core, type, pf, R, buildOnce, isoGrad = null, correctionThreshold = 0.005) {
  const W = core.getDefaultWeights(type);
  _lcg = 0x9e3779b9; // 每次求解重置种子：确定性
  const { iso, slope, band } = solveIsoAnalytic(core, type, pf, W, isoGrad);
  const [bLo, bHi] = band ?? [-1.6, 1.6];
  // 割线校正的反馈量走 core.correctionFeedback（2026-12-20）：闭合网格用统一绕向后的体积（与导出 STL
  // 同源），非闭合网格保持定向前口径——后者的体积不可信、基线结局是不交付，不因口径切换改写（否则
  // lidinoid/dg R48 会由拒产变为交付偏离目标 6–16pp 的网格、dd R48 由可产变拒产）
  let cur = iso;
  let res = buildOnce(cur);
  let est = core.correctionFeedback(res);
  const trace = [{ iso: cur, est }];
  if (Math.abs(est - pf) > correctionThreshold && Number.isFinite(slope) && Math.abs(slope) > 1e-6) {
    let next = cur + (pf - est) / slope;
    next = Math.max(bLo, Math.min(bHi, next - cur > 0.35 ? cur + 0.35 : next < cur - 0.35 ? cur - 0.35 : next));
    const res2 = buildOnce(next);
    // 低分辨率下网格损耗因子随 iso 漂移，割线可能过冲——变差则回退直出
    if (Math.abs(core.correctionFeedback(res2) - pf) < Math.abs(est - pf)) {
      res = res2; est = core.correctionFeedback(res2);
      trace.push({ iso: next, est });
      cur = next;
    }
  }
  return { res, est, isoUsed: cur, trace };
}


const BUILTIN_TYPES = ['gyroid', 'diamond', 'schwarz', 'neovius', 'iwp', 'frd', 'lidinoid', 'splitp', 'octo', 'karcher', 'fks', 'fky', 'gprime', 'fcks', 'dprime', 'dp', 'dd', 'dg', 'fcky', 'cdd', 'slotp', 'fs', 'qstar', 'ws', 'strutbcc', 'strutoctet'];
const MATERIAL_LABELS = { tc4: 'Ti-6Al-4V', polymer: 'PLLA/PLA', thermal: '高导热复合材料(≈Al-SiC)' };
const STRUCTURE_MODES = ['solid_network', 'shell', 'gradient_shell'];
const CONTAINER_SHAPES = ['cube', 'cylinder'];

const core = await loadCore();

const BOOL_FLAGS = new Set(['json', 'help']);

function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) { a._.push(t); continue; }
    if (t.includes('=')) { // --key=value 形式
      const eq = t.indexOf('=');
      a[t.slice(2, eq)] = t.slice(eq + 1);
      continue;
    }
    const key = t.slice(2);
    if (BOOL_FLAGS.has(key)) { a[key] = true; continue; } // 布尔开关不吞值
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[key] = true;
    else { a[key] = next; i++; }
  }
  return a;
}

function SAFE_OUT_BASENAME(p) {
  // 拒路径穿越；合法绝对路径（tmpdir 等）原样保留
  if (typeof p !== 'string' || !p) return p;
  if (p.includes('..') || p.includes('\0')) {
    console.error('✗ --out 禁止路径穿越（..）');
    process.exit(2);
  }
  return p;
}
function die(msg, usage = '') {
  console.error('✗ ' + msg);
  if (usage) console.error(usage);
  process.exit(2);
}

function cmdList(json) {
  const types = BUILTIN_TYPES.map((t) => {
    const { C1 } = core.gibsonAshby(1, t); // ρ̄=1 退化为常数本身
    return { type: t, C1, anisotropy: core.getAnisotropy(t) };
  });
  const materials = Object.fromEntries(Object.entries(core.BASE_MODULUS).map(([k, gpa]) => [
    k, { label: MATERIAL_LABELS[k], modulusGPa: gpa, yieldMPa: core.BASE_YIELD_STRENGTH[k] },
  ]));
  const out = {
    types,
    materials,
    model: { E: 'E*/Es = C1·ρ̄²', sigma: 'σ*/σs = C2·ρ̄^1.5（C2=0.3）', refs: 'Abueidda 2017 / Maskery 2018 / Berger 2017' },
    boundary: '材料级近似；几何相关指标需 M1 网格管线',
  };
  if (json) { console.log(JSON.stringify(out, null, 2)); return; }
  console.log('内置曲面（C1 = Gibson-Ashby 刚度系数，anisotropy = 方向模量比）：');
  for (const t of types) console.log(`  ${t.type.padEnd(10)} C1=${t.C1.toFixed(2)}  anisotropy=${t.anisotropy}`);
  console.log('基体材料：');
  for (const [k, m] of Object.entries(materials)) console.log(`  ${k.padEnd(10)} E=${m.modulusGPa} GPa  σ=${m.yieldMPa} MPa  (${m.label})`);
}

function cmdEstimate(a, json) {
  const usage = '用法: node tpms.mjs estimate --type <曲面> --porosity <0~1 或百分数> [--material tc4|polymer|thermal] [--json]';
  if (a._.length) die(`多余的位置参数 "${a._.join(' ')}"（选项请用 --key value 或 --key=value）`, usage);
  const type = String(a.type ?? '');
  if (!BUILTIN_TYPES.includes(type)) {
    die(`未知曲面类型 "${type}"，可选: ${BUILTIN_TYPES.join(' ')}（custom 公式沙箱属后续里程碑）`, usage);
  }
  const p = Number(a.porosity);
  if (!Number.isFinite(p)) die('porosity 必须是数字', usage);
  const pf = p > 1 ? p / 100 : p; // 与平台同口径：>1 视为百分数
  if (pf < 0 || pf >= 1) die(`孔隙率 ${pf} 越界，须 0 ≤ p < 1`, usage);
  const material = String(a.material ?? 'tc4');
  if (!(material in core.BASE_MODULUS)) {
    die(`未知材料 "${material}"，可选: ${Object.keys(core.BASE_MODULUS).join(' ')}`, usage);
  }

  const rel = 1 - pf;
  const { E_Es, sigma_Es, C1 } = core.gibsonAshby(rel, type);
  const C2 = core.gibsonAshby(1, type).sigma_Es; // ρ̄=1 → C2
  const out = {
    command: 'estimate',
    type,
    porosity: pf,
    porosityPercent: pf * 100,
    relativeDensity: rel,
    material,
    materialLabel: MATERIAL_LABELS[material],
    E_over_Es: E_Es,
    youngsModulusGPa: E_Es * core.BASE_MODULUS[material],
    sigma_over_sigmas: sigma_Es,
    yieldStrengthMPa: sigma_Es * core.BASE_YIELD_STRENGTH[material],
    C1,
    C2,
    plateau_over_sigmas: core.plateauStress ? core.plateauStress(rel, type) : undefined,
    plateauStrengthMPa: core.plateauStress && core.plateauStress(rel, type) !== undefined
      ? core.plateauStress(rel, type) * core.BASE_YIELD_STRENGTH[material] : undefined,
    anisotropy: core.getAnisotropy(type),
    model: type === 'gyroid' || type === 'diamond'
      ? `FEA 标定幂律（network ${type}，STL 实测密度口径+名义→实测幂律映射；k≥2 域 ρ̄∈[0.3,0.5]）: ` +
        (type === 'gyroid'
          ? 'E*/Es=0.9914·ρ̂^2.2028, σ*/σs=0.54·ρ̂^2.02 (Rp0.2), 平台σ*=1.64·ρ̂^2.41'
          : 'E*/Es=0.7871·ρ̂^2.0709') +
        '（ρ̂=κ·ρ̄^γ 把 MC 弦截断畸变从物理指数分离，2026-11-04 Gemini 签发）'
      : 'Gibson-Ashby 开孔泡沫近似: E*/Es=C1·ρ̄², σ*/σs=C2·ρ̄^1.5',
    feaCalibration: type === 'gyroid'
      ? '【2026-11-04 口径换代（Gemini 签发）】实测口径 0.9914·ρ̂^2.2028（名义对照 1.02·ρ̄^2.25=Q2 前旧口径；STL 实测密度三点拟合+指数 CI95=±0.081）。GA 对照值（更旧口径）：E*/Es=0.38·ρ̄²=' + (0.38 * rel * rel).toFixed(4) + '。详见 docs/fea-calibration.md'
      : type === 'diamond'
        ? '【2026-11-04 口径换代（Gemini 签发）】实测口径 0.7871·ρ̂^2.0709（p50 放行证据链闭合：|ΔE*|=0.0006%；名义对照 0.851·ρ̄^2.198；GA 旧口径 0.42·ρ̄²=' + (0.42 * rel * rel).toFixed(4) + '）。详见 docs/fea-calibration.md'
        : undefined,
    boundary: '几何相关指标（比表面积/渗透率/孔径/各向异性刚度张量）需网格管线，M1 提供',
  };
  if (json) { console.log(JSON.stringify(out, null, 2)); return; }
  console.log('TPMS 力学估算（Gibson-Ashby 开孔泡沫近似）');
  console.log(`  曲面类型    ${out.type}`);
  console.log(`  孔隙率      ${(pf * 100).toFixed(1)}%（相对密度 ρ̄ = ${rel}）`);
  console.log(`  基体材料    ${material}（${out.materialLabel}）`);
  console.log('  ───────────────────────────────');
  console.log(`  E* / Es     = ${E_Es.toFixed(6)}`);
  console.log(`  E*          = ${out.youngsModulusGPa.toFixed(3)} GPa`);
  console.log(`  σ* / σs     = ${sigma_Es.toFixed(6)}`);
  console.log(`  σ*          = ${out.yieldStrengthMPa.toFixed(1)} MPa`);
  console.log(`  各向异性比  ${out.anisotropy}`);
  console.log('  ───────────────────────────────');
  if (out.feaCalibration) console.log('  FEA标定: ' + out.feaCalibration);
  console.log('  边界: ' + out.boundary);
}

// ── M1 几何闭环：参数 → 体素场 → Surface Nets → STL（不经浏览器）──────────
// 自检口径与 .verify/mesh_audit.mjs 同源：开放边/非流形/退化面三硬指标，任一非零
// 即判失败且【不产出 STL】——水密门不过不交货。
// 2026-10-24 审查 #7：auditMeshIndices 提炼至平台 src/core/mesh-audit.ts（单一真源，
// UI 导出门同口径消费）；本文件经 core-loader 桥调用，本地副本已删。

// ── B-t4.0 M4 内环自校正：solve 命令 ──
// 闭环语义：解析求根 → build → 网格实测 → 校正 iso → 重复，直至收敛或判定不可达。
// 可达性判定（诚实边界）：iso 触界 / 连续两轮无改善 ⇒ 该分辨率下物理不可达，
// 输出结构化诊断（非静默放弃），退出码 3。

function cmdSolve(a, json) {
  const usage = '用法: node tpms.mjs solve --type <曲面> --porosity <0~1|百分数> [--resolution 64] [--periods 6] [--tolerance 0.01] [--max-rounds 5] [--container cube|cylinder] [--mode solid_network|shell|gradient_shell] [--out 文件.stl] [--json]';
  if (a._.length) die(`多余的位置参数 "${a._.join(' ')}"`, usage);
  const type = String(a.type ?? '');
  if (!BUILTIN_TYPES.includes(type)) die(`未知曲面类型 "${type}"，可选: ${BUILTIN_TYPES.join(' ')}`, usage);
  const p = Number(a.porosity);
  if (!Number.isFinite(p)) die('porosity 必须是数字', usage);
  const pf = p > 1 ? p / 100 : p;
  if (pf < 0.05 || pf >= 1) die(`孔隙率 ${pf} 越界，须 0.05 ≤ p < 1`, usage);
  const periods = a.periods === undefined ? 6 : Number(a.periods);
  if (!Number.isInteger(periods) || periods < 1 || periods > 12) die('periods 须为 1~12 整数', usage);
  const resolution = a.resolution === undefined ? 64 : Number(a.resolution);
  if (!Number.isInteger(resolution) || resolution < 48 || resolution > 128) die('resolution 须为 48~128 整数', usage);
  const container = String(a.container ?? 'cube');
  if (!CONTAINER_SHAPES.includes(container)) die(`未知容器 "${container}"`, usage);
  const mode = String(a.mode ?? 'solid_network');
  if (!STRUCTURE_MODES.includes(mode)) die(`未知结构模式 "${mode}"`, usage);
  const tolerance = a.tolerance === undefined ? 0.01 : Number(a.tolerance);
  if (!Number.isFinite(tolerance) || tolerance <= 0 || tolerance > 0.2) die('tolerance 须为 0 < t ≤ 0.2', usage);
  const maxRounds = a['max-rounds'] === undefined ? 5 : Number(a['max-rounds']);
  if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 8) die('max-rounds 须为 1~8 整数', usage);
  const isoGrad = a['iso-grad'] !== undefined ? parseIsoGrad(a['iso-grad'], usage) : null;
  const isoGrad0 = isoGrad ? { dir: 'z', stops: isoGrad.stops } : null;
  if (isoGrad && mode !== 'solid_network') die('--iso-grad 暂仅支持 solid_network 模式', usage);
  const hybridS = a.hybrid !== undefined ? parseHybrid(a.hybrid, usage) : null;
  if (hybridS && isoGrad) die('--hybrid 与 --iso-grad 暂不支持组合', usage);
  if (hybridS && mode !== 'solid_network') die('--hybrid 暂仅支持 solid_network 模式', usage);

  const buildOnce = (iso) => {
    core.globalBufferPool.reset();
    return core.buildSurface({
      type, iso, periods, resolution, targetPorosity: undefined,
      weights: core.getDefaultWeights(type), structureMode: mode, containerShape: container,
      thickness: 1.0, gradientDir: 'z',
      customFormula: '', preview: false, isoGrad,
      hybrid: hybridS ?? { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1 },
    }, core.globalBufferPool);
  };

  _lcg = 0x9e3779b9;
  const W = core.getDefaultWeights(type);
  const { iso: iso0, slope, band: solBand } = solveIsoAnalytic(core, type, pf, W, isoGrad0);
  const [bandLo, bandHi] = solBand ?? [-1.6, 1.6];

  const trace = [];
  let iso = iso0, est = NaN, res = null, audit = null, best = null;
  let unreachable = null, prevDev = Infinity, stall = 0;
  let round = 0;

  for (; round < maxRounds; round++) {
    try {
      res = buildOnce(iso);
    } catch (e) {
      unreachable = { reason: 'build_throw', detail: String(e?.message ?? e), iso };
      break;
    }
    if (res.type === 'error' || !res.positions) {
      unreachable = { reason: 'build_error', detail: String(res.message ?? res.type), iso };
      break;
    }
    audit = core.auditMeshIndices(res.positions, res.indices);
    est = res.porosityEstimate;
    const dev = Math.abs(est - pf);
    const wt = audit.openEdges === 0 && audit.nonManifoldEdges === 0 && audit.degenTris === 0;
    trace.push({ round, iso: +iso.toFixed(6), est: +est.toFixed(6), deviation: +dev.toFixed(6), watertight: wt });
    // best 只记水密轮：不可达诊断的备选建议必须指向网格表示可靠的 iso
    if (wt && (!best || dev < best.deviation)) best = { iso: +iso.toFixed(6), est: +est.toFixed(6), deviation: +dev.toFixed(6) };

    // 水密门前移（与 mesh 同承诺：水密不过不交货、不继续迭代——网格表示已不可信）。
    // 【终审修复】此前只查 nm/degen 漏掉 openEdges，且收敛交付前无水密检查，
    // 曾静默交付 12.1MB 非水密 STL（gyroid R64 第 3 轮 open>0 实录）
    if (!wt) {
      unreachable = { reason: 'water_tightness', detail: `open=${audit.openEdges} nm=${audit.nonManifoldEdges} degen=${audit.degenTris}（该分辨率/孔隙率/iso 组合网格表示不可靠）`, iso };
      break;
    }
    if (dev <= tolerance) break;
    // 收敛停滞：连续两轮校正无改善
    if (round > 0 && dev >= prevDev - 1e-9) stall++;
    else stall = 0;
    if (stall >= 1 && round >= 2) {
      unreachable = { reason: 'stall', detail: `校正无改善（dev=${dev.toFixed(4)}），保守早退防震荡；该分辨率下物理受限`, iso };
      break;
    }
    prevDev = dev;

    // 校正：首轮解析斜率，之后两点割线（数值历史，非字符串解析）
    let slopeUse = slope;
    if (trace.length >= 2) {
      const [p1, p2] = trace.slice(-2);
      const den = (p2.est - p1.est) / (p2.iso - p1.iso);
      if (Number.isFinite(den) && Math.abs(den) > 1e-6) slopeUse = den;
    }
    let next = iso + (pf - est) / slopeUse;
    const step = Math.max(-0.35, Math.min(0.35, next - iso));
    next = iso + step;
    if (next <= bandLo || next >= bandHi) {
      unreachable = { reason: 'iso_boundary', detail: `iso 触界 ${next.toFixed(3)}（目标在该分辨率下不可达）`, iso };
      break;
    }
    iso = next;
  }

  // 结构化诊断
  if (!unreachable && (round >= maxRounds) && Math.abs(est - pf) > tolerance) {
    unreachable = { reason: 'max_rounds', detail: `${maxRounds} 轮未收敛（best 偏差 ${(best.deviation * 100).toFixed(2)}pp）`, iso };
  }
  // 收敛但水密不达标（理论上前向门已拦，双保险）
  if (!unreachable && !(audit && audit.openEdges === 0 && audit.nonManifoldEdges === 0 && audit.degenTris === 0)) {
    unreachable = { reason: 'water_tightness', detail: '收敛但水密指标非零（双保险拦截止产出）', iso };
  }

  const suggestions = [];
  if (unreachable) {
    if (resolution < 96) suggestions.push(`提高 --resolution 96（当前 ${resolution}；孔隙率偏差随分辨率收敛）`);
    if (pf < 0.15) suggestions.push('孔隙率目标过接近全实心，建议 ≥0.15 或改用 shell 模式');
    if (pf > 0.9) suggestions.push('孔隙率目标过接近全空，建议 ≤0.9');
    suggestions.push(`best: iso=${best ? best.iso : '—'} est=${best ? (best.est * 100).toFixed(2) + '%' : '—'}`);
  }

  const out = {
    command: 'solve', type, porosity: pf, periods, resolution, container, mode,
    tolerance, maxRounds, rounds: trace.length,
    isoGrad: isoGrad ? { values: isoGrad.values, band: isoGrad.band } : undefined,
    reachable: !unreachable,
    unreachable: unreachable ?? undefined,
    best, trace,
    porosityEstimate: est,
    porosityDeviation: est === est ? Math.abs(est - pf) : NaN,
    watertight: audit ? (audit.openEdges === 0 && audit.nonManifoldEdges === 0 && audit.degenTris === 0) : false,
    boundary: 'solve = 解析求根起点 + 网格实测闭环校正；不可达时输出结构化诊断而非静默放弃',
    lastAuditCounts: audit,
  };

  if (unreachable) {
    out.suggestions = suggestions;
    if (json) console.log(JSON.stringify(out, null, 2));
    console.error(`✗ 不可达: ${unreachable.reason} — ${unreachable.detail}` + (suggestions.length ? `
  建议: ${suggestions.join('; ')}` : ''));
    process.exit(3);
  }

  const outFile = String(a.out ?? `tpms-${type}-p${Math.round(pf * 100)}-solved.stl`);
  const stl = core.buildBinarySTL(res.positions, res.indices, core.wcToMmFactor(periods), res.normals);
  writeFileSync(outFile, Buffer.from(stl));
  out.file = outFile;
  out.fileBytes = stl.byteLength;
  if (json) { console.log(JSON.stringify(out, null, 2)); return; }
  console.log('TPMS 闭环求解（解析求根起点 + 网格实测自校正）');
  console.log(`  目标/收敛    ${(pf * 100).toFixed(1)}% → 实测 ${(est * 100).toFixed(2)}%（偏差 ${(Math.abs(est - pf) * 100).toFixed(2)}pp ≤ 容差 ${(tolerance * 100).toFixed(1)}pp）`);
  console.log(`  轮次         ${trace.length}（iso: ${trace.map((x) => x.iso).join(' → ')})`);
  console.log(`  水密自检     开放边=${audit.openEdges} 非流形=${audit.nonManifoldEdges} 退化面=${audit.degenTris}（索引空间）`);
  console.log(`  STL 已写入   ${outFile}（${(stl.byteLength / 1024).toFixed(1)} KB）`);
}

// 【2026-12-21 补做批】外部容器产物（slice 层切 / mesh --cfd-polyMesh）的物理尺度口径：显式开关。
// 默认 periods = 既有约定「voxel 域全宽 = periods mm」，既有求解输入不变；container = 容器原文件毫米尺度
//（wc 域全宽 2d，与同命令 STL 及平台层切预览同口径）。不传与显式 periods 等价；没有 --container-mesh 时拒绝。
function parsePhysicalScale(a, hasContainer, usage) {
  const raw = a['physical-scale'];
  if (raw === undefined) return 'periods';
  const v = String(raw);
  if (!['periods', 'container'].includes(v)) die('--physical-scale 须为 periods|container', usage);
  if (!hasContainer) die('--physical-scale 仅与 --container-mesh 组合使用（内建容器的 mm 口径 = 周期数 / --specimen-size）', usage);
  return v;
}

// 【D4 · 2026-12-23】外部容器 + 未显式给 --physical-scale：行为保持默认 periods（兼容路径，既有求解输入不变），
// 但在 stderr 明确告警并列出两种口径的实际域全宽，引导 --physical-scale container。只写 stderr——--json 时 stdout
// 仍是纯 JSON（消费方契约）；显式 --physical-scale periods 视为有意选择，不再告警。
function warnDefaultPhysicalScale(a, psMode, what, periodsMm, containerMm) {
  if (psMode !== 'periods' || a['physical-scale'] !== undefined) return;
  const fmt = (v) => String(Math.round(v * 1e4) / 1e4);
  console.error(`⚠ 外部容器（--container-mesh）未指定 --physical-scale：${what}的 mm 口径沿用默认「periods 约定」`
    + `（voxel 域全宽 = ${fmt(periodsMm)} mm），与容器原文件毫米尺度（域全宽 ${fmt(containerMm)} mm）不同`
    + '——需要与同命令 STL / 平台预览同口径时加 --physical-scale container；显式 --physical-scale periods 可消除本告警');
}

function cmdMesh(a, json) {
  const usage = '用法: node tpms.mjs mesh --type <曲面> --porosity <0~1|百分数> [--periods 6] [--resolution 64] [--container cube|cylinder] [--mode solid_network|shell|gradient_shell] [--porosity-solver exact|legacy] [--specimen-size <总宽mm，默认=periods>] [--out 文件.stl] [--json]（注: 官方容差矩阵标定域 k≤5；k=6 非标定域，薄壁族建议 --periods ≤5；径向双族分区: --region-inner <族> [--region-r 0.55] [--region-blend 0.15]）';
  if (a._.length) die(`多余的位置参数 "${a._.join(' ')}"`, usage);
  const type = String(a.type ?? '');
  if (!BUILTIN_TYPES.includes(type)) die(`未知曲面类型 "${type}"，可选: ${BUILTIN_TYPES.join(' ')}`, usage);
  const p = Number(a.porosity);
  if (!Number.isFinite(p)) die('porosity 必须是数字', usage);
  const pf = p > 1 ? p / 100 : p;
  if (pf < 0.05 || pf >= 1) die(`孔隙率 ${pf} 越界，须 0.05 ≤ p < 1（近全实心的网格无工程意义）`, usage);
  const periods = a.periods === undefined ? 6 : Number(a.periods);
  if (!Number.isInteger(periods) || periods < 1 || periods > 12) die('periods 须为 1~12 整数（上限保证 R≤96 时每周期 ≥8 格）', usage);
  // 尺寸契约（2026-10-24 审查 #1）：总宽基准 --specimen-size，默认=periods（1 period=1mm
  // 旧行为逐位不变）；显式给定后 STL 按总宽缩放，单胞=总宽/periods 为派生披露量
  const specimenSizeMm = a['specimen-size'] === undefined ? periods : Number(a['specimen-size']);
  if (!Number.isFinite(specimenSizeMm) || specimenSizeMm <= 0 || specimenSizeMm > 1000) die('--specimen-size 须为 0 < L ≤ 1000（试样总宽 mm，默认=periods）', usage);
  // 平台缓冲池容量硬约束：N³ > 1e6 即 throw（units.ts 分辨率档位 R≤99）——CLI 上限对齐
  const resolution = a.resolution === undefined ? 64 : Number(a.resolution);
  if (!Number.isInteger(resolution) || resolution < 48 || resolution > 128) die('resolution 须为 48~128 整数', usage);
  const container = String(a.container ?? 'cube');
  if (!CONTAINER_SHAPES.includes(container)) die(`未知容器 "${container}"，可选: ${CONTAINER_SHAPES.join(' ')}`, usage);
  const mode = String(a.mode ?? 'solid_network');
  if (!STRUCTURE_MODES.includes(mode)) die(`未知结构模式 "${mode}"，可选: ${STRUCTURE_MODES.join(' ')}`, usage);
  const isoGradM = a['iso-grad'] !== undefined ? parseIsoGrad(a['iso-grad'], usage) : null;
  if (isoGradM && mode !== 'solid_network') die('--iso-grad 暂仅支持 solid_network 模式', usage);
  const hybridM = a.hybrid !== undefined ? parseHybrid(a.hybrid, usage) : null;
  if (hybridM && isoGradM) die('--hybrid 与 --iso-grad 暂不支持组合（渐变基准下的异族拼接待定案）', usage);
  if (hybridM && a['porosity-solver'] === 'legacy') die('--hybrid 需 exact 求解器（legacy 体素二分无混合语义）', usage);
  if (hybridM && mode !== 'solid_network') die('--hybrid 暂仅支持 solid_network 模式', usage);

  // ── 【M(r) 空间映射径向梯度】（论文几何借鉴，2026-09-15）：--radial-grad K 启用。
  // periods 语义变为域内晶胞数（论文口径直径 12 晶胞）；ta/tb 默认按论文比例折算 L=1mm
  //（论文 L=2.5mm/ta=0.5 → 平台 ta=0.2；tb=nTop 标定表 ×0.4）；设计密度由公式决定（禁二分）
  const RG_TB_TABLE = { 1.25: 0.278, 1.5: 0.322, 1.75: 0.345, 2.0: 0.370 };
  let radialM = null;
  if (a['radial-grad'] !== undefined) {
    const K = Number(a['radial-grad']);
    if (!Number.isFinite(K) || K < 1 || K > 3) die('--radial-grad K 须 1 ≤ K ≤ 3（1=均匀 P 基准；论文序列 1/1.25/1.5/1.75/2）', usage);
    if (type !== 'schwarz') die('--radial-grad 须 --type schwarz（论文口径 P 曲面）', usage);
    if (mode !== 'solid_network') die('--radial-grad 须 --mode solid_network', usage);
    if (container !== 'cube') die('--radial-grad 须 --container cube（立方采样域 + 场内圆柱裁剪——论文 export_stl.py 同方案，绕过壳场×容器交线盲区）', usage);
    if (isoGradM || hybridM) die('--radial-grad 与 --iso-grad/--hybrid 互斥', usage);
    if (a['container-mesh'] !== undefined) die('--radial-grad 与 --container-mesh 互斥（归一化域即映射域）', usage);
    if (periods < 2) die('--radial-grad 须 periods ≥ 2（单周期域无径向梯度意义，与 validateRadialGrad 声明口径对齐）', usage);
    const ta = a.ta === undefined ? 0.2 : Number(a.ta);
    if (!Number.isFinite(ta) || ta <= 0 || ta > 2) die('--ta 须 0 < t ≤ 2 mm（中心壁厚，默认 0.2=论文 0.5 按 L 比例折算）', usage);
    let tb = a.tb === undefined ? (RG_TB_TABLE[K] ?? 0.3) : Number(a.tb);
    if (!Number.isFinite(tb) || tb <= 0 || tb > 2) die('--tb 须 0 < t ≤ 2 mm（边缘壁厚，默认按 nTop 标定表折算）', usage);
    if (K === 1) tb = ta; // K=1 均匀分支 tb 不参与
    // 壁厚体素比守卫（fail-fast，2026-09-15 实测：ta·R/periods≈1 时薄壁自触非流形 6444 边拒产）
    const voxPerWall = (ta * resolution) / periods;
    if (voxPerWall < 2) die(`壁厚体素数不足（ta·R/periods=${voxPerWall.toFixed(2)} < 2）——亚体素壁必致非流形拒产；升 --resolution（如 128）或降 --periods 或增 --ta`, usage);
    radialM = { K, sizeMm: periods, taMm: ta, tbMm: tb };
  }

  // ── 【径向双族分区构型】（bimodal scaffold，2026-09-17）：--region-inner <族> 启用。
  // 内区（r1<rSplit）放 inner 族、外区放 --type 族，过渡带 smoothstep 凸组合
  // （凸组合同号不变性 ⟹ 无额外零面；C1 权重 ⟹ 法线连续——surface-nets 原生管线水密门同标准）。
  // 两族共享 periods/thickness/iso；互斥面与 --radial-grad 同清单。
  // 退化锚：--region-r 1 ⟹ 纯外族；--region-r 0 ⟹ 纯内族（与单族基准逐字节一致，探针用）。
  let regionM = null;
  if (a['region-inner'] !== undefined || a['region-r'] !== undefined || a['region-blend'] !== undefined) {
    if (a['region-inner'] === undefined) die('--region-r/--region-blend 须与 --region-inner 成对出现', usage);
    const inner = String(a['region-inner']);
    if (!BUILTIN_TYPES.includes(inner)) die(`--region-inner 未知曲面族 "${inner}"（可选: ${BUILTIN_TYPES.join(' ')}）`, usage);
    if (inner === type) die(`--region-inner 与 --type 同族（${type}）无分区语义`, usage);
    if (mode !== 'solid_network') die('--region 须 --mode solid_network', usage);
    if (container !== 'cube') die('--region 须 --container cube（分区半径按归一化圆柱半径 r1 定义）', usage);
    if (isoGradM || hybridM || radialM) die('--region 与 --iso-grad/--hybrid/--radial-grad 互斥', usage);
    if (a['container-mesh'] !== undefined) die('--region 与 --container-mesh 互斥', usage);
    const rS = a['region-r'] === undefined ? 0.55 : Number(a['region-r']);
    if (!Number.isFinite(rS) || rS < 0 || rS > 1) die('--region-r 须 0 ≤ r ≤ 1（归一化圆柱半径；0.55 默认；端点值=单族退化锚）', usage);
    const bl = a['region-blend'] === undefined ? 0.15 : Number(a['region-blend']);
    if (!Number.isFinite(bl) || bl < 0.02 || bl > 0.6) die('--region-blend 须 0.02 ≤ b ≤ 0.6（过渡带全宽，归一化域）', usage);
    regionM = { innerType: inner, rSplit: rS, blend: bl };
  }

  const params = {
    type, iso: 0, periods, resolution, targetPorosity: pf,
    weights: core.getDefaultWeights(type), structureMode: mode, containerShape: container,
    thickness: 1.0, gradientDir: 'z',
    customFormula: '', preview: false,
    hybrid: hybridM ?? { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1, axis: 'x' },
    isoGrad: isoGradM ? { dir: 'z', stops: isoGradM.stops } : undefined,
    radialGrad: radialM,
    regionGrad: regionM,
  };
  // ── 【C5 v9.0】mesh 容器：外部流形 STL → 体素 SDF（fail-closed 于非水密输入）──
  // 【红队 A C-1 修复】本段曾在 1314fc7 被宣称实装但补丁静默失败（replace 未命中仍打印
  // success），KNOWN_FLAGS 放行 flag 后静默忽略用户意图、产出 cube 裁剪 STL——CLI 接入
  // 实为 2026-09-13 对抗审查轮才真正落地，RELEASE_NOTES 的 CLI 宣称自此成立。
  let meshDomain = null;
  let mr = null;
  if (a['container-mesh'] !== undefined) {
    const meshPath = String(a['container-mesh']);
    let buf;
    try { buf = readFileSync(meshPath); } catch (e) { die(`容器 STL 读取失败: ${e?.message ?? e}`, usage); }
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    try { mr = core.computeMeshSDF(ab, resolution + 1); } catch (e) { die(`容器 STL 不合格: ${e?.message ?? e}`, usage); }
    meshDomain = mr.domain;
    params.containerMeshSdf = mr.sdf;
    params.containerVolumePhys = mr.volumePhys; // 孔隙率分母唯一定义源（容器口径专项）
    params.containerMmPerPhys = mr.domain.scale; // 容器原始尺度 mm/phys：面积/包络/固相体积按 d/π 换算（第三轮，缺失即 fail-closed）
    params.containerBlend = a['container-blend'] !== undefined ? Number(a['container-blend']) : 0;
    if (!Number.isFinite(params.containerBlend) || params.containerBlend < 0 || params.containerBlend > 1) {
      die('--container-blend 须 0 ≤ h ≤ 1（>1 会全域实体化，红队 A MINOR-3 域校验）', usage);
    }
    if (isoGradM || hybridM) die('--container-mesh 与 --iso-grad/--hybrid 暂不支持组合', usage);
  }
  // ── 【方向 C 2026-09-13】C5 容器 CFD polyMesh 四 patch 导出（规格书：fail-closed 语义）──
  const cfdPoly = a['cfd-polyMesh'] === true || a['cfd-polyMesh'] === 'true';
  const flowAxisS = a['flow-axis'] !== undefined ? String(a['flow-axis']) : undefined;
  if (cfdPoly && a['container-mesh'] === undefined)
    die('--cfd-polyMesh 当前作用域 = --container-mesh（C5 容器）；cube/cylinder 走平台 UI 既有三 patch 导出', usage);
  if (cfdPoly && flowAxisS === undefined)
    die('--cfd-polyMesh 须显式 --flow-axis x|y|z（任意流形流向自动识别 ill-posed——方向 C 规格书 fail-closed）', usage);
  if (!cfdPoly && flowAxisS !== undefined)
    die('--flow-axis 仅与 --cfd-polyMesh 组合使用', usage);
  if (flowAxisS !== undefined && !['x', 'y', 'z'].includes(flowAxisS))
    die(`--flow-axis 须 x|y|z（收到 "${flowAxisS}"）`, usage);
  const psMode = parsePhysicalScale(a, !!meshDomain, usage);
  // 尺寸契约定界（2026-10-24 审查 #1）：显式总宽仅支持标准 wc 域路径；radial-grad/region
  // （归一域 MT 管线）与 container-mesh/cfd（容器固有毫米尺度）的尺度统一未完成——
  // 显式给出即拒绝，不传保持旧行为（绝不静默忽略或错缩放）
  if (a['specimen-size'] !== undefined && (radialM || regionM || meshDomain || cfdPoly))
    die('--specimen-size 暂不支持与 --radial-grad/--region-inner/--container-mesh/--cfd-polyMesh 组合（这些路径有固有毫米尺度/归一域，总宽统一未完成）；不传该参数保持旧行为', usage);
  // 【D4】仅 polyMesh 的 mm 口径受 --physical-scale 影响（STL 恒为容器原尺度）：不带 --cfd-polyMesh 时不告警
  if (cfdPoly) warnDefaultPhysicalScale(a, psMode, 'polyMesh', periods, 2 * meshDomain.scale);
  const solver = String(a['porosity-solver'] ?? 'exact');
  if (!['exact', 'legacy'].includes(solver)) die(`未知求解器 "${solver}"，可选 exact|legacy`, usage);

  core.globalBufferPool.reset();
  let res;
  let porTrace;
  try {
    if (radialM) {
      // M(r) 径向梯度：Marching Tetrahedra 提取管线（解锁战役定案）——surface-nets 对该场的
      // |P| 折痕/max 尖点结构性非流形（三轮实测），MT 的 cell corner 二值化免疫之（论文 MC 同机理）；
      // 复合场 = max(P²−C(r)², r1²−1, |Z|−1)：平方壳场 + 场内圆柱裁剪（论文 export_stl.py 方案）
      const Ln = 2 / periods, invKP = 1 / (periods * Math.PI), rc = radialM;
      // clip 边界内移半格（h=0.5/R）：节点网格含边界点，clip=|Z|−1 在 z=±1 节点恒 0
      //（恰等值 corner 海量 → 插值顶点重合 → degen 三角 6.6 万拒产）——内移后边界 corner
      // 恒负、等值面落最后两节点间；几何尺寸损 h（R128 时 0.4%，披露）
      const h = 0.5 / resolution, rb = 1 - h;
      const field = (X, Y, Z) => {
        const [x2, y2, z2] = core.radialGradTransform(X, Y, Z, rc.K);
        const P = core.schwarzPPhase(x2, y2, z2, Ln);
        const C = core.radialGradThresholdAt(X, Y, rc, periods);
        const r1 = Math.hypot(X, Y);
        return Math.max(P * P - C * C, r1 * r1 - rb * rb, Math.abs(Z) - rb);
      };
      const mt = core.marchingTetrahedra(field, resolution);
      // 顶点量化焊接（δ=1e-6，物理尺度 12nm——等值面贴角极限产生的近重合顶点合并；
      // 微三角 → 自环 → 安全过滤[自环边零配对贡献]；删除路线已证死胡同：微三角占共享边，
      // 直接删 open 爆 7004。焊接后边配对审计兜底（open/nm>0 即如实拒产 fail-closed））
      {
        const Pm = mt.positions, D = 1e6; // δ=1e-6（≈12nm）：只收编数值性近重合顶点；等边微楔片
        // （相切带真实几何，实测 820 片/r1>0.95 占 64%/边 2e-5~7e-5）保留——审计走尺度无关判据
        const weldMap = new Map();
        const remap = new Int32Array(Pm.length / 3);
        let wCount = 0;
        for (let v = 0; v < remap.length; v++) {
          const k = Math.round(Pm[v * 3] * D) + ',' + Math.round(Pm[v * 3 + 1] * D) + ',' + Math.round(Pm[v * 3 + 2] * D);
          let id = weldMap.get(k);
          if (id === undefined) { id = wCount++; weldMap.set(k, id); }
          remap[v] = id;
        }
        const keep = [];
        for (let t = 0; t < mt.indices.length; t += 3) {
          const a = remap[mt.indices[t]], b = remap[mt.indices[t + 1]], c = remap[mt.indices[t + 2]];
          if (a === b || b === c || a === c) continue;
          keep.push(mt.indices[t], mt.indices[t + 1], mt.indices[t + 2]); // 原索引输出（位置未动），重映射仅过滤
        }
        mt.indices = Uint32Array.from(keep);
        mt.triCount = keep.length / 3;
      }
      let vol6 = 0;
      const Pp = mt.positions, Ii = mt.indices;
      for (let t = 0; t < Ii.length; t += 3) {
        const i0 = Ii[t] * 3, i1 = Ii[t + 1] * 3, i2 = Ii[t + 2] * 3;
        vol6 += Pp[i0] * (Pp[i1 + 1] * Pp[i2 + 2] - Pp[i1 + 2] * Pp[i2 + 1])
          + Pp[i0 + 1] * (Pp[i1 + 2] * Pp[i2] - Pp[i1] * Pp[i2 + 2])
          + Pp[i0 + 2] * (Pp[i1] * Pp[i2 + 1] - Pp[i1 + 1] * Pp[i2]);
      }
      const volN = Math.abs(vol6) / 6;
      res = {
        positions: mt.positions, indices: mt.indices, normals: mt.normals, triCount: mt.triCount,
        // 圆柱包络（归一域半径 1、高 2）体积 2π；孔隙率=1−固相/包络
        porosityEstimate: Math.max(0, Math.min(1, 1 - volN / (2 * Math.PI))),
        isoUsed: 0,
        radialMtSignedVolume: Math.sign(vol6),
      };
    } else if (regionM) {
      const mesh = core.buildRegionMesh(type, regionM.innerType, regionM.rSplit, regionM.blend, periods, resolution);
      res = {
        positions: mesh.positions, indices: mesh.indices, normals: mesh.normals, triCount: mesh.triCount,
        porosityEstimate: mesh.porosity,
        isoUsed: 0,
        regionMtSignedVolume: mesh.signedVolumeSign,
        regionScaleMm: mesh.scaleMm,
      };
    } else if (solver === 'exact') {
      const buildOnce = (iso) => {
        core.globalBufferPool.reset();
        return core.buildSurface({ ...params, iso, targetPorosity: undefined }, core.globalBufferPool);
      };
      const solved = solveExactPorosity(core, type, pf, resolution, buildOnce, isoGradM ? { dir: 'z', stops: isoGradM.stops } : null);
      res = solved.res;
      porTrace = solved.trace;
    } else {
      res = core.buildSurface(params, core.globalBufferPool); // legacy：平台体素分位二分
    }
  } catch (e) {
    // 平台几何失败全部走 throw（容量/非有限场/退化场），统一转 CLI 语义。
    // 【2026-09-10 B-1 修复】构建失败属「3=构建/水密门失败」而非 die 的参数语义 2
    //（与 solve 的 build_throw→exit 3 对齐，见下方退出码约定注释）
    console.error('✗ 网格构建失败: ' + (e?.message ?? String(e)));
    process.exit(3);
  }

  // radial-grad MT 管线：degen 判据走尺度无关口径（manifold_audit 2026-09-11 先例——等边微楔片
  // 为相切带真实离散几何；针形/自环仍拦）
  const audit = core.auditMeshIndices(res.positions, res.indices, (radialM || regionM) ? { degenMode: 'shape' } : undefined);
  const watertight = audit.openEdges === 0 && audit.nonManifoldEdges === 0 && audit.degenTris === 0;
  // porosityEstimate 平台口径为小数（=1−发散固相/包络，surface-nets 内建钳制），恒 ≤1
  const porEst = res.porosityEstimate;
  // 【2026-10-02 C1 配套】诚实披露：实测偏离目标 >2pp 时进 warnings（截断族已由自适应求根域
  // 根治；此处兜 shell 低孔隙率结构性不可达、fs 族 p≈0.5 退化区、R48 网格损耗等残余——
  // exit0 交付但绝不让"实测≠目标"静默）
  const warnings = [];
  if (Math.abs(porEst - pf) > 0.02) {
    warnings.push(`实测孔隙率 ${(porEst * 100).toFixed(1)}% 偏离目标 ${(pf * 100).toFixed(0)}% 达 ${(Math.abs(porEst - pf) * 100).toFixed(1)}pp（该参数组合物理/分辨率受限，交付物如实反映实测值）`);
  }
  // STL 顶点换算因子（wc → mm）：外部容器 = domain.scale/π（wc = phys × π）。【2026-12-20 第三轮】此前直接乘
  // domain.scale（= d），20 mm 立方壳导出成约 63 mm；JSON 的 scaleMmPerWc 也误报成 periods/(2π)。
  const scale = regionM ? res.regionScaleMm : radialM ? periods / 2 : (meshDomain ? core.containerMmPerWc(meshDomain.scale) : core.wcToMmFactorByWidth(specimenSizeMm));
  const out = {
    command: 'mesh', type, porosity: pf, periods, resolution, container, mode,
    warnings,
    vertCount: res.vertCount, triCount: res.triCount,
    isoUsed: res.isoUsed,
    porosityEstimate: porEst,
    porosityDeviation: Math.abs(porEst - pf),
    envelopeVolume: res.envelopeVolume, // 表观体积（cube/cylinder 解析包络；外部容器 = volumePhys × domain.scale³）
    surfaceAreaMm2: res.surfaceArea, // 【2026-12-20 第三轮】网格表面积 mm²（wc² × 因子²；外部容器因子 = domain.scale/π）
    svRatioPerMm: res.svRatio,       // 比表面积 A / V包络（mm⁻¹）
    audit, watertight,
    lastAuditCounts: audit,
    solver, porosityTrace: porTrace,
    scaleMmPerWc: (radialM || regionM) ? core.wcToMmFactor(periods) : scale,
    ...(regionM ? { scaleMmPerNormalizedUnit: res.regionScaleMm } : {}),
    // 【2026-12-20 第三轮】外部容器追溯：原文件毫米尺度、外形、中心、体积与指纹（容器有固有尺度，不套周期数口径）
    ...(meshDomain ? {
      container: {
        source: 'external-stl', file: String(a['container-mesh']),
        mmPerPhys: meshDomain.scale, mmPerWc: scale,
        domainWidthMm: 2 * Math.PI * scale, cellSizeMm: 2 * Math.PI * scale / periods,
        extentsMm: meshDomain.extentsMm, centerMm: [meshDomain.cx, meshDomain.cy, meshDomain.cz],
        volumePhys: mr.volumePhys, volumeMm3: res.envelopeVolume, fingerprint: mr.hash,
        note: '几何按容器原文件毫米尺度导出（mm/wc = domain.scale/π）；容器中心偏移不参与归一化几何；包络体积 = 容器封闭体积',
      },
    } : {}),
    // 尺寸契约披露（2026-10-24 审查 #1）：总宽真源+派生单胞（radial/容器路径的 STL 尺度
    // 走各自固有口径，不套用本组字段——显式 --specimen-size 已在参数层与其互斥）
    ...(!radialM && !meshDomain ? { specimenSizeMm, cellSizeMm: +(specimenSizeMm / periods).toFixed(6) } : {}),
    boundary: (radialM
      ? 'radial-grad MT 管线：Marching Tetrahedra 提取（论文 MC 同机理）+ 复合场（平方壳 P²−C(r)² + 场内圆柱裁剪 max(r1²−rb², |Z|−rb)）；'
        + '退化判据=尺度无关（area/max_edge²<1e-12，manifold_audit 2026-09-11 先例）——相切带等边微楔片为真实离散几何；'
        + 'clip 边界内移半格（尺寸损 1/R）+ corner 值 η=3e-3 正则化（等值面位移 ~24nm 级）；'
        + 'R128/periods12 产出 ~443 万三角（STL ~221MB）——按需降 resolution/periods 减小；'
      : '')
      + (regionM
      ? '径向双族分区 MT 管线：内区（r1<' + regionM.rSplit + '）族 ' + regionM.innerType + '、外区族 ' + type + '，过渡带 smoothstep 凸组合'
        + '（带宽 ' + regionM.blend + '，归一化域）；Marching Tetrahedra 提取（两族零面在过渡带拓扑重组为 surface-nets 结构性非流形——'
        + '2026-09-17 实测 nm 20~52 与 blend 无关，MT cell corner 二值化免疫，radial-grad 先例同机理）+ 立方域裁剪（边界内移半格，尺寸损 1/R）；'
        + '两族共享 periods/iso=0，--porosity 仅作名义值进报告（分区密度由构型承担，未参与二分）；退化判据=尺度无关；'
      : '')
      + '水密自检 = mesh_audit 同款三硬指标（开放边/非流形/退化面，索引空间）；misoriented 为观测值不设门（导出翻转后全局定向一致性是平台已知盲区）；孔隙率为网格发散体积实测口径，与目标值的口径差随分辨率收敛',
  };
  const outFile = String(a.out ?? `tpms-${type}-p${Math.round(pf * 100)}.stl`);
  // ── 【方向 C】C5 容器 polyMesh：体素流体域（inside∩¬solid）→ 四 patch → STORED ZIP ──
  // 先于水密门构建：polyMesh 源自体素流体域，不依赖 STL 网格——C5 容器属「相对水密域」
  //（审计定案：管壁碎片结构性存在），STL 绝对门失败时 CFD 交付物仍有效（仅拒 STL）
  if (cfdPoly) {
    const vox = core.buildVoxelModel({
      type, periods, weights: core.getDefaultWeights(type), structureMode: mode, containerShape: container,
      thickness: 1.0, targetPorosity: pf, iso: 0, customFormula: '',
      containerSdf: mr.sdf,
    }, resolution);
    // 【2026-12-21 补做批】--physical-scale container 时域全宽 = 2d（容器原文件毫米尺度），否则 periods mm（既有约定）
    const polyWidthMm = psMode === 'container' ? 2 * meshDomain.scale : periods;
    const pm = core.buildOpenfoamPolyMesh(vox, polyWidthMm, {
      fourPatch: true,
      flowAxis: { x: 0, y: 1, z: 2 }[flowAxisS],
    });
    // 可运行 case 模板（CFD 交付链完整化战役，2026-09-15）：0/{U,p,C}+system+constant+README，
    // 使 zip 解压即 foamRun 可解——字典口径经 FEA_Bone_Scaffold 论文工程验证（SIMPLE 稳态/
    // flowRateInletVelocity/运动压强/upwind/WSS 预埋），细节与坑见 zip 内 README.md
    const flowRate = a['flow-rate'] === undefined ? 8.33e-9 : Number(a['flow-rate']);
    if (!Number.isFinite(flowRate) || flowRate <= 0) die('--flow-rate 须为正体积流量 m³/s（默认 8.33e-9 = 0.5 mL/min）', usage);
    const nuM = a.nu === undefined ? 1.45e-6 : Number(a.nu);
    if (!Number.isFinite(nuM) || nuM <= 0) die('--nu 须为正运动黏度 m²/s（默认 1.45e-6 = DMEM@37°C）', usage);
    const caseFiles = core.buildCaseFiles({
      patches: ['flow_inlet', 'flow_outlet', 'casing_wall', 'tpms_scaffold_wetted'],
      inletPatch: 'flow_inlet', outletPatch: 'flow_outlet',
      wallPatches: ['casing_wall', 'tpms_scaffold_wetted'],
      flowRateM3s: flowRate, nu: nuM,
    });
    const enc = new TextEncoder();
    const entries = Object.entries(pm.files).map(([name, text]) => ({ name, data: enc.encode(text) }));
    for (const [name, text] of Object.entries(caseFiles)) entries.push({ name, data: enc.encode(text) });
    const zipBuf = core.buildStoredZip(entries);
    const cfdFile = outFile.replace(/\.stl$/i, '') + '.polyMesh.zip';
    writeFileSync(cfdFile, Buffer.from(zipBuf));
    out.cfdPolyMesh = {
      file: cfdFile, fileBytes: zipBuf.byteLength,
      fluidCells: pm.stats.cells, internalFaces: pm.stats.internalFaces,
      boundaryFaces: pm.stats.boundaryFaces, patches: pm.stats.patches,
      flowAxis: flowAxisS, flowRateM3s: flowRate, nu: nuM,
      // 【2026-12-20 第三轮】尺度来源披露：polyMesh 默认保持既有约定「voxel 域全宽 = periods mm」（兼容路径，默认
      // 物理域未改）；而同命令的 STL 已按容器原文件毫米尺度导出——两者物理尺度可能不同，显式列出。
      // 【2026-12-21 补做批】--physical-scale container 切到容器原文件尺度（与同命令 STL 相同）
      physicalScale: {
        source: psMode === 'container' ? 'external-stl-container' : 'periods-convention', unit: 'mm', domainWidthMm: polyWidthMm, voxelSizeMm: polyWidthMm / resolution,
        containerLongestAxisMm: 0.95 * polyWidthMm,
        containerOriginal: { extentsMm: meshDomain.extentsMm, domainWidthMm: 2 * meshDomain.scale, stlMmPerWc: scale },
        note: psMode === 'container'
          ? 'polyMesh 点坐标单位为 mm（与 case 模板的 mm 单位制自洽，非 m）；本尺度 = 容器原文件毫米尺度（--physical-scale container），与同命令 STL 相同'
          : 'polyMesh 点坐标单位为 mm（与 case 模板的 mm 单位制自洽，非 m）；本尺度与同命令 STL（容器原文件毫米）不同属已知差异——需要一致时加 --physical-scale container',
      },
      note: '流体域=容器内∩非固相（体素口径）；物理尺度 = ' + (psMode === 'container'
        ? '容器原文件毫米尺度（wc 域全宽 2d mm；容器最长轴 0.95×2d = 原文件最长轴）'
        : 'voxel 域全宽 periods mm（容器最长轴 0.95×periods）')
        + 'zip 含可运行 case 模板（0/{U,p,C}+system+README——SIMPLE 稳态/WSS 预埋/两流量点渗透率见 README）',
    };
  }
  if (!watertight) {
    if (cfdPoly) {
      // CFD 交付物独立于 STL 水密门（体素流体域无 STL 水密语义）：产出 zip、拒 STL、显式披露
      out.stlSkipped = `水密门未过（开放边=${audit.openEdges} 非流形=${audit.nonManifoldEdges} 退化面=${audit.degenTris}）——STL 未产出；polyMesh 基于体素流体域不受影响（C5 相对水密域，审计定案）`;
      console.error(`⚠ ${out.stlSkipped}`);
      if (json) { console.log(JSON.stringify(out, null, 2)); return; }
      console.log('CFD polyMesh 已交付（STL 因水密门跳过——见上方警示）');
      return;
    }
    if (json) console.log(JSON.stringify(out, null, 2));
    // 退出码约定：2=参数错误（改输入可解）；3=构建/水密门失败（物理不可产出，升分辨率或改设计）
    console.error(`✗ 水密门未过：开放边=${audit.openEdges} 非流形边=${audit.nonManifoldEdges} 退化面=${audit.degenTris} —— 不产出 STL`);
    process.exit(3);
  }
  // 尺寸契约：标准 wc 域路径按总宽缩放（默认=periods 时与旧 wcToMmFactor(periods) 逐位一致）；
  // radial/region/容器路径有固有尺度（组合已在参数层显式拒绝，不达此处）
  const stl = core.buildBinarySTL(res.positions, res.indices, scale, res.normals);
  writeFileSync(outFile, Buffer.from(stl));
  out.file = outFile;
  out.fileBytes = stl.byteLength;
  if (json) { console.log(JSON.stringify(out, null, 2)); return; }
  console.log('TPMS 网格导出（Surface Nets，构造性水密）');
  console.log(`  曲面/孔隙率  ${type} @ ${(pf * 100).toFixed(1)}%（等值常数 iso=${res.isoUsed.toFixed(4)}）`);
  console.log(`  结构/容器    ${mode} / ${container}，${periods} 周期 × ${resolution}³ 体素`);
  console.log('  ───────────────────────────────');
  console.log(`  顶点/三角形  ${res.vertCount} / ${res.triCount}`);
  console.log(`  实测孔隙率   ${(porEst * 100).toFixed(2)}%（目标 ${(pf * 100).toFixed(1)}%，偏差 ${(Math.abs(porEst - pf) * 100).toFixed(2)}pp）`);
  if (Math.abs(porEst - pf) > 0.02) console.log(`  ⚠ 偏差 >2pp：该参数组合物理/分辨率受限（JSON warnings 字段同源披露）；可尝试 --porosity-solver legacy（不同工况互有胜负）或提高 --resolution（上限 128）`);
  console.log(`  水密自检     开放边=${audit.openEdges} 非流形=${audit.nonManifoldEdges} 退化面=${audit.degenTris} → 通过（索引空间定向观测 misoriented=${audit.misorientedEdges}）`);
  console.log(`  STL 已写入   ${outFile}（${(stl.byteLength / 1024).toFixed(1)} KB，单位 mm，${scale.toFixed(4)} mm/wc）`);
  if (meshDomain) {
    const c = out.container;
    console.log(`  外部容器     ${c.file}：外形 ${c.extentsMm.map((v) => v.toFixed(3)).join(' × ')} mm，容器体积 ${c.volumeMm3.toFixed(3)} mm³（原文件毫米尺度；wc 域全宽 ${c.domainWidthMm.toFixed(4)} mm，单胞 ${c.cellSizeMm.toFixed(4)} mm）`);
  }
}


// 每命令已知 flag 集（schema additionalProperties:false 的 CLI 层实现）
// ── B-t4 跨门禁 verify-loop：verify 命令 ──
// 输入设计方案 JSON，依次过四道检查（参数/构建水密/孔隙率偏差/物理合理性），
// 失败按有限修复策略自动修正（解析割线校正、升分辨率），N 轮内出结构化 verdict。
// 语义承诺：pass 必伴随交付物（STL + 指标）；fail 必伴随逐检查诊断与建议，非静默放弃。

function cmdVerify(core, a, json) {
  const usage = '用法: node tpms.mjs verify --design 设计.json [--max-rounds 5] [--json]';
  if (a._.length) die(`多余的位置参数 "${a._.join(' ')}"`, usage);
  const designPath = String(a.design ?? '');
  if (!designPath) die('缺少 --design <设计方案.json>', usage);
  if (!existsSync(designPath)) die(`设计文件不存在: ${designPath}`, usage);
  let design;
  try {
    design = JSON.parse(readFileSync(designPath, 'utf8'));
  } catch (e) {
    die(`设计文件不是合法 JSON: ${e.message}`, usage);
  }
  const maxRounds = a['max-rounds'] === undefined ? 5 : Number(a['max-rounds']);
  if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 8) die('max-rounds 须为 1~8 整数', usage);

  // ── 检查 1：参数合法性（不可自动修复——需人工改设计文件）──
  const paramErrors = [];
  const type = design.type;
  if (!BUILTIN_TYPES.includes(type)) paramErrors.push(`type "${type}" 不在 ${BUILTIN_TYPES.join('/')}`);
  const rawP = design.porosity;
  if (!Number.isFinite(rawP)) paramErrors.push('porosity 缺失或非数字');
  const pf = Number.isFinite(rawP) ? (rawP > 1 ? rawP / 100 : rawP) : NaN;
  if (Number.isFinite(pf) && (pf < 0.05 || pf >= 1)) paramErrors.push(`孔隙率 ${pf} 越界（0.05 ≤ p < 1）`);
  const periods = design.periods ?? 6;
  if (!Number.isInteger(periods) || periods < 1 || periods > 12) paramErrors.push(`periods ${periods} 越界（1~12）`);
  const material = design.material ?? 'tc4';
  if (!(material in core.BASE_MODULUS)) paramErrors.push(`material "${material}" 不在 ${Object.keys(core.BASE_MODULUS).join('/')}`);
  const mode = design.mode ?? 'solid_network';
  if (!STRUCTURE_MODES.includes(mode)) paramErrors.push(`mode "${mode}" 不在 ${STRUCTURE_MODES.join('/')}`);
  const container = design.container ?? 'cube';
  if (!CONTAINER_SHAPES.includes(container)) paramErrors.push(`container "${container}" 不在 ${CONTAINER_SHAPES.join('/')}`);

  // C1 渐变等值场校验（【红队 C C-2 修复】原位置在下方出口检查之后——paramErrors.push 是死代码，
  // 非法 isoGrad 被静默丢弃后照常 exit 0 交付，违反「无静默回退」铁律。整体前移 + 与
  // tools.schema.json 的 isoGrad 槽位同源补全：values 范围 [-1.5,1.5]、元素数 2~6、
  // band 严格 number、未知属性拒绝）
  let isoGradD = null;
  if (design.isoGrad) {
    const g = design.isoGrad;
    if (typeof g !== 'object' || Array.isArray(g)) paramErrors.push('isoGrad 须为 object');
    else {
      for (const k of Object.keys(g)) if (!['values', 'band'].includes(k)) paramErrors.push(`isoGrad 未知属性 "${k}"`);
      const vals = g.values;
      if (!Array.isArray(vals) || vals.length < 2 || vals.length > 6 || vals.some((v) => typeof v !== 'number' || !Number.isFinite(v) || v < -1.5 || v > 1.5)) {
        paramErrors.push('isoGrad.values 须为 2~6 个 ∈[-1.5,1.5] 的有限数字');
      } else {
        const band = g.band === undefined ? 0.4 : g.band;
        if (typeof band !== 'number' || !Number.isFinite(band) || band < 0 || band > 2) paramErrors.push('isoGrad.band 须为 0 ≤ b ≤ 2 的数字');
        else isoGradD = { dir: 'z', stops: gradStops(vals, band) };
      }
      if (design.mode && design.mode !== 'solid_network') paramErrors.push('isoGrad 暂仅支持 solid_network 模式');
    }
  }

  const tol = design.tolerance === undefined ? 0.01 : design.tolerance;
  if (!Number.isFinite(tol) || tol <= 0 || tol > 0.2) paramErrors.push('tolerance 须为 0 < t ≤ 0.2 的数字');
  if (paramErrors.length) {
    const out = { command: 'verify', design: designPath, verdict: 'fail', stage: 'parameter', paramErrors };
    if (json) console.log(JSON.stringify(out, null, 2));
    console.error('✗ 参数检查未过（需人工修改设计文件）:\n  - ' + paramErrors.join('\n  - '));
    process.exit(3);
  }

  // ── 修复循环：分辨率升档表（水密/构建失败的修复策略）──
  // 【2026-09-12】R128 档位扩容补漏：LADDER 与钳制上限 96→128（此前 mesh/solve 开放 R128
  // 而 verify 仍钳 96——fcks R120 梯外修复被静默降回 96 的根因）
  const LADDER = [48, 64, 96, 128];
  const effectiveTolerance = Math.max(tol, 0.03);
  let R = Number.isInteger(design.resolution) ? design.resolution : 64;
  if (R < 48) R = 48;
  if (R > 128) R = 128;
  // 【红队 C C-8 修复】非档位起点（如 schema 合法的 R=100）原 indexOf(R)=-1 → nextR=48
  // 先降后升浪费修复轮；改为「向上一档」
  const nextLadder = (cur) => LADDER.find((x) => x > cur);

  const W = core.getDefaultWeights(type);
  const attempts = [];
  let verdict = 'fail', finalStage = '', res = null, audit = null, est = NaN, isoUsed = NaN;
  let iso = null;
  const t0 = Date.now();

  // 解析求根只依赖 (type, pf, W, MC_BISECT_N)，与轮次/分辨率无关——循环不变量，算一次复用。
  // （此前在循环内每轮重算：缓存未命中场景下每轮全量 34 轮 MC 二分，纯浪费；
  //   _lcg 仅被 porAnalytic 消耗、buildSurface 确定性，外提不影响轮次间行为。）
  _lcg = 0x9e3779b9; // 重置 LCG：确定性
  const { iso: isoStar, slope: slopeAnalytic } = solveIsoAnalytic(core, type, pf, W, isoGradD);

  for (let round = 1; round <= maxRounds; round++) {
    iso = iso === null ? isoStar : iso;
    const attempt = { round, resolution: R, iso: +iso.toFixed(4), checks: {} };
    attempts.push(attempt);

    core.globalBufferPool.reset();
    let built = null, buildErr = null;
    try {
      built = core.buildSurface({
        type, iso, periods, resolution: R, targetPorosity: undefined,
        weights: W, structureMode: mode, containerShape: container,
        thickness: 1.0, gradientDir: 'z',
        hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1 },
        customFormula: '', preview: false, isoGrad: isoGradD,
      }, core.globalBufferPool);
    } catch (e) { buildErr = String(e?.message ?? e); }
    if (buildErr || !built?.positions) {
      attempt.checks.build = { pass: false, detail: buildErr ?? 'empty' };
      finalStage = 'build';
      if (round === maxRounds) break;
      const nextR = nextLadder(R);
      if (nextR) { R = nextR; continue; }
      break;
    }
    res = built;
    audit = core.auditMeshIndices(res.positions, res.indices);
    const wt = audit.openEdges === 0 && audit.nonManifoldEdges === 0 && audit.degenTris === 0;
    est = res.porosityEstimate;
    isoUsed = res.isoUsed;

    // 检查 2：水密（失败修复策略：升分辨率）
    attempt.checks.water_tightness = { pass: wt, open: audit.openEdges, nm: audit.nonManifoldEdges, degen: audit.degenTris, misoriented: audit.misorientedEdges };
    if (!wt) {
      finalStage = 'water_tightness';
      if (round === maxRounds) break;
      const nextR = nextLadder(R);
      if (nextR) { R = nextR; continue; }
      break;
    }

    // 检查 3：孔隙率偏差（失败修复策略：解析斜率割线一步，再不行升分辨率）
    const dev = Math.abs(est - pf);
    const withinRequestedTolerance = Number.isFinite(dev) && dev <= tol;
    const pass = Number.isFinite(dev) && dev <= effectiveTolerance;
    attempt.checks.porosity_deviation = { pass, deviation: Number.isFinite(dev) ? dev : null,
      requestedTolerance: tol, effectiveTolerance, withinRequestedTolerance };
    if (!pass) {
      finalStage = 'porosity_deviation';
      if (round === maxRounds) break;
      // 修复策略（A2 实测口径）：升分辨率优先（R96 割线后 Diamond 0.13pp）；已达 96 才用割线微调
      const nextR = nextLadder(R);
      if (nextR) { R = nextR; continue; }
      if (Number.isFinite(slopeAnalytic) && Math.abs(slopeAnalytic) > 1e-6) {
        const step = Math.max(-0.35, Math.min(0.35, (pf - est) / slopeAnalytic));
        iso += step;
        continue;
      }
      break;
    }

    // 检查 4：物理合理性（E* ∈ (0, 基体模量)）
    const { E_Es } = core.gibsonAshby(1 - pf, type);
    const eStar = E_Es * (core.BASE_MODULUS[material] || 110);
    const physicsOk = eStar > 0 && eStar < (core.BASE_MODULUS[material] || 110);
    attempt.checks.physics_range = { pass: physicsOk, youngsModulusGPa: +eStar.toFixed(3) };
    if (!physicsOk) { finalStage = 'physics_range'; break; }

    verdict = 'pass';
    break;
  }

  const out = {
    command: 'verify', design: designPath, verdict,
    designNormalized: { type, porosity: pf, periods, material, mode, container },
    resolutionUsed: R, rounds: attempts.length, attempts,
    buildTimeMs: Date.now() - t0,
    boundary: 'verify = 跨门禁闭环：参数/构建水密/孔隙率偏差/物理合理性四道检查，失败按有限策略自动修复（割线校正、升分辨率），不可修复项结构化报告',
  };
  if (verdict === 'pass') {
    const outFile = SAFE_OUT_BASENAME(design.out) ?? `tpms-${type}-verified.stl`;
    const stl = core.buildBinarySTL(res.positions, res.indices, core.wcToMmFactor(periods), res.normals);
    try {
      writeFileSync(outFile, Buffer.from(stl));
    } catch (e) { // 红队 C C-1：out='..' 曾 pass 分支裸崩 EISDIR（exit 1 stdout 空）被 driver 吞成不可达
      const outE = { command: 'verify', design: designPath, verdict: 'fail', stage: 'parameter', paramErrors: ['out "' + outFile + '" 写入失败: ' + (e?.code ?? e?.message)] };
      if (json) { console.log(JSON.stringify(outE, null, 2)); process.exitCode = 3; return; }
      console.error('out 写入失败: ' + (e?.message ?? e));
      process.exit(3);
    }
    out.file = outFile;
    out.fileBytes = stl.byteLength;
    out.metrics = {
      porosityEstimate: +est.toFixed(4),
      isoUsed: +isoUsed.toFixed(4),
      vertCount: res.vertCount, triCount: res.triCount,
      youngsModulusGPa: +(core.gibsonAshby(1 - pf, type).E_Es * core.BASE_MODULUS[material]).toFixed(3),
    };
    if (json) { console.log(JSON.stringify(out, null, 2)); return; }
    console.log(`verify PASS（${attempts.length} 轮，R=${R}）→ ${outFile}`);
    console.log(`  实测孔隙率 ${(est * 100).toFixed(2)}% | 三角 ${res.triCount} | 水密三硬指标全零`);
    const porosityCheck = attempts.at(-1).checks.porosity_deviation;
    if (!porosityCheck.withinRequestedTolerance) console.log('  注意：通过 3pp 判定下限，但未达到请求的孔隙率容差。');
    return;
  }
  out.finalStage = finalStage;
  out.suggestions = [
    finalStage === 'parameter' ? '按 paramErrors 逐项修正设计文件' : null,
    finalStage === 'water_tightness' || finalStage === 'build' ? `分辨率已升至 ${R} 仍失败——该 (曲面, 孔隙率, 容器) 组合在此精度下不可达，建议改曲面族或容器` : null,
    finalStage === 'porosity_deviation' ? `分辨率已升至 ${R} 仍超容差——高谐波族在该分辨率属表示极限，建议 R=96 或放宽 tolerance` : null,
  ].filter(Boolean);
  if (json) { console.log(JSON.stringify(out, null, 2)); process.exitCode = 3; return; } // 红队 C C-5：json fail 曾 exit 0 假成功
  console.error(`✗ verify FAIL @ ${finalStage}`);
  console.error(JSON.stringify(out.suggestions, null, 2));
  process.exit(3);
}

// ── M5 骨支架场景模板：一条指令的端到端交付 ──
// 设计意图 JSON → Gibson-Ashby 解析预测 → exact 孔隙率求解（水密门）→ STL + Abaqus INP → 验证报告。
// 语义承诺：exit 0 必伴随四件交付物（STL/INP/报告 MD+JSON）；失败必伴随结构化诊断（exit 2 参数/exit 3 构建）。
// 口径诚实：STL 网格实测孔隙率（exact 求解校正）与 INP 体素孔隙率（体素分位二分）是同 iso 的两种
// 离散表示，双口径并列披露；力学预测为 Gibson-Ashby 解析工程口径（非 FEA），文献带对比如实引用系数。

const POISSON_BY_MATERIAL = { tc4: 0.34, polymer: 0.4, thermal: 0.3 }; // 基体泊松比（工程常数，INP *ELASTIC 用）

// ── 场景报告 v2 力学指标描述（2026-12-19 工程交付验收批）──
// 数值一律由 core.gibsonAshby / core.plateauStress 计算；本处只负责语义（哪个量、哪种模型、
// 适用域、来源），JSON 与 Markdown 共用同一份描述。背景：gyroid 的 sigma_Es 自 2026-10-31 起
// 是 Rp0.2 标定式（0.54·ρ̂^2.02），平台应力另有 plateauStress（1.64·ρ̂^2.41）；旧报告把前者
// 套进「平台 C2=0.3·ρ̄^1.5」文案属指标错标（73.86 被解释成 66.79 的那个量）。
// FEA_MODEL 只列 FEA 标定族的指数/密度映射/强度系数（与 gibson-ashby.ts 同源，出报告前与
// core 结果对拍，漂移即拒绝出报告）；C1 与基体常数取 core，不在此复制。
const FEA_MODEL = {
  gyroid: { n: 2.2028, map: [1.01461, 1.02161], rp02: [0.54, 2.02], plateau: [1.64, 2.41] },
  diamond: { n: 2.0709, map: [1.04157, 1.06235] },
};
const GA_C2 = 0.3; // Gibson-Ashby 开孔泡沫塑性坍塌经典值（gibson-ashby.ts 同源，出报告前对拍）

/** 导出 STL 的闭合三角面体积（mm³）：逐三角 a·(b×c)/6 发散求和——与收件人读回同一文件得到的口径相同。 */
function stlClosedVolume(stlBuf) {
  const dv = new DataView(stlBuf);
  const n = dv.getUint32(80, true);
  let v6 = 0;
  for (let t = 0; t < n; t++) {
    const o = 84 + t * 50 + 12;
    const ax = dv.getFloat32(o, true), ay = dv.getFloat32(o + 4, true), az = dv.getFloat32(o + 8, true);
    const bx = dv.getFloat32(o + 12, true), by = dv.getFloat32(o + 16, true), bz = dv.getFloat32(o + 20, true);
    const cx = dv.getFloat32(o + 24, true), cy = dv.getFloat32(o + 28, true), cz = dv.getFloat32(o + 32, true);
    v6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return Math.abs(v6 / 6);
}

/** 力学指标描述：metrics 三项（E* / 屈服 / 平台应力）+ 基体 + 密度口径 + 工程对照 + 跨域提示。 */
function buildMechanicsReport(type, rel, material, mode, periods, isoGrad, inpDelivered, inpElastic) {
  const ga = core.gibsonAshby(rel, type);
  const plateauEs = core.plateauStress(rel, type); // gyroid-only；其他族 undefined=无模型
  const matGPa = core.BASE_MODULUS[material];
  const baseYsMPa = core.BASE_YIELD_STRENGTH[material];
  const fea = FEA_MODEL[type];
  const map = fea ? fea.map : null;
  const rhoHat = map ? map[0] * Math.pow(rel, map[1]) : rel;
  const pow = (c, n, rho = rhoHat) => c * Math.pow(rho, n);
  // 描述表 ↔ core 数值同源校验：两处漂移即拒绝出报告（不许报告写一套公式、数值走另一套）
  const same = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(b));
  const strengthOk = fea?.rp02
    ? same(pow(fea.rp02[0], fea.rp02[1]), ga.sigma_Es) && same(pow(fea.plateau[0], fea.plateau[1]), plateauEs)
    : same(pow(GA_C2, 1.5, rel), ga.sigma_Es) && plateauEs === undefined;
  if (!same(pow(ga.C1, fea ? fea.n : 2), ga.E_Es) || !strengthOk) {
    throw new Error(`力学模型描述表（FEA_MODEL/GA_C2）与 gibson-ashby.ts 漂移：${type}——同步描述表后再出报告`);
  }
  const eStarGPa = ga.E_Es * matGPa;
  // 工程对照区间（平台常数表历史带）：只作量级比较，不参与验收，也不是置信区间
  const eBandGPa = [0.35 * rel * rel * matGPa, 0.44 * rel * rel * matGPa];
  const sigmaBandMPa = [0.23 * Math.pow(rel, 1.5) * baseYsMPa, GA_C2 * Math.pow(rel, 1.5) * baseYsMPa];

  const r6 = (v) => +v.toFixed(6);
  const common = 'network（solid）形态；密度域 ρ̄∈[0.3,0.5]；k≥2（暂定）；单轴压缩';
  const calSrc = 'docs/fea-calibration.md';
  const plaNote = '；标定基于示例 PLA 塑性本构，跨材料迁移证据不足';
  const model = (C, n, density, label) => ({ form: 'C·ρ^n', C, n, density, label });
  const metrics = {
    youngsModulus: {
      name: '有效杨氏模量 E*', quantity: 'E*', value: +eStarGPa.toFixed(4), unit: 'GPa', normalized: r6(ga.E_Es),
      kind: fea ? 'analytic_prediction' : 'empirical_estimate',
      model: model(ga.C1, fea ? fea.n : 2, map ? 'mapped' : 'nominal',
        fea ? `FEA 标定幂律（network ${type}，STL 实测密度口径）：E*/Es = C·ρ^n` : 'Gibson-Ashby 开孔泡沫近似：E*/Es = C·ρ̄²（C1 为族常数表估值，非实验标定）'),
      applicability: fea
        ? common + (type === 'gyroid' ? '。线弹性 E_eff 经 T4 k=2 盲测双点核验（p70 −1.07% / p50 −0.90%）' : '。p50 放行证据链闭合（|ΔE*|=0.0006%）')
        : '通用开孔泡沫经验式；本族未做 FEA 标定',
      source: fea ? `${calSrc}（2026-11-04 口径换代）` : 'gibson-ashby.ts C1_MAP',
    },
    yieldStrength: fea?.rp02 ? {
      name: 'Rp0.2 屈服强度', quantity: 'Rp0.2', value: +(ga.sigma_Es * baseYsMPa).toFixed(2), unit: 'MPa', normalized: r6(ga.sigma_Es),
      kind: 'analytic_prediction',
      model: model(fea.rp02[0], fea.rp02[1], 'mapped', 'FEA Explicit 三点标定（Rp0.2）：σ/σs = C·ρ^n'),
      applicability: common + plaNote + '。T4 EXPL 三点复核 +8.6%~+11.0%（代理维持不升档）',
      source: calSrc,
    } : {
      name: '屈服强度估计 σ*', quantity: 'yield_estimate', value: +(ga.sigma_Es * baseYsMPa).toFixed(2), unit: 'MPa', normalized: r6(ga.sigma_Es),
      kind: 'empirical_estimate',
      model: model(GA_C2, 1.5, 'nominal', 'Gibson-Ashby 开孔泡沫塑性坍塌经验式（平台用作屈服强度估计，非标定）：σ/σs = C·ρ̄^n'),
      applicability: '通用开孔泡沫经验式；本族无 FEA 屈服标定，屈服与平台的数量口径未加区分',
      source: 'gibson-ashby.ts C2',
    },
    plateauStress: fea?.rp02 ? {
      name: '平台应力', quantity: 'plateau', value: +(plateauEs * baseYsMPa).toFixed(2), unit: 'MPa', normalized: r6(plateauEs),
      kind: 'analytic_prediction',
      model: model(fea.plateau[0], fea.plateau[1], 'mapped', 'FEA Explicit 三点标定（平台应力）：σ/σs = C·ρ^n'),
      applicability: common + plaNote + '。T4 EXPL 三点复核均落带内',
      source: calSrc,
    } : {
      name: '平台应力', quantity: 'plateau', value: null, unit: 'MPa', kind: 'not_available',
      reason: '该族无平台应力标定模型；不以 0 或屈服估计值代替',
    },
  };
  const y = metrics.yieldStrength, p = metrics.plateauStress, e = metrics.youngsModulus;
  const crossDomainNotes = [];
  if (fea?.rp02) crossDomainNotes.push(`强度侧（Rp0.2、平台应力）幂律基于示例 PLA 塑性本构标定，跨材料迁移证据不足；本例材料 ${material}（${MATERIAL_LABELS[material]}）属跨材料外推，引用须按实际本构重标定`);
  if (fea) {
    crossDomainNotes.push(periods < 2
      ? '适用域暂定 k≥2；本例 k=1（标定中单胞试件显著偏软：E* −16% / 平台σ −31%），属适用域外'
      : `适用域暂定 k≥2（k3/k4 收敛性未测）；本例 k=${periods}`);
    if (rel < 0.3 - 1e-12 || rel > 0.5 + 1e-12) crossDomainNotes.push(`标定密度域 ρ̄∈[0.3,0.5]；本例 ρ̄=${rel.toFixed(4)} 属域外外推`);
  } else {
    crossDomainNotes.push(`${type} 无 FEA 标定：E* 与屈服均为 Gibson-Ashby 经验式估计（C1=${ga.C1}）`);
  }
  if (mode !== 'solid_network') crossDomainNotes.push(`标定形态为 network（solid）；本例结构模式 ${mode} 属跨形态使用，幂律对其适用性未评估`);
  if (isoGrad) crossDomainNotes.push('渐变等值场（isoGrad）：孔隙率沿 z 向变化，力学预测仍按名义（平均）密度代入同一幂律，不反映梯度方向与幅值');
  return {
    schemaVersion: 2,
    method: fea
      ? `解析工程口径：FEA 标定幂律（E*${fea.rp02 ? '、Rp0.2、平台应力' : ''}）；非逐例 FEA、非试验`
      : '解析工程口径：Gibson-Ashby 经验式；非 FEA、非试验',
    relativeDensity: +rel.toFixed(6),
    youngsModulusGPa: e.value,
    literatureBandGPa: eBandGPa.map((v) => +v.toFixed(4)),
    inLiteratureBand: eStarGPa >= eBandGPa[0] && eStarGPa <= eBandGPa[1],
    yieldStrengthMPa: y.value,
    sigmaNote: fea?.rp02
      ? `yieldStrengthMPa = Rp0.2 屈服强度预测（σ/σs=${fea.rp02[0]}·ρ̂^${fea.rp02[1]}，FEA Explicit 三点标定，ρ̂=${map[0]}·ρ̄^${map[1]}）；`
        + `平台应力是另一独立指标 ${p.value.toFixed(2)} MPa（σ/σs=${fea.plateau[0]}·ρ̂^${fea.plateau[1]}），二者不是同一量`
      : `yieldStrengthMPa = Gibson-Ashby 塑性坍塌经验式 ${GA_C2}·ρ̄^1.5 作为屈服强度估计（非标定）；该族无平台应力模型，不给出平台应力数值`,
    inpElastic: { ...inpElastic, delivered: inpDelivered },
    matrix: { material, label: MATERIAL_LABELS[material], modulusGPa: matGPa, yieldMPa: baseYsMPa, poisson: inpElastic.poisson,
      source: '平台常数表 BASE_MODULUS / BASE_YIELD_STRENGTH / POISSON_BY_MATERIAL（工程近似值，非本批材料实测）' },
    density: { nominal: rel, mapped: map ? r6(rhoHat) : null, mapping: map ? `ρ̂ = ${map[0]}·ρ̄^${map[1]}` : null,
      note: 'nominal = 1 − 目标孔隙率（设计输入）；mapped = FEA 标定族模型内部密度（名义→STL 实测密度幂律映射）。网格实测与体素计数孔隙率是离散表示读数，三者不得互相代入' },
    metrics,
    engineeringReference: {
      note: '工程对照区间（平台常数表历史带），只作量级比较，不参与验收，也不是置信区间',
      youngsModulusGPa: eBandGPa.map((v) => +v.toFixed(4)), youngsModulusFormula: 'C1∈[0.35,0.44]·ρ̄²（开孔泡沫通用带）',
      yieldStrengthMPa: sigmaBandMPa.map((v) => +v.toFixed(2)),
      yieldStrengthFormula: `0.23~${GA_C2}·ρ̄^1.5（${GA_C2} 为 Gibson-Ashby 开孔泡沫塑性坍塌经典值；0.23 下限无文献出处，仅作历史对照保留）`,
    },
    crossDomainNotes,
  };
}

// ── 【战役三 2026-09-14】直接隐式层切：跳过三角网格，V 场 Marching Squares 直出矢量层切 ──
// 数学源 = VoxelModel 的 V 场 + isoUsed（与体素/网格同 iso）；体积口径 = 层切积分 Σ(净面积×层高)，
// 与同模型体素体积（solidCount×h³）构成两独立积分口径对拍（门禁断言，见 gcode_slicer_audit D 节）。
function cmdSlice(a, json) {
  const usage = '用法: node tpms.mjs slice --type <曲面> --porosity <0~1|百分数> [--periods 6] [--resolution 64] [--layers 200] [--out 前缀] [--json]';
  if (a._.length) die(`多余的位置参数 "${a._.join(' ')}"`, usage);
  const type = String(a.type ?? '');
  if (!BUILTIN_TYPES.includes(type)) die(`未知曲面类型 "${type}"，可选: ${BUILTIN_TYPES.join(' ')}`, usage);
  const p = Number(a.porosity);
  if (!Number.isFinite(p)) die('porosity 必须是数字', usage);
  const pf = p > 1 ? p / 100 : p;
  if (pf < 0.05 || pf >= 1) die(`孔隙率 ${pf} 越界，须 0.05 ≤ p < 1`, usage);
  const periods = a.periods === undefined ? 6 : Number(a.periods);
  if (!Number.isInteger(periods) || periods < 1 || periods > 12) die('periods 须为 1~12 整数', usage);
  const resolution = a.resolution === undefined ? 64 : Number(a.resolution);
  if (!Number.isInteger(resolution) || resolution < 48 || resolution > 128) die('resolution 须为 48~128 整数', usage);
  const layers = a.layers === undefined ? 200 : Number(a.layers);
  if (!Number.isInteger(layers) || layers < 8 || layers > 2000) die('layers 须为 8~2000 整数（层高=试样高/层数）', usage);
  const container = String(a.container ?? 'cube');
  if (!['cube', 'cylinder'].includes(container)) die('--container 限 cube|cylinder', usage);
  const mode = String(a.mode ?? 'solid_network');
  if (mode !== 'solid_network') die('--mode 限 solid_network（shell 的等值语义 dv²−(t/2)² 另属）', usage);
  // v2 容器裁剪轮：--container-mesh 解锁 C5 任意流形容器层切（sdf 行区间线性求根 ∩ TPMS 区间）
  let mrSlice = null;
  if (a['container-mesh'] !== undefined) {
    let buf;
    try { buf = readFileSync(String(a['container-mesh'])); } catch (e) { die(`容器 STL 读取失败: ${e?.message ?? e}`, usage); }
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    try { mrSlice = core.computeMeshSDF(ab, resolution + 1); } catch (e) { die(`容器 STL 不合格: ${e?.message ?? e}`, usage); }
  }
  // 【2026-12-21 补做批】层切 mm 口径：默认 periods（既有约定：voxel 域全宽 periods mm）；--physical-scale container
  // = 容器原文件毫米尺度（wc 域全宽 2d，与 mesh --container-mesh 的 STL 及平台层切预览同口径）
  const psMode = parsePhysicalScale(a, !!mrSlice, usage);
  const domainWidthMm = mrSlice && psMode === 'container' ? 2 * mrSlice.domain.scale : periods;
  if (mrSlice) warnDefaultPhysicalScale(a, psMode, '层切', periods, 2 * mrSlice.domain.scale);

  core.globalBufferPool.reset();
  let vox;
  try {
    vox = core.buildVoxelModel({
      type, periods, weights: core.getDefaultWeights(type), structureMode: mode,
      containerShape: mrSlice ? 'cube' : container,
      thickness: 1.0, targetPorosity: pf, iso: 0, customFormula: '',
      containerSdf: mrSlice ? mrSlice.sdf : undefined,
    }, resolution);
  } catch (e) {
    console.error('✗ 体素模型构建失败: ' + (e?.message ?? String(e)));
    process.exit(3);
  }
  const res = core.directSlice(vox, layers, domainWidthMm, {
    containerShape: mrSlice ? 'mesh' : container,
    containerSdf: mrSlice ? mrSlice.sdf : undefined,
  });
  // 输出格式：svg（默认，矢量观察件）/ cli（工业 Common Layer Interface）/ both
  const fmt = String(a.format ?? 'svg');
  if (!['svg', 'cli', 'both'].includes(fmt)) die('--format 须 svg|cli|both', usage);
  const outPrefix = String(a.out ?? `tpms-${type}-p${Math.round(pf * 100)}`);
  const baseName = outPrefix.replace(/\.(svg|cli|stl)$/i, '');
  const svgFile = baseName + '.svg';
  const cliFile = baseName + '.cli';
  const outFiles = [];
  if (fmt === 'svg' || fmt === 'both') {
    writeFileSync(svgFile, core.buildSliceSvg(res, domainWidthMm), 'utf8');
    outFiles.push(svgFile);
  }
  if (fmt === 'cli' || fmt === 'both') {
    writeFileSync(cliFile, core.buildCliFormat(res, domainWidthMm), 'utf8');
    outFiles.push(cliFile);
  }

  // 双口径对拍：同模型体素体积（solidCount×h³，独立积分口径）
  const hWc = 2 * Math.PI / resolution;
  const scale = domainWidthMm / (2 * Math.PI);
  const voxelVol = vox.solidCount * Math.pow(hWc * scale, 3);
  const out = {
    command: 'slice', type, porosity: pf, periods, resolution, layers,
    container: mrSlice ? 'mesh' : container, mode,
    // 【2026-12-20 第三轮】尺度来源披露：外部容器层切默认保持既有约定「mm 口径 = voxel 域全宽 periods mm」（兼容路径）；
    // 容器原文件的毫米尺度另列。【2026-12-21 补做批】--physical-scale container 切到容器原文件尺度（与 STL / 平台层切预览相同）
    physicalScale: mrSlice ? {
      source: psMode === 'container' ? 'external-stl-container' : 'periods-convention', unit: 'mm', domainWidthMm, layerHeightMm: res.layerHeightMm,
      containerLongestAxisMm: 0.95 * domainWidthMm,
      containerOriginal: { extentsMm: mrSlice.domain.extentsMm, domainWidthMm: 2 * mrSlice.domain.scale },
      note: psMode === 'container'
        ? '层切 mm 口径 = 容器原文件毫米尺度（--physical-scale container：wc 域全宽 2d mm，与 mesh --container-mesh 的 STL 相同）'
        : '层切 mm 口径 = voxel 域全宽 periods mm（既有约定）；容器原文件毫米尺度见 containerOriginal——需要一致时加 --physical-scale container',
    } : undefined,
    files: outFiles.map((p) => ({ file: p, bytes: statSync(p).size })),
    layerHeightMm: res.layerHeightMm,
    slicedVolumeMm3: res.volumeMm3,
    voxelVolumeMm3: vox.solidCount * Math.pow(hWc * scale, 3),
    crossCaliberDeviationPct: Math.abs(res.volumeMm3 - voxelVol) / voxelVol * 100,
    totalRings: res.totalRings,
    minLayerNetAreaMm2: Math.min(...res.layers.map((l) => l.netArea)),
    boundary: '层切积分体积与体素体积为同模型两独立离散口径（对拍偏差随分辨率/层数收敛）；'
      + '等值面与 mesh/solid 同 iso；跳过三角化无弦化误差；层数即增材层高语义（层高=试样高/层数）；'
      + (mrSlice ? '容器=C5 mesh SDF 行区间线性求根（容器体积口径=散度 volumePhys）' : container === 'cylinder' ? '容器=cylinder 解析区间（精确一阶）' : '容器=cube 域边界'),
  };
  if (json) { console.log(JSON.stringify(out, null, 2)); return; }
  console.log('TPMS 直接隐式层切（Marching Squares，无三角网格中转）');
  console.log(`  曲面/孔隙率  ${type} @ ${(pf * 100).toFixed(1)}%（iso=${vox.isoUsed.toFixed(4)}）`);
  console.log(`  层切         ${layers} 层 × 层高 ${res.layerHeightMm.toFixed(4)} mm（域全宽 ${domainWidthMm.toFixed(4)} mm${mrSlice ? `，${psMode === 'container' ? '容器原文件尺度' : '周期数口径'}；容器最长轴 ${(0.95 * domainWidthMm).toFixed(4)} mm` : ''}）`);
  console.log(`  层切体积     ${res.volumeMm3.toFixed(2)} mm³（体素口径对照 ${voxelVol.toFixed(2)} mm³，偏差 ${out.crossCaliberDeviationPct.toFixed(2)}%）`);
  console.log(`  轮廓环       ${res.totalRings} 个（嵌套定向：外环+ / 内孔−）`);
  for (const p of outFiles) console.log(`  已写入       ${p}（${(statSync(p).size / 1024).toFixed(1)} KB）`);
}

function cmdOverhang(a, json) {
  const usage = '用法: node tpms.mjs overhang --input <模型.stl> [--critical 45] [--search] [--json]\n'
    + '悬垂口径: α=朝下面与水平面夹角（arccos(−N·b)，0°=水平悬挑最危险，90°=竖直墙安全）；α<critical 判需支撑';
  if (a._.length) die(`多余的位置参数 "${a._.join(' ')}"`, usage);
  const input = String(a.input ?? '');
  if (!input) die('缺少 --input <模型.stl>', usage);
  const critical = a.critical === undefined ? 45 : Number(a.critical);
  if (!Number.isFinite(critical) || critical <= 0 || critical >= 90) die('--critical 须 0 < θ < 90（度，默认 45）', usage);
  const search = a.search === true;
  let buf;
  try { buf = readFileSync(input); } catch (e) { die(`STL 读取失败: ${e?.message ?? e}`, usage); }
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  let mesh;
  try { mesh = core.parseSTL(ab); } catch (e) { die(`STL 解析失败: ${e?.message ?? e}`, usage); }
  const check = core.checkMesh(mesh.indices);
  if (!check.watertight) {
    console.error(`✗ 网格非水密（开放边 ${check.openEdges} / 非流形边 ${check.nonManifoldEdges}）——悬垂审计要求封闭流形外向法向，fail-closed 拒绝`);
    process.exit(3);
  }
  let report, searchRes = null;
  try {
    report = core.auditOverhang(mesh.positions, mesh.indices, [0, 0, 1], critical);
    if (search) searchRes = core.searchBuildOrientation(mesh.positions, mesh.indices, critical);
  } catch (e) {
    console.error('✗ 悬垂审计失败: ' + (e?.message ?? String(e)));
    process.exit(3);
  }
  const out = {
    command: 'overhang', input, tris: report.tris, skippedDegenerate: report.skippedDegenerate,
    criticalDeg: critical, buildDir: report.buildDir,
    totalArea: report.totalArea, downFacingArea: report.downFacingArea,
    criticalArea: report.criticalArea, criticalAreaRatio: report.criticalAreaRatio,
    alphaHistogram10deg: report.alphaHistogram,
    ...(searchRes ? { search: searchRes } : {}),
    boundary: 'α=朝下面与水平面夹角（0°=水平悬挑最危险）；45° 为无支撑 FDM/SLM 常用工程阈值（实际 30~60° 因材料/工艺而异）；'
      + '面积加权口径≠支撑材料体积；摆盘寻优仅最小化临界面积比（表面质量/支撑痕位置/构建时间未纳入）；上机前建议与切片器支撑预览交叉复核',
  };
  if (json) { console.log(JSON.stringify(out, null, 2)); return; }
  console.log('TPMS 可打印性审计（悬垂角 + 面积加权统计）');
  console.log(`  网格         ${report.tris} 三角（退化跳过 ${report.skippedDegenerate}）｜总表面积 ${report.totalArea.toFixed(2)}`);
  console.log(`  悬垂判定     α < ${critical}°（b=[0,0,1]）`);
  console.log(`  朝下面积     ${report.downFacingArea.toFixed(2)}（占全表面 ${(report.downFacingArea / report.totalArea * 100).toFixed(1)}%）`);
  console.log(`  临界面积     ${report.criticalArea.toFixed(2)}（criticalAreaRatio ${(report.criticalAreaRatio * 100).toFixed(2)}%）`);
  console.log('  α 直方图    ' + report.alphaHistogram.map((v, i) => `${i * 10}~${i * 10 + 10}:${((v / report.totalArea) * 100).toFixed(1)}%`).join(' '));
  if (searchRes) {
    console.log(`  最优摆盘     b=[${searchRes.bestDir.map((v) => v.toFixed(4)).join(', ')}] → critical ${(searchRes.bestCriticalRatio * 100).toFixed(2)}%（${searchRes.samples} 采样 Fibonacci 球）`);
  }
}

function cmdCfdPost(a, json) {
  const usage = '用法: node tpms.mjs cfd-post --q1 <m³/s> --dp1 <Pa> --q2 <m³/s> --dp2 <Pa> [--mu 1.45e-3] [--rho 1000] [--kinematic] [--box-mm 6] [--length-mm 6] [--wss <Pa>] [--json]\n'
    + 'Forchheimer 两点分离：ΔP=A·Q+B·Q² → K_int=μL/(A_box·A)（Stokes 截距）；两个流量点来自同一几何两次 CFD；\n'
    + '--kinematic：dp 输入为 mm 单位制 case 直提的运动压差 mm²/s²（自动 ×1e-6×ρ 转 Pa）';
  if (a._.length) die(`多余的位置参数 "${a._.join(' ')}"`, usage);
  const num = (k, def) => (a[k] === undefined ? def : Number(a[k]));
  const q1 = num('q1', NaN), dp1 = num('dp1', NaN), q2 = num('q2', NaN), dp2 = num('dp2', NaN);
  for (const [k, v] of [['q1', q1], ['dp1', dp1], ['q2', q2], ['dp2', dp2]]) {
    if (!Number.isFinite(v) || v <= 0) die(`--${k} 须为正数（m³/s 或 Pa）`, usage);
  }
  const mu = num('mu', 1.45e-3);
  if (!Number.isFinite(mu) || mu <= 0) die('--mu 须为正动力黏度 Pa·s（默认 1.45e-3 = DMEM@37°C）', usage);
  const rho = num('rho', 1000);
  if (!Number.isFinite(rho) || rho <= 0) die('--rho 须为正密度 kg/m³（默认 1000）', usage);
  const kinematic = a.kinematic === true; // dp 输入为运动压差 mm²/s²（mm 单位制 case 直提）→ Pa = dp×1e-6×ρ
  const boxMm = num('box-mm', 6), lenMm = num('length-mm', 6);
  if (!Number.isFinite(boxMm) || boxMm <= 0 || boxMm > 1000) die('--box-mm 须 0 < L ≤ 1000（盒边长，默认 6 = periods）', usage);
  if (!Number.isFinite(lenMm) || lenMm <= 0 || lenMm > 1000) die('--length-mm 须 0 < L ≤ 1000（轴向长，默认 6）', usage);
  const wss = a.wss === undefined ? null : Number(a.wss);
  if (wss !== null && (!Number.isFinite(wss) || wss < 0)) die('--wss 须为非负壁面剪应力 Pa（面积加权口径）', usage);

  let r;
  try {
    if (Math.abs(q1 - q2) < 1e-30) die('两点分离要求 q1 ≠ q2（同流量两点方程奇异——改输入可解，exit2）', usage);
    // kinematic 模式：dp 为 mm 单位制 case 直提的运动压差 mm²/s² → Pa = dp × 1e-6 × ρ
    const toPa = (dp) => (kinematic ? dp * 1e-6 * rho : dp);
    r = core.forchheimerTwoPoint({ q1, dp1: toPa(dp1), q2, dp2: toPa(dp2), mu, length: lenMm / 1000, area: (boxMm / 1000) ** 2 });
    r = { ...r, dp1Pa: toPa(dp1), dp2Pa: toPa(dp2) };
  } catch (e) {
    console.error('✗ Forchheimer 分离失败: ' + (e?.message ?? String(e)));
    process.exit(3);
  }
  // WSS 文献带诊断：10–30 mPa = 3D 灌注培养促矿化剪应力量级（PNAS 100(25):14683，论文核验口径）
  let wssDiag = null;
  if (wss !== null) {
    const mPa = wss * 1000;
    wssDiag = { wssPa: wss, wssMPa: mPa, inMineralizationBand: mPa >= 10 && mPa <= 30, bandMPa: [10, 30] };
  }
  const out = {
    command: 'cfd-post', q1, dp1, q2, dp2, mu,
    ...(kinematic ? { dp1Pa: r.dp1Pa, dp2Pa: r.dp2Pa, kinematicNote: `dp 输入 mm²/s² 运动压差，已 ×1e-6×ρ(${rho}) 转 Pa` } : {}),
    boxMm, lengthMm: lenMm, areaM2: (boxMm / 1000) ** 2,
    A_Pa_s_per_m3: r.A, B_Pa_s2_per_m6: r.B,
    kInt_m2: r.kInt,
    kApp_m2: r.kApp,
    inertialFractionPct: r.inertialFraction.map((f) => f * 100),
    ...(wssDiag ? { wss: wssDiag } : {}),
    boundary: 'K_int=Stokes 截距（黏性固有渗透率）；两点若落非线性高段 A/B 为区间等效值；'
      + '绝对值受网格敏感性影响（未做网格收敛研究前带区间披露，不报 GCI）；'
      + 'WSS 带 10-30 mPa=3D 灌注培养促矿化量级（PNAS 100(25):14683）',
  };
  if (json) { console.log(JSON.stringify(out, null, 2)); return; }
  console.log('TPMS CFD 后处理（Forchheimer 两点分离，论文工程验证口径）');
  console.log(`  输入         Q₁=${q1.toExponential(3)} m³/s @ ΔP₁=${dp1.toExponential(3)} Pa｜Q₂=${q2.toExponential(3)} @ ΔP₂=${dp2.toExponential(3)}`);
  console.log(`  Stokes 阻抗  A = ${r.A.toExponential(4)} Pa·s/m³｜惯性系数 B = ${r.B.toExponential(4)} Pa·s²/m⁶`);
  console.log(`  固有渗透率   K_int = ${r.kInt.toExponential(3)} m²（μL/(A_box·A)，μ=${mu.toExponential(2)}、L=${lenMm}mm、A_box=${((boxMm / 1000) ** 2).toExponential(2)} m²）`);
  console.log(`  表观渗透率   K_app(Q₁)=${r.kApp[0].toExponential(3)}｜K_app(Q₂)=${r.kApp[1].toExponential(3)} m²`);
  console.log(`  惯性占比     ${r.inertialFraction.map((f) => (f * 100).toFixed(1)).join('% / ')}%（B·Q²/ΔP）`);
  if (wssDiag) console.log(`  WSS 诊断     ${wssDiag.wssMPa.toFixed(2)} mPa ${wssDiag.inMineralizationBand ? '∈' : '∉'} 促矿化带 [10, 30] mPa`);
}

// ── pareto：逆设计推荐（与 UI Pareto 卡同源内核——forwardModel 扫描 + nearestFrontCandidates）──
// M-Agent 第六工具 tpms_pareto 的 CLI 面：给定性能愿望点（E GPa / κ ×10⁻⁹ m²），
// 26 族×孔隙率×单元密度毫秒级解析代理扫描 → 可达时最小超标达标点 / 不可达时最近妥协 top-k。
async function cmdPareto(a, json) {
  const usage = '用法: node tpms.mjs pareto --target-e <GPa> --target-k <×10⁻⁹ m²> [--top 3] [--json]\n'
    + '口径：κ 输入单位 ×10⁻⁹ m²（骨支架典型 1e-10~1e-8 m²）；代理=Gibson-Ashby×Kozeny-Carman 解析式（非 FE 精确）';
  if (a._.length) die(`多余的位置参数 "${a._.join(' ')}"`, usage);
  const eV = Number(a['target-e']);
  const kV = Number(a['target-k']);
  const top = a.top === undefined ? 3 : Number(a.top);
  if (!Number.isFinite(eV) || eV <= 0) die('--target-e 需为正数（GPa）', usage);
  if (!Number.isFinite(kV) || kV <= 0) die('--target-k 需为正数（×10⁻⁹ m²）', usage);
  if (!Number.isInteger(top) || top < 1 || top > 10) die('--top 需为 1..10 整数', usage);
  const kappaM2 = kV * 1e-9;
  // 物理层打包（ml_pareto_audit 同款 rolldown 管道；ml-surrogate 与 inverse-design 均为纯 TS 无副作用）
  const { spawnSync } = await import('node:child_process');
  const { tmpdir } = await import('node:os');
  const { fileURLToPath: futp, pathToFileURL } = await import('node:url');
  const { dirname: dname, join: pjoin } = await import('node:path');
  const PLATFORM = futp(new URL('../tpms-platform', import.meta.url));
  const bundle = pjoin(tmpdir(), 'tpms_cli_pareto_bundle.mjs');
  const entry = pjoin(tmpdir(), 'tpms_cli_pareto_entry.ts');
  writeFileSync(entry, [
    `export { paretoFront, nearestFrontCandidates } from ${JSON.stringify(pjoin(PLATFORM, 'src/physics/ml-surrogate.ts'))};`,
    `export { forwardModel } from ${JSON.stringify(pjoin(PLATFORM, 'src/physics/inverse-design.ts'))};`,
  ].join('\n'));
  const rolldown = pjoin(PLATFORM, 'node_modules/.bin/rolldown' + (process.platform === 'win32' ? '.cmd' : ''));
  const rb = spawnSync(`"${rolldown}" "${entry}" --format esm --file "${bundle}"`, { shell: true, encoding: 'utf8' });
  if (rb.status !== 0) die('物理层打包失败: ' + (rb.stderr || '').slice(0, 200));
  const { paretoFront, nearestFrontCandidates, forwardModel } = await import(pathToFileURL(bundle).href);
  // 26 族 × 8 孔隙率 × 4 密度（UI 同款 832 点域）
  const grid = [];
  for (const ty of BUILTIN_TYPES) {
    for (let po = 0.55; po <= 0.905; po += 0.05) {
      for (const cs of [2, 3, 4, 5]) {
        const f = forwardModel(ty, po, cs, 1);
        if (f.EGPa > 0 && f.kappaM2 > 0) grid.push({ E: f.EGPa, kappa: f.kappaM2, sea: f.svRatio, type: ty, porosity: po, cellSize: cs });
      }
    }
  }
  const front = paretoFront(grid);
  const feasible = front.filter((q) => q.E >= eV && q.kappa >= kappaM2);
  const reachable = feasible.length > 0;
  const recs = nearestFrontCandidates(reachable ? feasible : front, eV, kappaM2, top);
  const out = {
    command: 'pareto', targetE: eV, targetKappaM2: kappaM2, top,
    scanned: grid.length, frontSize: front.length, reachable,
    recommendations: recs.map((r) => ({
      type: r.point.type, porosity: r.point.porosity, cellSize: r.point.cellSize,
      E_GPa: r.point.E, kappa_m2: r.point.kappa, sv_per_mm: r.point.sea, dist_log10: r.dist,
    })),
    boundary: '可达=存在 E/κ 双维达标前沿点（推荐取最小超标达标点）；不可达=全前沿最近妥协。代理为解析近似（Gibson-Ashby×Kozeny-Carman，与逆向求解器同源公式），非 FE 精确——octet 桁架线性律等效切线漂移边界见 HONESTY_BOUNDARIES #16',
  };
  if (json) { console.log(JSON.stringify(out, null, 2)); return; }
  console.log('TPMS 逆设计推荐（Pareto 前沿 × 愿望点）');
  console.log(`  目标         E ≥ ${eV} GPa｜κ ≥ ${kV}×10⁻⁹ m²（愿望点 ${reachable ? '可达' : '不可达——以下为最近妥协'}）`);
  console.log(`  设计空间     ${grid.length} 点 → 非支配前沿 ${front.length} 点（26 族 × 孔隙率 0.55~0.90 × 单元密度 2~5）`);
  recs.forEach((r, i) => {
    console.log(`  ${i + 1}. ${r.point.type} p=${(r.point.porosity * 100).toFixed(0)}% k=${r.point.cellSize} · E=${r.point.E.toFixed(2)}GPa κ=${r.point.kappa.toExponential(1)} Sv=${r.point.sea.toFixed(1)}/mm · 距目标 ${r.dist.toFixed(2)} log10`);
  });
  if (recs[0]) console.log(`  复现首推荐   node tpms.mjs estimate --type ${recs[0].point.type} --porosity ${(Math.round(recs[0].point.porosity * 20) / 20).toFixed(2)}`);
  console.log('  边界         解析代理非 FE 精确；octet 桁架标定边界见 HONESTY_BOUNDARIES #16');
}

function cmdScenario(a, json) {
  const usage = '用法: node tpms.mjs scenario --design <方案.json> [--json]\n'
    + '方案 JSON: { type, porosity, material 必填; resolution/periods/container/mode/tolerance/\n'
    + '  nominalStrain/specimenSizeMm/out 可选（默认 64 / 6 / cube / solid_network / 0.01 / 0.05 / periods / scenario-<type>）}';
  if (a._.length) die(`多余的位置参数 "${a._.join(' ')}"`, usage);
  const designPath = String(a.design ?? '');
  if (!designPath) die('缺少 --design <方案.json>', usage);
  let design;
  try { design = JSON.parse(readFileSync(designPath, 'utf8')); } catch (e) { die(`设计文件读取/解析失败: ${e?.message ?? e}`, usage); }
  if (!design || typeof design !== 'object' || Array.isArray(design)) die('设计文件顶层须为 JSON 对象', usage);

  // ── 1. 参数校验（结构化 paramErrors，与 verify 同语义）──
  const paramErrors = [];
  const type = String(design.type ?? '');
  if (!BUILTIN_TYPES.includes(type)) paramErrors.push(`type "${type}" 不在 ${BUILTIN_TYPES.join('/')}`);
  const pRaw = Number(design.porosity);
  const pf = pRaw > 1 ? pRaw / 100 : pRaw;
  if (!Number.isFinite(pRaw)) paramErrors.push('porosity 必须是数字');
  else if (pf < 0.05 || pf >= 1) paramErrors.push(`porosity ${pf} 越界，须 0.05 ≤ p < 1（>1 视为百分数）`);
  const material = String(design.material ?? '');
  if (!(material in core.BASE_MODULUS)) paramErrors.push(`material "${material}" 不在 ${Object.keys(core.BASE_MODULUS).join('/')}`);
  const resolution = design.resolution === undefined ? 64 : Number(design.resolution);
  if (!Number.isInteger(resolution) || resolution < 48 || resolution > 128) paramErrors.push('resolution 须为 48~128 整数');
  const periods = design.periods === undefined ? 6 : Number(design.periods);
  if (!Number.isInteger(periods) || periods < 1 || periods > 12) paramErrors.push('periods 须为 1~12 整数');
  const container = String(design.container ?? 'cube');
  if (!CONTAINER_SHAPES.includes(container)) paramErrors.push(`container "${container}" 不在 ${CONTAINER_SHAPES.join('/')}`);
  const mode = String(design.mode ?? 'solid_network');
  if (!STRUCTURE_MODES.includes(mode)) paramErrors.push(`mode "${mode}" 不在 ${STRUCTURE_MODES.join('/')}`);
  const tolerance = design.tolerance === undefined ? 0.01 : Number(design.tolerance);
  if (!Number.isFinite(tolerance) || tolerance <= 0 || tolerance > 0.2) paramErrors.push('tolerance 须为 0 < t ≤ 0.2');
  const nominalStrain = design.nominalStrain === undefined ? 0.05 : Number(design.nominalStrain);
  if (!Number.isFinite(nominalStrain) || nominalStrain <= 0 || nominalStrain > 0.2) paramErrors.push('nominalStrain 须为 0 < ε ≤ 0.2（小应变压缩口径）');
  const specimenSizeMm = design.specimenSizeMm === undefined ? periods : Number(design.specimenSizeMm);
  if (!Number.isFinite(specimenSizeMm) || specimenSizeMm <= 0 || specimenSizeMm > 1000) paramErrors.push('specimenSizeMm 须为 0 < L ≤ 1000');
  const outPrefix = String(SAFE_OUT_BASENAME(design.out) ?? `scenario-${type}`);
  // C1 渐变等值场（design JSON：isoGrad: { values: [...], band?: 0.4 }，z 向）。
  // INP 体素模型暂不支持渐变——isoGrad 存在时 INP 跳过，报告如实注明。
  // 【2026-10-02 审查 M-2 + 复审 M-4】与 verify(:881)/tools.schema.json 真同源：整块在
  // 参数出口门前（此前位于门后属"校验死代码"），幅值域/元素数 2~6/未知属性拒绝三项
  // 齐全——此前只查有限性，超域 isoGrad 场退化近全实心仍 exit0 交付"合格" STL。
  let isoGradS = null;
  if (design.isoGrad) {
    const g = design.isoGrad;
    if (typeof g !== 'object' || Array.isArray(g)) paramErrors.push('isoGrad 须为 object');
    else {
      for (const k of Object.keys(g)) if (!['values', 'band'].includes(k)) paramErrors.push(`isoGrad 未知属性 "${k}"`);
      const vals = g.values;
      if (!Array.isArray(vals) || vals.length < 2 || vals.length > 6 || vals.some((v) => typeof v !== 'number' || !Number.isFinite(v) || v < -1.5 || v > 1.5)) {
        paramErrors.push('isoGrad.values 须为 2~6 个 ∈[-1.5,1.5] 的有限数字');
      } else {
        const band = g.band === undefined ? 0.4 : Number(g.band);
        if (!Number.isFinite(band) || band < 0 || band > 2) paramErrors.push('isoGrad.band 须 0 ≤ b ≤ 2');
        else isoGradS = { dir: 'z', stops: gradStops(vals, band) };
      }
      if (mode !== 'solid_network') paramErrors.push('isoGrad 暂仅支持 solid_network 模式');
    }
  }
  if (paramErrors.length) {
    const out = { command: 'scenario', stage: 'parameter', paramErrors, designPath };
    if (json) { console.log(JSON.stringify(out, null, 2)); process.exit(3); }
    console.error(`✗ scenario 参数层拒绝（${paramErrors.length} 项）：`);
    for (const e of paramErrors) console.error('  - ' + e);
    process.exit(3);
  }

  const t0 = Date.now();
  const rel = 1 - pf;
  const matGPa = core.BASE_MODULUS[material];
  const poisson = POISSON_BY_MATERIAL[material];

  // ── 3. exact 孔隙率求解（解析求根 + 网格实测割线校正）──
  // （isoGrad 校验与构型已在参数段完成——见上方出口门前的 isoGrad 块）
  const buildOnce = (iso) => {
    core.globalBufferPool.reset();
    return core.buildSurface({
      type, iso, periods, resolution, targetPorosity: undefined,
      weights: core.getDefaultWeights(type), structureMode: mode, containerShape: container,
      thickness: 1.0, gradientDir: 'z',
      hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1 },
      customFormula: '', preview: false, isoGrad: isoGradS,
    }, core.globalBufferPool);
  };
  _lcg = 0x9e3779b9;
  let solved;
  try { solved = solveExactPorosity(core, type, pf, resolution, buildOnce, isoGradS,
    design.tolerance === undefined ? 0.005 : Math.min(0.005, tolerance)); } catch (e) {
    console.error(`✗ scenario 构建失败: ${e?.message ?? e}`);
    process.exit(3);
  }
  const res = solved.res;
  const audit = core.auditMeshIndices(res.positions, res.indices);
  const watertight = audit.openEdges === 0 && audit.nonManifoldEdges === 0 && audit.degenTris === 0;
  if (!watertight) {
    // 2026-12-20 S4：圆柱容器的非流形边来自容器壁折痕（掐捏边），是否出现取决于等值面与网格的对齐，
    // 随分辨率不单调、不收敛（实测 gyroid k=1–3、R=48–128 仅 k=2 的个别档通过）——不宜再笼统建议
    // “提高分辨率”（暗示单调收敛），改为如实说明并指出可换分辨率逐档尝试
    console.error(`✗ scenario 水密门未过：开放边=${audit.openEdges} 非流形边=${audit.nonManifoldEdges} 退化面=${audit.degenTris} —— ${
      container === 'cylinder'
        ? '圆柱容器的非流形边来自容器壁折痕（掐捏边），是否出现取决于等值面与网格的对齐，随分辨率不单调、不收敛（本参数在当前分辨率未过）；可换分辨率逐档尝试（是否通过以水密门为准），或改用立方体容器'
        : `该 (曲面, 孔隙率, 容器) 组合在 R=${resolution} 下网格表示不可靠，建议提高 resolution`}`);
    process.exit(3);
  }
  // ── 网格实测孔隙率以导出 STL 的闭合体积为准（2026-12-19 交付验收批）──
  // 【2026-12-20 定向口径】surface-nets 的 porosityEstimate 现取统一绕向后的体积（与导出器共用
  // geometry/mesh-orientation.ts），原始索引流（未统一绕向）的比值另以 rawIndexSolidFraction 披露——
  // 原始索引流含绕向不一致三角时（实测 R48 各族 0~0.5% 三角，iwp 偏 0.34pp）两者不等。
  // 验收门与报告一律用 STL 真值；定向前的值仅作披露，割线校正的反馈量已是统一绕向后的值。
  // 尺寸契约单一真源（2026-10-24 审查 #1）：总宽 specimenSizeMm 基准——STL 与 INP 同消费
  // wcToMmFactorByWidth；默认 specimenSizeMm=periods 时与旧 wcToMmFactor(periods) 逐位一致
  const scale = core.wcToMmFactorByWidth(specimenSizeMm);
  const stlBuf = core.buildBinarySTL(res.positions, res.indices, scale, res.normals);
  const envelopeMm3 = container === 'cylinder' ? Math.PI * specimenSizeMm ** 3 / 4 : specimenSizeMm ** 3;
  const preOrientationPorosity = Number.isFinite(res.rawIndexSolidFraction)
    ? Math.max(0, Math.min(1, 1 - res.rawIndexSolidFraction)) : null;
  const meshPorosity = Math.max(0, Math.min(1, 1 - stlClosedVolume(stlBuf) / envelopeMm3));
  const isoUsed = solved.isoUsed;
  const deviation = Math.abs(meshPorosity - pf);
  const enforced = design.tolerance !== undefined;
  // 两条容差路径必须分列（2026-12-19）：scenario 的显式硬门/默认参考线 ≠ verify 的 3pp 判定下限
  const tolerancePolicy = {
    mode: enforced ? 'explicit_tolerance' : 'default_reference_line',
    note: enforced
      ? `设计文件显式给出 tolerance=${tolerance}：实测偏差超过即拒绝交付（退出码 3，不写任何产物）`
      : '设计文件未给 tolerance：默认 1pp 仅为参考线，超差照常交付并在 warnings 提示，不构成硬门',
    verifyPathNote: 'verify 命令另走一条路径：判定下限为 3pp（max(tolerance, 0.03)），并单列 withinRequestedTolerance 表示是否满足用户请求的容差；与本场景的显式硬门/默认参考线不是同一判据',
  };
  const porosityAcceptance = { target: pf, measured: Number.isFinite(meshPorosity) ? meshPorosity : null,
    deviation: Number.isFinite(deviation) ? deviation : null, tolerance, enforced,
    pass: Number.isFinite(deviation) && deviation <= tolerance, policy: tolerancePolicy };
  if (!Number.isFinite(deviation) || (enforced && !porosityAcceptance.pass)) {
    const out = { command: 'scenario', stage: 'porosity_deviation', designPath, porosityAcceptance, files: [] };
    if (json) console.log(JSON.stringify(out, null, 2));
    else console.error('✗ scenario 孔隙率未达标，未写入产物：' + JSON.stringify(porosityAcceptance));
    process.exit(3);
  }

  // ── 4. 交付物：STL（mm，已在上方按验收口径建好）+ Abaqus INP（体素 C3D8 + PBC 压缩工况）──
  const stlFile = `${outPrefix}.stl`;
  let inpText = null, nodeCount = 0, elemCount = 0, voxelPorosity = NaN;
  let voxel = null;
  if (!isoGradS) {
    voxel = core.buildVoxelModel({
      type, periods, weights: core.getDefaultWeights(type), structureMode: mode, containerShape: container,
      thickness: 1.0, targetPorosity: pf, iso: 0, customFormula: '',
    }, resolution);
    const inp = core.buildAbaqusInp(voxel, {
      youngModulusMPa: matGPa * 1000, poisson, nominalStrain, specimenSizeMm,
    });
    inpText = inp.text; nodeCount = inp.nodeCount; elemCount = inp.elemCount;
    voxelPorosity = 1 - voxel.solidCount / voxel.insideCount; // 容器内体素口径（cube=R³；cylinder=柱内格点——全盒分母曾致 21.5pp 虚高）
  }

  // ── 5. 验证报告（MD + JSON，reportVersion 2：力学指标逐项带语义/模型/适用域）──
  const sha16 = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 16);
  const mechanics = buildMechanicsReport(type, rel, material, mode, periods, isoGradS !== null, inpText !== null,
    { youngModulusMPa: matGPa * 1000, poisson, nominalStrain, specimenSizeMm });
  // INP 只是求解输入：有无交付、约束实况、周期方程有无、结果有无——逐项如实声明
  const simulation = inpText !== null ? {
    inp: { delivered: true, file: `${outPrefix}.inp`, element: 'C3D8', nodeCount, elemCount,
      loading: '单轴压缩：NSET_BOTTOM 的 U3=0、NSET_TOP 的 U3=−名义应变×L；仅约束轴向自由度，横向平移与绕轴转动等刚体自由度未约束（求解前需复核）',
      periodic: '含按周期面命名的 NSET_PBC_X0..Z1 节点集，仅为节点分组；文件内无 *EQUATION，周期边界方程未施加' },
    solverRun: false, results: 'none',
    note: 'INP 只是求解输入；本交付不含任何求解结果（应力/应变/反力曲线均未取得），也不含实体压缩试验数据',
  } : {
    inp: { delivered: false, reason: '渐变等值场（isoGrad）模式下体素模型不支持（分位二分无渐变语义），未生成 INP；mechanics.inpElastic 仅为模板值，不是已交付模型' },
    solverRun: false, results: 'none',
    note: '本交付不含 INP，也无任何求解结果与实体压缩试验数据',
  };
  const reportJson = {
    command: 'scenario', scenario: 'bone-scaffold-template (M5)', reportVersion: 2,
    porosityAcceptance,
    warnings: porosityAcceptance.pass ? [] : ['网格偏差超过默认 1pp 参考线；未指定强制容差。'],
    design: { type, porosity: pf, material, materialLabel: MATERIAL_LABELS[material], resolution, periods, container, mode, tolerance, nominalStrain, specimenSizeMm, cellSizeMm: +(specimenSizeMm / periods).toFixed(6) },
    isoGrad: isoGradS ? { values: design.isoGrad.values, band: design.isoGrad.band === undefined ? 0.4 : Number(design.isoGrad.band), dir: 'z' } : undefined,
    geometry: {
      isoUsed: +isoUsed.toFixed(6), rounds: solved.trace.length, porosityTrace: solved.trace,
      meshPorosity: +meshPorosity.toFixed(6), meshPorosityDeviation: +deviation.toFixed(6),
      meshPorosityBasis: 'exported-stl-closed-volume',
      preOrientationPorosity: Number.isFinite(preOrientationPorosity) ? +preOrientationPorosity.toFixed(6) : null,
      voxelIsoUsed: Number.isFinite(voxel?.isoUsed) ? voxel.isoUsed : null,
      voxelPorosity: Number.isFinite(voxelPorosity) ? +voxelPorosity.toFixed(6) : null,
      voxelSolidCount: Number.isFinite(voxelPorosity) ? voxel.solidCount : null,
      voxelInsideCount: Number.isFinite(voxelPorosity) ? voxel.insideCount : null,
      watertight: { openEdges: audit.openEdges, nonManifoldEdges: audit.nonManifoldEdges, degenTris: audit.degenTris },
      vertCount: res.vertCount, triCount: res.triCount,
    },
    mechanics,
    simulation,
    files: [
      { path: stlFile, bytes: stlBuf.byteLength, sha256_16: sha16(Buffer.from(stlBuf)), role: '水密网格（mm，打印/CFD）' },
      ...(inpText !== null ? [{ path: `${outPrefix}.inp`, bytes: Buffer.byteLength(inpText), sha256_16: sha16(inpText),
        role: 'Abaqus 体素压缩模型输入（C3D8；BOTTOM/TOP 仅约束 U3；NSET_PBC_* 仅为命名节点集，未施加 *EQUATION）', nodeCount, elemCount }] : []),
    ],
    boundary: isoGradS
      ? '报告口径：渐变等值场模式下 INP 体素模型暂不支持（体素二分无渐变语义）已跳过——渐变工况的仿真交付待扩展；力学预测为解析估算非仿真结果'
      : '报告口径：孔隙率双口径（网格=导出 STL 闭合体积/容器包络；体素=容器内体素分位）随分辨率收敛；INP 体素模型不含端板（多孔芯层口径，端板属增材工艺层）；力学预测为解析估算非仿真结果；INP 压缩结果以 Abaqus 实跑为准',
    elapsedMs: Date.now() - t0,
  };
  const er = mechanics.engineeringReference;
  const KIND_CN = { analytic_prediction: '解析预测', empirical_estimate: '经验估计', not_available: '无' };
  const vsBand = (v, band) => (v < band[0] ? '低于对照区间' : v > band[1] ? '高于对照区间' : '落在对照区间内');
  const md = [
    `# TPMS 场景验证报告 — ${type} 支架 @ ${(pf * 100).toFixed(1)}% 孔隙率`,
    '',
    `生成：${new Date().toISOString()}｜scenario 命令（M5 骨支架场景模板）｜耗时 ${reportJson.elapsedMs}ms`,
    '',
    '## 1. 设计参数',
    '| 项 | 值 |', '|---|---|',
    `| 曲面族 | ${type} |`, `| 目标孔隙率 | ${(pf * 100).toFixed(1)}% |`,
    `| 材料 | ${MATERIAL_LABELS[material]}（E=${matGPa} GPa, ν=${poisson}） |`,
    `| 结构/容器 | ${mode} / ${container} |`, `| 分辨率/周期 | R=${resolution} / ${periods} 周期 |`,
    `| 试样尺寸 | 总宽 ${specimenSizeMm} mm = ${periods} 周期 × 单胞 ${(specimenSizeMm / periods).toFixed(4)} mm（${scale.toFixed(4)} mm/wc，STL/INP 同基准——2026-10-24 审查 #1 尺寸契约） |`,
    '',
    '## 2. 几何交付（STL 网格）',
    `- 等值常数 iso = ${isoUsed.toFixed(6)}（exact 解析求根 + ${solved.trace.length} 轮网格实测校正）`,
    `- 网格实测孔隙率 **${(meshPorosity * 100).toFixed(2)}%**（导出 STL 闭合体积口径，目标偏差 ${(Math.abs(meshPorosity - pf) * 100).toFixed(2)}pp）`,
    ...(Number.isFinite(preOrientationPorosity) && Math.abs(preOrientationPorosity - meshPorosity) >= 1e-4
      ? [`- 全局定向前的索引流测量（未统一绕向的网格发散体积）为 ${(preOrientationPorosity * 100).toFixed(2)}%，与 STL 真值差 ${((preOrientationPorosity - meshPorosity) * 100).toFixed(3)}pp；求解器内部读数已改用统一绕向后的体积，此值仅作定向偏差披露，不参与校正与验收`] : []),
    `- 孔隙率验收：${(tolerance * 100).toFixed(3)}pp（${enforced ? '显式硬门' : '默认参考线，非硬门'}），${porosityAcceptance.pass ? '达标' : '超差，仍交付'}`,
    `- 水密三硬指标：开放边 ${audit.openEdges} / 非流形边 ${audit.nonManifoldEdges} / 退化面 ${audit.degenTris}（全零通过）`,
    `- 顶点 ${res.vertCount} / 三角 ${res.triCount}`,
    '',
    ...(inpText !== null ? [
      '## 3. 仿真交付（Abaqus INP：仅为求解输入，未运行求解器，不含任何结果）',
      `- 体素模型 R=${resolution}：C3D8 单元 ${elemCount} 个 / 节点 ${nodeCount} 个（单元=固相体素，棱长 h=L/R=${(specimenSizeMm / resolution).toFixed(6)} mm）`,
      `- 体素孔隙率 ${(voxelPorosity * 100).toFixed(2)}%（体素分位二分口径；与目标差 ${(Math.abs(voxelPorosity - pf) * 100).toFixed(2)}pp；与网格口径 ${(meshPorosity * 100).toFixed(2)}% 分别求解等值参数，双口径并列披露）`,
      `- 材料：\`*ELASTIC\` E=${matGPa * 1000} MPa，ν=${poisson}（mm-N-MPa 单位制；基体工程近似值，非本批材料实测）`,
      `- 载荷：单轴压缩名义应变 ${nominalStrain} → NSET_TOP 的 U3=${(-(nominalStrain * specimenSizeMm)).toFixed(6)} mm，NSET_BOTTOM 的 U3=0（仅约束轴向；横向平移与绕轴转动等刚体自由度未约束，求解前需复核——INP 注释 “bottom fixed” 实指仅 U3）`,
      '- 周期边界：含 NSET_PBC_X0..Z1 命名节点集（仅节点分组），文件内无 `*EQUATION`，周期边界方程未施加',
    ] : [
      '## 3. 仿真交付（Abaqus INP）',
      `- 渐变等值场（isoGrad ${JSON.stringify(design.isoGrad)}）模式下体素模型不支持，本交付未生成 INP；报告 JSON 的 mechanics.inpElastic 仅为模板值，不是已交付模型`,
    ]),
    '',
    '## 4. 力学预测（解析工程口径：非逐例 FEA、非试验）',
    '| 量 | 预测值 | 相对基体的归一值 | 数值种类 | 模型 | 适用域与核验 |',
    '|---|---|---|---|---|---|',
    ...Object.values(mechanics.metrics).map((m) => {
      const val = m.value === null ? '—（无模型，不给出数值）' : `${m.value.toFixed(m.unit === 'GPa' ? 4 : 2)} ${m.unit}`;
      const norm = m.value === null ? '—' : `${m.normalized}`;
      const model = m.model
        ? `${m.model.label}（密度取 ${m.model.density === 'mapped' ? `ρ̂，${mechanics.density.mapping}` : 'ρ̄'}）`
        : m.reason;
      return `| ${m.name} | ${val} | ${norm} | ${KIND_CN[m.kind]} | ${model} | ${m.applicability ?? '—'} |`;
    }),
    `- 基体：${MATERIAL_LABELS[material]}（${material}），Es=${matGPa} GPa，σs=${core.BASE_YIELD_STRENGTH[material]} MPa——平台常数表工程近似值，非本批材料实测`,
    `- 密度口径：名义 ρ̄=${rel.toFixed(4)}（=1−目标孔隙率，设计输入）；模型内部映射 ${mechanics.density.mapped === null ? '无（非 FEA 标定族，直接用 ρ̄）' : `ρ̂=${mechanics.density.mapped}（${mechanics.density.mapping}）`}。网格实测与体素计数孔隙率是离散表示读数，不代入上式`,
    '',
    '### 工程对照区间（不参与验收，也不是置信区间）',
    '| 量 | 预测 | 对照区间 | 关系 |', '|---|---|---|---|',
    `| E* | ${mechanics.youngsModulusGPa} GPa | [${er.youngsModulusGPa[0]}, ${er.youngsModulusGPa[1]}]（${er.youngsModulusFormula}） | ${vsBand(mechanics.youngsModulusGPa, er.youngsModulusGPa)} |`,
    `| 屈服/平台 | ${mechanics.yieldStrengthMPa} MPa | [${er.yieldStrengthMPa[0]}, ${er.yieldStrengthMPa[1]}]（${er.yieldStrengthFormula}） | ${vsBand(mechanics.yieldStrengthMPa, er.yieldStrengthMPa)} |`,
    '',
    '### 跨域使用提示',
    ...mechanics.crossDomainNotes.map((s) => `- ${s}`),
    '',
    '## 5. 交付物',
    '| 文件 | 字节 | sha256(16) | 用途 |', '|---|---|---|---|',
    ...reportJson.files.map((f) => `| ${f.path} | ${f.bytes} | \`${f.sha256_16}\` | ${f.role} |`),
    '',
    '## 6. 边界与限制（诚实声明）',
    '- 力学预测为解析工程估算（数值种类与适用域见第 4 节逐项标注），非仿真结果、非试验数据；压缩响应以 Abaqus 实跑与实体试验为准',
    ...(inpText !== null ? [
      '- STL 与 INP 共用设计目标和尺寸，但网格与体素分别求解等值参数，不能视为相同几何',
      '- INP 只约束 BOTTOM/TOP 的 U3 且未施加周期边界方程：横向刚体自由度未消除、周期均匀化方程未建立，均需在求解前处理；本报告不代表模型已通过可解性验证',
    ] : ['- 渐变等值场模式下 INP 体素模型暂不支持（本交付无 INP）']),
    '- 高谐波曲面族（iwp/frd/lidinoid/splitp）低分辨率下网格表示物理受限，偏差 >2pp 时建议 R=96',
    `- 容差路径：${tolerancePolicy.note}。${tolerancePolicy.verifyPathNote}`,
    '',
  ].join('\n');
  const mdFile = `${outPrefix}.report.md`;
  const reportJsonFile = `${outPrefix}.report.json`;
  // 先生成两种几何和报告，再写文件，避免构建中断时留下半套产物。
  writeFileSync(stlFile, Buffer.from(stlBuf));
  if (inpText !== null) writeFileSync(`${outPrefix}.inp`, inpText, 'utf8');
  writeFileSync(mdFile, md, 'utf8');
  writeFileSync(reportJsonFile, JSON.stringify(reportJson, null, 2), 'utf8');

  if (json) { console.log(JSON.stringify(reportJson, null, 2)); return; }
  console.log('TPMS 场景交付（M5 骨支架模板：设计 → 求解 → STL+INP → 验证报告）');
  console.log('  ───────────────────────────────');
  console.log(`  方案         ${type} / ${(pf * 100).toFixed(1)}% / ${MATERIAL_LABELS[material]} / R=${resolution} × ${periods} 周期`);
  if (!porosityAcceptance.pass) console.log('  注意：超过默认 1pp 参考线；未设置强制容差。');
  const voxelTxt = inpText !== null ? `｜体素口径 ${(voxelPorosity * 100).toFixed(2)}%` : '｜渐变模式（INP 跳过）';
  console.log(`  网格实测孔隙率 ${(meshPorosity * 100).toFixed(2)}%（偏差 ${(Math.abs(meshPorosity - pf) * 100).toFixed(2)}pp）${voxelTxt}`);
  console.log(`  E* 预测      ${mechanics.youngsModulusGPa.toFixed(3)} GPa（工程对照区间 [${er.youngsModulusGPa[0].toFixed(3)}, ${er.youngsModulusGPa[1].toFixed(3)}]，不参与验收）`);
  console.log(`  强度预测     ${Object.values(mechanics.metrics).slice(1).map((m) => `${m.name} ${m.value === null ? '—（无模型）' : m.value.toFixed(2) + ' MPa'}`).join(' / ')}`);
  const inpTxt = inpText !== null ? ` + ${outPrefix}.inp（C3D8×${elemCount}）` : '（渐变模式 INP 跳过）';
  console.log(`  交付         ${stlFile}${inpTxt} + ${mdFile} + ${reportJsonFile}`);
}

const KNOWN_FLAGS = {
  list: ['json', 'help'],
  estimate: ['type', 'porosity', 'material', 'json', 'help'],
  mesh: ['type', 'porosity', 'periods', 'resolution', 'container', 'mode', 'porosity-solver', 'iso-grad', 'hybrid', 'container-mesh', 'container-blend', 'cfd-polyMesh', 'flow-axis', 'flow-rate', 'nu', 'physical-scale', 'radial-grad', 'ta', 'tb', 'region-inner', 'region-r', 'region-blend', 'specimen-size', 'out', 'json', 'help'],
  solve: ['type', 'porosity', 'periods', 'resolution', 'container', 'mode', 'tolerance', 'max-rounds', 'iso-grad', 'hybrid', 'out', 'json', 'help'],
  verify: ['design', 'max-rounds', 'json', 'help'],
  scenario: ['design', 'json', 'help'],
  slice: ['type', 'porosity', 'periods', 'resolution', 'layers', 'container', 'container-mesh', 'physical-scale', 'mode', 'format', 'out', 'json', 'help'],
  overhang: ['input', 'critical', 'search', 'json', 'help'],
  'cfd-post': ['q1', 'dp1', 'q2', 'dp2', 'mu', 'rho', 'kinematic', 'box-mm', 'length-mm', 'wss', 'json', 'help'],
  pareto: ['target-e', 'target-k', 'top', 'json', 'help'],
};

const a = parseArgs(process.argv.slice(2));
const json = a.json === true;
const cmd = a._[0];
a._ = a._.slice(1); // 命令字出栈，其余位置参数供子命令校验
{
  const known = KNOWN_FLAGS[cmd];
  if (known) {
    const unknown = Object.keys(a).filter((k) => k !== '_' && !known.includes(k));
    if (unknown.length) die(`未知选项 ${unknown.map((k) => '--' + k).join(' ')}（${cmd} 支持: --${known.join(' --')}）`);
  }
}
if (cmd === 'list') cmdList(json);
else if (cmd === 'estimate') cmdEstimate(a, json);
else if (cmd === 'mesh') cmdMesh(a, json);
else if (cmd === 'solve') cmdSolve(a, json);
else if (cmd === 'verify') cmdVerify(core, a, json);
else if (cmd === 'scenario') cmdScenario(a, json);
else if (cmd === 'slice') cmdSlice(a, json);
else if (cmd === 'overhang') cmdOverhang(a, json);
else if (cmd === 'cfd-post') cmdCfdPost(a, json);
else if (cmd === 'pareto') await cmdPareto(a, json);
else {
  console.log('TPMS Agent CLI（M0 数学层 + M1 几何闭环 + M5 场景模板）');
  console.log('用法:');
  console.log('  node tpms.mjs list');
  console.log('  node tpms.mjs estimate --type gyroid --porosity 0.65 [--material tc4] [--json]');
  console.log('  node tpms.mjs mesh --type gyroid --porosity 0.65 [--periods 6] [--resolution 64] [--out 文件.stl] [--json]');
  console.log('  node tpms.mjs solve --type gyroid --porosity 0.65 [--tolerance 0.01] [--max-rounds 5] [--json]');
  console.log('  node tpms.mjs verify --design 设计.json [--max-rounds 5] [--json]');
  console.log('  node tpms.mjs scenario --design 方案.json   # M5：一条指令 → STL+INP+验证报告');
  console.log('  node tpms.mjs overhang --input 模型.stl [--critical 45] [--search]   # 可打印性审计：悬垂角 + 最优摆盘');
  console.log('  node tpms.mjs cfd-post --q1 8.33e-9 --dp1 0.5 --q2 8.33e-8 --dp2 15  # Forchheimer 两点分离 → K_int/WSS 诊断');
  console.log('  node tpms.mjs pareto --target-e 2 --target-k 5 [--top 3] [--json]  # 逆设计：性能愿望 → 最优设计 top-k');
  console.log(`曲面类型: ${BUILTIN_TYPES.join(' ')}`);
  console.log(`材料:     ${Object.keys(core.BASE_MODULUS).join(' ')}`);
  if (cmd !== undefined && cmd !== 'help') { console.error(`\n✗ 未知命令 "${cmd}"`); process.exit(2); }
}
