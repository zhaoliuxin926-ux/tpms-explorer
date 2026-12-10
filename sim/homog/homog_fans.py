#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""homog_fans.py — tpms 侧驱动器：network TPMS 体素化 → Homogenization_Template Track A（FANS 周期 FFT
求解器，冻结版 v1.0.2 零改动）→ 6×6 工程 Voigt 有效刚度。

在 WSL 的 homog venv 内执行（numpy/h5py/scipy；FANS 在 ~/micromamba/envs/fans）：
  ~/venvs/homog/bin/python sim/homog/homog_fans.py --mode cell --type gyroid --rho 0.29657 --R 48 --tag <case>
      [--void-ratio 1e-3] [--nproc 8] [--margin-cells 1] [--k 1]
  ~/venvs/homog/bin/python sim/homog/homog_fans.py --selftest     # 模板 KAT-F2 已知答案复现（求解器活性）

几何口径与 sim/p0_generate.py 同源：tpms_fields.evaluate_field + network 固相 f >= c；c 由体素计数
二分到目标固相率 --rho（T1 律自变量 = STL 实测密度口径），体素中心采样 (i+0.5)·2π/R：
  mode=cell：单胞周期盒（无限周期介质口径），R^3 体素
  mode=rod ：k×k 胞横截面、z 向 k 胞周期的"无限长杆"，四周 --margin-cells 胞软空洞相（自由侧面
             近似）——T4「有限块+自由侧面」口径的 FANS 仿射。软相承载按一阶 Voigt 扣除：
             C_rod = (C_box - (1-f_core)·C_void) / f_core；残余偏差以 void_ratio 扫描外推核对。
