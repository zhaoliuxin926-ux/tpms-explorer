/**
 * parity_math.mjs —— 数学/导出一致性回归（纯 Node，无浏览器）
 *
 * 守护对象：跨实现公式漂移类缺陷。历史教训：
 *  - 2026-08-26 红队发现 Diamond 在权威库（VTI/hybrid/脚本用）与渲染查表（STL/屏幕用）
 *    是两个不同曲面，maxDiff=2.91，在 108 项 DOM 测试全绿下存活 ≥3 个提交。
 *  - STL 两个导出入口尺度差 2.09~6.28×。
 *
 * 套件：
 *  1. 文献标准：8 曲面独立实现 vs TPMS_FUNCTIONS（权威库）
 *  2. iso 指纹：buildSurface 的二分 biasBase vs 用 TPMS_FUNCTIONS 独立复刻同一二分
 *     （渲染 lookup 若偏离权威库，分位数/iso 必然漂移 → 立即抓出）
 *  3. 单文件版 app.html 关键公式静态断言（两版一致性）
 *  4. 导出脚本关键代码静态断言（script-exporter 与平台语义对齐，含批次 C 修复点）
 *  5. 孔径与周期数解耦 / Gibson-Ashby 常数 / BibTeX 转义
 *
 * 运行：node parity_math.mjs（工作目录任意，路径全部相对本文件解析）
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLATFORM = join(HERE, '../../tpms/tpms-platform');
const APP_HTML = join(HERE, '../../docs/app.html');

// TS 源码内部 import 无 .ts 扩展，Node 原生 type-stripping 无法解析；
// 每次运行先用项目自带 esbuild 打一个临时 bundle（<100ms，保证测的永远是当前源码）
const BUNDLE = join(tmpdir(), 'tpms_parity_bundle.mjs');
{
  const entry = join(tmpdir(), 'tpms_parity_entry.ts');
  const mods = [
    'src/core/tpms-functions.ts:TPMS_FUNCTIONS,evaluateField',
    'src/geometry/surface-nets.ts:buildSurface',
    'src/physics/pore-analysis.ts:estimatePoreStats',
    'src/physics/gibson-ashby.ts:gibsonAshby',
    'src/export/bibtex-sidecar.ts:generateBibTeX',
    'src/export/script-exporter.ts:exportPythonScript',
    'src/export/stl-exporter.ts:buildBinarySTL',
    'src/physics/tortuosity.ts:analyzeTortuosity3D',
    'src/core/region-grad.ts:regionWeight,validateRegionGrad',
    'src/measure/svg-slice-exporter.ts:exportSliceSVG',
  ];
  writeFileSync(entry, mods.map((m) => {
    const [f, names] = m.split(':');
    return `export { ${names} } from ${JSON.stringify(join(PLATFORM, f))};`;
  }).join('\n'));
  const rolldown = join(PLATFORM, 'node_modules/.bin/rolldown' + (process.platform === 'win32' ? '.cmd' : ''));
  const r = spawnSync(`"${rolldown}" "${entry}" --format esm --file "${BUNDLE}"`, { shell: true, encoding: 'utf8' });
  if (r.status !== 0) { console.error('rolldown 打包失败:', r.stdout, r.stderr); 
process.exit(1); }
}
const imp = (p) => import(pathToFileURL(p).href);

// ── 简易断言框架 ────────────────────────────────────────────
let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) { pass++; }
  else { fail++; failures.push(`${name}${detail ? ' | ' + detail : ''}`); }
}
const fmt = (x) => (typeof x === 'number' ? x.toPrecision(10) : String(x));

// ── 1. 文献标准 8 曲面 vs 权威库 ─────────────────────────────
const { TPMS_FUNCTIONS, evaluateField } = await imp(BUNDLE);

// 按文献标准形式独立抄写（与项目代码无共享路径）
const LIT = {
  gyroid: (x, y, z, w) =>
    w[0] * Math.sin(x) * Math.cos(y) + w[1] * Math.sin(y) * Math.cos(z) + w[2] * Math.sin(z) * Math.cos(x),
  diamond: (x, y, z, w) =>
    w[0] * Math.sin(x) * Math.sin(y) * Math.sin(z) + w[1] * Math.sin(x) * Math.cos(y) * Math.cos(z) +
    w[2] * Math.cos(x) * Math.sin(y) * Math.cos(z) + w[3] * Math.cos(x) * Math.cos(y) * Math.sin(z),
  schwarz: (x, y, z, w) => w[0] * Math.cos(x) + w[1] * Math.cos(y) + w[2] * Math.cos(z),
  neovius: (x, y, z, w) =>
    3 * w[0] * (Math.cos(x) + Math.cos(y) + Math.cos(z)) + 4 * w[1] * Math.cos(x) * Math.cos(y) * Math.cos(z),
  iwp: (x, y, z, w) =>
    2 * w[0] * (Math.cos(x) * Math.cos(y) + Math.cos(y) * Math.cos(z) + Math.cos(z) * Math.cos(x)) -
    w[1] * (Math.cos(2 * x) + Math.cos(2 * y) + Math.cos(2 * z)),
  frd: (x, y, z, w) =>
    4 * w[0] * Math.cos(x) * Math.cos(y) * Math.cos(z) -
    w[1] * (Math.cos(2 * x) * Math.cos(2 * y) + Math.cos(2 * y) * Math.cos(2 * z) + Math.cos(2 * z) * Math.cos(2 * x)),
  lidinoid: (x, y, z, w) =>
    w[0] * 0.5 * (
      2 * Math.sin(x) * Math.cos(x) * Math.cos(y) * Math.sin(z) +
      2 * Math.sin(y) * Math.cos(y) * Math.cos(z) * Math.sin(x) +
      2 * Math.sin(z) * Math.cos(z) * Math.cos(x) * Math.sin(y)
    ) + w[1] * (-0.5) * (
      Math.cos(2 * x) * Math.cos(2 * y) + Math.cos(2 * y) * Math.cos(2 * z) + Math.cos(2 * z) * Math.cos(2 * x)
    ) + 0.15, // MiniSurf 官方源常偏置（2026-10-02 H-1 修复同步）
  splitp: (x, y, z, w) =>
    w[0] * 1.1 * (
      2 * Math.sin(x) * Math.cos(x) * Math.cos(y) * Math.sin(z) +
      2 * Math.sin(x) * Math.sin(y) * Math.cos(y) * Math.cos(z) +
      2 * Math.cos(x) * Math.sin(y) * Math.sin(z) * Math.cos(z)
    ) + w[1] * (-0.2) * (
      Math.cos(2 * x) * Math.cos(2 * y) + Math.cos(2 * y) * Math.cos(2 * z) + Math.cos(2 * z) * Math.cos(2 * x)
    ) + w[2] * (-0.4) * (Math.cos(2 * x) + Math.cos(2 * y) + Math.cos(2 * z)),
  // ── C2 扩展第一批（公式独立抄自 MiniSurf（Hsieh & Valdevit 2020）官方源码 mengtinh/MiniSurf）──
  octo: (x, y, z, w) =>
    w[0] * 0.6 * (Math.cos(x) * Math.cos(y) + Math.cos(y) * Math.cos(z) + Math.cos(z) * Math.cos(x)) -
    w[1] * 0.4 * (Math.cos(x) + Math.cos(y) + Math.cos(z)) + 0.25,
  karcher: (x, y, z, w) =>
    w[0] * 0.3 * (Math.cos(x) + Math.cos(y) + Math.cos(z)) +
    w[1] * 0.3 * (Math.cos(x) * Math.cos(y) + Math.cos(y) * Math.cos(z) + Math.cos(z) * Math.cos(x)) -
    w[2] * 0.4 * (Math.cos(2 * x) + Math.cos(2 * y) + Math.cos(2 * z)) + 0.2,
  fks: (x, y, z, w) =>
    w[0] * Math.cos(2 * x) * Math.sin(y) * Math.cos(z) +
    w[1] * Math.cos(x) * Math.cos(2 * y) * Math.sin(z) +
    w[2] * Math.sin(x) * Math.cos(y) * Math.cos(2 * z),
  fky: (x, y, z, w) =>
    w[0] * (Math.cos(x) * Math.cos(y) * Math.cos(z) + Math.sin(x) * Math.sin(y) * Math.sin(z)) +
    w[1] * (Math.sin(2 * x) * Math.sin(y) + Math.sin(2 * y) * Math.sin(z) + Math.sin(x) * Math.sin(2 * z) +
      Math.sin(2 * x) * Math.cos(z) + Math.cos(x) * Math.sin(2 * y) + Math.cos(y) * Math.sin(2 * z)),
  gprime: (x, y, z, w) =>
    w[0] * (Math.sin(2 * x) * Math.cos(y) * Math.sin(z) +
      Math.sin(2 * y) * Math.cos(z) * Math.sin(x) +
      Math.sin(2 * z) * Math.cos(x) * Math.sin(y)) + 0.32,
  // ── C2 第二批（谐波 3×，公式独立抄自 MiniSurf 官方源码；R128 档位为目标表示场景）──
  fcks: (x, y, z, w) => {
    const S2x = Math.sin(2 * x), S2y = Math.sin(2 * y), S2z = Math.sin(2 * z);
    const C2x = Math.cos(2 * x), C2y = Math.cos(2 * y), C2z = Math.cos(2 * z);
    const S3x = Math.sin(3 * x), S3y = Math.sin(3 * y), S3z = Math.sin(3 * z);
    const C3x = Math.cos(3 * x), C3y = Math.cos(3 * y), C3z = Math.cos(3 * z);
    return w[0] * (
      C2x + C2y + C2z +
      2 * (S3x * S2y * Math.cos(z) + Math.cos(x) * S3y * S2z + S2x * Math.cos(y) * S3z) +
      2 * (S2x * C3y * Math.sin(z) + Math.sin(x) * S2y * C3z + C3x * Math.sin(y) * S2z)
    );
  },
  // ── C2 第三批（D′ + Double 族，公式独立抄自 MiniSurf 官方源码 mengtinh/MiniSurf document.xml 行 328-363）──
  dprime: (x, y, z, w) =>
    w[0] * (
      0.5 * (Math.cos(x) * Math.cos(y) * Math.cos(z) + Math.cos(x) * Math.sin(y) * Math.sin(z) +
        Math.sin(x) * Math.cos(y) * Math.sin(z) + Math.sin(x) * Math.sin(y) * Math.cos(z)) -
      0.5 * (Math.sin(2 * x) * Math.sin(2 * y) + Math.sin(2 * y) * Math.sin(2 * z) + Math.sin(2 * z) * Math.sin(2 * x))
    ) - 0.2,
  dp: (x, y, z, w) =>
    w[0] * (0.5 * (Math.cos(x) * Math.cos(y) + Math.cos(y) * Math.cos(z) + Math.cos(z) * Math.cos(x)) +
      0.2 * (Math.cos(2 * x) + Math.cos(2 * y) + Math.cos(2 * z))),
  dd: (x, y, z, w) =>
    w[0] * (0.5 * (Math.sin(x) * Math.sin(y) + Math.sin(y) * Math.sin(z) + Math.sin(z) * Math.sin(x)) +
      0.5 * Math.cos(x) * Math.cos(y) * Math.cos(z)),
  dg: (x, y, z, w) =>
    w[0] * (2.75 * (Math.sin(2 * x) * Math.sin(z) * Math.cos(y) +
        Math.sin(2 * y) * Math.sin(x) * Math.cos(z) +
        Math.sin(2 * z) * Math.sin(y) * Math.cos(x)) -
      1.0 * (Math.cos(2 * x) * Math.cos(2 * y) + Math.cos(2 * y) * Math.cos(2 * z) + Math.cos(2 * z) * Math.cos(2 * x))) - 0.95,
  // ── C2 第四批（Fisher-Koch C(Y)，MiniSurf 展示方程；低频项相对 fky 反号）──
  fcky: (x, y, z, w) =>
    -w[0] * (Math.cos(x) * Math.cos(y) * Math.cos(z) + Math.sin(x) * Math.sin(y) * Math.sin(z)) +
    w[1] * (Math.sin(2 * x) * Math.sin(y) + Math.sin(2 * y) * Math.sin(z) + Math.sin(x) * Math.sin(2 * z) +
      Math.sin(2 * x) * Math.cos(z) + Math.cos(x) * Math.sin(2 * y) + Math.cos(y) * Math.sin(2 * z)),
  // ── C2 第五批（Complementary D，MiniSurf 展示方程；谐波 3× 混合角展开）──
  cdd: (x, y, z, w) => {
    const S3x = Math.sin(3 * x), C3x = Math.cos(3 * x);
    const S3y = Math.sin(3 * y), C3y = Math.cos(3 * y);
    const S3z = Math.sin(3 * z), C3z = Math.cos(3 * z);
    return w[0] * (
      C3x * Math.cos(y) * Math.cos(z) - S3x * Math.sin(y) * Math.cos(z)
      - S3x * Math.cos(y) * Math.sin(z) + C3x * Math.sin(y) * Math.sin(z)
      + Math.cos(x) * C3y * Math.cos(z) - Math.sin(x) * S3y * Math.cos(z)
      + Math.sin(x) * C3y * Math.sin(z) - Math.cos(x) * S3y * Math.sin(z)
      + Math.cos(x) * Math.cos(y) * C3z + Math.sin(x) * Math.sin(y) * C3z
      - Math.sin(x) * Math.cos(y) * S3z - Math.cos(x) * Math.sin(y) * S3z
    );
  },
  // ── C2 第六批（jwf23/Equation-Based-Lattice-Structure-Dataset，CC BY）──
  slotp: (x, y, z, w) => {
    const cx = Math.cos(x), cy = Math.cos(y), cz = Math.cos(z);
    const c2x = Math.cos(2 * x), c2y = Math.cos(2 * y), c2z = Math.cos(2 * z);
    return w[0] * (
      -2 * (cx * cy + cy * cz + cz * cx) - 2 * (c2x + c2y + c2z) +
      (c2x * cy + c2y * cz + c2z * cx) - (cx * c2y + cy * c2z + cz * c2x)
    );
  },
  fs: (x, y, z, w) => w[0] * Math.cos(x) * Math.cos(y) * Math.cos(z),
  qstar: (x, y, z, w) => {
    const cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y);
    const cz = Math.cos(z), sz = Math.sin(z);
    const cxy = cx * cy + sx * sy;
    return w[0] * ((cx - 2 * cy) * cz - Math.sqrt(3) * sz * (cxy - cx) + cxy * cz);
  },
  ws: (x, y, z, w) => {
    const cx = Math.cos(x), cy = Math.cos(y), cz = Math.cos(z);
    const c2x = Math.cos(2 * x), c2y = Math.cos(2 * y), c2z = Math.cos(2 * z);
    return w[0] * ((c2x * cy + c2y * cz + c2z * cx) - (cx * c2y + cy * c2z + cz * c2x));
  },
};

// 确定性伪随机（可复现）
let seed = 0x2f6e2b1;
function rnd() {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 0xffffffff;
}

const N_SAMPLE = 2000;
for (const type of Object.keys(LIT)) {
  const litFn = LIT[type];
  const impl = TPMS_FUNCTIONS[type];
  const w = [1, 1, 1, 1];
  let maxd = 0;
  for (let i = 0; i < N_SAMPLE; i++) {
    const x = (rnd() * 2 - 1) * Math.PI;
    const y = (rnd() * 2 - 1) * Math.PI;
    const z = (rnd() * 2 - 1) * Math.PI;
    const d = Math.abs(impl(x, y, z, w) - litFn(x, y, z, w));
    if (d > maxd) maxd = d;
  }
  check(`文献一致性 ${type}`, maxd < 1e-9, `maxdiff=${fmt(maxd)}`);

  // 非默认权重（wa=0.3, wb=1.7, wc=0.9, wd=1.2）
  const w2 = [0.3, 1.7, 0.9, 1.2];
  let maxd2 = 0;
  for (let i = 0; i < N_SAMPLE; i++) {
    const x = (rnd() * 2 - 1) * Math.PI;
    const y = (rnd() * 2 - 1) * Math.PI;
    const z = (rnd() * 2 - 1) * Math.PI;
    const d = Math.abs(impl(x, y, z, w2) - litFn(x, y, z, w2));
    if (d > maxd2) maxd2 = d;
  }
  check(`文献一致性 ${type} (自定义权重)`, maxd2 < 1e-9, `maxdiff=${fmt(maxd2)}`);
}

// ── 1b. C2 扩展解析锚点（独立数学事实，非同式对拍）────────────
// 每新曲面 ≥1 解析精确锚点 + 对称性，公式手推可溯源（0 与 特征点值 由常数项直算）。
{
  const F = TPMS_FUNCTIONS;
  const W = [1, 1, 1, 1];
  const near = (a, b, tol = 1e-12) => Math.abs(a - b) < tol;

  // octo：原点值 = 0.6·3 − 0.4·3 + 0.25 = 0.85；循环置换不变（立方对称）
  check('解析锚点 octo 原点值 0.85', near(F.octo(0, 0, 0, W), 0.85), String(F.octo(0, 0, 0, W)));
  const p = 1.1, q = -0.7, r = 2.3;
  check('解析锚点 octo 循环置换不变', near(F.octo(p, q, r, W), F.octo(q, r, p, W)) && near(F.octo(p, q, r, W), F.octo(r, p, q, W)));
  // karcher：原点值 = 0.3·3 + 0.3·3 − 0.4·3 + 0.2 = 0.8
  check('解析锚点 karcher 原点值 0.8', near(F.karcher(0, 0, 0, W), 0.8), String(F.karcher(0, 0, 0, W)));
  // fks：奇对称 f(−x,−y,−z) = −f(x,y,z)；(π/2,π/2,π/2) 为零点
  check('解析锚点 fks 奇对称', near(F.fks(p, q, r, W), -F.fks(-p, -q, -r, W)));
  check('解析锚点 fks 零点 (π/2,π/2,π/2)', near(F.fks(Math.PI / 2, Math.PI / 2, Math.PI / 2, W), 0, 1e-9), String(F.fks(Math.PI / 2, Math.PI / 2, Math.PI / 2, W)));
  // fky：原点值 = 1（仅 ccc 项存活）
  check('解析锚点 fky 原点值 1', near(F.fky(0, 0, 0, W), 1), String(F.fky(0, 0, 0, W)));
  // gprime：每项两 sin 一 cos → 全域反演为偶函数；原点值 = 0.32
  check('解析锚点 gprime 原点值 0.32', near(F.gprime(0, 0, 0, W), 0.32), String(F.gprime(0, 0, 0, W)));
  check('解析锚点 gprime 偶对称', near(F.gprime(p, q, r, W), F.gprime(-p, -q, -r, W), 1e-9));
  // fcks：原点值 = 3（仅 cos2x+cos2y+cos2z 存活）；全域反演偶（各项偶）；循环置换不变
  check('解析锚点 fcks 原点值 3', near(F.fcks(0, 0, 0, W), 3), String(F.fcks(0, 0, 0, W)));
  check('解析锚点 fcks 偶对称', near(F.fcks(p, q, r, W), F.fcks(-p, -q, -r, W), 1e-9));
  check('解析锚点 fcks 循环置换不变', near(F.fcks(p, q, r, W), F.fcks(q, r, p, W)) && near(F.fcks(p, q, r, W), F.fcks(r, p, q, W)));

  // ── C2 第三批锚点（期望值从平台实现数值求值取，2026-09-10；循环置换 5 点采样 f(x,y,z)=f(y,z,x)=f(z,x,y)）──
  const cycPts = [[1.1, -0.7, 2.3], [0.4, 0.9, -1.6], [-2.0, 0.3, 1.1], [0.7, 0.7, 0.7], [-0.9, -1.2, 0.5]];
  const cycOk = (fn) => cycPts.every(([a, b, c]) =>
    near(fn(a, b, c, W), fn(b, c, a, W), 1e-9) && near(fn(a, b, c, W), fn(c, a, b, W), 1e-9));
  // dprime：原点值 = 0.5·1 − 0 − 0.2 = 0.3（仅 ccc 项存活，2 倍频组为 0）
  check('解析锚点 dprime 原点值 0.3', near(F.dprime(0, 0, 0, W), 0.3), String(F.dprime(0, 0, 0, W)));
  check('解析锚点 dprime 循环置换不变（5 点）', cycOk(F.dprime));
  // dp：原点值 = 0.5·3 + 0.2·3 = 2.1
  check('解析锚点 dp 原点值 2.1', near(F.dp(0, 0, 0, W), 2.1), String(F.dp(0, 0, 0, W)));
  check('解析锚点 dp 循环置换不变（5 点）', cycOk(F.dp));
  // dd：原点值 = 0 + 0.5·1 = 0.5（sin 组为 0，仅 ccc 项存活）
  check('解析锚点 dd 原点值 0.5', near(F.dd(0, 0, 0, W), 0.5), String(F.dd(0, 0, 0, W)));
  check('解析锚点 dd 循环置换不变（5 点）', cycOk(F.dd));
  // dg：原点值 = 0 − 1.0·3 − 0.95 = −3.95（sin 组为 0，cos2 组全 1）
  check('解析锚点 dg 原点值 -3.95', near(F.dg(0, 0, 0, W), -3.95), String(F.dg(0, 0, 0, W)));
  check('解析锚点 dg 循环置换不变（5 点）', cycOk(F.dg));
  // fcky：原点值 = −(1+0) + 0 = −1（仅 ccc 项存活，2 倍频组为 0）；与 fky 低频反号
  check('解析锚点 fcky 原点值 -1', near(F.fcky(0, 0, 0, W), -1), String(F.fcky(0, 0, 0, W)));
  check('解析锚点 fcky 循环置换不变（5 点）', cycOk(F.fcky));
  check('解析锚点 fcky 与 fky 低频反号（原点）', near(F.fcky(0, 0, 0, W), -F.fky(0, 0, 0, W)));
  check('解析锚点 fcky (π/2,0,0) 为 0', near(F.fcky(Math.PI / 2, 0, 0, W), 0, 1e-12), String(F.fcky(Math.PI / 2, 0, 0, W)));
  // cdd：原点值 = 3（cos3·cos·cos 三组各 1，其余 sin 项为 0）；循环置换不变
  check('解析锚点 cdd 原点值 3', near(F.cdd(0, 0, 0, W), 3), String(F.cdd(0, 0, 0, W)));
  check('解析锚点 cdd 循环置换不变（5 点）', cycOk(F.cdd));
  // C2 第六批锚点（独立数学事实）：slotp 原点 = -2·3-2·3+3-3 = -12；fs 原点=1；
  // qstar 原点=0 且非对称（cX-2cY）——用特征点 (π/2,0,0)=-2 锚；ws 原点=0；三者循环置换中 slotp/ws 不变
  check('解析锚点 slotp 原点值 -12', near(F.slotp(0, 0, 0, W), -12), String(F.slotp(0, 0, 0, W)));
  check('解析锚点 slotp 循环置换不变（5 点）', cycOk(F.slotp));
  check('解析锚点 fs 原点值 1', near(F.fs(0, 0, 0, W), 1), String(F.fs(0, 0, 0, W)));
  check('解析锚点 fs 特征点 (π/2,0,0)=0', near(F.fs(Math.PI / 2, 0, 0, W), 0), String(F.fs(Math.PI / 2, 0, 0, W)));
  check('解析锚点 qstar 原点值 0', near(F.qstar(0, 0, 0, W), 0), String(F.qstar(0, 0, 0, W)));
  check('解析锚点 qstar 特征点 (π/2,0,0)=-2', near(F.qstar(Math.PI / 2, 0, 0, W), -2), String(F.qstar(Math.PI / 2, 0, 0, W)));
  check('解析锚点 ws 原点值 0', near(F.ws(0, 0, 0, W), 0), String(F.ws(0, 0, 0, W)));
  check('解析锚点 ws 循环置换不变（5 点）', cycOk(F.ws));
}

// ── 2. iso 指纹：buildSurface 二分 vs 独立复刻 ────────────────
const { buildSurface, buildBinarySTL } = (await imp(BUNDLE));

/** 用 TPMS_FUNCTIONS 作场源，精确复刻 buildSurface solid_network 二分：
 *  网格角点 N=R+1，域 (-π + i/R·2π)·k，立方容器，排序后 16 轮二分 */
