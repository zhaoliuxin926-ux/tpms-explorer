# OWNER PLAYBOOK · 项目总控与骨支架仿真速通手册

> 写给**项目负责人本人**（材料工程研二 · 仿生骨支架压缩 + CFD 课题）。
> 全部数字、路径、口径均核对自本仓库真实文件；相对链接均可点击跳转。
> 产品版本 **v1.5.0**（`desktop/package.json` 包版本 1.5.0，2026-12-24；此前记作「v1.5 里程碑 · W1/W2 双机对齐收官」的工作已包含在内）。

---

## 1. 软件五层全景地图

一句话：**同一套前端，五层各管一段**——浏览器看几何、桌面壳管工程、CLI 管出网格、CI 管别写坏、Python 管真仿真。

```mermaid
flowchart TB
  subgraph L1[Web 前端 tpms/tpms-platform/src]
    UI[index.html 31 面板]
    CTRL[controllers/ 六控制器]
    CORE[core/ physics/ geometry/]
    UI --> CTRL --> CORE
  end
  subgraph L2[Electron 桌面壳 desktop/]
    MAIN[main.mjs 安全 IPC + 静态 HTTP]
    PRE[preload.cjs 白名单 tpmsDesktop]
    MAIN --> PRE
  end
  subgraph L3[预编译 CLI 内核 tpms/agent]
    CLI[tpms.mjs mesh/estimate/pareto]
    LOD[core-loader.mjs + tpms-core.bundle.mjs]
    CLI --> LOD
  end
  subgraph L4[CI 验证层 tpms/.verify]
    CI[run_ci_suite.mjs 50 门]
    P2[scaffold_p2_check.mjs]
  end
  subgraph L5[Python 离线仿真 sim/]
    P0[p0_generate]
    P1[p1_mesh / p1_geom_check]
    P2B[p2_static_setup / p2_extract_csv]
    P3[p3_fluid_domain]
    P4[p4_comsol_setup]
    P0 --> P1 --> P2B
    P0 --> P3 --> P4
  end
  L2 -->|加载 resources/app-ui| L1
  L2 -->|TPMS_PREBUNDLED_CORE + spawn 参数数组| L3
  L4 -.回归守护.-> L1
  L2 -->|算例包 scaffold.stl| L5
```

| 层 | 位置 | 职责 | 调用链 |
|---|---|---|---|
| ① Web 前端 | [`tpms/tpms-platform/src/`](../tpms/tpms-platform/src/) | 3D 设计、标定带、制造检查、导出中心 | 六控制器：`controllers/agent-controller.ts`（NL/Agent）、`export-controller.ts`（导出/水密门）、`scaffold-sim-controller.ts`（骨支架工作台）、`sidebar-controller.ts`、`sim-controller.ts`、`wizard-controller.ts` |
| ② 桌面壳 | [`desktop/main.mjs`](../desktop/main.mjs) · [`desktop/preload.cjs`](../desktop/preload.cjs) | 原生菜单、`.tpmsproj`、IPC 白名单、进程内 HTTP（避开 `file://` 3D 遮罩） | `webPreferences`: `contextIsolation` + `sandbox`；子进程 `shell:false` 参数数组 |
| ③ CLI 内核 | [`tpms/agent/tpms.mjs`](../tpms/agent/tpms.mjs) · [`tpms/agent/core-loader.mjs`](../tpms/agent/core-loader.mjs) | 水密 STL / 估算 / Pareto / 高清引擎 | 开发态 rolldown 实时编译；独立包用 `tpms-core.bundle.mjs`（冷启动约 **150 ms**） |
| ④ CI 验证 | [`tpms/.verify/run_ci_suite.mjs`](../tpms/.verify/run_ci_suite.mjs) | **50 门**全量回归（含 `docs_consistency_check.mjs` 文档数字哨兵） | `node tpms/.verify/run_ci_suite.mjs` |
| ⑤ 仿真管线 | [`sim/p0_generate.py`](../sim/p0_generate.py) … [`sim/p4_comsol_setup.py`](../sim/p4_comsol_setup.py) | ABAQUS 显式压缩 + OpenFOAM/COMSOL 流体 | 算例包内 `run_abaqus_compression.bat` / `run_cfd_openfoam.sh` / `run_cfd_comsol.bat` 预填 |

