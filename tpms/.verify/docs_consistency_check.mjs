/**
 * docs_consistency_check.mjs —— 文档数字一致性门禁（静态哨兵，秒级）
 *
 * 防「过期数字/口径漂移」类事故（2026-09-23 对抗审查实锤：Diamond 0.26pp、
 * 3.4× 倍率、徽章 stale、位级一致、37/37 无 n=1 等）。纯文本对拍，不跑几何。
 *
 * 运行：node tpms/.verify/docs_consistency_check.mjs   （仓库根）
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');

let pass = 0, fail = 0;
const failures = [];
const ok = (name) => { pass++; console.log('  ✓', name); };
const bad = (name, info = '') => { fail++; failures.push(name + (info ? ' — ' + info : '')); console.log('  ✗', name, info); };

const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

// ── 1. GUARD 基线 ↔ 文档宣称 ──
console.log('\n[A] GUARD 基线 ↔ 文档宣称');
{
  const parity = read('tpms/.verify/parity_math.mjs');
  const selftest = read('tpms/agent/selftest.mjs');
  const llmp = read('tpms/agent/llm_provider_selftest.mjs');
  const schema = read('tpms/agent/schema_check.mjs');
  const inv = read('tpms/.verify/inverse_design_audit.mjs');

  const guardOf = (src, n) => new RegExp(`\\bpass(?:Count)?\\s*<\\s*${n}\\b`).test(src);
  guardOf(parity, 337) ? ok('parity_math GUARD 337') : bad('parity_math GUARD 337');
  guardOf(selftest, 61) ? ok('selftest GUARD 61') : bad('selftest GUARD 61');
  guardOf(llmp, 104) ? ok('llm_provider GUARD 104') : bad('llm_provider GUARD 104');
  guardOf(schema, 98) ? ok('schema_check GUARD 98（实测可 >）') : bad('schema_check GUARD 98');
  guardOf(inv, 27) ? ok('inverse_design GUARD 27') : bad('inverse_design GUARD 27');

  const readme = read('README.md');
  const readmeEn = read('README_EN.md');
  // 门数唯一权威 = run_ci_suite SCHEDULE 三元组行数（2026-10-02 审查 M7：44→45→46
  // 三次"数字进文档"漂移的机制根因=文本断言不解析调度真值——动态对拍后增减门自动跟随）
  const sched = read('tpms/.verify/run_ci_suite.mjs');
  const gateN = (sched.match(/^\s*\['/gm) || []).length;
  gateN >= 40 ? ok(`SCHEDULE 调度 ${gateN} 门（≥40 卫生下限）`) : bad('SCHEDULE 门数异常', String(gateN));
  (readme + readmeEn).includes(`${gateN}`) && new RegExp(`${gateN}/${gateN}|${gateN} 道|${gateN} gates`, 'i').test(readme + readmeEn)
    ? ok(`README 双语宣称 ${gateN} 门（对拍 SCHEDULE）`) : bad(`README 宣称 ${gateN} 门`, '与 SCHEDULE 不一致');
  const tpmsReadme = read('tpms/README.md');
  const projSum = read('docs/PROJECT_SUMMARY.md');
  const projInv = read('docs/PROJECT_INVENTORY.md');
  new RegExp(`${gateN}\\s*(门|道|gates)|${gateN}/${gateN}`).test(tpmsReadme)
    && projSum.includes(`门禁体系（${gateN} 项`)
    && projInv.includes(`${gateN} 门`)
    ? ok('tpms/README + PROJECT_SUMMARY/INVENTORY 门数对拍 SCHEDULE')
    : bad('tpms/README 或总览文档门数漂移', `期望 ${gateN}`);
  const ip = read('docs/career/interview-pack.md');
  new RegExp(`${gateN} 道 CI 门禁`).test(ip)
    ? ok('interview-pack 门数对拍 SCHEDULE') : bad('interview-pack 门数漂移', `期望 ${gateN} 道`);
  readme.includes('337') ? ok('README 引用 parity 337') : bad('README 引用 parity 337');
  readme.includes('inverse_design_audit 27') ? ok('README 反演 27 断言') : bad('README 反演 27 断言');
}

// ── 2. 发布物禁止出现的过期/夸大口径 ──
console.log('\n[B] 过期/夸大口径扫描（发布物）');
{
  const targets = [
    'README.md',
    'README_EN.md',
    'docs/blog/2026-09-16-44-gates.md',
    'docs/blog/2026-09-17-agent-architecture.md',
    'docs/blog/publish/2026-09-16-44-gates.md',
    'docs/blog/publish/2026-09-17-agent-architecture.md',
    'docs/career/interview-pack.md',
    'docs/WORKFLOW_GUIDE.md',
    'docs/PROJECT_INVENTORY.md',
    'docs/PROJECT_SUMMARY.md',
    'docs/LEARNING_PATH.md',
    'BENCHMARKS.md',
    'tpms/README.md',
    'docs/paper/MANUSCRIPT.md',
    'docs/paper/COVER_LETTER.md',
    'docs/paper/latex/main.tex',
  ];
  // job_narrative 在 gitignored 记忆区，存在则一并扫（面试材料不许漂）
  const optional = ['agent_memory/job_narrative.md'];
  const banned = [
    [/位级一致|逐位一致/, '「位级/逐位一致」夸大（实为容差对拍）'],
    [/56[^\n]{0,40}3\.4×/, '56→15ms 误写 3.4×（应为 ≈3.7×）'],
    [/Diamond R96 偏差 0\.26|0\.26\s*pp\s*@\s*R96|0\.26pp@R96|R96 0\.26pp|reaching 0\.26\s*pp|0\.26\s*pp\s*\(Diamond/, 'Diamond R96 0.26pp（实测 0.13pp）'],
    [/Diamond[^\n]{0,30}65\s*%?\s*target|65\s*%?\s*target[^\n]{0,20}Diamond/, 'Diamond 目标孔隙率 65%（BENCHMARKS 口径 60%）'],
    [/五层架构|链路分五层|五层信任/, '五层 vs M0–M5 六项矛盾'],
    [/打穿六次/, '「六次」应为「两轮六例」'],
    [/selftest\.mjs[^\n]{0,40}49\s*断言|#\s*CLI 自检：49\s*断言|106\/49\/33/, 'selftest 断言数 49（GUARD 已钉 50）'],
    [/~3(?:50|53)KB\s*gzip|首屏[^\n]{0,10}35\dKB/, '首屏 35xKB gzip（分包后 ~283KB：three 182+主包 101）'],
    // 2026-10-02 审查第 4 次门数漂移 + 单数字旧口径禁句（此前只禁 106/49/33 组合形态，
    // 单独出现的 45 道/35 断言/10 套/1.3MB/三十六章 全部漏网——本轮清扫后加钉）；
    // schema_check 现值 113（2026-11-02 无参实测；历史 10-02 时 106 → 108 → 逐批 +1 →
    // 10-05 第四十八批 interview-pack 写实测新值 108 被「禁 108」旧哨兵误抓，实证哨兵未随
    // 断言集变化连带——翻转后禁旧值 106，只钉「括号宣称」窄形态（如「106 断言（GUARD…」/
    // '106 assertions ('）：已发布博客时点快照「# 106 断言：」冒号形态合法豁免）
    [/45 道|45 门|45\/45|45 gates|45-gate|45 CI gates/, '门数旧值 45（现 46，对拍 SCHEDULE）'],
    [/106 assertions?\s*\(|106-assertion\s/, 'schema 断言旧值英文形态 106（现 108）'],
    [/拦截器[^\n]{0,12}35 断言|35 断言[^\n]{0,8}拦截|自检[:：]?\s*35 断言/, '拦截器断言旧值 35（现 40）'],
    [/106 断言[（(]/, 'schema_check 断言旧值 106（现 108）'],
    [/10 套 UI 回归|run_all[^\n]{0,8}10 套/, 'UI 回归旧值 10 套（现 18）'],
    [/three\.bundle\.js[^\n]{0,12}1\.3MB|1\.3MB[^\n]{0,10}three/, 'three.bundle 体积旧值 1.3MB（实测 ≈0.53MB）'],
    [/三十六章|36 chapters/, 'WORKFLOW_GUIDE 章数旧值 36（现 37）'],
    // 2026-10-03 第十批：README 60 秒自证段自描述数字漂移（197/GUARD 180 实为 313/313——
    // 讽刺点：教访客跑文档一致性门的命令行自己数字是错的；钉范围外漂移又一例）
    [/docs_consistency[^\n]{0,24}197|19[78]\s*断言[^\n]{0,6}README↔代码|197\s*assertions?|guard\s*180|GUARD\s*180/, 'docs_consistency 断言旧值 197/下限 180（现基线 349；2026-11-01 整理后 job_narrative 随 agent_memory 入库，本机=CI 同口径）'],
  ];
  const scanList = targets.concat(optional.filter((rel) => existsSync(path.join(ROOT, rel))));
  for (const rel of scanList) {
    if (!existsSync(path.join(ROOT, rel))) { bad('文件存在 ' + rel); continue; }
    const src = read(rel);
    for (const [re, why] of banned) {
      re.test(src) ? bad(rel + ' 含禁句', why) : ok(rel + ' 无「' + why.slice(0, 12) + '…」');
    }
  }
  // 2026-10-03 第十批正向钉：README 60 秒自证段的自描述数字与干净 clone 实测值强绑定
  // （禁句只防旧值回潮；正向钉防断言集变化时 README 忘同步——本门加断言必连带 README 双语。
  // 口径：349=干净 clone 稳态（2026-11-01 全仓整理轮实测；job_narrative.md 随 agent_memory/ 入库
  // 后本机=CI 同口径；旧 331/348 因 gitignored 扫描差与断言集增长过期）；GUARD 下限仍 313（下限只防坍塌））
  {
    const rdCn = read('README.md'); const rdEn = read('README_EN.md');
    /349 断言/.test(rdCn) ? ok('README 自证段 docs 断言数=349（干净 clone 稳态同步）') : bad('README 自证段缺「349 断言」（本门断言集变化须连带 README 双语+此钉）');
    /349 assertions/.test(rdEn) ? ok('README_EN 自证段 docs 断言数=349') : bad('README_EN 自证段缺「349 assertions」（本门断言集变化须连带）');
    /332 断言（README/.test(rdCn) || /332 assertions/.test(rdEn) ? bad('README 自证段残留旧值 332', '干净 clone 实测 349（2026-11-01）') : ok('README 双语无 332 旧值残留');
  }
  // 37/37 必须带 n=1 或 single/best-of 限定（防统计→确定）
  for (const rel of scanList) {
    const src = read(rel);
    const hits = src.match(/37\/37/g) || [];
    if (hits.length === 0) { ok(rel + ' 无裸 37/37'); continue; }
    // 样本量限定：n=1/单轮 或 多轮 n≥2 均可（2026-09-27：LIVE 已是多轮 37/37，勿称确定性）
    // geq 变体：论文 LaTeX 写 n$\geq$2（pdflatex 不收 Unicode ≥）
    // 逐出现点判定（红队 I P3-10：文件级放行会放过同文件其他裸 37/37）
    const scopeOk = /(n=1|n≥2|n\$\\geq\$\s?2|单轮|多轮|multi[- ]round|single|best[- ]of|一次全绿|勿称确定|×2)/i;
    let allScoped = true;
    for (const m of src.matchAll(/37\/37/g)) {
      const ctx = src.slice(Math.max(0, m.index - 80), m.index + 90);
      if (!scopeOk.test(ctx)) { allScoped = false; break; }
    }
    allScoped ? ok(rel + ' 37/37 带样本量限定（逐点）') : bad(rel + ' 37/37 无 n=1/单轮限定');
  }
}

// ── 3. publish 粘贴版 ↔ 正式版同源 ──
console.log('\n[C] publish 粘贴版同源');
{
  const stripLinks = (s) => s.replace(/\]\((https?:\/\/[^)]+|[^)]+\.md)\)/g, '](URL)');
  const pairs = [
    ['docs/blog/2026-09-16-44-gates.md', 'docs/blog/publish/2026-09-16-44-gates.md'],
    ['docs/blog/2026-09-17-agent-architecture.md', 'docs/blog/publish/2026-09-17-agent-architecture.md'],
  ];
  for (const [a, b] of pairs) {
    const A = stripLinks(read(a)), B = stripLinks(read(b));
    A === B ? ok(path.basename(a) + ' 正式/粘贴内容同源') : bad(path.basename(a) + ' 正式/粘贴内容漂移', '（忽略链接形态后不等）');
  }
  // 链接绝对化与正式版→粘贴版变换同源（与 sync-publish.mjs 对拍，防「改正式版忘粘贴版」）
  try {
    execSync('node tpms/agent/sync-publish.mjs --check', { cwd: ROOT, encoding: 'utf8', stdio: 'pipe', timeout: 30_000 });
    ok('sync-publish --check 粘贴版未漂移');
  } catch (e) {
    bad('sync-publish --check 失败', String(e.stdout || e.message).slice(0, 120));
  }
}

// ── 3b. 工程版调色预设单例（防 8 连插重复块回归）──
console.log('\n[C2] 调色预设结构');
{
  const html = read('tpms/tpms-platform/index.html');
  const cssBlocks = (html.match(/:root\[data-palette="teach"\]/g) || []).length;
  cssBlocks === 1 ? ok('teach 调色 CSS 块恰好 1 份') : bad('teach 调色 CSS 块重复/缺失', `count=${cssBlocks}`);
  html.includes('data-palette-set="engine"') && html.includes('data-palette-set="teach"')
    ? ok('顶栏 engine/teach 切换按钮在位') : bad('调色切换按钮缺失');

  // 导出中心 G-code 入口在位（引擎+门禁已就绪，UI 面）
  // M2 后 handleExport 主体在 export-controller.ts，断言扫 main+controller 合集
  const srcMain = read('tpms/tpms-platform/src/main.ts')
    + read('tpms/tpms-platform/src/controllers/export-controller.ts');
  html.includes('data-export="gcode"') && srcMain.includes("case 'gcode'") && srcMain.includes('compileGcode')
    ? ok('G-code 导出入口接线（menu + handleExport）')
    : bad('G-code 导出入口缺失', 'menu 或 main.ts case 未接');
  html.includes('id="gcode-preset"') && srcMain.includes('gcode-layer') && srcMain.includes('gOpts.layerHeightMm')
    ? ok('G-code 工艺参数可调（preset/层高/线宽/温度）')
    : bad('G-code 工艺参数未接线');

  // 教学版禁止原生 alert（toast 对齐工程版）
  const appHtml = read('docs/app.html');
  /alert\(/.test(appHtml)
    ? bad('教学版仍有 alert()', '应改 flashToast')
    : ok('教学版无 alert（flashToast）');
  appHtml.includes('flashToast') && appHtml.includes('.toast')
    ? ok('教学版 toast 契约在位') : bad('教学版 toast 缺失');

  // 索引池上界须为 18·R³ 算法硬上界（2026-09-27 红队矩阵五连溢出实锤；防回退 6×N³ 经验值；
  // 2026-09-29 绝对帽提 9M→18M，哨兵同步——cdd k10 R116 实测需求 9,000,003 曾距旧帽差 3）
  const snSrc = read('tpms/tpms-platform/src/geometry/surface-nets.ts');
  /ensureIndices\(\s*Math\.min\(\s*18_000_000\s*,\s*R\s*\*\s*R\s*\*\s*R\s*\*\s*18\s*\)/.test(snSrc)
    ? ok('索引池上界 18·R³（算法硬上界；绝对帽 18M）')
    : bad('索引池上界回退', '期望 ensureIndices(min(18M, R*R*R*18))');

  // RELEASE_NOTES 一律带「发布时点快照」边界（防当轮门禁数被读成现态）
  const rnFiles = readdirSync(path.join(ROOT, 'docs/releases')).filter((f) => f.startsWith('RELEASE_NOTES'));
  const rnMissing = rnFiles.filter((f) => !read('docs/releases/' + f).includes('发布时点快照'));
  const sumHasRn = read('docs/PROJECT_SUMMARY.md').includes(`${rnFiles.length} 份`);
  const invHasRn = read('docs/PROJECT_INVENTORY.md').includes(`×${rnFiles.length}`);
  rnMissing.length === 0 && sumHasRn && invHasRn
    ? ok(`RELEASE_NOTES 快照边界全覆盖且总览份数同步（${rnFiles.length} 份）`)
    : bad('RELEASE_NOTES 缺快照边界或总览份数漂移', rnMissing.join(',') || `期望 ${rnFiles.length} 份`);

  // 版本纪元：产品自称 v1.0.x；用户可见功能标签须带「原型期」
  const expHeaders = [
    'tpms/tpms-platform/src/main.ts',
    'tpms/tpms-platform/src/export/bibtex-sidecar.ts',
    'tpms/tpms-platform/src/export/gcode-slicer.ts',
    'tpms/tpms-platform/src/export/abaqus-inp-exporter.ts',
    'tpms/tpms-platform/src/export/verification-suite.ts',
  ].map((f) => read(f)).join('\n');
  /Explorer v(?:0|2|3|4|5|6|7|8|9)\./.test(expHeaders)
    ? bad('导出物仍自称 v0/v2–v9', '应 v1.3.0')
    : ok('导出物产品号 v1.x（当前 v1.3.0）');
  /Explorer v1\.\d+\./.test(expHeaders) ? ok('导出物含 v1.x 版本头') : bad('导出物缺 v1.x 版本头');
  const landing = read('docs/index.html');
  /style="color:#[0-9a-f]+">v[0-9]+\.[0-9]</.test(landing)
    ? bad('落地页裸版本 chip', '须带「原型期」')
    : ok('落地页版本 chip 均带原型期');
  /v7\.0\.0|v9\.2\.0-24families/.test(read('docs/LEARNING_PATH.md') + read('docs/PROJECT_SUMMARY.md') + read('docs/WORKFLOW_GUIDE.md'))
    ? bad('文档自称旧产品版本', '应 v1.0.x')
    : ok('学习路径/总纲/工作流自称 v1.0.x');

  // 三主线交付物在位（含诚实边界表双源零漂移 + 总览条数同步）
  for (const rel of ['docs/QUICKSTART.md', 'CONTRIBUTING.md', 'docs/HONESTY_BOUNDARIES.md', 'docs/regression-matrix.md', 'docs/LAB_ONE_PAGER.md', 'docs/PROJECT_INVENTORY.md', 'docs/LIT_BAND_CARD.md', 'docs/YOUR_10_MIN.md', 'docs/VIRTUAL_CALIBRATION.md']) {
    if (rel === 'docs/HONESTY_BOUNDARIES.md') {
      try {
        execSync('node tpms/agent/gen-boundary-table.mjs --check', { cwd: ROOT, encoding: 'utf8', stdio: 'pipe', timeout: 10_000 });
        const hb = read(rel);
        const bCount = (hb.match(/^\| \d+ \|/gm) || []).length;
        const bSynced = read('README.md').includes(`${bCount} 条定案诚实边界`)
          && read('docs/PROJECT_SUMMARY.md').includes(`完整 ${bCount} 条定案`)
          && read('docs/PROJECT_INVENTORY.md').includes(`（${bCount} 条`);
        bSynced ? ok(`交付物 ${rel}（双源零漂移 + 三处总览 ${bCount} 条同步）`) : bad(`${rel} 条数在总览文档漂移`, `期望 ${bCount} 条`);
      } catch (e) {
        bad('gen-boundary-table --check 失败', String(e.stderr || e.message).slice(0, 80));
      }
    } else {
      existsSync(path.join(ROOT, rel)) ? ok('交付物 ' + rel) : bad('缺交付物 ' + rel);
    }
  }

  // 红队修复哨兵
  const qs = read('docs/QUICKSTART.md');
  qs.includes('--provider zhipu')
    ? bad('QUICKSTART 仍写 --provider zhipu')
    : ok('QUICKSTART provider 口径');
  const spec = read('tpms/agent/export-specimens.mjs');
  spec.includes("type: 'fcky'") && !spec.includes("type: 'fks'")
    ? ok('试样 S5/S6 = fcky') : bad('试样族 fcky 不一致');
  const fit = read('tpms/agent/fit-batch.mjs');
  fit.includes('fit-report.mock.md') && fit.includes('ISO')
    ? ok('fit-batch mock 隔离+诚实标注') : bad('fit-batch 假 ISO/mock 覆盖');
  // WORKFLOW 阶段标签须带「原型期」
  const wf = read('docs/WORKFLOW_GUIDE.md');
  /🆕 v[0-9]/.test(wf)
    ? bad('WORKFLOW 裸阶段版本号', '应 🆕 原型期 vN')
    : ok('WORKFLOW 阶段标签统一');
  const spec2 = read('tpms/agent/export-specimens.mjs');
  spec2.includes('outAbs') && spec2.includes('TIMEOUT_MS') && spec2.includes("type: 'fcky'")
    ? ok('export-specimens 路径钳制+超时+fcky')
    : bad('export-specimens 未硬化');
  // 文献带偏差卡可复跑且默认带内
  try {
    execSync('node tpms/agent/lit-band-card.mjs', { cwd: ROOT, encoding: 'utf8', stdio: 'pipe', timeout: 15_000 });
    ok('lit-band-card 默认带内');
  } catch (e) {
    bad('lit-band-card 失败', String(e.stdout || e.message).slice(0, 80));
  }

  // 空态/错误文案标点：失败后半角冒号 / 用户可见 "..." 省略号
  const uiSrc = read('tpms/tpms-platform/src/main.ts') + appHtml;
  /失败: /.test(uiSrc)
    ? bad('UI 文案半角冒号「失败: 」', '应全角「失败：」')
    : ok('UI 失败文案冒号统一');
  /初始化中\.\.\.|准备中\.\.\.|正在下载\.\.\./.test(uiSrc + html)
    ? bad('UI 省略号仍为 ...', '应 …')
    : ok('UI 省略号统一为 …');

  // 部署产物卫生：禁 sourcemap 外泄、禁旧 hash 主包残留（2026-09-23 实锤 index-Nm2 孤儿）
  const assetsDir = path.join(ROOT, 'docs/platform/assets');
  const assets = existsSync(assetsDir) ? readdirSync(assetsDir) : [];
  const maps = assets.filter((f) => f.endsWith('.map'));
  maps.length === 0 ? ok('docs/platform 无 .map 外泄') : bad('docs/platform 残留 sourcemap', maps.join(','));
  const entryJs = assets.filter((f) => /^index-.*\.js$/.test(f));
  entryJs.length === 1 ? ok('docs/platform 主包唯一 index-*.js') : bad('docs/platform 主包残留/缺失', entryJs.join(','));
  const deployed = read('docs/platform/index.html');
  const ref = deployed.match(/assets\/(index-[^"]+\.js)/);
  ref && entryJs[0] === ref[1]
    ? ok('index.html 引用主包与 assets 一致')
    : bad('index.html 主包引用漂移', ref ? ref[1] : '未找到');
}

// ── 4. 版本徽章 ↔ 最新 tag ──
console.log('\n[D] 版本徽章 ↔ 最新 tag');
{
  // 双轨版本体系（2026-10-06 v1.1.0 起）：产品号 tag（v1.x，徽章口径）与功能引入 tag
  // （vN.x-name）并行——断言只对产品号 tag（git describe 会取到功能 tag，如
  // v9.3.0-strut-pareto，与徽章 v1.1.0 恒不等 → 单轨断言在双轨下必假红）
  let tag = 'v1.0.3';
  try {
    const v1tags = execSync('git tag -l "v1.*" --sort=-creatordate', { cwd: ROOT, encoding: 'utf8' })
      .split('\n').map((s) => s.trim()).filter(Boolean);
    if (v1tags.length) tag = v1tags[0];
  } catch { /* 无 git 时用默认 */ }
  const readme = read('README.md');
  readme.includes(`release-${tag}`) || readme.includes(tag)
    ? ok('README 徽章/正文含最新产品号 tag ' + tag)
    : bad('README 徽章未对齐最新产品号 tag', `期望 ${tag}`);
}

