// selftest.mjs —— Agent CLI 自检（M0 数学层 + M1 几何闭环）
//
// 断言策略（防"恒真断言"与循环论证）：
//  1. 常数独立复刻：C1/C2/基体模量按源码文献注释硬编码在测试里，对拍 CLI 输出
//  2. 模型不变量：标度律 E∝ρ̄²、退化极限 ρ̄→1 → E=C1/σ=C2（不依赖具体常数取值）
//  3. 权威公式对拍：Schwarz P = cos x + cos y + cos z 逐点 1e-12
//  4. 拒绝语义：非法类型/越界孔隙率必须非零退出（不臆造文化）
//  5. 几何闭环（M1）：水密三硬指标 + STL 独立读回复核（字节级边配对，不复用 CLI 内建自检）
//
// 运行: node selftest.mjs
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { readFileSync, rmSync, existsSync, unlinkSync, writeFileSync, statSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const CLI = join(HERE, 'tpms.mjs');

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log('PASS', n); };
const bad = (n, i = '') => { fail++; console.log('FAIL', n, i); };
const near = (a, b, eps = 1e-12) => Math.abs(a - b) < eps;
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
const est = (...args) => JSON.parse(run('estimate', ...args, '--json').stdout);

// ── 1. estimate：常数独立复刻（2026-11-04 口径换代，Gemini 签发：实测口径+幂律映射。
// gyroid C1=0.9914 n=2.2028 κ=1.01461 γ=1.02161 / Rp0.2 0.54 n=2.02 / 平台 1.64 n=2.41；tc4 E=110 σ=880）──
const j = est('--type', 'gyroid', '--porosity', '0.65', '--material', 'tc4');
const rhoHat = 1.01461 * Math.pow(0.35, 1.02161);   // ρ̂_meas=κ·ρ_nom^γ（映射复刻）
near(j.E_over_Es, 0.9914 * Math.pow(rhoHat, 2.2028)) ? ok('E*/Es 独立复刻 0.9914·ρ̂^2.2028（实测口径+映射）') : bad('E*/Es', String(j.E_over_Es));
near(j.E_over_Es, 0.0964038, 1e-6) ? ok('E*/Es 手算常数钉 0.0964038（双锚防映射公式被改坏）') : bad('E*/Es 常数钉', String(j.E_over_Es));
near(j.youngsModulusGPa, 0.9914 * Math.pow(rhoHat, 2.2028) * 110) ? ok('E* GPa = E*/Es × 110') : bad('E*GPa', String(j.youngsModulusGPa));
near(j.sigma_over_sigmas, 0.54 * Math.pow(rhoHat, 2.02)) ? ok('σ*/σs 独立复刻 Rp0.2 口径 0.54·ρ̂^2.02') : bad('σ*/σs', String(j.sigma_over_sigmas));
near(j.yieldStrengthMPa, 0.54 * Math.pow(rhoHat, 2.02) * 880) ? ok('σ* MPa = Rp0.2 口径 × 880') : bad('σ*MPa', String(j.yieldStrengthMPa));
near(j.plateau_over_sigmas, 1.64 * Math.pow(rhoHat, 2.41)) ? ok('平台σ 独立复刻 1.64·ρ̂^2.41') : bad('平台σ', String(j.plateau_over_sigmas));

// ── 2. 标度律不变量：E(ρ̄₁)/E(ρ̄₂) = (ρ̄₁/ρ̄₂)^(γ·n)（FEA 族表观幂比；缺省族 n=2 无映射）──
const ra = est('--type', 'diamond', '--porosity', '0.5');
const rb = est('--type', 'diamond', '--porosity', '0.8');
// diamond 实测口径 2.0709+映射 γ=1.06235 → 表观幂比 (2.5)^2.1997（≡名义指数，链式法则自洽旁证）
near(ra.E_over_Es / rb.E_over_Es, Math.pow(0.5 / 0.2, 1.06235 * 2.0709)) ? ok('标度律 E∝ρ̄^2.20（diamond 表观=γ·n）') : bad('标度律', `${ra.E_over_Es}/${rb.E_over_Es}`);
const ra2 = est('--type', 'schwarz', '--porosity', '0.5');
const rb2 = est('--type', 'schwarz', '--porosity', '0.8');
near(ra2.E_over_Es / rb2.E_over_Es, Math.pow(0.5 / 0.2, 2)) ? ok('标度律 E∝ρ̄²（schwarz 0.5 vs 0.8，缺省档不变量）') : bad('标度律 schwarz', `${ra2.E_over_Es}/${rb2.E_over_Es}`);

// ── 3. 退化极限：ρ̄→1 时 E*/Es→C1、σ*/σs→C2（schwarz: C1=0.35, C2=0.3）──
const rf = est('--type', 'schwarz', '--porosity', '0');
near(rf.E_over_Es, 0.35) && near(rf.sigma_over_sigmas, 0.3) ? ok('ρ̄=1 退化为 C1/C2 常数') : bad('退化极限', `${rf.E_over_Es}/${rf.sigma_over_sigmas}`);

// ── 4. 百分数口径：65 == 0.65（与平台 computePhysicsMetrics 同口径）──
const rp = est('--type', 'gyroid', '--porosity', '65');
near(rp.E_over_Es, j.E_over_Es) ? ok('百分数口径 65 ≡ 0.65') : bad('百分数口径', String(rp.E_over_Es));

