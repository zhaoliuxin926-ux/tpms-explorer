# Release Notes — v1.5.0（几何语义收口 + 几何与交付封顶 + FEA 标定适用域复核）

> 本文件为**发布时点快照**（含当轮门禁数/断言数，不得当现态引用）；现态以 `run_ci_suite.mjs` SCHEDULE 与 README 为准。
> **定稿**（2026-12-24）：版本号与本文随 `main` 的本地分阶段提交入树，**尚未推送**；推送、tag 与 GitHub Release 待授权（独立终验 2026-12-24 已过；功能别名 tag 属双轨体系，本版未打；上一版 v1.4.0 的 tag 已于 2026-12-23 打在 `33b0fd5`）。

> 2026-12-24 · 语义化 minor：水平集拓扑优化可在内置圆柱与外部 STL 容器内进行（容器掩码）；界面「弯曲半径 R (mm)」改按真毫米；CLI 物理尺度缺省告警。修复桁架焊接孤儿顶点导致的交付网格哈希不合格、外部容器壁面外凸、圆柱容器非流形短边；Comparison Lab 回填不再冻结主线程。新增 FEA 标定适用域的 k3 实测复核。

## 新能力（用户可见）

- **水平集容器掩码（R3-9）**：此前演化只在内建立方容器下进行，圆柱与外部 STL 容器一律拒绝。现在 `LevelSetParams.domainMask` 标记容器内的活跃域，容器外固定为空气（Φ ≡ −0.05）；固相分数 / 体积偏置 / 界面零均值只统计活跃域。内建立方 / 内置圆柱 / 外部 20 mm 盒壳三例「演化 10 步 → 应用到视口」在软件渲染下走通、无控制台错误（应用后 1609 / 1620 / 1832 顶点）。`levelset_optimizer_audit` 8 → 15 断言。
- **界面「弯曲半径 R (mm)」改按真毫米（R3-11）**：此前滑块数值实际按内部坐标原值使用，与标注不符。现在先把毫米换算到内部坐标域再映射；缺省 3 mm、范围 1–200 mm，界面 / 默认状态 / URL 参数钳制 / 兜底常量 / Python 与 MATLAB 导出脚本同源。`manifold_audit` 21 → 26 断言。
- **CLI 物理尺度缺省告警（D4）**：`mesh --container-mesh --cfd-polyMesh` 与 `slice --container-mesh` 未显式给 `--physical-scale` 时行为不变（仍按周期数口径），但在 stderr 输出单行告警并列出两种口径的域全宽；stdout 契约不变（`--json` 仍为纯 JSON）。

## 修复

- **桁架族交付包的网格哈希不合格（STRUT-1）**：焊接吞并的顶点不再被三角面引用却仍留在顶点表（清单 81,870 顶点 vs STL 重建 79,470），使 `check-delivery --zip` 判 `stl.mesh_hash` 不合格。导出新增孤儿顶点紧缩（两遍升序扫描、保持原顶点序），该判据由已知豁免改为硬断言。
- **外部容器壁面外凸（R3-2）**：容器外节点的场值原为常数 −1e-6，线性插值把等值面推到壁外第一层格点（20 mm 壳 +0.09～+0.44 mm）。改为保留到壁的有符号距离幅值，容器壁跨越边按容器 SDF 求零点；20 mm 立方壳每轴跨度误差实测 ≤ 0.03 mm（判据 ≤ 0.15 mm）。
- **内置圆柱容器的非流形短边（C1）**：非流形短边焊接受控扩展到内置 cylinder 容器（只焊使用次数 ≠ 2 且边长 ≤ 0.6·hStep 的亚格距短边）；圆柱水密解锁率 18.5% → 29.6%，流形网格不受影响。
- **Comparison Lab 回填冻结主线程**：读回 WebGL 画布前先暂停按需渲染并等 GPU 空闲（WebGL2 fence 非阻塞），再异步编码 PNG。主线程最长任务 Gyroid 24.8 s → 0.80 s、Diamond 30.1 s → 0.79 s、Octet 41.4 s → 5.74 s（软件渲染实测）。**软件渲染下回填到缩略图更新的总时长没有下降**（受 GPU 光栅化本身限制）；真实 GPU 未测。

## FEA 标定适用域复核（k3 单点，B2）

