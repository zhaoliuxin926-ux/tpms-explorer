# -*- coding: utf-8 -*-
"""Phase 2 前处理组装器：p1_mesh.py 裸网格 .inp -> 完整 ABAQUS Standard/Explicit 压缩算例 _static.inp。

T2 方案落地（含讨论修正，见 collab/antigravity/2026-10-29-T2-ABAQUS-static-scheme.md）：
- ELSET 注入：meshio 产物只有 *NODE/*ELEMENT 无单元集——*ELSET, ELSET=ESOLID, GENERATE
  圈全部单元（修正 T2 原稿引用不存在的 MergedCells）；
- S 输出口径 = sanity check：折痕带 minSICN<0.1 单元的局部应力不作定量依据
  （discuss-2026-10-29-mesh-quality 共识：宏观轨用全局力-位移，微观轨须交线带加密）；
- 尺寸自读：lengthMm/widthMm/thicknessMm 默认取几何 bbox 实际值
  （fit-batch 档位校验 {12,24,34}±1，越档会告警）；单位制 mm-N-MPa。

用法（仓库根执行）：
  python sim/p2_static_setup.py sim/out/gyroid_k2_p60.inp [--strain 0.02] [--E 2000] [--nu 0.3]
      [--plastic] [--nlgeom] [--contact] [--h X] [--w X] [--t X] [--strain-tag] [--out <path>]
  大应变压缩（ISO 13314 全特征）典型组合：--strain 0.30 --nlgeom --plastic --contact
  Explicit 准静态（T4 塑性段标定口径，fea-calibration.md「T4 EXPL 三点」）：
      --strain 0.45 --explicit 5.0 --mass-dt 2e-7 --nlgeom --plastic --contact --friction 0.3
      [--distortion-control]（密实化段防单元翻转截断，能量审计 ALLDC/ALLIE ≤2%）
产物：缺省同目录 <mesh_stem>_<feats>_static.inp（feats = 已启用的 NLGEOM/PLASTIC/CONTACT/MUμ/EXPL{T}ms/DC
  以 + 相连，全关为 LE），配 ABAQUS：abaqus job=<stem>_static cpus=4 interactive
  --strain 不进缺省名：仅应变不同的两份 deck 同名互覆（bugs.md 2026-12-04）。同目录并存须显式二选一：
    --strain-tag  feats 串末尾追加 +s{应变×100}（0.45→+s45、0.025→+s2p5），如 <mesh_stem>_EXPL5ms+DC+s45_static.inp
    --out <path>  显式指定输出 .inp 路径（指定后 --strain-tag 不再影响文件名）
  两开关缺省全关：缺省文件名与 deck 内容逐字节不变（cae-daemon.mjs 调用链与历史标定再生 sha256 零漂移）。
"""
import argparse
import sys
from pathlib import Path

# 示例 PLA 硬化曲线（true stress MPa – plastic strain，配合默认 E=2000 用，按实际材料改）
# >0.45 延伸段 = 70 MPa 恒定显式化（*PLASTIC 缺省 extrapolation=CONSTANT，表外恒为末值——
# SIMULIA 文档口径；显式化使大应变 PEEQ 监控有据，不引入新硬化假设。Explicit 对表格
# 材料自动正则化，表范围变化不承诺与短表逐位一致——2026-11-04 对齐 AM-Competition
# PG_prepare__PA12_v2 披露口径）
PLA_PLASTIC = [(55.0, 0.0), (58.0, 0.10), (62.0, 0.25), (70.0, 0.45),
               (70.0, 0.60), (70.0, 0.80)]
# PLA 密度（mm-tonne-s-N-MPa 制）：1240 kg/m³ = 1.24e-9 tonne/mm³（Explicit 必需）
PLA_DENSITY = 1.24e-9


def parse_mesh_inp(path: Path):
    """读 meshio 裸网格：返回 (原始行列表, nodes{id:[x,y,z]}, max_elem_id, n_elems)。"""
    lines = path.read_text(encoding="utf-8").splitlines()
    nodes, section = {}, None
    max_eid, n_elems = 0, 0
    for ln in lines:
        s = ln.strip()
        if s.startswith("*"):
            section = s.split(",")[0].upper()
            continue
        if not s:
            continue
        if section == "*NODE":
            p = [x.strip() for x in s.split(",")]
            nodes[int(p[0])] = [float(p[1]), float(p[2]), float(p[3])]
        elif section == "*ELEMENT":
            eid = int(s.split(",")[0])
            max_eid = max(max_eid, eid)
            n_elems += 1
    if not nodes or not n_elems:
        raise SystemExit(f"[FAIL] {path.name} 未解析到 *NODE/*ELEMENT（确认是 p1_mesh 产物）")
    return lines, nodes, max_eid, n_elems


