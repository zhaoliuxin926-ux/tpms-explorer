# progress — 当前任务进度

## 🔖 v1.5.0 终态与真开放项清单（2026-12-24 · v1.4.0 收口 → v1.5.0 长期打磨批）

新会话先读这一节。本节只列**仍未解决**的开放项与待拍板决策；风险类条目的原句在 `bugs.md` 顶部同名清单，这里只给索引。上一版清单（v1.4.0 终态，2026-12-22）见提交 `33b0fd5`；更早的开工指引与队列在 `archive/progress_2026-12-mid.md`。本批计划文档在仓库外（`C:\Users\Administrator\.gemini\antigravity\brain\dcbfa362-4233-43df-8327-eb3344f92be5\v1.5_long_horizon_polishing_plan.md`，P0–P5 六段），其中 D1–D5 五个决策点均按推荐默认方案批准：D1 单轨语义化 tag；D2 选 (a) 改真 mm 语义；D3 phononic-bandgap 维持探索代理、不改公式；D4 保留 `periods` 默认、未传时显眼告警；D5 把 B2 纳入 P4 并预注册 3% 门槛。状态更新以「【12-24】」标注。

### 一、终态（截至本批）

- **代码位置**：`main` = `33b0fd5`（= `origin/main` = tag `v1.4.0`）+ 本地六个分阶段提交 `8097fa0`（P1 几何与交付封顶）→ `ff35c81`（P3 Comparison Lab 性能 + CI / 慢机加固）→ `f7aba4b`（P2 几何语义收口）→ `153b5fa`（P4 B2 文档）→ `da09af7`（P5 受控拆分 + 升版 + 账本）→ 推送前轻量收口提交（本文件所在的提交），**全部未推送、未打 `v1.5.0` tag**；独立终验（Antigravity）已过，等用户复核收口提交后授权推送。
- **版本口径**：产品号 **v1.5.0**（树内：两个 `package.json`、导出头 12 处、BibTeX、README 徽章）；`docs/releases/RELEASE_NOTES_v1.5.0.md` 定稿；**tag 未打、未发布**。`v1.4.0` 的附注 tag 已于 2026-12-23 打在 `33b0fd5` 并推送（功能别名 tag 属双轨体系，本版未打）。竞赛视频口播的「v1.6」问题不变（工作轮次标签，见 D 节）。
- **v1.5.0 收录的内容**：以发行说明为准——新能力 3 项（水平集容器掩码 / 弯曲半径改真 mm / CLI 物理尺度缺省告警）、修复 4 项（STRUT-1 / R3-2 / C1 / Comparison Lab 回填的主线程长任务）、`main.ts` 拆出三个控制器模块（5,261 → 3,727 行）、CI 拆作业与慢机加固、FEA 标定适用域的 k3 实测复核（B2，不升级）。
- **本批实测**（宿舍机 i5-11400H / 8 GB / Node 26.3.1 / Chrome 159 + Playwright 1.61.1）：
  - 受控抽出：`tsc --noEmit` 0 错、编译器未使用 / 未公开诊断 0；三个模块搬走的代码逆向机械改写后与原位逐字符相同（编排 540 行、分析卡 10 块 847 行）；三条接线均为 `main.ts` 顶层语句；平台单测 15 / 15。
  - 运行期对拍：旧部署物 vs 新构建的 7 张分析卡冒烟 A/B，24 个结果字段逐一相同（含 4 张 canvas 的像素哈希；当时是一次性脚本，【12-24】其中「7 张卡逐一触发」已收编为常驻门 `tpms/.verify/analysis_cards_smoke.mjs`，14 断言，实测 14 / 14、约 125 s）；水平集「演化 10 步 → 应用到视口」在内建立方 / 内置圆柱 / 外部容器下通过（应用后 1609 / 1620 / 1832 顶点），控制台零错误。
  - 门禁：50 门套件（`CI_JOBS=2`，约 39 min）在 12-24 推送前收口所在工作树整轮复跑 **50 / 50**、零超时击杀（上一轮 49 / 50 的唯一红项 `gcode_slicer_audit` F5 / F5b 已销账，该门 40 / 0）；Linux 专项 11 项本机同序实跑 **11 / 11**——前 10 项 10 / 10 跑在收口之前的工作树（`check_delivery_test` 80 / 0、`delivery_zip_e2e` 8 / 0、`scale_consistency_check` 84 / 0、`scale_ui_e2e` 11 / 0、`mesh_container_units_check` 17 / 0、`build_binding_e2e` 13 / 0、`export_snapshot_e2e` 14 / 0，另 `scenario_contract_check` / `wizard_card_check` / `delivery_consistency_check` 通过；其后平台源码与部署物未再改动），第 11 项 `analysis_cards_smoke` 14 / 14；`docs_consistency` 349 / 0、`guard_audit` 2 / 0、`schema_check` 122 / 0。
  - 交付物：`check_dist_parity` 38 files 一致；`docs/platform` 38 文件、零 map、主包唯一（`index-gE3M2wOu.js`）；`schema_check` 122 / 0；游离 `.stl` = 0。
  - 桌面（gitignored，仅本机）：`desktop/release/TPMS Explorer Setup 1.5.0.exe`（82,688,497 B，NSIS）与 `TPMS-Explorer-v1.5.0-win-x64.zip`（116,109,061 B）；最终 `win-unpacked` 上 `desktop:smoke --unpacked` 16 PASS / 0 FAIL。v1.4.0 的旧安装包与 zip 同目录并存。
  - **未验证**：真实 GPU；远端 CI（`linux-delivery-e2e` 11 项含 12-24 新增的分析卡冒烟步骤、Node 22 上的单测步骤）——本地提交未推送。
