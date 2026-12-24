# TPMS Explorer 项目全貌总结（v1.5.0）

> 生成：2026-08-29 ｜ 最近刷新：2026-12-24（v1.5.0：几何语义收口 + 交付封顶 + FEA 标定适用域复核 + 源码结构拆分已入表；v1.0.x 起产品号纪元重置，功能引入仍记「原型期 vN」）｜ **50 道 CI 门禁三平台全绿 · 1000+ 断言** ｜ 曲面族 **26**（24 TPMS + 2 桁架） ｜ Agent 路线 **M0-M5 全线打通**
> 本文是全仓库文件内容的归纳整理：结构、模块、门禁、文档、版本史与已知边界。逐版本明细见 docs/releases/RELEASE_NOTES_v*.md（19 份）。

---

## 一、项目定位

交互式**三重周期极小曲面（TPMS）**参数探索与多物理场数字孪生平台。教学版 8 类经典曲面
（Gyroid / Diamond / Schwarz P / Neovius / I-WP / F-RD / Lidinoid / Split-P）实时重建；
工程版扩至 **26 族**（24 TPMS 隐函数 + strut 双族 BCC/Octet 桁架；+Octo / Karcher / Fischer-Koch S·Y·C(S)·C(Y) / G′ / D′ / Double P·D·G / Complementary D，
公式逐字转录自 MiniSurf 官方源码并四方同源）。覆盖「设计 → 仿真 → 打印 → 验证 → Agentic 闭环」全链路。
个人独立开源项目，面向初学者与科研复现。MIT，零后端零遥测，运行时唯一依赖 Three.js。

## 二、仓库顶层结构

```
（仓库根 = GitHub Pages 源）
├── README.md / README_EN.md   ← 项目总览 + 特性矩阵 + 文件导航（双语）
├── BENCHMARKS.md              ← 公开几何基准（26 族可产性/水密/孔隙率偏差，一条命令复跑）
├── docs/                      ← 主交付（Pages）
│   ├── index.html             ← 落地页（特性卡片 + 应用场景 + 展示图）
│   ├── app.html               ← 单文件教学版（双击即开，8 经典族，无构建）
│   ├── platform/              ← 工程版构建产物（Vite dist 同步，Pages 部署目标）
│   ├── WORKFLOW_GUIDE.md      ← 实战指南（37 章（TOC））
│   ├── releases/              ← RELEASE_NOTES_v*.md ×20（版本发布说明档案）
│   ├── paper/                 ← SoftwareX 投稿包（main.tex + PDF + 导览 + Cover Letter + 清单）
│   ├── PROJECT_SUMMARY.md     ← 本文件
│   └── shots/ + vendor/       ← 展示截图 / Three.js 本地包
├── tpms/                      ← 工程工作区
│   ├── tpms-platform/         ← 平台源码（TS + Vite + Three.js，零运行时依赖）
│   │   └── src/{core,geometry,physics,export,measure,worker}/ + main.ts + index.html
│   ├── .verify/               ← 39 道行为审计门 + run_ci_suite 调度器 + run_all UI 回归（18 套件）+ slicepv 冒烟
│   ├── agent/                 ← Agent CLI（六命令 + NL 工具调用 + 闭环驱动器 + 三 Provider + 五件自检）
│   └── prototypes/            ← MATLAB 原型（归档）
├── sim/                       ← 高保真仿真管线（Python 隐式场 → Gmsh C3D10 / nTop → ABAQUS .inp & OpenFOAM v13 CFD + csv_archive/）
├── collab/                    ← 多 Agent 协作黑板（审计/辩论/裁定留痕）
├── agent_memory/              ← 跨设备交接文档（progress / context / machine-facts / bugs，随仓库跟踪）
├── plans/                     ← 分批实施计划与调研沉淀
└── .github/workflows/         ← CI（三平台矩阵）
```

## 三、源码架构（src/ ≈ 16,800+ 行）