---

## 2. 仿生骨支架物理与仿真速通

### 2.1 形态学三件套（先看图，再定参数）

| 指标 | 大白话 | 仓库口径 |
|---|---|---|
| **BV/TV** | 骨/固相体积分数 | `bone-morphometry.ts`：固相体素 / 总体素 |
| **Tb.Th** | 骨小梁（壁）厚度 | 2 × 固相内 EDT 均值 × 体素 mm |
| **Tb.Sp** | 小梁间隙（孔径） | 2 × 孔隙内 EDT 均值 × 体素 mm |

- **适宜孔径带 300–800 μm**（骨长入常用工程参考）：制造检查结果区的孔径直方图上画了参考带与 P50。
- 出图：制造检查完成后，同卡片可「导出形态学 CSV / 分布图 PNG」（见 [`scaffold-sim-controller.ts`](../tpms/tpms-platform/src/controllers/scaffold-sim-controller.ts)）。

### 2.2 Gibson-Ashby 标度律（粗算先用这个）

相对密度 ρ̄ 增大 → 模量、强度按幂律上升；代理公式在 [`gibson-ashby.ts`](../tpms/tpms-platform/src/physics/gibson-ashby.ts)。注意与 **T4 实测标定**的口径差（下表）。

### 2.3 ISO 13314 压缩四指标

| 符号 | 含义 | 提取 |
|---|---|---|
| $E^*$ | 弹性模量 | Toe 补偿后线性段斜率 |
| $R_{p0.2}$ | 规定塑性应变 0.2% 应力 | 0.2% 塑性偏置 |
| $\sigma_{pl}$ | 平台应力 | 屈服后平台窗均值 |
| $W$ / $\varepsilon_d$ | 吸能 / 密实化应变 | 应力-应变积分；η 内部极值 |

内核：[`experimental-fit.ts`](../tpms/tpms-platform/src/physics/experimental-fit.ts)（试样协议见 [PHYSICAL_TESTING_PROTOCOL.md](../PHYSICAL_TESTING_PROTOCOL.md)）。

### 2.4 T4 真标定锚（Gyroid k=2 · ABAQUS Explicit）

来源：[docs/fea-calibration.md](fea-calibration.md)「T4 EXPL 三点」。

| 孔隙率 | $E^*$ (MPa) | $R_{p0.2}$ (MPa) | $\sigma_{pl}$ (MPa) |
|---|---:|---:|---:|
| p70 | 133.1 | 2.768 | 4.987 |
| **p60** | **253.2** | **5.051** | **9.442** |
| p50 | 416.0 | 8.117 | 16.840 |

- 代理偏差：$R_{p0.2}$ 三点同号约 **+8.6% / +9.4% / +11.0%**（顺序 **p70 / p60 / p50**；**维持不升档**，按预注册规则）；平台应力三点带内。
- **准静态判据**：动能/内能 KE/IE **< 5%**；**T = 5 ms** 口径稳定（T=10/20 ms 漂移 <2% 实测）。

### 2.4b PBC 全周期均质化与有限尺寸效应锚点

来源：[docs/fea-homog-pbc.md](fea-homog-pbc.md)（W1 自工位机只读收编）。

| 量 | 值 | 口径 |
|---|---|---|
| Gyroid PBC 幂律 | **E⟨100⟩/E_s = 0.9057·ρ^2.1328** | 全周期单胞（FANS `cell` 口径，network，⟨100⟩，ρ∈[0.3, 0.5]） |
| Diamond PBC 幂律 | **E⟨100⟩/E_s = 0.7137·ρ^1.9815** | 同上 |
| Gyroid 自由侧面刚度比（k=1/2/3/∞） | **74.6% / 86.2% / 90.1% / 100%** | FANS 裸 `rod` 系列（ρ≈0.298，`void_ratio→0` 线性外推）vs 单胞 `E_cell` |

