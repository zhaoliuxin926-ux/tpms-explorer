# TPMS Explorer · 三周期极小曲面结构探索器

> **中文** · [English](README_EN.md) — English overview: [README_EN.md](README_EN.md)

![release](https://img.shields.io/badge/release-v1.5.0-2563eb)
[![CI](https://github.com/zhaoliuxin926-ux/tpms-explorer/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/zhaoliuxin926-ux/tpms-explorer/actions/workflows/ci.yml)
![platform](https://img.shields.io/badge/CI%20matrix-Ubuntu%20%C2%B7%20Windows%20%C2%B7%20macOS-8b5cf6)
[STL 水密与孔隙率基准](BENCHMARKS.md)
![license-note](https://img.shields.io/badge/status-独立开源作品-8b5cf6)

## 🧭 文件导航（我该点开哪个？）

| 你的场景 | 点开这个 |
|---|---|
| 🎓 第一次接触 TPMS，想系统入门 | [docs/LEARNING_PATH.md](docs/LEARNING_PATH.md)（五阶学习路径 + 概念动画） |
| 🖱️ 不想读文字，直接上手玩 | [docs/index.html](docs/index.html)（浏览器打开即用，零安装；说明见 [docs/README-体验说明.md](docs/README-体验说明.md)） |
| 📄 三分钟了解项目全貌 | 本文件，加 [docs/PROJECT_SUMMARY.md](docs/PROJECT_SUMMARY.md)（架构与门禁矩阵详解） |
| ⚖️ 严谨性与学术诚信 | [docs/HONESTY_BOUNDARIES.md](docs/HONESTY_BOUNDARIES.md)（16 条定案诚实边界）· [BENCHMARKS.md](BENCHMARKS.md)（26 族可产性公开基准实测） |
| 🔬 科研 / 增材制造实战 | [docs/WORKFLOW_GUIDE.md](docs/WORKFLOW_GUIDE.md)（三十七章：AM/CFD/RVE/红队）· [docs/fea-calibration.md](docs/fea-calibration.md)（FEA 标定幂律）· [docs/cfd-calibration.md](docs/cfd-calibration.md)（CFD 渗透率标定 + [CSV](docs/cfd-k-curve.csv)） |
| 📤 投稿 / 作者与许可信息 | [docs/paper/SUBMISSION_CHECKLIST.md](docs/paper/SUBMISSION_CHECKLIST.md)（投稿清单）· [LICENSE](LICENSE)（MIT）· 手稿源 [docs/paper/latex/main.tex](docs/paper/latex/main.tex) |
| 🕘 版本变更 | [v1.5.0](docs/releases/RELEASE_NOTES_v1.5.0.md)（当前；发行说明已定稿，tag 待打）｜[v1.4.0](docs/releases/RELEASE_NOTES_v1.4.0.md)（2026-12-23 打 tag）｜[v1.3.0](docs/releases/RELEASE_NOTES_v1.3.0.md)（功能别名 tag v9.5.0 同提交）｜[v1.2.0](docs/releases/RELEASE_NOTES_v1.2.0.md) ｜ [v1.1.0](docs/releases/RELEASE_NOTES_v1.1.0.md) ｜ [v1.0.3](docs/releases/RELEASE_NOTES_v1.0.3.md) ｜ [v1.0.0](docs/releases/RELEASE_NOTES_v1.0.0.md)（版本纪元说明；v2.4~v9.2 原型期 notes 见 docs/releases/） |
| 💻 开发 / CLI / Agent 路线 | [tpms/README.md](tpms/README.md)（工程版）· [tpms/agent/ROADMAP.md](tpms/agent/ROADMAP.md)（Agent 路线图）· [docs/agent-architecture.md](docs/agent-architecture.md)（Agent 架构扩展者手册） |
| 🇬🇧 English overview | [README_EN.md](README_EN.md) |

本工作区只有一个主项目，外加开发 / 验证辅助目录。

---

## 🅰 主项目：TPMS 结构参数探索器
> 个人长期维护的独立开源项目。**验证优先（verification-first）**的交互式三重周期性极小曲面（TPMS）结构平台——从入门教学（「三段看懂 TPMS」概念视频 + 零安装在线体验）到工业级多物理场仿真、水密交付与 AI Agent 闭环，每一处公式与网格由 **50 道 CI 门禁、1000+ 断言**守护。
> 完整项目已归入独立子目录 `tpms/`，请直接看 **[`tpms/README.md`](tpms/README.md)**（项目中枢）。
### 三屏速览（在线即玩）

| 教学版：三段看懂 TPMS 概念视频 | 工程版：radial-grad M(r) 卡（MT 实时预览） | Agent 闭环：自然语言 → 水密交付 |
|---|---|---|
| ![教学版概念视频](docs/screenshots/teaching-video.png) | ![工程版 radial-grad](docs/screenshots/engineering-rg.png) | ![Agent 终端演示](docs/screenshots/agent-terminal.png) |

🤖 **AI Agent 闭环已全线**（自然语言 → 逐槽位校验拦截器（越界拒绝） → 确定性执行 → 水密验收，**六工具**含 `tpms_pareto` 逆设计推荐——"我要 E≥2GPa κ≥5×10⁻⁹ 的支架选什么构型"直达 top-k 设计参数（CLI：`node tpms/agent/tpms.mjs pareto --target-e 2 --target-k 5`）；**CLI/Web 双端共享单源核心**（`session-core.mjs` + `schema-core.mjs`，2026-11-11 合流）：推荐→退出→"把第一个构建出来"跨进程与跨端确定性绑定（指代不经模型，越界/歧义/损坏/语义版本变化全 exit2）；**双壳 Agent 驾驶舱与 DSH 三栏 CAE 工作台**（`platform/harness.html` + `iframe-bridge` 重活滑动窗 cap + `cae-daemon.mjs` 本地求解桥 `127.0.0.1:4830`）；**`agent-pipeline` 有界多步任务**：推荐→选取（拒产按修复预算顺延）→构建→水密验收→悬垂可打印性报告（三层口径分开+预算耗尽 exit4 如实报告）；**`--max-rounds` LLM 有界编排**（工具历史 tool_call_id 关联+逐轮 schema 校验）；回归 43 条双轮 43/43×2（n=2，勿称确定性；含逆设计意图用例）、对抗零非法执行——详见[项目中枢](tpms/README.md#-ai-agent-闭环m0-m5-全通)）。

🚀 **在线即用（零安装）**：[落地页](https://zhaoliuxin926-ux.github.io/tpms-explorer/) ｜ [工程版工作站](https://zhaoliuxin926-ux.github.io/tpms-explorer/platform/) ｜ [Agent 驾驶舱 / CAE 工作台](https://zhaoliuxin926-ux.github.io/tpms-explorer/platform/harness.html) ｜ [教学版](https://zhaoliuxin926-ux.github.io/tpms-explorer/app.html)

🖥️ **一源双端 Electron 桌面应用**（源码预览，需自行构建）：预编译核心 `tpms-core.bundle.mjs` **零依赖离线运行**（冷启动约 150 ms）；Windows **NSIS 安装包 + 绿色便携 `.zip`** 双分发；自定义图标 · 窗口尺寸/位置记忆 · 拖拽/双击 `.tpmsproj` 打开 · **本机高清 CLI 引擎突破浏览器 128 帽**（拦截卡一键产水密 STL）；安全沙箱 `contextIsolation` + `sandbox` 白名单 IPC。启动：`cd desktop && npm install && npm run desktop:dev`（详见 [QUICKSTART](docs/QUICKSTART.md) 与总控手册 [OWNER_PLAYBOOK](docs/OWNER_PLAYBOOK.md)）。

🦴 **三级核心工作台 + 3 分钟场景向导**（骨科支架 / ISO 13314 试样 / 流体换热芯）与 **T4 实测标定对照带**（ABAQUS EXPL 三点 + COMSOL/OpenFOAM 流体双解锚）反哺读数；**仿生骨支架科研闭环**：形态学孔径/壁厚直方图（P50 + 300–800 μm 参考带）· 梯度/异族 CLI 保真透传与 fail-closed · 一键 FEA/CFD 算例包 · Gmsh 质检 · 多曲线 ISO 13314 对比出图。

🧭 **工程版在线体验四件套（2026-12 新增）**：**60 秒交互式导览**（顶栏「60 秒导览」，5 步走完「实时重建 → 场景向导 → 多构型对比 → T4 验真 → 科研报告卡」；[链接带 `?tour=1` 打开即启](https://zhaoliuxin926-ux.github.io/tpms-explorer/platform/?tour=1)，Esc 随时退出）｜**Comparison Lab 多构型同屏对比工作台**（顶栏「多构型对比」：一键加载经典 3 族对照，多构型快照同屏 + 五维归一化雷达图（模量 / 屈服强度 / 渗透率 / 比表面积 / 孔隙率）+ 性能矩阵自动标出每行最优，可导出白底 PNG / CSV、复制 Markdown 表格）｜**内置 ABAQUS T4 实测样本**（「试验曲线反演」面板点选 p50 / p60 / p70：载入完整归档位移-载荷曲线（gyroid k2），按 ISO 13314 反演准弹性模量 / Rp0.2 / 平台应力，H0=8 mm、A0=64 mm² 自动带入）｜**科研设计报告卡**（顶栏「科研报告」：3D 截图 + 参数表 + T4 实测标定参考带 + 300–800 μm 骨长入参考带 + 诚实边界注记，一键汇总成页；导出可打印 HTML 报告 / 科研摘要图 PNG）。

📺 **深度解读与视频**：[B 站 104s 操作演示（CC 字幕）](https://www.bilibili.com/video/BV1hVeS6jEBM/) ｜ 技术博客：[《44 道门禁：LLM 时代的验证方法论》](docs/blog/2026-09-16-44-gates.md)（已发布：[掘金](https://juejin.cn/post/7691244760439439414) ｜ [知乎](https://zhuanlan.zhihu.com/p/2089373962224538897)）｜ [《LLM Agent 的安全架构实录》](docs/blog/2026-09-17-agent-architecture.md)（已发布：[掘金](https://juejin.cn/post/7692881705648685097) ｜ [知乎](https://zhuanlan.zhihu.com/p/2090752932518151852)）｜ [《你的 WGSL 从未被执行过》](docs/blog/2026-09-30-wgsl-never-executed.md)（已发布：[掘金](https://juejin.cn/post/7692977150127259711) ｜ [知乎](https://zhuanlan.zhihu.com/p/2090753535692612246)）｜ [《水密≠正确：桁架胶囊 SDF 从嵌合体到 32 件试样全链》](docs/blog/2026-10-05-strut-sdf-to-specimen.md) ｜ [《从 586 倍失真到 0.02% 闭合：四级保真度 CAE 对标实录》](docs/blog/2026-11-16-multifidelity-calibration.md)


```
（仓库根）
├── docs/          单文件版主交付（GitHub Pages 源目录，index.html / app.html，双击即开；**功能冻结教学版**——仅随一致性/安全修复维护，全部新特性落工程版）
│   ├── WORKFLOW_GUIDE.md   📖 科研与增材制造实战指南（AM/CFD/脚本/AST 沙箱/空间映射/RVE/红队矩阵）
│   ├── ROADMAP.md          🗺️ 路线图（已定案方向 + 明确不做）
│   └── platform/           工程版在线部署（含双壳驾驶舱 harness.html）
├── tpms/
│   ├── tpms-platform/ 工程化进阶版（Vite + TS，独立子工程）
│   ├── prototypes/    MATLAB 早期原型（已归档）
│   └── .verify/       自研审计门禁与 Playwright UI 回归脚本
├── specimens/     上机试样库（8 组 ×4 件；STL 大文件被 gitignore，README 索引入库）
├── sim/           高保真仿真管线（Python 隐式场 → Gmsh C3D10 / nTop → ABAQUS .inp & OpenFOAM v13 CFD，FEA/CFD 双标定线收官 + 35 份标定曲线归档 csv_archive/）
├── collab/        多 Agent 协作黑板（ZCode 主控 × 外部 AI 评审：任务审计/技术辩论/处置留痕）
├── agent_memory/  跨设备交接文档（progress / context / machine-facts，随仓库跟踪）
└── plans/         分批实施计划与调研沉淀（随仓库跟踪）
```

### 科研与增材制造特性矩阵（v1.5.0 · 稳定序列）

| 能力 | 说明 | 验证 |
|---|---|---|
| 🧬 26 族曲面（24 TPMS + 2 桁架） | 教学 8 类经典 + 工程版 C2 扩展（Fischer-Koch / Double / Complementary D / Slotted P / F / Q* / W 等）+ **strut 桁架双族**（BCC 弯曲主导 / Octet 拉伸主导，杆=胶囊 SDF 周期场，cell=2π 一周期契约——桁架侧力学谱；Octet 12 杆结点非流形曾全域拒产，2026-10-11 非流形短边焊接根治=双族全链水密可产）+ **26 族画廊**（一屏同参数缩略对比，点击切族），可用域与文献对照见 BENCHMARKS.md | parity_math 337 断言四方同源 + mesh_audit 34 案例 |
| 🔬 网格管线 v2 | 边穿越键提取 + 切向 Taubin + 解析 Newton 投影，构造性水密 | 34 案例审计门（29 几何 + 5 拒产/RT 哨兵），几何案例开放边 = 0 |
| 🧱 加载端板 | 压缩试验防接触早溃的实心端板（0~3 mm，体素场融合） | 端板审计 26 断言，体积增量实测 ≤1.79% |
| 🌊 CFD Multi-Patch STL | inlet/outlet/sides/wall 四区块自动分类，OpenFOAM 直读 | sim_export_check 13 断言 |
| 📐 曲率热力图 | 平均/高斯曲率（数值 Hessian）+ 场权重/高度着色 | sim_export_check 曲率数值健壮性（混叠工况无 NaN） |
| 🐍 脚本复现 | Python(PyVista)/MATLAB 自包含重建脚本，与平台逐点对齐 | parity_math 337/337 |
| 📦 工业格式导出 | 彩色 GLB（顶点色）+ 3MF（mm 原生/端板元数据/单位声明）+ VTK/VTI | industrial_export_audit 25 断言 |
| 🌀 三向迂曲度 τ | 26 连通 Dijkstra 几何迂曲度（壳层排除口径）+ Zener 各向异性比 | micro_physics_audit 17 断言 |
| 🔗 分享与审计 | URL 全量恢复 + **50 道 CI 门禁、1000+ 断言**（三平台矩阵） | state_url_audit 12 + worker_bridge_audit 11；`run_ci_suite` 顶层汇总 50 道（运行结果见 CI） |
| 🎯 Pareto 多目标前沿 | 骨支架三难权衡（E↑力学×κ↑传质×Sv↑生物活性）可视化：26 族×孔隙率×密度毫秒级解析代理扫描 → 非支配前沿 log-log 散点 → hover 读数 → **点击写回设计参数**；约束过滤（可行子集重算）+ 前沿 CSV 导出 + 双族混合律扫描（E/Sv 凸组合+κ KC 重算）+ **逆设计推荐**（输入目标 E/κ → 可达时给最小超标的达标点、不可达时给最近妥协，top-3 ★愿望点+log10 距离量化） | ml_pareto_audit 16 断言（hybrid b=0/1 退化锚+非支配性+逆设计距离序/fail-closed） |
| 🤖 自然语言 Agent | **M0-M5 全线打通**：NL → tool calling → schema 拦截（路径狱/越界拒绝）→ CLI 确定性执行；OpenAI 兼容端点（智谱/DeepSeek/LM Studio）+ Anthropic 兼容（智谱 Coding Plan 订阅直抵）+ Ollama + Mock 四 Provider | 43 条中英指令真实模型回归（glm-5.3-flash 满贯 43/43×2 轮 n=2（勿称确定性，含 H 组逆设计意图），6/6 端点×模型矩阵在案）+ llm_provider_selftest 104 断言（GUARD 104，+嵌套必填/正文超时/CLI 会话/工具历史编排/参数卫生红队钉 2026-10-11+指代收窄与推送前复核锚 2026-10-19+E5b 跨批累积预算钉 2026-11-22） |
| 🏋️ WebGPU 弹塑性大变形 | 全拉格朗日 StVK + J2 径向返回体素 FEM，能量漂移 ≤0.5%（v6.0） | gpu_plasticity_audit 57 断言 |
| 🏗️ 数字孪生压溃失效 | 最大主应变失效 + 渐进单元生死 + 坍塌应变预测 + Gibson-Ashby 对比（v6.0） | digital_twin_compression_audit 24 断言 |
| 🌊 Navier-Stokes 微流体 | 融合显式松弛 Stokes + Uzawa 修正，Poiseuille 剖面 0.002%（v6.0） | wasm_navier_stokes_audit 17 断言 |
| 🔥 LPBF 热-力耦合 | 高斯体热源瞬态场 + 冷却速率 G×R + 残余应力/翘曲 + 工艺窗口（v6.0） | lpbf_thermo_mechanical_audit 18 断言 |
| 💬 自然语言 CAD 代理 | 中英双语意图解析 → 参数补丁/导出/仿真，越界拒绝不臆造（v6.0） | nl_agent_audit 48 断言 |
| 🧠 隐式神经场生成拓扑 | SIREN 四层正弦 MLP（精确 2π 周期）+ 5 专家蒸馏 + 8 维潜在空间流形插值（v7.0） | neural_implicit_audit 43 断言 |
| ⚖️ 多轴屈服包络面 | Hill-48/Tsai-Wu/Gurson/Drucker-Prager 统一射线距离 + 3D 交互视口 + 安全系数（v7.0） | yield_surface_audit 35 断言 |
| 📡 声子晶体能带 | Bloch-Floquet 点阵动力学 + 两轮 deflate-Lanczos + Γ 三零模态 + 路径禁带 BG%（v7.0） | phononic_bandgap_audit 18 断言 |
| 🦴 组织长入仿真 | 氧准稳态扩散-消耗 + 成骨细胞 Logistic 增殖（低氧门控）+ 骨矿化 + 28 天云图（v7.0） | tissue_growth_audit 11 断言 |
| 🔄 水平集拓扑优化 | Hamilton-Jacobi Godunov 演化 + 刚度/流阻双目标 + 体积 Lagrange 约束 + 水密提取（v7.0） | levelset_optimizer_audit 8 断言 |
| 🧮 自定义公式沙箱 | 零依赖 AST（无 eval）+ Dual Number AD 精确梯度/Hessian + NumPy/MATLAB 代码生成 | custom_equation_audit 73 断言 |
| 🌀 RVE 均质化 + E(n) 曲面 | Voigt–Reuss 精确界 + 迂曲度调制方向刚度 + 方向模量球面热力图 | homogenization_audit 13 断言 |
| 🧭 非欧度规空间映射 | 圆柱弯曲 / 环面闭合 / 双曲径向 / 应力线各向异性（顶点级保形 warp） | manifold_audit 21 断言 |
| 🥊 红队极端工况矩阵 | 100+ 案例：孔隙率/容器/长宽比/高频/鞍点/极端权重三硬指标 | redteam_matrix_audit 100/100 |
| 📈 实验曲线反演 (v9.0) | 万能试验机 CSV/TSV → ISO 13314 特征（E*/Rp0.2/σpl/εd/Wv）+ Toe 虚拟原点补偿 + DT/GA 双向标定比 | experimental_fit_audit 19 断言（合成曲线解析真值恢复 ≤2%） |
| ⚡ WebGPU 计算管线 | 指令 IR 双后端（WGSL + JS 寄存器机），体素场 GPU 并行填充，无感 CPU 回退 | webgpu_parity_audit 119 断言基线（+真 GPU 环境 WGSL 真执行 ×2；万点对拍 0.00e+0） |
| 🧩 周期性 RVE / PBC | wrapped 提取 + 平面裁剪，单胞缝合边 ±L 精确配对，3×3×3 拼接 100% 水密 | periodic_rve_audit 92 断言（+四族排除集哨兵） |
| 🏗️ Abaqus / OpenFOAM 体网格 | C3D8 INP（节点集+载荷步+RF/U 历史输出=压缩曲线数据源）与 polyMesh 直通求解，免 snappyHexMesh | cae_mesh_audit 67 断言 |
| 🦴 应力场引导 (Stress-Driven) | 主应力迹线各向异性 + 壳致密化（Wolff 定律），von Mises 应力云图 | hierarchical_audit E 段单调性红测 |
| 🌿 多级分形 TPMS | F=F_macro+λ·F_micro(Nx) 双重孔隙，coarea 比表面积分离 + 微孔连通率 100% | hierarchical_audit 18 断言 |
| 🎯 逆向设计引擎 | 目标 E*/κ/P 反解最优构型（Nelder-Mead+LM，8 型枚举，κ 下限约束） | inverse_design_audit 27 断言（逆向犯罪 ≤3% + UI 钳制口径哨兵） |
| 🌀 庞加莱双曲映射 | 2R₀²r/(R₀²−r²) 骨套筒外密内疏 + 截断延拓保单射 | poincare_metric_audit 14 断言 |
| 🔬 CAE 验证直通 | Abaqus/OpenFOAM 自动求解脚本 + E_FEM/σ_pl/κ/WSS 提取 + 对比矩阵 | cae_verification_audit 25 断言 |
| 💥 冲击吸能与模态 | SEA(J/g)/密实化 εd/峰值 σ_peak + 等效梁 6 阶模态（正交简并对） | impact_modal_audit 11 断言 |
| 🩻 Micro-CT 偏差分析 | Otsu+精确 3D EDT+SDF，制造偏差过充/欠肉热力图 | ct_reconstruction_audit 11 断言 |
| 📐 直接隐式层切 (v9.0+) | 扫描线区间法跳过三角网格直出矢量层切：SVG 逐层扫描路径 + **CLI 工业格式**（Common Layer Interface，hatch 重算体积保真 ≤0.1%）+ 容器裁剪（cylinder 解析/C5 SDF 区间） | gcode_slicer_audit 32 断言（F1-F7：层切≡mesh 发散体积双口径 ≤2%/CLI 结构/悬垂审计） |
| 🪜 可打印性审计 (v9.1) | 悬垂角面积统计（α=arccos(−N·b) 工业口径，九桶直方图）+ Fibonacci 球确定性最优摆盘寻优；实测 TPMS 晶格近各向同性=摆盘收益 ±1pp（支撑控制走切片器侧的定量依据） | gcode_slicer_audit F7 十断言（球面积极分解析锚 14.645%/立方体 1/6/critical=89° 方向语义钉/体对角零支撑） |
| 🌊 CFD 交付链 (v9.1) | `--cfd-polyMesh` 直出**可运行 OpenFOAM case**（SIMPLE 稳态字典 + dP/WSS 预埋 + 传质 Robin 壁）+ `cfd-post` Forchheimer 两点分离（K_int=Stokes 截距 μL/(A_box·A)，实测 2.34×10⁻⁹ m² 落骨支架文献带）+ WSS 促矿化窗口诊断 | cae_mesh_audit E 组 11 断言；WSL OpenFOAM v13 foamRun 真跑闭环（GAMG 六面体死锁→PCG 定案在案） |
| 🌀 径向梯度构型 radial-grad (v9.1→v9.2) | 中心膨胀 K/边缘 1 的度规逆映构型（arctanh 径向 + 有理轴向双通道 + 壁厚补偿阈值场，K∈[1,3]）；**v9.2 新增 UI 卡**（视图与工具组：MT 预览 R48 + HD STL 导出 R96 内置水密审计门，与 CLI 逐位同源） | cae_mesh_audit F 组 6 断言 + radialgrad 冒烟 7 断言（toast 实证/竞态回归） |
| 🧩 径向双族分区 region (2026-09-17) | 域内双构型：内区/外区各放一族（如外壳 gyroid+内核 diamond），过渡带 smoothstep 凸组合（同号不变性⟹无额外零面）；两族零面拓扑重组为 surface-nets 结构性非流形（实测 nm 20~52 与 blend 无关）→ MT 管线提取（radial-grad 先例同机理）；UI 卡与 CLI `mesh --region-inner` 同源；rSplit 端点=单族字节级退化锚 | probe_region 10 断言（退化锚/解析锚/连续性/同号不变性）+ region 冒烟 6 断言（CLI 实测矩阵 8/8 watertight） |
| 🔺 双提取器格局 (v9.1) | **Marching Tetrahedra**（6-tet 分解/边共享顶点/corner 正则化——不光滑场的免疫提取器，radial-grad 专属管线五 K 档全水密产出）与 surface-nets（光滑场主力）并存 | cae_mesh_audit F6 球锚（水密 + 4π/3 偏差 0.13%@R48） |
| 🧪 高保真 CAE 管线 `sim/` (2026-10-28 ~ 11-16) | Python 隐式场 → Gmsh HXT **C3D10** 二阶四面体 → **ABAQUS 静态/显式 FEA 标定**（network gyroid $E^*/E_s=0.9914\bar{\rho}^{2.2028}$ / diamond $0.7871\bar{\rho}^{2.0709}$ STL 实测口径；T4 独立盲测偏差 $-1.07\%$，实测 $\bar{\rho}$ 口径 $<0.3\%$；35 份标定 ODB 曲线归档 `sim/csv_archive/`）+ **WSL OpenFOAM v13 CFD 渗透率标定**（通透池压差驱动，$K_{\text{true}}=0.442\varepsilon^{3.17}$，$k_2$ 修正因子 $0.9594$ / $k_3$ 实测验证 / $K_\infty=0.1342\text{ mm}^2$ 渐近参考 / STL 实测 $S_v$ 重算 Kozeny $9.6\to 13.5$）+ **DSH 三栏 CAE 工作台与 `cae-daemon` 本地桥**（四级保真度对标矩阵 [cfd-multifidelity-report.json](docs/cfd-multifidelity-report.json)） | `agent_bridge_audit` 53 断言（满配档）+ `harness_ui_check` 38 断言；权威文档 [fea-calibration.md](docs/fea-calibration.md) · [cfd-calibration.md](docs/cfd-calibration.md) · [cfd-k-curve.csv](docs/cfd-k-curve.csv) |

> 📝 **Release Notes**：**[v1.0.0（版本纪元重置·稳定序列起点）](docs/releases/RELEASE_NOTES_v1.0.0.md)**｜[v9.1.0](docs/releases/RELEASE_NOTES_v9.1.0.md)（双提取器/CFD 链/可打印性审计）｜[v9.0.0](docs/releases/RELEASE_NOTES_v9.0.0.md)｜[v8.0.0](docs/releases/RELEASE_NOTES_v8.0.0.md)（中英双语明细）｜[v7.0.0](docs/releases/RELEASE_NOTES_v7.0.0.md)｜[v6.0.0](docs/releases/RELEASE_NOTES_v6.0.0.md)｜[v5.0.0](docs/releases/RELEASE_NOTES_v5.0.0.md)｜[v4.0.0](docs/releases/RELEASE_NOTES_v4.0.0.md)｜[v3.0.0](docs/releases/RELEASE_NOTES_v3.0.0.md)
>
> 📖 **实战指南**：[《TPMS 科研与增材制造实战指南》](docs/WORKFLOW_GUIDE.md)——
> 端板压缩试验流程、切片参数建议、snappyHexMesh 配置范例、PyVista 二次后处理。
> ⚡ **5 分钟出件**：[QUICKSTART](docs/QUICKSTART.md) ｜ [**你的 10 分钟**](docs/YOUR_10_MIN.md) ｜ 🤝 [CONTRIBUTING](CONTRIBUTING.md) ｜ [上机操作卡](docs/LAB_ONE_PAGER.md) ｜ [诚实边界](docs/HONESTY_BOUNDARIES.md) ｜ [回归矩阵](docs/regression-matrix.md) ｜ [**项目总览**](docs/PROJECT_INVENTORY.md) ｜ [文献带偏差卡](docs/LIT_BAND_CARD.md) ｜ [路线图](docs/ROADMAP.md) ｜ 🛡️ [SECURITY](SECURITY.md)

- 单文件版（在线）：GitHub Pages 自动部署，访问站点首页即可。
- 单文件版（本地）：`docs/index.html` 落地页 → `docs/app.html` 主应用（Three.js 本地 vendor 打包，无构建）——功能冻结于 8 族经典（file:// 双击即玩是其独有交付形态，工程版 dist 不支持 file://）。
- 工程版：`cd tpms/tpms-platform && npm install && npm run dev` → http://localhost:5173。
- 已通过多轮审计：`tsc` 0 错 / `vite build` 成功 / 浏览器冒烟 0 报错；`run_ci_suite` 顶层调度 50 道（运行结果见 CI）（口径：39 道行为审计 + `ui_jump_check` 快检 + `docs_consistency_check` 文档一致性 + `run_all` UI 聚合 + `harness_ui_check` 驾驶舱 E2E + agent selftest/schema_check/llm_provider_selftest/agent_bridge_audit/llm_driver_selftest 五项 Agent 门 + `guard_audit` 元门 + `strut_exit_audit` 桁架跨出口矩阵门）。
- 快速自检（秒–分级，适合提交前/面试前）：`node tpms/agent/schema_check.mjs --fast`（契约/静态/拒收，GUARD 40）· `node tpms/.verify/docs_consistency_check.mjs`（文档数字一致性 349 断言，GUARD 313）· `node tpms/agent/sync-publish.mjs --check`（博客粘贴版未漂移）；完整几何对拍用无参 `schema_check.mjs`（约 5–10 min）。
- **60 秒自证（访客/面试官，无需 npm install——以下两门纯 node:fs 零依赖）**：

  ```bash
  git clone --depth 1 https://github.com/zhaoliuxin926-ux/tpms-explorer && cd tpms-explorer
  node tpms/.verify/guard_audit.mjs            # 元门：审计门禁自体（恒真扫描+GUARD 账实，~2s）
  node tpms/.verify/docs_consistency_check.mjs # 文档数字一致性 349 断言（README↔代码↔GUARD 对拍，~10s）
  ```

  50 门不是徽章嘴说的——这两条命令让你亲眼看到门禁在审计门禁自己。

---

## 🗂 开发 / 协作辅助（不参与交付）
- `agent_memory/`（根）—— 跨设备交接文档：progress / context / machine-facts（2026-10-26 起随仓库跟踪，任何设备 clone 即得开工指引）
- `collab/` —— 多 Agent 异步协作黑板：任务审计报告、技术辩论纪要、处置记录
- `plans/` —— 分批实施计划与调研沉淀（随仓库跟踪）
- `tpms/.verify/` —— 自研审计门禁（39 道）+ Playwright UI 回归脚本
- `tpms/.zcode/plans` —— 计划文件
- `.git` / `.gitignore`

---

## 📌 备注
- 目录布局（2026-07-24 起）：单文件版交付在仓库根 `docs/`（GitHub Pages 源目录），工程版源码与项目记忆在 `tpms/` 子目录（`tpms-platform/` / `agent_memory/` 等），见上方目录树。
- 根目录仅保留工作区导航 `README.md`。