### 入口与状态
| 文件 | 职责 |
|---|---|
| main.ts | 全部 UI 接线、重建调度（三级 LOD）、颜色管线、导出/仿真面板、💬 AI 助手 |
| harness.html + harness-main.ts | 双壳 Agent 驾驶舱 + DSH 三栏 CAE 工作台（轨迹流 / 3D 画布 / 四级保真度对标） |
| core/iframe-bridge.ts + core/harness-cae-dsh.ts | 驾驶舱壳↔工程壳同源桥（请求-回执配对 + 60s 重活滑动窗 cap）与 DSH 面板逻辑 |
| state.ts / types.ts / url-params.ts | 状态机 + URL 全量分享恢复 + Undo/Redo |
| three-setup.ts | Three.js 场景/相机/后处理 |
| ui-helpers.ts | 公式栏/术语/侧栏渲染 |

### core/ —— 数学与语义层
| 文件 | 职责 |
|---|---|
| tpms-functions.ts | **26 族**（24 TPMS 隐函数 + 2 桁架 SDF）（弧度域，权重版）——唯一几何真源 |
| equation-parser.ts | 零依赖 AST 沙箱（无 eval）+ Dual Number AD 梯度/Hessian + NumPy/MATLAB 代码生成 |
| hybrid-functions.ts | 双曲面 Sigmoid/线性融合场（波前物理域 + 度规坐标双域） |
| gradient-functions.ts / hierarchical-functions.ts / stress-driven-field.ts | Z 向梯度 / 分形分级 / von Mises 应力引导（各向异性 warp + 壳致密化） |
| manifold-mapping.ts | 圆柱/环面/双曲/度规非欧映射（det J>0） |
| neural-implicit-field.ts + weights.ts | 🆕v7.0 SIREN 隐式场（精确 2π 周期 + 5 专家蒸馏 + 8 维 Walsh 锚点潜在空间） |
| levelset-optimizer.ts | 🆕v7.0 水平集拓扑优化（H-J Godunov + 双目标敏感度 + exact EDT 再初始化） |
| nl-agent.ts | 自然语言 CAD 代理（中英双语意图解析 + 钳制 + 结构化日志） |
| units.ts | cellSize↔mm 比例尺单一来源 |
| porosity-solver.ts | A2 exact 孔隙率（解析 MC 求根 + 记忆化）——UI/CLI/导出同源 |

### geometry/ —— 重建与场
| 文件 | 职责 |
|---|---|
| mesh-container.ts | 🆕v9.0 C5 任意流形 STL 容器（解析+焊接+加权穿越扫描线+桶最近点 SDF） |
| surface-nets.ts | 构造性水密网格（边穿越键提取 + Taubin + 解析 Newton 投影 + 孔隙率二分/exact；**hybridFn 创建点应力包装 2026-09-12**） |
| webgpu-evaluator.ts + shaders/ | GPU 场求值（指令 IR 双后端），CPU 无感回退（应力开启强制 CPU） |
| periodic-surface.ts | 周期单胞提取 + PBC 配对（3×3×3 拼接水密） |
| ct-reconstruction.ts / dicom-tiff-parser.ts | Micro-CT DICOM/TIFF 导入 + Otsu + 精确 3D EDT 偏差热力图 |
| curvature.ts / vertex-coloring.ts | 曲率标量 + Cool-Warm 顶点色 |