要点：T1 律=k2 有限块口径，对无限介质约 0~4% 上偏；⟨100⟩ 取向最软；自由侧面亏损近似 ∝ 1/k。

### 2.5 流体侧锚（Darcy + Forchheimer + WSS）

来源：[docs/cfd-wss-window-caliber.md](cfd-wss-window-caliber.md)。

| 量 | 值 | 口径 |
|---|---|---|
| 渗透率 $K$ | **0.11515 mm²**（T3 OF13） | T4 COMSOL MPh 双解 0.11472 mm²，差 **0.4%** |
| Forchheimer $\beta$ | **500–583 m⁻¹** | COMSOL 三点二次律 |
| WSS 适宜窗口 | **29.4%** | OF 面元口径可引单值 |

---

## 3. 五个真实排雷工程故事（皆有 commit 实录）

### ① Electron `file://` 把 3D 盖死

**现象**：双击打包版后全屏「请通过本地服务器打开」遮罩，WebGL 不起。
**根因**：ES Module / Worker 在 `file://` 下被浏览器策略拦住。
**修法**：[`desktop/main.mjs`](../desktop/main.mjs) 起**进程内回环 HTTP**（`127.0.0.1:0` 随机端口，只服务 `resources/app-ui`），`loadURL` 替代 `loadFile`；`will-navigate` 收紧同源。
**教训**：桌面壳永远不要用 `file://` 加载现代前端。

### ② IPC 路径越界 + `escapeXml` 空转义 XSS

**现象**：`setProjectLabel` 会对渲染进程字符串 `allowPathRoot()`；`exportFile` 文件名可带 `../`；SVG 图例把 `<img onerror=1>` 原样吐出（`escapeXml` 替换成自身，等于没换）。
**修法**：主进程仅原生对话框可写 `projectPath`；`path.basename` 强制 + 拒 `..`；`escapeXml` 真实实体转义；`runGeomCheck` 严格 `rel` 正则。
**教训**：**任何**来自渲染进程的路径/文件名，必须 basename + 白名单正则 + `normalizeSafe`。

### ③ `baseGeo` 双真源 + 导出 fail-closed 水密门

**现象**：`main.ts` 与 `app-context.ts` 各持一份 `baseGeo`，导出侧恒读 `null`；浏览器 128 帽内菱形 k=5 网格非水密仍可导出。
**修法**：`baseGeo` 单源到 `app-context`；导出前 `auditMeshIndices` 三硬指标（开放边/非流形/退化面）任一非零即拒；**390 案**导出门矩阵（[`export-gate-matrix.json`](../tpms/tpms-platform/src/core/export-gate-matrix.json)，2026-11-28）驱动推荐文案；桌面端拦截卡一键「本机高清引擎」。
**教训**：可变状态必须单源；交付物出口必须 fail-closed。

### ④ 预编译核心 → 真独立桌面包

**现象**：打包版若仍 rolldown 编译 TS，需源码树，冷启动慢且易碎。
**修法**：[`desktop/scripts/bundle-core.mjs`](../desktop/scripts/bundle-core.mjs) 复用 `core-loader.buildCoreEntryCode()` 单源清单，产出 `desktop/generated/tpms-core.bundle.mjs`；独立态 `loadCore()` 直接 `import` 该文件（**~150 ms** 冷启动）；`TPMS_PREBUNDLED_CORE` 由主进程自动注入。
**教训**：导出符号清单只能有一份；打包产物与开发态走同一入口函数。

### ⑤ 对抗审查里的静默陷阱（历史案）

