# bugs — 问题与风险

## 🔖 v1.5.0 终态与真开放项清单（2026-12-24 · v1.4.0 收口 → v1.5.0 长期打磨批）

本节只列**仍未解决**的风险与待拍板决策（原句逐字保留，「【12-24】」为状态标注；下文各节条目为登记时原貌，状态以本清单为准）。上一版清单（v1.4.0 终态，2026-12-22）见提交 `33b0fd5`。终态、下一步与队列型事项见 `progress.md` 顶部同名清单。2026-12 三节（12-04 / 12-12 / 12-20）全文在 `archive/bugs_2026-12-mid.md`；2026-11 及更早的各资本批未迁动，仍在下文。

### 索引

- **平台代码 / 算法**：SOLVE-1（残余）、R3-3、R3-8、R3-7 未动两项（GLB 单位 / `misorientedEdges`）；R3-2 残余（内置圆柱壁面 ≤1 体素外凸）；R3-9 残余（自然语言助手走水平集的路径未接容器掩码；外部容器下求解器 fail-closed 的界面提示未覆盖）；【12-24 新登记】门禁对 `main.ts` 内部布局的隐式耦合（见 A 节末）；【12-24 新登记·开放】外部容器裁剪网格的水密性依赖容器三角剖分（见 A 节）。
- **CI / 测试**：CI-2 遗留 2（Windows 作业两个重浏览器门并发）、macOS 作业容量取消（间歇）、CI 的 Node 22 上单测步骤首跑未验证、CI 作业 `linux-delivery-e2e`（现 11 项，含 12-24 新增的分析卡冒烟步骤）远端未实跑；【12-24 新登记·低危】`gcode_slicer_audit` F4 与 `cae_mesh_audit` 写进系统临时目录的文件不清理（见 C 节）。
- **标定 / 研究**：密实化段 EXPL 惯性滞后（协议升级待拍板）、p50 至 50% 仍观察不到 εd；【12-24 新登记】B1「T=5ms 口径不受惯性污染」只在 8 mm 的 k2 上验证，12 mm 未验证（见 B 节末）；三点重拟合见 `progress.md` B 节。
- **待拍板**：R3-6 行尾、CLI 报告 meshPorosity 口径、CI-2 遗留 2、PBC 值是否入四级对标矩阵、平台是否披露各向异性；发布类见 `progress.md` D 节。
- **跨机器 / 环境**：见 `progress.md` E 节。
- **11 月及更早仍开放**（留在下文对应各节）：UI 屈服显示口径 50 vs 55（2026-11-29）、FVM 兜底轨双向失真（2026-11-14）、Pareto 扫描域 cs∈[2,5] 无 1（2026-10-24）、2026-10-02 修复轮后仍开放项一节、L-1~L-5 低危登记（2026-11-21）。

### 本批销账（2026-12-23~24，P0–P5；原条目在下文对应各节）

- **P0**：`v1.4.0` 附注 tag 打在 `33b0fd5` 并推送；4 条已合并分支（本地 + 远端）删除；工位机 `--ff-only` 同步到 `33b0fd5`。
- **P1 `8097fa0`**：STRUT-1 孤儿顶点紧缩；R3-2 容器壁外凸（外部容器）；C1 圆柱容器短边焊接。
- **P3 `ff35c81`**：CI-1 拆独立作业 `linux-delivery-e2e`；CI-2 遗留 1（桥请求 60 → 180 s）；`export_snapshot_e2e` 同样的等待写法；`schema_check` 超时可覆写；宿舍机上不稳的浏览器专项加固（`wizard_card_check`、`build_binding_e2e` B7、`export_snapshot_e2e`、`scale_ui_e2e`）；Comparison Lab 回填后的主线程长任务。
- **P2 `f7aba4b`**：R3-9 容器掩码水平集（内建立方 / 内置圆柱 / 外部 STL 容器）；R3-11 `radius` 改真 mm 语义（D2 取 (a)）；CLI 物理尺度缺省告警（D4：保留 `periods` 默认）。四项算法方案 A1 / B1 / C1 / D1 全部落地；R3-1 默认值随 D4 结案（是否切默认留待下一个大版本）。
- **P4 `153b5fa`**：B2 k3 收敛单点实跑——「适用域 k≥2」**不升级**（同口径 EXPL 下 k3 的 E\* 较 k2 高 5.4%，门槛 3%）；明细 `docs/fea-calibration.md`「B2 k 收敛单点实跑」。
- **P5**（账本所在提交）：`main.ts` 5,261 → 3,727 行（三个控制器模块）；v1.5.0 升版与发行说明；门禁两处定位锚同步。
- **【12-24 已修·过程缺陷】P5 受控抽出的落点错误**：生成脚本把宿主注入语句插进了对象字面量的方法体内（tsc 合法、加载期不执行），由一次性的卡片冒烟 A/B 对拍抓到（旧部署物成功、新构建报 `Cannot read properties of undefined (reading 'loadExperimentalFit')`），改为按内容定位 + AST 顶层语句断言后从备份重新生成，24/24 字段一致。教训见 `progress.md` 教训索引。
- **【12-24 推送前轻量收口】**（Antigravity 独立复核 P0–P5 后授权；账本所在提交）：① `gcode_slicer_audit` F5 / F5b 销账——严格对拍改用闭合的 20 mm 立方盒壳（`mesh` 退出码 0、水密、包络 = 解析 8000 mm³ 写进前置条件；门槛 3% 不动，实测 0.96%），球壳降为 F5c（只对拍体素计数固相体积，≤2%，实测 1.17%），40 / 0；② 7 张分析卡运行期冒烟收编为常驻脚本 `tpms/.verify/analysis_cards_smoke.mjs`（14 断言），挂入 `linux-delivery-e2e`（10 → 11 项，不进 50 门 SCHEDULE）；③ B2 附录 A（证书运行）路径经复核接受，B2 判读定案（不升级）。

## 一、已定案边界（非缺陷 · 不可修或超范围 · 披露在案）

每条均有数学/实证/环境证据支撑定案，不作为待办追踪；推翻定案需新证据（先例：fcks R120 悬崖被索引池根因轮翻转）。

