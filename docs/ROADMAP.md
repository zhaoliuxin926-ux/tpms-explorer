# 项目路线图（Roadmap）

> 口径：产品号 **v1.5.0**（2026-12-24 入树并定稿发行说明，tag 待打；上一版 v1.4.0 已于 2026-12-23 打 tag；v1.0.x 是版本纪元起点）；功能引入沿用「原型期 vN」历史标签，提交历史里的 v1.4-P / v1.5-R / v1.6 / W1–W5 是工作轮次标签，不是产品版本号。  
> 本文件只列**已定案**的方向；未列 = 未计划。历史里程碑见 `docs/releases/RELEASE_NOTES_*.md`（发布时点快照）。

> 下一步执行清单：[打磨计划](POLISHING_PLAN.md)（2026-10-11；现有功能修复 → CLI 会话 → 有界任务编排，完成状态以清单勾选为准）。

## 已完成（节选）

- v1.0.3 稳定序列：46 门 CI 三平台矩阵（1000+ 断言、实测 1294）、24 族曲面、双提取器、
  多物理场与 CAE 交付链、LLM Agent 安全闭环（M0–M5）、真实模型多轮回归
- 2026-09-27 对抗审查批：材料↔实测全量对账、索引池算法硬上界修复（18·R³）、
  历史快照时点边界、文档一致性门禁 170 断言
- 2026-10-05 功能批：**26 族**（+strutbcc/strutoctet 桁架双族——胶囊 SDF 周期场
  塞 TpmType 体系，求解器/重建/导出/NL 零架构改动）、**Pareto 多目标前沿探索器**
  （三难权衡扫描+点击写回+约束过滤+CSV+hybrid 混合律）、真实大 STL 上传链可用化
  （活跃度看门狗+SDF 三线性降采样+升档单 job 化）、LLM 回归 43 条 n=2 满贯（含逆设计意图+指代 fail-safe）
  （智谱三端点接入矩阵）、试样矩阵 24→32 件（+桁架对照组 S7/S8；2026-10-11 真场修正+S8 焊接解锁后 32 件全可打印）、
  pack 历史清洗（86.57→59.40MiB）
- 2026-10-19 **v1.2.0（v9.4.0）发布**：Agent 显式会话（`--session` 跨进程确定性指代）+ `agent-pipeline` 有界多步管线 + Octet 桁架非流形短边焊接根治（32 件试样全水密）+ 48 门 CI
- 2026-11-16 **v1.3.0（v9.5.0）发布 · Phase 2-5 全链与双标定线收官**：双壳 Agent 驾驶舱（`harness.html` + `iframe-bridge`）+ DSH 三栏 CAE 工作台 + `cae-daemon` 本地桥 + `session-core`/`schema-core` 双端单源 + FEA 双族标定与 T4 ABAQUS 盲测（$E_{\text{eff}}$ 偏差 $-1.07\%$，实测 $\bar{\rho}$ 口径 $<0.3\%$；35 份 ODB 曲线归档 `sim/csv_archive/`）+ CFD 渗透率标定三层交付（$0.9594$ 双胞修正 / $k_3$ 实测验证 / $K_\infty=0.1342\text{ mm}^2$ 渐近外推 / KC 重算 Kozeny $9.6\to 13.5$）+ 50 门 CI 三平台全绿
- 2026-12-22 **v1.4.0 · 工程交付一致性 + 在线体验四件套（2026-12-23 打 tag）**：产品做减法（三级信息架构 + 3 分钟场景向导）与一源双端 Electron 桌面壳入主线；仿生骨支架科研闭环（形态学直方图 / 一键 FEA·CFD 算例包 / Gmsh 质检 / ISO 13314 多曲线对比）；工程版在线体验四件套（60 秒导览 / Comparison Lab 多构型对比 / 内置 ABAQUS T4 实测样本 / 科研报告卡）；工程交付离线验收工具 `check-delivery.mjs` + 读数有效性标签 + CLI `--physical-scale`；修复显式尺寸与外部容器下导出尺寸、交付指标不一致（外部容器 mm/wc 统一为 d/π、正式导出快照 `formalSnapshot`、重建请求绑定 `BuildBinding`）。CI 主套件仍 50 门，另有 Linux 专项十项与平台单元测试常驻。详见 [RELEASE_NOTES_v1.4.0](releases/RELEASE_NOTES_v1.4.0.md)
- 2026-12-24 **v1.5.0 · 几何语义收口 + 交付封顶（tag 待打）**：几何与交付封顶——桁架焊接孤儿顶点紧缩（`check-delivery --zip` 的 `stl.mesh_hash` 转硬断言）、外部容器壁面外凸根治（20 mm 壳 +0.09~+0.44 mm → ≤ 0.03 mm）、圆柱容器非流形短边焊接（水密解锁率 18.5% → 29.6%）；几何语义收口——水平集容器掩码（内建立方 / 圆柱与外部 STL 容器内可演化并应用）、界面「弯曲半径 R (mm)」改按真毫米（旧分享链接的 `mfr` 数值改按 mm 解释）、CLI `--container-mesh` 未给 `--physical-scale` 时 stderr 单行告警；Comparison Lab 回填不再冻结主线程（主线程最长任务 24.8 s → 0.80 s，软件渲染实测）；FEA 标定适用域的 k3 实测复核（结论见 [fea-calibration.md](fea-calibration.md)）；`main.ts` 5,261 → 3,727 行（水平集 / 构建编排 / 分析工具卡三个控制器受控抽出，逐字符对拍）。CI 主套件仍 50 门，Linux 专项十项拆为并行作业。详见 [RELEASE_NOTES_v1.5.0](releases/RELEASE_NOTES_v1.5.0.md)