- **WebGPU 静默回退**：GPU 失败不得假装算完——CPU 同源管线接管并如实提示状态行。
- **奇偶网格共振**：谐波族在特定分辨率薄壁自触，导出门矩阵用数值钉住 fail-closed，不靠“看起来像网格”放行。

---

## 4. 研二骨支架课题日常 SOP

1. **启动桌面端**
   ```bash
   cd desktop && npm install && npm run desktop:dev
   # 或免安装：cd desktop && npm run desktop:build:dir
   #   → desktop/release/win-unpacked/TPMS Explorer.exe
   # 便携 zip：npm run desktop:pack:zip
   ```
2. **3 分钟场景向导** → 选「**骨科多孔支架**」→ 填 $E^*$、渗透率 κ、最小壁厚 → Top-3 候选 → 制造检查 → 交付包（见 [QUICKSTART.md](QUICKSTART.md)）。
3. **制造检查**：侧栏「制造几何检查」→ 运行 → 看孔径/壁厚直方图（P50 + 300–800 μm 带）→ 导出 CSV / PNG 论文图。
4. **一键 FEA/CFD 算例包**（桌面端「骨支架仿真工作台」）
   - 生成 `sim-cases/<name>/`：`scaffold.stl`（水密 fail-closed）+ `case-manifest.json` + `run_abaqus_compression.bat` + `run_cfd_openfoam.sh` + `run_cfd_comsol.bat`；
   - 点「Gmsh 网格质检」跑 [`sim/p1_geom_check.py`](../sim/p1_geom_check.py)（大网格约 1 min 量级）。
5. **拷到工位机跑真仿真**
   ```bat
   set TPMS_SIM_DIR=D:\GITHUB\tpms\sim
   run_abaqus_compression.bat
   ```
   （脚本已预填 `ROOT`/`TPMS_SIM_DIR`，可覆盖；**启动 ABAQUS 前已剥离 key 类环境变量**。）
6. **CSV 拖回桌面端** → 「多组压缩曲线对比」→ 出 SVG 对比图 + $E^*$/$R_{p0.2}$/$\sigma_{pl}$/$W$ 汇总表 → 导出 PNG / Markdown。

---

## 5. 待办备忘

| 项 | 说明 | 状态 |
|---|---|---|
| **工位机 PBC 合流** | `qi-workstation`（`D:\GITHUB\tpms`）上 11 处 PBC 均质化资产 | **已于 W1 收编入库**（`docs/fea-homog-pbc.md`、`sim/homog/`、`sim/p2_force_balance.py`、`sim/p2_static_setup.py --distortion-control` 等）；W2-B 按 stash 备份 + `--ff-only` 双机对齐 `6a39719`，工位机 5 工具链全绿 |
| Rp0.2 系统性 ~10% 偏移 | 三点同号，归因卡待外裁 | 维持不升档，见 [fea-calibration.md](fea-calibration.md) |
| 完整 50 门 CI 于 v1.4 终局 | 见本文 §4 与交工报告 | 本地实跑记录在案 |

---

## 附：速查命令

```bash
# 桌面
cd desktop && npm run desktop:dev
cd desktop && npm run desktop:build:dir && npm run desktop:pack:zip
cd desktop && npm run desktop:smoke -- --unpacked

# CLI 高清网格（浏览器 128 帽之外）
node tpms/agent/tpms.mjs mesh --type gyroid --porosity 0.75 --resolution 96 --periods 4 --out demo.stl

# 门禁
node tpms/.verify/run_ci_suite.mjs          # 50 门
node tpms/.verify/scaffold_p2_check.mjs     # P2 专项
node tpms/.verify/docs_consistency_check.mjs
```

更多：[WORKFLOW_GUIDE.md](WORKFLOW_GUIDE.md) · [QUICKSTART.md](QUICKSTART.md) · [PHYSICAL_TESTING_PROTOCOL.md](../PHYSICAL_TESTING_PROTOCOL.md)
