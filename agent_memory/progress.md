# progress — 当前任务进度

## 🔖 v1.4.0 终态与真开放项清单（2026-12-22 · 赛后规整与收口批）

新会话先读这一节。它取代了此前层层叠加的七份「开工指引」（12-20 第一轮 → 12-22 三线合流版）；那些指引连同 12-13 W5 版的下一步队列全文、11-14~12-12 近期摘要已**原样**归档到 `archive/progress_2026-12-mid.md`。本节只列**仍未解决**的开放项与待拍板决策；风险类条目的原句在 `bugs.md` 顶部同名清单，这里只给索引；队列型事项引用的原句逐字未改，状态更新以「【12-22】」标注。

### 一、终态（截至本批）

- **代码位置**：`main` = `6ed237a`（= `origin/main`）+ 本批四个本地提交 `42e6c5e`（T4 点数文案 + 单测钉 + `docs/platform` 重建）→ `78c8762`（单测入 CI）→ `0840438`（发行说明定稿 + README_EN / ROADMAP）→ 账本提交（本文件所在的提交），**未推送**。四支分支全部已含于 main（`git rev-list --left-right --count <分支>...main`，分支独有 / main 独有）：`feat/trae-contest-v1.6` @ `6f365a8` = 0 / 15、`integration/v1.6-on-v1.4.0` @ `7d3d97f` = 0 / 1、`release/v1.4.0` @ `7617eb9` = 0 / 15、`docs/w5-fea-calibration` @ `676579c` = 0 / 21；`git branch -r --merged origin/main` 四支均在列。远端分支**未删**、工位机**未同步**，均等用户授权（命令清单见本批交工报告）。
- **版本口径**：产品号 **v1.4.0**（树内：`package.json`、导出头、BibTeX、README 徽章）；`docs/releases/RELEASE_NOTES_v1.4.0.md` 已定稿（不再是草案）；**tag 未打、未发布**，功能别名 tag 定什么号待拍板。提交历史里的 v1.4-P / v1.5-R / v1.6 / W1–W5 是工作轮次标签，不是产品版本号。
- **v1.4.0 收录的内容**：v1.3.0 之后入主线的产品做减法（三级信息架构 + 3 分钟场景向导）、一源双端 Electron 桌面壳、仿生骨支架科研闭环；12-14 工程版在线体验四件套（60 秒导览 / Comparison Lab 多构型对比 / 内置 T4 实测样本 / 科研报告卡）；12-15 交互打磨批；12-19~21 四轮工程交付 / 显式尺寸 / 外部容器一致性修复与补做批；12-22 两处测试时序修法（`build_binding_e2e` B7 `341a5a2`、B2 `5d91ec1`）。明细以发行说明为准。
- **CI**：`main` @ `6ed237a` 的 run 51055237603（#527，2026-12-22 21:22）三平台全绿（Ubuntu 65.5 min / Windows 61.7 / macOS 29.4）。本批新增的 `ci.yml` 步骤「Platform unit tests (node:test)」在 CI 的 Node 22 上**尚未实跑**（本机 Node 26 实测 14 / 14）。
- **线上**：GitHub Pages 平台页当前是 `7d3d97f` 的构建（`6ed237a` 只改 README，部署物不变）；本批推送后 Pages 会更新为含 T4 点数更正的构建。
- **本批收掉的尾巴**：
  1. T4 点数文案「194–201 点」→「163–201 点（p70 163 / p60 201 / p50 194）」，实际 4 处（任务书列了 2 处；另 2 处是 `index.html` 骨支架工作台注记与 `tour-controller.ts` 导览卡片）；`tests/t4-demo-curves.test.mjs` 新增数据行数钉，单测 13 → 14 例；`docs/platform` 重建同步（38 文件、零 map、主包 `index-CozDgvbc.js`）。
  2. 3 套平台单测接入 `ci.yml` 新步骤「Platform unit tests (node:test)」（Type check 之后，三平台各跑；不进 SCHEDULE，主套件仍 50 门）。
  3. Comparison Lab `applyState` **无需改码**：`scheduleRebuild(false)` 自 v1.4.0 第三轮（T2）起在 `main.ts:2880` 无条件调 `scheduleHdUpgrade()`；旧观察（`6f365a8` 的 `scheduleRebuild` 确无此行）针对的是合并前的 v1.6 分支。真实浏览器实测见下一条。
  4. 发行说明定稿；`README_EN.md`（徽章、四件套、v1.4.0 交付一致性、发行说明链接、单测命令）与 `docs/ROADMAP.md`（口径、v1.4.0 里程碑、近期事项）齐平；根 `README.md` 的「发行说明草案」改为「已定稿，tag 待打」。
  5. 本账本归档瘦身（本节 + `archive/progress_2026-12-mid.md`、`archive/bugs_2026-12-mid.md`）。