### physics/ —— 多物理场求解器
| 文件 | 职责 |
|---|---|
| gpu-plasticity-solver.ts (+ WGSL 内核) | v6.0 全拉格朗日 StVK+J2 径向返回体素 FEM |
| digital-twin-compression.ts | v6.0 数字孪生压溃：主应变失效 + 渐进单元生死 + Gibson-Ashby 对比 |
| navier-stokes-solver.ts | v6.0 Stokes-Uzawa 微流体（collocated 中心差分） |
| lpbf-thermo-mechanical.ts | v6.0 LPBF 高斯体热源瞬态热传导 + 残余应力/翘曲/工艺窗口 |
| yield-surface.ts | 🆕v7.0 多轴屈服包络（Hill-48/Tsai-Wu/Gurson/DP 统一射线距离） |
| phononic-bandgap.ts | 🆕v7.0 Bloch-Floquet 点阵动力学 + deflate-Lanczos + 长波标定 |
| tissue-growth.ts | 🆕v7.0 氧准稳态 + 低氧门控增殖 + 矿化（28 天组织长入） |
| experimental-fit.ts | 🆕v9.0 ISO 13314 试验曲线标定反演（Toe 补偿/高斜率带回归/Rp0.2/平台应力/εd/Wv/DT-GA 标定比） |
| micro-fea-solver.ts / lbm-permeability.ts | 波动场均质化（J-PCG）/ FD-Darcy SOR 渗透率 |
| homogenization.ts / inverse-design.ts / impact-energy.ts / ml-surrogate.ts | VRH 界+方向模量 / NM+LM 逆向 / SEA+模态 / MLP+Pareto |
| gibson-ashby.ts / tortuosity.ts / permeability.ts 等 | 经验模型族（Kozeny-Carman 已修量纲混用）/ 26 连通 Dijkstra 迂曲 |
| bone-morphometry.ts | BV/TV、Tb.Th/Sp/N、SMI 骨计量 |

### export/ —— 工业格式族
STL（二进制/多实体，构造性全局定向）· GLB（顶点色）· 3MF（mm 原生+端板元数据）· VTK/VTI ·
Abaqus INP（C3D8+PBC 节点集+载荷步）· OpenFOAM polyMesh 五件套（CFD 四区块）·
G-code 切片（Marlin/Klipper/Bambu）· 验证套件 ZIP（Abaqus/simpleFoam 自动跑批脚本）·
Python/MATLAB 重建脚本（与平台逐点对齐）· BibTeX/JSON sidecar。

### measure/ + worker/
游标卡尺 · 三维边界条件拾取器（法向角区域生长→INP/FOAM 注入）· SVG 剖面 ·
包围盒标注；Web Worker 承载重建（Transferable 零拷贝）。

## 四、Agent 层（tpms/agent/，M0-M5 全线 + M3→M4 桥接 + 双端合流）

| 组件 | 职责 |
|---|---|
| tpms.mjs | 十子命令 list/estimate/mesh/verify/solve/scenario/slice/overhang/cfd-post/pareto（JSON 输出；exact 孔隙率求解器 Diamond R96 0.13pp） |
| tools.schema.json | **六工具**注册面（+tpms_design_verify 闭环入口+tpms_pareto 逆设计推荐），枚举/数值域/路径狱与 CLI 逐项对拍 |
| schema-core.mjs / session-core.mjs | CLI/Web 双端共享单源核心（零 Node/DOM 依赖）：逐槽位校验拦截、Per-Prompt 算力预算、会话双语义锁与确定性指代绑定 |
| llm-provider.mjs | 四 Provider（OpenAI 兼容 / Anthropic 兼容 / Ollama / Mock）+ validateToolCalls 拦截器（逐槽位校验，越界拒绝） |
| llm-agent.mjs | 自然语言 → LLM tool calling → 拦截器 → CLI 确定性执行（退出码 0/2/3/4） |
| tpms-driver.mjs | M4 闭环：propose→verify→有界修复菜单→确定性应用→重跑；不可达结构化宣告 |
| cae-daemon.mjs | 本地 CAE 求解桥（`127.0.0.1:4830`，支持 preprocess-bl / openfoam-cfd / abaqus-fea / comsol-cfd / pipeline 五类 job） |
| 验收 | 真实模型 43 条中英回归（**glm-5.3-flash 双轮 43/43×2（n=2，勿称确定性）**；历史 2026-10-01 37 条口径：5.3 与 5.3-flash 双档多轮 n=2 各 37/37）；Mock 闭环自检 6/6 + 真实 2/2 |
| 自检（CI 纳管） | agent_selftest 61 + schema_check 113（GUARD 98） + llm_provider_selftest 104（GUARD 104） + strut_exit_audit 28（GUARD 24） + llm_driver_selftest 20 + agent_bridge_audit 53（CI 基线 52） + harness_ui_check 38 |

