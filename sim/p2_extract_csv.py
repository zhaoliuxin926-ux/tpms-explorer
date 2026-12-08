# -*- coding: utf-8 -*-
"""Phase 2 后处理提取器：ABAQUS ODB -> fit-batch 契约 CSV（ISO 13314 反演直读）。

在 ABAQUS 自带 Python 环境执行（工位机）：
  abaqus python sim/p2_extract_csv.py --odb <job>.odb --h 24.0 --w 20.0 [--t 20.0] [--out sim.csv]
      [--porosity 0.70 --type gyroid --source <id>] [--history-csv <path>]

提取路径：FIELD 为主（语义确定：NSET_TOP 上 U3 平均 + RF3 求和），
HISTORY 聚合 region 为快路径（存在且帧数一致时），输出注明用了哪条。
--history-csv：Explicit 顶面 history 区为逐节点（"Node PART-1-1.<label>"）——逐时刻对全部顶面节点
RF3 求和、U3 取平均（H-RP 等价通道，~2000 点）；仅额外写出，不改主 CSV 路径。
# key=value 元数据（--porosity/--type/--source）：fit-batch 幂律对照必需（缺 porosity 不加对照）。
符号口径（协议 §九 / T2 契约）：disp_mm = -U3 >= 0，force_N = -ΣRF3 >= 0。
CSV 契约（fit-batch.mjs）：# lengthMm/widthMm/thicknessMm 元数据行 + displacement_mm,force_N 表头 + (0,0) 首点。
"""
import sys


def history_curve(step):
    """逐节点 history 区 -> (disp, force, n_nodes)；时间栅格须逐节点一致。"""
    times = None
    force = None
    u3 = None
    n = 0
    for name, hr in step.historyRegions.items():
        if not name.startswith("Node "):
            continue
        if "RF3" not in hr.historyOutputs or "U3" not in hr.historyOutputs:
            continue
        rf = hr.historyOutputs["RF3"].data
        uu = hr.historyOutputs["U3"].data
        t = [x[0] for x in rf]
        if times is None:
            times, force, u3 = t, [0.0] * len(t), [0.0] * len(t)
        elif t != times:
            raise ValueError("history 时间栅格逐节点不一致")
        for i, x in enumerate(rf):
            force[i] += x[1]
        for i, x in enumerate(uu):
            u3[i] += x[1]
        n += 1
    if times is None:
        raise KeyError("no per-node history regions (RF3/U3) found")
    return [-v / n for v in u3], [-v for v in force], n


def extract_curve(odb_path, h_mm, w_mm, t_mm, out_csv, meta=None, history_csv=None):
    meta = meta or {}
    from odbAccess import openOdb

    odb = openOdb(odb_path, readOnly=True)
    try:
        step = odb.steps.values()[-1]
        # flat inp 无 *INSTANCE：ABAQUS 自动归入唯一 instance，NSET 落在 instance 级
        asm = odb.rootAssembly
        top = None
        if "NSET_TOP" in asm.nodeSets:
            top = asm.nodeSets["NSET_TOP"]
        else:
            for inst in asm.instances.values():
                if "NSET_TOP" in inst.nodeSets:
                    top = inst.nodeSets["NSET_TOP"]
                    break
        if top is None:
            raise KeyError("NSET_TOP not found in assembly/instance nodeSets")
        n_frames = len(step.frames)
        hist = history_curve(step) if history_csv else None

        # 快路径尝试：HISTORY 聚合 region（"Node NSET_TOP"）
        path_used = "FIELD"
        hr = step.historyRegions["Node NSET_TOP"] if "Node NSET_TOP" in step.historyRegions else None
        if hr is not None and "RF3" in hr.historyOutputs and "U3" in hr.historyOutputs:
            rf3 = hr.historyOutputs["RF3"].data
            u3 = hr.historyOutputs["U3"].data
            if len(rf3) == n_frames:
                disp = [0.0] + [-v for v in u3]
                force = [0.0] + [-v for v in rf3]
                path_used = "HISTORY"

        if path_used == "FIELD":
            disp, force = [0.0], [0.0]
            for frame in step.frames:
                if frame.frameId == 0:
                    continue
                u = frame.fieldOutputs["U"].getSubset(region=top).values
                rf = frame.fieldOutputs["RF"].getSubset(region=top).values
                disp.append(-sum(v.data[2] for v in u) / len(u))
                force.append(-sum(v.data[2] for v in rf))
    finally:
        odb.close()

    def write_csv(path, d_list, f_list, meta_dict):
        with open(path, "w") as f:
            f.write("# lengthMm=%.4f\n" % h_mm)
            f.write("# widthMm=%.4f\n" % w_mm)
            f.write("# thicknessMm=%.4f\n" % t_mm)
            for k in ("porosity", "type", "source"):
                if meta_dict.get(k) is not None:
                    f.write("# %s=%s\n" % (k, meta_dict[k]))
            f.write("displacement_mm,force_N\n")
            for d, fo in zip(d_list, f_list):
                f.write("%.6f,%.4f\n" % (max(0.0, d), max(0.0, fo)))

    write_csv(out_csv, disp, force, meta)
    if hist:
        hist_meta = dict(meta)
        if meta.get("source") is not None:
            hist_meta["source"] = meta["source"] + "-history"
        write_csv(history_csv, hist[0], hist[1], hist_meta)

    band_ok = any(abs(h_mm - b) <= 1.0 for b in (12.0, 24.0, 34.0))
    print("[extract] %s path -> %s (points=%d, last=%s,%s) %s%s" % (
        path_used, out_csv, len(disp),
        ("%.4f" % disp[-1]), ("%.2f" % force[-1]),
        "" if band_ok else "[WARN] lengthMm 越档",
        (" | history nodes=%d points=%d last=%s,%s -> %s" % (
            hist[2], len(hist[0]), "%.4f" % hist[0][-1], "%.2f" % hist[1][-1], history_csv)) if hist else ""))


def main():
    args = sys.argv[1:]

    def opt(name, default=None, cast=str):
        if name not in args:
            return default
        idx = args.index(name)
        if idx + 1 >= len(args):
            print("missing value for %s" % name)
            sys.exit(2)
        return cast(args[idx + 1])

    odb_p = opt("--odb")
    h = opt("--h", cast=float)
    w = opt("--w", cast=float)
    if not odb_p or h is None or w is None:
        print("usage: abaqus python sim/p2_extract_csv.py --odb <job>.odb --h <mm> --w <mm> [--t <mm>] [--out <csv>] [--porosity p --type t --source id] [--history-csv <csv>]")
        sys.exit(2)
    t = opt("--t", default=w, cast=float)
    out_p = opt("--out", default="sim_result.csv")
    meta = {"porosity": opt("--porosity"), "type": opt("--type"), "source": opt("--source")}
    extract_curve(odb_p, h, w, t, out_p, meta=meta, history_csv=opt("--history-csv"))


if __name__ == "__main__":
    main()
