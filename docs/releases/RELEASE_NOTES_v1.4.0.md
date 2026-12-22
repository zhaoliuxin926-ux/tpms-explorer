# Release Notes — v1.4.0（工程交付一致性 + 在线体验四件套 + 产品做减法 + 桌面壳）

> 本文件为**发布时点快照**（含当轮门禁数/断言数，不得当现态引用）；现态以 `run_ci_suite.mjs` SCHEDULE 与 README 为准。
> **定稿**（2026-12-22）：版本号与本文已随 `main` 入树；tag 与 GitHub Release 发布时另定（功能别名 tag 属双轨体系，上一版 v1.3.0 对应 v9.5.0）。

> 2026-12-22 · 语义化 minor：新增工程版在线体验四件套（60 秒导览 / 多构型对比 / 内置 T4 实测样本 / 科研报告卡）、CLI `--physical-scale`、交付文件的尺度追溯字段与读数有效性标签；收录 v1.3.0 之后入主线的产品做减法、桌面壳与骨支架科研闭环；并修复显式尺寸与外部容器下导出尺寸、交付指标不一致的三类缺陷。

## 新能力（用户可见）

**工程版在线体验四件套**（2026-12-14，入口均在工程版顶栏或右侧栏）：

- **60 秒交互式导览**（顶栏「60 秒导览」，或以 `platform/?tour=1` 打开即启）：5 步走完「实时重建 → 场景向导 → 多构型对比 → T4 验真 → 报告与导出」，逐步高亮目标控件，Esc 随时退出。
- **Comparison Lab 多构型同屏对比工作台**（顶栏「多构型对比」）：最多 4 组构型快照同屏（含视口缩略图）；五维归一化雷达图（E* 模量 / Rp0.2 屈服强度 / κ 渗透率 / Sv 比表面积 / 孔隙率）；参数与性能矩阵自动标出每行最优；一键加载经典 3 族对照（Gyroid / Diamond / Octet · P60）；导出白底 PNG / CSV，复制 Markdown 表格；任一快照可回填到 3D 视口，重建链路与手动改参相同，终态收敛到高清档。模型口径：E* / Rp0.2 取自 Gibson–Ashby 主口径（`computePhysicsMetrics`），κ / Sv 取自 `forwardModel`。
- **内置 ABAQUS T4 实测样本**（「试验曲线反演」面板点选 p50 / p60 / p70；骨支架工作台「一键加载 T4 三点实测曲线」）：gyroid k2 R20 的完整归档位移-载荷曲线内联入包，不抽稀、不插值——163–201 点（p70 163 / p60 201 / p50 194），H0=8 mm、A0=64 mm²；逐行与 `sim/csv_archive/` 一致（单测钉住）。一键完成 Toe 补偿与 ISO 13314 反演（准弹性模量 / Rp0.2 / 平台应力），并与当前模型的 Gibson–Ashby 预测同屏对标。
- **科研设计报告卡**（顶栏「科研报告」）：3D 截图 + 参数表 + 代理读数 + T4 实测标定参考带 + 300–800 μm 骨长入参考带 + 诚实边界注记 + 复现链接，一键汇总成页；导出自包含的可打印 HTML 报告 / 科研摘要图 PNG；动态文本全部转义。

**其余新增**：

- **工程交付离线验收工具**（`tpms/agent/check-delivery.mjs`，说明见 [OFFLINE_DELIVERY_CHECK.md](../OFFLINE_DELIVERY_CHECK.md)）：`--report` 核对 `scenario` 交付件，`--zip` 核对网页导出的交付包；只读、只依赖 Node 内置模块。退出码 0 通过 / 2 调用错误 / 3 不合格 / 4 超出支持范围 / 1 内部异常。工具 1.1.0 起支持圆柱包与外部容器包。
- **CLI `--physical-scale periods|container`**（`slice` 与 `mesh --cfd-polyMesh`，仅配合 `--container-mesh`）：默认 `periods` 行为不变；`container` 时层切 / polyMesh 与同一容器的 STL 同尺度。JSON 输出新增 `physicalScale` 段（`source` 取 `periods-convention` 或 `external-stl-container`，并列出域全宽与容器原文件尺度）。
- **读数有效性标签**（`#stat-validity`）：读数旁标明它来自预览估算、高清计算（闭合或未闭合）、交付已验收，还是网格未通过审计。
- **交付文件的尺度追溯**：周期 RVE 侧车 `params.scaleSource` 写明 mm 换算来源（周期数 / 试样尺寸 / 外部容器）；STL 与 VTK 头注写明 `mm per wc=<值>`。
- **外部容器下的分享提示**：分享链接不携带容器文件，复制时提示对方需重新上传同一文件。
- **产品做减法与桌面壳**（v1.3.0 之后入主线）：三级信息架构与场景向导（M1）；Electron 桌面壳、一源双端 runtime-adapter 与零依赖独立打包（M3、v1.4-P1、v1.5-R2）；仿生骨支架科研闭环（v1.4-P2，总控手册见 [OWNER_PLAYBOOK.md](../OWNER_PLAYBOOK.md)）；CLI isoGrad / hybrid 透传与 fail-closed（v1.5-R1）。
- **交互打磨批（2026-12-15）**：场景向导在第 3 步做导出门矩阵水密预检并给出程序化建议（圆柱容器以实际导出时的水密审计为准，不套用立方体结论）；region 分区卡 6 → 7 项（`region-mesh.ts`）；gyroid G60 参考算例（[GYROID_G60_REFERENCE.md](../GYROID_G60_REFERENCE.md)、`tpms/agent/examples/gyroid-g60-reference.json`）；落地页首屏收成两个入口（「做一个试样 · 工程版」`platform/?wizard=1` / 「看骨架曲面 · 教学版」）。