铁律：LLM 只填 schema 界定槽位；一切数值由拦截器钳制或拒绝；执行与验收全部确定性代码。

### 2026-11 Phase 2-5 全链与 FEA/CFD 双标定线收官

- **双壳驾驶舱与 DSH 三栏 CAE 工作台**：`harness.html` + `iframe-bridge.ts` 实现驾驶舱壳↔工程壳同源写穿与 60s 重活滑动窗 cap；`harness-cae-dsh.ts` + `cae-daemon.mjs` 打通四级保真度对标矩阵（T1 解析幂律 / T2 浏览器 / T3 WSL OF13 / T4 ABAQUS 静态实算）。
- **FEA 标定线收官**（[docs/fea-calibration.md](fea-calibration.md)）：network 双族 STL 实测口径幂律（gyroid $E^*/E_s=0.9914\bar{\rho}^{2.2028}$ / diamond $0.7871\bar{\rho}^{2.0709}$）；T4 ABAQUS 静态盲测验证 $E_{\text{eff}}=138.29\text{ MPa}$（vs T1 偏差 $-1.07\%$，实测 $\bar{\rho}$ 口径 $<0.3\%$）；35 份标定 ODB 曲线提取归档 `sim/csv_archive/`。
- **CFD 渗透率标定线收官**（[docs/cfd-calibration.md](cfd-calibration.md) · [docs/cfd-k-curve.csv](cfd-k-curve.csv)）：WSL OpenFOAM v13 通透池压差驱动四点幂律 $K_{\text{cell}}=0.461\varepsilon^{3.17}$，$k_2$ 四点入口效应统一修正因子 $0.9594$（$K_{\text{true}}=0.442\varepsilon^{3.17}$），$k_3$ 实测验证，$k_\infty$ 三点渐近外推 $K_\infty=0.1342\text{ mm}^2$，STL 实测 $S_v$ 重算 Kozeny 常数（$9.6\to 13.5$）。

### v9.1.0 增量（2026-09-13~15 · 十五战 · 封板后功能演进）

- **直接层切三部曲**：扫描线区间法核心（对拍 mesh 发散体积 0.4-1.2%）→ 容器裁剪（cylinder 解析/C5 SDF 区间）→ CLI 工业格式（hatch 保真 ≤0.1%）→ 前端预览画布（run_all 第 7 套件）
- **可打印性审计**：`overhang` 命令（悬垂角面积统计 + Fibonacci 球确定性摆盘寻优）；六试样实测 TPMS 近各向同性=摆盘收益仅 ±1pp
- **CFD 交付链**：`--cfd-polyMesh` 直出可运行 OpenFOAM case（SIMPLE 字典 + dP/WSS 预埋 + mm 单位制自洽）+ `cfd-post`（Forchheimer 两点分离 K_int=2.34e-9 m² 实测落文献带 + WSS 促矿化窗口诊断）；WSL foamRun 真跑闭环五迭代定案（GAMG 六面体死锁→PCG 等）
- **radial-grad 径向梯度构型**：度规逆映射（arctanh 径向+有理轴向+壁厚补偿阈值场）+ **Marching Tetrahedra 提取器**（不光滑场免疫；4-cut 环排序/corner 正则化/尺度无关退化判据三定案）——K∈[1,3] 五档全水密 STL 产出，平台进入双提取器格局（surface-nets 光滑场 + MT 不光滑场）
- **模型线五档验收 + Anthropic 通道**：glm-5.3 满血与 5.3-flash 双档多轮 n=2 全 37/37（AnthropicCompatProvider=Coding Plan 订阅直抵，四 Provider 体系）；provider 超时三处对称 170s+env；对抗指令全档零透传；M4 修复决策双路径真实首验（拒产域宣告/拼写最小修补） |
- **诚实边界**：CFD 字典口径经真跑验证但几何为结构化六面体（绝对值须网格敏感性披露）；MT 管线退化判据=尺度无关口径（相切带等边微楔片为真实离散几何，manifold_audit 2026-09-11 先例）；radial-grad clip 边界半格内移（尺寸损 1/R）

