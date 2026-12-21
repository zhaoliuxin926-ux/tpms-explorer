# 工程交付件离线验收（check-delivery）

收件人只有 Node.js 时，用 [tpms/agent/check-delivery.mjs](../tpms/agent/check-delivery.mjs) 独立回答三个问题：文件是否齐全、读到的几何与边界是否与报告一致、出了问题该重新导出什么。工具及其模块只依赖 Node 内置模块——不加载求解器、平台核心、浏览器或网络，也不调用导出器重算几何，所有读回都来自交付文件本身。需要 Node.js 22 或更新的版本。

**边界**：验收只读（不改名、不补文件、不写缓存）。通过只说明文件与自带清单、报告相符，不能证明来源真实或适合制造。报告里的力学数值是解析预测，INP 只是求解输入；工具不运行求解器、不添加约束、不验证可解性，结果里也没有实体试验数据。

## 1. 复核场景交付件（四件套）

`scenario` 命令交付四个文件：`<前缀>.stl`、`<前缀>.inp`、`<前缀>.report.json`、`<前缀>.report.md`。

```sh
node <仓库路径>/tpms/agent/check-delivery.mjs --report "<目录>/<前缀>.report.json"
```

输出先列“读回事实”（设计、STL 跨度与孔隙率、体素孔隙率、INP 材料与位移、力学指标各是什么口径），再逐项列出检查（稳定 ID、状态、实测、期望、原因、下一步）。Gyroid 60% 参考样件会显示 20 mm 立方、STL 与体素两个孔隙率口径、TC4 材料（E=110000 MPa、ν=0.34）、顶面位移 −1 mm。

加 `--json` 时 stdout 只有一个 JSON 对象（供脚本使用），诊断信息走 stderr。

## 2. 复核 Web 交付包

平台“导出交付包”得到的 ZIP（`tpms-delivery/1.0`）不必解压：

```sh
node <仓库路径>/tpms/agent/check-delivery.mjs --zip "<目录>/tpms-pkg-gyroid-p75-202612191727.zip"
```

工具核对 ZIP 结构与 CRC32、清单摘要、清单与设计字段是否同一版，再对包内 STL 做与第 1 节相同的读回。Web 包没有显式孔隙率容差，孔隙率只披露、不设硬门；Web 包本来不含 INP。只有立方体容器的标准曲面设计在支持范围内。

## 3. 完整例子：生成 → 复核 → 故意损坏 → 重新导出

以 [Gyroid 60% 参考样件](GYROID_G60_REFERENCE.md) 为例。`<仓库路径>` 换成仓库所在位置，其余照抄。

### 3.1 生成并复核

```sh
mkdir g60-check
cd g60-check
node <仓库路径>/tpms/agent/tpms.mjs scenario --design <仓库路径>/tpms/agent/examples/gyroid-g60-reference.json --json
node <仓库路径>/tpms/agent/check-delivery.mjs --report gyroid-g60-reference.report.json
```

预期退出码 0：必检项全部通过。两条提示（`inp.lateral_dof`、`inp.periodic`）说明模板只约束轴向位移、周期边界方程未施加，求解前须自行处理。bash 用 `echo $?`、PowerShell 用 `$LASTEXITCODE` 查看退出码。

### 3.2 故意损坏一份副本

把四件套复制到另一个空目录。

```sh
mkdir ../g60-copy
cp gyroid-g60-reference.* ../g60-copy/
cd ../g60-copy
```

PowerShell 对应写法：

```powershell
mkdir ..\g60-copy
Copy-Item .\gyroid-g60-reference.* ..\g60-copy\
cd ..\g60-copy
```

在副本目录里把下面的内容保存为 `damage-top-displacement.mjs` 并运行。它把顶面位移由 −1 mm 改成 +1 mm（相当于把压缩写成了拉伸），并把报告清单里的字节数与摘要同步成改后的事实——也就是说“文件与清单相符”这一层会被骗过，只有读回 INP 的实际内容才能发现。