- **B2（gyroid k3 R20 p60 cs4mm，工位机，预注册判读）**：同口径（T4 EXPL，k2 p60 基线 253.22 / 5.051 / 9.442 MPa）下，无 DC 运行在 43.6% 截断（能量审计认证 true、反力平衡 WARN），同网格加畸变控制的证书运行到达 45.0%（COMPLETED）；证书 DC-iii / DC-ii / DC-iv 全 PASS（另 DC-i、DC-v PASS）→ 按预注册附录 A 取无 DC 数值：E\* 266.90 MPa（**+5.40%**，HISTORY 配对 +4.62%），超出 3% 门槛；Rp0.2 +4.22%（对 T1 律偏移 +14.03%，k2 +9.42%，判带外）、平台应力 +5.84%。**「适用域 k ≥ 2」不升级**；周期数与试样尺寸（8 → 12 mm）同变不可分离，k3 偏高的方向与刚度侧 PBC 分析对 T4 口径的预期相反（候选：惯性，未确认）。预注册原件 sha256 `08227078…`，规则先于数据。明细见 `docs/fea-calibration.md`「B2 k 收敛单点实跑」。【12-24】Antigravity 独立复核接受附录 A 证书路径，B2 判读定案。
- **工位机卫生回执**：两次求解与两次后处理均经计划任务启动，启动器 / 后处理日志记录 `stripped_names=3 remaining=0`；作业转储的 `.env` 仅 1 个（无 DC 作业，267 行，密钥类变量名命中 0），已删除，`sim\` 与仓库根 env 样文件 0；2 个 ODB（17.56 + 20.67 GB）、3 个计划任务、3 个启动器、`b2_tmp/` 与本批临时日志已清理（Explicit 运行中间文件 `.abq` / `.pac` / `.mdl` / `.stt` / `.res` 约 4 GB 未动，不在清理授权内）；`git status --short` 空；`stash@{0}` = `190efd92…` 完好；账本 `sim/out/jobs.jsonl` 9 → 11 行，预注册原件留 `sim/out/b2_prereg.md`。

### 二、真开放项（未解决）

#### A. 平台代码 / 算法

- **风险条目原句在 `bugs.md` 清单 A 节**：SOLVE-1（残余：割线校正仍单步、不查拓扑）、R3-3（球壳显示档不可交付）、R3-8（显式低分辨率分析帧短暂落低清）、R3-7 未动两项（GLB 按毫米写、`misorientedEdges` 为索引空间观测值）；R3-2 残余（内置圆柱壁面 ≤ 1 体素外凸）；R3-9 残余（自然语言助手走水平集的路径未接容器掩码；外部容器下求解器 fail-closed 的界面提示未覆盖）。
- **门禁与 `main.ts` 布局的隐式耦合**（原句在 `bugs.md` A 节末）：以后再搬 `main.ts` 里的代码，先 grep `tpms/.verify/` 里读它的门，搬完逐个核对定界锚。
- → **B3′ 真非同源点（src 批·可选·宿舍机可做）**：`phononic-bandgap.ts` 声速标定 E\*=0.3·E0·ρ̄²（红队 H M3 在案）vs 主口径 0.9914·ρ̂^2.2028——ρ̄=0.4 处 5.28 vs 14.32 GPa（2.71×）、声速/频率整体 ×1.65；头注「低估 ~12.5%」是相对旧 0.38 的过期口径；改动须回归门禁 34 频散锚点（18 断言）+docs/platform 重建。【12-24】D3 维持探索代理、不改公式，此项仍为可选。
- **低优**：UI 屈服显示口径（BASE_YIELD_STRENGTH.polymer=50 vs 标定 σys=55，约 −9%，src 批+产品决策，见 bugs.md）；inverse-design.ts 头注两处过期字样（:7 公式行 `C1·(1−P)²`、:12 `1.02·ρ̄^2.25` 旧口径，下次 src 批顺手）；cae-daemon EXPL 路线未实跑；可选扩展=diamond T4 口径 EXPL 三点（强度侧现仅旧口径两点不入库）；NL 抽屉拖拽手势维持低优。
- 11 月及更早仍开放的登记留在 `bugs.md` 第三节对应各节（本批未迁动）：UI 屈服显示口径（2026-11-29）、FVM 兜底轨双向失真（2026-11-14）、Pareto 扫描域 cs∈[2,5] 无 1（2026-10-24）、2026-10-02 修复轮后仍开放项一节。

#### B. 标定 / 研究（`sim/`）

- **B2 已跑，【12-24】收口为「不升级」**（附录 A 证书路径已由独立复核接受）：见「一、终态」与 `docs/fea-calibration.md`。可选后续（均未做）：「k2、12 mm」对照点（把试样尺寸效应与周期数效应分开）；k4 单点；12 mm 试样上的加载时间敏感性复核（B1 类）。
- **风险条目原句在 `bugs.md` 清单 B 节**：密实化段 EXPL 数据带惯性滞后（出「密实化级」数据须先升级协议）；p50 至 50% 仍观察不到 εd（定 εd 需跑到 >50%）；【12-24 新登记】B1「T=5ms 口径不受惯性污染」只在 8 mm 的 k2 上验证，12 mm 未验证。
- **是否按高分辨率三点重拟合（产品决策）**：是否按高分辨率三点重拟合属产品决策，未动。**决策树（Gemini 答复后）**：答复"维持不升档"→披露定稿闭环／"三点重拟合"→0.54/2.02 换新参数+gibson-ashby.ts 更新（src 批）／"补第四点"→并入 B2（k3 p60 EXPL 一石二鸟）【12-24】B2 已跑但未过收敛门槛，k3 读数不并入标定，「补第四点」一支不成立；卡 collab/gemini/2026-11-29-expl-t4-card.md 待用户代贴。

7. **用户侧**：Gemini 卡 1/2/3 代贴（A 线决策树前置）/ S1 上机解冻 / LLM key 跨源实测 / 博客四待发

9. **【12-04 新增·待拍板】模板反哺批后续**：(a) 四项产品决策见 `docs/fea-homog-pbc.md`「待拍板」——【12-24】第 3 项（fea-calibration 结论表加「T1 律 = 有限 k2 块口径」注记）已落实为文档披露，第 4 项（B2 是否仍跑）已跑并收口；第 1 项（PBC 值入四级对标矩阵）、第 2 项（UI 披露各向异性）仍是产品决策，B2 结果不改变其性质；(b) 密实化级 EXPL 数据的协议升级（现 T=5ms+质量缩放 66–118× 在上翘段有 5–10% 惯性滞后：加长 T／降质量缩放／取顶底均值，三选一或组合）；(c) ~~DC 因果验证（p50 基线 45.0% fatal 点带 DC 复跑）~~（**12-12 W5 已跑·落预注册"≈0"分支**：p50 带 DC 跑到 50.0% 跨过基线 45.0% fatal 点，ALLDC/ALLIE max 4.4e-5%，E\*/Rp0.2/平台差 ≤0.6%、ε≤35% 曲线逐点差 \|max\| 0.75%，反力平衡 PASS 1.34% → "DC 防住翻转"作实用结论，机制表述仍为时间步/质量缩放路径分岔；明细 fea-calibration「DC 因果验证：p50→50% 对照」）；(d) ~~`p2_static_setup.py` 缺省名补应变（两份仅应变不同的 deck 会同名互覆）~~（**12-12 `f0f970a` 已修**：`--strain-tag`/`--out`，缺省路径逐字节不变，32 项离线单测）；(e) 压缩模板其余可借项：`double=both`、固定质量缩放、刚性压板+间隙接触口径、实测 PLA 材料卡——均属协议/产品决策，未动

#### C. CI / 测试

- **风险条目原句在 `bugs.md` 清单 C 节**：CI-2 遗留 2（Windows 作业两个重浏览器门并发）、macOS 作业容量取消、CI 的 Node 22 上单测步骤首跑未验证、CI 作业 `linux-delivery-e2e`（现 11 项，含 12-24 新增的分析卡冒烟步骤）远端未实跑；【12-24 登记·低危】`gcode_slicer_audit` F4 与 `cae_mesh_audit` 写进系统临时目录的文件不清理。
- **宿舍机上不稳的 v1.4.0 浏览器专项**：【12-24】P3 已做慢机加固（`wizard_card_check`、`build_binding_e2e` B7 与 `export_snapshot_e2e` 的超时 60 → 150 s、`schema_check` 超时可覆写），本批在该机器上实跑 `wizard_card_check`（34 s）、`scale_ui_e2e` 11 / 0、`build_binding_e2e` 13 / 0（277 s）、`export_snapshot_e2e` 14 / 0（522 s）全部通过。判定这类失败前仍先跑纯树对照。

#### D. 待拍板决策

1. ~~`gcode_slicer_audit` F5/F5b 的口径~~【12-24 已定案并落地】不回退 P1、不放宽 3%：严格对拍改用闭合的 20 mm 立方盒壳（`mesh` 退出码 0 + 水密 + 包络 = 解析 8000 mm³ 为前置条件，实测偏差 0.96%），不闭合的球壳降为 F5c（只对拍体素计数体积，≤2%，实测 1.17%）；该门 40 / 0。残余边界（球壳与「换面对角线的立方壳」网格不闭合，成因未确认）记在 `bugs.md` A 节。
2. **R3-6 `docs/platform/index.html` 行尾**、**CLI 报告 meshPorosity 口径**（已随 v1.4.0 入树，不否决即维持）：原句在 `bugs.md` 清单 D 节。
3. **版本号口径**：竞赛演示视频的口播与硬字幕首尾两句说「v1.6」，而产品号、导出头、BibTeX 都是 v1.5.0——改口播须整条重录（旁白时长决定各场景节奏），不重录则对外统一解释为「v1.6 是工作轮次标签」。
4. **发布**：推送本批六个本地提交；看 main 的 CI（含 `linux-delivery-e2e` 11 项与 Node 22 上的单测步骤）；打 `v1.5.0` tag、GitHub Release；是否补 v1.4.0 的 GitHub Release。
5. **CI-2 遗留 2**（Windows 作业两个重浏览器门并发）。
6. **密实化级 EXPL 协议升级**（加长 T / 降质量缩放 / 取顶底均值，三选一或组合）与 **三点重拟合 / Gemini 卡 1 代贴**（见 B 节）。
7. **PBC 值入四级对标矩阵 / 平台披露各向异性**（B 节 9(a)）。原「是否把一次性的卡片冒烟对拍收编为常驻门禁」【12-24】已落地（`analysis_cards_smoke.mjs`，挂 `linux-delivery-e2e`）。

#### E. 跨机器 / 环境

- **W5 与 B2 的记录被拆在两台机器上**：文档提交 `676579c` 与 `153b5fa` 引用的数据（`sim/out/jobs.jsonl`、A1 / DC / B2 的 deck、CSV）只在工位机；宿舍机单独不完整。
- **工位机**：`main @ 33b0fd5`（2026-12-23 已 `--ff-only` 同步，工作树干净）；本地分支 `release/v1.4.0 @ 7617eb9` 留着（远端分支已删）；`stash@{0}`（`backup-pre-w2b-sync-2026-12-12`，`190efd92`）**永久保留，不得动**。`gh` token 失效（拉不了 artifact、开不了 PR；`gh run list/view` 匿名可用）。
- **宿舍机**：`gh` 未安装；竞赛成片与录制中间件只在 `sim/out/contest_video/`（gitignored）；`desktop/release/` 下 v1.4.0 与 v1.5.0 两套安装包 / 便携 zip 并存（gitignored，仅本机）；本机 `dist/` 与 `docs/platform` 以本批重建为准（主包 `index-gE3M2wOu.js`）。
- 其余跨机器环境事项（网络转发、外部站点版本等）记在各机工作区级 `agent_memory/`（不入库）。

### 三、下一步

1. 独立终验已过；等用户复核 12-24 收口提交并授权后依次：推送本批（六个提交）→ 看 main 的 CI（50 门三平台 + `linux-delivery-e2e` 11 项）→ 打 `v1.5.0` tag / GitHub Release。
2. 等用户拍板：D 节 2–7（1 已定案）。
3. 可独立推进：B3′（src 批，回归门禁 34）；CI-2 遗留 2；B2 的可选后续对照点（工位机）。

### 四、教训索引（全文在 `archive/progress_2026-12-mid.md` 各指引的「本批教训」与 `archive/bugs_2026-12-mid.md`）

- 第一轮（工程交付离线验收）/ 第二轮（显式尺寸）/ 第三轮（外部容器）/ 补做批 / v1.4.0 升版批：各 4–6 条，其中反复出现的两条——`working/` 下临时副本不要用 `.md` 后缀（文档门扫全仓相对链接）；改求解器反馈口径、改单源文件后必须跑完整模式并重建全部消费面（`docs/platform`）。
- 12-12 W5：定性核对项预注册时要带数值带；工位机 SSH 会话内启动的子进程随会话结束被杀，长求解走计划任务（见铁律速查）；FANS 驱动器三坑（`sim/homog/homog_fans.py` 注释）。
- 12-23~24 v1.5.0 批：
  1. **脚本化改写时，新增语句的落点必须按内容定位并做 AST 顶层语句断言**——按「替换前的行号」插入，会因自下而上的段替换而上移，落进别的方法体里：tsc 合法，加载期从不执行。tsc 与逐字符对拍都不能证明加载期执行，要靠一次运行期冒烟（旧部署物 vs 新构建的 A/B 对拍）。
  2. **读源码文本的门禁与代码布局耦合**：搬 `main.ts` 里的代码前先 grep `tpms/.verify/` 里读它的门，搬完逐个核对定界锚（本批 `manifold_audit`、`parity_math` 各红一次）。
  3. **后台串联脚本的完成标记要写进被轮询的那个日志文件**——只回显到标准输出的标记，等待它的脚本永远等不到。
  4. **ABAQUS 退出码不可信**：求解成功只认 `.sta` 末尾 `THE ANALYSIS HAS BEEN COMPLETED SUCCESSFULLY`；`abaqus python` 步骤只认产物文件存在且可解析。
  5. **预注册的追加规则也要先于数据落笔**：「无 DC 运行被截断」本身会改变判读路径，收口规则在看到任何拟合数值之前追加并记下时间与哈希。
  6. **Git Bash 下按字节截断会切坏 UTF-8**：`grep | cut -c` 切到多字节字符的中间会让整段输出被误解码；读原文用 Read 工具或按字符截断（`[…]`）。
  7. **体积类对拍的参照必须是闭合网格，并把「退出码 + 水密」写进前置条件**（12-24 收口）：F5 拿不闭合球壳网格的发散体积当真值、又不查 `mesh` 退出码，P1 之前在单点取样上「通过」含巧合成分。换基准前先把「容器剖分 × 参数」矩阵扫一遍——同一个 20 mm 立方壳只换面对角线就不水密。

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