def strain_tag_text(strain: float) -> str:
    """--strain-tag 的文件名片段：|strain|×100 的 %g，小数点写作 p（0.45→s45，0.025→s2p5）。

    取绝对值与 disp = -abs(strain)·h 同口径：符号不改变 deck 内容，故也不进名。
    """
    return "s" + format(abs(strain) * 100.0, "g").replace(".", "p")


def assemble(mesh_inp: Path, strain: float, E: float, nu: float,
             h_override=None, w_override=None, t_override=None,
             plastic=False, nlgeom=False, contact=False, contact_stab=False,
             friction=0.0, explicit_ms=None, mass_dt=None, distortion_control=False,
             strain_tag=False, out=None) -> Path:
    lines, nodes, max_eid, n_elems = parse_mesh_inp(mesh_inp)
    if explicit_ms:
        # Explicit 无 C3D10：换修正二阶四面体 C3D10M（大变形+接触鲁棒）
        lines = [ln.replace("TYPE=C3D10", "TYPE=C3D10M", 1)
                 if ln.strip().startswith("*ELEMENT") and "TYPE=C3D10" in ln and "TYPE=C3D10M" not in ln
                 else ln for ln in lines]
    xs = [c[0] for c in nodes.values()]
    ys = [c[1] for c in nodes.values()]
    zs = [c[2] for c in nodes.values()]
    x_lo, x_hi = min(xs), max(xs)
    z_min, z_max = min(zs), max(zs)
    tol = 1e-3 * (z_max - z_min)
    bot = sorted(nid for nid, c in nodes.items() if abs(c[2] - z_min) <= tol)
    top = sorted(nid for nid, c in nodes.items() if abs(c[2] - z_max) <= tol)
    if not bot or not top:
        raise SystemExit("[FAIL] 顶/底面节点集为空（Z 极值容差内无节点）")

    h = h_override if h_override else z_max - z_min
    w = w_override if w_override else x_hi - x_lo
    t = t_override if t_override else max(ys) - min(ys)
    disp = -abs(strain) * h
    # 模式标签嵌入缺省名（2026-11-07 工位对抗审计：p0 已修 _R{n}，本脚本同族隐患
    # ——LE 与 EXPL 共用 <stem>_static.inp 静默覆盖；sheet 标定批 p60 LE+EXPL 同网格
    # 并存将当场踩中）。缺省命名必须含全部影响产物的自由参数。
    feats = ("+".join(s for s, on in (("NLGEOM", nlgeom), ("PLASTIC", plastic), ("CONTACT", contact),
                                      (f"MU{friction:g}", friction > 0.0),
                                      (f"EXPL{(explicit_ms or 0):g}ms", bool(explicit_ms)),
                                      ("DC", distortion_control)) if on)) or "LE"
    if strain_tag:
        # 应变标签（2026-12-12）：feats 串末尾追加 +s{pct}——仅应变不同的两份 deck 同目录并存不互覆。
        # 缺省名沿用历史格式（兼容红线：cae-daemon 调用链与历史标定再生 sha256 零漂移），应变只进显式标签
        feats += "+" + strain_tag_text(strain)
    out = Path(out) if out is not None else mesh_inp.with_name(f"{mesh_inp.stem}_{feats}_static.inp")

    buf = []
    buf.append("*HEADING")
    buf.append(f"TPMS Static compression (H={h:.4f} W={w:.4f} T={t:.4f} mm, E={E:.1f} MPa, nu={nu})")
    buf.append(f"** for fit-batch contract: lengthMm={h:.6f} widthMm={w:.6f} thicknessMm={t:.6f}")
    buf.extend(lines)
    buf.append("*ELSET, ELSET=ESOLID, GENERATE")
    buf.append(f"1, {max_eid}, 1")

    def nset(name, ids):
        buf.append(f"*NSET, NSET={name}")
        for i in range(0, len(ids), 16):
            buf.append(", ".join(str(n) for n in ids[i:i + 16]))

    nset("NSET_BOTTOM", bot)
    nset("NSET_TOP", top)
    if distortion_control:
        # 单元畸变控制（2026-12-04 吸收 Abaqus_Compression_Template 固定核心）：C3D10M 压溃段
        # 负体积翻转的成建制止方案（T4 p70/p50 在 42.6%/45.0% 应变处 fatal 截断的直接对策）；
        # 人工畸变控制能量 ALLDC 同步入能量审计（p2_energy_audit：占 ALLIE ≤2% PASS）
        buf.append("*SECTION CONTROLS, NAME=SCDIST, DISTORTION CONTROL=YES")
        buf.append("1.0,")
    buf.append("*SOLID SECTION, ELSET=ESOLID, MATERIAL=TPMS_MAT"
               + (", CONTROLS=SCDIST" if distortion_control else ""))
    buf.append("*MATERIAL, NAME=TPMS_MAT")
    buf.append("*ELASTIC")
    buf.append(f"{E:.2f}, {nu:.4f}")
    if plastic:
        buf.append("*PLASTIC")
        for sig, eps_p in PLA_PLASTIC:
            buf.append(f"{sig:.2f}, {eps_p:.4f}")
    if explicit_ms:
        buf.append("*DENSITY")
        buf.append(f"{PLA_DENSITY:.3e}")
    if contact:
        # 全域自接触（无摩擦=缺省属性）；C3D10 面限 surface-to-surface 离散——general contact 默认满足
        if friction > 0.0:
            # 摩擦耗散缓冲切向接触冲击（深压缩收敛辅助）；模型级属性+全域挂接
            buf.append(f"*SURFACE INTERACTION, NAME=IFRICTION")
            buf.append("*FRICTION")
            buf.append(f"{friction:.3f}")
        buf.append("*CONTACT")
        buf.append("*CONTACT INCLUSIONS, ALL EXTERIOR")
        if friction > 0.0:
            # 两空数据项=default all-inclusive surface 自接触；Standard 下模型级
            buf.append("*CONTACT PROPERTY ASSIGNMENT")
            buf.append(", , IFRICTION")
    if explicit_ms:
        # Explicit 准静态：SMOOTH STEP 幅值（时间轴=绝对步时间，终点=步时长！）+ VARIABLE MASS SCALING
        buf.append("*AMPLITUDE, NAME=RAMPSMOOTH, DEFINITION=SMOOTH STEP")
        buf.append("0.0, 0.0, %.6e, 1.0" % (explicit_ms * 1e-3))
    if explicit_ms:
        buf.append("*STEP, NAME=COMPRESSION")   # Explicit 恒大变形，无 NLGEOM 参数
    else:
        # Standard 模式 INC=1000：field/history 输出点数（200 点档）不得超过 STEP 增量上限（缺省 100 会 pre-processor 拒收）
        buf.append(f"*STEP, NAME=COMPRESSION, NLGEOM={'YES' if nlgeom else 'NO'}, INC=1000")
    if explicit_ms:
        buf.append("*DYNAMIC, EXPLICIT")
        # 自动时间增量数据行：字段1空、字段2=时间周期（首字段填值会被当 dt 触错）
        buf.append(f", {explicit_ms * 1e-3:.6e}")
        if mass_dt:
            buf.append("*VARIABLE MASS SCALING, DT=%.1e, TYPE=BELOW MIN, FREQUENCY=10" % mass_dt)
    else:
        buf.append("*STATIC")
        buf.append("0.01, 1.0, 1e-6, 0.05" if (nlgeom or plastic or contact) else "0.05, 1.0, 1e-5, 0.05")
    if contact_stab:
        # 深压缩无摩擦滑移收敛辅助（阻尼 ABAQUS 自动）；伪能量 ALLSD 占比须事后 <5% 验证
        buf.append("*CONTACT CONTROLS, STABILIZE")
    buf.append("*BOUNDARY" + (", AMPLITUDE=RAMPSMOOTH" if explicit_ms else ""))
    buf.append("NSET_BOTTOM, 1, 3, 0.0")
    buf.append(f"NSET_TOP, 3, 3, {disp:.6f}")
    # 输出分辨率（2026-11-04 吸收 PG v2：默认 10-20 帧对曲线特征提取不足——
    # FIELD 200 帧与 H-RP 等价通道 2000 点，E*/Rp0.2/平台窗提取精度直接受益）
    buf.append("*OUTPUT, FIELD, NUMBER INTERVAL=200")
    buf.append("*NODE OUTPUT")
    buf.append("U, RF")
    buf.append("** sanity check 口径：折痕带 minSICN<0.1 单元的局部应力不作定量依据（discuss-2026-10-29 共识）")
    buf.append("*ELEMENT OUTPUT")
    buf.append("S, E")
    # 顶面 NSET history = 力-位移高分辨率源（位移加载下 U3 各节点同值；RF3 逐节点，
    # 由 p2_extract_csv 求和——PG v2 的 H-RP 等价物）。注意：HISTORY 不支持 NUMBER
    # INTERVAL（FIELD 专属——datacheck 实证），用 TIME INTERVAL 等时间距 ~2000 点
    hist_dt = (explicit_ms * 1e-3 if explicit_ms else 1.0) / 2000.0
    buf.append("*OUTPUT, HISTORY, TIME INTERVAL=%.4e" % hist_dt)
    buf.append("*NODE OUTPUT, NSET=NSET_TOP")
    buf.append("U3, RF3")
    if explicit_ms:
        # 准静态判据能量全家桶（PG v2 口径，2026-11-04 datacheck 修正）：ALLKE/ALLIE<10% 主判据；
        # ALLPW/ALLCW 罚功；ALLAE=人工能量（C3D10M 无沙漏模式，预期≈0，作"证据为零"披露）；
        # ALLVD/ALLFD=粘性/摩擦耗散；ETOTAL=能量守恒审计。DMASS 本版 Abaqus *ENERGY OUTPUT
        # 不收（datacheck 实证 ERR）——质量缩放加质证据走 .sta 的 PERCENT CHNG MASS 列
        buf.append("*ENERGY OUTPUT")
        buf.append("ALLKE, ALLIE, ALLPW, ALLCW, ALLAE, ALLVD, ALLFD, ETOTAL"
                   + (", ALLDC" if distortion_control else ""))
        # 长作业断点保护（PG v2 同款：OVERLAY 单态+60 区间——标定组批量/大单元作业保险）
        buf.append("*RESTART, WRITE, OVERLAY, NUMBER INTERVAL=60")
    buf.append("*END STEP")
    out.write_text("\n".join(buf) + "\n", encoding="utf-8")

    band_ok = any(abs(h - b) <= 1.0 for b in (12.0, 24.0, 34.0))
    print(f"[setup] {out.name}[{feats}]: nodes={len(nodes)} elems={n_elems}(ESOLID 1..{max_eid}) "
          f"bot={len(bot)} top={len(top)} disp={disp:.4f}mm "
          f"H={h:.4f} W={w:.4f} T={t:.4f} A0={w*t:.2f}mm2 "
          f"{'[档位OK]' if band_ok else '[WARN] lengthMm 越档 {12,24,34}±1，fit-batch 将告警'}")
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("mesh_inp", type=str)
    ap.add_argument("--strain", type=float, default=0.02)
    ap.add_argument("--E", type=float, default=2000.0, help="弹性模量 MPa（示例聚合物值，按实际材料改）")
    ap.add_argument("--nu", type=float, default=0.3)
    ap.add_argument("--plastic", action="store_true",
                    help=f"加 *PLASTIC（示例 PLA 硬化曲线 {PLA_PLASTIC[0][0]:.0f}MPa 起，按实际材料改）")
    ap.add_argument("--nlgeom", action="store_true", help="几何非线性（大应变压缩必开）")
    ap.add_argument("--contact", action="store_true",
                    help="general contact 全域自接触防孔壁穿透（C3D10 限 surface-to-surface，默认满足；无摩擦缺省）")
    ap.add_argument("--contact-stab", action="store_true",
                    help="接触稳定化（*CONTACT CONTROLS, STABILIZE，配合 --contact）——深压缩收敛辅助，伪能量须事后验证")
    ap.add_argument("--friction", type=float, default=0.0,
                    help="摩擦系数（配合 --contact，>0 时挂 IFRICTION 属性到全域自接触）——切向耗散收敛辅助")
    ap.add_argument("--explicit", type=float, default=None, metavar="T_MS",
                    help="ABAQUS/Explicit 准静态模式：T_MS=加载时间（毫秒），SMOOTH STEP 幅值+C3D10M+自动密度；大应变（Standard 三路线否定后唯一路线）")
    ap.add_argument("--mass-dt", type=float, default=None, metavar="DT",
                    help="变质量缩放目标稳定时间步（秒，配合 --explicit，如 2e-7）——步数=T/dt，事后验 ALLKE/ALLIE<10%%")
    ap.add_argument("--h", type=float, default=None, help="覆盖 lengthMm（缺省=几何 bbox Z）")
    ap.add_argument("--w", type=float, default=None)
    ap.add_argument("--t", type=float, default=None)
    ap.add_argument("--distortion-control", action="store_true",
                    help="Explicit 单元畸变控制（*SECTION CONTROLS, DISTORTION CONTROL=YES + ALLDC 能量输出）"
                         "——压溃/密实化段防负体积翻转截断；须配合 --explicit")
    ap.add_argument("--strain-tag", action="store_true",
                    help="缺省文件名追加应变标签：feats 串末尾加 +s{应变×100}（--strain 0.45→+s45、0.025→+s2p5）"
                         "——仅应变不同的两份 deck 同目录并存不互覆；缺省关闭=文件名沿用历史格式（应变不进名）")
    ap.add_argument("--out", type=str, default=None, metavar="PATH",
                    help="显式指定输出 .inp 路径（缺省=同目录 <mesh>_<feats>_static.inp；指定后 --strain-tag 不改文件名）")
    a = ap.parse_args()
    if a.distortion_control and not a.explicit:
        ap.error("--distortion-control 须配合 --explicit（Explicit 专用）")
    assemble(Path(a.mesh_inp), a.strain, a.E, a.nu, a.h, a.w, a.t,
             a.plastic, a.nlgeom, a.contact, a.contact_stab, a.friction,
             a.explicit, a.mass_dt, a.distortion_control, a.strain_tag, a.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