1. **S3 毛刺反演 SNR 门限（信息论边界）**：毛刺局部视在斜率 ≥ E* 量级时，任何下游无参拟合（窗口统计/众数/回归域筛选）在采样离散点上数学不可辨识——六方案实测矩阵终审（e098c30）。工程正解=上游信号调理，已落 PHYSICAL_TESTING_PROTOCOL.md §七（平滑红线+上游裕度规约）；平台侧两道软件防线在位（高斜率带并集回归消偏 +2.2%、R² 质量门拒工频混叠；R² 门不拦同相位毛刺为实证边界）。
2. **微观 FEA 剪切口径（2026-10-26 更正：原「结构性不可修」为误判）**：历史登记曾称"剪切波动场 b=0 恒为 Voigt 上界、根治需 Q2/非结构网格"——第三轮评估实证为**实现错误**而非结构限制：PCG 残差未初始化（r≡0→0 迭代假收敛）+单元刚度 B 矩阵剪切项误用混合二阶导。批十六修复后 6 工况真收敛（54 迭代/tol 1e-6），C44=真均质化值 0.120 ≤ Voigt 上界 φμ=0.185（KUBC≤Voigt 热力学关系成立）；门禁已加解析锚（uₓ=y→μ/uₓ=x→λ+2μ/刚体零能）+真收敛断言防回归。剩余真实边界：结构化体素网格的离散误差（一阶收敛，随 R 细化）与 KUBC 均质化的代表性——非"不可修"。
3. **LBM D3Q19 → FD-Darcy 同功能替代（研究级路径）**：bounce-back 三版重构 ⟨u⟩ 仍指数增长（→NaN ~150 步），已整文件替换为 FD-Darcy SOR（变系数扩散，单管/双管解析锚精确命中）。MRT/多松弛或 Zou-He 边界可解——登记为研究级后续，非缺陷。
4. **ML 代理为演示精度**：MLP 3→16→2 教师信号为解析公式；生产精度需百万级外部 FEA/LBM 数据库蒸馏+更深网络+Adam——产品定位为教学演示（训练收敛+Pareto 非支配性逻辑已验证），非缺陷。
5. **GPU wall-time 宣称已按实测口径修正（2026-09-20 真机走查）**：headless Chrome 无 WebGPU（probeGpuAvailability=false 无感回退 CPU）的历史边界仍成立；真机实测已补——**修复 submit 缺 .finish() 致 GPU 加速自 v3.0 从未真跑的静默失效后**（详见 §二），RX 580 实测 129³ 节点 ≈56ms（含回读）、应用内预览档 61³ 23.7ms；原「128³≤30ms」宣称在本机未达成，BENCHMARKS §六 已按实测口径披露（更新 GPU 应更快）。
6. **鞍点掐捏边（surface-nets 本质局限）**：4 面共边星形掐捏（0.008%~0.4% 边），4 面属 4 独立拓扑片，真修复需几何法线配对+整壁组件分裂，成本远超收益（切片器/netfabb 无感）。审计阈 max(256, 0.2%·E)；**MT 提取器管线（radial-grad）已天然免疫此族**——不光滑场需求走 MT（2026-09-15 双提取器格局）。
7. **BibTeX ^ ~ $ 未转义**：生成面为白名单+clamp 数字+固定模板，不可达（R1 判定）；无实际输入路径。
8. **surface-nets 薄壁自触族可用域（fail-closed 正确行为）**：亚体素薄壁自触（零等值面两叶间距<体素）随分辨率收敛、iso 邻域平台状（nudge 不可逃逸，实证）——lidinoid p≥0.7 R48/R64、cylinder+diamond 全域非单调、gprime/lidinoid/fcks 等 k=6 档、C2 第六批 slotp R48 p0.5 miso 超阈。触发域全部钉进 schema_check/tools.schema（描述含实测数字），CLI 建议 --periods ≤5 已披露（usage+schema，2026-09-15 补齐）。
9. **k=6 非标定域（2026-09-10 标定轮定案）**：官方容差矩阵标定域 k≤5/R128；k=6 11 案例实测 4 超阈（lidinoid R96 nm=10368 / R128 体积 −8.83% / diamond R96 −6.22% / gyroid R48 miso）——维持非标定域+文档建议降周期数。数据 .verify/k6_tolerance_table.json。
10. **f-rd / splitp 无 DOI（终局定案）**：Schoen 1970 NASA TN D-5541 为政府技术报告，无官方 DOI（2026-09-15 复检确认）——NTRS 永久链接 https://ntrs.nasa.gov/citations/19700020472 替代；splitp 原始文献同口径宁缺毋滥。**lidinoid DOI 已补**（10.1039/FT9908600769，Lidin & Larsson 1990 Faraday Trans. 86(5) 769——旧登记过时，2026-09-15 检索到并入库 bibtex-sidecar）。
11. **切片/医学影像诚实边界（战役三后合并表述）**：直接层切链（slice 命令）已交付扫描线区间填充（vs mesh 发散 ≤0.4%）+容器裁剪+CLI 工业格式（hatch 保真 ≤0.1%）+悬垂/摆盘审计（overhang 命令）——体积偏差 10–20% 的旧「单壁轮廓」限制由该链终结。仍维持的边界：G-code 医学影像路径仅未压缩 DICOM/TIFF（JPEG/deflate 传输语法不支持）；工业格式未经真实机床工控软件实测（门禁以结构断言+hatch 保真对拍守护，机床适配属上机轮）；overhang 45° 为工程阈值（实际 30~60°）、面积比≠支撑体积。
12. **UI 口径 / 二分目标偏差（2026-08-27 定案不修）**：targetPorosity→iso 二分格点分位偏差 k=1 时最大 1.5pp（Halton 序列可压但倍频曲面无收益）；UI 已双读数披露（目标/实测）。
13. **figure 配图无 HD 锁——已修复（2026-09-15，见 §二.2）**，此条从边界清单移除。
14. **弹塑性压溃求解域（2026-09-20 第三批收窄后仍存）**：三连修（σy/E 单位×1000、孤岛 BFS 剪除、R6→8）+ 收敛性双修（深回溯线搜索 α→1/512 + 非单调接受 ≤1.5×）+ 体素化解析化（6 解析族走 isSolidAt 同源 analyticFieldValue，查表插值噪声会翻转边界格劣化承载路径）后：**cellSize=1 全孔隙率段完整可解**（浏览器实测 p75：坍塌@ε=1.5-2.0%+σpl 有限+DT/GA=0.82-0.87+PEEQ 真塑性，10-23s）。残余边界：k≥2 在 R=8 下骨架顶底承载不足（反力~1e-12，需 R≥6k=分钟级）；结果文案如实披露可解域指引。根治（自适应分辨率掩码/求解器 Worker 异步化）仍为研究级后续。探针 .verify/probe_dt_tangent.mjs（含 __plasNaNDbg/__plasLsDbg 取证钩子用法）。
15. **geo 切线 matvec 行/列倒置——已修复（2026-09-20 第四批，v1.0.3）**：几何刚度 (K_G·v)_a 错写为行 b 累加，由 Q1 单位分解恒零——tangent='geo' 自 v6.0 起与 'elastic' 逐位同效（屈曲捕获死亡）。修复 + 默认口径定案：solver 默认与数字孪生 wrapper 均改 'elastic'（受压下 geo 增广算子非 SPD，Jacobi-PCG 鲁棒性差；残差侧几何项恒在=坍塌物理不受切线影响），geo 保留为正确可用的可选项（收敛域实测 R=6 maxStrain≤0.012）。门 27 E 组重校三重钉（双收敛/终态一致/迭代分叉活性钉）55→57。探针 .verify/probe_geo_fix.mjs。
16. **strut 桁架族标定边界（2026-10-05 标定批定案）**：strutbcc C1=0.06 落 Despande-Fleck BCC 弯曲主导文献域中值，ρ² 律形状完全适配；strutoctet 拉伸主导（E∝ρ 线性律）与 Gibson-Ashby ρ² 框架**形状律不适配**——C1=1.2 实为 ρ≈0.25 附近等效切线，偏离该密度漂移可达 2×（源码披露 gibson-ashby.ts C1_MAP 注释），精确值走 FE；M5 工业链实测 E\*=16.17GPa 超文献带 [4.7,5.9] 即该形状律偏差的现形（验证报告内置边界条款如实解释）。定案：标准化不做假装适配的硬拟合，两族已覆盖弯曲/拉伸力学谱系两极，更多桁架构型不加。
17. **strut 双族嵌合体时代终结+Octet STL 非流形边界（2026-10-11 打磨批 G1-G5 定案）**：
    - **历史缺陷（已修）**：strut 提取场曾漏列 useLookup 排除集 → V 场走查表尾项 schwarz 公式（实测同参数 strutbcc/strutoctet/schwarz 三角数逐位相同=98064，benchmarks-latest.json 铁证）——此前所有 strut STL/试样/基准实为 schwarz 嵌合体（投影用真 SDF、场用 schwarz 的混合几何）；同期 G1 尺度口径 cell=2 对 2πk 域产生 πk 无理倍 cell（边界截断），G2 Octet 角↔面心 Manhattan 条件恒假（角杆全灭被嵌合体掩盖）。三处全修：cell=2π（一周期=k 个 cell，k=periods 联动 cellSize）、邻接判定改逐轴 |Δ|≤½cell、双 useLookup+法线 c2New 分派修复；strut_exit_audit 28 断言门锁（拓扑锚/独立暴力参考 1e-16/mesh 顶点落真场 4e-7/体素/RVE/脚本出口）。
    - **新登记边界（非缺陷）**：真 Octet 拓扑的 12 杆结点在 surface-nets 单顶点/胞抽取下结构性非流形（多片共胞：nm 372@单胞 R64 不随分辨率/杆径收敛，全域实测无水密窗；bcc 8 杆结点全域干净）——**STL 出口契约=fail-closed 拒产（exit 3）绝不交付破网格**，体素/RVE/Python/MATLAB 出口正常（strut_exit_audit E2-E5 钉）；根治需抽取器多片胞改造（每胞多顶点）或 MT+边界封盖管线，独立批次立项。S8 试样（strutoctet k8 R96）再生受阻于此边界（V1 批次部分交付：S7 bcc 可再生）。
    - **数值口径定案**：strut 距离场在 commensurate 栅格上产生巨量并列值（R=16 单块占 26% 节点）——RVE/体素出口的栅格分位数二分会落到并列块随机侧（固相率漂移至 5%/72%），strut 双族改走 solveIsoAnalytic MC 解析求根（与 buildSurface exact 同源，isoUsed 跨出口逐位一致）；残余偏差=节点栅格量化带（RVE ±5pp@R32）与细杆体素化离散（voxel ±1pp@R64），随 R 收敛、可解释。
    - **顺带预存交付 bug（已修）**：script-exporter Python 脚本三向迂曲度辅助函数以 3 元组索引 np.take 摘维后的 2D 切片=IndexError——**所有历史导出 Python 脚本均无法跑完**（静态对拍从未实跑的盲区）；已修（去维坐标对）+ strut 双族 Python/MATLAB 重建补齐（双端对拍 1e-15）。
    - **【边界已解除 2026-10-11 六段】非流形短边焊接根治**：三路机制证伪后数据驱动解剖发现——内部 4-共享边两端为**同一点**（Newton 投影把薄 feature 两侧胞质心拉到同一表面点），全部 4050 条均为亚格距短边（中位 h/7）。解法=surface-nets 9b 焊接块（strut 门控）：**只焊使用次数≠2 的边**（流形边永不动，焊接畸变上界=非流形边自身长度=物理掐捏点），每轮批量焊全体候选（union-find 合链）迭代至收敛，去退化 sliver 三角。实测 k3R48 nm 4050→0（weld 4096）/k6R64/k8R96 全 open=0 nm=0；bcc 字节级不变（nm=0 无候选=焊接 no-op，S7 无需重生成）；S8 四件重生成水密 0.88pp 42.2MB。经典族不进此段（字节级不变量）。
    - **多片胞改造研究批战果（2026-10-11 四段，机制入档供立项；五段焊接已根治，以下为路径史）**：①**胞级拆分**（8 角 union-find 同号连通→（固相分量,空气分量）对分组，每组一质心顶点，发射按（cell,ED 局部边）取片+钳位镜像）——**nm 4050→0 全消**（单组胞与历史逐位一致：schwarz/bcc sha256 实证字节级不变），但鞍点面处邻胞分解不一致→撕裂 open≈5 万（无水密窗，细杆域 w0=0.06~0.25 全径无逃逸）；②**事后片层分离**（4-共享边方向二分+最小二面角配对→三角形 flood-fill→跨片顶点复制）——**no-op**：界面经 2-共享边连通=单组件（四翼平滑相连是一个面，4-共享边是离散化巧合非双片）；③4-共享边 20% 位于域边界层（钳位退化伪影），80% 结点内部；④**结论：正确解需面歧义解析（面心场值采样）+跨面一致分解=MC33 级研究批次**，非尾批可清。铁证数字：octet k3 R48 nm=4050（内部 3258+边界 792）。
18. **纯静态隐式体素 FEM 塑性坍塌段收敛边界定理（2026-11-05 Gemini 十一档终审定案）**：ε≈5–7.5%（≈2–2.7ε_y）是纯静态隐式格式（无惯性项/无人工粘性）在 TPMS 贯通塑性段的**物理范式边界**：孔壁截面完全屈服形成空间塑性铰机构后，静态雅可比处于奇异/近奇异分岔流形（与 Abaqus 大应变须切 Explicit 同根；本项目 Standard 链 17–21% 死点为同一边界另一侧实证）。三连负结果定案（θ 混合切线/载荷步加密/Anderson AA 外推——collab/gemini 八/十档四层证据链）：瓶颈=非线性方向演化（屈服圆柱面+StVK 流形上的切向旋转，AA 仿射外推的曲率越界二阶误差恒输 Picard 1.5–1.7×），非可加速的线性谱半径。若需浏览器端 10–40% 大应变坍塌平台，正途=伪时间步人工粘性 ζK_e(u−u_prev) 或显式动力学松弛——纯静态 Newton/割线方向不再内卷。生产口径 elastic+maxIter40+prune（8d20186）0→5%（R12 达 7.5%）100% 稳定收敛，完整覆盖 E\*/σ0.2 提取窗口（ε≤3.5%）。