模板仓零改动：配置/材料卡/体素与产物全在 tpms 侧（sim/out/homog/，gitignored）；模板 gitignored
工作区（workdir/runs/outputs）用后清理。结果追加 sim/out/homog/results.jsonl。
"""
import argparse
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from tpms_fields import SUPPORTED_TYPES, evaluate_field  # noqa: E402

TPL_DEFAULT = "/mnt/d/Homogenization_Template"
PY_DEFAULT = os.path.expanduser("~/venvs/homog/bin/python")
OUT_ROOT = os.path.join(os.path.dirname(HERE), "out", "homog")
PROJECT = "TPMS_HOMOG"
TWO_PI = 2.0 * np.pi
JOB_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_\-]{0,39}$")
# 模板已知答案（tests/kat_report.json KAT-F2）：Schwarz P 单胞 16³，E=567.78/ν=0.36/void 1e-3
KAT_F2_EX = 146.543677115677


def isotropic_c(e, nu):
    """各向同性刚度（工程 Voigt：应力用张量剪分量、应变用工程剪应变，C44=G）。"""
    lam = e * nu / ((1.0 + nu) * (1.0 - 2.0 * nu))
    mu = e / (2.0 * (1.0 + nu))
    c = np.zeros((6, 6))
    c[:3, :3] = lam
    for i in range(3):
        c[i, i] = lam + 2.0 * mu
        c[3 + i, 3 + i] = mu
    return c


def solve_level(f, solid_fraction):
    """p0_generate.solve_level 同款：二分 c 使 mean(f >= c) -> solid_fraction。"""
    lo, hi = float(f.min()), float(f.max())
    for _ in range(60):
        mid = 0.5 * (lo + hi)
        if float(np.mean(f >= mid)) > solid_fraction:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def network_mask(ftype, k, R, rho, mode, margin, cap_voxels=0):
    """-> (mask (nx,ny,nz) bool, info)。cell：边长 k 胞；rod：横向 k+2*margin 胞（z 恒 k 胞）。
    cap_voxels（rod 专用）：z 向周期末尾追加同材料实心端盖层——模拟 T4 顶底面 U3 均匀约束
    （端盖越厚约束越接近刚性；层厚占比的串联柔度须在判读时扣除）。"""
    side = k if mode == "cell" else k + 2 * margin
    off = 0 if mode == "cell" else margin
    ax = (np.arange(side * R) + 0.5) * TWO_PI / R
    az = (np.arange(k * R + cap_voxels) + 0.5) * TWO_PI / R
    x, y, z = np.meshgrid(ax, ax, az, indexing="ij")
    f = evaluate_field(ftype, x - off * TWO_PI, y - off * TWO_PI, z)
    del x, y, z
    # 阈值平票防护：对称等价位素的 f 值因浮点结合序相差 ~1ulp，二分收敛的 c 恰落入其间时会被
    # 判成不同相（diamond R=48 实测 1.5e-5 相对各向异性，被模板 Betti 门拒收）——先量化到 1e-12
    f = np.round(f, 12)
    core = np.ones(f.shape, dtype=bool)
    sl = None
    if off:
        core[:] = False
        sl = slice(off * R, (off + k) * R)
        core[sl, sl, :k * R] = True
    fc = f[core] if off else f[:, :, :k * R]
    c = solve_level(fc, rho)
    solid_core = f >= c
    mask = core & solid_core
    if cap_voxels:
        if sl is None:
            raise SystemExit("--cap-voxels 仅用于 --mode rod")
        mask[sl, sl, k * R:] = True
    blk = core[:, :, :k * R]
    return mask, {"level_c": c, "side_cells": side, "shape_xyz": [int(v) for v in f.shape],
                  "rho_core": float(solid_core[:, :, :k * R][blk].mean()), "cap_voxels": cap_voxels}


def kat_f2_mask(n1=16, L=2.5):
    """模板 run_kat.schwarz_p_cell 逐式复刻（KAT-F2 夹具，已知答案对拍用）。"""
    h = L / n1
    xs = -0.5 * L + (np.arange(n1) + 0.5) * h
    x, y, z = np.meshgrid(xs, xs, xs, indexing="ij")
    p = np.cos(2.0 * np.pi / L * x) + np.cos(2.0 * np.pi / L * y) + np.cos(2.0 * np.pi / L * z)
    return np.abs(p) <= float(np.quantile(np.abs(p), 0.5)), [float(L)] * 3


def write_case(job, mask, dims, card, void_ratio, cg_tol=1e-10, max_iter=200):
    """体素 npz + 材料卡 + 模板 case.json -> (case_dir, cfg_path)。"""
    case_dir = os.path.join(OUT_ROOT, job)
    os.makedirs(case_dir, exist_ok=True)
    npz = os.path.join(case_dir, "%s.npz" % job)
    np.savez_compressed(npz, mask=mask)
    card_path = os.path.join(case_dir, "card.json")
    with open(card_path, "w") as f:
        json.dump(card, f, indent=1)
    cfg = {
        "protocol_id": "TPMS-HOMOG-2026-12-04", "project_tag": PROJECT, "solver_track": "fans_pbc",
        "material": {"card_id": card_path, "void_ratio": void_ratio},
        "fans": {"fe_type": "HEX8", "dataset": "/tpms/data", "cg_tol": cg_tol, "max_iter": max_iter, "nproc": None},
        "models": {"m": {"job_name": job, "input_path": npz, "envelope_type": "box", "dims_mm": dims,
                         "v_rve_mm3": float(np.prod(dims)), "ref_rho": None}},
        "post": {"n_theta": 181, "n_phi": 91, "reciprocity_tol_MPa": 1e-2, "bound_width_pass_pct": 5.0},
    }
    cfg_path = os.path.join(case_dir, "case.json")
    with open(cfg_path, "w") as f:
        json.dump(cfg, f, indent=1)
    return case_dir, cfg_path


def run_template(job, cfg_path, tpl, py, nproc, case_dir, log, keep):
    """模板 Stage 0-5（CLI 逐段调用，manifest 不落模板仓）；产物拷回 case_dir 后清理模板工作区。"""
    meta = os.path.join("workdir", job, "%s_meta.json" % job)
    raw = os.path.join("outputs", PROJECT, "raw")
    steps = (
        ("stage0", [py, "scripts/00_audit_input.py", "--config", cfg_path, "--model", "m"]),
        ("stage1", [py, "scripts/01_prepare_homog.py", "--config", cfg_path, "--model", "m", "--force"]),
        ("stage2", [py, "scripts/02_check_compliance.py", "--meta", meta]),
        ("stage3_4", [py, "scripts/fans_runner.py", "--meta", meta, "--tag", "tpms", "--nproc", str(nproc)]),
        ("stage5", [py, "scripts/04_analyze_and_audit.py", "--meta", meta, "--raw-dir", raw, "--bc", "pbc"]),
    )
    try:
        with open(log, "a") as lf:
            for name, cmd in steps:
                lf.write("$ %s\n" % " ".join(cmd))
                lf.flush()
                rc = subprocess.call(cmd, stdout=lf, stderr=subprocess.STDOUT, cwd=tpl)
                if rc != 0:
                    raise SystemExit("[FAIL] %s rc=%d（见 %s）" % (name, rc, log))
        out = os.path.join(tpl, "outputs", PROJECT)
        for src, dst in ((os.path.join(out, "%s_summary.json" % job), "%s_summary.json" % job),
                         (os.path.join(tpl, raw, "%s_pbc_extract_meta.json" % job), "%s_pbc_extract_meta.json" % job)):
            shutil.copy(src, os.path.join(case_dir, dst))
        c = np.load(os.path.join(tpl, raw, "%s_pbc_C_hom.npy" % job))
        np.save(os.path.join(case_dir, "%s_C_hom.npy" % job), c)
        for p in glob.glob(os.path.join(tpl, "runs", job, "*", "*_fans.log")):   # FANS 日志留档
            shutil.copy(p, case_dir)
        with open(os.path.join(case_dir, "%s_summary.json" % job)) as f:
            summary = json.load(f)
        with open(os.path.join(case_dir, "%s_pbc_extract_meta.json" % job)) as f:
            xinfo = json.load(f)
        return summary, c, xinfo
    finally:
        if not keep:   # 只清本算例文件（outputs/TPMS_HOMOG 为各算例共享目录）
            shutil.rmtree(os.path.join(tpl, "workdir", job), ignore_errors=True)
            shutil.rmtree(os.path.join(tpl, "runs", job), ignore_errors=True)
            out = os.path.join(tpl, "outputs", PROJECT)
            for p in glob.glob(os.path.join(out, "%s_*" % job)) + glob.glob(os.path.join(out, "raw", "%s_*" % job)):
                os.remove(p)


def main():
    ap = argparse.ArgumentParser(description="tpms network TPMS -> Homogenization_Template Track A (FANS PBC)")
    ap.add_argument("--mode", choices=["cell", "rod"], default="cell")
    ap.add_argument("--type", default="gyroid", choices=sorted(SUPPORTED_TYPES))
    ap.add_argument("--k", type=int, default=1, help="周期数（rod：横截面与 z 向胞数）")
    ap.add_argument("--R", type=int, default=48, help="每周期体素数")
    ap.add_argument("--rho", type=float, help="目标固相率（核心区体素计数二分）")
    ap.add_argument("--margin-cells", type=int, default=1, help="rod 模式四周软空洞相厚度（胞）")
    ap.add_argument("--cap-voxels", type=int, default=0,
                    help="rod 模式 z 向周期末尾的同材料实心端盖层厚度（体素）——模拟 T4 端面 U3 均匀约束")
    ap.add_argument("--void-ratio", type=float, default=1e-3)
    ap.add_argument("--E", type=float, default=2000.0, help="固相弹性模量 MPa")
    ap.add_argument("--nu", type=float, default=0.3)
    ap.add_argument("--nproc", type=int, default=8)
    ap.add_argument("--cg-tol", type=float, default=1e-10, help="CG 收敛容差（模板合规门只拒比 1e-10 更松的值）")
    ap.add_argument("--max-iter", type=int, default=200)
    ap.add_argument("--tag", help="算例名 = 模板 job_name（字母开头，≤40 字符）")
    ap.add_argument("--template-root", default=TPL_DEFAULT)
    ap.add_argument("--python", default=PY_DEFAULT, help="带 h5py 的 venv python")
    ap.add_argument("--selftest", action="store_true", help="复现模板 KAT-F2 已知答案后退出")
    ap.add_argument("--keep", action="store_true", help="保留模板 gitignored 工作区（排错用）")
    a = ap.parse_args()

    info = None
    if a.selftest:
        job = "katf2_selfcheck"
        mask, dims = kat_f2_mask()
        card = {"card_id": "kat_e567p78", "E_MPa": 567.78, "nu": 0.36}
        void_ratio, rho = 1e-3, float(mask.mean())
    else:
        if not a.rho or not (0.0 < a.rho < 1.0):
            raise SystemExit("--rho 须在 (0,1) 内")
        job = a.tag or "%s_%s_r%d_R%d" % (a.type[:3], a.mode, round(1000 * a.rho), a.R)
        if not JOB_RE.match(job):
            raise SystemExit("tag %r 不满足模板 job_name 规则 %s" % (job, JOB_RE.pattern))
        mask, info = network_mask(a.type, a.k, a.R, a.rho, a.mode, a.margin_cells, a.cap_voxels)
        dims = [TWO_PI * info["side_cells"], TWO_PI * info["side_cells"], TWO_PI * (a.k + a.cap_voxels / a.R)]
        card = {"card_id": "tpms_example", "E_MPa": a.E, "nu": a.nu}
        void_ratio, rho = a.void_ratio, a.rho
    case_dir, cfg_path = write_case(job, mask, dims, card, void_ratio, a.cg_tol, a.max_iter)
    # FANS 只沿 x 分区且每进程 ≥4 体素、须整除（48³ 用 10 进程实测 abort rc=134）：降到最近的合法进程数
    nproc = a.nproc
    while nproc > 1 and (mask.shape[0] % nproc != 0 or mask.shape[0] // nproc < 4):
        nproc -= 1
    log = os.path.join(case_dir, "stage.log")
    open(log, "w").close()
    t0 = time.time()
    summary, c, xinfo = run_template(job, cfg_path, a.template_root, a.python, nproc, case_dir, log, a.keep)
    wall = time.time() - t0

    m = summary["results"]["pbc"]["metrics"]
    row = {
        "tag": job, "mode": "kat" if a.selftest else a.mode, "type": "schwarz_sheet" if a.selftest else a.type,
        "k": a.k, "R": a.R, "margin_cells": a.margin_cells, "cap_voxels": (info or {}).get("cap_voxels", 0),
        "rho_target": rho, "rho_core": (info or {}).get("rho_core"), "rho_box": summary["rho_r"],
        "void_ratio": void_ratio, "E_s_MPa": card["E_MPa"], "nu": card["nu"], "cg_tol": a.cg_tol,
        "shape_xyz": [int(v) for v in mask.shape], "level_c": (info or {}).get("level_c"),
        "nproc": nproc, "wall_s": round(wall, 1),
        "Ex_MPa": m["Ex_MPa"], "Ey_MPa": m["Ey_MPa"], "Ez_MPa": m["Ez_MPa"], "A_U": m["A_U"],
        "E_min_MPa": m["E_min_MPa"], "E_max_MPa": m["E_max_MPa"],
        "C_box_MPa": np.round(c, 6).tolist(),
        "cg_solves": xinfo.get("cg_solves"), "cg_iters": xinfo.get("cg_iters"), "cg_converged": xinfo.get("cg_converged"),
        "gates": summary["results"]["pbc"]["gates"], "overall_pass": summary["overall_pass"],
    }
    if a.mode == "rod" and not a.selftest:
        f_core = (a.k / float(info["side_cells"])) ** 2
        c_rod = (c - (1.0 - f_core) * isotropic_c(card["E_MPa"] * void_ratio, card["nu"])) / f_core
        s_rod = np.linalg.inv(c_rod)
        row.update({"f_core": f_core, "Ez_rod_MPa": 1.0 / s_rod[2, 2], "Ex_rod_MPa": 1.0 / s_rod[0, 0],
                    "C_rod_MPa": np.round(c_rod, 6).tolist()})
    if a.selftest:
        rel = abs(m["Ex_MPa"] - KAT_F2_EX) / KAT_F2_EX
        row["kat_f2_rel_err"] = rel
        print("[selftest] KAT-F2 Ex=%.9f MPa vs 已知答案 %.9f -> rel %.2e %s" % (
            m["Ex_MPa"], KAT_F2_EX, rel, "PASS" if rel < 1e-6 else "FAIL"))
    with open(os.path.join(OUT_ROOT, "results.jsonl"), "a") as f:
        f.write(json.dumps(row) + "\n")
    print("[homog] %s: rho=%.5f Ex/Ey/Ez=%.4f/%.4f/%.4f MPa A^U=%.5f cg=%s iters=%s pass=%s (%.0fs)" % (
        job, rho, m["Ex_MPa"], m["Ey_MPa"], m["Ez_MPa"], m["A_U"], xinfo.get("cg_solves"),
        xinfo.get("cg_iters"), summary["overall_pass"], wall))
    if "Ez_rod_MPa" in row:
        print("[homog] rod: Ez_box=%.4f -> Ez_rod=%.4f MPa (f_core=%.4f, void_ratio=%g)" % (
            row["Ez_MPa"], row["Ez_rod_MPa"], row["f_core"], void_ratio))
    return 0 if summary["overall_pass"] else 1


if __name__ == "__main__":
    sys.exit(main())