```js
// damage-top-displacement.mjs —— 仅用于演示验收工具能否抓到实质错误。
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const prefix = 'gyroid-g60-reference';
const target = 'NSET_TOP, 3, 3, -1.000000';
const inpFile = `${prefix}.inp`;
const text = readFileSync(inpFile, 'utf8');
if (!text.includes(target)) throw new Error(`INP 中没有“${target}”这一行`);
writeFileSync(inpFile, text.replace(target, 'NSET_TOP, 3, 3, 1.000000'));

const sha16 = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 16);
const reportFile = `${prefix}.report.json`;
const report = JSON.parse(readFileSync(reportFile, 'utf8'));
let md = readFileSync(`${prefix}.report.md`, 'utf8');
for (const f of report.files) {
  const buf = readFileSync(f.path);
  md = md.split(f.sha256_16).join(sha16(buf));
  f.bytes = buf.length;
  f.sha256_16 = sha16(buf);
}
writeFileSync(`${prefix}.report.md`, md);
writeFileSync(reportFile, JSON.stringify(report, null, 2));
console.log('已把顶面位移改为 +1 mm，并同步了清单的字节数与摘要。');
```

```sh
node damage-top-displacement.mjs
node <仓库路径>/tpms/agent/check-delivery.mjs --report gyroid-g60-reference.report.json
```

预期退出码 3：`inp.boundary` 不合格并指出压缩方向错误；文件完整性各项仍然通过，其余检查照常。

### 3.3 重新导出

在副本目录重新运行 3.1 的生成命令（覆盖四件套），再复核。

```sh
node <仓库路径>/tpms/agent/tpms.mjs scenario --design <仓库路径>/tpms/agent/examples/gyroid-g60-reference.json --json
node <仓库路径>/tpms/agent/check-delivery.mjs --report gyroid-g60-reference.report.json
```

预期退出码 0。

## 4. 退出码

| 退出码 | 含义 | 典型情形 |
|---|---|---|
| 0 | 已声明范围内所有必检项通过 | 完整四件套；合规的 Web 立方体交付包。可以带提示 |
| 2 | 调用或环境问题 | 缺参数、两个入口同时给出、入口不存在或是目录 |
| 3 | 交付件不合格 | 清单列出的文件缺失、尺寸错配、结构损坏、显式硬门未过 |
| 4 | 超出支持范围或必要证据不足 | 未支持的格式、几何或压缩方式；超过读取预算 |
| 1 | 工具内部异常 | 带可定位的错误信息，不代表输入不合格 |

每项检查的状态有五种：`pass`、`fail`、`warn`、`not_applicable`、`unsupported`。已证实的错误（`fail`）优先于未覆盖项（`unsupported`），两者同时存在时退出码为 3。

## 5. 哪一项会发现哪类问题

| 情形 | 发现它的检查项 |
|---|---|
| 清单列出的文件缺失，或字节数、摘要不符 | `report.file_list`、`file.stl.integrity`、`file.inp.integrity` |
| STL 被截断、坐标含 NaN | `stl.format`、`stl.coordinates` |
| 网格不闭合、非流形、退化面、法线与绕向相反 | `stl.topology`、`stl.degenerate`、`stl.normals` |
| 尺寸不对（单位或放大系数错了） | `stl.size`（每轴 ±2%·L） |
| STL 孔隙率与报告不符，或超出显式容差 | `stl.porosity_vs_report`、`stl.porosity_vs_target` |
| INP 节点、单元被改动，面集漏点 | `inp.nodes`、`inp.elements`、`inp.nsets` |
| 材料模量写错，压缩位移的方向或大小写错 | `inp.material`、`inp.boundary` |
| 体素孔隙率的分母不对（立方体按 R³，圆柱按容器内体素数） | `inp.voxel_porosity` |
| 早期版本的报告把 Rp0.2 屈服预测错标为平台应力 | `report.mechanics_semantics` |
| ZIP 被截断、重复条目、路径穿越、混入未声明文件 | `zip.structure`、`zip.manifest` |
| ZIP 内容被改动 | `zip.crc` |
| 包内混入了另一版设计 | `zip.design_vs_manifest`、`stl.mesh_hash`、`stl.size` |
| 清单里的物理指标不是按包内几何算的 | `zip.metrics_claim` |

## 6. 历史交付包自查

2026-12-20 之前导出的 Web 交付包有一类已知问题：在界面把“试样总宽”设成不等于“周期数 mm”的值时（包括采用 Pareto 候选、应用逆设计最优解、采用场景向导候选时自动写入的 3×单胞），包内 STL 几何是对的，但清单 `modelProvenance.metrics` 里的 E*/Es、渗透率是按算错的网格孔隙率写的。总宽等于周期数 mm（单胞 1 mm）的包不受影响。