- **「适用域 k ≥ 2」不升级为实测收敛结论**：与 T4 EXPL 三点同口径的 gyroid k3（R20、p60、12 mm 盒）单点，E\* 266.9 MPa，较 k2 基线 253.2 MPa 高 **5.4%**（HISTORY 通道配对 +4.6%），超出出数前预注册的 3% 门槛；Rp0.2 +4.2%、平台应力 +5.8%、首峰 +5.4% 同向。Rp0.2 相对 T1 律的偏移在 k3 为 +14.0%（k2 为 +9.4%），落在预注册判带 [+7%, +11%] 之外——「偏移与周期数 k 无关」不成立。
- **证书运行**：无 DC 运行在 43.6% 应变处因单元翻转截断，按出数前追加的预注册规则，同网格仅加畸变控制重跑——到达 45.0%、E\* / Rp0.2 相对无 DC 版 +0.5% / −0.2%、畸变控制能量占比 2.5e-5%、ε 5–35% 段曲线逐点差 mean +0.07% / max 0.32%，证书成立，主门槛取无 DC 版数值。
- **解读边界**：周期数（2→3）与试样尺寸（8→12 mm）同时变化，本单点无法分离；k3 读数高于 k2 的方向与刚度侧周期均质化分析的预期相反，提示含惯性成分（未确认）；两次运行在密实化上翘段的顶/底反力平衡均为 WARN（lag 约 7–8% 峰值）。产品与文档里的「k≥2（暂定）」口径不变，k3 读数不并入标定。明细见 `docs/fea-calibration.md`「B2 k 收敛单点实跑」。

## 内部结构

- **`main.ts` 5,261 → 3,727 行**：水平集控制（`controllers/levelset-controller.ts`）、构建编排（`controllers/build-orchestrator.ts`）与分析工具卡（`controllers/analysis-cards-controller.ts`）三个受控抽出模块——纯搬迁 + 显式依赖注入，搬走的代码只做机械改写（共享状态加访问器前缀、依赖引用加 `host.` 前缀、相对 `import()` 说明符改层级），逆向还原后与原位逐字符相同；模块顶层无副作用，加载期执行顺序不变。
- **门禁随搬迁同步两处定位锚（断言内容不变）**：`manifold_audit` 的 `applyGeometry` 源码区间改以函数自身的闭合括号定界（其后的「Worker 回调」段已移入编排模块）；`parity_math` 的「main + controller 合集」并入 `build-orchestrator.ts`。
- **CI**：Linux 10 项交付与浏览器专项从 test 作业拆为并行作业 `linux-delivery-e2e`（主套件门数不变）；harness 流水线逐候选 verify 桥请求超时 60 s → 180 s。推送前收口（2026-12-24）再给该作业加一项 `analysis_cards_smoke`（独立步骤，不进 50 门 SCHEDULE），Linux 专项 10 → 11 项。
- **测试侧**：`scale_ui_e2e` U8 的 `stl.mesh_hash` 改硬断言；`mesh_audit` 新增 4 例圆柱水密用例；`check_delivery_test` 新增 E15（桁架族交付包）/ E16（圆柱容器交付包）；`strut_exit_audit` 新增 E2b；`compare-core.test.mjs` 新增缩略图解析器用例（平台单测 14 → 15）；`wizard_card_check` / `export_snapshot_e2e` / `build_binding_e2e` / `schema_check` 慢机加固。推送前收口（2026-12-24）：新增常驻脚本 `tpms/.verify/analysis_cards_smoke.mjs`——在部署产物上把 7 张分析卡各走一遍真实用户路径（14 断言：首建终态、七张卡的输出区读数 / 画布由空白变为有图、全程零 pageerror / console.error），防「tsc 合法、逐字符对拍也查不出」的接线类回归；`gcode_slicer_audit` 的 F5 / F5b 改以闭合的 20 mm 立方盒壳为基准（见「行为变更与已知边界」），球壳降为 F5c，断言 38 → 40。

## 行为变更与已知边界