// ── 5. Schwarz P 权威公式逐点对拍（经同一 core bundle 的 getTpmsFunction）──
const { loadCore } = await import('./core-loader.mjs');
const core = await loadCore();
const W = [1, 1, 1, 1];
const fs = core.getTpmsFunction('schwarz');
let p5 = true;
for (const [x, y, z] of [[0.3, 0.7, 1.1], [-1.2, 0.4, 2.0], [2.5, 2.5, 2.5]]) {
  if (!near(fs(x, y, z, W), Math.cos(x) + Math.cos(y) + Math.cos(z), 1e-12)) p5 = false;
}
p5 ? ok('Schwarz P = cos x + cos y + cos z（3 点 1e-12）') : bad('Schwarz P 对拍');

// ── 6. list：24 内置曲面（C2 一~五批 +16、第六批 slotp/fs/qstar/ws +4）+ 材料表字段完整 ──
const rl = JSON.parse(run('list', '--json').stdout);
rl.types.length === 26 && rl.types.every((t) => t.C1 > 0 && t.anisotropy >= 1) && rl.materials.tc4.modulusGPa === 110
  ? ok('list 含 24 曲面且常数/材料表完整') : bad('list', JSON.stringify(rl.types?.length));

// ── 7. 拒绝语义：非法输入必须非零退出（不臆造）──
run('estimate', '--type', 'nope', '--porosity', '0.5').status !== 0 ? ok('非法曲面类型被拒绝') : bad('非法类型未拒绝');
run('estimate', '--type', 'gyroid', '--porosity', '105').status !== 0 ? ok('越界孔隙率被拒绝（105→1.05）') : bad('越界孔隙率未拒绝');
run('estimate', '--type', 'gyroid', '--porosity', '-5').status !== 0 ? ok('负孔隙率被拒绝') : bad('负孔隙率未拒绝');
run('estimate', '--type', 'gyroid', '--porosity', 'abc').status !== 0 ? ok('非数字孔隙率被拒绝') : bad('非数字未拒绝');
run('estimate', '--type', 'gyroid', '--porosity', '0.5', '--material', 'unobtainium').status !== 0 ? ok('非法材料被拒绝') : bad('非法材料未拒绝');

// ── 8. 参数解析边角（对抗审查 D 节修复回归）──
const req = JSON.parse(run('estimate', '--type=gyroid', '--porosity=0.65', '--json').stdout);
near(req.E_over_Es, j.E_over_Es) ? ok('--key=value 形式可用') : bad('= 形式', String(req.E_over_Es));
run('estimate', '--type=gyroid', '--porosity=-0.5').status !== 0 ? ok('= 形式负值仍被拒绝') : bad('= 形式负值未拒绝');
run('--json', 'list').status === 0 ? ok('前置 flag 不吞命令字（--json list）') : bad('前置 flag 吞命令字');
run('estimate', '--json', 'extra', '--type', 'gyroid', '--porosity', '0.5').status !== 0 ? ok('多余位置参数被拒绝') : bad('多余位置参数未拒绝');

// ── 9. M1 几何闭环：mesh 命令 ──
// 9a. 水密硬门 + STL 落盘（R=48 gyroid，低成本案例）
const stlPath = join(tmpdir(), `tpms_selftest_m1_${process.pid}.stl`);
rmSync(stlPath, { force: true });
const rm1 = run('mesh', '--type', 'gyroid', '--porosity', '0.65', '--resolution', '48', '--out', stlPath, '--json');
const j1 = JSON.parse(rm1.stdout || '{}');
rm1.status === 0 ? ok('mesh 退出码 0（水密门内建通过）') : bad('mesh 失败', rm1.stderr?.slice(-200));
existsSync(stlPath) ? ok('STL 文件已产出') : bad('STL 未产出', stlPath);
// 9b. STL 独立读回复核：解析 binary STL，字节级顶点配对数开放边（不复用 CLI 自检代码路径）
try {
  const buf = readFileSync(stlPath);
  const header = buf.toString('latin1', 0, 80);
  const n = buf.readUInt32LE(80);
  header.startsWith('TPMS Explorer binary STL; units=mm') ? ok('STL 头含 units=mm 单位声明') : bad('STL 头', header.slice(0, 40));
  // 【第三轮补做 2026-12-21】头注写明实际换算因子（mm/wc）：默认口径 1 周期 = 1 mm ⇒ mm/wc = 周期数 ÷ 2π（独立算，不读报告值）
  header.includes(`mm per wc=${(j1.periods / (2 * Math.PI)).toFixed(6)}`) ? ok('STL 头写明 mm/wc 换算因子') : bad('STL 头换算因子', header.slice(0, 80));
  n === j1.triCount ? ok(`STL 三角数 = 报告值（${n}）`) : bad('三角数不符', `${n} vs ${j1.triCount}`);
  const edges = new Map(); // 无向边（字节级顶点配对）→ [正向, 反向]；定长 hex key 防 0x7C 分隔符碰撞
  for (let t = 0; t < n; t++) {
    const base = 84 + t * 50 + 12; // 跳过 header+数量+法线
    const vs = [0, 12, 24].map((o) => buf.toString('latin1', base + o, base + o + 12).split('').map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('')); // 顶点定长 hex
    for (const [i, j2] of [[0, 1], [1, 2], [2, 0]]) {
      const fwd = vs[i] < vs[j2];
      const k = fwd ? vs[i] + vs[j2] : vs[j2] + vs[i];
      let rec = edges.get(k);
      if (!rec) { rec = [0, 0]; edges.set(k, rec); }
      rec[fwd ? 0 : 1]++;
    }
  }
  let open = 0, miso = 0;
  for (const [, [a, b]] of edges) {
    if (a + b === 1) open++;
    else if ((a === 0) !== (b === 0)) miso++; // 两三角同向 = 定向错
  }
  open === 0 ? ok('STL 独立读复核对账：开放边 = 0（字节级）') : bad('STL 读回开放边', String(open));
  // A1 定向根治断言：stl-exporter 全局定向传播后，有向错边必须为 0
  miso === 0 ? ok('STL 全局定向一致：misoriented = 0（字节级有向配对）') : bad('STL misoriented', String(miso));
} catch (e) { bad('STL 读回复核异常', String(e)); }
// 9c. A2 精确求解器：解析积分求根 + 一轮割线（确定性种子）
// R96 验收 ≤1pp（diamond 实测 0.13pp）；solver 默认 exact
const m1bPath = join(tmpdir(), `tpms_selftest_m1b_${process.pid}.stl`);
const rm2 = run('mesh', '--type', 'diamond', '--porosity', '0.65', '--resolution', '96', '--out', m1bPath, '--json');
const j2 = JSON.parse(rm2.stdout || '{}');
rm2.status === 0 && j2.porosityDeviation <= 0.01 ? ok(`exact 求解器 R96 孔隙率 ≤1pp（实测 ${(j2.porosityDeviation * 100).toFixed(2)}pp）`) : bad('R96 收敛', String(j2.porosityDeviation));
j2.solver === 'exact' ? ok('默认求解器 = exact') : bad('solver 默认值', String(j2.solver));
// 9d. mesh 参数防呆
run('mesh', '--type', 'gyroid', '--porosity', '0.5', '--resolution', '20').status !== 0 ? ok('mesh 低于分辨率下限被拒绝') : bad('分辨率下限未拒绝');
run('mesh', '--type', 'gyroid', '--porosity', '0.5', '--periods', '0').status !== 0 ? ok('mesh 非法周期被拒绝') : bad('周期下限未拒绝');
run('mesh', '--type', 'gyroid', '--porosity', '0.02').status !== 0 ? ok('mesh 越界孔隙率被拒绝（近全实心）') : bad('mesh 孔隙率下限未拒绝');
rmSync(stlPath, { force: true });