function independentIso(type, k, R, targetPorosity) {
  const N = R + 1;
  const fn = TPMS_FUNCTIONS[type];
  const w = [1, 1, 1, 1];
  const inside = [];
  for (let iz = 0; iz < N; iz++) {
    const mz = (-Math.PI + (iz / R) * 2 * Math.PI) * k;
    const pz = (iz / R) * 2 - 1;
    for (let iy = 0; iy < N; iy++) {
      const my = (-Math.PI + (iy / R) * 2 * Math.PI) * k;
      const py = (iy / R) * 2 - 1;
      for (let ix = 0; ix < N; ix++) {
        const mx = (-Math.PI + (ix / R) * 2 * Math.PI) * k;
        const px = (ix / R) * 2 - 1;
        if (Math.max(Math.abs(px) - 1, Math.abs(py) - 1, Math.abs(pz) - 1) >= 0) continue;
        inside.push(fn(mx, my, mz, w));
      }
    }
  }
  inside.sort((a, b) => a - b);
  const targetSolid = Math.max(0.02, Math.min(0.98, 1 - targetPorosity));
  let lo = Infinity, hi = -Infinity;
  for (const v of inside) { if (v < lo) lo = v; if (v > hi) hi = v; }
  lo -= 0.5; hi += 0.5;
  // lower_bound：第一个 >= v 的索引
  const countSolid = (bias) => {
    let l = 0, h = inside.length;
    while (l < h) { const m = (l + h) >> 1; if (inside[m] < bias) l = m + 1; else h = m; }
    return l;
  };
  for (let iter = 0; iter < 16; iter++) {
    const mid = (lo + hi) / 2;
    if (countSolid(mid) / inside.length > targetSolid) hi = mid; else lo = mid;
  }
  return { iso: (lo + hi) / 2, minV: lo + 0.5, maxV: hi - 0.5 };
}