- **旧分享链接的 `mfr` 数值**：界面「弯曲半径」改按毫米解释，此前保存的分享链接里的 `mfr` 数值原按内部坐标解释，现在按毫米解释——同一数值对应的实际弯曲半径发生变化。
- **外部球壳容器的裁剪网格不闭合（已知边界）**：二十面体球壳 + gyroid 的 `mesh --container-mesh` 在 R48–R128 各档都因非流形边（84–141）过不了水密门（退出码 3，不产出 STL），其发散体积随分辨率漂移，不能当体积真值。`gcode_slicer_audit` 此前拿它当参照、且不查 `mesh` 退出码，F5 / F5b 自 P1 起为红（R64 单点偏差 1.83% → 3.23%；P1 前的通过含巧合成分）。2026-12-24 起严格对拍（≤ 3%）只用闭合的 20 mm 立方盒壳——`mesh` 退出码 0、水密、包络 = 解析 8000 mm³ 是前置条件，R64 实测偏差 0.96%；球壳保留为 F5c，只对拍同模型体素计数体积（实测 1.17% ≤ 2%）。未回退 P1、未放宽阈值。残余边界：同一立方壳换一条面对角线也会出非流形边（成因未确认，未修），见 `agent_memory/bugs.md` A 节。
- **未覆盖**：外部容器下水平集求解器 fail-closed 的界面提示（仅 Node 侧审计覆盖）；自然语言助手走水平集的路径未接容器掩码；内置圆柱壁面 ≤ 1 体素的外凸未修。
- **真实 GPU 未测**；CI 作业 `linux-delivery-e2e`（含 2026-12-24 新增的分析卡冒烟步骤，共 11 项）尚未在远端实跑（本地分阶段提交，未推送）。

## 验证（发布时点快照 · 宿舍机 i5-11400H / 8 GB / Node 26.3.1 · Chrome 159 + Playwright 1.61.1）

- **类型与单测**：`tsc --noEmit` 0 错；编译器未使用 / 未公开诊断 0；平台单测 `node --test tests/*.test.mjs` 15 / 15。
- **受控抽出**：三个模块搬走的代码逆向机械改写后与原位逐字符相同（编排模块 540 行；分析卡模块 10 块 847 行）；`createBuildOrchestrator` / `bindAnalysisCardHost` / `bindLevelSetController` 三条接线均为 `main.ts` 顶层语句。
- **运行期对拍**：旧部署物与新构建的 7 张分析卡冒烟 A/B，24 个结果字段逐一相同（含 4 张 canvas 的像素哈希；P5 当时的一次性脚本，已收编为常驻脚本 `analysis_cards_smoke`，见下条）；水平集「演化 10 步 → 应用到视口」在内建立方 / 内置圆柱 / 外部容器三类下走通（应用后 1609 / 1620 / 1832 顶点），控制台零错误。
- **分析卡运行期冒烟（常驻，2026-12-24）**：`node tpms/.verify/analysis_cards_smoke.mjs` 对 `docs/platform` 实跑 14 / 14（约 125 s）；对注入同型缺陷的部署物副本（宿主对象缺 `loadExperimentalFit`）判红 12 / 2（读数区出失败文案、曲线仍空白），退出码 1。
- **50 门套件**（`CI_JOBS=2`，约 39 min，2026-12-24 推送前收口所在工作树整轮复跑）：50 / 50 通过，零超时击杀（上一轮 49 / 50 的唯一红项 `gcode_slicer_audit` F5 / F5b 已销账，该门现 40 PASS / 0 FAIL）。
- **Linux 专项 11 项**（`linux-delivery-e2e` 同序本机实跑）：前 10 项 10 / 10——`check_delivery_test` 80 / 0、`delivery_zip_e2e` 8 / 0、`scale_consistency_check` 84 / 0（QUICK）、`scale_ui_e2e` 11 / 0、`mesh_container_units_check` 17 / 0（QUICK）、`build_binding_e2e` 13 / 0、`export_snapshot_e2e` 14 / 0，另 `scenario_contract_check` / `wizard_card_check` / `delivery_consistency_check` 通过（约 20 min；跑在 12-24 推送前收口之前的工作树，其后平台源码与部署物未再改动）；第 11 项 `analysis_cards_smoke` 14 / 14（约 125 s）。
- **交付物**：`check_dist_parity` 38 files 一致；`docs/platform` 38 文件、零 map、主包唯一（`index-gE3M2wOu.js`）；`docs_consistency` 349 / 0；`guard_audit` 2 / 0；`schema_check` 122 / 0；游离 `.stl` = 0。
- **桌面**：`desktop:build:installer`（NSIS）与 `desktop:pack:zip` 成功；`desktop:smoke --unpacked` 16 PASS / 0 FAIL。
- **未验证**：真实 GPU；远端 CI（`linux-delivery-e2e` 11 项含新增步骤、Node 22 上的单测步骤）——本地分阶段提交，未推送。