## 近期（转化期，等外部输入）

| 事项 | 依赖 |
|---|---|
| 博客二/三已发布（掘金+知乎）；博客四（strut 全链+焊接解锁结局）真场修订+粘贴版就绪待发 | 用户侧发布动作 |
| 真机压缩试验 CSV → `fit-batch` 反演复核（32 件可打印：S7 真 BCC+S8 真 Octet 桁架均重生成，桁架 vs TPMS 双极对照齐） | 用户侧上机 |
| ~~v9.3.0 发版~~ → **✅ 已发布（2026-10-06）**：双 tag `v9.3.0-strut-pareto`+`v1.1.0`（附注 @f34dcdb，CI 46 门三平台 SUCCESS 后打）+ [Release](https://github.com/zhaoliuxin926-ux/tpms-explorer/releases/tag/v9.3.0-strut-pareto) | 完成 |
| ~~LLM 回归集 40→41 条~~ → **✅ 已完成并超出（2026-10-11：43 条 n=2 双轮满贯，含 H 组逆设计意图）** | 完成 |
| SoftwareX 投稿 | 未拍板，不启动 |
| ~~v1.4.0 打 tag；已全部并入 main 的四支分支（`feat/trae-contest-v1.6`、`integration/v1.6-on-v1.4.0`、`release/v1.4.0`、`docs/w5-fea-calibration`）清理；工位机 `--ff-only` 同步~~ → **✅ 已完成（2026-12-23：附注 tag `v1.4.0` @ `33b0fd5` 已推送，未打功能别名 tag；四支分支本地 + 远端已删；工位机已同步）** | 完成 |
| v1.5.0 推送与打 tag（P1–P5 已在本地分阶段提交；经独立终验后授权）；v1.4.0 / v1.5.0 的 GitHub Release | 用户侧发布动作（清单见 `agent_memory/progress.md`） |

## 深化拓展思考（2026-10-06 对抗审查中盘点，已实施与留档）

- **✅ 已实施：tpms_pareto 第六工具（Agent 逆设计入口）**——审查发现 UI 有逆设计而 Agent 链路（CLI/schema/LLM）吃不到 = "不断完善 agent" 的最大单点缺口；CLI `pareto` 命令与 UI 同源（832 点扫描/前沿 199/达标子集优先逐位一致）+schema 第 6 工具+llm-agent cmdMap/slotMap 桥接+schema_check 5 断言+llm_provider_selftest 2 钉
- 留档候选（裁决不急）：UI NL 面板多轮会话（需浏览器带 key=架构决策）；SDF 升档 Worker 切片并行（重开风暴触发面，ETA 已缓解）；web_search/MCP/Responses 协议（三十四/三十五批已裁决不做）

## 中期（工程，已定案方向）

- **main.ts 第二批拆分**（rebuild/syncUI/bind*）：共享闭包无痛点不硬拆——
  触发条件为出现实际维护痛点，不预设时间表
- **反演/求解域策略维持定案**：求解宽域 [0.02,0.98] + UI 应用钳制披露，
  不扩滑块、不收求解

## 研究级后续（登记，不承诺）

来源：`docs/HONESTY_BOUNDARIES.md` 定案条目。列为方向性说明，非迭代承诺：

- 微观 FEA 剪切波动场 b=0 根治：需非结构四面体网格或 Q2 高阶 hex（数月级数学工程）
- LBM D3Q19 → MRT / Zou-He 边界研究级重试（现 FD-Darcy SOR 为同功能替代）
- ML 代理生产精度：需外部大规模 FEA/LBM 数据库蒸馏

## 明确不做

- 教学版（`docs/index.html` / `docs/app.html`）功能演进——**功能冻结**，
  仅收一致性/安全修复
- 无实据的性能宣称、门禁计数堆叠（验证面已够，收益递减）
