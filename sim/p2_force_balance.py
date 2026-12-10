# -*- coding: utf-8 -*-
"""顶/底反力平衡审计（吸收 Abaqus_Compression_Template 门 2）：逐 FIELD 帧求和 NSET_TOP / NSET_BOTTOM 的 RF3。

Run with the ABAQUS-bundled Python (workstation, repo root):
  abaqus python sim/p2_force_balance.py --odb <job>.odb> [--h 8.0] [--out <csv>]

Gates (template caliber, compressive positive):
  ratio  |F_top| / |F_bot| mean in [0.95, 1.05] over eps in (10%, 50%] AND over the last 10%
  lag    max |F_top + F_bot| / max |F_bot| : < 5% PASS / 5-10% WARN / > 10% FAIL
KE/IE can stay below 2% while the two reactions differ by ~10% of the instantaneous force
(densification upturn at T=5ms: the mass-scaled specimen accelerates) -- this check sees that lag.
Uses FIELD output only (U, RF are already requested): no deck change needed.
"""
import sys
import os


def opt(args, name, default=None, cast=str):
    return cast(args[args.index(name) + 1]) if name in args else default


def frame_reactions(odb_path):
    from odbAccess import openOdb
    odb = openOdb(odb_path, readOnly=True)
    try:
        step = odb.steps.values()[-1]
        asm = odb.rootAssembly

        def nset(name):
            if name in asm.nodeSets:
                return asm.nodeSets[name]
            for inst in asm.instances.values():
                if name in inst.nodeSets:
                    return inst.nodeSets[name]
            raise KeyError("%s not found" % name)

        top, bot = nset("NSET_TOP"), nset("NSET_BOTTOM")
        rows = []
        for fr in step.frames:
            u = fr.fieldOutputs["U"].getSubset(region=top).values
            rt = fr.fieldOutputs["RF"].getSubset(region=top).values
            rb = fr.fieldOutputs["RF"].getSubset(region=bot).values
            rows.append((-sum(v.data[2] for v in u) / len(u), -sum(v.data[2] for v in rt), sum(v.data[2] for v in rb)))
        return rows
    finally:
        odb.close()


def audit(rows, h_mm, job):
    eps = [r[0] / h_mm for r in rows]
    ft, fb = [r[1] for r in rows], [r[2] for r in rows]
    f_max = max(max(abs(v) for v in ft), max(abs(v) for v in fb))
    hop = 1e-3 * f_max
    lag = [abs(a - b) / f_max for a, b in zip(ft, fb)]          # both compressive-positive: difference = net (inertial) force
    windows = {"plateau_10_50": (0.10, min(0.50, eps[-1])), "tail_10": (max(0.0, eps[-1] - 0.10), eps[-1] + 1e-9)}
    res = {"job": job, "eps_end": eps[-1], "frames": len(rows),
           "f_top_end": ft[-1], "f_bot_end": fb[-1], "lag_max_pct": 100.0 * max(lag), "windows": {}}
    worst_lag = [i for i, e in enumerate(eps) if e > 0.05]
    i_worst = max(worst_lag, key=lambda i: lag[i])
    res["lag_max_at_eps"] = eps[i_worst]
    res["lag_inst_pct_at_eps"] = 100.0 * lag[i_worst] * f_max / max(abs(ft[i_worst]), abs(fb[i_worst]))
    ok = True
    for name, (lo, hi) in windows.items():
        idx = [i for i, e in enumerate(eps) if lo < e <= hi and abs(fb[i]) > hop]
        ratios = [abs(ft[i]) / abs(fb[i]) for i in idx]
        r = (sum(ratios) / len(ratios)) if ratios else None
        res["windows"][name] = {"n": len(idx), "ratio_mean": r}
        ok = ok and r is not None and 0.95 <= r <= 1.05
    lag_max = max(lag[i] for i in worst_lag)
    res["lag_verdict"] = "PASS" if lag_max < 0.05 else "WARN" if lag_max < 0.10 else "FAIL"
    res["ratio_verdict"] = "PASS" if ok else "FAIL"
    res["overall"] = "PASS" if (ok and res["lag_verdict"] == "PASS") else ("WARN" if ok and res["lag_verdict"] == "WARN" else "FAIL")
    return res, eps, ft, fb, lag


def main():
    args = sys.argv[1:]
    odb_p = opt(args, "--odb")
    if not odb_p:
        print("usage: abaqus python sim/p2_force_balance.py --odb <job>.odb> [--h 8.0] [--out <csv>]")
        sys.exit(2)
    h_mm = opt(args, "--h", 8.0, float)
    res, e, ft, fb, lag = audit(frame_reactions(odb_p), h_mm, os.path.splitext(os.path.basename(odb_p))[0])
    out = opt(args, "--out")
    if out:
        with open(out, "w") as f:
            f.write("frame,eps,f_top_N,f_bot_N,lag_pct\n")
            for i in range(len(e)):
                f.write("%d,%.6e,%.6e,%.6e,%.4f\n" % (i + 1, e[i], ft[i], fb[i], 100.0 * lag[i]))
    print("[balance] %s: eps_end=%.4f frames=%d  |Ft|/|Fb| %s  lag max=%.2f%% of peak at eps=%.3f (%.2f%% of instantaneous)"
          " -> ratio %s / lag %s / overall %s" % (
              res["job"], res["eps_end"], res["frames"],
              " ".join("%s=%.4f" % (k, v["ratio_mean"]) for k, v in res["windows"].items()),
              res["lag_max_pct"], res["lag_max_at_eps"], res["lag_inst_pct_at_eps"],
              res["ratio_verdict"], res["lag_verdict"], res["overall"]))
    return 0 if res["overall"] != "FAIL" else 1


if __name__ == "__main__":
    sys.exit(main())