## 修复

- **外部 STL 容器的导出尺度**：上传外部容器后导出的几何，毫米与内部坐标的换算因子少除了一个 π（20 mm 立方壳读回约 63 mm，水密检查照样通过）。现在统一经 `resolveMmPerWc` 取值（mm/wc = d/π，d 为容器最长轴半宽 ÷ 0.95）。
- **显式尺寸下的交付指标**：总宽不等于周期数 mm 时，孔隙率按（周期数 / 总宽）³ 放大（4 周期 / 10 mm / 目标 75% 曾显示 98.5%）。现在固相分数取统一绕向后的网格体积 ÷ 包络。
- **网格孔隙率估计取了定向前的体积**：原始网格含绕向不一致的三角时偏离 STL 真值（iwp R48k2 0.34 pp、octo 0.21 pp）。新增纯几何定向 `geometry/mesh-orientation.ts`（surface-nets 与 stl-exporter 共用；21 个旧样本 STL 不变），定向后与 STL 最大差 0.00021 pp。
- **同一设计的读数不一致**：JSON、BibTeX 与配图各取各的画面帧；割线校正按返回的 R 登记、却调低清档重建，迟到的低清帧还会覆盖高清帧。现在由 `BuildBinding` 登记帧来源，全部正式格式消费同一份正式导出快照（`formalSnapshot`）；完整重建后一律收敛到高清终态（此前部分入口停在中等分辨率档），回访同一设计优先复用高清缓存。
- **周期 RVE 在外部容器下的尺度**：此前恒按周期数口径导出，现在取生效的 mm/wc。
- **Python / MATLAB 重建脚本的非欧度规映射**：此前与平台不一致（偏差可达映射后尺寸的 17%–330%），现在与平台同口径，`manifold_audit` 新增逐点对拍段。
- **驾驶舱水平集模拟的桥请求超时**：此前 60 s，慢机器上演化尚未跑完就报「桥请求 simulate 超时」；`levelset` 模式改用单请求默认超时 180 s，其余模式不变。
- **内置 T4 样本的点数文案**（2026-12-22）：面板注记、工作台日志与导览卡片原写「194–201 点」，按归档数据行数更正为「163–201 点（p70 163 / p60 201 / p50 194）」，并由单测钉住。
- **测试时序两处**（只改测试，产品不变）：`build_binding_e2e` 的 B7（第二次容器上传曾被上一容器的「已启用」状态行短路，Linux 专项偶发红）与 B2（两次连续改参之间依赖不被调度插入）改为确定性的等待条件。

## 行为变更与已知边界

- 默认 `slice` 与 `cfd-polyMesh` 仍是「周期数 mm」口径，没有切到容器口径；需要一致时显式加 `--physical-scale container`。
- 非恒等流形（poincare / hyperbolic / cylinder / torus）的脚本导出几何自此与平台一致；此前导出的脚本生成的是旧几何。
- 外部容器下，Python / MATLAB 脚本导出与水平集演化均为拒绝（脚本未实现容器裁剪；水平集初始场是未裁剪的立方域）。
- 维持未修：桁架族顶点重合导致的网格哈希不稳定；Surface Nets 在容器壁附近的线性插值使外包络略超出容器（20 mm 壳 +0.09~+0.44 mm）；圆柱容器曲面交界处水密窗随分辨率不单调。

## 门禁

- `run_ci_suite.mjs` 仍为 50 门。以下门禁登记在 `ci.yml` 的 Linux 专项步骤，不进 SCHEDULE：`scenario_contract_check`、`wizard_card_check`、`delivery_consistency_check`、`scale_consistency_check`、`scale_ui_e2e`、`mesh_container_units_check`（49 项）、`build_binding_e2e`（13 例）、`export_snapshot_e2e`（14 例）、`check_delivery_test`（78 项）、`delivery_zip_e2e`（8 项）。
- **平台单元测试**（`tpms/tpms-platform/tests/*.test.mjs`，`node --test`，纯 Node、无浏览器、秒级）：Comparison Lab 指标 / 雷达 / CSV / Markdown，科研报告卡的 XSS 防护与自包含打印稿，内置 T4 样本与磁盘归档逐行一致及 ISO 13314 反演。自 2026-12-22 起登记为 `ci.yml` 的独立步骤，三平台各跑一次，同样不进 SCHEDULE。
- 断言数：`agent_selftest` 61→65；`manifold_audit` 14→21（新增段需 python3 + numpy）；`industrial_export_audit` 24→25；`gcode_slicer_audit` 37→38。
- Windows（Node 25）与 Linux（Node 22）的构建产物逐字节相同（37 个部署文件）。
- GitHub Actions 三平台（ubuntu / windows / macOS）50 / 50 通过：分支 `release/v1.4.0` 提交 `4c0df61`（run 50796024840）；合流后的 `main` 提交 `6ed237a`（2026-12-22，run 51055237603，含 B7 / B2 修法与 Linux 专项十项）。

## 版本口径

- 产品号 v1.3.0 → **v1.4.0**（语义化 minor）；`tpms/tpms-platform` 与 `desktop` 包版本同步 1.4.0；导出物产品标识与包版本同步。
- 提交历史里的「v1.4-P」「v1.5-R」「v1.6」「W1–W5」是工作轮次标签，不是产品版本号。
- 本文定稿于打 tag 之前；tag 与 GitHub Release 发布时另行公告。