### v9.2.0 增量（2026-09-15~16 · bugs.md 清欠轮 + 寿极对抗审查 v3 ）

- **曲面库 20→24 族**（C2 第六批：Slotted P/F/Q*/W，出自 jwf23 方程数据集 CC BY 4.0；四方同源 13 文件；parity 314/webgpu 119 基线）
- **radial-grad UI 卡**（MT 预览 R48 + HD STL 导出 R96 内置水密门；守卫七连与 CLI 同义；与 CLI 逐位同源实证）
- **figure 配图 HD 锁**（提取 ensureExportGradeGeometry 共享函数）
- **MATLAB 真机验证**（R2025a 无头三支路 3/3；抓出并修复非欧分支 isonormals 必炸；buildMatlabScript 可测试化）
- **corner-air/fourPatch 端面语义/空 patch startFace** 修复（polyMesh CFD 口径三件；含二阶缺陷）
- **寿极对抗审查 v3**（4 红队 0C+10M+20m 全修：UI 互斥守卫/tb 量化/GPU 对拍漏列/披露漂移 13+/论文 bibitem ×2）
- **bugs.md 清欠零挂账**（七件套真修 + 13 条定案披露，历史 368 行归档）

### v1.4.0 增量（2026-11-17~12-21 · 产品做减法 + 桌面壳 + 工程交付一致性）

- **产品做减法与桌面壳**：三级信息架构 + 3 分钟场景向导（M1）；Electron 桌面壳 + 一源双端 runtime-adapter（M3）；零依赖独立打包与双分发包（v1.4-P1 / v1.5-R2）；仿生骨支架科研闭环（v1.4-P2，总控手册见 [docs/OWNER_PLAYBOOK.md](OWNER_PLAYBOOK.md)）；CLI isoGrad / hybrid 透传 + fail-closed（v1.5-R1）。
- **工程交付一致性三轮**：`tpms/agent/check-delivery.mjs` 离线验收工具（`--report` / `--zip`）；显式尺寸下交付指标一致性（固相分数取统一绕向后体积 ÷ 包络）；外部 STL 容器导出尺度修正（mm/wc = d/π，单一入口 `resolveMmPerWc`）+ 重建绑定 `BuildBinding` + 正式导出快照 `formalSnapshot` + 读数有效性标签；CLI `--physical-scale periods|container`。
- **新增门禁**（登记在 `ci.yml` Linux 专项步骤，不进 SCHEDULE）：`scale_consistency_check` / `scale_ui_e2e` / `mesh_container_units_check`（49 项）/ `build_binding_e2e`（13 例）/ `export_snapshot_e2e`（14 例）/ `check_delivery_test`（78 项）/ `delivery_zip_e2e`（8 例）。

### v1.5.0 增量（2026-12-23~24 · 几何语义收口 + 几何与交付封顶 + FEA 标定适用域复核）