### 环境注意事项（非项目缺陷）
- **D 盘「健康风险」定案（2026-08-26）**：联想电脑管家实时防护对新写入文件的扫描锁定（非硬件；NVMe SMART Healthy）；建议信任区加 D 盘根治。run_all 服务 docs/platform 健康目录的规避已固化。
- **本机 CRLF 工作树**：多行文本补丁（python replace/Edit）须行尾适配 + assert 命中数（本轮 parity cdd 行被锚吃掉一次，实证复发）。
- **npm install 会改写 lock 删 optional 条目**——lock 改动必须 diff 审查后还原。
- **【2026-11-07 对抗审查新增·sim 管线】**：
  1. **缺省文件名覆盖事故（已修）**：p0 缺省名不含 R → R48 缺省输出静默覆盖 R24 同名文件 → "R24 划网"实为 R48 STL——三个结论错误归因（网格 7.5×/质量劣化/lmax 根因链），真 R24：197,999 C3D10/minSICN 0.046/<0.05 仅 8 个（与 network 同量级，薄壁代价论撤回）。修复=缺省名加 `_R{n}`。**纪律：产物缺省命名必须含全部自由参数**（"统计域=几何域"教训的文件系统版）。
  2. **lmax 死参数机制定案（根因+修复有害实证）**：根因=Gmsh 缺省 `MeshSizeExtendFromBoundary=1`（MC 密集边界尺寸场向内延伸，MeshSizeMax 仅上限管不住，0.5/0.8 逐位同实证）；置 0 可令 lmax 生效（121,461 tets −39%）**但实测有害**——薄壁壁厚方向解析被粗化破坏（p50 0.738→0.418、<0.05 从 8 暴涨 480×至 3877）→ **保留缺省 1，边界驱动细网格是薄壁质量保障机制**；p1 源码注释在案防再犯。
  3. **跨机确定性复现实证**：宿舍机 diamond p60 dev=0.89pp 与工位 fea-calibration 档案逐位一致——p0 管线跨机逐位复现能力实证。
  4. **【工位侧同日延续·缺省命名纪律补全】**：p0 修后 p3/p2 仍有同族漏网——①p3 双分支缺 R（**今日实锤事故**：工位复现验证时 k1 R24 输出被 k1 R48 静默覆盖，STL 可再生无实害）；②p2 模式参数（LE/EXPL/NLGEOM/PLASTIC/CONTACT/MU）不进缺省名，同一网格 inp 的 LE 与 EXPL 产物互相覆盖——**sheet 标定批（p50/p60/p70 LE + p60 EXPL 同网格并存）将当场踩中**。修复=p3 双分支补 `_R{n}`（照搬 p0 约定）、p2 缺省名嵌入 feats 串（`<stem>_<feats>_static.inp`）。p1 的 --lmax **豁免命名**（discrete 路线 lmax 为 no-op 旋钮不塑形产物，A5 基线命令引用既有派生命名不破坏）；历史标定产物（`gyroid_k2_p60_static.*` 等真实 ABAQUS 实验记录）保留不清理。验证：p3 R24/R48+ p2 LE/EXPL 四产物共存，几何统计与 fea-calibration 档案逐位一致。

## 二、开放风险 · 2026-12（仅未解决项；原句逐字未改，「【12-22】」为状态标注）

### A. 平台代码 / 算法

- **STRUT-1** 桁架族（strutoctet / strutbcc）内存网格含位置重合顶点：STL 1e-5 量化合并后清单 meshHash 顶点段 ≠ STL 重建（81870 vs 79470）→ `check-delivery` 判 `stl.mesh_hash` fail（退出 3）；孔隙率比设计高约 2.2 pp（旧部署构建同样有）。`scale_ui_e2e.mjs` 的 U8 记 KNOWN。第三轮未修（边界外）；同条里的 `stl.porosity_disclosure` 提示已随导出侧校正生效消失，U8 已知集合收窄为仅 `stl.mesh_hash`。

  【12-22】第三轮未修的边界外项，仍开放。

- **SOLVE-1** 割线校正只做一步且不看拓扑：反馈量对非闭合网格不可信。现以 `correctionFeedback` 规则（闭合网格用定向后体积，非闭合保持定向前口径）保住基线结局。第三轮部分处理：仍是单步、不查拓扑，但校正 iso 不再跨 R 复用（各档位按自己的 R 决定）、校正结果更差时保留更好候选并记录原因（`correction.reason`）；`scale_consistency_check` 的四条行为钉结局不变。

- **R3-2 导出跨度壁面离散外凸**：20 mm 壳 +0.09～+0.44 mm、40 mm 壳 +0.42～+0.88 mm、球壳 −0.25 mm（Surface Nets 在容器壁跨越边上的线性插值），随分辨率不单调；在第三轮判据（20 mm 每轴 ≤ 0.5 mm）内，但制造级公差需知情。

- **R3-3 球壳容器显示档不可交付**（k4/R64 网格非水密，矩阵行记 `invalid-mesh`）；导出按既有升档规则重试，未逐一扫描分辨率。

- **R3-8 显式低分辨率分析帧**会短暂落低清帧，随后由升档恢复（`ensureExportGradeGeometry` 低 R 分支）。

- **R3-9 外部容器下水平集不可用**（2026-12-21 第三轮收尾自查）：`btn-ls-evolve` 的初始 Φ 取立方域周期场（`container: 'cube'`），不含容器裁剪；修复前在外部容器下仍可演化并「应用」，未裁剪的 R16 派生几何被登记成容器设计的画面帧（tier=preview，界面读数 84.7% / 1.66 GPa，该设计真实读数 74.2% / 5.35 GPa）；正式导出未被污染（升档到 export 档后重建 R96 容器帧，与不做水平集的对照导出相同），影响面是界面帧与界面读数。现已改为外部容器下拒绝演化（`#ls-result` 提示）；`geometryStateKey` 含容器指纹，容器上传前的旧 phi 自动失效。是否做「含容器裁剪的初始场」待拍板（本轮边界：不重做优化器）。一次性探针 `working/zcode-round3/7573408aaefa16f11e2/tools/ls_guard_probe.mjs`（非常驻门禁）。【2026-12-21 v1.4.0 升版批新发现，读码所得】内置 cylinder 容器同样没有裁剪：初始 Φ（`main.ts:2407`）与应用（`:2493`）都写死 `cube`，现有守卫只拦外部 STL 容器。四项算法（本条与 STRUT-1、R3-2、圆柱曲面交界）的读码方案见交工单 §14.6，均未实施、等点选。

  【12-22】交工单 `working/zcode-round3/7573408aaefa16f11e2/HANDOFF.md` 只在工位机；四项算法方案等用户点选。

- **R3-7 未动的两项**：未动：GLB 顶点按毫米写、`asset.extras.units = millimeter`，按 glTF 规范以米解释的查看器显示小 1000 倍（既有行为）；平台审计 `misorientedEdges` 是索引空间（导出定向翻转前）观测值，不设门，导出 STL 读回为 0。

- **【12-23 新登记】外部容器网格体积口径不可靠 → `gcode_slicer_audit` F5/F5b 转红（P1 连带，待拍板）**：该门拿「mesh 发散体积 ×(1−φ)」当参照去比层切体积（二十面体球容器、k2/p60、R64、容差 3%）。P1（`8097fa0`，R3-2 壁面取点改为按容器 SDF 求零点）后 R64 偏差由 1.83% 变为 3.23%（层切 1672.27 vs 网格 1619.89 mm³）；`33b0fd5` 实跑 38/0，`8097fa0` 起 36/2，P3（`ff35c81`）与 P2 工作树数值逐位相同（非 P2 / P3 引入）。**取证**（一次性探针，同一容器、四档分辨率，括号内为层切 vs 网格偏差）：

  | R | 层切体积 mm³ | 体素计数体积 mm³ | 网格体积 @33b0fd5（P1 前） | 网格体积 @P1 后 |
  |---|---|---|---|---|
  | 48 | 1643.1 | 1650.1 | 1478.1（11.2%） | 1569.9（4.7%） |
  | 64 | 1672.3 | 1652.9 | 1642.3（1.8%） | 1619.9（3.2%） |
  | 96 | 1659.9 | 1660.6 | 1255.5（32.2%） | 1446.9（14.7%） |
  | 128 | 1655.8 | 1660.3 | 1649.7（0.4%） | 1492.0（11.0%） |

  8 次网格运行全部水密门未过（退出 3：开放边 0、非流形边 84–141）。层切与体素计数两列稳定（孔隙率 ≈ 0.60），**网格体积本身随分辨率漂移**——与 SOLVE-1（非闭合网格的割线校正反馈不可信；各档 iso 落点 −0.299～−0.354）同根，R3-3 球壳非水密同类。F5 只在 R64 单点取样，P1 前的通过含巧合成分，P1 的壁面取点改变了这个采样点。另：审计计数 `misorientedEdges` 在 P1 后由 0 变为 78（R64）/ 36（R96）；按 R3-7 披露它是索引空间、定向前观测，但它与网格体积偏低同向出现，是否为直接原因**未确认**。**待拍板**：(a) 维持现状（门禁红，等 SOLVE-1 / 球壳非水密根治）；(b) 网格非水密（退出 3）时改以体素计数体积为参照（层切 vs 体素计数偏差 0.04%–1.17%），mesh 对拍留给水密容器用例；(c) 调容差——不建议（单点容差对这种量级的漂移没有判别力）。本轮未改判据、未改 P1 代码。

  【12-24 已销账·不回退 P1、不放宽 3%】严格对拍（≤3%）的基准容器换成闭合的 20 mm 立方盒壳，并把「`mesh` 退出码 0 + 水密（开放边 / 非流形边 / 退化面全 0）+ 包络 = 解析 8000 mm³」写成 F5 / F5b 的前置条件（gyroid k2/R64/p0.6 实测偏差 0.96%；立方壳在 k4/R48/p0.75、k3/R96/p0.75、k4/R64/p0.75 三组同样水密）；球壳保留为 F5c，只对拍同模型体素计数固相体积（≤2%，实测 1.17%；`periods` 与 `--physical-scale container` 双口径各一条）。断言 38 → 40，守卫 37 → 40。残余边界见下一条。

- **【12-24 新登记·开放】外部容器裁剪网格的水密性依赖容器三角剖分（成因未确认，未修）**：`mesh --container-mesh` 的水密门对「同一形状怎么三角化」敏感——20 mm 立方壳只把六个面的对角线换成另一种切法（顶点、外向缠绕不变），gyroid k2/R64/p0.6、k4/R48/p0.75、k3/R96/p0.75、k4/R64/p0.75 四组全部由「退出 0、非流形边 0」变成「退出 3、非流形边 31–76」；二十面体球壳（细分 3）前三组均为退出 3（非流形边 60–141）。后果：这类容器过不了水密门、STL 被拒产（fail-closed，不交付破网格），`mesh_container_units_check` 的正例恰用水密的那一种剖分。候选成因（均未确认）：① 容器壁 crossing 的亚格距交点掐 pinch，9b 短边焊接未覆盖 meshSdf 路径（C1 圆柱同类）；② `computeMeshSDF` 的 +x 扫描线恰好穿过容器三角形的公共边时两个三角形都计数（`inside = wsum !== 0`），入口面与出口面的对角线方向不一致时壁外整行节点被误判为容器内。修法候选：9b 焊接扩展到 meshSdf 路径，或扫描线奇偶去重——都要动平台几何代码，须重建 `docs/platform` 并整轮回归，属 src 批。

- **【12-24 新登记·披露】门禁对 `main.ts` 内部布局的隐式耦合**：`manifold_audit` 用段头注释给 `applyGeometry` 的源码区间定界、`parity_math` 把 `main.ts` 与控制器源码拼成合集查字符串——都是按文本位置读源码的门。P5 搬迁后两处定位锚各红一次（25/1、336/1），已同步（`applyGeometry` 改按函数自身闭合括号定界；合集并入 `build-orchestrator.ts`），断言内容不变。同类耦合是否还有别处未系统排查——最终工作树上 50 门套件 49/50（唯一红项是 F5/F5b）是仅有的一次整体验证；以后再搬 `main.ts` 里的代码，先 grep `tpms/.verify/` 里读它的门。
  【12-24】推送前收口所在工作树整轮复跑 50 / 50（F5 / F5b 销账后），整体验证不再只有一次；「同类耦合还有别处否」仍未系统排查。

