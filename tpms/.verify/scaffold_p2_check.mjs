/**
 * scaffold_p2_check.mjs — P2 专项单测（不进 50 门 SCHEDULE）
 * 1) computeMorphometryWithHistograms 直方图归一/分位/均值一致性
 * 2) 多曲线 CSV 解析与非法拒收
 */
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '../..');
const PLATFORM = path.join(REPO, 'tpms/tpms-platform');

// 经 core-loader 同款 rolldown 临时 bundle 加载 TS 内核
async function loadTs(modRel) {
  const { spawnSync } = await import('node:child_process');
  const { writeFileSync, existsSync, rmSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(path.join(tmpdir(), 'p2check-'));
  const entry = path.join(dir, 'entry.ts');
  const bundle = path.join(dir, 'bundle.mjs');
  const abs = path.join(PLATFORM, 'src', modRel);
  writeFileSync(entry, `export * from ${JSON.stringify(abs)};\n`, 'utf8');
  const cliJs = path.join(PLATFORM, 'node_modules', 'rolldown', 'bin', 'cli.mjs');
  const r = spawnSync(process.execPath, [cliJs, entry, '--format', 'esm', '--file', bundle], {
    shell: false,
    encoding: 'utf8',
    cwd: PLATFORM,
  });
  if (r.status !== 0) {
    throw new Error('rolldown 失败: ' + (r.stderr || r.stdout || ''));
  }
  const mod = await import(pathToFileURL(bundle).href);
  return { mod, cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* */ } } };
}

let pass = 0, fail = 0;
const ok = (n, cond, info = '') => {
  if (cond) { pass++; console.log('PASS', n, info); }
  else { fail++; console.log('FAIL', n, info); }
};

// ── 1. 形态学直方图 ─────────────────────────────────────
{
  const { mod: bm, cleanup } = await loadTs('physics/bone-morphometry.ts');
  // 均匀 Gyroid 体素（R=24）
  const R = 24;
  const binary = new Uint8Array(R * R * R);
  for (let z = 0; z < R; z++) {
    for (let y = 0; y < R; y++) {
      for (let x = 0; x < R; x++) {
        const v = Math.sin(x / R * Math.PI * 2) + Math.sin(y / R * Math.PI * 2) + Math.sin(z / R * Math.PI * 2);
        binary[x + y * R + z * R * R] = v > 0 ? 1 : 0;
      }
    }
  }
  const voxelMm = 0.1;
  const withH = bm.computeMorphometryWithHistograms({ binary, R, voxelMm }, 12);
  const base = bm.computeMorphometry({ binary, R, voxelMm });

  ok('morpho: computeMorphometry 返回值向后兼容', typeof base.tbThMm === 'number' && typeof base.bvTv === 'number');
  ok('morpho: poreDist.fractions Σ≈1',
    Math.abs(withH.poreDist.fractions.reduce((s, v) => s + v, 0) - 1) < 1e-6,
    `sum=${withH.poreDist.fractions.reduce((s, v) => s + v, 0)}`);
  ok('morpho: wallDist.fractions Σ≈1',
    Math.abs(withH.wallDist.fractions.reduce((s, v) => s + v, 0) - 1) < 1e-6);
  ok('morpho: pore P10≤P50≤P90',
    withH.poreDist.p10Mm <= withH.poreDist.p50Mm && withH.poreDist.p50Mm <= withH.poreDist.p90Mm,
    `${withH.poreDist.p10Mm}<=${withH.poreDist.p50Mm}<=${withH.poreDist.p90Mm}`);
  ok('morpho: wall P10≤P50≤P90',
    withH.wallDist.p10Mm <= withH.wallDist.p50Mm && withH.wallDist.p50Mm <= withH.wallDist.p90Mm);
  ok('morpho: 均值与 computeMorphometry 一致 Tb.Th',
    Math.abs(withH.tbThMm - base.tbThMm) < 1e-12 && Math.abs(withH.wallDist.meanMm - base.tbThMm) < 1e-9,
    `${withH.wallDist.meanMm} vs ${base.tbThMm}`);
  ok('morpho: 均值与 computeMorphometry 一致 Tb.Sp',
    Math.abs(withH.tbSpMm - base.tbSpMm) < 1e-12 && Math.abs(withH.poreDist.meanMm - base.tbSpMm) < 1e-9);
  ok('morpho: bins 长度=binCount', withH.poreDist.bins.length === 12 && withH.wallDist.bins.length === 12);

  // 空心立方（壳体）
  const Rc = 16;
  const shell = new Uint8Array(Rc * Rc * Rc);
  for (let z = 0; z < Rc; z++) {
    for (let y = 0; y < Rc; y++) {
      for (let x = 0; x < Rc; x++) {
        const edge = x < 2 || y < 2 || z < 2 || x >= Rc - 2 || y >= Rc - 2 || z >= Rc - 2;
        shell[x + y * Rc + z * Rc * Rc] = edge ? 1 : 0;
      }
    }
  }
  const shellH = bm.computeMorphometryWithHistograms({ binary: shell, R: Rc, voxelMm: 0.2 }, 8);
  ok('morpho: 空心立方 pore Σ≈1',
    Math.abs(shellH.poreDist.fractions.reduce((s, v) => s + v, 0) - 1) < 1e-6);
  ok('morpho: 空心立方 wall Σ≈1',
    Math.abs(shellH.wallDist.fractions.reduce((s, v) => s + v, 0) - 1) < 1e-6);
  cleanup();
}