- **本批实测**（宿舍机 i5-11400H / 8 GB / Node 26.3.1）：
  - Comparison Lab 回填（真实 Chrome 159 + Playwright 1.61.1，测试用 SwiftShader 软件渲染参数）：17 项检查全过，0 pageerror / console.error。冷启动首屏 settled / 高清档 R61；一键加载经典 3 族后两轮共 6 次「回填到 3D 视口」全部收敛到 settled + 高清档 R61、无降档——第 1 轮（全新构建）每次 Worker 结果 R=[49,61,61]（L2 一次 + 高清两次 = 首帧 + 同 R 一步割线校正），耗时 35 / 38 / 51 s；第 2 轮（回访）4.6–4.8 s、**零 Worker 请求**（命中高清缓存）；回填后三张缩略图均已更新。试验曲线反演面板注记、骨支架工作台注记与日志、60 秒导览卡片文案均为「163–201 点（p70 163 / p60 201 / p50 194）」；p70 / p60 / p50 一键反演出结果（E* 133.1 / 253.2 / 416.0 MPa）。同一脚本此前四次运行在对比台重开或截图处超时中断（主线程长任务所致，见 `bugs.md` C 节），改为等主线程空闲后再操作后通过。
  - 门禁（本批四个提交全部落地后的工作树）：`node --test tpms/tpms-platform/tests/*.test.mjs` 14 / 14；`check_dist_parity` 38 files 一致；`docs_consistency` 349 / 0；`guard_audit` 2 / 0（62 处 GUARD 语句账实一致）；`scaffold_p2_check` 63 / 0；`schema_check` 完整模式 122 / 0；`ui_jump_check` 12 / 0；另 `tsc --noEmit` 0 错、`docs/platform` 零 map 且主包唯一、游离 `.stl` = 0。改动前基线同值（单测 13 → 14 为新增钉；`check_dist_parity` 在改动前因本机 `dist/` 是 12-21 旧构建而红，重建后转绿）。

### 二、真开放项（未解决）

#### A. 平台代码 / 算法