// ── 5b. SEO 三件哨兵（2026-10-02 审查 H1：robots/sitemap/canonical/og 此前零门禁，
// 删光也 46 门全绿——"搜索与社交收录基建"不能是无回归防护的纯宣称）──
console.log('\n[E] SEO 三件哨兵');
{
  const PAGE = 'https://zhaoliuxin926-ux.github.io/tpms-explorer';
  const robots = read('docs/robots.txt');
  /allow:\s*\//i.test(robots) && /sitemap:/i.test(robots)
    ? ok('robots.txt Allow + sitemap 声明在位') : bad('robots.txt 缺 Allow/sitemap');
  robots.includes(PAGE + '/sitemap.xml')
    ? ok('robots sitemap 指向 Pages 域') : bad('robots sitemap 域漂移');

  const sm = read('docs/sitemap.xml');
  const locs = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
  locs.length >= 3 ? ok(`sitemap ${locs.length} 入口（≥3）`) : bad('sitemap 入口不足', String(locs.length));
  const locToFile = (u) => {
    if (!u.startsWith(PAGE + '/')) return null;
    const p = u.slice(PAGE.length + 1);
    if (p === '' || p.endsWith('/')) return path.join(ROOT, 'docs', p, 'index.html');
    return path.join(ROOT, 'docs', p);
  };
  let allLive = true;
  for (const u of locs) {
    const f = locToFile(u);
    if (!f || !existsSync(f)) { allLive = false; bad('sitemap URL 无对应文件', u); }
  }
  if (allLive) ok('sitemap URL ↔ docs/ 文件一一对应');

  for (const [rel, tail] of [['docs/index.html', '/'], ['docs/app.html', '/app.html'], ['docs/platform/index.html', '/platform/']]) {
    const h = read(rel);
    h.includes(`rel="canonical" href="${PAGE}${tail}"`) || h.includes(`rel='canonical' href='${PAGE}${tail}'`) || new RegExp(`rel="canonical"\\s+href="${PAGE}${tail.replace(/\//g, '\\/')}"`).test(h)
      ? ok(`${rel} canonical 指向自身`) : bad(`${rel} canonical 缺失/漂移`, `期望 ${PAGE}${tail}`);
  }

  const landing = read('docs/index.html');
  const og = landing.match(/property="og:image"\s+content="([^"]+)"/) || landing.match(/content="([^"]+)"\s+property="og:image"/);
  og && /^https:\/\//.test(og[1])
    ? ok('og:image 绝对 URL（og 规范）') : bad('og:image 缺失或相对 URL');
  if (og) {
    const assetRel = og[1].startsWith(PAGE + '/') ? og[1].slice(PAGE.length + 1) : null;
    !assetRel || existsSync(path.join(ROOT, 'docs', assetRel))
      ? ok('og:image 资源存在于 docs/') : bad('og:image 资源缺失', og[1]);
  }
  /name="description"\s+content="[^"]{20,}"/.test(landing) || /content="[^"]{20,}"\s+name="description"/.test(landing)
    ? ok('落地页 meta description 在位（≥20 字符）') : bad('meta description 缺失/过短');
}

