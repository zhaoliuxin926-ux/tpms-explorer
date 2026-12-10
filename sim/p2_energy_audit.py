# -*- coding: utf-8 -*-
"""Explicit quasi-static energy audit: whole-model ODB energy history -> per-strain-window ratios.

Run with the ABAQUS-bundled Python (workstation, repo root):
  abaqus python sim/p2_energy_audit.py --odb <job>.odb --strain <eps_max> [--t-ms 5.0] [--sta <job>.sta] [--out <json>]

Caliber (plans/2026-11-16_EXPL塑性段与上机正交实验_目标任务书.md, Q2/Q4):
  - time -> strain: displacement amplitude is SMOOTH STEP, S(tau)=10t^3-15t^4+6t^5, eps(t)=eps_max*S(t/T)
  - windows: elastic (0.2%,1%] / yield (1%,3%] / plateau [20%,40%]; ratios are per-point ALLKE/ALLIE etc. in %
  - hard gate: plateau ALLKE/ALLIE < 10% (target < 2%) and ALLPW/ALLIE < 1%; other windows are diagnostics only
  - PERCENT CHANGE IN MASS from the .sta file (initial / per-window end / max) = mass-scaling evidence
    (*ENERGY OUTPUT rejects DMASS here); the .sta header wraps "PERCENT" and "CHNG MASS" onto two lines and the
    table is interrupted by warning blocks, so rows are recognised by their integer increment id
  - ETOTAL drift relative to peak ALLIE = energy-conservation audit
  - distortion-control energy (only when the deck was built with --distortion-control):
    max ALLDC/ALLIE overall, gate <= 2% PASS / 2-5% WARN / > 5% FAIL (Abaqus_Compression_Template gate 5)
"""
import sys
import json
import os

WANTED = ("ALLKE", "ALLIE", "ALLPW", "ALLCW", "ALLAE", "ALLVD", "ALLFD", "ETOTAL", "ALLDC")
WINDOWS = (("elastic", 0.002, 0.01), ("yield", 0.01, 0.03), ("plateau", 0.20, 0.40))


def smooth_step(tau):
    tau = min(1.0, max(0.0, tau))
    return tau * tau * tau * (10.0 - 15.0 * tau + 6.0 * tau * tau)


def time_for_strain(eps, eps_max, t_total):
    """Inverse of eps(t): step time at which the smooth-step ramp reaches strain eps (bisection)."""
    target = eps / eps_max
    lo, hi = 0.0, 1.0
    for _ in range(80):
        mid = 0.5 * (lo + hi)
        if smooth_step(mid) < target:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi) * t_total


def read_energies(odb_path):
    from odbAccess import openOdb
    odb = openOdb(odb_path, readOnly=True)
    try:
        step = odb.steps[list(odb.steps.keys())[-1]]
        series = {}
        for _, hr in step.historyRegions.items():
            for hn, ho in hr.historyOutputs.items():
                if hn in WANTED and hn not in series:
                    series[hn] = [(float(t), float(v)) for t, v in ho.data]
        n_frames = len(step.frames)
    finally:
        odb.close()
    return series, n_frames


def read_sta_mass(sta_path):
    """-> [(step_time, percent_mass_change), ...] in file order."""
    rows = []
    in_block = False
    with open(sta_path) as f:
        for line in f:
            up = line.upper()
            if "CHNG MASS" in up or ("PERCENT" in up and "MASS" in up):
                in_block = True
                continue
            if not in_block:
                continue
            tok = line.split()
            # data rows start with an integer increment id and carry 9 columns; this skips
            # "Output Field Frame ..." and "Restart Number ..." lines interleaved with the table
            if len(tok) < 9 or not tok[0].isdigit():
                continue
            try:
                rows.append((float(tok[1]), abs(float(tok[-1]))))
            except ValueError:
                continue
    return rows