// ── 2. 多曲线 CSV 解析 ──────────────────────────────────
{
  const { mod: fit, cleanup } = await loadTs('physics/experimental-fit.ts');
  // 合成 2 条压缩曲线：短 toe + 长线性弹性 + 屈服峰 + 平台 + 轻微致密化，ε 到 0.5
  function synth(name, e, rp, plateau) {
    const lines = ['strain,stress'];
    for (let i = 0; i <= 125; i++) {
      const x = i * 0.004;
      let y;
      if (x < 0.002) {
        y = 200 * x * x * 50; // toe 二次
      } else if (x < 0.012) {
        // 纯线性弹性（足够长的高质量窗）
        y = e * (x - 0.002) + 200 * 0.002 * 0.002 * 50;
      } else if (x < 0.016) {
        const t = (x - 0.012) / 0.004;
        const y0 = e * (0.012 - 0.002) + 200 * 0.002 * 0.002 * 50;
        y = y0 + (rp * 1.25 - y0) * t;
      } else if (x < 0.024) {
        const t = (x - 0.016) / 0.008;
        const yPeak = rp * 1.25;
        y = yPeak + (plateau - yPeak) * t;
      } else if (x < 0.35) {
        y = plateau * (1 + 0.15 * (x - 0.024));
      } else {
        y = plateau * (1 + 0.15 * (0.35 - 0.024)) * (1 + 6 * (x - 0.35) ** 2);
      }
      lines.push(`${x},${y}`);
    }
    return { name, text: lines.join('\n') };
  }
  const files = [
    synth('a.csv', 2000, 40, 30),
    synth('b.csv', 3000, 50, 45),
  ];
  // 与 controller 同源逻辑：fitExperimentalCurve 逐份
  const rows = [];
  const errors = [];
  for (const f of files) {
    try {
      const r = fit.fitExperimentalCurve({ text: f.text, inputType: 'strain-stress' });
      rows.push({ name: f.name, m: r.metrics });
    } catch (e) {
      errors.push({ name: f.name, error: String(e) });
    }
  }
  ok('multi: 合成双曲线解析成功', rows.length === 2 && errors.length === 0,
    `rows=${rows.length} errors=${JSON.stringify(errors)}`);
  ok('multi: E* 为正有限', rows.every((r) => Number.isFinite(r.m.elasticModulusE) && r.m.elasticModulusE > 0));
  ok('multi: σpl 为正有限', rows.every((r) => Number.isFinite(r.m.plateauStress) && r.m.plateauStress > 0));

  // 非法 CSV
  let rejected = false;
  try {
    fit.fitExperimentalCurve({ text: 'strain,stress\n1,2\n', inputType: 'strain-stress' });
  } catch {
    rejected = true;
  }
  ok('multi: 非法 CSV（点不足）拒收', rejected);
  let rejected2 = false;
  try {
    fit.fitExperimentalCurve({ text: 'not,a,curve\nfoo,bar,baz\n', inputType: 'strain-stress' });
  } catch {
    rejected2 = true;
  }
  ok('multi: 非数值 CSV 拒收', rejected2);
  cleanup();
}