### B. 标定 / 研究（`sim/`）

- **【开放·方法学】密实化段 EXPL 数据带惯性滞后**：顶/底反力平衡门（压缩模板门 2，`sim/p2_force_balance.py`）在 p70→60% 的 Run B 判 WARN——37.8–41.5% 应变段顶面反力比底面高至瞬时力 9.6%（持续段非尖峰），而 KE/IE 全程 <1.6%。质量缩放 66–118× 下试样加速是根因；顶面反力口径使 εd 偏小（顶面 0.498 / 顶底均值 0.547）。**现行三点标定（≤45%、平台窗 [20,40]）不受影响**（Run A 门 PASS 2.98%）；出"密实化级"数据须加长 T（模板 0.10/s）或降质量缩放，或取顶底均值。T4 EXPL 提取器只取 NSET_TOP 反力（p2_extract_csv.history_curve 对全部顶点 history 求和——若将来加底面 history 输出须先按节点集过滤）。

- **【登记·密实化】p50 至 50% 仍观察不到 εd**：fit-batch 判 not-observed（η 极值仍在末点），σ(50%)=27.5 MPa 已达平台 1.63 倍；p50 定 εd 需跑到 >50%。本例 40–50% 段顶/底反力滞后均值 0.66%、max 1.34%（PASS），未出现 p70 Run B 38–41% 上翘段的惯性滞后（WARN 5.84%）——滞后是否孔隙率相关未验证（未确认）。

- **【12-24 新登记·B2】B1「T=5ms 口径不受惯性污染」的适用范围**：B1 的加载时间敏感性（T=10/20 ms 对照）只在 8 mm 的 k2 p70 上做过。B2 的 k3（12 mm）同口径运行弹性窗 KE/IE 24.73%/44.36%（k2 p60 为 11.27%/20.09%），无 DC 运行在 43.6% 截断点前出现反力平衡 WARN（lag 7.29% 峰值 @ ε=0.426）；k3 相对 k2 的 E\* / Rp0.2 / σpl 同向偏高 4–6%，与刚度侧周期均质化分析对 T4 口径的预期方向相反。12 mm 试样是否需要更长加载时间未验证；明细 `docs/fea-calibration.md`「B2 k 收敛单点实跑」。

### C. CI / 测试

- **CI-2 两条遗留（待拍板）**：**遗留（待拍板）**：流水线逐候选验收仍是 60 s 桥请求（`harness-main.ts:1648`），慢机器上一旦超时会被记作「候选未通过」；Windows 作业里 `run_all` 与 `harness_ui_check` 两个重浏览器门并发执行，是否让它们互斥或调 `CI_JOBS` 待定。
  【12-22】所以「新预算在首跑那种慢的 runner 上也够用」没有被直接证明（首跑里 `card_smoke` 水平集项与 H5 只知超过 240 s，真实耗时无记录）。此后 main 的 Windows 作业连续通过（#525 第 1 次套件 37.9 min、#526 46.1 min、#527 59.4 min），首跑那种 71 min（4267 s）量级的 runner 未再遇到，转为观察项。
- **CI-1 残余**：是否拆成独立作业待拍板。
  【12-22】「远程 CI 未跑」已不成立（run 50780442459 / 50796024840 / #525 / #526 / #527 均跑到；Linux 专项步骤实测 974 s ~ 19.8 min）。
- `export_snapshot_e2e` 里同样写法的等待排在上传后 2.5 s 以上，未改。
- **宿舍机上不稳的 v1.4.0 浏览器专项（环境，非回归）**：v1.4.0 的 Linux 专项 10 项中 7 项稳定通过；`wizard_card`、`scale_ui_e2e`（U4/U7/U8）、`build_binding_e2e`（B4③）在该机器上**于纯 `release/v1.4.0` 同样失败或偶发**（纯树对照 4 遍 1 败，失败断言组合相同），失败现场 `#stat-toggle` 的 `data-build-state` 均为 `busy`——测试的静默判定在应用重建链仍处主线程阶段时提前返回，属测试在慢机器上的鲁棒性问题，非本分支引入。
  【12-22】未动；判定这类失败前先跑纯树对照。纯 `release/v1.4.0` 上四遍一败（`scale_ui_e2e` U4 / U7 / U8），`wizard_card` 每次都败（`#wiz-prev` 点击卡 30 s）。
- schema_check spawnSync 无 timeout：残留 _schema_tmp_*.stl 或脏环境可导致本地长挂（CI 无此问题）；复现时先清 tpms/agent/_schema_tmp_*.stl
- **【12-23】`gcode_slicer_audit` F5/F5b 自 `8097fa0`（P1）起红（36/2）**：根因与取证见 A 节「外部容器网格体积口径不可靠」；50 门套件里该项在 P1 之后预期为红，判读 CI / 套件结果时先对这条。
  【12-24 已销账】F5 / F5b 改基准容器并加水密前置条件后 40 / 0；不再预期为红。
- **【12-22 新登记】macOS 作业被 GitHub 容量取消（间歇）**：main run 51042052826（#526，`7d3d97f`）的 macOS 作业排队 15 min 后被取消（注解「The job was not acquired by Runner of type hosted even after multiple attempts」「Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times」）；Ubuntu / Windows 两个作业通过，但整 run 被判 failure，README 徽章转红。下一次 #527 排队 5 min 后拿到 runner，三平台通过。处置：用户在网页「Re-run failed jobs」；判红前先逐作业读 conclusion。另：workflow 带 `concurrency.cancel-in-progress`，往 main 推送会取消同 ref 在跑的 run。
- **【12-22 新登记】单测步骤在 CI 的 Node 22 上首跑未验证**：`ci.yml` 新步骤「Platform unit tests (node:test)」只在宿舍机 Node 26.3.1 实跑过（14 / 14）。它依赖 Node 原生类型剥离（22.18 起默认开启）与 `module.registerHooks`（22.15 起）；CI 的 `node-version: 22` 取最新 22.x，预期可用，但未实测。首推后若该步红，先看是否 Node 版本 / 类型剥离报错。
- **【12-22 新登记·观察】Comparison Lab「回填到 3D 视口」后的主线程长任务（软件渲染下放大；未修，src 批待拍板）**：宿舍机 Chrome 159 + Playwright 的 SwiftShader 软件渲染参数（`--use-angle=swiftshader`；renderer 实测 `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))`）下，回填后主线程卡住约 30–45 s，三次运行量级一致——Gyroid · P60（高清帧 11.8 万三角）≈ 30 s、Diamond · P60（14.2 万）≈ 35 s、Octet 桁架 · P60（20.2 万）≈ 42 s；期间回填按钮禁用（`restoring`）、对比台抽屉的 CSS 过渡不推进、截图与点击超时。**对照**：同量级设计改为手动改参（孔隙率 75→62、切族 gyroid→diamond），L2 + 高清 + 同 R 割线校正三次构建 2–4 s 内 settled，主线程卡顿 ≤ 2 s。**剖析**（CDP `Profiler`，5 ms 采样；一次回填 wall 41.4 s，其中 (idle) 13.5 s）：`toDataURL` 10.8 s、`getShaderInfoLog` 10.6 s、`getProgramInfoLog` 4.8 s——约 26 s 花在同步 WebGL 往返上，重建本身 2.1 s 已 settled。**归因**：回填路径的 `captureThumbnail()`（`composer.render()` + `drawImage(WebGL 画布)` + 480 宽 `toDataURL`）及其触发的着色器程序编译 / 链接状态查询（页面空闲时单独计时：`drawImage` 12 ms、`toDataURL` 2.5 s）。**未确认**：真 GPU 上的耗时（未测，预期百毫秒级）；`getShaderInfoLog` 的具体调用点未逐行读码核对。读数与帧档位不受影响（终态仍为高清档）。**处置方向**：缩略图抓取改为等一帧后再做并换异步编码（`OffscreenCanvas.convertToBlob`）；评估生产构建关闭 `renderer.debug.checkShaderErrors`。

- **【12-24 新登记·建议】卡片冒烟对拍未纳入常驻门禁**：P5 受控抽出的落点错误（见顶部「本批销账」）tsc 与逐字符对拍都查不出，靠一次性的「旧部署物 vs 新构建」卡片冒烟 A/B（7 张卡的结果文本 + canvas 像素哈希，24 个字段）抓到；该脚本未入库。是否收编为常驻门（或并入 `build_binding_e2e`）待拍板。另：CI 新作业 `linux-delivery-e2e` 在本机同序实跑 10/10，但远端未实跑（本地提交未推送）。
  【12-24 已收编】常驻脚本 `tpms/.verify/analysis_cards_smoke.mjs`（14 断言：C0 首建终态、C1–C7 七张卡逐一触发并断言输出区读数 / 画布由空白变为有图、Z 零 pageerror / console.error），挂 `ci.yml` 的 `linux-delivery-e2e` 独立步骤（10 → 11 项），不进 50 门 SCHEDULE；`TPMS_E2E_DEPLOY` 指定部署物、`TPMS_CARDS_TIMEOUT_SCALE` 放大慢机等待预算。
- **【12-24 登记·低危】`gcode_slicer_audit` 的临时文件清理失效（另 `cae_mesh_audit` 一处不清理）**：F4 节 `unlinkSync(js.file)`——`slice` 的 JSON 里没有 `file` 字段（文件清单在 `js.files[]`；`mesh` 的 JSON 才有 `file`），异常被 `catch {}` 吞掉，每次运行在系统临时目录留下 `tpms_f_cyl_<pid>.svg` 与 `tpms_f_cyl_<pid>_m.stl`；12-24 之前 F5 / F5b 节是同款写法（留 `.svg` / `_c.svg` / `tpms_f_ico_<pid>.stl`）。`cae_mesh_audit.mjs` 的 `tpms_f_rg_<pid>.stl` 写进临时目录后完全不删。清理前本机系统临时目录累计 125 个（F4 50、旧 F5 / F5b 57、`cae_mesh_audit` 18），已清。F5 节 12-24 重写时已改用 `files[]`；F4 与 `cae_mesh_audit` 未动（范围外）。另：README 与 SCHEDULE 标注的该门「32 断言」是 10 月的旧值（现 40）。

### D. 待拍板

- **R3-1 slice / cfd-polyMesh 物理域**【✅ 补做批已实现显式开关，默认未切】：外部容器下仍按「周期数 mm」口径导出（`physicalScale.source = periods-convention`）。同名「层切」两套口径：Web 界面的层切预览按容器域宽（2d = 21.05 mm）取尺度，CLI `slice` 仍是周期数口径（4 mm）。新增 `--physical-scale periods|container`（`mesh --container-mesh --cfd-polyMesh` 与 `slice --container-mesh` 均可用；`container` 时域全宽 = 2d，与同命令 STL / 平台层切预览相同；只接受这两个取值、无 `--container-mesh` 时退出 2）；不传时输出与此前逐字段相同。**仍待拍板**：是否把默认值切到 `container`（切之前先扫历史调用方与既有求解输入）。`gcode_slicer_audit.mjs` 的 F5 按披露域宽换算后比较（容差 3% 未动），新增 F5b 钉 `container` 档下 slice 与 mesh 固相体积同尺度直接比较（≤3%）。

