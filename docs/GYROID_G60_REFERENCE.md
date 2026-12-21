# Gyroid 60% 工程参考样件

这是一份可复跑的软件验收，不是材料实测。固定 Gyroid 实体网络、目标孔隙率 60%、R96、8 周期，导出 **20 mm 芯体**（单胞 2.5 mm）。参考材料为 TC4；力学读数是解析工程预测，INP 是求解输入，不包含 Abaqus 或实体压缩结果。

- [固定输入 JSON](../tpms/agent/examples/gyroid-g60-reference.json)
- [独立读回验收](../tpms/.verify/scenario_contract_check.mjs)
- [收件人离线复核](OFFLINE_DELIVERY_CHECK.md)
- [打印和压缩记录方法](LAB_ONE_PAGER.md)

在有平台依赖的仓库中执行：

```sh
node tpms/.verify/scenario_contract_check.mjs
```

测试在临时目录运行，验证 STL 三轴外形、从三角面独立积分的孔隙率、STL/INP 哈希、显式容差拒绝交付及非法输入。要保留交付件，在一个空目录运行 `node <仓库路径>/tpms/agent/tpms.mjs scenario --design <仓库路径>/tpms/agent/examples/gyroid-g60-reference.json --json`。

STL 与 INP 共用尺寸和目标孔隙率，但分别求解网格与体素等值参数，不保证几何完全相同。水密通过也不代表孔隙率达标；本例另外设置 1 个百分点的网格孔隙率硬门。试样总高 24 mm 的方案包含另加的上下端板，不要重复放大已是 20 mm 的芯体。

## 收件人离线复核

只拿到四件套和 Node.js 的同事不需要克隆仓库或安装依赖。[check-delivery](../tpms/agent/check-delivery.mjs) 只依赖 Node 内置模块，从交付文件本身读回 STL 与 INP，不调用导出器重算几何。

```sh
node <仓库路径>/tpms/agent/check-delivery.mjs --report gyroid-g60-reference.report.json
```

本样件应显示 20 mm 立方（每轴 20 ± 0.4 mm）、STL 孔隙率与体素孔隙率两个口径、TC4 材料（E=110000 MPa、ν=0.34）、底面 U3=0 与顶面 U3=−1 mm，退出码 0。两条提示须在求解前处理：模板只约束轴向位移（横向刚体自由度未消除），周期边界方程未施加（`NSET_PBC_*` 只是命名节点集）。

通过只说明文件与报告清单相符，不证明来源真实或适合制造。把顶面位移改成 +1 mm 并同步清单摘要后，工具仍会以退出码 3 指出压缩方向错误。完整的生成、故意损坏、重新导出与退出码说明见[离线验收说明](OFFLINE_DELIVERY_CHECK.md)。