- **风险条目原句在 `bugs.md` 清单 A 节**：STRUT-1（桁架族顶点重合）、SOLVE-1（残余：割线校正仍单步、不查拓扑）、R3-2（容器壁离散外凸）、R3-3（球壳显示档不可交付）、R3-8（显式低分辨率分析帧短暂落低清）、R3-9（外部容器下水平集不可用；内置圆柱容器同样未裁剪）、R3-7 未动两项（GLB 按毫米写、`misorientedEdges` 为索引空间观测值）。
- **四项算法方案（等用户点选，均未实施）**：**四项算法方案已出、均未实施**（交工单 §14.6，等用户点选）：① 桁架族清单顶点数不符——焊接块并掉短边后没压缩 `positions`，留下不被引用的孤儿顶点（改法 A1，3–4 h）；② 壁面外凸——容器外节点被写成常数 `−1e-6`，交点落到壁外第一个格点，恰为 1 体素（改法 B1 写成 `−b`，2–4 h）；③ 圆柱曲面交界——一个 cell 里壁片与 TPMS 片共用一条边、4 面共边（改法 C1 推广焊接块，2–4 h）；④ 水平集初始场写死立方域（改法 D1，4–8 h）。**新发现**：内置圆柱容器下水平集同样没有裁剪（`main.ts:2407` / `:2493`），现有守卫只拦外部 STL 容器。
- → **B3′ 真非同源点（src 批·可选·宿舍机可做）**：`phononic-bandgap.ts` 声速标定 E\*=0.3·E0·ρ̄²（红队 H M3 在案）vs 主口径 0.9914·ρ̂^2.2028——ρ̄=0.4 处 5.28 vs 14.32 GPa（2.71×）、声速/频率整体 ×1.65；头注「低估 ~12.5%」是相对旧 0.38 的过期口径；改动须回归门禁 34 频散锚点（18 断言）+docs/platform 重建
- **低优**：UI 屈服显示口径（BASE_YIELD_STRENGTH.polymer=50 vs 标定 σys=55，约 −9%，src 批+产品决策，见 bugs.md）；inverse-design.ts 头注两处过期字样（:7 公式行 `C1·(1−P)²`、:12 `1.02·ρ̄^2.25` 旧口径，下次 src 批顺手）；cae-daemon EXPL 路线未实跑；可选扩展=diamond T4 口径 EXPL 三点（强度侧现仅旧口径两点不入库）；NL 抽屉拖拽手势维持低优。
- 11 月及更早仍开放的登记留在 `bugs.md` 第三节对应各节（本批未迁动）：UI 屈服显示口径（2026-11-29）、FVM 兜底轨双向失真（2026-11-14）、Pareto 扫描域 cs∈[2,5] 无 1（2026-10-24）、2026-10-02 修复轮后仍开放项一节。

#### B. 标定 / 研究（`sim/`）

下列队列项沿用原编号（5 / 7 / 9），便于对照 `archive/progress_2026-12-mid.md` 第二节；编号 3 里仍开放的决策摘录在其后。

5. **B2 k3 收敛单点（本机可排·~1.5h 求解+网格·无依赖）**：**改走 EXPL 同口径**（原写"Standard 静态"却拿 EXPL 口径的 253.2 作对照=口径错配，且 k2 p60 Standard 从未跑过、归档无该曲线）——`python sim/p0_generate.py --type gyroid --structure network --k 3 --R 20 --por 0.60 --cell-size 4 --out sim/out/rve_real_abq/gyroid_k3_R20_p60_cs4mm.stl`（12mm 盒，每周期分辨率与 k2 R20 相同→单元尺寸不变、质量缩放应与 k2 同级）→ `p1_mesh.py <stl>`（缺省参数，同 k2 p60）→ p2 同 T4 EXPL 参数；预计 ~423k C3D10M（k2 p60 125,446 单元/1536s@4cpus→~86min）、ODB ~19GB（D: 余 203G）；**同口径基线=k2 p60 EXPL（E\* 253.2/Rp0.2 5.051/σpl 9.442，全程零截断）**；**预注册**：|E\*(k3)/E\*(k2)−1|<3% → "适用域 k≥2"升实测结论（fea-calibration 待办 2），Rp0.2/σpl 差并排披露不作门槛；若 Rp0.2 偏移在 k3 仍 ≈+9% → 偏移与 k 无关
（**【12-04 增补】刚度侧 k 效应已由 FANS rod 系列回答**（自由侧面亏损 k1/k2/k3 = −25.4/−13.8/−9.9%，docs/fea-homog-pbc.md）——B2 剩余价值在强度侧）

- **风险条目原句在 `bugs.md` 清单 B 节**：密实化段 EXPL 数据带惯性滞后（出「密实化级」数据须先升级协议）；p50 至 50% 仍观察不到 εd（定 εd 需跑到 >50%）。
- **是否按高分辨率三点重拟合（产品决策）**：是否按高分辨率三点重拟合属产品决策，未动。**决策树（Gemini 答复后）**：答复"维持不升档"→披露定稿闭环／"三点重拟合"→0.54/2.02 换新参数+gibson-ashby.ts 更新（src 批）／"补第四点"→并入 B2（k3 p60 EXPL 一石二鸟）；卡 collab/gemini/2026-11-29-expl-t4-card.md 待用户代贴，12-02 核对尚无答复文件。