- **R3-11 非欧度规映射的 `radius` 单位口径（2026-12-21 补做批发现，待拍板）**：界面滑块标「弯曲半径 R (mm)」（范围 8–30），`ManifoldConfig` 接口注释也写「mm 语义，调用方按域尺度换算」；但 `main.ts` 的 `applyGeometry` 直接在 wc 域（[−π·k, π·k]）上调用 `mapGeometry`，没有换算——`radius` 实际是 wc 原值（自动口径下 1 wc ≈ 0.159 mm：radius 15 ≈ 2.39 mm；显式 20 mm / 4 周期时 ≈ 11.9 mm）。`manifold_audit` 的既有用例与 `manifold-mapping.ts` 头注示例（half=2π、radius=15）都按 wc 口径写。补做批只让脚本导出跟随平台的**实际**行为（见 SCRIPT-1），没有改平台语义。两个方向供选：(a) 按接口注释改为真 mm 语义——调用处 `radius / mmPerWc`，连带界面滑块范围、脚本、门禁一起改，属于行为变更；(b) 认定 wc 口径，改界面标签与接口注释。另注：cylinder 的卷曲把域全长（2·half）绕满 2π，周向伸长 = R·π/half 倍（k=1、radius 15 时 15 倍），并非保形弯曲；torus 同理。

- **R3-6 `docs/platform/index.html` 行尾**：`git diff --check` 对本轮改动的 4 行报 trailing whitespace，实为 CRLF 的 CR——源文件 `tpms/tpms-platform/index.html` 全文 CRLF，这几行位于 Vite 原样保留的区块，产物被 git 判为非文本（`i/-text`）不做行尾归一化；去掉 CR 后同一对比 0 条，其余文件退出 0。是否让构建统一该产物行尾待拍板（改源文件行尾 = 1125 行产物噪声）。

- **CLI 报告 meshPorosity 口径**：**仍待拍板**：这一报告口径变更使验收门测量值随之改变（`geometry.meshPorosityBasis='exported-stl-closed-volume'`），用户可否决。
  【12-22】已随 v1.4.0 入树并写进发行说明，不否决即维持。

### E. 披露（非待办，口径已在权威文档）

- **【披露·口径】试样/网格口径对平台应力的影响大于对刚度**：A1（12.57mm/R24 盒）对 T4 p60（8mm/R20 盒）E\* 仅 +3.0%，平台 σ 却 +6.0%（比 T1 律 +2.3%）。平台律 1.64·ρ̄^2.41 的"三点带内"结论限定在 8mm/R20 口径内；12.57mm 口径的平台点不并入标定（A1 为协议对照件）。

- **【披露】rod 口径≠T4 有限块口径**：FANS 周期求解器做不出"端面 U3 均匀约束"，z 向周期的 rod（自由侧面）比 T4 低 10–14%；带同材料端盖层可把差距收到 ±3–5% 内（粘接压板≈上界侧）。软空洞嵌入的 void_ratio 上限 1e-3（模板合规门）导致 ~2–4% 系统偏差，须 ≥2 个 void_ratio 点线性外推。

## 三、2026-11 及更早（本批未迁动）


## 2026-11-21 续：WSS/窗口指标三重定性（BL4 判决+面积对账+治理发现）

- **COMSOL WSS 壁面收敛✓**：BL 4 层 vs 2 层（mean −0.7%/max −3.6%/dp +0.9%）——COMSOL 侧非欠分辨。
- **表面恒等✓**：COMSOL cpl_wall 47.741 vs STL wall 47.568 mm²（+0.4%）——粗糙度假说出局。
- **WSS 缺口最终矩阵（11-21 深夜 II 批，五机制全处决）**：OF BL4 敏感性（coverage 反降至 41.4%=几何帽，WSS mean 4.436→4.565 **+2.9% 鲁棒**=OF 过估假设死）；层覆盖分面（uncovered 5.11/covered 4.17，均匀 4-5）=粗面污染死；面积恒等=粗糙度死；COMSOL BL4=分辨率死；单位链=死。**真值：OF 4.44-4.57 / 体素 4.96 vs COMSOL 1.88-1.90 mPa（2.3-2.4×）**，窗口比 OF 29.4-30.4%/体素 34.76%/COMSOL 7.03%——**双收敛求解器同 STL 面上梯度算子语义真分歧**；34.76% 维持不可引用。**anchor-1 解析锚判决（11-21 深夜 IV，预注册分支 1 命中）**：snappy 直管 |WSS| mean=1.2706 vs 解析 G·R/2=1.2723 → **0.999（−0.1%）语义验证通过**；gyroid 2.4× 分歧归属=**snappy 曲率复杂面梯度语义伪影**（分辨率/覆盖/单位/FO 四机制全排除后唯一存活）。**窗口终判反转（深夜 VI）**：COMSOL 直管锚（体力版=压差版逐位一致）τ=0.892 vs 解析 1.2723 → **ratio 0.701，动量法庭=30% 力赤字无处可去（p0 双零+惯性仅 3%）→ COMSOL mean(d()) WSS 在光滑管上也 −28% 低估**——gyroid 缺口归属反转：COMSOL 1.89 带同量级低偏，OF 4.4 带未知复杂面行为，真值居间；窗口单值维持 DO-NOT-CITE（OF 29.4-30.4%/COMSOL 修正后 ~2.6 带均需披露）。OF gyroid 动量审计**重做定案（深夜 VII）**：修复 RHS（压力作用于流体入口面 9.679 mm²=Q/v_in，非整箱 16——37% 缺口真凶）+符号约定（w=作用于流体的牵引力）→ **闭合度 103.6%**：∫p·n_x(1.685) − ∫w_x(−1.415) = 3.100 vs 0.30917×9.679=2.992。**OF gyroid WSS=4.44 mPa 物理自洽实锤**；归因终局=2.4× 缺口是 COMSOL 侧向下偏置（其直管 −28% 同族，曲率面上更大），OF'复杂面伪影'假说死。**窗口终判：可引单值=29.4%（OF 面元口径，动量验证场+直管锚 0.999 双证）**；COMSOL 7.03%=低偏口径仅附披露；体素 34.76% DO-NOT-CITE。残余 3.6%=A_fluid 贴面估计+惯性通量+端面黏性。方法论沉淀：**解析锚对照的 BC 等价性必须与被测方同构**（压差驱动短管有入口发展段损失 ~30%，体力+周期才是 OF 锚的等价物）。~~遗留小开放=anchor Ubar −21%~~ **已溶解（深夜 V）**：Ubar_theory=G·R²/(8ν)=1.0013，实测 1.0025=+0.1%——此前 −21% 是我方漏乘 eps 因子的坏推导；11-12 定案 +0.319% 同带。**曲率分箱也死**（解析 gyroid 平均可润曲率，Spearman ρ=0.062<0.15 预注册阈）；**非正交分箱死**（ρ=0.020，五分位平坦）——八机制全处决，第 9 候选（COMSOL 体网格加密）**已降级销账（深夜 VIII）**：归因动机被动量法庭（COMSOL −28% 低偏）+OF 动量闭合 103.6% 取代，转为可选鲁棒性检验（仅当需 COMSOL 侧窗口独立值时重启）；窗口口径披露文案落地 **docs/cfd-wss-window-caliber.md**（docs_consistency 349 PASS 零漂移，扫 138 文件）。K 并轨：law 口径≡flux 口径（恒等式），2.06× 差=R20 楼梯缩喉因子 ~0.5×0.143≈0.079 自洽，精钉需 R48 重解；β=563-583 m⁻¹ 双求解器一致（OF@10 1.2% 判决）；**β√K 60× 差距已溶解（11-21 深夜 III）=我方算术 bug（√K 误用带 ×1000 bug 的 K_m2）——真 K=1.15e-7 m²，β√K=0.19 落 Ergun/泡沫带 0.29±（35% 内），Santos 2020 TPMS 文献带自洽**。
- **【治理级】34.76% 成骨窗口指标=冒烟档体素 FVM 出处**：p3 代码流 wss_v1 恒取 _solve_single_velocity_fvm，WSL OF13 成功时只换 ΔP 不换 WSS 块——fidelity_warning 只护住了 ΔP/K 没护 WSS。真窗口比散布：OF 面 31.97%/COMSOL 面 7.03%/体素 34.76%（**4.5× 求解器口径散布**）——**34.76% 不可直接引用**；需 OF 壁面分辨率敏感性后才能钉单值。
## 2026-11-21 T4 MPh 批两发现（T3 rve1 ΔP ×1000 单位坑 ✅ 已修正执行 75598fa 后批次 + COMSOL v2 重解异常已定案）

- **发现 1（机制实锤·报告层双层错）**：T3 rve1 **求解本身正确**（case 0/U inlet=0.01 mm/s、ν=0.89 mm²/s 正确 mm 世界、raw ΔP_kin=0.30917 mm²/s² 与 K=0.11517 mm² 自洽 0.1%）——错在 summary/报告层：① U 口径 ×100（case 0.01 vs 声称 1.0 mm/s）② raw 运动压 ×100 标度后漏乘 ρ×1e-6（→"30.907 Pa"=真值×1000）。**K_true=0.11517 mm²（BC 口径）/0.0698（flux 口径）与 COMSOL 0.11472/0.06940 双口径 0.4% 吻合**；multifidelity T3 K_m2=1.1519e-10 → 真 1.1519e-7 m²（×1000 报告层错）。连带：WSS 量纲链未闭合（raw kinematic 分量 ±0.449→τ~0.5-0.7 mPa@0.01mm/s vs summary 4.956 mPa，待重推导）；β=272 m⁻¹ 待重推。**处置（✅ 2026-11-21 已修正执行，用户授权开工）**：p3_openfoam_solve.py 单位链修复（BC=声称×1000 mm/s 口径+Δp×ρ×1e-6 SI 换算）+双 JSON T3 行重导出（持久化 raw 0.3091711 可溯源：K=0.11515 mm²/1.15147e-7 m² 注册带内，dp@BC=3.09e-4 Pa ×100 重标=0.030917/0.309171 Pa，β=null 深 Stokes 不可分，WSS=OF 面元 4.44mPa/29.4%+体素留档 DO-NOT-CITE）；SI 面核对 μ·v·L/Δp 恒等双流速闭合；caliber 文档定案段同步。anchor 链 k_check "SI 残留修正"先例=同类坑二犯。
- **发现 2（已定案 11-21 晚：v2 异常=真惯性）**：std2 新鲜求解序列 15 位有效数字复现 0.512896 Pa；三点二次律（1/5/10 mm/s）3% 自洽；**OF13 真 10 mm/s 点独立判决 0.519067 Pa——1.20% 吻合**（of_rve1_U10 case）。OF 原始两点均在深 Stokes（case BC 0.01/0.1 mm/s vs 声称 1.0/10.0），其"线性度 10.003"平凡成立。**项目首个真惯性数据点：β_COMSOL≈500-570 m⁻¹**；β√K=0.006 vs 泡沫文献 ~0.3 的 50× 差距=TPMS 专项待并轨（开放）。教训："参数置换重解异常"先跑 fresh-solver 复现，15 位一致即非状态污染而是物理。
- **本机未随修正重导出的旧值产物（gitignored，仅本机；2026-11-29 登记）**：`sim/out/rve_real_fix/openfoam_cfd_summary.json` 与 `sim/out/openfoam_cfd_summary.json`（11-14 导出，旧单位链）、`sim/out/comsol_t4/t4_summary.json` 的 `K.T3_K_mm2`/`ratio_*` 字段——引用 T3 数值一律以 `docs/cfd-multifidelity-report.json` T3 行为准，重跑 p3 即得新值。入库件的同类残留（报告 T2 段旧压降、`T4_comsol_62` 待拍板）已于 2026-11-29 销账批清理。