// ── 3. escapeXml XSS 转义 ──────────────────────────────
{
  const { mod: sc, cleanup } = await loadTs('controllers/scaffold-sim-controller.ts');
  const evilName = '<img onerror=1>.csv';
  const row = {
    name: evilName,
    n: 10,
    eStar: 1, rp02: 1, plateau: 1, energyW: 1, densStrain: 0.4,
    metrics: /** @type {any} */ ({}),
    strain: Float64Array.from([0, 0.1, 0.2]),
    stress: Float64Array.from([0, 1, 2]),
  };
  const svg = sc.renderCompareSvg([row]);
  ok('xss: SVG 不含未转义 <img', !svg.includes('<img'), 'raw-tag');
  ok('xss: SVG 含转义 <img', svg.includes('&lt;img'), 'escaped-tag');
  ok('xss: 无裸 onerror=1>', !svg.includes('onerror=1>'), 'attr');
  cleanup();
}


// ── 4. serializeCliAdvancedFlags（v1.5-R1）────────────────
{
  const { mod: cf, cleanup } = await loadTs('core/cli-flags.ts');
  const base = {
    type: 'gyroid',
    endplateMm: 0,
    structureMode: 'solid_network',
    isoGrad: { enabled: false, hard: -0.12, soft: 0.12, band: 0.4 },
    hybrid: { enabled: false, typeB: 'diamond', blendFunction: 'linear', blendCenter: 0, blendWidth: 0.6, axis: 'x' },
    manifold: { kind: 'identity' },
    stress: { preset: 'none' },
    hierarchical: { enabled: false },
    neural: { enabled: false },
    customFormula: '',
  };
  // 1) 常规态
  const r0 = cf.serializeCliAdvancedFlags(/** @type {any} */ (base));
  ok('cli: 常规态 ok:true 且无 isoGrad/hybrid', r0.ok === true && r0.isoGrad === undefined && r0.hybrid === undefined);
  // 2) isoGrad 合法序列化
  const rI = cf.serializeCliAdvancedFlags(/** @type {any} */ ({ ...base, isoGrad: { enabled: true, hard: -0.12, soft: 0.12, band: 0.4 } }));
  ok('cli: isoGrad 序列化匹配 ISO_GRAD_RE', rI.ok === true && typeof rI.isoGrad === 'string' && cf.ISO_GRAD_RE.test(rI.isoGrad), JSON.stringify(rI));
  // 3) hybrid 合法序列化
  const rH = cf.serializeCliAdvancedFlags(/** @type {any} */ ({ ...base, hybrid: { enabled: true, typeB: 'diamond', blendFunction: 'sigmoid', blendCenter: 0.2, blendWidth: 0.5, axis: 'z' } }));
  ok('cli: hybrid 序列化匹配 HYBRID_RE', rH.ok === true && typeof rH.hybrid === 'string' && cf.HYBRID_RE.test(rH.hybrid), JSON.stringify(rH));
  // 4) fail-closed 组合
  const rE = cf.serializeCliAdvancedFlags(/** @type {any} */ ({ ...base, endplateMm: 2 }));
  ok('cli: endplateMm>0 拒', rE.ok === false);
  const rBoth = cf.serializeCliAdvancedFlags(/** @type {any} */ ({
    ...base,
    isoGrad: { enabled: true, hard: -0.1, soft: 0.1, band: 0.4 },
    hybrid: { enabled: true, typeB: 'diamond', blendFunction: 'linear', blendCenter: 0, blendWidth: 0.6, axis: 'x' },
  }));
  ok('cli: isoGrad+hybrid 互斥拒', rBoth.ok === false);
  const rShell = cf.serializeCliAdvancedFlags(/** @type {any} */ ({
    ...base,
    structureMode: 'shell',
    isoGrad: { enabled: true, hard: -0.1, soft: 0.1, band: 0.4 },
  }));
  ok('cli: isoGrad+shell 拒', rShell.ok === false);
  const rNeu = cf.serializeCliAdvancedFlags(/** @type {any} */ ({ ...base, neural: { enabled: true } }));
  ok('cli: neural.enabled 拒', rNeu.ok === false);
  const rCust = cf.serializeCliAdvancedFlags(/** @type {any} */ ({ ...base, type: 'custom' }));
  ok('cli: type=custom 拒', rCust.ok === false);
  // 5) 注入串
  ok('cli: ISO_GRAD_RE 拒注入 ; calc.exe', !cf.ISO_GRAD_RE.test('-0.1,0,0.1; calc.exe'));
  ok('cli: ISO_GRAD_RE 拒 --out', !cf.ISO_GRAD_RE.test('0.1 --out /etc'));
  ok('cli: HYBRID_RE 拒 diamond:eval:0', !cf.HYBRID_RE.test('diamond:eval:0'));
  ok('cli: HYBRID_RE 拒 shell 注入', !cf.HYBRID_RE.test('diamond:linear; rm -rf'));
  ok('cli: scaffoldNameSuffix grad', cf.scaffoldNameSuffix(/** @type {any} */ ({ ...base, isoGrad: { enabled: true } })) === '-grad');
  ok('cli: scaffoldNameSuffix hyb', cf.scaffoldNameSuffix(/** @type {any} */ ({ ...base, hybrid: { enabled: true, typeB: 'diamond' } })) === '-hyb-diamond');
  cleanup();
}