7. **用户侧**：Gemini 卡 1/2/3 代贴（A 线决策树前置）/ S1 上机解冻 / LLM key 跨源实测 / 博客四待发

9. **【12-04 新增·待拍板】模板反哺批后续**：(a) 四项产品决策见 `docs/fea-homog-pbc.md`「待拍板」（PBC 值入四级对标矩阵／UI 披露各向异性／T1 律口径注记入结论表／B2 是否仍跑）；(b) 密实化级 EXPL 数据的协议升级（现 T=5ms+质量缩放 66–118× 在上翘段有 5–10% 惯性滞后：加长 T／降质量缩放／取顶底均值，三选一或组合）；(c) ~~DC 因果验证（p50 基线 45.0% fatal 点带 DC 复跑）~~（**12-12 W5 已跑·落预注册"≈0"分支**：p50 带 DC 跑到 50.0% 跨过基线 45.0% fatal 点，ALLDC/ALLIE max 4.4e-5%，E\*/Rp0.2/平台差 ≤0.6%、ε≤35% 曲线逐点差 \|max\| 0.75%，反力平衡 PASS 1.34% → "DC 防住翻转"作实用结论，机制表述仍为时间步/质量缩放路径分岔；明细 fea-calibration「DC 因果验证：p50→50% 对照」）；(d) ~~`p2_static_setup.py` 缺省名补应变（两份仅应变不同的 deck 会同名互覆）~~（**12-12 `f0f970a` 已修**：`--strain-tag`/`--out`，缺省路径逐字节不变，32 项离线单测）；(e) 压缩模板其余可借项：`double=both`、固定质量缩放、刚性压板+间隙接触口径、实测 PLA 材料卡——均属协议/产品决策，未动

#### C. CI / 测试

- **风险条目原句在 `bugs.md` 清单 C 节**：CI-2 两条遗留（流水线逐候选验收的 60 s 桥请求；Windows 作业两个重浏览器门并发）、CI-1 残余（Linux 专项是否拆成独立作业）、`export_snapshot_e2e` 同样的等待写法、`schema_check` spawnSync 无 timeout、macOS 作业容量取消、CI 的 Node 22 上单测步骤首跑未验证、Comparison Lab 回填后的主线程长任务（软件渲染下放大，观察）。
- **宿舍机上不稳的 v1.4.0 浏览器专项（环境，非回归）**：v1.4.0 的 Linux 专项 10 项中 7 项稳定通过；`wizard_card`、`scale_ui_e2e`（U4/U7/U8）、`build_binding_e2e`（B4③）在该机器上**于纯 `release/v1.4.0` 同样失败或偶发**（纯树对照 4 遍 1 败，失败断言组合相同），失败现场 `#stat-toggle` 的 `data-build-state` 均为 `busy`——测试的静默判定在应用重建链仍处主线程阶段时提前返回，属测试在慢机器上的鲁棒性问题，非本分支引入。
  【12-22】未动；判定这类失败前先跑纯树对照。

#### D. 待拍板决策

1. **四项算法方案**点哪几项（A1 / B1 / C1 / D1，见 A 节）。
2. **R3-1 默认值**、**R3-11 `radius` 单位口径**、**R3-6 `docs/platform/index.html` 行尾**、**CLI 报告 meshPorosity 口径**（已随 v1.4.0 入树，不否决即维持）：原句在 `bugs.md` 清单 D 节。
3. **版本号口径**：竞赛演示视频的口播与硬字幕首尾两句说「v1.6」，而产品号、导出头、BibTeX 都是 v1.4.0——改口播须整条重录（旁白时长决定各场景节奏），不重录则对外统一解释为「v1.6 是工作轮次标签」。
4. **发布**：推送本批；打 `v1.4.0` tag、GitHub Release、功能别名 tag 的号；删四支已合并的远端分支；工位机 `--ff-only` 同步。
5. **CI-2 两条遗留**与 **CI-1 拆作业**（原句在 `bugs.md` 清单 C 节）。
6. **密实化级 EXPL 协议升级**（加长 T / 降质量缩放 / 取顶底均值，三选一或组合）与 **三点重拟合 / Gemini 卡 1 代贴**（见 B 节）。