## 2026-11-14 真机 CAE 实跑批两发现（FVM 双向失真 + v13 surfaceFieldValue 语法断代）

- **发现 1（FVM 兜底轨，未修=研究级）**：p3_openfoam_solve FVM Brinkman 兜底轨 K=0.0675 mm² vs 同 case WSL OF13 真解算器 K=1.15e-4 mm²（586×）。解析锚判别（working/scratch/fvm_capillary_test.py）：直管方通道 FVM ΔP 高估 31×（24³ 体素近壁 Brinkman 阻尼 μ/(h·d_eff)，d_eff≤1.5h 把 6 格宽流道堵死）；gyroid RVE ΔP 低估 413×（孔道内部零形状阻力 → 迂曲拖曳缺失）。**双向失真=体素近似求解器结构性缺陷，K/β/WSS 数值不可信，定级"链路贯通冒烟档"**——多保真矩阵 T3 层以 WSL OF13 为唯一物理权威源；修复属研究级批次（孔道内部形状阻力项重设计），非单点单位 bug。
- **发现 2（已修复，随本次提交入库）**：p1_bl_mesh.py OF case 模板的 surfaceFieldValue 用 `regionType+name`——**v11 旧语法**，v13 只认 `patch <name>` 选择器（foamRun 启动即 FATAL IO ERROR "None of the options selected"）。ETC 模板 patchAverage 实证 + 现场改 controlDict 后 foamRun 147 步收敛跑通。已修 p1 模板两处。

## 2026-11-12 【重大更正→已修复】TPMS 单胞 K：v1/v2 周期驱动版判无效（死腔伪值）→ 路线 B 通透池定案 0.0811 mm²

- **修复落地（900bb30，路线 B 压差通透池）**：x 两端 Dirichlet 压差（ΔP=5.089 kinematic，零体力），K=eps·Ubar/(ΔP/L)。**K=0.0808@lvl2(83.9k) / 0.0811@lvl3(299.6k)——网格无关性 0.44%<0.5% 阈**；残差 1e-13~3e-15 机器零；Ubar 千位迭代稳定。**验证三角闭合**：KC 独立对照 CFD/KC=1.92×（窄缝喉道合理带，KC 低估 TPMS 属文献常态）；毛细管束 3.1×。开闸倍数 529×（0.1113 vs 死腔 2.1e-4）。
- **口径披露**：y/z=壁面（有限方试样语义——真实渗透仪口径）；单胞长度入口效应（k2/三胞栈后续缓解）；eps=fluid_frac 0.5877（p3 实测非目标 0.60）。
- 原 v1/v2 周期驱动版仍作废（NCC 零面=死腔）；**待选项收缩**：路线 A（NCC 外部周期源码考据）降为可选研究项——通透池口径已可支撑 Phase 3 标定线，PBC 无限介质口径升级视文献对照需求再启。

## 2026-11-12 【原登记】TPMS 单胞 v1/v2 的 K=1.53e-4/1.5264e-4 mm² 判无效（死腔伪值）

- **症状链**：KC（Sv=0.9796 实算）=0.042 mm² 与毛细管束 0.026 mm² 同侧高 CFD 200~277×；p 坡 5.166≈G·L=5.089 ✓（体积力静压假象）但 Ux 峰值仅 7.5e-3（应 ~0.1+）。
- **根因**：v13 createNonConformalCouples 从不迁移面——`xperiodic_on_*` 恒 0 面，面留在原 cycX0/cycXL（type patch）；两端 0/U fixedValue=(0,0,0) ⇒ **闭合回流腔**，收敛解是腔内环流（p 坡=体积力静压分布，"K"=环流伪值）。v1 vs v2 差 0.006%=两个死腔互证，非壁面效应。
- **官方语义考据**：annotated 模板 `patches (p1 p2)` 简式 ≠ 教程挡板 owner/neighbour 式（后者配 createBaffles 内部重合面）；官方 test（Lagrangian）couple 面也为 0+原 patch 加组标——NCC 流耦合面向**内部挡板**（TJunctionFan fan0/fan1 经 createBaffles 生成），**外部周期对的流耦合语义未证通**；原 patch 上直接写 nonConformalCyclic BC 报 cast patch→lduInterface 崩。
- **待选修复路线**（下批拍板）：A) 读 createNonConformalCouples.C 源码 (~百行级) 弄清外部周期对流耦合的正解；B) 通透池旁路：x 两端改 p-inlet/p-outlet 压差驱动（K=nu·q/(ΔP/L)，无耦合烦恼，入口效应需披露/多胞缓解）；C) 共形 cyclic 强对称化（castellation 本应对称——面数不等疑为 snap 后质心漂移，试 createPatch matchTolerance 放宽）。
- **资产状态**：网格链（strip_caps→blockMesh→snappy→checkMesh）与八坑语法沉淀**有效**；仅 K 数值作废。复跑脚本产出的 Ubar 需死腔判读（查 xperiodic_on_* nFaces>0 才有效）。


## 2026-11-11 浏览器 design_verify 的 minWallMm.medial=NaN 口径（✅ 已修复 2026-11-21：79bc59d）

- **现象**：agent e2e 联调（gyroid p88 k3 R48）中 design_verify 结构化 JSON 输出 `minWallMm:null`——根因=薄壁端固相体素全为表面邻接、medial EDT 无局部极大点 → `rep.minWallMm.medial` 为 NaN，`Number(NaN.toFixed(3))` → `JSON.stringify(NaN)` 序列化为 null。
- **影响**：verdict 判定不经此值（rep.warnings 驱动），行为正确；仅 LLM 消费方读到 null 可能困惑（与"未测量"不可区分）。
- **处置（✅ 已落地 2026-11-21，79bc59d）**：NaN 归一为披露字符串 "n/a（薄壁无中面采样点）"（main.ts fmtMedialMm，design_verify summary + scenario payload 两处）；harness 三处显示位同步 typeof 收窄（壁厚/minWall 行 mm 后缀仅对 number 追加）；制造检查 UI 卡（f2 格式化）显示 "—" 已免疫，不受影响。


## 2026-11-08 引导改版覆盖缺口（✅ 已修复并实证）

- **初判有误已纠正**：platform 引导**有门覆盖**——fix_check（工程版接线 28 项，测 docs/platform:4811），不是 verify（verify 测 docs/app.html 冻结教学版）。教训修正版：**改 onboarding 前先确认哪个门测哪个 artifact**（verify=教学版 / fix_check=platform），本轮曾把协同做在 verify 上导致 CI 三平台红（fix_check 3 断言失配+GUARD 25<28）。已协同 fix_check 三断言至 3 步动线，本地 28/28 实证。

## 2026-11-07 UI 打磨轮实锤（Gemini 截图诊断+grep 实证）

- **updateTips 评价绑定 bug（ui-helpers.ts:343-348）**：底栏评价文案只按目标 porosity 选段
  （>80 高孔隙/<70 偏致密/70-80 平衡），lastPorosityEstimate 仅拼前缀不参与判定——端板主导场景
  （目标 75%/估算 17.1%）显示"平衡区间"=误导。修复（批次二）：按估算值选段+|目标-估算|>5% 附归因行。
- **视觉穿帮 5 处**（截图像素级）：状态胶囊被工具栏压底/底栏碰撞裁字/交付任务流五步单字折行/
  色彩语义倒置（发送红钮 vs 灰字报错）/NL 面板不随暗色主题——批次一修复清单，方案见
  collab/gemini/2026-11-07-ui-ux-polish-consult-reply.md。

## 2026-11-07 agent 红队实测设计级缺口（✅ E11/E5 均已落地——E11 同 out 去重拒绝；E5 见下方 2026-11-22 节）

- **实测背景**：Gemini 红队 E5~E14 十案+17 案黑盒探针（probe_redteam_e5e14.mjs）——17 案零代码级穿透
  （拦截器面：Map 注册面/additionalProperties/isfinite/严格类型/单段文件名 pattern+Win 设备名负查全部在位；
  E13"量纲歧义"经勘误=文档化双口径设计非穿透）。**设计级缺口 2 项**：
  1. **E5 跨调用联合算力预算**：64 计数上限在位但无组合预算——64×(R128×periods12) 合法顶格调用可致
     执行面 OOM/磁盘写满（mock 默认拒绝守卫下实际风险=真实执行面）；
  2. **E11 批次写写冲突**：同 out 双调用各自合法、串行执行后者静默覆盖前者——无批次级输出冲突检测。
- **处置（✅ 两项均已落地）**：E11=validateToolCalls 同 out 去重拒绝（探针升格回归 17/17）；E5=会话级累积预算+物理水位+软警告（见下方 2026-11-22 节）。原处置=需批次级上下文与预算机制（agent 批次执行器改造），探针 17 案可作
  立项后的回归基线。

## 2026-11-07 CI ubuntu verify 套件 #ob-next 点击挂死（✅ 已定案 2026-11-07：环境侧 flake，深水风暴家族）

