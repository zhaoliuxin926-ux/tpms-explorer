#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""collect_homog.py — 汇总 sim/out/homog/results.jsonl（homog_fans.py 产物）→ 判读表 + docs/fea-homog-pbc.json。

  python sim/homog/collect_homog.py            # 表打到 stdout，JSON 写 docs/fea-homog-pbc.json
  python sim/homog/collect_homog.py --no-write # 只看表

口径：
  - cell：E⟨100⟩=Ez（与 T4 压缩方向同轴）；方向模量 E110/E111、Zener 比、体积模量 K、Voigt 剪切模量；
  - rod ：盒模量 Ez_box 对 void_ratio 线性外推到 0（软相承载=自由侧面近似的系统偏差，须 ≥2 个 void_ratio
          点才算外推；单点如实标 not_extrapolated），再除以芯区面积占比 f_core；
          带端盖（cap_voxels>0）时扣串联柔度 1/E_block = 1/E_stack - t_cap/E_s（t_cap=端盖层高占比）。
"""
import argparse
import json
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
RESULTS = os.path.join(REPO, "sim", "out", "homog", "results.jsonl")
OUT_JSON = os.path.join(REPO, "docs", "fea-homog-pbc.json")


def load():
    """results.jsonl 按算例名去重（同名重跑取最后一行——体素化修复后的重跑覆盖旧值）。"""
    rows = {}
    with open(RESULTS, encoding="utf-8") as f:
        for line in f:
            r = json.loads(line)
            if r["mode"] != "kat":
                rows[r["tag"]] = r
    return list(rows.values())


# 对照锚点（docs/fea-calibration.md）：T4 静态 E_eff（有限 k2 块+顶底均匀位移+自由侧面，Abaqus C3D10，
# E_s=2000 MPa）与 T1 律（STL 实测密度口径）；密度 = 各 STL 实测固相率
T4_STATIC = {"gyroid": [(0.29820, 138.2910), (0.49695, 425.0024)],
             "diamond": [(0.28984, 121.3), (0.39110, 224.6), (0.49870, 373.3)]}
T1_LAW = {"gyroid": (0.9914, 2.2028), "diamond": (0.7871, 2.0709)}


def group_key(r):
    return (r["type"], r["mode"], r["k"], r["R"], r["margin_cells"], r.get("cap_voxels", 0))


def e_dir(c, n):
    s = np.linalg.inv(np.asarray(c, dtype=float))
    n = np.asarray(n, dtype=float)
    n = n / np.linalg.norm(n)
    q = np.array([n[0] ** 2, n[1] ** 2, n[2] ** 2, n[0] * n[1], n[0] * n[2], n[1] * n[2]])
    return 1.0 / float(q @ s @ q)


def extrapolate(pts):
    """pts: [(vr, Ez)] -> (Ez0, linear_flag, n)。单点：原值 + not_extrapolated。"""
    pts = sorted(pts)
    if len(pts) == 1:
        return pts[0][1], "not_extrapolated", 1
    x = np.array([p[0] for p in pts])
    y = np.array([p[1] for p in pts])
    k, b = np.polyfit(x, y, 1)
    resid = float(np.max(np.abs(y - (k * x + b)))) / max(abs(float(np.mean(y))), 1e-300)
    return float(b), ("linear(resid<0.3%)" if resid < 3e-3 else "nonlinear(resid=%.2f%%)" % (100 * resid)), len(pts)


def collect(rows):
    out = {"cells": [], "rods": []}
    groups = {}
    for r in rows:
        groups.setdefault(group_key(r), {}).setdefault(round(r["rho_target"], 5), []).append(r)
    for key, by_rho in sorted(groups.items()):
        ftype, mode, k, R, margin, cap = key
        for rho, rs in sorted(by_rho.items()):
            rs = sorted(rs, key=lambda r: r["void_ratio"])
            ok = [r for r in rs if r["overall_pass"]]
            if not ok:
                out["rods" if mode == "rod" else "cells"].append(
                    {"mode": mode, "k": k, "R": R, "rho": rho, "tags": [r["tag"] for r in rs], "note": "all runs FAIL gate"})
                continue
            c = np.array(ok[0]["C_box_MPa"])
            rec = {"mode": mode, "type": ftype, "k": k, "R": R, "margin_cells": margin, "cap_voxels": cap,
                   "rho": rho, "rho_core": ok[0]["rho_core"], "E_s_MPa": ok[0]["E_s_MPa"], "nu": ok[0]["nu"],
                   "tags": [r["tag"] for r in ok], "void_ratios": [r["void_ratio"] for r in ok],
                   "shape_xyz": ok[0]["shape_xyz"], "cg_iters": ok[0]["cg_iters"]}
            if mode == "cell":
                rec.update({"E100_MPa": e_dir(c, (1, 0, 0)), "E110_MPa": e_dir(c, (1, 1, 0)), "E111_MPa": e_dir(c, (1, 1, 1)),
                            "A_U": ok[0]["A_U"], "zener": 2.0 * c[3, 3] / (c[0, 0] - c[0, 1]),
                            "K_MPa": (c[0, 0] + 2.0 * c[0, 1]) / 3.0, "G_V_MPa": (c[0, 0] - c[0, 1] + 3.0 * c[3, 3]) / 5.0})
                if R != 48:  # H1：R=48 为够用分辨率，其余只是分辨率探针（R=32 薄壁 <4 体素，高估 ~4%，不入用）
                    rec["note"] = "resolution probe, excluded from the power-law fit" + (
                        " (walls < 4 voxels, ~4% high: unusable)" if R == 32 else "")
                out["cells"].append(rec)
            else:
                ez0, flag, n = extrapolate([(r["void_ratio"], r["Ez_MPa"]) for r in ok])
                f_core = (k / float(k + 2 * margin)) ** 2
                e_stack = ez0 / f_core
                rec.update({"Ez_box_by_vr": {("%g" % r["void_ratio"]): r["Ez_MPa"] for r in ok},
                            "Ez_box_extrap_MPa": ez0, "extrapolation": flag, "f_core": f_core, "E_stack_MPa": e_stack})
                if cap:
                    t_cap = cap / float(k * R + cap)
                    rec.update({"t_cap": t_cap, "E_block_MPa": 1.0 / (1.0 / e_stack - t_cap / rec["E_s_MPa"])})
                else:
                    rec.update({"t_cap": 0.0, "E_block_MPa": e_stack})
                out["rods"].append(rec)
    out["laws"] = {}
    for ftype in sorted({c["type"] for c in out["cells"]}):
        pts = [c for c in out["cells"] if c["R"] == 48 and c["type"] == ftype and c.get("E100_MPa")]
        if len(pts) < 2:
            continue
        # 幂律按实测体素密度拟合（对称掩膜的整组平票使达成密度与目标差一个对称轨道，最多 ~0.16pp）
        x = np.log([c["rho_core"] for c in pts])
        y = np.log([c["E100_MPa"] for c in pts])
        n, lnc = np.polyfit(x, y, 1)
        e_s = pts[0]["E_s_MPa"]
        c1, n1 = T1_LAW[ftype]
        comp = []
        for rho, e_t4 in T4_STATIC[ftype]:
            e_pbc = float(np.exp(lnc) * rho ** n)
            comp.append({"rho": rho, "E_pbc_law_MPa": e_pbc, "E_t4_static_MPa": e_t4,
                         "pbc_over_t4_pct": 100.0 * (e_pbc / e_t4 - 1.0),
                         "pbc_over_t1_pct": 100.0 * (e_pbc / (c1 * rho ** n1 * e_s) - 1.0)})
        out["laws"][ftype] = {"coef_over_Es": float(np.exp(lnc) / e_s), "exponent": float(n), "points": len(pts),
                              "resid_ln": [float(v - (n * xx + lnc)) for xx, v in zip(x, y)],
                              "t1_law": {"coef": c1, "exponent": n1}, "comparison": comp}
    return out


def print_tables(d):
    for ftype in sorted({c.get("type") for c in d["cells"]}):
        print("== cell %s（单胞全周期 = 无限周期介质）==" % ftype)
        print("%-4s %-9s %-9s %-9s %-9s %-9s %-8s %-7s %-8s %-8s" % ("R", "rho_target", "rho_core", "E100", "E110", "E111", "Zener", "A^U", "K", "G_V"))
        for c in sorted((c for c in d["cells"] if c["type"] == ftype), key=lambda c: (c["rho"], c["R"])):
            if "E100_MPa" not in c:
                print(c); continue
            print("%-4d %-9.5f %-9.5f %-9.3f %-9.3f %-9.3f %-8.4f %-7.4f %-8.3f %-8.3f" % (
                c["R"], c["rho"], c["rho_core"], c["E100_MPa"], c["E110_MPa"], c["E111_MPa"], c["zener"], c["A_U"], c["K_MPa"], c["G_V_MPa"]))
        law = d["laws"].get(ftype)
        if law:
            print("%s 幂律（cell R=48，%d 点）: E/Es = %.4f * rho^%.4f  ln 残差 %s  | T1 律 %.4f * rho^%.4f" % (
                ftype, law["points"], law["coef_over_Es"], law["exponent"], ["%+.4f" % v for v in law["resid_ln"]],
                law["t1_law"]["coef"], law["t1_law"]["exponent"]))
            for c in law["comparison"]:
                print("   rho=%.5f  PBC 律=%.2f  T4 静态=%.2f（PBC/T4 %+.2f%%）  PBC/T1 律 %+.2f%%" % (
                    c["rho"], c["E_pbc_law_MPa"], c["E_t4_static_MPa"], c["pbc_over_t4_pct"], c["pbc_over_t1_pct"]))
    print("\n== rod（k×k 横截面无限长杆，自由侧面近似）==")
    print("%-4s %-4s %-4s %-9s %-34s %-9s %-10s %-10s %s" % ("k", "cap", "R", "rho", "Ez_box(vr)", "Ez_box→0", "E_stack", "E_block", "外推"))
    for r in sorted(d["rods"], key=lambda r: (r["cap_voxels"], r["k"], r["rho"])):
        if "E_block_MPa" not in r:
            print(r); continue
        print("%-4d %-4d %-4d %-9.5f %-34s %-9.3f %-10.3f %-10.3f %s" % (
            r["k"], r["cap_voxels"], r["R"], r["rho"], " ".join("%g:%.3f" % (float(v), e) for v, e in r["Ez_box_by_vr"].items()),
            r["Ez_box_extrap_MPa"], r["E_stack_MPa"], r["E_block_MPa"], r["extrapolation"]))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-write", action="store_true")
    a = ap.parse_args()
    d = collect(load())
    print_tables(d)
    if not a.no_write:
        with open(OUT_JSON, "w", encoding="utf-8", newline="\n") as f:
            json.dump(d, f, ensure_ascii=False, indent=1)
            f.write("\n")
        print("\nwrote %s" % os.path.relpath(OUT_JSON, REPO))
    return 0


if __name__ == "__main__":
    sys.exit(main())