#### E. 跨机器 / 环境

- **W5 记录被拆在两台机器上**：文档提交 `676579c` 引用的数据（`sim/out/jobs.jsonl` 9 行、A1 与 DC 的 deck、CSV）只在工位机；宿舍机单独不完整。
- **工位机**：检出仍是 `release/v1.4.0 @ 7617eb9`，本地 `main` 停在 `7617eb9`（无分叉，落后远端）；`stash@{0}`（`backup-pre-w2b-sync-2026-12-12`）**永久保留，不得动**。`gh` token 失效（拉不了 artifact、开不了 PR；`gh run list/view` 匿名可用）。
- **宿舍机**：`gh` 未安装；竞赛成片与录制中间件只在 `sim/out/contest_video/`（gitignored）；本机 `dist/` 与 `docs/platform` 以本批重建为准。
- 其余跨机器环境事项（网络转发、外部站点版本等）记在各机工作区级 `agent_memory/`（不入库）。

### 三、下一步

1. 等用户授权后依次：推送本批 → 看 main 的 CI（含新的单测步骤）→ 删四支远端分支 → 工位机 `--ff-only` 同步 → 打 tag / Release。
2. 等用户点选：D 节 1–6。
3. 可独立推进：B2 k3 收敛单点（工位机，约 86 min 求解 + 网格，ODB ~19 GB）；B3′（src 批，回归门禁 34）；CI-2 两条遗留。

### 四、教训索引（全文在 `archive/progress_2026-12-mid.md` 各指引的「本批教训」与 `archive/bugs_2026-12-mid.md`）

- 第一轮（工程交付离线验收）/ 第二轮（显式尺寸）/ 第三轮（外部容器）/ 补做批 / v1.4.0 升版批：各 4–6 条，其中反复出现的两条——`working/` 下临时副本不要用 `.md` 后缀（文档门扫全仓相对链接）；改求解器反馈口径、改单源文件后必须跑完整模式并重建全部消费面（`docs/platform`）。
- 12-12 W5：定性核对项预注册时要带数值带；工位机 SSH 会话内启动的子进程随会话结束被杀，长求解走计划任务（见铁律速查）；FANS 驱动器三坑（`sim/homog/homog_fans.py` 注释）。

## 各线终态（五线全绿或自持）

