# progress — 当前任务进度

> ## 🔖 新会话开工指引（2026-12-12 W2-B 双机对齐版）
>
> - **仓库态**：M0→M4 + v1.4 P0→P3 + v1.5 R1→R3 + **W1 工位机 PBC/DC 收编** + **W2-A 工具链真机适配/PBC 反哺** + **W2-B 双机对齐** 全程完成；v1.5 终局 `run_ci_suite` **50/50**、`probe_fp_invariants` **88/88**、`scaffold_p2_check` **32/32**、桌面冒烟 **16/16**。**总控手册**：`docs/OWNER_PLAYBOOK.md`。**执行计划书**：`plans/2026-12-08_精进与桌面应用化执行计划书.md`。
>
> ### 各线终态（五线全绿或自持）
>
> | 线 | 终态 |
> |---|---|
> | **CFD 标定线** | 完全自持（三层交付+口径三层+机制证据链，详 11-15 摘要）；**11-21 增 T4 COMSOL 弧**：MPh 全链配方（**已收编入库 sim/mph/mph_t4_fluid.py**——原 working/scratch 仅宿舍机可见，11-21 同步审计发现跨机引用悬空后收编+动量审计范式 sim/cfd/momentum_audit.py 同批入库）、K 双口径双解 0.4% 互证（K=0.11517 mm²）、真 Forchheimer β≈500-583 m⁻¹（β√K=0.19 落 Ergun 带）、WSS 窗口终判 **29.4% 可引**（口径披露 docs/cfd-wss-window-caliber.md） |
> | **四级对标** | T1/T2/T3/T4 全量真数据齐（E_eff 包络与 T2 降阶披露详 archive/progress_2026-11-late.md）；**T3 rve1 报告层 ×1000 单位坑已修正执行（05251cd：K=1.1515e-7 m²、ΔP 0.030917/0.309171 Pa、β=null、WSS 改引 OF 面元 4.44 mPa/29.4%）**；T4 流体侧真数据=COMSOL MPh/OF 双解互证（11-29 回填报告 T4_comsol_mph 行）；**T4 固体侧塑性段三点已实跑（11-29/30，EXPL 高分辨率）**：Rp0.2 +8.6/+9.4/+11.0% 维持不升档（归因卡 Gemini）、平台律三点带内、T=5ms 口径稳定（B1） |
> | **平台线** | Phase 2-5 全链 50 门三平台绿；**11-21 UX 打磨弧**：拦截三段式卡片（blockCard.ts+行动钮竞态修复 awaitNextRebuild）+B6 行为断言钉 fix_check（守卫 30）+NL 气泡重建指示（elapsed 诚实版）+NL 抽屉 45↔85vh+推荐文案程序化派生；fix_check 30/harness 38 PASS；**11-21 深夜~11-22**：安全面三修（11f7bdc：M-1 桥预算 NaN/M-3 枚举裸信任/M-4 导入域钳制）+E5 联合算力预算终局（bfe2832/507ba16：会话级累积红线 32768+重活前物理水位 fail-closed+80% 软警告，selftest 104；首推 parity 红=schema-core 进浏览器 bundle 的单源盲区）；**11-28 导出门矩阵 JSON 化**：26 族×k=1..5×3 孔隙率 390 案实测矩阵落盘 `export-gate-matrix.json`+`export-gate-recs.ts` 派生推荐接入 `main.ts`+`mesh_audit.mjs` 新增 `export_gate_recs_contract` 断言+`index.html` `#cell-size` 提示精简与错字修正；**12-08 交互体验升级**：`gestures.ts`（触控/拖拽手势）+`shortcuts.ts`（键盘快捷键）+`heavy-sim-bridge.ts`/`heavy-sim-worker.ts`（重仿真 Web Worker 桥）接入 `main.ts`/`three-setup.ts`/`index.html` |
> | **架构沉淀** | agent-architecture.md + DeepSeek 调研归档 + 37 曲线谱系索引 + 流程铁律（本周期新增五条见下） |
> | **外评通道+工具链** | Gemini 咨询在案；三轨网格器全实证（nTop 棱柱/COMSOL MPh 全链/OF snappy 定案）；OF13+COMSOL 6.2 双求解器动量审计范式落地 |
>
> ### 下一步队列（按价值排序，全部标注依赖）
>
> 1. ~~**T3 ×1000 权威数据修正**~~（**11-21 已执行 05251cd**：报告 T3 行 K_m2/ΔP/β/WSS 修正+SI 面核对；11-29 销账批清掉报告 T2 段旧压降残留并回填 T4_comsol_mph 行）
> 2. ~~**EXPL 链塑性段实跑**~~（**11-29 完成+同日第三点**：T4 三点 C3D10M 5ms/2e-7/μ0.3，能量判据三例达目标档 0.5% 级（p60 全程 45% 零截断）；**判读 Rp0.2 +8.6%/+9.4%/+11.0%（前两点带内、p50 越带）→ 维持不升档**（按预注册第三点规则；三点同号 ~10% 偏移归因交 Gemini 卡）；**平台律三点全带内强核验**；**−17% E* 之谜判决=旧 21 点粗曲线口径 artifact**（p60 同律差 −2.8% vs 旧 −14.9%，Explicit E* 律 0.81·ρ̄^2.19 降级历史口径）。明细 fea-calibration.md「T4 EXPL 三点」节+fit-report-expl-t4.md+jobs.jsonl 3 行）
> 3. **A 线·Rp0.2 系统性 ~10% 偏移归因**（三点同号 +8.6/+9.4/+11.0%；卡 collab/gemini/2026-11-29-expl-t4-card.md 待用户代贴，12-02 核对尚无答复文件）。**不等 Gemini 可做的两步**：**A0 零机时自查增补（~20min）**=旧→新同点对照（数据已在 docs/fit-report-expl.md 旧三点 vs docs/fit-report-expl-t4.md 新三点）：T1 律对旧标定点复现差 −2.0%/−1.8%/+0.2%，新链相对旧数据 Rp0.2 +6.5/+7.5/+11.2%、E\* +15.5/+14.3/+18.3%、平台 +1.8/−5.6/+0.2% ⇒ **偏移=旧→新数据位移，律拟合误差排除**；余下二选一（旧 21 点欠采样 vs 试样/网格口径 12.57→8mm）由 **A1 判别点裁决（本机·~40-60min 机时·建议首做）**：旧口径 p60（k2 R24 无 --cell-size=12.57mm 盒，~212k 单元）p0+p1 确定性再生，其余参数与 T4 EXPL 逐位同（0.45/5ms/2e-7/μ0.3，FIELD 200+HISTORY 2000）；**预注册（出数前落笔）**：E\*(复跑) 落 253±5% → 分辨率 artifact 坐实（卡 2 判决成立），Rp0.2≈5.05 → 偏移同为旧欠采样；落 222±5% → **卡 2 判决翻案**（试样/网格口径效应，公开文档结论须改写）；两带之间 → 两因并存如实披露。**决策树（Gemini 答复后）**：答复"维持不升档"→披露定稿闭环／"三点重拟合"→0.54/2.02 换新参数+gibson-ashby.ts 更新（src 批）／"补第四点"→并入 B2（k3 p60 EXPL 一石二鸟）
> 4. ~~**B1 T 敏感性对照**~~（**11-30 闭环**：T=10/20ms 两点，E*/Rp0.2 漂移 −1.67%/−0.35% <2% 双点→**"T=5ms 口径稳定"声明成立**；弹性段 19%→4.8%→1.2% 单调收敛纪律达标；新观察=密实化失稳启动应变随 T 变长反而提前 42.6%→38.3%→36.1%（前兆污染 T10/T20 平台窗，5ms 基线代表平台窗准静态性）。fea-calibration 待办 1 销账）
> 5. **B2 k3 收敛单点（本机可排·~1.5h 求解+网格·无依赖）**：**改走 EXPL 同口径**（原写"Standard 静态"却拿 EXPL 口径的 253.2 作对照=口径错配，且 k2 p60 Standard 从未跑过、归档无该曲线）——`python sim/p0_generate.py --type gyroid --structure network --k 3 --R 20 --por 0.60 --cell-size 4 --out sim/out/rve_real_abq/gyroid_k3_R20_p60_cs4mm.stl`（12mm 盒，每周期分辨率与 k2 R20 相同→单元尺寸不变、质量缩放应与 k2 同级）→ `p1_mesh.py <stl>`（缺省参数，同 k2 p60）→ p2 同 T4 EXPL 参数；预计 ~423k C3D10M（k2 p60 125,446 单元/1536s@4cpus→~86min）、ODB ~19GB（D: 余 203G）；**同口径基线=k2 p60 EXPL（E\* 253.2/Rp0.2 5.051/σpl 9.442，全程零截断）**；**预注册**：|E\*(k3)/E\*(k2)−1|<3% → "适用域 k≥2"升实测结论（fea-calibration 待办 2），Rp0.2/σpl 差并排披露不作门槛；若 Rp0.2 偏移在 k3 仍 ≈+9% → 偏移与 k 无关
> （**【12-04 增补】刚度侧 k 效应已由 FANS rod 系列回答**（自由侧面亏损 k1/k2/k3 = −25.4/−13.8/−9.9%，docs/fea-homog-pbc.md）——B2 剩余价值在强度侧）
> 6. ~~**B3 逆设计代理同源核对**~~（**12-02 销账·错排**：该 2.70× 是 10 月底 Codex 发现的逆设计自备 C1_MAP（gyroid 0.3）分叉，**11-01 e1c1733 已单源化**（diff 实证：删自备 C1_MAP 改消费 gibsonAshby；当时验证 14.277≡14.277），α 兑现核对 10 月 7b82533 已闭环；11-30 排队时照搬 fea-calibration 未划销的陈旧待办 3，未核销账状态。数值复核 inverse/panel=1.000000 九格（gyroid/diamond/schwarz×p50/60/70））→ **B3′ 真非同源点（src 批·可选·宿舍机可做）**：`phononic-bandgap.ts` 声速标定 E\*=0.3·E0·ρ̄²（红队 H M3 在案）vs 主口径 0.9914·ρ̂^2.2028——ρ̄=0.4 处 5.28 vs 14.32 GPa（2.71×）、声速/频率整体 ×1.65；头注「低估 ~12.5%」是相对旧 0.38 的过期口径；改动须回归门禁 34 频散锚点（18 断言）+docs/platform 重建
> 7. **用户侧**：Gemini 卡 1/2/3 代贴（A 线决策树前置）/ S1 上机解冻 / LLM key 跨源实测 / 博客四待发
> 8. **低优**：~~导出门矩阵 JSON 化~~（**11-28 已落地**：`export_gate_matrix_probe.mjs` 390 案实测输出双 JSON，`buildExportBlockRecommendations` 按 `passByK`+`RES_CAP_HD` 派生）；UI 屈服显示口径（BASE_YIELD_STRENGTH.polymer=50 vs 标定 σys=55，约 −9%，src 批+产品决策，见 bugs.md）；inverse-design.ts 头注两处过期字样（:7 公式行 `C1·(1−P)²`、:12 `1.02·ρ̄^2.25` 旧口径，下次 src 批顺手）；~~p1_mesh.py/p2_static_setup.py docstring 过期~~（12-04 已修）；cae-daemon EXPL 路线未实跑；可选扩展=diamond T4 口径 EXPL 三点（强度侧现仅旧口径两点不入库）；~~k6_tolerance_table 入包~~ 11-21 证伪降级；NL 抽屉拖拽手势维持低优
>
> 9. **【12-04 新增·待拍板】模板反哺批后续**：(a) 四项产品决策见 `docs/fea-homog-pbc.md`「待拍板」（PBC 值入四级对标矩阵／UI 披露各向异性／T1 律口径注记入结论表／B2 是否仍跑）；(b) 密实化级 EXPL 数据的协议升级（现 T=5ms+质量缩放 66–118× 在上翘段有 5–10% 惯性滞后：加长 T／降质量缩放／取顶底均值，三选一或组合）；(c) DC 因果验证（p50 基线 45.0% fatal 点带 DC 复跑）；(d) `p2_static_setup.py` 缺省名补应变（两份仅应变不同的 deck 会同名互覆）；(e) 压缩模板其余可借项：`double=both`、固定质量缩放、刚性压板+间隙接触口径、实测 PLA 材料卡——均属协议/产品决策，未动