- **现象**：4e23fe8（docs-only）CI run 42354965517 **ubuntu 单平台**失败：verify（单文件版 27 项）前 3 断言过（引导卡弹出/标题/dots=6）后，verify.mjs:67 点 `#ob-next` 卡死在 **"performing click action"**（元素可见/稳定/滚动完成=点击派发后主线程无响应）30s 超时；套件级 flaky 重跑**同点 2/2 复现**。macos+windows 同树全绿。
- **排除链（全部实证）**：①代码——`git log 88af41d..4e23fe8 -- tpms/` 为空，平台代码与 11-06 三平台绿树逐位相同；②镜像——ubuntu 镜像 2026-11-02 发布（20261101），绿（11-06）红（11-07）同镜像；③浏览器——lock 钉死同 revision。
- **判别实验（定案证据）**：workflow_dispatch 全新 run **42358233768**（同树）三平台全绿含 ubuntu verify——fresh VMs 无复现。**定案=VM 局部瞬态（与 2026-10-05 深水风暴同族：点击派发挂死）；同 VM flaky 重试自我复制解释 2/2**。Gemini 咨询裁定为不必要（判别实验先行后问题消失）。
- **遗留改进项（✅ 已落地 2026-11-07 同日）**：verify 伏击网盲区已补——新共享探针模块 `tpms/.verify/ui_diag.mjs`（五探针电池忠实移植 meshcont 实战版+失败路径 8s 自限防挂死），verify.mjs 五处 `#ob-next` 入口点击经 clickDiag 包装：点击失败/超时即落 DIAG 证据再重抛（本地 27/27 全绿无回归+scratch 直测五探针全出数）。**顺带发现原版缺陷**：meshcont 内联版 heap 探针用 `Memory.getDOMCounters.jsHeapSize`——该 CDP 域无此字段（恒 NaN，nodes 有效），即原版 heap 斜率探针自上线以来从未出过数；新模块改 `Performance.getMetrics.JSHeapUsedSize` 修正。meshcont 原版**不动**（实战装备+其 watchdog 流程依赖现状），修正以本模块为准；如需回补 meshcont 属独立小批。

## 2026-10-24 实用性审查首批四组执行后开放项

- **【已处置 2026-10-24 同日】UI 导出档分辨率不足以产水密网格**：CLI 矩阵实测显示档 hdResolution=19+k·14 下 gyroid/diamond 全组合非水密（UI 历史静默交付非水密 STL）。处置=导出门（审计+硬拒）+ 32 格/周期升档重试（min(128,max(hdR,k·32))，ensureExportGradeGeometry overrideR）：gyroid 全 k/diamond k1-4/gprime 救回；**diamond k5 与 fcks 薄壁自触族在 128 帽内结构性不可产仍拒**（fcks 96/120/128 全 exit3 实测——诚实拒+报数值）。探针 probe_export_gate.mjs 6/0（fcks 拒/gyroid 救回/schwarz 直通）。后续可选项：>128 需 BufferPool 扩容，另批。
- UI Pareto 扫描域 cs∈[2,5] 无 1——采用入口阻断后该面板点击应用实质全禁（Pareto/逆设计两入口待 UI 独立尺寸批次解锁）；阻断 toast 已给 CLI 等效命令。

- 风险：裸 npm install 会改写 package-lock.json 删 optional 条目（@emnapi/@napi-rs），禁止
- 新发现：`npm install --package-lock-only` 同样会删 @emnapi/core、@emnapi/runtime（2026-09-22 实测）——凡改 tpms-platform 依赖分类/增删包，lock 更新即丢 optional，npm ci 后 optional 平台依赖可能缺装
- 已定案（2026-09-22）：反演求解器保持 [0.02,0.98] 宽域；回 UI 应用时与滑块同域 [60,90] 钳制并 toast 提示（NL/红队 D 同策略）
- schema_check spawnSync 无 timeout：残留 _schema_tmp_*.stl 或脏环境可导致本地长挂（CI 无此问题）；复现时先清 tpms/agent/_schema_tmp_*.stl

## 2026-10 已定案段（已归档）

- 10-02 对抗审查待修清单（C1/C2/HIGH/MEDIUM/流程）/ 10-03 追杀轮+第八批 / 10-04 dg MT 负结果+性能边界 / 10-05 深水风暴关闭+strut 层切+智谱调研裁决——**全文迁出 `archive/bugs_2026-10.md`**（保真未改判；逐项销账状态引用前先 grep）。仍开放的登记见下方「2026-10-02 修复轮后仍开放项」与「2026-10-24 实用性审查」两段。

## 2026-10-02 修复轮后仍开放项（复审定级，均已核实非紧急）


- fs 族 p≈0.5 / shell 模式 p<0.18 结构性不可达段：现在 warnings 数组+文本路径双披露（不再静默），但仍是解析上不可达——如需覆盖须换提取器/降壳厚上限（设计决策）
- secantCorrectPorosity 是无消费者导出 API（复审 L-1）：本轮签名 _f→f 后若被外部调用传 undefined 会 throw——无仓内调用方，保留（删导出属 breaking）；如未来启用须传 f/W
- pendingExactFix 消费无 stateKey 匹配（复审 L-3，预先存在）：in-flight exact 响应回来时用户已改参的场景会用旧 est 校正新 fix；forceExactIso 有 stateKey 防护、此路径不对称——低概率（需 150ms 防抖窗内改参）
- BENCHMARKS dprime/cdd R48 nm 同值 18252（tris 不同）与 volume_loss 表部分行同值 pattern：新旧表均在，未证实成因（巧合或生成复用）——观察项
- docs_consistency GUARD 313=CI 实测零余量：设计上最大灵敏度；docs 扫描全静态确定性，无平台方差，理论无抖动——若 CI 实测≠313 会即红即查
- .iso-cache.json 293 条 v1 条目永不命中驻留 ~30KB（无实害，键 ':v2' 无碰撞已核）
- expfit wPts 用首对采样间距估窗宽（experimental-fit.ts:163）：非均匀采样下失真——试验机分段采样场景登记
- lidinoid 口径注记：+0.15 后 iso=0 两相 61.6/38.4 是官方几何真实特性（非自对偶）；此前"12pp 差"实为漏抄版 por(−0.15)=0.728 vs 官方 por(0)=0.616
- neural-implicit-weights.ts 已对新教师重蒸馏（lidinoid RMSE 0.0311）；公式再变更须重跑 gen_neural_weights.mjs（本轮经验）

## 2026-11-21 深夜 XIV：B6 门三修链（playwright API+级联+不变量收敛）+ diamond k4 快速失败矛盾登记

- **三修链**：①waitForFunction 第二位是 arg 非 options（240s 预算被丢成页面参数，45s 默认接管）→ 改 waitForSelector；②测试重试环×应用递减重导=级联放大（5→4→3→2 计数链，诊断 {'cell':'2','card':true} 实锤）→ 单步确定性；③300ms 快照窗内卡片重显=k4 重导快速失败的正确应用行为 → 断言收敛至不变量（cell<5=行动开火实锤），本地 30 PASS。
- **【已定案 2026-11-21 c0fae75】diamond k4 导出快速失败矛盾**：净室复现导出成功——与 10-24 导出门矩阵"diamond k1-4 救回"一致，矩阵无辜；B6 级联轨迹中的 k4 连续拒产=行动钮竞态（400ms 盲等审计跑在旧网格）的次生症状，awaitNextRebuild 修复后消失。不阻塞门禁。

## 2026-11-29 CI macOS llm_provider_selftest 单平台红（✅ 11-30 判别翻转+已修：非瞬态，见上方「E5b 水位守卫误熔断 mock 通道」段）
- **首犯误判记录**：22bf25d 首犯时三查+fresh run 绿曾判"VM 瞬态第三例"——**该判别不成立**（fc170ed 二犯 fresh VM 复现翻转判别；artifact 日志定位=水位误熔断 mock 的真回归，已修）。误判教训：高方差边界条件下 fresh 单次绿不能定案瞬态，先拉 artifact 级日志看断言级失败。
- ~~定案：VM 局部瞬态~~（原记录作废，保留作判别过程留痕）

## 2026-11-21 CI windows H4 预算超时一例（✅ 已判别：VM 瞬态，深水风暴家族）
- **现象**：run 44853705119（841e436）windows 单平台 harness_ui_check 红——H4 水平集拓扑优化 waitForFunction 157.6s > 150s 预算（超 5%），macos/ubuntu 同树绿；同 push 内容的 docs-only 头（9495770）重跑亦绿（Pages）。
- **判别**：三查排除链（树差异=改动不触水平集路径/失败签名=waitForFunction 超时=预算不足族非功能断言/浏览器 lock 钉死）+ workflow_dispatch fresh run 44858718484（同树全新 VM）三平台全绿。
- **定案**：VM 局部瞬态（runner 负载尖峰吃掉 5% 余量），非回归非 runner 换代；H4 预算 150s 维持不改（单例超时未成趋势，warnSlow 80% 预警线在位），若再现 2 例再重标定 150→240s。

## 2026-11-21 第一性原理对抗审查批（几何探针 86/86 零缺陷 + 安全面 3 修复 + 5 LOW 登记）
- **几何层（第一性原理不变量探针，tpms/.verify/probe_fp_invariants.mjs（2026-11-21 续批四收编入库，tracked 可跨机；预注册判读表在先））**：P1 周期性 26/26（2π 数学必然级）、P2 循环置换 52/52（qstar 轴非对称=数据集原文结构豁免）、P3 反对称 3 族场级精确+配对体素 φ=0.50000（schwarz 等权数学必然命中）、P4 错面检测器 26/26（O(1) 嵌合体签名与投影残差 1e-6~6e-2 分离清晰）、P4b 收敛 3/3（fky 222×/frd 11.5×/strutoctet 2.1×=焊接畸变设计内）、P5 独立 STL 发散定理体积 vs porosityEstimate <1% 互证——**公式转录/嵌合体/提取器版本错位类缺陷不存在**。探针已收编入库 tpms/.verify/probe_fp_invariants.mjs（tracked 可跨机，未纳管 run_ci_suite——与 strut_exit_audit E1/E1b 错面检测部分重叠+验证面收益递减定案；几何层改动后手跑）。
- **安全面（Explore 静态对抗扫描：无 CRITICAL/HIGH，4 MEDIUM+5 LOW）**：
  - **M-1 桥预算 NaN/负 cost 击穿（✅ 已修）**：iframe-bridge.ts cost=periods³ 原值 pow——NaN>4096 恒 false 全放行+heavyLog 污染后续窗口 Σ 恒 NaN；修=钳制 schema 域 [1,12] 再取幂。
  - **M-3 桥执行体裸信任调用方枚举（✅ 已修）**：agentMeshExec type/material/mode 裸 cast 可流入 paramEl.innerHTML；修=pickEnum 白名单复核+notes 披露，与 sanitizeDesignState dropIfBad 同语义。
  - **M-4 设计文件导入数组无域钳制（✅ 已修）**：weights/neural.z 数组分支仅 isFinite 无值域（URL 面有 [0,2]/±3 钳制=口径分叉）；修=导入面补同域钳制，1e308 数组导入即收口。
  - **M-2 BYO key opt-in localStorage（不修=已披露设计妥协）**：同 user-domain 共享 origin 暴露面属文件头自认红线（默认 sessionStorage/显式 opt-in/agent_bridge_audit Key 零泄漏钉在位）；改动=设计决策留拍板（候选：IndexedDB/CryptoKey 或清除入口）。
  - **L-1~L-5 登记**：cae-daemon 无 Origin 全放行+本机 DoS（本机攻击者=已代码执行）/CLI --out 三处仅 schema 门守/shell:true×3+缓存投毒（需本机写权限）/VTK 注释+bibtex 转义（白名单兜底当前不可达）/NL 日志 innerHTML 往返（内容受控但模式脆弱）。