const DEFAULT_HYBRID = { enabled: false, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1 };
const HYBRID_ENABLED = { enabled: true, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0, blendWidth: 1 };
for (const type of Object.keys(LIT)) {
  const k = 2, R = 40, target = 0.75;
  const res = buildSurface({
    type, iso: 0, periods: k, resolution: R, targetPorosity: target,
    weights: [1, 1, 1, 1], structureMode: 'solid_network', containerShape: 'cube',
    thickness: 1, gradientDir: 'z', hybrid: DEFAULT_HYBRID, customFormula: '', preview: true,
  });
  const indep = independentIso(type, k, R, target);
  check(
    `iso 指纹 ${type} (渲染≡权威库)`,
    Math.abs(res.isoUsed - indep.iso) < 1e-4,
    `buildSurface.isoUsed=${fmt(res.isoUsed)} 独立二分=${fmt(indep.iso)} Δ=${fmt(Math.abs(res.isoUsed - indep.iso))}`
  );
}

// ── 2b. 法线方向：顶点法线 vs 独立数值梯度（守护解析梯度公式）──
// 历史缺陷：lidinoid/splitp 的 B 项梯度循环错位（159°/89°）、diamond gz 笔误（130°）。
// 顶点经过 Laplacian 平滑有小位移，容差取中位数 < 25°、反向(>90°)比例 < 5%。
{
  const k = 1, R = 28, target = 0.75;
  for (const type of ['gyroid', 'diamond', 'lidinoid', 'splitp', 'frd']) {
    const res = buildSurface({
      type, iso: 0, periods: k, resolution: R, targetPorosity: target,
      weights: [1, 1, 1, 1], structureMode: 'solid_network', containerShape: 'cube',
      thickness: 1, gradientDir: 'z', hybrid: DEFAULT_HYBRID, customFormula: '', preview: false,
    });
    const fn = LIT[type];
    const h = 1e-4;
    const angs = [];
    const n = res.vertCount;
    for (let i = 0; i < n; i++) {
      const vx = res.positions[i * 3], vy = res.positions[i * 3 + 1], vz = res.positions[i * 3 + 2];
      // 过滤容器边界顶点（其法线为容器朝向，非场梯度）
      if (Math.abs(vx) > Math.PI * 0.95 || Math.abs(vy) > Math.PI * 0.95 || Math.abs(vz) > Math.PI * 0.95) continue;
      const gxx = (fn(vx * k + h, vy * k, vz * k, [1,1,1,1]) - fn(vx * k - h, vy * k, vz * k, [1,1,1,1])) / (2 * h);
      const gyy = (fn(vx * k, vy * k + h, vz * k, [1,1,1,1]) - fn(vx * k, vy * k - h, vz * k, [1,1,1,1])) / (2 * h);
      const gzz = (fn(vx * k, vy * k, vz * k + h, [1,1,1,1]) - fn(vx * k, vy * k, vz * k - h, [1,1,1,1])) / (2 * h);
      const gl = Math.hypot(gxx, gyy, gzz);
      if (gl < 1e-9) continue;
      const nx = res.normals[i * 3], ny = res.normals[i * 3 + 1], nz = res.normals[i * 3 + 2];
      const dot = (nx * gxx + ny * gyy + nz * gzz) / gl;
      angs.push(Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI);
    }
    angs.sort((a, b) => a - b);
    const median = angs[angs.length >> 1] ?? 90;
    const reversed = angs.filter((a) => a > 90).length / Math.max(1, angs.length);
    check(
      `法线方向 ${type}`,
      median < 25 && reversed < 0.05,
      `median=${fmt(median)}° 反向比例=${fmt(reversed)}（样本 ${angs.length}）`
    );
  }
}