// ── 5. W2-2 PBC 锚点 + toolchain-probe 解析（2026-12-10）──
{
  const { mod: cb, cleanup: c1 } = await loadTs('core/calibrated-benchmarks.ts');
  ok('pbc: gyroid C/n', cb.PBC_POWER_LAWS.gyroid.C === 0.9057 && cb.PBC_POWER_LAWS.gyroid.n === 2.1328);
  ok('pbc: diamond C/n', cb.PBC_POWER_LAWS.diamond.C === 0.7137 && cb.PBC_POWER_LAWS.diamond.n === 1.9815);
  ok('pbc: k 系列 4 点', cb.PBC_FINITE_SIZE_K.length === 4
    && cb.PBC_FINITE_SIZE_K[0].ratioPct === 74.6
    && cb.PBC_FINITE_SIZE_K[3].ratioPct === 100.0);
  const g = cb.formatPbcBand('gyroid', 0.7, 3);
  ok('pbc: gyroid 格式化含幂律与 k 比', typeof g === 'string' && g.includes('0.9057') && g.includes('74.6%') && g.includes('fea-homog-pbc'));
  ok('pbc: schwarz 返回 null', cb.formatPbcBand('schwarz', 0.7, 3) === null);
  ok('pbc: formatCalibrationSummary 含 PBC 行', cb.formatCalibrationSummary('diamond', 0.65, 2).includes('PBC'));
  const g70 = cb.formatPbcBand('gyroid', 0.70, 2);
  ok('pbc: p70 含 rho=0.30', typeof g70 === 'string' && g70.includes('ρ=0.30'), g70 || '');
  ok('pbc: p70 Einf 含 0.069', typeof g70 === 'string' && g70.includes('0.069'), g70 || '');
  ok('pbc: p70 不含 rho=0.70 误当密度', typeof g70 === 'string' && !g70.includes('ρ=0.70'));
  ok('pbc: p70 不含 0.423 误值', typeof g70 === 'string' && !g70.includes('0.423'));
  c1();
}
{
  const { pathToFileURL, fileURLToPath } = await import('node:url');
  const { resolve, dirname } = await import('node:path');
  const here = dirname(fileURLToPath(import.meta.url));
  const probeHref = pathToFileURL(resolve(here, '../../desktop/toolchain-probe.mjs')).href;
  const {
    parseComsolVersionFromDir, detectComsol,
    extractAbaqusVersion, parseOpenfoamStdout,
  } = await import(probeHref);
  ok('probe: COMSOL62 -> 6.2', parseComsolVersionFromDir('COMSOL62') === 'COMSOL 6.2');
  ok('probe: COMSOL63 -> 6.3', parseComsolVersionFromDir('COMSOL63') === 'COMSOL 6.3');
  ok('probe: 非 COMSOL 目名返回 null', parseComsolVersionFromDir('NotComsol') === null);
  ok('probe: ABAQUS 多行提取 Abaqus 2025',
    extractAbaqusVersion('Abaqus JOB abaqus\nAbaqus 2025\nSite ID:') === 'Abaqus 2025');
  const abFallback = extractAbaqusVersion('some noise\nanother');
  ok('probe: ABAQUS 无匹配回落单行截断', abFallback === 'some noise' && abFallback.length <= 120);
  ok('probe: OpenFOAM stdout 提取路径',
    parseOpenfoamStdout('\0wsl noise\n/opt/openfoam13/bin/simpleFoam\n') === '/opt/openfoam13/bin/simpleFoam');
  ok('probe: OpenFOAM 空/噪音返回 null',
    parseOpenfoamStdout('') === null && parseOpenfoamStdout('wsl: noise only') === null);
  const cs = await detectComsol();
  ok('probe: detectComsol 单次调用返回 string|null', typeof cs === 'string' || cs === null, String(cs));
}
{
  // ── W3-A: 跨平台产物对拍 + cae-daemon 纯函数 ─────────────
  const { mkdtempSync, writeFileSync, mkdirSync, rmSync } = await import('node:fs');
  const os = await import('node:os');
  const { compareDistDirs } = await import(pathToFileURL(path.join(__dirname, 'check_dist_parity.mjs')).href);
  const { sanitizedEnv, parseWslProbeStdout, buildAbaqusP2Args } =
    await import(pathToFileURL(path.join(REPO, 'tpms/agent/cae-daemon.mjs')).href);

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'parity-'));
  try {
    const distD = path.join(tmp, 'dist');
    const depD = path.join(tmp, 'dep');
    mkdirSync(path.join(distD, 'assets'), { recursive: true });
    mkdirSync(path.join(depD, 'assets'), { recursive: true });

    writeFileSync(path.join(distD, 'index.html'), '<html>\n<body>ok</body>\n</html>\n');
    writeFileSync(path.join(depD, 'index.html'), '<html>\n<body>ok</body>\n</html>\n');
    writeFileSync(path.join(distD, 'assets', 'app.js'), 'export const a = 1;\n');
    writeFileSync(path.join(depD, 'assets', 'app.js'), 'export const a = 1;\n');
    const same = compareDistDirs(distD, depD);
    ok('parity: 一致通过', same.ok === true && same.checkedCount === 2 && same.diffs.length === 0);

    writeFileSync(path.join(depD, 'index.html'), '<html>\r\n<body>ok</body>\r\n</html>\r\n');
    const crlf = compareDistDirs(distD, depD);
    ok('parity: CRLF vs LF 归一通过', crlf.ok === true && crlf.diffs.length === 0);

    writeFileSync(path.join(distD, 'assets', 'app.js.map'), '{"version":3}\n');
    writeFileSync(path.join(depD, 'assets', 'app.js.map'), '{"version":9,"different":true}\n');
    const mapIgnored = compareDistDirs(distD, depD);
    ok('parity: 忽略 .map 通过', mapIgnored.ok === true && mapIgnored.checkedCount === 2);
    rmSync(path.join(distD, 'assets', 'app.js.map'));
    rmSync(path.join(depD, 'assets', 'app.js.map'));

    writeFileSync(path.join(distD, 'extra.css'), 'body{}\n');
    const missing = compareDistDirs(distD, depD);
    ok('parity: 缺文件失败', missing.ok === false && missing.diffs.some((d) => d.type === 'missing-in-deployed' && d.file === 'extra.css'));
    rmSync(path.join(distD, 'extra.css'));

    writeFileSync(path.join(depD, 'assets', 'app.js'), 'export const a = 2;\n');
    const contentDiff = compareDistDirs(distD, depD);
    ok('parity: 内容变更失败', contentDiff.ok === false && contentDiff.diffs.some((d) => d.type === 'content' && d.file === 'assets/app.js'));
    writeFileSync(path.join(depD, 'assets', 'app.js'), 'export const a = 1;\n');

    writeFileSync(path.join(distD, 'page.html'), '</script>\n\n');
    writeFileSync(path.join(depD, 'page.html'), '</script>\r\r\n\r\n');
    const crArt = compareDistDirs(distD, depD);
    ok('parity: 孤立 CR 伪影归一通过', crArt.ok === true);

    writeFileSync(path.join(depD, 'page.html'), '</script>\n\n\n');
    const trueNl = compareDistDirs(distD, depD);
    ok('parity: 额外真换行仍判失败', trueNl.ok === false && trueNl.diffs.some((d) => d.type === 'content' && d.file === 'page.html'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  const se = sanitizedEnv({ PATH: 'p', HOME: 'h', KEEP_ME: 'k', OPENAI_API_KEY: 'a', MY_SECRET: 'b', AUTH_TOKEN: 'c', BYO_KEY: 'd' });
  ok('cae: sanitizedEnv 剥密钥留常规键',
    se.PATH === 'p' && se.HOME === 'h' && se.KEEP_ME === 'k'
    && !('OPENAI_API_KEY' in se) && !('MY_SECRET' in se) && !('AUTH_TOKEN' in se) && !('BYO_KEY' in se));

  const wsl = parseWslProbeStdout('OF13_OK\0\nwsl proxy noise');
  ok('cae: parseWslProbeStdout 含\\0+OF13 无 gmsh 行', wsl.ofReady === true && wsl.gmshWslLine === null);

  const le = buildAbaqusP2Args('sim', 'm.inp', 0.05).join(' ');
  ok('cae: buildAbaqus LE 仅 --strain', le.includes('--strain 0.05') && !le.includes('--plastic') && !le.includes('--explicit'));

  const std = buildAbaqusP2Args('sim', 'm.inp', 0.15).join(' ');
  ok('cae: buildAbaqus Standard 组合', std.includes('--plastic') && std.includes('--nlgeom') && std.includes('--contact-stab') && !std.includes('--explicit'));

  const expl = buildAbaqusP2Args('sim', 'm.inp', 0.45).join(' ');
  ok('cae: buildAbaqus Explicit 5ms+friction 0.3',
    expl.includes('--friction 0.3') && expl.includes('--explicit 5') && expl.includes('--mass-dt 2e-7') && !expl.includes('--contact-stab'));

  const explDc = buildAbaqusP2Args('sim', 'm.inp', 0.45, { distortionControl: true }).join(' ');
  ok('cae: buildAbaqus +distortionControl', explDc.includes('--distortion-control') && explDc.includes('--explicit 5'));
}

console.log(`\nSCAFFOLD-P2-CHECK: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