def audit(odb_path, eps_max, t_total, sta_path=None):
    series, n_frames = read_energies(odb_path)
    missing = [w for w in ("ALLKE", "ALLIE") if w not in series]
    if missing:
        raise KeyError("missing history output: %s" % ", ".join(missing))
    time = [t for t, _ in series["ALLIE"]]
    ie = [v for _, v in series["ALLIE"]]
    ke = [v for _, v in series["ALLKE"]]
    pw = [v for _, v in series["ALLPW"]] if "ALLPW" in series else None
    ae = [v for _, v in series["ALLAE"]] if "ALLAE" in series else None
    dc = [v for _, v in series["ALLDC"]] if "ALLDC" in series else None
    mass_rows = read_sta_mass(sta_path) if sta_path and os.path.exists(sta_path) else []

    def ratio(num, sel):
        if num is None:
            return None
        vals = [100.0 * num[i] / ie[i] for i in sel if ie[i] > 0]
        return max(vals) if vals else None

    windows = {}
    for name, lo, hi in WINDOWS:
        sel = [i for i, t in enumerate(time)
               if lo < eps_max * smooth_step(t / t_total) <= hi and ie[i] > 0]
        ke_ie = [100.0 * ke[i] / ie[i] for i in sel]
        mass_end = None
        if mass_rows:
            t_end = time_for_strain(hi, eps_max, t_total)
            before = [m for t, m in mass_rows if t <= t_end + 1e-12]
            mass_end = before[-1] if before else None
        windows[name] = {
            "n": len(sel),
            "ke_ie_mean_pct": (sum(ke_ie) / len(ke_ie)) if ke_ie else None,
            "ke_ie_max_pct": max(ke_ie) if ke_ie else None,
            "pw_ie_max_pct": ratio(pw, sel),
            "ae_ie_max_pct": ratio(ae, sel),
            "dc_ie_max_pct": ratio(dc, sel),
            "mass_change_at_end_pct": mass_end,
        }

    # distortion control: overall max (the template gate evaluates 50% strain and the end)
    dc_max = max((100.0 * d / v for d, v in zip(dc, ie) if v > 0), default=None) if dc else None
    dc_gate = (None if dc_max is None
               else "PASS" if dc_max <= 2.0 else "WARN" if dc_max <= 5.0 else "FAIL")
    etot = [v for _, v in series["ETOTAL"]] if "ETOTAL" in series else None
    ie_peak = max(ie) if ie else 0.0
    drift = None
    if etot and ie_peak > 0:
        drift = 100.0 * max(abs(v - etot[0]) for v in etot) / ie_peak

    pl = windows["plateau"]
    certified = (pl["n"] > 0 and pl["ke_ie_max_pct"] is not None and pl["ke_ie_max_pct"] < 10.0
                 and (pl["pw_ie_max_pct"] is None or pl["pw_ie_max_pct"] < 1.0)
                 and dc_gate != "FAIL")
    return {
        "job": os.path.splitext(os.path.basename(odb_path))[0],
        "strain_max": eps_max,
        "t_total_s": t_total,
        "strain_reached": eps_max * smooth_step(time[-1] / t_total),
        "n_history_points": len(time),
        "n_field_frames": n_frames,
        "ie_peak": ie_peak,
        "windows": windows,
        "percent_change_mass_initial": mass_rows[0][1] if mass_rows else None,
        "percent_change_mass_max": (max(m for _, m in mass_rows) if mass_rows else None),
        "etotal_drift_pct_of_ie_peak": drift,
        "dc_ie_max_pct": dc_max,
        "dc_gate": dc_gate,
        "quasi_static_certified": bool(certified),
    }


def main():
    args = sys.argv[1:]

    def opt(name, default=None, cast=str):
        return cast(args[args.index(name) + 1]) if name in args else default

    odb_p, eps = opt("--odb"), opt("--strain", cast=float)
    if not odb_p or eps is None:
        print("usage: abaqus python sim/p2_energy_audit.py --odb <job>.odb --strain <eps_max> [--t-ms 5.0] [--sta <job>.sta] [--out <json>]")
        sys.exit(2)
    res = audit(odb_p, eps, opt("--t-ms", 5.0, float) * 1e-3, opt("--sta"))
    out_p = opt("--out")
    if out_p:
        with open(out_p, "w") as f:
            json.dump(res, f, indent=1)
    for name, _, _ in WINDOWS:
        w = res["windows"][name]
        print("[energy] %-8s n=%-5d KE/IE mean=%s max=%s PW/IE max=%s AE/IE max=%s mass@end=%s" % (
            name, w["n"],
            "%.3f%%" % w["ke_ie_mean_pct"] if w["ke_ie_mean_pct"] is not None else "-",
            "%.3f%%" % w["ke_ie_max_pct"] if w["ke_ie_max_pct"] is not None else "-",
            "%.3f%%" % w["pw_ie_max_pct"] if w["pw_ie_max_pct"] is not None else "-",
            "%.3f%%" % w["ae_ie_max_pct"] if w["ae_ie_max_pct"] is not None else "-",
            "%.1f%%" % w["mass_change_at_end_pct"] if w["mass_change_at_end_pct"] is not None else "-"))
    print("[energy] strain reached=%.4f  mass change initial=%s max=%s  ETOTAL drift=%s of IE peak  DC/IE max=%s (%s)  quasi_static_certified=%s" % (
        res["strain_reached"],
        "%.1f%%" % res["percent_change_mass_initial"] if res["percent_change_mass_initial"] is not None else "-",
        "%.1f%%" % res["percent_change_mass_max"] if res["percent_change_mass_max"] is not None else "-",
        "%.3g%%" % res["etotal_drift_pct_of_ie_peak"] if res["etotal_drift_pct_of_ie_peak"] is not None else "-",
        "%.3f%%" % res["dc_ie_max_pct"] if res["dc_ie_max_pct"] is not None else "-",
        res["dc_gate"] or "n/a", res["quasi_static_certified"]))


if __name__ == "__main__":
    main()