> ### 铁律速查（本周期沉淀，合并版）
>
> - **动量守恒=跨求解器局部量争议的终审法庭**：控制体必须与力作用面一致（RHS 用流体入口面 A=Q/v_in，非整箱截面）；比面均值对拍强一个层级
> - **预注册判读表**：归属判决先写表后提取（防事后合理化；WSS 归属判决全流程实效）
> - **预注册的门槛也会错**（2026-12-04）：H6 把「A^U<0.1（各向同性）」当转录检查写进预注册，实测 A^U=0.30 判失败——对称性/已知答案/物理趋势三项证据指向门槛设置不当；处置=如实披露+写明推论，不追改门槛、不据此作废全表。
> - **FANS/WSL 三坑**（2026-12-04，详见 sim/homog/homog_fans.py 与 bugs.md）：nproc 须整除 x 向体素数；体素化阈值平票须先量化场值；pkill -f <脚本路径> 会自匹配杀掉发起它的 WSL shell——清理用 PID 或单独命令。
> - **playwright JS `waitForFunction` 第二位是 arg 非 options**：时序预算走 waitForSelector 或三参形式（CI CPU 慢机超时教训）
> - **解析锚 BC 等价性必须与被测方同构**：体力+周期≠压差短管（入口发展段损失 ~30%）
> - **动手前先 grep 现状**：队列项可能已被并行会话落地（批次三主体在役教训），也可能早已修复而未划销（11-30 把 fea-calibration 陈旧待办 3「逆设计 2.70×」原样排进队列，实为 11-01 e1c1733 已修）——待办文字与代码注释都不是证据，核法=同文档后文+`git log -S`+数值探针
> - **提交暂存核对**：commit 前 `git status --short`+`git diff --cached --stat` 双核对（1477845 事故）
> - **试错时间盒 15 分钟**：超盒必须产出中间证据或停（守望型豁免）
> - **钉串穷举验证**：从被钉源码正则提取验证，不凭记忆手抄
> - **E2E 预算三件套**：耗时自观测+预算 6-16× 快机基线+80% 预警线；fail-soft safeClick
> - **MSYS 路径转换**：wsl 参数 `MSYS_NO_PATHCONV=1`；CRLF 一律 LF 归一交付 WSL；重要脚本一律绝对路径
> - **MPh API 链**（COMSOL 6.2）：mph.start→j.component().create("comp1",True)→geom("geom1").create("imp1","Import")→**imp1.set("type","file")**（"stl" 是 6.2 前旧值）；每轮失败读 FlException 消息（=文档）；JInt 二义/空选集静默 0/边界梯度 mean(d()) 详 archive/progress_2026-11-late.md
> - **v13 语法断代**：外部声称必实测 ETC（meanVelocityForce/acceleration/surfaceFieldValue regionType 三例在案）
> - **构建/历史重写/物理量纲**：见 archive/progress_2026-11-early.md 铁律段（仍有效）
> - **单源文件=任何消费面的构建触发器**：src 直引的单源（如 tpms/agent/schema-core.mjs 进浏览器 bundle）一改，全部消费面须同步重建（docs/platform）——"agent 侧不触 platform"假设不成立（507ba16 parity 三平台红事故）
> - **推送前查在跑 run**：`gh run list --limit 3` 确认无 in_progress——concurrency cancel-in-progress 会吞掉判别 run（T3 判别 run 44925208856 被取消事故）
> - **单平台 CI 红先拉 artifact 日志再判瞬态**：`gh run download <id> -n audit-<os> -D <dir>`（须在仓库目录内执行）读 `ci_gates_<os>.log`；fresh dispatch 单次绿在高方差边界条件下不充分（11-29/30 macOS E5b 三犯：freemem 15% 边界+mock 通道被误守）
> - **ABAQUS 启动前剥 key 类环境变量**：`env -u <KEY> … cmd.exe /c "... abaqus.bat ..."`（ABAQUS 把进程环境转储进 `<job>.env`，实证剥除后零转储）；带授权头的 .dat/.msg/.sta/.log 只留 gitignored sim/out
>
> ### 近期摘要（压缩版，明细见 archive/progress_2026-11-late.md）
>
> - **11-14~16（37 提交）**：孤儿批次接手归档（Phase 2-5 全链 3b951cb）+CI 三红三修+WSL OF13 真解打通+k2 修正 0.9594+T4 ABAQUS E_eff=138.29（−1.07%）+Gemini 四问+k∞=0.1342+仓库瘦身 32G→2.4G+T2 探针解锁+诚实勘误批（11-19：csv 18/35 有效+Forchheimer NOT_INDEPENDENT+KUBC 上界化）
> - **11-18**：课题组资料包吸收（Abaqus 讲义=EXPL 理论前置）+nTop 实跑闭环（10,620 真棱柱）+MPh 路线打通（T4 复活）+OF 边界层三层格局盘点+仓根规整（zip 删+原型归位）
> - **11-21**：**T4 COMSOL MPh 实跑批闭环**（K 双口径 0.4% 互证+T3 ×1000 坑机制实锤+真 Forchheimer β≈500-583+窗口 29.4% 终判+披露文档 docs/cfd-wss-window-caliber.md）+**平台 UX 打磨弧**（拦截三段式卡片+B6 门钉 30+NL 重建指示+NL 抽屉+派生文案+卡片行动钮竞态修复 awaitNextRebuild）+**Gemini 三卡裁定落地续批三**（qstar 逐字核验闭环=几何层 26 族全覆盖收口/M-2 定案维持现状+SECURITY 补 Custom Domain/E5 双轨方案入库待拍板）+**UX 全站走查批 79bc59d**（16 处 aria-label 错贴修复+minWallMm/minThroatMm NaN 归一披露字符串——bugs.md 11-11 登记销账+walkthrough 实证导出反馈/NL 钳制/制造检查/Pareto 扫描全链反馈在位）+**Pareto hover 通俗解读批 079cf5a**（前沿点 hover 取舍语义行=三目标相对前沿分位派生+族分组行标签 nowrap；自查题自决=(b) 通俗解释优先）+**残余整理**（保守删除 ~30M 可再生件，双判决现场保留）
> - **11-21 深夜~11-22**：第一性原理对抗审查收口（几何探针 88/88 收编入库 75598fa+安全三修 11f7bdc+Gemini 三卡裁定 a1846c1）+**T3 ×1000 权威修正执行**（05251cd：p3 单位链修复+报告 T3 行重导出）+**E5 联合算力预算终局**（bfe2832 落地→首推 parity 三平台红→单源盲区修复 507ba16→销账 4f839e0）
> - **11-29**：**残留销账批**（报告 T2 段旧压降按修正值重算 0.1407 mm²+correctionLog 留痕／`T4_comsol_62` 置 SUPERSEDED+回填 `T4_comsol_mph` 行／交接文档销账／`mph_anchor_pipe.py` 补收编 sim/mph/+口径文档指针改入库路径），纯文档/数据/脚本入库批（src 零改动）+**EXPL 塑性段三点实跑批**（T4 p70/p60/p50 C3D10M 5ms：能量 0.5% 级三例达标、p60 全程零截断、Rp0.2 三点 +8.6/+9.4/+11.0% 维持不升档、平台律三点强核验、−17% E* 判决=旧粗曲线口径 artifact；新工具 p2_energy_audit.py+提取器元数据/HISTORY 通道；安全处理=ABAQUS .env 泄漏面剥除+含 key 旧 .env 删除）+**规整批**（bugs.md 10 月已定案 8 段 74 行保真迁 archive/bugs_2026-10.md 主文件 256→186 行／gen_csv_archive_index.mjs 收编 sim/／scratch 冗余 11 件删／可再生 bdf+msh 9 件删 sim/out 346→277MB）
> - **11-29 深夜~11-30**：计划队列重排（ffcbe58）→ EXPL 第三点 p60 收官（d100e20：全程 45% 零截断、Rp0.2 +9.4% 带内→维持不升档、−17% E\* 判决=旧粗曲线口径 artifact、Explicit E\* 律降级历史口径）→ B1 T 敏感性闭环（fc170ed：T=10/20ms 漂移 <2%，"T=5ms 口径稳定"成立；密实化失稳启动随 T 变长提前=新观察未深究）→ macOS llm_provider_selftest 三犯根因修复（e94226b：E5b 水位守卫误熔断 mock 通道→豁免+selftest 兜底，三平台绿）；**12-02 交接勘误**：队列 B3「逆设计 2.70×」销账（11-01 已修）+B2 对照口径修正（EXPL 同口径）+新增 A0/A1（旧→新同点对照与旧口径复跑判别点）
> - **11-28**：**导出门矩阵 JSON 化收口**（`export_gate_matrix_probe.mjs` 390 案实测矩阵落盘 `tpms/.verify/export_gate_matrix.json`+`src/core/export-gate-matrix.json`，`export-gate-recs.ts` 派生推荐接入 `main.ts`，`mesh_audit.mjs` 新增 `export_gate_recs_contract` 断言，`index.html` `#cell-size` 提示精简与 `孔原率→孔隙率` 错字修正）+`sim/p2_extract_csv.py` `--w` 缺失与悬空参数值守卫
> - **【2026-12-04 模板反哺批 · W1 已收编入库（工位机工作树仍 ecb67af 只读未动）】**（HEAD 仍 `ecb67af`）：评估 `D:\Abaqus_Compression_Template` / `D:\Homogenization_Template` 对 tpms 的帮助并落地两项。改动面：`sim/p2_static_setup.py`（`--distortion-control`，缺省 deck sha256 逐位不变）+`sim/p2_energy_audit.py`（ALLDC 门）+`sim/p2_force_balance.py`（新，顶/底反力平衡门）+`sim/homog/homog_fans.py`（新，FANS 驱动器，模板仓零改动）+`sim/homog/collect_homog.py`（新，汇总/外推出 JSON）+`sim/p1_mesh.py`（docstring 去掉不存在的 `--dim`）+`docs/fea-homog-pbc.md`（新）+`docs/fea-homog-pbc.json`（新）+`docs/fea-calibration.md`（新节「T4 EXPL 畸变控制对照」+εd 行增补）+`agent_memory/` 三件。src 零改动。验证：docs_consistency 349/0、guard_audit 2/0、agent_bridge_audit 53/0（本机满配档）、p2 缺省路径 deck 再生 sha256=`28c6c297…` 逐位回归；**HEAD↔改动版对拍**：cae-daemon 三条调用路径（LE／Standard／EXPL 无 DC）deck 逐位相同、`p2_energy_audit` 非 DC 序列输出与 HEAD 等价（仅多两个空 DC 字段）。50 门全量未跑（src 零改动；门禁中无直接执行 p1/p2 的断言，daemon `--self-test` 只探环境/端点/路径安全）。结论入口：`docs/fea-homog-pbc.md`（周期均质化口径对照，T1 律=k2 有限块口径，对无限介质 0~4% 上偏；⟨100⟩ 最软）与 `docs/fea-calibration.md`「T4 EXPL 畸变控制对照」（DC 使 EXPL 进密实化段，p70 εd≈0.50–0.55，密实化段带惯性滞后 WARN）。本地大件：两例 ODB 已清，曲线/能量/逐帧反力留 `sim/out/csv_expl_t4/gyroid_k2_R20_p70_EXPL*DC_*.csv`，`sim/out/jobs.jsonl` 7 行。**未报 hub**（tpms 个人项目口径）。
> - **12-08**：**交互体验升级**（`gestures.ts` 触控/拖拽手势+`shortcuts.ts` 键盘快捷键+`heavy-sim-bridge.ts`/`heavy-sim-worker.ts` 重仿真 Web Worker 桥，接入 `main.ts`/`three-setup.ts`/`index.html`/`harness.html`）+**精进与桌面应用化执行计划书**落盘（`plans/2026-12-08_精进与桌面应用化执行计划书.md`，M0→M4）
> - **12-08~09 M0→M4 精进与桌面应用化收官**（实测数字，不夸大）：
>   - **M0 基线合流**：`origin/main ecb67af` 合入 + 测试遗留 STL 止血（`os.tmpdir()` 定向，复跑后仓库根/`.verify` 游离 `.stl` = 0）。
>   - **M1 产品减法**：31 面板三级信息架构（Tier1 核心工作台 / Tier2 进阶折叠 / Tier3 研究实验室开关+诚实徽标）+「3 分钟场景向导」四步（骨支架 / ISO 13314 试样 / 流体换热芯）；门禁 `selector 64`、`fix_check 30`、`card_smoke 19`、`harness_ui 38`、`ui_mobile 4` 全绿。
>   - **M2 内核做精**：`calibrated-benchmarks.ts` 单源反哺前端（T4 EXPL 三点 E*/Rp0.2/平台 + 流体 T3/T4 双解 K=0.11515 mm²、β 带 500–583、WSS 29.4%）三处 `cal-band` 展示；`main.ts` **7187→4493 行**（export/agent-NL/sim/sidebar/wizard 控制器拆分 + `ExportDeps`/`AgentDeps` 注入）；`baseGeo` 单源修复（此前 main 与 app-context 双份）；`probe_fp_invariants` **88/88**。
>   - **M3 桌面应用化**：`src/platform/runtime-adapter.ts` 一源双端 + `desktop/` Electron 壳（`contextIsolation`+`sandbox` 白名单 IPC）；`.tpmsproj` 原生保存/重开、导出归档 `exports/`、浏览器 128 帽拦截卡一键「本机高清引擎」CLI R96 产水密 STL（实测 diamond k5 **24,796,284 字节**）、工具链探测（本机 Python 3.14.6+Gmsh 4.15.2 绿，ABAQUS/OF/COMSOL 灰）、菜单 harness↔explorer 双切；Antigravity 返工后桌面冒烟 **14/14**。
>   - **M4 终局**：QUICKSTART 补桌面章节；完整 **50 门 CI** + `probe_fp_invariants 88/88` + 桌面冒烟 14/14 + `guard 2/2` + `docs_consistency 349/349` 实跑见交工报告。
> - **12-09 v1.4 P0→P3 收官**（实测数字）：
>   - **P0 清仓止肿**：删 `.vite/`、3 个过时临时脚本、8 张零引用 showcase 图（~4.5 MB）；`desktop/smoke.mjs` 转正（`--exe`/`--unpacked`）；phononic 头注销账。
>   - **P1 真·零依赖独立打包**：`core-loader.buildCoreEntryCode()` 单源 → `tpms-core.bundle.mjs`（263,340 B）；隔离目录 `%TEMP%\tpms-isolated-verify` 打包态 smoke **14/14**；便携 zip **115,847,754 B**。
>   - **P2 仿生骨支架闭环**：`computeMorphometryWithHistograms`（poreDist/wallDist 直方图 + P50）；制造检查内形态学出图；桌面「骨支架仿真工作台」算例包/Gmsh 质检/多曲线对比；`scaffold_p2_check` **18/18**（含 XSS 转义断言）。
>   - **P2 返工 5 修**：`escapeXml` 真实体、PNG 画布并排、侧栏 SVG 等比、算例脚本 `ROOT`/`TPMS_SIM_DIR`/真剥 key、`runGeomCheck` 路径白名单。
>   - **P3 总控手册**：`docs/OWNER_PLAYBOOK.md` 五章（架构 Mermaid / 物理与 T4 标定锚 / 五个排雷故事 / SOP / 工位机 11 处 PBC 合流挂账）。
> - **12-09 v1.5 R1→R3 收官**（实测数字）：
>   - **R1 几何保真**：`cli-flags.ts` 单源 `serializeCliAdvancedFlags`（isoGrad/hybrid 与 `tpms.mjs` 同口径）+ fail-closed（custom/端板/互斥/非 solid_network/探索场）；桌面两 IPC 白名单正则透传；E2E 梯度水密 STL 13.6 MB（gyroid p0.70 k3 R96）；`scaffold_p2` **32/32**。
>   - **R2 商业质感**：零依赖图标 ICO/PNG；窗口记忆+可见区钳制；拖拽/双击 `.tpmsproj`；NSIS **82.6 MB** + 便携 zip **115.9 MB**；冒烟 **16/16**（含 CLI 打开恢复状态）。
>   - **R3 门面焕新**：`file-drop` dragenter 修复；README/README_EN/落地页/求职叙事/v1.5 收官记录；50 门终局全量回归。
>
> - **12-10 W1 工位机 PBC/DC 收编**（100% 只读 qi-workstation D:/GITHUB/tpms，HEAD 仍 ecb67af + 11 项）：拉入 sim/homog/homog_fans.py、sim/homog/collect_homog.py、sim/p2_force_balance.py、docs/fea-homog-pbc.md、docs/fea-homog-pbc.json；合入零冲突 6 件（sim/p1_mesh.py / sim/p2_energy_audit.py / sim/p2_static_setup.py --distortion-control / docs/fea-calibration.md / agent_memory/bugs.md / agent_memory/context.md）；progress.md 双边保真合并。Gyroid PBC 幂律 0.9057·rho^2.1328、Diamond 0.7137·rho^1.9815；Gyroid 自由侧面 k=1/2/3/infinity 刚度比 74.6%/86.2%/90.1%/100%。（对应入库提交 `8187070`）
> - **12-11~12 W2-A/W2-B 实测收官**（实测数字）：**W2-A 工具链真机适配+PBC 锚点只读反哺**（`f6835c6`；返工 `6a39719`：PBC 密度换算/打包 files/单测路径/探针收口）——5 工具链真机探针收编 `desktop/toolchain-probe.mjs`（工位机实测 Python 3.12.10/Gmsh 4.15.2/ABAQUS 2025/WSL OF13/COMSOL 6.2 全绿），PBC 锚点只读反哺进 `docs/fea-homog-pbc.md`；**W2-B 推送与双机对齐**：宿舍机 `6a39719` push origin（`7f657fa..6a39719`），11 项高价值资产 SHA256 双机对拍 **11/11 逐字节一致**，工位机 `ecb67af → 6a39719`（保护快照 `stash@{0}: backup-pre-w2b-sync-2026-12-12` 永久留存 + `--ff-only` 快进，无 force/reset）；同步后工位机真机复核：探针 5/5 全绿、`scaffold_p2_check` 50/0、`guard_audit` 2/0、`docs_consistency_check` 349/0、工作树 0 脏项；宿舍机双分发包刷新（NSIS 82,592,203 B + 便携 zip 115,993,700 B，均 gitignored）；CI 现势：pages #690 绿，CI#518（`48938951363`）macOS `Deployed-artifact parity` 步秒挂（GNU diff 专属参数 BSD 不认）+ win/linux 50 门在跑——W3-A 收口目标即此。

> ## 详细历史
>
> - **2026-11-17~21 明细**：`agent_memory/archive/progress_2026-11-late.md`（T4 COMSOL 弧+UX 弧逐批明细：提交号/数值/坑账/九机制矩阵全保留）
> - **2026-11-13 及更早**：`agent_memory/archive/progress_2026-11-early.md`（11-13 R48 曲线/11-12 anchor 终判/11-11 平台化咨询/11-07-08 Anchor 病灶与 sheet 管线/11-04~06 Gemini FEA 线）
> - **2026-10 及更早**：`agent_memory/archive/progress_2026-10.md`