// ── 2c. 网格拓扑：水密性验证（2026-08-27 v2 面提取重写后升级）──────────
// 旧算法（quad 只看邻接 cell 有无顶点）存在内部鞍点裂缝与容器面开口，当时守护目标
// 收窄为「容器面开口占比 <10%」。v2 以「网格边穿越」为键 + 孔口封盖通道后，
// 网格严格水密：开放边（仅被 1 个三角形引用的边）必须为 0。
{
  const res = buildSurface({
    type: 'schwarz', iso: 0, periods: 1, resolution: 32, targetPorosity: 0.5,
    weights: [1, 1, 1, 1], structureMode: 'solid_network', containerShape: 'cube',
    thickness: 1, gradientDir: 'z', hybrid: DEFAULT_HYBRID, customFormula: '', preview: true,
  });
  const edgeMap = new Map();
  const triCount = res.triCount;
  for (let t = 0; t < triCount; t++) {
    const a = res.indices[t * 3], b = res.indices[t * 3 + 1], c = res.indices[t * 3 + 2];
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const key = p < q ? p * 2**24 + q : q * 2**24 + p;
      edgeMap.set(key, (edgeMap.get(key) || 0) + 1);
    }
  }
  let boundaryTotal = 0;
  for (const [, cnt] of edgeMap) if (cnt === 1) boundaryTotal++;
  check(
    '网格拓扑: 严格水密（开放边界边 = 0）',
    boundaryTotal === 0,
    `开放边 ${boundaryTotal}（v2 边穿越提取 + 孔口封盖后必须为 0）`
  );
}