**哪些包要复核**：包内 `design.json` 的 `state.specimenSizeMm` 存在且不等于 `state.cellSize`（周期数）；等价看法是清单 `sizeContract.cellSizeMm` 不等于 1。其余包跑一遍工具、退出码为 0 即可。

**怎么判**：用第 2 节的命令。

| 结果 | 含义 | 处理 |
|---|---|---|
| 退出码 0 | 清单指标与包内几何一致 | 不用处理 |
| 退出码 3，唯一的 ✗ 是 `zip.metrics_claim` | 几何正确、指标错误。工具会并列给出“STL 孔隙率”（读回包内 STL）和“隐含孔隙率”（由清单 E*/Es 反推），两者相差二十多个百分点 | 清单指标不可引用，按下一项决定是否重导 |
| 退出码 3，✗ 含 `zip.design_vs_manifest` 或 `stl.*` | 包混入了另一版设计，或几何本身有问题 | 按工具给出的“下一步”处理 |

**何时重新导出**：要引用清单里的 E*/Es、E*、渗透率，或把这些数写进报告时，用修复后的平台按原参数重新导出，再跑一次工具，应得退出码 0。只需要 STL 几何时可以不重导：复核过的一份这类旧包，按原参数重导后的 STL 与旧包逐字节相同（清单里的 `sha256_16` 一致），变化的只有指标。其他旧包以重导后的 `sha256_16` 是否一致为准，不要据此外推。

**无法从包内还原的信息**：

- `platform` 版本号区分不了修复前后（修复前后同为 v1.3.0），只能以工具结果为准。
- 旧包的 `sizeContract.convention` 不记录总宽是手填还是推荐链写入，还原不了当时的操作路径。
- 本节只针对 Web 交付包。CLI `scenario` 交付件不经过这条界面构建路径，本轮回归没有发现同类问题；历史仿真数据与论文数值不在本轮实证范围内，不作推断。

## 7. 支持范围

- **场景四件套**：本项目导出的二进制 STL、C3D8 体素压缩模板 INP、`reportVersion 2` 报告。早期版本的报告可读，但旧文案风险会以提示列出，Rp0.2 错标判为不合格。
- **Web 交付包**：`tpms-delivery/1.0` 的 STORED ZIP（平台“导出交付包”的原始产物，未二次压缩），限立方体容器的标准曲面设计。
- **给出退出码 4 的情形**：ASCII STL、非本项目模板的 INP、压缩存储或 ZIP64 的包、外部 STL 容器（总宽为空时不按周期推断）、圆柱容器的包、带端板、渐变或自定义公式的设计、超过读取预算的文件。合法的渐变设计不交 INP，对应项标为不适用。

圆柱容器说明：平台只在个别参数下能导出圆柱容器交付包（是否通过水密门取决于等值面与网格的对齐，随分辨率不单调、不收敛；实测 Gyroid、k=1–5、目标 50–95% 共 135 组里 2 组可导出）。这类包的直径、高度与 πL³/4 分母核对尚未实现，工具如实给出退出码 4，不按立方体口径下结论。

回归测试有两个入口。CI（Linux）只跑代表性子集，本地跑完整矩阵：

```sh
node tpms/.verify/check_delivery_test.mjs                                  # 零外部依赖，含故障注入
node tpms/.verify/delivery_zip_e2e.mjs                                     # 真实浏览器下载后交给工具，需要 Playwright 与 Chrome
TPMS_SCALE_QUICK=1 node tpms/.verify/scale_consistency_check.mjs           # 尺度一致性矩阵，CI 子集（R48）
node tpms/.verify/scale_consistency_check.mjs                              # 本地完整矩阵（R48+R96，约 5 分钟/18 核）
node tpms/.verify/scale_ui_e2e.mjs                                         # 显式总宽的界面链路，需要 Playwright 与 Chrome
```

两个浏览器脚本默认测 `docs/platform`，`TPMS_E2E_DEPLOY=<目录>` 可改指隔离构建；`TPMS_SCALE_CSV=<路径>` 导出逐组矩阵 CSV。这些是独立专项，不计入 `run_ci_suite` 的门数。