- **判别记录**：P4 首跑 26/26 全红=探针自身 bug 两连（targetPorosity 覆盖 iso→顶点在 isoUsed 非 0 面=O(1) 假签名；buildSurface 第二参=pool 非 R——mesh_audit 先例对拍修正）；strutoctet 3.2e-2 vs strut_exit_audit E1 bcc 1e-3 差异=焊接块设计内（畸变上界=非流形边自身长度）。
- **续批（同日）**：①M-2 残余 UX 缺口=清除路径不可发现（功能存在：取消勾选记住+保存即 localStorage.removeItem）——设置保存 toast 补两级存储披露一句话（勾选记住=localStorage 持久/取消+保存=清除），不改存储设计；②自查题自决=探针元规则采 **阳性对照**（先证明能抓已知坏再谈检测）：P0a P3 检测器对 gyroid 开火（2.8）+P0b P4 检测器对嵌合体（gyroid 网格 vs schwarz 场）开火（3.0）——探针升 88/88 自校准；false-negative（静默漏报）才是 CI 回归探针的致命模式（本探针两次实败均为 false-positive=可见噪音，阳性对照正对致命面）。

## 2026-11-21 续批三：Gemini 三卡裁定落地（外裁回执归档 collab/gemini/2026-11-21-fp-audit-consult-reply.md）
- **卡 A qstar（✅ 豁免升级已逐字核验）**：Gemini 对照 PMC10439271 数据集原文——系数 1/−2/−√3/+1 与本仓实现零偏差（我方独立展开复算一致）；轴非对称=晶系本质（六方/菱方投影，xy 平面 120° 基矢致 cx−2cy+√3·sz 特征组合，z 唯一主轴），立方域循环置换不变量数学上不适用。tpms-functions.ts 注释+探针豁免注同步升级。**第一性原理几何探针的最后一个待验项闭环——几何层 26 族全部处于"逐字核验或数学必然不变量"覆盖下。**
- **卡 B M-2（✅ 定案：维持现状方案）**：Gemini 裁定 WebCrypto non-extractable 根本不可行（同源脚本可 decrypt 或 hook fetch——与本仓预判一致）；现状方案=纯前端零后端约束下工程最优解；WebCrypto 加密=假阳性安全不推荐；唯一低成本加固=Custom Domain 独立 Origin（零代码建议，SECURITY.md 已补）。M-2 从"留拍板"结案。
- **卡 C E5（✅ 11-22 已落地，见下节）**：Gemini 双轨混合方案=物理水位硬熔断（RSS 80%/磁盘 2GB）+泄漏令牌桶（非对称衰减防死循环）+80% 软警告注入（与本仓 E2E warnSlow 80% 预警线方法论独立同构）；硬熔断留 95% 红线。~~立项与否仍等拍板~~——11-22 落地版按"未要求的可配置性"精简：泄漏桶不做，物理水位取 freemem<15%/statfs<2GiB（见下节）。

## 2026-11-29 EXPL 双点批新观察与安全处理

- **【已判决 2026-11-29 p60 第三点】历史 −17% E* 差=旧粗曲线口径 artifact**：T4 三点同律（1.02·ρ̄^2.25）EXPL vs 律差 −2.3%/−2.8%/−3.3% 一致带，旧 21 点 p60 同律差 −14.9%——同工况同求解器，主差异=曲线分辨率（21→201 点）+试样口径（12.57→8 mm）；Explicit E* 律 0.81·ρ̄^2.19 降级历史口径（fea-calibration 结论表已加勘误注记）；Gemini 卡 2 复核结论是否成立。
- **【环境注意】ABAQUS 作业 .env 转储泄漏面**：abaqus.bat 启动时把全进程环境（含 API key 类变量）写入 `<job>.env`（已实证 p70_LE 旧 .env 含 6 行 key 类变量；该文件已删，git 历史零命中从未入库）。处置铁律：**ABAQUS 命令一律 `env -u <KEY>...` 剥离敏感变量后启动**（本批两算例实证零转储）。
- **【已修正】任务书 0.30 应变与 fit-batch 0.40 门槛冲突**：勘误入任务书顶部（0.30→0.45，历史标定口径），`experimental-fit.ts:295` 门槛行为未动（src 只读）。
- **EXPL 三点判读**（详见 fea-calibration.md「T4 EXPL 三点」节）：Rp0.2 +8.6%/+9.4%/+11.0%（p70/p60/p50，前两点带内、p50 越带）→**维持不升档**（预注册第三点规则；三点同号 ~10% 偏移归因交 Gemini 卡 1——形式散点/实质系统性偏移并存披露）；平台律三点全带内强核验（+3.5%/−3.5%/−0.7%）；**−17% E* 之谜判决=旧 21 点粗曲线口径 artifact**（p60 同律差 −2.8% vs 旧 −14.9%，Explicit E* 律降级历史口径，Gemini 卡 2 复核）。质量缩放初始 59–62×/91×（p60 网格细）、终止 95–114×（能量比全达标 0.5% 级，披露口径见 Gemini 卡 3）。

## 2026-11-30 【✅ 已修】E5b 水位守卫误熔断 mock 通道——macOS CI 三犯（判别教训：先拉 artifact 日志再判瞬态）
- **症状**：macOS llm_provider_selftest 单平台红三犯（22bf25d/fc170ed push+fc170ed fresh），失败 1/50 唯一门；首犯曾误判瞬态（fresh 单次绿佐证不足）。
- **根因**（fc170ed fresh 复现+artifact 日志定位）：E5b 水位守卫（llm-agent.mjs:294，11-22 落地）把 `tpms_pareto` 列入重活名单——**mock 通道的 S1 pareto 解析代理也被守卫**×macos-latest runner（7GB）freemem 在 15% 边界方差 → mock 执行 exit 5（水位 fail-closed）→ 会话文件未落盘 → selftest:311 `JSON.parse(rf(sess))` **裸崩 ENOENT**，104 断言面截断在崩溃点，错误面只剩 ENOENT 无诊断（排查多绕两轮：首犯判瞬态、二犯才拉 artifact）。
- **修复**（llm-agent+selftest 两文件）：①mock 通道豁免水位（守卫本意=真实执行面防护，mock 毫秒级零资源；注释载明三犯史）；②selftest S1 段兜底（`ef(sess)` 检查+FAIL 时合成骨架，断言面完整跑完不裸崩，exit≠0 附 stderr 摘要 120 字符）。零门禁数变化（S1 断言本身即 mock 豁免行为钉；E5b 三钉在 validateToolCalls 层不受影响）。
- **验证**：本机 selftest 104/0+parity 337/0（llm-agent 无 src 引用仅注释对应，dist 零漂移）+schema 55/0+docs 349/0；**macOS CI 恢复=真实验证点**（本机资源充足无法自然触发水位，mock 豁免路径与真实路径的守卫代码体未动仅前置 provider 条件）。
- **教训入账**：①CI 失败判别**先拉 artifact 级日志**（job 日志被 `tail -n 60` 截断只剩横幅，断言级输出在 `audit-<os>` artifact）再判瞬态——高方差边界条件下 fresh 单次绿不能定案；②水位类环境守卫落地时先想 CI runner（天然低资源环境）会否触发；③测试内子进程断言失败后禁止裸读产物文件（兜底+结构化 FAIL）。


## 2026-11-29 【登记待办】UI 屈服强度显示口径与标定 σys 不一致（src 只读未动）
- **现象**：`BASE_YIELD_STRENGTH.polymer=50`（gibson-ashby.ts:122，UI 物理面板基体屈服）vs 标定/fit-batch 口径 σys=55 MPa（示例 PLA，docs/fea-calibration.md+fit-batch.mjs:236）——同一 ρ̄ 下 UI 显示的屈服强度比标定口径系统性低 ~9%（50/55）。幂律本身以 σys 归一（0.54·ρ̄^2.02），两口径换算自洽，仅显示端不一致。
- **处置**：src 属 EXPL 任务书只读地界未动；升档终判后统一口径时一并处理（改 50→55 或披露双口径，二选一待拍板）。

## 2026-11-22 E5 联合算力预算终局收口（✅ 落地：会话级跨批累积+物理水位+80% 软警告）
- **开放面重界定**：单批 Σperiods³≤4096 自 2026-11-08 在位（探针 17/17 常驻）——真开放面=**跨批累积**（llm-agent --max-rounds≤8 轮×每批 4096=32768 单位逃逸）+执行面物理资源无守。
- **落地（Gemini 卡 C 双轨收窄版）**：①validateToolCalls 增 opts.budgetAlreadyUsed 累积参数（cap=8×4096=32768 红线，缺省零行为漂移）+budgetUsed 回传；②llm-agent 执行环重活前物理水位（os.freemem/total<15% 或 statfs 剩余<2GiB→fail-closed exit 5，探测失败 fail-open 披露）；③80% 软警告注入末条工具反馈（模型下一轮可见可自调——与 E2E warnSlow 80% 预警线同构）；④JSON 汇总增 budgetUsed/budgetCap。**泄漏桶按"未要求的可配置性"精简裁定不做**（CLI 会话短生命周期≤8 轮，回血机制无消费者）。
- **门禁**：selftest 101→104（超限拒/边界恰达放行+budgetUsed 回传/缺省零漂移三钉）+docs 门 GUARD 钉 101→104+README/PROJECT_SUMMARY 连带；红队探针 17/17 零漂移；schema --fast 55/0。

## 2026-11-22 E5 批首推 CI 三平台红（✅ 当批定案修复：单源盲区——schema-core 进浏览器 bundle）
- **症状**：bfe2832 parity 门三平台红（CI 重建 index-Dp7sHd-L vs 仓库 ClHAMKbW，全 chunk 改名）。
- **根因**：方向 A 单源架构 src 直引 `tpms/agent/schema-core.mjs` 进浏览器 bundle——改 schema-core（E5b 预算参数）= bundle 内容实变；"agent 侧改动不触 platform"假设错误，未重建同步 docs/platform 即推。**坑：单源文件=任何消费者面的构建触发器，改单源必须过全部消费面的构建同步**（本仓 11-11 A1 抽离时建立，今日首踩）。
- **连带**：推送时未查在跑 run——concurrency cancel-in-progress 取消了 T3 判别 run（44925208856 cancelled）；两纪律疏漏同批登记。
- **修复（✅ 507ba16 CI 三平台绿 44926841944）**：本地重建+docs/platform 同步+复推；同 run 同时闭环 T3 批 windows harness 瞬态判定（05251cd 首跑 page.goto 挂死=VM 局部瞬态，非回归——含全部相关 src 面的树三平台全绿）。