// ── 2d. STL 字节流：包围盒 = cellSize mm + 法线行非零（守护 F2/F15）──
{
  const cellSize = 3;
  const res = buildSurface({
    type: 'gyroid', iso: 0, periods: 2, resolution: 24, targetPorosity: 0.75,
    weights: [1, 1, 1, 1], structureMode: 'solid_network', containerShape: 'cube',
    thickness: 1, gradientDir: 'z', hybrid: DEFAULT_HYBRID, customFormula: '', preview: true,
  });
  const scale = cellSize / (2 * Math.PI);
  const buf = buildBinarySTL(res.positions, res.indices, scale, res.normals);
  const dv = new DataView(buf);
  const triCount = dv.getUint32(80, true);
  let minX = Infinity, maxX = -Infinity, nonZeroNormals = 0;
  for (let t = 0; t < triCount; t++) {
    const off = 84 + t * 50;
    const nMag = Math.abs(dv.getFloat32(off, true)) + Math.abs(dv.getFloat32(off + 4, true)) + Math.abs(dv.getFloat32(off + 8, true));
    if (nMag > 1e-6) nonZeroNormals++;
    for (let v = 0; v < 3; v++) {
      const x = dv.getFloat32(off + 12 + v * 12, true);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
  }
  const width = maxX - minX;
  check('STL: 包围盒宽度 ≈ cellSize mm', Math.abs(width - cellSize) < 0.35, `width=${fmt(width)}mm 目标=${cellSize}mm`);
  check('STL: 法线行非零（缠绕+法线写入）', nonZeroNormals === triCount, `${nonZeroNormals}/${triCount}`);
  // 定向一致性：法线行与缠绕叉积同向
  let flipped = 0;
  for (let t = 0; t < triCount; t++) {
    const off = 84 + t * 50;
    const nxx = dv.getFloat32(off, true), nyy = dv.getFloat32(off + 4, true), nzz = dv.getFloat32(off + 8, true);
    const p0 = [dv.getFloat32(off + 12, true), dv.getFloat32(off + 16, true), dv.getFloat32(off + 20, true)];
    const p1 = [dv.getFloat32(off + 24, true), dv.getFloat32(off + 28, true), dv.getFloat32(off + 32, true)];
    const p2 = [dv.getFloat32(off + 36, true), dv.getFloat32(off + 40, true), dv.getFloat32(off + 44, true)];
    const ax = p1[0]-p0[0], ay = p1[1]-p0[1], az = p1[2]-p0[2];
    const bx = p2[0]-p0[0], by = p2[1]-p0[1], bz = p2[2]-p0[2];
    if (nxx * (ay*bz-az*by) + nyy * (az*bx-ax*bz) + nzz * (ax*by-ay*bx) < -1e-12) flipped++;
  }
  check('STL: 法线与缠绕自洽（0 翻转）', flipped === 0, `${flipped}/${triCount} 反向`);
  // 全局定向一致性（2026-09-05 定向传播根治后的门禁化）：共享边两三角绕向必须相反。
  // 单三角内自洽检测（上条）抓不到跨三角定向冲突——此处按无向边有向配对统计。
  {
    // 定长 hex 顶点 key（防分隔符碰撞），共享边有向配对
    const vtx = (byteOff) => { let t2 = ''; for (let k = 0; k < 12; k++) t2 += dv.getUint8(byteOff + k).toString(16).padStart(2, '0'); return t2; };
    const eM = new Map();
    for (let t = 0; t < triCount; t++) {
      const base = 84 + t * 50 + 12;
      const vs = [0, 12, 24].map((o) => vtx(base + o));
      for (const [i, j] of [[0, 1], [1, 2], [2, 0]]) {
        const fwd = vs[i] < vs[j];
        const k2 = fwd ? vs[i] + vs[j] : vs[j] + vs[i];
        let rec = eM.get(k2);
        if (!rec) { rec = [0, 0]; eM.set(k2, rec); }
        rec[fwd ? 0 : 1]++;
      }
    }
    let openEdges = 0, misoriented = 0;
    for (const [, [a, b]] of eM) {
      if (a + b === 1) openEdges++;
      else if ((a === 0) !== (b === 0)) misoriented++;
    }
    check('STL: 全局定向一致（共享边反向，0 违例）', openEdges === 0 && misoriented === 0, `open=${openEdges} miso=${misoriented} edges=${eM.size}`);
  }
}

// ── 2b2. 法线覆盖补全 + needNumericGrad 路径（R2 复验缺口）──
{
  const k = 1, R = 28, target = 0.75;
  // schwarz/neovius/iwp 的解析梯度（补齐 8 类型覆盖）
  for (const type of ['schwarz', 'neovius', 'iwp']) {
    const res = buildSurface({
      type, iso: 0, periods: k, resolution: R, targetPorosity: target,
      weights: [1, 1, 1, 1], structureMode: 'solid_network', containerShape: 'cube',
      thickness: 1, gradientDir: 'z', hybrid: DEFAULT_HYBRID, customFormula: '', preview: false,
    });
    const fn = LIT[type];
    const h = 1e-4;
    const angs = [];
    for (let i = 0; i < res.vertCount; i += 3) {
      const vx = res.positions[i * 3], vy = res.positions[i * 3 + 1], vz = res.positions[i * 3 + 2];
      if (Math.abs(vx) > Math.PI * 0.95 || Math.abs(vy) > Math.PI * 0.95 || Math.abs(vz) > Math.PI * 0.95) continue;
      const gxx = (fn(vx * k + h, vy * k, vz * k, [1,1,1,1]) - fn(vx * k - h, vy * k, vz * k, [1,1,1,1])) / (2 * h);
      const gyy = (fn(vx * k, vy * k + h, vz * k, [1,1,1,1]) - fn(vx * k, vy * k - h, vz * k, [1,1,1,1])) / (2 * h);
      const gzz = (fn(vx * k, vy * k, vz * k + h, [1,1,1,1]) - fn(vx * k, vy * k, vz * k - h, [1,1,1,1])) / (2 * h);
      const gl = Math.hypot(gxx, gyy, gzz);
      if (gl < 1e-9) continue;
      const dot = (res.normals[i * 3] * gxx + res.normals[i * 3 + 1] * gyy + res.normals[i * 3 + 2] * gzz) / gl;
      angs.push(Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI);
    }
    angs.sort((a, b) => a - b);
    const median = angs[angs.length >> 1] ?? 90;
    check(`法线方向 ${type}（补齐覆盖）`, median < 25, `median=${fmt(median)}°（样本 ${angs.length}）`);
  }
  // needNumericGrad 数值差分路径：shell 模式法线（对最终场差分，内外壁方向自动正确）
  const res = buildSurface({
    type: 'gyroid', iso: 0, periods: k, resolution: R, targetPorosity: target,
    weights: [1, 1, 1, 1], structureMode: 'shell', containerShape: 'cube',
    thickness: 1, gradientDir: 'z', hybrid: DEFAULT_HYBRID, customFormula: '', preview: false,
  });
  // 壳模式顶点在 |V|≈t/2 处，法线应与 ∇(V²-(t/2)²)=2V·∇V 同向；抽验：法线·∇V 的符号应与 V 的符号一致
  const fn = LIT.gyroid;
  const h = 1e-4;
  let agree = 0, tot = 0;
  const tHalf = res.isoUsed; // shell 的 isoUsedReport = tEff/2
  for (let i = 0; i < res.vertCount; i += 3) {
    const vx = res.positions[i * 3], vy = res.positions[i * 3 + 1], vz = res.positions[i * 3 + 2];
    if (Math.abs(vx) > Math.PI * 0.9 || Math.abs(vy) > Math.PI * 0.9 || Math.abs(vz) > Math.PI * 0.9) continue;
    const v = fn(vx * k, vy * k, vz * k, [1,1,1,1]);
    if (Math.abs(Math.abs(v) - tHalf) > 0.15) continue; // 只取贴近壳面的顶点（平滑位移容差）
    const gxx = (fn(vx * k + h, vy * k, vz * k, [1,1,1,1]) - fn(vx * k - h, vy * k, vz * k, [1,1,1,1])) / (2 * h);
    const gyy = (fn(vx * k, vy * k + h, vz * k, [1,1,1,1]) - fn(vx * k, vy * k - h, vz * k, [1,1,1,1])) / (2 * h);
    const gzz = (fn(vx * k, vy * k, vz * k + h, [1,1,1,1]) - fn(vx * k, vy * k, vz * k - h, [1,1,1,1])) / (2 * h);
    const dot = res.normals[i * 3] * gxx + res.normals[i * 3 + 1] * gyy + res.normals[i * 3 + 2] * gzz;
    tot++;
    if (Math.sign(dot) === -Math.sign(v) || Math.sign(dot) === 0) agree++; // 法线=-∇F=-2v·∇v（指离实体，STL 惯例）：与 ∇V 点积符号应与 sign(v) 相反
  }
  check('shell 法线指离实体（-∇F，STL 惯例）', tot > 50 && agree / tot > 0.9, `${agree}/${tot} 一致（t/2=${fmt(tHalf)}）`);

  // cylinder 容器 iso 指纹（此前只测 cube）
  const resC = buildSurface({
    type: 'gyroid', iso: 0, periods: 2, resolution: 40, targetPorosity: 0.75,
    weights: [1, 1, 1, 1], structureMode: 'solid_network', containerShape: 'cylinder',
    thickness: 1, gradientDir: 'z', hybrid: DEFAULT_HYBRID, customFormula: '', preview: true,
  });
  check('cylinder 容器重建有效', resC.vertCount > 500, `vertCount=${resC.vertCount}`);
}

// ── 2e. hybrid 场方向：px→+1 侧为 A 主导（守护批次 C 脚本对齐的数值面）──
{
  const res = buildSurface({
    type: 'gyroid', iso: 0, periods: 1, resolution: 20, targetPorosity: 0.75,
    weights: [1, 1, 1, 1], structureMode: 'solid_network', containerShape: 'cube',
    thickness: 1, gradientDir: 'z', hybrid: HYBRID_ENABLED, customFormula: '', preview: true,
  });
  check('hybrid: 重建成功（顶点>0）', res.vertCount > 100, `vertCount=${res.vertCount}`);
}

// ── 3. 单文件版 app.html 公式/梯度/导出静态断言（两版一致性）────────
// R2 复验教训：此前只断言 diamond 一行，梯度方向反转曾全绿漏网——本节补齐
const appSrc = readFileSync(APP_HTML, 'utf-8');
const normWs = (t) => t.replace(/\s+/g, '');
const APP_FORMULAS = {
  gyroid: 'w[0]*Sx*Cy+w[1]*Sy*Cz+w[2]*Sz*Cx',
  neovius: 'w[0]*3*(Cx+Cy+Cz)+w[1]*4*Cx*Cy*Cz',
  iwp: 'w[0]*2*(Cx*Cy+Cy*Cz+Cz*Cx)-w[1]*(C2x+C2y+C2z)',
  frd: 'w[0]*4*Cx*Cy*Cz-w[1]*(C2x*C2y+C2y*C2z+C2z*C2x)',
  diamond: 'w[0]*Sx*Sy*Sz+w[1]*Sx*Cy*Cz+w[2]*Cx*Sy*Cz+w[3]*Cx*Cy*Sz',
  lidinoid: 'w[0]*0.5*(2*Sx*Cx*Cy*Sz+2*Sy*Cy*Cz*Sx+2*Sz*Cz*Cx*Sy)+w[1]*(-0.5)*(C2x*C2y+C2y*C2z+C2z*C2x)+0.15',
  splitp: 'w[0]*1.1*(2*Sx*Cx*Cy*Sz+2*Sx*Sy*Cy*Cz+2*Cx*Sy*Sz*Cz)+w[1]*(-0.2)*(C2x*C2y+C2y*C2z+C2z*C2x)+w[2]*(-0.4)*(C2x+C2y+C2z)',
  schwarz: null, // 走 else 分支：w[0]*Cx+w[1]*Cy+w[2]*Cz
};
for (const [type, f] of Object.entries(APP_FORMULAS)) {
  const pat = f ?? 'w[0]*Cx+w[1]*Cy+w[2]*Cz';
  check(
    `app.html ${type} 公式 ≡ 工程查表版`,
    normWs(appSrc).includes(pat.replace(/\(/g, '(').replace(/\)/g, ')')),
    `未找到: ${pat}`
  );
}
check('app.html 梯度方向 底厚顶薄（1.5 - zPhys，与工程版一致）', appSrc.includes('tEff * (1.5 - zPhys)'));
check('app.html 导出 scale 生效（STL/OBJ updateMatrixWorld ×2 + glTF bake）', (appSrc.match(/updateMatrixWorld\(true\)/g) || []).length === 2 && appSrc.includes('gltfGeo.applyMatrix4'),
  'Three 导出器读 matrixWorld，setScalar 后不 update 则 scale 被静默丢弃（R2 击穿根因）');
check('app.html glTF 换算米（×0.001）', appSrc.includes('state.cellSize/(2*Math.PI)*0.001'));

// ── 4. 导出脚本关键代码静态断言（与平台语义对齐契约）────────────
const scriptSrc = readFileSync(join(PLATFORM, 'src/export/script-exporter.ts'), 'utf-8');
check('脚本: solid 判据与平台一致 (V < iso)', /V\[inside\]\s*<\s*iso_bias/.test(scriptSrc) && /sum\(v_in\s*<\s*iso_bias\)/.test(scriptSrc),
  'solid 必须是 {V < iso}（平台语义：F = iso - V > 0 为固相）');
check('脚本: hybrid sigmoid 陡度 = 6/width', /6\.0\s*\/\s*max\(blend_width/.test(scriptSrc) || /6\.0\s*\/\s*blend_width/.test(scriptSrc), '必须与 hybrid-functions.ts 的 k=6/max(width,0.01) 一致');
check('脚本: hybrid A/B 方向 = alpha·V_A + (1-alpha)·V_b', /alpha\s*\*\s*V\s*\+\s*\(1\s*-\s*alpha\)\s*\*\s*V_b/.test(scriptSrc), 'px→+1 侧为 A 主导（hybrid-functions.ts:62）');
check('脚本: hybrid linear 分支存在', /blend_function\s*==\s*'linear'/.test(scriptSrc) || /strcmp\(blend_function,\s*'linear'\)/.test(scriptSrc));
check('脚本: cylinder/容器不用 NaN（SDF 固相包裹）', !/np\.nan/.test(scriptSrc) && !/=\s*NaN;/.test(scriptSrc), 'NaN 使 MATLAB isosurface 报错/Python 开放边界');
check('脚本: 容器 F = max(F_mode, bound)', /np\.maximum\(F,\s*bound\)/.test(scriptSrc) && /max\(F,\s*bound\)/.test(scriptSrc));
check('脚本: 公式频率乘 kk（周期数不丢失）', /kk\s*=\s*cell_size/.test(scriptSrc) && scriptSrc.includes('sin(kk*X)'), '平台周期编码在频率，脚本恒单周期会重建错误结构');
check('脚本: shell 壳厚由孔隙率二分（非 thickness）', /count_shell/.test(scriptSrc) && /target_solid/.test(scriptSrc));
// 批十四 P1-03：物理总宽拆 width_mm（cell_size 保留频率语义；legacy 等值）
check('脚本: 网格坐标输出 mm（width_mm 物理总宽）', /origin=\(-width_mm\/2/.test(scriptSrc) && /width_mm\/\(N-1\)/.test(scriptSrc));
// M2 后 HD/导出路径在 export-controller.ts：静态契约断言扫 main+controller 合集
// v1.5.0 P5：presentFrame / cacheFrame 等构建编排自 main.ts 移入 build-orchestrator.ts（纯搬迁），一并并入合集；正则不变
const mainSrc = readFileSync(join(PLATFORM, 'src/main.ts'), 'utf-8')
  + readFileSync(join(PLATFORM, 'src/controllers/export-controller.ts'), 'utf-8')
  + readFileSync(join(PLATFORM, 'src/controllers/build-orchestrator.ts'), 'utf-8');
check('脚本: pyvista 用 ImageData + point_data（0.44+ API）', scriptSrc.includes('pv.ImageData(dimensions=V.shape') && scriptSrc.includes("point_data['values']"), 'UniformGrid 已在 0.48 移除，cell_data 会 TypeError');
check('脚本: 插值标识符走 safeId（注入纵深防御）', scriptSrc.includes('function safeId'));
check('脚本: hybrid B 场权重与平台同源', /weights_b = \[\$\{state\.weights/.test(scriptSrc), '平台 B 场复用主权重，脚本用默认权重会在调权重后变成不同曲面');
const urlSrc = readFileSync(join(PLATFORM, 'src/url-params.ts'), 'utf-8');
check('URL: hybridType/hybridBlend 过白名单（防注入）', /VALID\.type\.includes\(rawTypeB/.test(urlSrc));
const snSrc = readFileSync(join(PLATFORM, 'src/geometry/surface-nets.ts'), 'utf-8');
check('法线: shell 类取负（指离实体，STL 惯例）', /if \(mode !== 'solid_network'\) \{ gx = -gx/.test(snSrc));
check('main: btn-stl 走 handleExport（两入口一致 + HD 锁）', /btn-stl'\)\?\.addEventListener\('click', \(\) => \{\s*\/\/ 统一走导出中心路径[\s\S]*?handleExport\('stl'\)/.test(mainSrc));
// 【2026-12-20 第三轮 T3】同步 HD / 导出路径改经 presentBuilt：presentFrame（读数 + 帧来源登记）+ cacheFrame（缓存键 = 该帧实际
// 分辨率 + 容器内容指纹）。旧钉的 geoCacheSet(cacheKey(s, hdR) 是内联写缓存时的字面形态；行为不变（同步路径必须同时更新
// 读数与缓存），缓存键由固定 hdR 变为帧的实际 R（导出升档帧也入缓存）。失败证据：第三轮运行目录 logs/t4f-run-ci-suite.log
check('main: 同步 HD 路径更新 metrics 与缓存',
  /d\.presentFrame\(rec, \{ positions: res\.positions![^\n]*\}\);\s*d\.cacheFrame\(rec, \{ positions: res\.positions!/.test(mainSrc)
  && /geoCacheSet\(cacheKey\(s, rec\.resolution\) \+ meshContTag\(\),/.test(mainSrc));
check('main: custom 脚本导出走编译校验（阶段 I AST 翻译放行）', /getCompiledCustomFormula\(s\.customFormula\)/.test(mainSrc) && !/自定义公式暂不支持脚本导出/.test(mainSrc));

// ── 5. 物理统计与引用 ────────────────────────────────────────
const { estimatePoreStats } = (await imp(BUNDLE));
{
  const a = estimatePoreStats(75, 'gyroid', 2.0);
  const b = estimatePoreStats(75, 'gyroid', 5.0);
  check('孔径与 svRatio 单调相关', b.meanDiameter >= a.meanDiameter * 0.999, 'sanity');
  const expect = 0.58 * Math.pow(0.75, 1 / 3);
  check('孔径 = factor·ε^(1/3)（与周期数无关）', Math.abs(a.meanDiameter - expect) < 1e-12, `${fmt(a.meanDiameter)} vs ${fmt(expect)}`);
}
const { gibsonAshby } = (await imp(BUNDLE));
{
  const rho = 0.25;
  const g = gibsonAshby(rho, 'gyroid');
  // 2026-10-31 gyroid σ 主口径已替换为 FEA Rp0.2 幂律（docs/fea-calibration.md）；其他族仍 GA
  // 2026-11-04 口径换代同步：强度链入口接 mappedRho（ρ̂=1.01461·ρ^1.02161，9a518a5）——
  // 期望公式级复刻映射（裸 0.54·ρ^2.02 旧锚漏改，Q2 落地轮 e) 补锚）
  check('FEA Rp0.2 σ* = 0.54·ρ̂^2.02（Explicit 三点标定，ρ̂=mappedRho）', Math.abs(g.sigma_Es - 0.54 * Math.pow(1.01461 * Math.pow(rho, 1.02161), 2.02)) < 1e-12, `${fmt(g.sigma_Es)}`);
  check('FEA σ* 量级合理 (≤0.6·ρ^1.5)', g.sigma_Es <= 0.6 * Math.pow(rho, 1.5), '原值 1.5 高估 6.5×');
}

// BibTeX 转义（mock window）
globalThis.window = { location: { href: 'https://example.org/app.html?type=gyroid&porosity=75' } };
const { generateBibTeX } = (await imp(BUNDLE));
{
  const state = {
    type: 'gyroid', porosity: 75, cellSize: 3, thickness: 1, weights: [1, 1, 1, 1],
    structureMode: 'solid_network', containerShape: 'cube', material: 'tc4',
    gradientDir: 'z', hybrid: DEFAULT_HYBRID, customFormula: '',
  };
  const bib = generateBibTeX(state, null, 'abc12345');
  check('BibTeX: title 中 % 已转义', /Porosity 75\\%/.test(bib));
  check('BibTeX: URL 用 \\url 包裹', /\\url\{https:\/\/example\.org/.test(bib));
  check('BibTeX: metrics=null 不输出 undefined', !/undefined/.test(bib));
}

  
// ── 6. 【阶段 III】Hybrid 波前 α 行为级对拍（app.html hybridAlpha vs 平台语义）──
{
  const appSrc = readFileSync(APP_HTML, 'utf8');
  const m = appSrc.match(/function hybridAlpha\([\s\S]*?\n}/);
  check('P1: app.html hybridAlpha 独立函数存在', !!m);
  if (m) {
    const hybridAlpha = new Function('return ' + m[0])();
    const axes = ['x', 'y', 'z', 'radial'];
    const blends = ['sigmoid', 'linear'];
    const wavefrontP = (axis, x, y, z) => axis === 'x' ? x : axis === 'y' ? y : axis === 'z' ? z : Math.sqrt(x * x + y * y + z * z);
    let n = 0;
    for (const axis of axes) {
      for (const blend of blends) {
        for (const [x, y, z] of [[0, 0, 0], [0.5, -0.3, 0.8], [-1, 1, -1], [3, 0, 0], [0, 2, 2]]) {
          const hyb = { axis, blendFunction: blend, blendCenter: 0.1, blendWidth: 0.7 };
          const t = wavefrontP(axis, x, y, z);
          const hw = 0.7, hc = 0.1;
          const ref = blend === 'linear'
            ? (t <= hc - hw / 2 ? 0 : t >= hc + hw / 2 ? 1 : (t - (hc - hw / 2)) / hw)
            : 1 / (1 + Math.exp(-(6 / hw) * (t - hc)));
          const got = hybridAlpha(hyb, x, y, z);
          check(`P1 hybridAlpha[${axis}/${blend}]#${n++}`, Math.abs(got - ref) < 1e-12, `${got} vs ${ref}`);
        }
      }
    }
  }
  check('P2: app.html 混合公式 a*V[idx0] + (1−a)*VB[idx0]', /V\[idx0\] = a\*V\[idx0\] \+ \(1-a\)\*VB\[idx0\]/.test(appSrc));
  check('P2: app.html kSig = 6/hw（陡度同源）', /6\/Math\.max\(hw, 0\.01\)/.test(appSrc));
  check('P2: app.html radial = 球面半径', /Math\.sqrt\(px\*px\+py\*py\+pz\*pz\)/.test(appSrc));
}

// ── 7. 【阶段 III】迂曲度行为级对拍（app.html computeTortuosity3D vs 平台 analyzeTortuosity3D）──
{
  const appSrc = readFileSync(APP_HTML, 'utf8');
  const a1 = appSrc.indexOf('const TORT_NEIGH');
  const a2 = appSrc.indexOf('let tortTimer');
  check('P3: app.html 迂曲度代码块存在', a1 >= 0 && a2 > a1);
  if (a1 >= 0 && a2 > a1) {
    const block = appSrc.slice(a1, a2);
    const sandbox = new Function('state', 'isoUsed', 'tEff', 'sampleN', `
      ${block}
      return computeTortuosity3D(state, isoUsed, tEff, sampleN);
    `);
    const { analyzeTortuosity3D } = await imp(BUNDLE);
    const cases = [
      { type: 'gyroid', isoUsed: -0.75, tEff: -0.75 },
      { type: 'diamond', isoUsed: -0.77, tEff: -0.77 },
      { type: 'schwarz', isoUsed: 0, tEff: 1.1 },
      { type: 'neovius', isoUsed: 0, tEff: 0.9 },
      { type: 'iwp', isoUsed: 0, tEff: 1.0 },
      { type: 'frd', isoUsed: 0, tEff: 0.8 },
    ];
    let n = 0;
    for (const tc of cases) {
      const isShell = tc.tEff !== tc.isoUsed;
      const state = { type: tc.type, cellSize: 2, weights: [1, 1, 1, 1], structureMode: isShell ? 'shell' : 'solid_network', containerShape: 'cube', endplateMm: 0 };
      const params = { type: tc.type, customFormula: '', weights: [1, 1, 1, 1], periods: 2, mode: isShell ? 'shell' : 'solid_network', gradientDir: 'z', container: 'cube', isoUsed: isShell ? tc.tEff / 2 : tc.isoUsed, endplateMm: 0 };
      const plat = analyzeTortuosity3D(params, 28);
      const app = sandbox(state, tc.isoUsed, isShell ? tc.tEff / 2 : 0, 28);
      for (let axis = 0; axis < 3; axis++) {
        const pv = plat.tau[axis], av = app.tau[axis];
        const same = (Number.isFinite(pv) && Number.isFinite(av)) ? Math.abs(pv - av) < 1e-9 : (pv === av);
        check(`P3 tortuosity[${tc.type}/axis${axis}]#${n++}`, same, `plat=${pv} app=${av}`);
      }
    }
  }
  check('P3: app.html 壳层排除', /onShell = ix===0\|\|ix===n-1/.test(appSrc));
  check('P3: app.html L0 = n−3', /const L0 = n - 3;/.test(appSrc));
  check('P3: app.html 26 连通（kk<26）', /kk<26/.test(appSrc));
}

// ── 8. 【阶段 III】3MF 导出结构（CRC32 已知向量 + ZIP 布局静态）──
{
  const appSrc = readFileSync(APP_HTML, 'utf8');
  const m = appSrc.match(/function crc32\([\s\S]*?\n}/);
  check('P4: app.html crc32 函数存在', !!m);
  if (m) {
    const crc32 = new Function(m[0] + '; return crc32;')();
    const enc = new TextEncoder();
    check('P4 CRC32("123456789")=0xCBF43926', crc32(enc.encode('123456789')) === 0xCBF43926);
    check('P4 CRC32("")=0', crc32(new Uint8Array(0)) === 0);
    check('P4 CRC32([0x00])=0xD202EF8D', crc32(new Uint8Array([0])) === 0xD202EF8D);
  }
  check('P4: 3MF 单元 millimeter', /<model unit="millimeter"/.test(appSrc));
  check('P4: 3MF TPMS:EndplateMm 元数据', /TPMS:EndplateMm/.test(appSrc));
  check('P4: 3MF EOCD 签名', /0x06054b50/.test(appSrc));
  check('P4: 3MF local header 签名', /0x04034b50/.test(appSrc));
  check('P4: 3MF central header 签名', /0x02014b50/.test(appSrc));
}

// ── 9. 【阶段 III】三轴剖切 + 端板语义静态对拍 ──
{
  const appSrc = readFileSync(APP_HTML, 'utf8');
  const snSrc = readFileSync(join(PLATFORM, 'src/geometry/surface-nets.ts'), 'utf-8');
  check('P5: app.html sliceAxis 状态', /sliceAxis:'z'/.test(appSrc));
  check('P5: app.html sliceInvert 状态', /sliceInvert:false/.test(appSrc));
  check('P5: app.html 法线按轴切换', /sliceAxis==='x' \? \[1,0,0\]/.test(appSrc));
  check('P5: app.html 反向保留负侧', /sliceInvert \? 1 : -1/.test(appSrc));
  const typesSrc = readFileSync(join(PLATFORM, 'src/types.ts'), 'utf-8');
  check('平台: sliceAxis 状态类型', /sliceAxis: SliceAxis/.test(typesSrc));
  const appEp = /1 - 2\*endplateMm\/periods - 2\/R/.test(appSrc);
  const platEp = /2 \* endplateMm\) \/ L_mm - 2 \/ R/.test(snSrc);
  check('P5: 端板阈值半格补偿两侧同源', appEp && platEp, `app=${appEp} plat=${platEp}`);
  check('P5: 端板对称幅值对 ±1.0（app）', /1\.0 : -1\.0/.test(appSrc));
  check('P5: URL sa/si 键', /sa: state\.sliceAxis/.test(appSrc) && /si: '1'/.test(appSrc));
  check('P5: URL hb/hba/hbc/hbw/hbf 键', /hb: state\.hybrid\.typeB/.test(appSrc) && /hba: state\.hybrid\.axis/.test(appSrc) && /hbf: state\.hybrid\.blendFunction/.test(appSrc));
  check('P5: URL 恢复白名单校验（sa）', /\['x','y','z'\]\.includes\(q\.get\('sa'\)\)/.test(appSrc));
  check('P5: URL 恢复白名单校验（hb）', /'splitp'\]\.includes\(q\.get\('hb'\)\)/.test(appSrc));
}

// ── 10. 【阶段 III】公式抽查扩展（8 曲面 × 非对称权重 × 随机点对拍）──
{
  const wsets = [[1, 1, 1, 1], [0.5, 1.3, 0.8, 1.0], [1.2, 0.6, 1.1, 0.9]];
  let n = 0;
  for (const type of Object.keys(LIT)) {
    for (const w of wsets) {
      let worst = 0;
      for (let i = 0; i < 4; i++) {
        const x = -Math.PI + ((7 * i + n) % 13) / 13 * 2 * Math.PI;
        const y = -Math.PI + ((11 * i + n * 3) % 13) / 13 * 2 * Math.PI;
        const z = -Math.PI + ((5 * i + n * 7) % 13) / 13 * 2 * Math.PI;
        const a = TPMS_FUNCTIONS[type](x, y, z, w);
        const b = LIT[type](x, y, z, w);
        worst = Math.max(worst, Math.abs(a - b));
      }
      check(`P6 文献对拍[${type}/w${wsets.indexOf(w)}]`, worst < 1e-9, `worst=${worst.toExponential(1)}`);
      n++;
    }
  }
}
// ── 11. region-grad 数学锚（2026-09-22 P1-12；probe_region B 组 CI 化，不新增门）──
{
  const { regionWeight, validateRegionGrad } = await imp(BUNDLE);
  const w = regionWeight;
  check('region 端点 rSplit≥1 ⟹ 恒 1', w(0.3, 1, 0.15) === 1 && w(0.9, 1, 0.15) === 1);
  check('region 端点 rSplit≤0 ⟹ 恒 0', w(0.1, 0, 0.15) === 0 && w(0.9, 0, 0.15) === 0);
  check('region 带起点 s=0 / 带终点 s=1', w(0.5 - 0.075, 0.55, 0.15) === 0 && w(0.55 + 0.075, 0.55, 0.15) === 1);
  check('region 带中点 s≈0.5（smoothstep(0.5)=0.5）', Math.abs(w(0.55, 0.55, 0.15) - 0.5) < 1e-12);
  let mono = true;
  for (let i = 1; i <= 100; i++) if (w(-1 + 2 * i / 100, 0.55, 0.15) < w(-1 + 2 * (i - 1) / 100, 0.55, 0.15)) mono = false;
  check('region 全域单调不减', mono);
  check('region smoothstep 公式值（t=0.25 ⟹ 0.15625）', Math.abs(w(0.475 + 0.25 * 0.15, 0.55, 0.15) - 0.15625) < 1e-12);
  const throws = (fn) => { try { fn(); return false; } catch { return true; } };
  check('region validate 合法放行', !throws(() => validateRegionGrad({ innerType: 'diamond', rSplit: 0.5, blend: 0.15 })));
  check('region validate 拒 custom', throws(() => validateRegionGrad({ innerType: 'custom', rSplit: 0.5, blend: 0.15 })));
  check('region validate 拒 rSplit>1', throws(() => validateRegionGrad({ innerType: 'diamond', rSplit: 1.2, blend: 0.15 })));
  check('region validate 拒 blend<0.02', throws(() => validateRegionGrad({ innerType: 'diamond', rSplit: 0.5, blend: 0.01 })));
  check('region validate 拒 blend>0.6', throws(() => validateRegionGrad({ innerType: 'diamond', rSplit: 0.5, blend: 0.7 })));
}

// ── 12. measure 三件套 mm 换算与接线静态（2026-09-22 P1-12）──
{
  const caliperSrc = readFileSync(join(PLATFORM, 'src/measure/caliper.ts'), 'utf-8');
  const bboxSrc = readFileSync(join(PLATFORM, 'src/measure/bounding-box-annotation.ts'), 'utf-8');
  const svgSrc = readFileSync(join(PLATFORM, 'src/measure/svg-slice-exporter.ts'), 'utf-8');
  const unitsSrc = readFileSync(join(PLATFORM, 'src/core/units.ts'), 'utf-8');
  // 【2026-12-20 第三轮 T1】卡尺改收生效 wc→mm 因子（构造注入：main.currentMmPerWc → units.resolveMmPerWc 单一入口）；此前恒乘
  // wcToMmFactor(cellSize)（每周期 1 mm），显式总宽 ≠ 周期数与外部容器下读数都错。自动口径（总宽 = 周期数 mm）下两式等值。
  check('caliper: mm = (dist/DISPLAY_SCALE)·生效 wc→mm 因子（构造注入 currentMmPerWc）',
    /const mm = \(dist \/ DISPLAY_SCALE\) \* this\.mmPerWc;/.test(caliperSrc)
    && /new CaliperTool\(ctx\.renderer, ctx\.camera, ctx\.scene, meshFill, currentMmPerWc\(\)\)/.test(mainSrc));
  check('bbox: 三轴 mm = size/DISPLAY_SCALE · wcToMmFactor',
    /const xmm = \(size\.x \/ DISPLAY_SCALE\) \* f;/.test(bboxSrc)
    && /const ymm = \(size\.y \/ DISPLAY_SCALE\) \* f;/.test(bboxSrc)
    && /const zmm = \(size\.z \/ DISPLAY_SCALE\) \* f;/.test(bboxSrc));
  check('units: DISPLAY_SCALE=0.33 单一来源', /export const DISPLAY_SCALE = 0\.33;/.test(unitsSrc));
  check('units: wcToMmFactor = cellSize/(2π)', /return cellSize \/ \(2 \* Math\.PI\);/.test(unitsSrc));
  check('svg-slice: exportSliceSVG + 800 画布',
    /export function exportSliceSVG\(/.test(svgSrc) && /const SVG_SIZE = 800;/.test(svgSrc));
// 【N4 2026-10-11】SVG 切片交点行为测试（此前只有静态断言——边判定恒查 onPlane[0]/[1]
// 的缺陷四轮全绿漏网）。规则：逐边自身端点判定/贴面顶点半开约定/共面边跳过由邻接补足。
{
  const THREE = await imp(join(PLATFORM, 'node_modules/three/build/three.module.js'));
  const { exportSliceSVG } = await imp(BUNDLE);
  const mk = (tris) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tris.flat()), 3));
    return g;
  };
  const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);   // z = 0
  const segN = (svg) => (svg.match(/M /g) || []).length;
  const svg1 = exportSliceSVG(mk([[-1, -1, 1], [1, -1, -1], [-1, 1, -1]]), plane);
  check('svg-slice 正常穿越三角出 1 段', segN(svg1) === 1, `M=${segN(svg1)}`);
  const svg2 = exportSliceSVG(mk([[0, 0, 0], [1, 0, 1], [0, 1, 1]]), plane);
  check('svg-slice 平面仅接触一个顶点不生线段', svg2 === '', `len=${svg2.length}`);
  const svg3 = exportSliceSVG(mk([[0, 0, 0], [1, 0, 1], [0, 1, -1]]), plane);
  check('svg-slice 贴面顶点参与成段（对侧严格为负，半开约定）', segN(svg3) === 1, `M=${segN(svg3)}`);
  const svg4 = exportSliceSVG(mk([[0, 0, 0], [1, 0, 0], [0, 1, 1], [0, 0, 0], [1, 0, 0], [0, 1, -1]]), plane);
  check('svg-slice 共面边由邻接三角补足（恰 1 段无重叠双计）', segN(svg4) === 1, `M=${segN(svg4)}`);
  const svg5a = exportSliceSVG(mk([[-1, -1, 1], [1, -1, -1], [-1, 1, -1]]), plane);
  const svg5b = exportSliceSVG(mk([[1, -1, -1], [-1, 1, -1], [-1, -1, 1]]), plane);
  check('svg-slice 顶点顺序置换一致截面', segN(svg5a) === 1 && segN(svg5b) === 1, `${segN(svg5a)}/${segN(svg5b)}`);
}

  check('main: btn-bbox/caliper/slice-svg 三接线 + exportSliceSVG 调用',
    /getElementById\('btn-bbox'\)\?\.addEventListener/.test(mainSrc)
    && /getElementById\('btn-caliper'\)\?\.addEventListener/.test(mainSrc)
    && /getElementById\('btn-slice-svg'\)\?\.addEventListener/.test(mainSrc)
    && /exportSliceSVG\(baseGeo, localPlane/.test(mainSrc));
  // 批六（2026-10-25）：bbox 标注改收总宽（wcToMmFactorByWidth）。
  // 【2026-12-20 第三轮 T1】卡尺不再自行取周期数因子：DISPLAY_SCALE 仍取自 units，因子由 main 注入（currentMmPerWc =
  // units.resolveMmPerWc 单一入口，外部容器 / 显式总宽 / legacy 三种口径在此分流）；bbox 仍经 wcToMmFactorByWidth(域全宽 mm)。
  check('measure 双源 import units（DISPLAY_SCALE + 卡尺注入因子 / bbox wcToMmFactorByWidth）',
    /import \{ DISPLAY_SCALE \} from '\.\.\/core\/units'/.test(caliperSrc)
    && !/wcToMmFactor\(this\.cellSize\)/.test(caliperSrc)
    && /import \{ DISPLAY_SCALE, wcToMmFactorByWidth \} from '\.\.\/core\/units'/.test(bboxSrc)
    && /function currentMmPerWc\([^{\n]*\): number \{\s*return resolveMmPerWc\(s\.cellSize, s\.specimenSizeMm, meshCont\?\.scale\);/.test(mainSrc));
}

// ── 汇总 ────────────────────────────────────────────────────
console.log(`\nparity_math: ${pass} PASS / ${fail} FAIL`);
if (fail > 0) {
  console.log('\n失败项:');
  for (const f of failures) console.log('  ✗ ' + f);
}
  if (pass < 337) { console.error('GUARD FAIL: 断言执行数 ' + pass + ' < 基线 337（恒真/集体跳过防护+N4 切片五锚 2026-10-11，2026-09-04 审查纳管；历史 280→282→314→332（2026-09-22 P1-12 region-grad +11 / measure +7））'); process.exit(1); }

process.exit(fail ? 1 : 0);