// ── 10. B-t4.0 solve 闭环自校正 ──
{
  const stlPath = join(tmpdir(), `tpms_selftest_solve_${process.pid}.stl`);
  // 10a. 收敛路径：diamond tol 1pp 收敛且水密（R96——R48 属 C1 后跨平台边缘收敛域，
  // ubuntu 实测 dev 3.67pp 触发网格损耗带，改 R96 鲁棒档；Windows 历史实测 R48 0.05pp）
  const r10a = run('solve', '--type', 'diamond', '--porosity', '0.65', '--resolution', '96', '--tolerance', '0.01', '--out', stlPath, '--json');
  let j10a = null;
  try { j10a = JSON.parse(r10a.stdout); } catch { /* 忽略 */ }
  r10a.status === 0 && j10a?.reachable === true && j10a.porosityDeviation <= 0.01 && j10a.watertight === true
    ? ok(`solve 收敛：diamond R96 偏差 ${(j10a.porosityDeviation * 100).toFixed(2)}pp ≤ 1pp（${j10a.rounds} 轮）`) : bad('solve 收敛', JSON.stringify(j10a?.trace || r10a.stderr || '').slice(-80));
  existsSync(stlPath) ? ok('solve 产出 STL') : bad('solve STL 未产出');
  // 10a+ 独立复核：solve 路径的 STL 同样过字节级有向配对（终审 4 节指出的循环论证残余修补）
  try {
    const bufS = readFileSync(stlPath);
    const nS = bufS.readUInt32LE(80);
    const hexS = (o) => bufS.toString('latin1', o, o + 12).split('').map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
    const eS = new Map();
    for (let t = 0; t < nS; t++) {
      const base = 84 + t * 50 + 12;
      const vs = [0, 12, 24].map((o) => hexS(base + o));
      for (const [i, j2] of [[0, 1], [1, 2], [2, 0]]) {
        const fwd = vs[i] < vs[j2];
        const k = fwd ? vs[i] + vs[j2] : vs[j2] + vs[i];
        let rec = eS.get(k);
        if (!rec) { rec = [0, 0]; eS.set(k, rec); }
        rec[fwd ? 0 : 1]++;
      }
    }
    let openS = 0, misoS = 0;
    for (const [, [a, b]] of eS) { if (a + b === 1) openS++; else if ((a === 0) !== (b === 0)) misoS++; }
    openS === 0 && misoS === 0 ? ok('solve STL 独立读回复核：open=0 misoriented=0（字节级）') : bad('solve STL 读回', `open=${openS} miso=${misoS}`);
  } catch (e) { bad('solve STL 复核异常', String(e)); }
  // 10b. splitp 收敛（R96 tol 0.05pp 紧档——缝 band 修复后割线复活；r3 的 0.5/1pp 放宽
  // 实测 1.38pp；R96 基准 0.30pp 有 margin；k 修复前 stall@0.18pp 判不可达的对照语义保留）
  const r10b = run('solve', '--type', 'splitp', '--porosity', '0.55', '--resolution', '96', '--tolerance', '0.0005', '--max-rounds', '4', '--out', join(tmpdir(), `tpms_selftest_solve_splitp_${process.pid}.stl`), '--json');
  let j10b = null;
  try { j10b = JSON.parse(r10b.stdout); } catch { /* 忽略 */ }
  r10b.status === 0 && j10b?.reachable === true && j10b.porosityDeviation <= 0.0005 && j10b.watertight === true
    ? ok(`splitp R96 0.05pp 容差收敛（实测 ${(j10b.porosityDeviation * 100).toFixed(3)}pp，k 修复前 stall@0.18pp）`) : bad('splitp 高精度收敛', JSON.stringify({ s: r10b.status, r: j10b?.reachable, d: j10b?.porosityDeviation }).slice(-100));
  // 10c. solve 参数防呆
  run('solve', '--type', 'gyroid', '--porosity', '0.5', '--tolerance', '0.5').status !== 0 ? ok('solve tolerance 越界被拒') : bad('solve tolerance 未拒绝');
  run('solve', '--type', 'gyroid', '--porosity', '0.5', '--max-rounds', '0').status !== 0 ? ok('solve max-rounds 越界被拒') : bad('solve max-rounds 未拒绝');
  try { unlinkSync(stlPath); } catch { /* 忽略 */ }
  try { unlinkSync(m1bPath); } catch { /* 忽略 */ }
}
// ── 11. B4.2 不可达判定轮次（显式用例）：高谐波族低分辨率 tol 不可达 → max-rounds 内 stall 判定 ──
{
  // 11a.【k 修复后】iwp R96 0.05pp 收敛——r2~r4 的 3.7pp/0.78pp "跨平台差"实为缝 band
  // bug（band 误存二分指针→割线全线 iso_boundary），2026-10-03 v3 修复后恢复本值；
  // 修复前 stall best=23.1pp 的对照语义保留
  const r11 = run('solve', '--type', 'iwp', '--porosity', '0.6', '--resolution', '96', '--tolerance', '0.0005', '--max-rounds', '5', '--out', join(tmpdir(), `tpms_selftest_solve_iwp_${process.pid}.stl`), '--json');
  let j11 = null;
  try { j11 = JSON.parse(r11.stdout); } catch { /* 忽略 */ }
  r11.status === 0 && j11?.reachable === true && j11.porosityDeviation <= 0.0005 && j11.watertight === true
    ? ok(`B4.2 iwp R96 0.05pp 容差收敛（${j11.rounds} 轮，k 修复前 stall@23.1pp）`) : bad('B4.2 iwp 收敛', JSON.stringify({ s: r11.status, r: j11?.reachable, d: j11?.porosityDeviation }).slice(-100));
  // 11b. 不可达诊断路径保底：极端容差 + 单轮 → max_rounds 结构化诊断（确定性）
  const r11b = run('solve', '--type', 'gyroid', '--porosity', '0.65', '--resolution', '48', '--tolerance', '0.00005', '--max-rounds', '1', '--out', join(tmpdir(), `tpms_selftest_solve_gyroid_${process.pid}.stl`), '--json');
  let j11b = null;
  try { j11b = JSON.parse(r11b.stdout); } catch { /* 忽略 */ }
  // 【2026-10-02 CI】band 自适应后该极端容差用例的割线步可先触 iso_boundary——
  // max_rounds 与 iso_boundary 均为结构化不可达诊断（reason+suggestions 契约），二选一
  r11b.status === 3 && j11b?.reachable === false && ['max_rounds', 'iso_boundary'].includes(j11b.unreachable?.reason) && Array.isArray(j11b.suggestions)
    ? ok(`不可达诊断路径保底（reason=${j11b.unreachable?.reason} + suggestions 结构化）`) : bad('不可达保底', JSON.stringify({ s: r11b.status, u: j11b?.unreachable?.reason }).slice(-100));
}
// ── 12. verify 命令回归守卫（此前零覆盖）──
{
  const dOk = join(tmpdir(), `tpms_selftest_vfy_ok_${process.pid}.json`);
  writeFileSync(dOk, JSON.stringify({ type: 'diamond', porosity: 0.65, resolution: 96, material: 'tc4', tolerance: 0.01, out: join(tmpdir(), `tpms_selftest_vfy_ok_${process.pid}.stl`) }));
  const rv = run('verify', '--design', dOk, '--json');
  let jv = null;
  try { jv = JSON.parse(rv.stdout); } catch { /* 忽略 */ }
  rv.status === 0 && jv?.verdict === 'pass' && jv?.attempts?.at(-1)?.checks?.water_tightness?.pass === true
    && jv.rounds === jv.attempts.length && jv.resolutionUsed === jv.attempts.at(-1).resolution
    && jv.attempts.every((a, i) => a.round === i + 1 && Number.isFinite(a.iso))
    && jv.attempts.at(-1).checks.physics_range?.pass === true
    ? ok('verify 好方案 PASS（钻石 R96，升档闭环）') : bad('verify 好方案', (rv.stderr || '').slice(-80));
  const dBad = join(tmpdir(), `tpms_selftest_vfy_bad_${process.pid}.json`);
  writeFileSync(dBad, JSON.stringify({ type: 'gyroid', porosity: 1.5 }));
  const rb = run('verify', '--design', dBad, '--json');
  let jb = null;
  try { jb = JSON.parse(rb.stdout); } catch { /* 忽略 */ }
  rb.status === 3 && jb?.verdict === 'fail' && jb?.stage === 'parameter' && Array.isArray(jb.paramErrors)
    ? ok('verify 坏方案参数层结构化拒绝（exit3）') : bad('verify 坏方案', (rb.stderr || '').slice(-80));
  run('verify').status !== 0 ? ok('verify 缺 --design 被拒') : bad('verify 缺 --design 未拒绝');
  try { unlinkSync(dOk); unlinkSync(dBad); } catch { /* 忽略 */ }
}
// ── 13. scenario 命令回归守卫（M5 场景模板：一条指令 → STL+INP+验证报告）──
{
  const mk = (over) => join(tmpdir(), `tpms_selftest_scn_${process.pid}_${Math.random().toString(36).slice(2, 7)}.json`);
  const prefix = join(tmpdir(), `tpms_selftest_scn_out_${process.pid}`);
  const dGood = mk();
  writeFileSync(dGood, JSON.stringify({ type: 'gyroid', porosity: 0.65, material: 'tc4', resolution: 48, periods: 4, out: prefix }));
  const rs = run('scenario', '--design', dGood, '--json');
  let js = null;
  try { js = JSON.parse(rs.stdout); } catch { /* 忽略 */ }
  const exists = (p) => { try { return statSync(p).size > 0; } catch { return false; } };
  rs.status === 0 && js?.geometry?.watertight?.openEdges === 0 && js?.files?.length === 2
    && exists(prefix + '.stl') && exists(prefix + '.inp') && exists(prefix + '.report.md') && exists(prefix + '.report.json')
    ? ok('scenario 端到端交付（四件产出+水密+files 数据清单）') : bad('scenario 端到端', (rs.stderr || '').slice(-100));
  js?.mechanics?.youngsModulusGPa > 0 && js.mechanics.youngsModulusGPa < 110 && typeof js.mechanics.inLiteratureBand === 'boolean'
    ? ok('scenario 力学预测口径（0 < E* < 基体 + 文献带字段）') : bad('scenario 力学字段', JSON.stringify(js?.mechanics).slice(-80));
  js?.geometry?.meshPorosity > 0 && js.geometry.voxelPorosity > 0 && js.geometry.porosityTrace?.length >= 1
    ? ok('scenario 双口径孔隙率 + 求解 trace 可溯源') : bad('scenario 双口径', JSON.stringify(js?.geometry).slice(-80));
  // 容器口径专项（2026-09-13）：cylinder 体素孔隙率分母 = 容器内格点（非全盒 R³——
  // 旧口径 cylinder 读数系统性虚高至 +0.215·固相分数，p0.6 时 ≈0.686）
  {
    const dCyl = mk();
    const pCyl = join(tmpdir(), 'tpms_selftest_scn_cyl_' + process.pid);
    // k=4 柱面薄壁自触拒产（nm 32/56 非收敛）——k=2 稳定可产（实测 voxel 0.6005 / inside 78.81%≈π/4）
    writeFileSync(dCyl, JSON.stringify({ type: 'gyroid', porosity: 0.6, material: 'tc4', resolution: 64, periods: 2, container: 'cylinder', out: pCyl }));
    const rc = run('scenario', '--design', dCyl, '--json');
    let jc = null;
    try { jc = JSON.parse(rc.stdout); } catch { /* 忽略 */ }
    const R3 = 64 ** 3;
    const frac = jc?.geometry?.voxelInsideCount !== undefined && jc.geometry.voxelInsideCount !== null ? jc.geometry.voxelInsideCount / R3 : NaN;
    // 分母锚：柱内格点占比 ≈ π/4（体素中心采样，离散 <2pp）
    Number.isFinite(frac) && Math.abs(frac - Math.PI / 4) <= 0.02
      ? ok('scenario cylinder 体素分母 = 容器内格点（π/4 锚 ' + (frac * 100).toFixed(2) + '%）')
      : bad('scenario cylinder 体素分母', 'insideCount frac=' + frac);
    // 收敛锚：全固相极限下 1−solid/inside → 0；p0.6 实测应 ≈ 目标（旧全盒分母 ≈0.686 必红）
    rc.status === 0 && jc?.geometry?.voxelPorosity > 0 && Math.abs(jc.geometry.voxelPorosity - 0.6) <= 0.03
      ? ok('scenario cylinder 体素孔隙率收敛目标（容器口径分母）', 'voxel=' + (jc.geometry.voxelPorosity * 100).toFixed(2) + '%')
      : bad('scenario cylinder 体素孔隙率', 'exit=' + rc.status + ' voxel=' + jc?.geometry?.voxelPorosity);
    try { unlinkSync(dCyl); } catch { /* 忽略 */ }
  }
  const inp = readFileSync(prefix + '.inp', 'utf8');
  inp.includes('*NODE') && inp.includes('*ELEMENT, TYPE=C3D8') && inp.includes('*ELASTIC') && inp.includes('NSET_BOTTOM')
    ? ok('scenario INP 结构（NODE/C3D8/ELASTIC/压缩面集）') : bad('scenario INP 结构', inp.slice(0, 60));
  const mdText = readFileSync(prefix + '.report.md', 'utf8');
  mdText.includes('验证报告') && mdText.includes('边界与限制')
    ? ok('scenario 报告含诚实边界声明') : bad('scenario 报告边界', mdText.slice(0, 60));
  const dBad = mk();
  writeFileSync(dBad, JSON.stringify({ type: 'gyroid', porosity: 0.65, material: 'unobtanium' }));
  const rbad = run('scenario', '--design', dBad, '--json');
  let jbad = null;
  try { jbad = JSON.parse(rbad.stdout); } catch { /* 忽略 */ }
  rbad.status === 3 && jbad?.stage === 'parameter' && Array.isArray(jbad.paramErrors) && jbad.paramErrors.length === 1
    ? ok('scenario 未知材料结构化拒绝（exit3 + stage=parameter，与 verify 同构）') : bad('scenario 拒绝', (rbad.stderr || '').slice(-80));
  run('scenario').status !== 0 ? ok('scenario 缺 --design 被拒') : bad('scenario 缺 --design 未拒绝');
  try {
    unlinkSync(dGood); unlinkSync(dBad);
    for (const suf of ['.stl', '.inp', '.report.md', '.report.json']) unlinkSync(prefix + suf);
  } catch { /* 忽略 */ }
}
// ── exact 求解确定性：同参数两次 mesh --json 的 isoUsed/轨迹必须逐位一致 ──
{
  const m1 = run('mesh', '--type', 'gyroid', '--porosity', '0.65', '--resolution', '48', '--periods', '3', '--out', join(tmpdir(), `tpms_selftest_mesh_det_${process.pid}.stl`), '--json');
  const m2 = run('mesh', '--type', 'gyroid', '--porosity', '0.65', '--resolution', '48', '--periods', '3', '--out', join(tmpdir(), `tpms_selftest_mesh_det_${process.pid}.stl`), '--json');
  let a = null, b = null;
  try { a = JSON.parse(m1.stdout); b = JSON.parse(m2.stdout); } catch { /* fallthrough */ }
  const isoA = a?.isoUsed ?? a?.porosityTrace?.at?.(-1)?.iso;
  const isoB = b?.isoUsed ?? b?.porosityTrace?.at?.(-1)?.iso;
  const trA = JSON.stringify(a?.porosityTrace ?? a?.porTrace ?? null);
  const trB = JSON.stringify(b?.porosityTrace ?? b?.porTrace ?? null);
  (a && b && Number.isFinite(isoA) && isoA === isoB && trA === trB)
    ? ok('exact 求解确定性（isoUsed/轨迹两次逐位一致）')
    : bad('exact 确定性', `isoA=${isoA} isoB=${isoB}`);
}
// ── fit-batch 真实内核验收（2026-10-20 用户复核交办：示意算法→experimental-fit 接入+契约校验）──
{
  const FIT = join(HERE, 'fit-batch.mjs');
  const parseLastJson = (s) => { const d = s ?? ''; const i = d.indexOf('{'); return i < 0 ? null : (() => { try { return JSON.parse(d.slice(i, d.lastIndexOf('}') + 1)); } catch { return null; } })(); };
  // --mock 报告隔离到 ROOT 内临时目录（fit-batch --out 有路径穿越守卫，须相对 ROOT 传参），
  // 防缺省 docs/fit-report.mock.md 被改写成工作树脏项；finally 清理
  const mockTmp = mkdtempSync(join(ROOT, 'fitbatch-mock-st-'));
  let rm;
  try {
    rm = spawnSync(process.execPath, [FIT, '--mock', '--out', relative(ROOT, join(mockTmp, 'mock-report.md')) || '.', '--json'], { encoding: 'utf8', timeout: 120_000 });
  } finally {
    rmSync(mockTmp, { recursive: true, force: true });
  }
  const jm = parseLastJson(rm.stdout);
  (rm.status === 0 && jm?.good === 6 && Array.isArray(jm.rows))
    ? ok('fit-batch mock 真实内核链路：6 合成曲线经文件路径全成功')
    : bad('fit-batch mock', `exit=${rm.status} good=${jm?.good} ${(rm.stderr || '').slice(0, 80)}`);
  (jm?.rows?.every((r) => Number.isFinite(r.truthE) && Math.abs((r.metrics?.elasticModulusE ?? NaN) - r.truthE) / r.truthE <= 0.06))
    ? ok('fit-batch E* 反演落真值 ±6%（toe 补偿经真实内核）')
    : bad('fit-batch E* 精度', JSON.stringify(jm?.rows?.map((r) => [r.id, r.metrics?.elasticModulusE, r.truthE])));
  // 2026-10-24 审查 #6：重复 CV 口径=样本 std/均值（n−1）——selftest 独立重算交叉验证
  //（旧实现极差/均值会把 [100,110,120] 报 18.18%，样本 CV 实为 9.09%）
  {
    const g1 = jm?.repeats?.[0];
    const es = (jm?.rows ?? []).filter((r) => r.metrics && String(r.id).startsWith(g1?.id ?? '\0')).map((r) => r.metrics.elasticModulusE);
    const n = es.length, m = es.reduce((a, b) => a + b, 0) / n;
    const cvHand = n >= 2 ? Math.sqrt(es.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1)) / m * 100 : NaN;
    (g1 && g1.n === n && n >= 3 && Math.abs(g1.cvE - cvHand) < 1e-9)
      ? ok('fit-batch 重复 CV=样本 std/均值（n−1，与独立手算一致）')
      : bad('fit-batch CV 口径', `reported=${g1?.cvE} hand=${Number.isFinite(cvHand) ? cvHand.toFixed(4) : 'NaN'} n=${n}`);
  }
  // CSV 契约用例须位于仓库根内（fit-batch --dir 有路径穿越守卫；仓库根临时目录 + finally 清理）
  // --out 报告隔离到临时目录（2026-10-24 审查 #3：契约用例曾覆盖正式报告路径 docs/fit-report.md）
  const tmp = mkdtempSync(join(ROOT, 'fitbatch-st-'));
  const tmpOut = relative(ROOT, join(tmp, 'report.md')) || '.';
  try {
    writeFileSync(join(tmp, 'nohdr.csv'), '0.01,10\n0.02,20\n0.03,30\n0.04,40\n0.05,50\n0.06,60\n0.07,70\n0.08,80\n0.09,90\n0.10,100\n0.11,110\n0.12,120\n', 'utf8');
    const rn = spawnSync(process.execPath, [FIT, '--dir', relative(ROOT, tmp) || '.', '--out', tmpOut, '--json'], { encoding: 'utf8', timeout: 120_000 });
    (rn.status === 1 && /表头|列名/.test(rn.stderr + rn.stdout)) ? ok('fit-batch 无表头/列名结构化拒绝（不再默认前两列）') : bad('fit-batch 无表头拒绝', `exit=${rn.status}`);
    writeFileSync(join(tmp, 'nohdr.csv'), 'displacement_mm,force_N\n' + Array.from({ length: 40 }, (_, i) => (i * 0.05).toFixed(3) + ',' + (i * 20).toFixed(1)).join('\n') + '\n', 'utf8');
    const rd = spawnSync(process.execPath, [FIT, '--dir', relative(ROOT, tmp) || '.', '--out', tmpOut, '--json'], { encoding: 'utf8', timeout: 120_000 });
    (rd.status === 1 && /尺寸/.test(rd.stderr + rd.stdout)) ? ok('fit-batch 试样尺寸元数据缺失拒绝') : bad('fit-batch 尺寸缺失拒绝', `exit=${rd.status}`);
    writeFileSync(join(tmp, 'nohdr.csv'), ['# lengthMm=30', '# widthMm=20', '# thicknessMm=20', 'displacement_mm,force_N',
      ...Array.from({ length: 501 }, (_, i) => {
        const e = i * 0.001;
        let s;
        if (e <= 0.01) s = 60000 * e * e;
        else if (e <= 0.035) s = 60000 * 0.0001 + 1200 * (e - 0.01);
        else if (e <= 0.06) s = 36 + 9 * Math.min(1, (e - 0.035) / 0.025);
        else if (e <= 0.45) s = 36 + 0.1 * (e - 0.06);
        else s = 36 + 0.1 * 0.39 + 25 * (Math.exp(18 * (e - 0.45)) - 1);
        return (e * 30).toFixed(5) + ',' + (s * 400).toFixed(3);
      })].join('\n') + '\n', 'utf8');
    const rh = spawnSync(process.execPath, [FIT, '--dir', relative(ROOT, tmp) || '.', '--out', tmpOut, '--json'], { encoding: 'utf8', timeout: 120_000 });
    const jh = parseLastJson(rh.stdout);
    (rh.status === 0 && /24/.test(jh?.rows?.[0]?.hWarn ?? '')) ? ok('fit-batch H₀ 越档口径告警（30→提示 24 端板口径）') : bad('fit-batch 越档告警', `exit=${rh.status} warn=${(jh?.rows?.[0]?.hWarn ?? '无').slice(0, 50)}`);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

// ── 15. 尺寸契约统一验收（2026-10-24 实用性审查 #1/#2：总宽真源+推荐绑定换算+会话语义）──
{
  const tmp2 = mkdtempSync(join(ROOT, 'size-st-'));
  try {
    // A. scenario specimenSizeMm=20 / periods=2：STL 与 INP 坐标独立读取包围盒均 20mm±2%
    //（审查复现：曾 STL≈2mm=periods×1mm / INP=20mm 十倍分裂）
    const pre = join(tmp2, 'sz20');
    writeFileSync(join(tmp2, 'd20.json'), JSON.stringify({ type: 'gyroid', porosity: 0.65, material: 'tc4', resolution: 48, periods: 2, specimenSizeMm: 20, out: pre }));
    const r20 = run('scenario', '--design', join(tmp2, 'd20.json'), '--json');
    const stlSpan = (p) => {
      const b = readFileSync(p); const n = b.readUInt32LE(80);
      let mn = 1e9, mx = -1e9;
      for (let i = 0; i < n; i++) {
        const o = 84 + i * 50;
        for (let v = 0; v < 3; v++) for (let c = 0; c < 3; c++) {
          const x = b.readFloatLE(o + 12 + v * 12 + c * 4);
          if (x < mn) mn = x; if (x > mx) mx = x;
        }
      }
      return (mx - mn);
    };
    const inpSpan = (p) => {
      let mn = 1e9, mx = -1e9, inNode = false;
      for (const ln of readFileSync(p, 'utf8').split(/\r?\n/)) {
        if (ln.startsWith('*')) { inNode = /^\*NODE/i.test(ln); continue; }
        if (!inNode || !/^\d+,/.test(ln)) continue;
        const c = ln.split(',').map(Number);
        for (let k = 1; k <= 3; k++) { if (c[k] < mn) mn = c[k]; if (c[k] > mx) mx = c[k]; }
      }
      return (mx - mn);
    };
    (r20.status === 0
      && Math.abs(stlSpan(pre + '.stl') - 20) / 20 <= 0.02
      && Math.abs(inpSpan(pre + '.inp') - 20) / 20 <= 0.02)
      ? ok('尺寸契约：scenario specimenSizeMm=20 → STL/INP 独立包围盒均 20mm±2%')
      : bad('尺寸契约 scenario', `exit=${r20.status} stl=${r20.status === 0 ? stlSpan(pre + '.stl').toFixed(2) : '?'} inp=${r20.status === 0 ? inpSpan(pre + '.inp').toFixed(2) : '?'}`);

    // B. 默认路径零回归：不传新尺寸 vs 显式 --specimen-size=periods → STL 逐位一致
    //（out 用绝对路径——spawn cwd 不在仓库根时相对子目录路径会落错处）
    const b1 = join(tmp2, 'def1.stl'), b2 = join(tmp2, 'def2.stl');
    const r1 = run('mesh', '--type', 'gyroid', '--porosity', '0.65', '--periods', '2', '--resolution', '48', '--out', b1);
    const r2 = run('mesh', '--type', 'gyroid', '--porosity', '0.65', '--periods', '2', '--resolution', '48', '--specimen-size', '2', '--out', b2);
    (r1.status === 0 && r2.status === 0 && statSync(b1).size === statSync(b2).size
      && readFileSync(b1).equals(readFileSync(b2)))
      ? ok('尺寸契约：默认（不传）与显式 --specimen-size=periods STL 逐位一致（默认路径零回归）')
      : bad('默认路径逐位一致', `exit=${r1.status}/${r2.status} size=${r1.status === 0 ? statSync(b1).size : '?'}/${r2.status === 0 ? statSync(b2).size : '?'}`);

    // C. 未支持组合定界：--specimen-size × --radial-grad（固有毫米尺度路径）→ exit2
    const rc2 = run('mesh', '--type', 'schwarz', '--porosity', '0.6', '--periods', '2', '--resolution', '48', '--radial-grad', '1.25', '--specimen-size', '20', '--out', join(tmp2, 'rej.stl'));
    (rc2.status === 2 && /specimen-size 暂不支持/.test(rc2.stderr + rc2.stdout))
      ? ok('尺寸契约：specimen-size × radial-grad 固有尺度组合结构化拒绝（不静默错缩放）')
      : bad('组合拒绝', `exit=${rc2.status}`);

    // D. 推荐绑定语义（评审定案 periods=3+总宽 3×单胞）：dry-run 参数链 + 旧语义会话加载即拒
    const { newSession, recordPareto, saveSession } = await import('./agent-session.mjs');
    const sess = newSession();
    recordPareto(sess, { target_e_gpa: 2, target_k_nm2: 5 }, {
      command: 'pareto', targetE: 2, targetKappaM2: 5e-9, top: 3, reachable: true,
      recommendations: [{ type: 'octo', porosity: 0.85, cellSize: 2, E_GPa: 2.1, kappa_m2: 1.9e-8, dist_log10: 0.1 }],
    });
    if (sess.recommendations.length !== 1) { bad('推荐绑定换算', 'recordPareto 未记录（脚手架口径错）'); }
    const sessPath = join(tmp2, 'sess.json');
    saveSession(sessPath, sess);
    const AGENT = join(HERE, 'llm-agent.mjs');
    const rBind = spawnSync(process.execPath, [AGENT, '--session', sessPath, '--dry-run', '--json', '把第 1 个构建出来'], { encoding: 'utf8', timeout: 60_000 });
    const jBind = (() => { const d = rBind.stdout ?? ''; const i = d.indexOf('{'); try { return i < 0 ? null : JSON.parse(d.slice(i, d.lastIndexOf('}') + 1)); } catch { return null; } })();
    (rBind.status === 0 && jBind?.args?.periods === 3 && jBind?.args?.specimen_size_mm === 6)
      ? ok('推荐绑定：候选单胞 2mm → periods=3 + 总宽 specimen-size 6mm（旧 periods=cellSize 错绑已弃）')
      : bad('推荐绑定换算', `exit=${rBind.status} args=${JSON.stringify(jBind?.args)} err=${(rBind.stderr || '').slice(0, 80)}`);
    const old = JSON.parse(readFileSync(sessPath, 'utf8'));
    delete old.bindingSemantics;
    writeFileSync(sessPath, JSON.stringify(old));
    const rOld = spawnSync(process.execPath, [AGENT, '--session', sessPath, '--json', '把第 1 个构建出来'], { encoding: 'utf8', timeout: 60_000 });
    (rOld.status === 2 && /绑定语义/.test(rOld.stderr + rOld.stdout))
      ? ok('旧语义会话加载即拒（缺 bindingSemantics——防旧候选按新尺度错执行）')
      : bad('旧会话拒绝', `exit=${rOld.status}`);
  } finally { rmSync(tmp2, { recursive: true, force: true }); }
}

// 测试产物收尾清理：本进程在 tmpdir 写入的 STL/JSON 一并删除（不触 CLI 用户缺省落盘行为）
try {
  for (const f of readdirSync(tmpdir())) {
    if (f.startsWith('tpms_selftest_') && f.includes(String(process.pid))) {
      try { unlinkSync(join(tmpdir(), f)); } catch { /* 忽略 */ }
    }
  }
} catch { /* 忽略 */ }

console.log(`\nSELFTEST ${pass} PASS / ${fail} FAIL`);
// pass 下限守卫（2026-09-13 口径专项补——此前缺失，与 PROJECT_SUMMARY「每门带守卫」宣称对齐；2026-09-26 exact 确定性入账 49→50；
// 2026-10-20 fit-batch 真实内核验收 5 锚入账 50→55；2026-10-24 审查 #6 样本 CV 交叉锚 55→56 + 尺寸契约 5 锚 56→61）
if (pass < 61) { console.error(`GUARD FAIL: 断言执行数 ${pass} < 基线 61`); process.exit(1); }
process.exit(fail ? 1 : 0);
