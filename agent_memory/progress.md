# progress — 当前任务进度

> ## 🔖 新会话开工指引（2026-11-29 规整版 · T3 修正/E5/对抗审查收口后销账）
>
> - **仓库态**：v1.3.0 正式发布（tag v9.5.0），11-21 两弧+11-21 深夜~11-22 三批+11-29 残留销账批 7d7d722 全绿收官；**11-29 下午 EXPL 塑性段双点实跑批完成**（判读 Rp0.2 p70 带内/p50 越带→不升档挂第三点；工作树以推送后 CI 为准），**50 门 CI 三平台与 Pages 全绿**（每次提交后均经权威复取 `gh run view --json conclusion`，不信守望退出码单源）。**宿舍机开工：fetch + reset --hard origin/main**。
>
> ### 各线终态（五线全绿或自持）
>
> | 线 | 终态 |
> |---|---|
> | **CFD 标定线** | 完全自持（三层交付+口径三层+机制证据链，详 11-15 摘要）；**11-21 增 T4 COMSOL 弧**：MPh 全链配方（**已收编入库 sim/mph/mph_t4_fluid.py**——原 working/scratch 仅宿舍机可见，11-21 同步审计发现跨机引用悬空后收编+动量审计范式 sim/cfd/momentum_audit.py 同批入库）、K 双口径双解 0.4% 互证（K=0.11517 mm²）、真 Forchheimer β≈500-583 m⁻¹（β√K=0.19 落 Ergun 带）、WSS 窗口终判 **29.4% 可引**（口径披露 docs/cfd-wss-window-caliber.md） |
> | **四级对标** | T1/T2/T3/T4 全量真数据齐（E_eff 包络与 T2 降阶披露详 archive/progress_2026-11-late.md）；**T3 rve1 报告层 ×1000 单位坑已修正执行（05251cd：K=1.1515e-7 m²、ΔP 0.030917/0.309171 Pa、β=null、WSS 改引 OF 面元 4.44 mPa/29.4%）**；T4 流体侧真数据=COMSOL MPh/OF 双解互证（11-29 回填报告 T4_comsol_mph 行） |
> | **平台线** | Phase 2-5 全链 50 门三平台绿；**11-21 UX 打磨弧**：拦截三段式卡片（blockCard.ts+行动钮竞态修复 awaitNextRebuild）+B6 行为断言钉 fix_check（守卫 30）+NL 气泡重建指示（elapsed 诚实版）+NL 抽屉 45↔85vh+推荐文案程序化派生；fix_check 30/harness 38 PASS；**11-21 深夜~11-22**：安全面三修（11f7bdc：M-1 桥预算 NaN/M-3 枚举裸信任/M-4 导入域钳制）+E5 联合算力预算终局（bfe2832/507ba16：会话级累积红线 32768+重活前物理水位 fail-closed+80% 软警告，selftest 104；首推 parity 红=schema-core 进浏览器 bundle 的单源盲区） |
> | **架构沉淀** | agent-architecture.md + DeepSeek 调研归档 + 37 曲线谱系索引 + 流程铁律（本周期新增五条见下） |
> | **外评通道+工具链** | Gemini 咨询在案；三轨网格器全实证（nTop 棱柱/COMSOL MPh 全链/OF snappy 定案）；OF13+COMSOL 6.2 双求解器动量审计范式落地 |
>
> ### 下一步队列（按价值排序，全部标注依赖）
>
> 1. ~~**T3 ×1000 权威数据修正**~~（**11-21 已执行 05251cd**：报告 T3 行 K_m2/ΔP/β/WSS 修正+SI 面核对；11-29 销账批清掉报告 T2 段旧压降残留并回填 T4_comsol_mph 行）
> 2. ~~**EXPL 链塑性段实跑**~~（**11-29 完成+同日第三点**：T4 三点 C3D10M 5ms/2e-7/μ0.3，能量判据三例达目标档 0.5% 级（p60 全程 45% 零截断）；**判读 Rp0.2 +8.6%/+9.4%/+11.0%（前两点带内、p50 越带）→ 维持不升档**（按预注册第三点规则；三点同号 ~10% 偏移归因交 Gemini 卡）；**平台律三点全带内强核验**；**−17% E* 之谜判决=旧 21 点粗曲线口径 artifact**（p60 同律差 −2.8% vs 旧 −14.9%，Explicit E* 律 0.81·ρ̄^2.19 降级历史口径）。明细 fea-calibration.md「T4 EXPL 三点」节+fit-report-expl-t4.md+jobs.jsonl 3 行）
> 3. **Rp0.2 系统性 ~10% 偏移归因（A 线·卡 Gemini 答复）**：三点同号 +8.6/+9.4/+11.0%，卡 collab/gemini/2026-11-29-expl-t4-card.md 待用户代贴；**决策树**：答复"维持不升档"→披露定稿闭环／"三点重拟合"→0.54/2.02 换新参数+gibson-ashby.ts 更新（src 批，与 B3 合并过门禁）／"补第四点"→k3 p60 EXPL（~4h 机时）或 ρ̄=0.35/0.45 新点
> 4. ~~**B1 T 敏感性对照**~~（**11-30 闭环**：T=10/20ms 两点，E*/Rp0.2 漂移 −1.67%/−0.35% <2% 双点→**"T=5ms 口径稳定"声明成立**；弹性段 19%→4.8%→1.2% 单调收敛纪律达标；新观察=密实化失稳启动应变随 T 变长反而提前 42.6%→38.3%→36.1%（前兆污染 T10/T20 平台窗，5ms 基线代表平台窗准静态性）。fea-calibration 待办 1 销账）
> 5. **B2 k3 收敛单点（本机可排·~2h 机时）**：k3 cs4mm Standard 静态 5%（p0 k=3 --cell-size 4 再生 ~420k 单元+p1+p2 LE deck），判据=E*(k3) vs E*(k2)=253.2 差 <3% → "适用域 k≥2"升级实测结论（fea-calibration 待办 2）
> 6. **B3 逆设计代理同源核对（src 批·1-2h）**：inverse-design.ts C1_MAP 仍是旧 GA 0.38 档 vs 主面板 0.9914 换代口径（差 2.70×，文件头宣称同源失实）——单源修复+门禁连带（inverse_design_audit GUARD 27+docs+双壳重建同步）；**与 A 线"三点重拟合"合并执行更优**（同动 gibson-ashby.ts，一次过门禁）
> 7. **S1 上机解冻**（卡用户）/ **LLM key 跨源实测**（卡用户）/ **博客四待发**
> 8. **导出门矩阵 JSON 化**（低优——下次导出门矩阵重测时顺手落 JSON；~~k6_tolerance_table 入包~~ 11-21 证伪降级；NL 抽屉拖拽手势维持低优）
>
> ### 铁律速查（本周期沉淀，合并版）
>
> - **动量守恒=跨求解器局部量争议的终审法庭**：控制体必须与力作用面一致（RHS 用流体入口面 A=Q/v_in，非整箱截面）；比面均值对拍强一个层级
> - **预注册判读表**：归属判决先写表后提取（防事后合理化；WSS 归属判决全流程实效）
> - **playwright JS `waitForFunction` 第二位是 arg 非 options**：时序预算走 waitForSelector 或三参形式（CI CPU 慢机超时教训）
> - **解析锚 BC 等价性必须与被测方同构**：体力+周期≠压差短管（入口发展段损失 ~30%）
> - **动手前先 grep 现状**：队列项可能已被并行会话落地（批次三主体在役教训）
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
>
> ### 近期摘要（压缩版，明细见 archive/progress_2026-11-late.md）
>
> - **11-14~16（37 提交）**：孤儿批次接手归档（Phase 2-5 全链 3b951cb）+CI 三红三修+WSL OF13 真解打通+k2 修正 0.9594+T4 ABAQUS E_eff=138.29（−1.07%）+Gemini 四问+k∞=0.1342+仓库瘦身 32G→2.4G+T2 探针解锁+诚实勘误批（11-19：csv 18/35 有效+Forchheimer NOT_INDEPENDENT+KUBC 上界化）
> - **11-18**：课题组资料包吸收（Abaqus 讲义=EXPL 理论前置）+nTop 实跑闭环（10,620 真棱柱）+MPh 路线打通（T4 复活）+OF 边界层三层格局盘点+仓根规整（zip 删+原型归位）
> - **11-21**：**T4 COMSOL MPh 实跑批闭环**（K 双口径 0.4% 互证+T3 ×1000 坑机制实锤+真 Forchheimer β≈500-583+窗口 29.4% 终判+披露文档 docs/cfd-wss-window-caliber.md）+**平台 UX 打磨弧**（拦截三段式卡片+B6 门钉 30+NL 重建指示+NL 抽屉+派生文案+卡片行动钮竞态修复 awaitNextRebuild）+**Gemini 三卡裁定落地续批三**（qstar 逐字核验闭环=几何层 26 族全覆盖收口/M-2 定案维持现状+SECURITY 补 Custom Domain/E5 双轨方案入库待拍板）+**UX 全站走查批 79bc59d**（16 处 aria-label 错贴修复+minWallMm/minThroatMm NaN 归一披露字符串——bugs.md 11-11 登记销账+walkthrough 实证导出反馈/NL 钳制/制造检查/Pareto 扫描全链反馈在位）+**Pareto hover 通俗解读批 079cf5a**（前沿点 hover 取舍语义行=三目标相对前沿分位派生+族分组行标签 nowrap；自查题自决=(b) 通俗解释优先）+**残余整理**（保守删除 ~30M 可再生件，双判决现场保留）
> - **11-21 深夜~11-22**：第一性原理对抗审查收口（几何探针 88/88 收编入库 75598fa+安全三修 11f7bdc+Gemini 三卡裁定 a1846c1）+**T3 ×1000 权威修正执行**（05251cd：p3 单位链修复+报告 T3 行重导出）+**E5 联合算力预算终局**（bfe2832 落地→首推 parity 三平台红→单源盲区修复 507ba16→销账 4f839e0）
> - **11-29**：**残留销账批**（报告 T2 段旧压降按修正值重算 0.1407 mm²+correctionLog 留痕／`T4_comsol_62` 置 SUPERSEDED+回填 `T4_comsol_mph` 行／交接文档销账／`mph_anchor_pipe.py` 补收编 sim/mph/+口径文档指针改入库路径），纯文档/数据/脚本入库批（src 零改动）+**EXPL 塑性段三点实跑批**（T4 p70/p60/p50 C3D10M 5ms：能量 0.5% 级三例达标、p60 全程零截断、Rp0.2 三点 +8.6/+9.4/+11.0% 维持不升档、平台律三点强核验、−17% E* 判决=旧粗曲线口径 artifact；新工具 p2_energy_audit.py+提取器元数据/HISTORY 通道；安全处理=ABAQUS .env 泄漏面剥除+含 key 旧 .env 删除）+**规整批**（bugs.md 10 月已定案 8 段 74 行保真迁 archive/bugs_2026-10.md 主文件 256→186 行／gen_csv_archive_index.mjs 收编 sim/／scratch 冗余 11 件删／可再生 bdf+msh 9 件删 sim/out 346→277MB）
>
> ## 详细历史
>
> - **2026-11-17~21 明细**：`agent_memory/archive/progress_2026-11-late.md`（T4 COMSOL 弧+UX 弧逐批明细：提交号/数值/坑账/九机制矩阵全保留）
> - **2026-11-13 及更早**：`agent_memory/archive/progress_2026-11-early.md`（11-13 R48 曲线/11-12 anchor 终判/11-11 平台化咨询/11-07-08 Anchor 病灶与 sheet 管线/11-04~06 Gemini FEA 线）
> - **2026-10 及更早**：`agent_memory/archive/progress_2026-10.md`