- **几何与交付封顶**：桁架焊接后的孤儿顶点紧缩（`check-delivery --zip` 的 `stl.mesh_hash` 由已知豁免改为硬断言）；外部容器壁面外凸根治（容器外节点保留到壁的有符号距离幅值 + 容器 SDF 求零点，20 mm 壳每轴跨度误差 ≤ 0.03 mm）；圆柱容器非流形短边焊接（水密解锁率 18.5% → 29.6%）。
- **几何语义收口**：水平集容器掩码 `LevelSetParams.domainMask`（内建立方 / 圆柱与外部 STL 容器内可演化并应用，`levelset_optimizer_audit` 8 → 15 断言）；界面「弯曲半径 R (mm)」改按真毫米（缺省 3 mm、范围 1–200 mm，`manifold_audit` 21 → 26 断言；Python / MATLAB 导出脚本 R0 = radius(mm) × K2R）；CLI `--container-mesh` 未给 `--physical-scale` 时 stderr 单行告警。
- **性能与 CI**：Comparison Lab 回填改为异步抓图（`withRendersHeld` + WebGL2 fence），主线程最长任务 Gyroid 24.8 s → 0.80 s、Diamond 30.1 s → 0.79 s、Octet 41.4 s → 5.74 s（软件渲染实测；总时长未下降，真实 GPU 未测）；Linux 10 项交付与浏览器专项拆为并行作业 `linux-delivery-e2e`（推送前收口再加 7 张分析卡运行期冒烟 `analysis_cards_smoke`，共 11 项）；harness 流水线 verify 桥请求超时 60 s → 180 s；慢机加固（`wizard_card_check` / `export_snapshot_e2e` / `build_binding_e2e` / `schema_check`）；`gcode_slicer_audit` 的外部容器严格对拍改以闭合的 20 mm 立方盒壳为基准（球壳网格不闭合，降为体素计数口径对拍）。
- **源码结构**：`main.ts` 5,261 → 3,727 行——`controllers/levelset-controller.ts`（248 行）、`controllers/build-orchestrator.ts`（650 行）、`controllers/analysis-cards-controller.ts`（910 行）三个受控抽出模块，纯搬迁 + 显式依赖注入；门禁随搬迁同步两处定位锚（断言内容不变）。
- **FEA 标定适用域复核（研究侧，工位机实跑）**：gyroid k3（R20 / p60 / 12 mm 盒）与 T4 EXPL 三点同口径的单点实跑，按出数前预注册的规则判读——E\* 较 k2 基线高 5.4%，未过 3% 门槛，「适用域 k ≥ 2」维持暂定、不升级；Rp0.2 相对 T1 律的偏移 +14.0%（k2 +9.4%）。数据留工位机 `sim/out`（不入库）；详见 `docs/fea-calibration.md`「B2 k 收敛单点实跑」。

## 五、门禁体系（50 项，run_ci_suite.mjs 调度，三平台矩阵）

入口：`cd tpms/tpms-platform && npm run test:all`（本机 6-10 分钟）。构成 = 39 道行为审计（含 experimental_fit 实验曲线反演 + conformal_fill 保形填充）
（rolldown 打包 TS 源实跑，无 mock 数学）+ ui_jump_check 快检 + docs_consistency_check（349 断言，GUARD 313）+ run_all（18 套 UI 回归）+ harness_ui_check（38 断言双壳驾驶舱 E2E）+
agent_selftest / schema_check / llm_provider_selftest / agent_bridge_audit / llm_driver_selftest 五项 Agent 门 + guard_audit 元门 + strut_exit_audit 桁架跨出口矩阵门。每门带 pass 下限守卫
（断言被中和/跳过不得绿灯）。大断言门：parity_math 337 · redteam_matrix 100 ·
custom_equation 73 · periodic_rve 92 · cae_mesh 67（INP 历史输出 + CFD case 模板 + Forchheimer + radial-grad/MT 球锚）· webgpu_parity 119 基线+真GPU ×2（万点对拍 0.00e+0）·
schema_check 113（GUARD 98，含 README 门数防漂移守卫）；gcode 32（直接层切 F1-F6 + 可打印性审计 F7 十断言：球面积极分解析锚/方向语义钉/摆盘寻优）；conformal 30（C5 SDF+体积对拍+四 patch polyMesh）。全 50 项清单见 `tpms/.verify/run_ci_suite.mjs` 或 README 特性矩阵。

## 六、文档体系