console.log(`\nDOCS-CONSISTENCY ${pass} PASS / ${fail} FAIL`);
// pass 下限守卫（2026-09-27 对抗审查批：论文/targets/禁句+池上界/快照边界扩面后钉 180，防断言集体跳过；实测 197）
// ── 5. 文档链接完整性（2026-09-30 第 16 轮断链教训加钉：5 断链修复后必须有哨兵防复发）──
{
  const broken = [];
  const mdFiles = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name === '.git' || e.name === 'archive') continue;
      const p2 = path.join(dir, e.name);
      if (e.isDirectory()) walk(p2);
      else if (e.name.endsWith('.md') && !p2.includes(path.join('agent_memory', 'archive'))) mdFiles.push(p2);
    }
  };
  walk(ROOT);
  for (const f of mdFiles) {
    const base = path.dirname(f);
    const s = readFileSync(f, 'utf8');
    for (const m of s.matchAll(/\]\((?!https?:\/\/|#|mailto:)([^)#\s]+)\)/g)) {
      const t = path.resolve(base, m[1].trim());
      if (!existsSync(t)) broken.push(`${path.relative(ROOT, f)} -> ${m[1]}`);
    }
  }
  broken.length === 0
    ? ok(`md 相对链接零断链（扫 ${mdFiles.length} 文件）`)
    : bad('md 断链', broken.slice(0, 5).join(' | '));
}

// pass 下限守卫：基线=CI 环境实测 313（2026-10-02 钉，防断言面坍塌的下限而非现值；
// 2026-11-01 整理后 job_narrative 随 agent_memory 入库，本机=CI 同口径实测 349——349>313 下限语义不变）
if (pass < 313) { console.error(`GUARD FAIL: 断言执行数 ${pass} < 基线 313`); process.exit(1); }
if (fail > 0) {
  console.log('失败项:');
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
