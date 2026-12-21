# Release Notes — v1.4.0（工程交付一致性 + 产品做减法 + 桌面壳）

> 本文件为**发布时点快照**（含当轮门禁数/断言数，不得当现态引用）；现态以 `run_ci_suite.mjs` SCHEDULE 与 README 为准。
> **草案**：版本号与本文已入树，tag 未打、未发布。功能别名 tag（双轨体系，上一版 v1.3.0 对应 v9.5.0）在发布时另定。

> 2026-12-21 · 语义化 minor：新增 CLI `--physical-scale`、交付文件的尺度追溯字段与读数有效性标签；收录 v1.3.0 之后入主线的产品做减法、桌面壳与骨支架科研闭环；并修复显式尺寸与外部容器下导出尺寸、交付指标不一致的三类缺陷。

## 新能力（用户可见）

- **工程交付离线验收工具**（`tpms/agent/check-delivery.mjs`，说明见 [OFFLINE_DELIVERY_CHECK.md](../OFFLINE_DELIVERY_CHECK.md)）：`--report` 核对 `scenario` 交付件，`--zip` 核对网页导出的交付包；只读、只依赖 Node 内置模块。退出码 0 通过 / 2 调用错误 / 3 不合格 / 4 超出支持范围 / 1 内部异常。工具 1.1.0 起支持圆柱包与外部容器包。
- **CLI `--physical-scale periods|container`**（`slice` 与 `mesh --cfd-polyMesh`，仅配合 `--container-mesh`）：默认 `periods` 行为不变；`container` 时层切 / polyMesh 与同一容器的 STL 同尺度。JSON 输出新增 `physicalScale` 段（`source` 取 `periods-convention` 或 `external-stl-container`，并列出域全宽与容器原文件尺度）。
- **读数有效性标签**（导出中心 `#stat-validity`）：读数旁标明它来自预览估算、高清计算（闭合或未闭合）、交付已验收，还是网格未通过审计。
- **交付文件的尺度追溯**：周期 RVE 侧车 `params.scaleSource` 写明 mm 换算来源（周期数 / 试样尺寸 / 外部容器）；STL 与 VTK 头注写明 `mm per wc=<值>`。
- **外部容器下的分享提示**：分享链接不携带容器文件，复制时提示对方需重新上传同一文件。
- **产品做减法与桌面壳**（v1.3.0 之后入主线）：三级信息架构与场景向导（M1）；Electron 桌面壳、一源双端 runtime-adapter 与零依赖独立打包（M3、v1.4-P1、v1.5-R2）；仿生骨支架科研闭环（v1.4-P2，总控手册见 [OWNER_PLAYBOOK.md](../OWNER_PLAYBOOK.md)）；CLI isoGrad / hybrid 透传与 fail-closed（v1.5-R1）。

## 修复

- **外部 STL 容器的导出尺度**：上传外部容器后导出的几何，毫米与内部坐标的换算因子少除了一个 π（20 mm 立方壳读回约 63 mm，水密检查照样通过）。现在统一经 `resolveMmPerWc` 取值（mm/wc = d/π，d 为容器最长轴半宽 ÷ 0.95）。
- **显式尺寸下的交付指标**：总宽不等于周期数 mm 时，孔隙率按（周期数 / 总宽）³ 放大。现在固相分数取统一绕向后的网格体积 ÷ 包络。
- **同一设计的读数不一致**：JSON、BibTeX 与配图各取各的画面帧；割线校正按返回的 R 登记、却调低清档重建，迟到的低清帧还会覆盖高清帧。现在由 `BuildBinding` 登记帧来源，全部正式格式消费同一份正式导出快照（`formalSnapshot`）。
- **周期 RVE 在外部容器下的尺度**：此前恒按周期数口径导出，现在取生效的 mm/wc。
- **Python / MATLAB 重建脚本的非欧度规映射**：此前与平台不一致（偏差可达映射后尺寸的 17%–330%），现在与平台同口径，`manifold_audit` 新增逐点对拍段。
- **驾驶舱水平集模拟的桥请求超时**：此前 60 s，慢机器上演化尚未跑完就报「桥请求 simulate 超时」；`levelset` 模式改用单请求默认超时 180 s，其余模式不变。

## 行为变更与已知边界

- 默认 `slice` 与 `cfd-polyMesh` 仍是「周期数 mm」口径，没有切到容器口径；需要一致时显式加 `--physical-scale container`。
- 非恒等流形（poincare / hyperbolic / cylinder / torus）的脚本导出几何自此与平台一致；此前导出的脚本生成的是旧几何。
- 外部容器下，Python / MATLAB 脚本导出与水平集演化均为拒绝（脚本未实现容器裁剪；水平集初始场是未裁剪的立方域）。
- 维持未修：桁架族顶点重合导致的网格哈希不稳定；Surface Nets 在容器壁附近的线性插值使外包络略超出容器（20 mm 壳 +0.09~+0.44 mm）；圆柱容器曲面交界处水密窗随分辨率不单调。

## 门禁

- `run_ci_suite.mjs` 仍为 50 门。以下门禁登记在 `ci.yml` 的 Linux 专项步骤，不进 SCHEDULE：`scenario_contract_check`、`wizard_card_check`、`delivery_consistency_check`、`scale_consistency_check`、`scale_ui_e2e`、`mesh_container_units_check`（49 项）、`build_binding_e2e`（13 例）、`export_snapshot_e2e`（14 例）、`check_delivery_test`（78 项）、`delivery_zip_e2e`（8 例）。
- 断言数：`agent_selftest` 61→65；`manifold_audit` 14→21（新增段需 python3 + numpy）；`industrial_export_audit` 24→25；`gcode_slicer_audit` 37→38。
- Windows（Node 25）与 Linux（Node 22）的构建产物逐字节相同（37 个部署文件）。
- GitHub Actions 三平台（ubuntu / windows / macOS）50 / 50 通过（分支 `release/v1.4.0`，提交 `4c0df61`）。

## 版本口径

- 产品号 v1.3.0 → **v1.4.0**（语义化 minor）；`tpms/tpms-platform` 与 `desktop` 包版本同步 1.4.0；导出物产品标识与包版本同步。
- 提交历史里的「v1.4-P」「v1.5-R」「W1–W4」是工作轮次标签，不是产品版本号。
- 本版未打 tag、未发布。