| 线 | 终态 |
|---|---|
| **CFD 标定线** | 完全自持（三层交付+口径三层+机制证据链，详 11-15 摘要）；**11-21 增 T4 COMSOL 弧**：MPh 全链配方（**已收编入库 sim/mph/mph_t4_fluid.py**——原 working/scratch 仅宿舍机可见，11-21 同步审计发现跨机引用悬空后收编+动量审计范式 sim/cfd/momentum_audit.py 同批入库）、K 双口径双解 0.4% 互证（K=0.11517 mm²）、真 Forchheimer β≈500-583 m⁻¹（β√K=0.19 落 Ergun 带）、WSS 窗口终判 **29.4% 可引**（口径披露 docs/cfd-wss-window-caliber.md） |
| **四级对标** | T1/T2/T3/T4 全量真数据齐（E_eff 包络与 T2 降阶披露详 archive/progress_2026-11-late.md）；**T3 rve1 报告层 ×1000 单位坑已修正执行（05251cd：K=1.1515e-7 m²、ΔP 0.030917/0.309171 Pa、β=null、WSS 改引 OF 面元 4.44 mPa/29.4%）**；T4 流体侧真数据=COMSOL MPh/OF 双解互证（11-29 回填报告 T4_comsol_mph 行）；**T4 固体侧塑性段三点已实跑（11-29/30，EXPL 高分辨率）**：Rp0.2 +8.6/+9.4/+11.0% 维持不升档（归因卡 Gemini）、平台律三点带内、T=5ms 口径稳定（B1）；**12-12 A1 判别点**：旧口径（12.57mm/R24）复跑 E\*=260.78 落 253 带 → 历史 −17% 判为分辨率 artifact 坐实，Rp0.2 偏移同为旧欠采样 |
| **平台线** | Phase 2-5 全链 50 门三平台绿；**11-21 UX 打磨弧**：拦截三段式卡片（blockCard.ts+行动钮竞态修复 awaitNextRebuild）+B6 行为断言钉 fix_check（守卫 30）+NL 气泡重建指示（elapsed 诚实版）+NL 抽屉 45↔85vh+推荐文案程序化派生；fix_check 30/harness 38 PASS；**11-21 深夜~11-22**：安全面三修（11f7bdc：M-1 桥预算 NaN/M-3 枚举裸信任/M-4 导入域钳制）+E5 联合算力预算终局（bfe2832/507ba16：会话级累积红线 32768+重活前物理水位 fail-closed+80% 软警告，selftest 104；首推 parity 红=schema-core 进浏览器 bundle 的单源盲区）；**11-28 导出门矩阵 JSON 化**：26 族×k=1..5×3 孔隙率 390 案实测矩阵落盘 `export-gate-matrix.json`+`export-gate-recs.ts` 派生推荐接入 `main.ts`+`mesh_audit.mjs` 新增 `export_gate_recs_contract` 断言+`index.html` `#cell-size` 提示精简与错字修正；**12-08 交互体验升级**：`gestures.ts`（触控/拖拽手势）+`shortcuts.ts`（键盘快捷键）+`heavy-sim-bridge.ts`/`heavy-sim-worker.ts`（重仿真 Web Worker 桥）接入 `main.ts`/`three-setup.ts`/`index.html` |
| **架构沉淀** | agent-architecture.md + DeepSeek 调研归档 + 37 曲线谱系索引 + 流程铁律（本周期新增五条见下） |
| **外评通道+工具链** | Gemini 咨询在案；三轨网格器全实证（nTop 棱柱/COMSOL MPh 全链/OF snappy 定案）；OF13+COMSOL 6.2 双求解器动量审计范式落地 |

## 铁律速查（本周期沉淀，合并版）

