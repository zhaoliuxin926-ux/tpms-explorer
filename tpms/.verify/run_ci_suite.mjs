// run_ci_suite.mjs —— 一键 CI 套件调度器（Task 6 → 2026-09-06 并行化）
//
// 调度：46 门全部自包含（各门自带服务/临时 bundle 名互不碰撞），按并发池执行；
//       结果按原序汇报。并发度 CI_JOBS 可调（默认 4；18 核机器实测安全）。
// 用法：
//   cd tpms/tpms-platform && npm run test:all
//   （等价于 node ../.verify/run_ci_suite.mjs）
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { execSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const DEPLOYED = path.join(ROOT, 'docs/platform');
const WIN32 = process.platform === 'win32';

const C = process.stdout.isTTY || process.env.FORCE_COLOR
  ? { b: '\x1b[1m', dim: '\x1b[2m', red: '\x1b[31m', grn: '\x1b[32m', ylw: '\x1b[33m', cyn: '\x1b[36m', rst: '\x1b[0m' }
  : { b: '', dim: '', red: '', grn: '', ylw: '', cyn: '', rst: '' };

// ── 部署门禁：产物缺失时提前失败并给出修法 ──
if (!existsSync(path.join(DEPLOYED, 'index.html'))) {
  console.error(`${C.red}✗ 缺少部署产物 docs/platform/index.html${C.rst}`);
  console.error(`  先执行: cd tpms/tpms-platform && npm run build`);
  console.error(`  再拷贝 dist/* → docs/platform/（删除 assets/*.map）`);
  process.exit(2);
}

// ── Pages dist hash 一致性守卫（2026-11-04 升级为硬门）──
// 历史：只警告不失败（本地可能只有部署产物没有 dist，故 dist 缺失时跳过）。
// 升级依据：eb56456/b8a526f 两次实锤——改平台 src 忘记重建 docs/platform 直接 push，
// CI parity 步三平台齐红。dist 存在且 hash 不一致时现在直接判失败（dist 不存在仍跳过，
// 保留"只跑门不开发"场景的可用性）。
{
  const assetHash = (file) => {
    const m = readFileSync(file, 'utf8').match(/assets\/index-([A-Za-z0-9_-]+)\.js/);
    return m ? m[1] : null;
  };
  const distIndex = path.join(ROOT, 'tpms/tpms-platform/dist/index.html');
  if (existsSync(distIndex)) {
    const deployedHash = assetHash(path.join(DEPLOYED, 'index.html'));
    const distHash = assetHash(distIndex);
    if (deployedHash && distHash && deployedHash !== distHash) {
      console.error(`${C.red}✗ docs/platform 与 dist hash 不一致（${deployedHash} vs ${distHash}）——改 src 后必须重建部署再提交${C.rst}`);
      console.error(`${C.red}  修复：cd tpms/tpms-platform && npx vite build && cd ../.. && rm -rf docs/platform && cp -r tpms/tpms-platform/dist docs/platform && find docs/platform -name '*.map' -delete${C.rst}`);
      process.exit(1);
    }
  }
}

// ── 端口兜底清扫（win32）：门自清；中途崩死留下孤儿监听时按端口强杀（仅 LISTENING 态）──
function sweepPorts(ports) {
  if (!WIN32) return;
  let out = '';
  try {
    out = execSync('netstat -ano -p tcp', { encoding: 'utf8' });
  } catch { return; }
  const pids = new Set();
  for (const line of out.split('\n')) {
    const cols = line.trim().split(/\s+/);
    if (cols.length >= 5 && cols[3] === 'LISTENING' && /^\d+$/.test(cols[4])
      && ports.some((pt) => cols[1].endsWith(':' + pt))) pids.add(cols[4]);
  }
  for (const pid of pids) {
    try {
      execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore' });
      console.log(`${C.ylw}[清扫] 强杀孤儿服务进程 PID ${pid}${C.rst}`);
    } catch { /* 已自行退出则忽略 */ }
  }
}

// 最重单门=run_all（18 套件，含 card_smoke 重卡+scale 探针）；默认 80min——run54 实证 runner 高峰期
// 系统性变慢（重门 306-569s 可膨胀至 1200s+）；2026-09-20 card_smoke 入列后 windows 跑者
// 实测 run_all 超 30min 被误杀（ubuntu/macos <30min 绿），上限曾放宽至 60min；
// CI #520 Windows 2 核 runner 波动下 run_all 再撞 60min 门超时——默认上调至 80min（4_800_000）
const STEP_TIMEOUT_MS = (() => {
  const n = Number(process.env.STEP_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 4_800_000;
})();

function runStep(name, script) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [path.join(HERE, script)], {
      cwd: HERE,
      env: { ...process.env, FORCE_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let tail = '';
    const grab = (d) => {
      const s = d.toString();
      tail += s;
      process.stdout.write(s);
    };
    p.stdout.on('data', grab);
    p.stderr.on('data', grab);
    let settled = false;
    const finish = (ok, extra, code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (extra) {
        const detail = '[runStep] ' + script + ': ' + extra;
        tail += '\n' + detail;
        if (!ok) console.error(detail);
      }
      // 汇总行兼容两种格式："RESULT: X PASS / Y FAIL" 与 "PASS X / Y"
      const m = tail.match(/RESULT:\s*(\d+)\s*PASS\s*\/\s*(\d+)\s*FAIL/) || tail.match(/PASS (\d+) \/ (\d+)/);
      const summary = m ? `${m[1]} PASS / ${m[2]} FAIL` : (ok ? 'exit=0' : `exit=${code ?? 'n/a'}`);
      const dur = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(ok
        ? `${C.grn}${C.b}✓ ${name} — ${summary}（${dur}s）${C.rst}`
        : `${C.red}${C.b}✗ ${name} — ${summary}（${dur}s）${C.rst}`);
      resolve(ok);
    };
    p.on('close', (code) => finish(code === 0, null, code));
    p.on('error', (err) => finish(false, `spawn 失败: ${err && err.message || err}`));
    const timer = setTimeout(() => {
      try { p.kill('SIGKILL'); } catch { /* 已退出 */ }
      finish(false, `门超时（${STEP_TIMEOUT_MS / 1000}s）强杀`);
    }, STEP_TIMEOUT_MS);
  });
}

// ── 调度清单（[汇报名, 步骤名, 脚本]；顺序 = 历史顺序，执行 = 并发池）──
const SCHEDULE = [
  ['mesh_audit 几何质量门（34 案例）', '几何质量门', 'mesh_audit.mjs'],
  ['parity_math 数学同源（337 断言）', '数学同源', 'parity_math.mjs'],
  ['state_url_audit 状态隔离+分享恢复（门37）', '状态与分享审计', 'state_url_audit.mjs'],
  ['worker_bridge_audit Worker生命周期（门38，11断言）', 'Worker生命周期审计', 'worker_bridge_audit.mjs'],
  ['sim_export_check 仿真导出（CFD 分块 + 曲率健壮性）', '仿真导出校验', 'sim_export_check.mjs'],
  ['endplate_audit 端板专项（水密/满填/体积增量）', '端板审计', 'endplate_audit.mjs'],
  ['micro_physics_audit 迂曲度+各向异性刚度', '微物理审计', 'micro_physics_audit.mjs'],
  ['hybrid_audit 多相混合（水密/极限/双语言残差，9断言）', '混合审计', 'hybrid_audit.mjs'],
  ['industrial_export_audit 工业格式（GLB+3MF+VTK/VTI，25 断言）', '工业格式审计', 'industrial_export_audit.mjs'],
  ['custom_equation_audit 自定义公式沙箱（AST+AD+代码生成）', '自定义公式审计', 'custom_equation_audit.mjs'],
  ['homogenization_audit RVE 均质化+方向模量', '均质化审计', 'homogenization_audit.mjs'],
  ['manifold_audit 非欧度规空间映射（21断言）', '流形映射审计', 'manifold_audit.mjs'],
  ['redteam_matrix_audit 红队极端工况矩阵', '红队矩阵审计', 'redteam_matrix_audit.mjs'],
  ['webgpu_parity_audit WebGPU 数学同源（门13，119断言基线；真GPU环境+2=121——[I] WGSL真执行）', 'WebGPU 同源审计', 'webgpu_parity_audit.mjs'],
  ['periodic_rve_audit 周期性RVE/PBC（门14）', '周期RVE审计', 'periodic_rve_audit.mjs'],
  ['cae_mesh_audit Abaqus/OpenFOAM体网格（门15，67断言）', 'CAE体网格审计', 'cae_mesh_audit.mjs'],
  ['hierarchical_audit 多级分形+应力单调性（门16）', '分级TPMS审计', 'hierarchical_audit.mjs'],
  ['inverse_design_audit 逆向设计引擎（门17）', '逆向设计审计', 'inverse_design_audit.mjs'],
  ['poincare_metric_audit 庞加莱双曲映射（门18，14断言）', '庞加莱映射审计', 'poincare_metric_audit.mjs'],
  ['cae_verification_audit CAE验证链（门19）', 'CAE验证链审计', 'cae_verification_audit.mjs'],
  ['impact_modal_audit 冲击吸能与模态（门20）', '冲击模态审计', 'impact_modal_audit.mjs'],
  ['ct_reconstruction_audit CT重构偏差（门21）', 'CT重构审计', 'ct_reconstruction_audit.mjs'],
  ['native_cae_solver_audit 原生CAE求解器（门22，20断言）', '原生CAE审计', 'native_cae_solver_audit.mjs'],
  ['boundary_picker_audit 边界拾取器（门23）', '边界拾取审计', 'boundary_picker_audit.mjs'],
  ['bone_morphometry_audit DICOM与骨计量（门24）', '骨计量审计', 'bone_morphometry_audit.mjs'],
  ['gcode_slicer_audit G-code切片引擎（门25，32断言——直接层切+容器裁剪+CLI 工业格式封底）', 'G-code切片审计', 'gcode_slicer_audit.mjs'],
  ['ml_pareto_audit ML代理Pareto（门26）', 'ML Pareto审计', 'ml_pareto_audit.mjs'],
  ['gpu_plasticity_audit WebGPU弹塑性大变形（门27，55+断言）', '弹塑性审计', 'gpu_plasticity_audit.mjs'],
  ['digital_twin_compression_audit 数字孪生压溃失效（门28）', '数字孪生审计', 'digital_twin_compression_audit.mjs'],
  ['wasm_navier_stokes_audit Navier-Stokes微流体（门29）', '微流体审计', 'wasm_navier_stokes_audit.mjs'],
  ['lpbf_thermo_mechanical_audit LPBF热-力耦合（门30）', 'LPBF审计', 'lpbf_thermo_mechanical_audit.mjs'],
  ['nl_agent_audit 自然语言CAD代理（门31，45断言）', 'NL代理审计', 'nl_agent_audit.mjs'],
  ['neural_implicit_audit 隐式神经场SIREN（门32）', '神经场审计', 'neural_implicit_audit.mjs'],
  ['yield_surface_audit 多轴屈服包络面（门33）', '屈服面审计', 'yield_surface_audit.mjs'],
  ['phononic_bandgap_audit 声子能带与禁带（门34）', '声子能带审计', 'phononic_bandgap_audit.mjs'],
  ['tissue_growth_audit 组织长入反应扩散（门35）', '组织长入审计', 'tissue_growth_audit.mjs'],
  ['levelset_optimizer_audit 水平集拓扑优化（门36）', '水平集审计', 'levelset_optimizer_audit.mjs'],
  ['conformal_fill_audit C5 保形填充（门44，30断言——口径/B+/方向C 四patch polyMesh）', '流形保形填充', 'conformal_fill_audit.mjs'],
  ['experimental_fit_audit ISO 13314 标定与反演（门43，22断言——+非均匀采样/截断εd 子锚 2026-10-24；+双峰第一峰锚 2026-10-26）', '实验曲线反演', 'experimental_fit_audit.mjs'],
  ['ui_jump_check 控制台分组导航（UI 重组回归）', '分组导航快检', 'ui_jump_check.mjs'],
  ['docs_consistency_check 文档数字一致性（GUARD↔宣称/动态SCHEDULE对拍/禁句/SEO三件哨兵/publish 同源+sync-publish/调色单例/徽章↔tag，CI 基线 313）', '文档一致性', 'docs_consistency_check.mjs'],
  ['run_all UI 回归（18 套件——+slicepv/radialgrad/region/card_smoke/expfit/meshcont/mobile/selector/server_edge/isograd法线/file冒烟/真实规模scale钉）', 'UI 回归', 'run_all.mjs'],
  // 【2026-11-12 纳管】方向 B1 专属门：驾驶舱壳/iframe 桥/规则兜底三层活性（selector/fix_check 均不锚 harness.html）
  ['harness_ui_check 双壳驾驶舱 UI 与桥冒烟（38 断言——外壳/工程壳/桥端到端写穿/规则兜底+逆设计选型与确定性指代+在线仿真/后处理/场景交付+LPBF/骨长入/声子/水平集自治流水线+DSH 三栏工作台+求解监控四级对标）', '驾驶舱 UI 冒烟', 'harness_ui_check.mjs'],
  // 【2026-09-10 纳管】两者均有「不在调度→静默红数天」事故史（schema_check frd 漂移漏检一天、
  // selftest list 14→18 断言红两天无人发现）——手动纪律已证失效，转正进调度
  ['agent_selftest CLI 自检（parseArgs/list/拒绝语义，56断言）', 'CLI 自检', '../agent/selftest.mjs'],
  ['schema_check 契约与可用域（106 断言实测/98 基线；2026-10-02 C1 后 frd/dg 行为翻转钉 +1）', 'Schema 契约', '../agent/schema_check.mjs'],
  // 【2026-09-12 纳管】M3 验收产出：拦截器（schema 校验/路径狱/畸形拒绝）离线自检，无外部依赖
  ['llm_provider_selftest M3 拦截器自检（69 断言/GUARD 69，离线；+嵌套必填/正文超时/备注双出口钉 2026-10-11）', 'LLM 拦截器自检', '../agent/llm_provider_selftest.mjs'],
  // 【2026-11-11 纳管】方向 A（CLI/Web 合流）：契约同源锁+E5/E11 浏览器红队复刻+Key 零泄漏
  ['agent_bridge_audit 方向A契约合流桥（同源锁/E5-E11 浏览器复刻/Key 零泄漏/规则路径钉+M4 修复循环真跑+水密门回流+双壳桥接线+pareto/scenario 工具面/会话确定性指代/ABAQUS 反演/多物理场/cae-daemon 安全与 BL-COMSOL-nTop-RVE 链，53 断言满配档；CI 无 trimesh/gmsh 环境 52 断言基线——J2*/K2* 降静态契约钉，webgpu_parity 先例）', 'Agent 合流桥审计', 'agent_bridge_audit.mjs'],
  ['guard_audit 元门（恒真高置信扫描+GUARD 基线账实对拍，2026-09-29 纳管）', '门禁元审计', 'guard_audit.mjs'],
  // 【2026-10-11 纳管】打磨计划批次 1A：strut 桁架族跨出口一致性（G1 尺度契约/G2 拓扑锚/
  // G3 分派哨兵/G4 脚本出口/G5 mesh-体素-RVE 矩阵；octet 非流形 fail-closed 契约钉）
  ['strut_exit_audit 桁架跨出口矩阵（28 断言/GUARD 24；cell=2π 契约+Octet 拓扑锚+独立参考对拍+mesh/体素/RVE/脚本一致性）', '桁架跨出口矩阵', 'strut_exit_audit.mjs'],
  // 【2026-10-11 纳管】批次 5 管线三链（成功/不可达/预算耗尽）+M4 闭环原 6 断言——
  // "不在调度→静默红"事故史纪律（selftest/schema_check/llm_provider 三先例）
  ['llm_driver_selftest M4 闭环+管线三链（10 断言，真实执行 ~2 分钟）', '驱动闭环+管线', '../agent/llm_driver_selftest.mjs'],
];

const JOBS = Math.max(1, Math.min(8, Number(process.env.CI_JOBS) || 4));

console.log(`${C.b}══════ TPMS 全量 CI 套件 ══════${C.rst} ${C.dim}${new Date().toLocaleString()} · 并发 ${JOBS}${C.rst}`);

const results = new Array(SCHEDULE.length);
try {
  let next = 0;
  const worker = async () => {
    while (true) {
      const i = next++;
      if (i >= SCHEDULE.length) break;
      const [name, label, script] = SCHEDULE[i];
      results[i] = [name, await runStep(label, script)];
    }
  };
  await Promise.all(Array.from({ length: JOBS }, worker));
} finally {
  sweepPorts([4814, 8125, 4855]); // 无论成败，回收可能的孤儿服务
}

const failed = results.filter(([, ok]) => !ok);
const pad = Math.max(...results.map(([n]) => n.length));
console.log(`
${C.b}╔══════════════════════════════════════╗${C.rst}
${C.b}║          测 试 结 果 汇 总           ║${C.rst}
${C.b}╠══════════════════════════════════════╣${C.rst}
${results.map(([n, ok]) => `${ok ? '║ ✓' : '║ ✗'} ${n.padEnd(pad)}${ok ? '' : '  ← FAILED'}`).join('\n')}
${C.b}╠══════════════════════════════════════╣${C.rst}
${failed.length === 0
    ? `${C.grn}║ 全部通过 · ${results.length}/${results.length} 门通过${C.rst}`
    : `${C.red}║ 失败 ${failed.length}/${results.length}${C.rst}\n${failed.map(([n]) => `${C.red}║   ✗ ${n}${C.rst}`).join('\n')}`}
${C.b}╚══════════════════════════════════════╝${C.rst}
`);
process.exit(failed.length ? 1 : 0);