- **README.md / README_EN.md**：定位 + 文件导航 + 特性矩阵（50 门徽章 1000+）+ LEARNING_PATH 入口
- **WORKFLOW_GUIDE.md**：37 章（TOC）实战指南（几何→分形/逆向→FEA/DICOM/G-code→弹塑性/孪生→v7 生成式五件套）
- **docs/releases/RELEASE_NOTES_v*.md**：20 份版本发布说明
- **BENCHMARKS.md**：26 族 × R{48,96} 可产性/偏差/耗时公开矩阵（复跑约 10-20 分钟，确定性）
- **paper/**：SoftwareX 投稿包（已对齐 v8.0；pdflatex 0 错误）
- **agent_memory/**：context / progress / bugs 三件套 + archive

## 七、版本史

| 版本 | 主题 | 门禁 |
|---|---|---|
| v1-v2.4 | 8 曲面沙盘 + 水密网格 v2 + 端板 + 3MF | 3→12 |
| v3.0 | WebGPU 管线 + 应力迹线 + 分形分级 + 体网格直通 + GPU 同源门 | 16 |
| v4.0 | 逆向设计 + CT 偏差 + SEA/模态 + 庞加莱 + 验证链 | 21 |
| v5.0 | Micro-FEA/FD-Darcy + BC 拾取 + DICOM 骨计量 + G-code + ML Pareto + 论文 | 26 |
| v6.0 | 弹塑性大变形 + 压溃孪生 + 微流体 + LPBF + NL 代理 | 31 |
| v7.0 | SIREN 隐式场 + 屈服包络 + 声子能带 + 组织长入 + 水平集拓扑优化 | 38 |
| v8.0 | 曲面 14→20 + Agent M0-M5 全线（真实模型 34/34）+ K-C 量纲修复 + fcks 池溢出根治 + R128 标定 + 98MB 历史清洗 | **42** |

> 表止于原型期 v8.0；v9.0–v9.2 与 v1.0.x 增量见 docs/releases/RELEASE_NOTES_*.md。

## 八、诚实边界（完整 16 条定案见 `docs/HONESTY_BOUNDARIES.md`）

1. 微观 FEA 剪切口径已于 2026-10-26 修复真收敛（C44=0.120 ≤ Voigt 上界 φμ=0.185），残余真实边界为结构化体素网格的一阶离散误差与 KUBC 代表性；
2. LBM D3Q19 降级 FD-Darcy（bounce-back 动量吸收不稳定，三版重构未解）；
3. DT/GA 平台应力标定比 ≈1.7-2.0（体素 FEM 偏刚），守稳定带而非裸 ±10%；
4. WASM 加速档降级 TS 热循环（wabt.js/V8 编码分歧，实验件保留）；
5. LPBF 热-力解耦（固有应力法），熔池对流/辐射未建模；
6. 薄壁自触族可用域 fail-closed（frd/fks/fky/gprime-k6/lidinoid 高孔隙等，实测 nm 钉进 schema）；
7. cylinder+diamond 深水区全分辨率拒产且非单调不收敛（独立机制，fail-closed 正确）；
8. k=6 非标定域；ML 代理为演示精度；G-code 单壁轮廓 + 体积偏差 ≤10%（修正后）；
9. GPU wall-time 目标需真机 WebGPU 实测（headless 无 WebGPU）；
10. 纯静态隐式体素 FEM 塑性坍塌段收敛边界定理（2026-11-05 定案，见 [HONESTY_BOUNDARIES.md](HONESTY_BOUNDARIES.md) #18）：ε≈5–7.5% 为无阻尼纯静态隐式物理范式边界，生产口径 0→5% 稳定覆盖 $E^*/\sigma_{0.2}$ 提取窗口。

## 九、常用命令

```bash
cd tpms/tpms-platform
npm run dev          # 开发
npm run build        # 构建（dist → docs/platform 同步，勿入库 sourcemap）
npm run test:all     # 50 门 CI（本机约 6-10 分钟）

# Agent CLI
node tpms/agent/tpms.mjs mesh --type gyroid --porosity 0.65 --resolution 96 --json
node tpms/agent/llm-agent.mjs --provider openai "设计一个孔隙率 75% 的 Gyroid 骨支架并验证到通过"  # 需 TPMS_LLM_API_KEY
node tpms/agent/tpms-driver.mjs --design 方案.json --provider mock   # 离线闭环（TPMS_ALLOW_MOCK_EXEC=1 时经 llm-agent）
node tpms/agent/benchmarks.mjs --md BENCHMARKS.md                    # 公开基准复跑（~10-20 分钟）
```