- **动量守恒=跨求解器局部量争议的终审法庭**：控制体必须与力作用面一致（RHS 用流体入口面 A=Q/v_in，非整箱截面）；比面均值对拍强一个层级
- **预注册判读表**：归属判决先写表后提取（防事后合理化；WSS 归属判决全流程实效）
- **预注册的门槛也会错**（2026-12-04）：H6 把「A^U<0.1（各向同性）」当转录检查写进预注册，实测 A^U=0.30 判失败——对称性/已知答案/物理趋势三项证据指向门槛设置不当；处置=如实披露+写明推论，不追改门槛、不据此作废全表。
- **FANS/WSL 三坑**（2026-12-04，详见 sim/homog/homog_fans.py 与 bugs.md）：nproc 须整除 x 向体素数；体素化阈值平票须先量化场值；pkill -f <脚本路径> 会自匹配杀掉发起它的 WSL shell——清理用 PID 或单独命令。
- **playwright JS `waitForFunction` 第二位是 arg 非 options**：时序预算走 waitForSelector 或三参形式（CI CPU 慢机超时教训）
- **解析锚 BC 等价性必须与被测方同构**：体力+周期≠压差短管（入口发展段损失 ~30%）
- **动手前先 grep 现状**：队列项可能已被并行会话落地（批次三主体在役教训），也可能早已修复而未划销（11-30 把 fea-calibration 陈旧待办 3「逆设计 2.70×」原样排进队列，实为 11-01 e1c1733 已修）——待办文字与代码注释都不是证据，核法=同文档后文+`git log -S`+数值探针
- **提交暂存核对**：commit 前 `git status --short`+`git diff --cached --stat` 双核对（1477845 事故）
- **试错时间盒 15 分钟**：超盒必须产出中间证据或停（守望型豁免）
- **钉串穷举验证**：从被钉源码正则提取验证，不凭记忆手抄
- **E2E 预算三件套**：耗时自观测+预算 6-16× 快机基线+80% 预警线；fail-soft safeClick
- **MSYS 路径转换**：wsl 参数 `MSYS_NO_PATHCONV=1`；CRLF 一律 LF 归一交付 WSL；重要脚本一律绝对路径
- **MPh API 链**（COMSOL 6.2）：mph.start→j.component().create("comp1",True)→geom("geom1").create("imp1","Import")→**imp1.set("type","file")**（"stl" 是 6.2 前旧值）；每轮失败读 FlException 消息（=文档）；JInt 二义/空选集静默 0/边界梯度 mean(d()) 详 archive/progress_2026-11-late.md
- **v13 语法断代**：外部声称必实测 ETC（meanVelocityForce/acceleration/surfaceFieldValue regionType 三例在案）
- **构建/历史重写/物理量纲**：见 archive/progress_2026-11-early.md 铁律段（仍有效）
- **单源文件=任何消费面的构建触发器**：src 直引的单源（如 tpms/agent/schema-core.mjs 进浏览器 bundle）一改，全部消费面须同步重建（docs/platform）——"agent 侧不触 platform"假设不成立（507ba16 parity 三平台红事故）
- **推送前查在跑 run**：`gh run list --limit 3` 确认无 in_progress——concurrency cancel-in-progress 会吞掉判别 run（T3 判别 run 44925208856 被取消事故）
- **单平台 CI 红先拉 artifact 日志再判瞬态**：`gh run download <id> -n audit-<os> -D <dir>`（须在仓库目录内执行）读 `ci_gates_<os>.log`；fresh dispatch 单次绿在高方差边界条件下不充分（11-29/30 macOS E5b 三犯：freemem 15% 边界+mock 通道被误守）
- **ABAQUS 启动前剥 key 类环境变量**：`env -u <KEY> … cmd.exe /c "... abaqus.bat ..."`（ABAQUS 把进程环境转储进 `<job>.env`，实证剥除后零转储）；带授权头的 .dat/.msg/.sta/.log 只留 gitignored sim/out
- **工位机长求解须走计划任务**（2026-12-12 W5）：SSH 会话内启动的子进程随会话结束被杀（`Start-Process` 含 NoNewWindow、WMI `Win32_Process.Create` 均不行）；用 `schtasks /create /tn <名> /tr "powershell -NoProfile -ExecutionPolicy Bypass -File <启动器>" /sc once /st 23:59 /f` + `schtasks /run`，事后删任务与启动器。启动器内先剥 key 类环境变量、把"剩余 0"写进 `.launch.log`，再起 `abaqus.bat`；后处理（`abaqus python`）同样先剥。
- **公开仓库的 gh 元数据查询匿名也成功**（2026-12-12）：token 失效只在下载 artifact 时暴露（HTTP 401）——需鉴权的操作前先 `gh auth status`；取不回证据就如实报"未确认"，不绕取凭据、不凭空推断失败原因。

## 归档去向

- **2026-12-12 ~ 12-22**：历次开工指引全文、12-13 W5 版下一步队列全文、近期摘要（11-14 ~ 12-12）——`archive/progress_2026-12-mid.md`；2026-12 三节风险全文——`archive/bugs_2026-12-mid.md`
- **2026-11-17~21 明细**：`archive/progress_2026-11-late.md`（T4 COMSOL 弧 + UX 弧逐批明细：提交号 / 数值 / 坑账 / 九机制矩阵全保留）
- **2026-11-13 及更早**：`archive/progress_2026-11-early.md`
- **2026-10 及更早**：`archive/progress_2026-10.md`
