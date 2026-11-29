# -*- coding: utf-8 -*-
"""COMSOL-side anchor-1 pipe: R=pi, L=2pi, body force rho*G=0.81 N/m^3, both ends outlet p=0.
Analytic: tau=rho*G*R/2=1.2723 mPa; U_b=G*R^2/(8*nu)=1.0013 mm/s (prereg done)."""
import mph, jpype, json, os, time
from jpype import JArray, JString
def jsa(l): return JArray(JString)(l)
t0=time.time()
def log(s): print("[%6.1fs] %s" % (time.time()-t0, s), flush=True)
OUT = r"D:\GITHUB\tpms\sim\out\comsol_t4"
client = mph.start(cores=4)
model = client.create("anchor_pipe_comsol")
j = model.java
j.component().create("comp1", True)
comp = j.component("comp1")
g = comp.geom().create("geom1", 3)
g.lengthUnit("mm")
cyl = g.create("cyl1", "Cylinder")
cyl.set("r", "pi[mm]")
cyl.set("h", "2*pi[mm]")
cyl.set("axis", jsa(["1", "0", "0"]))
g.run()
log("cylinder built")
def box(tag, cond, **lim):
    s = comp.selection().create(tag, "Box")
    s.set("entitydim", jpype.JInt(2))
    s.set("condition", cond)
    for k, v in lim.items():
        s.set(k, "%s[mm]" % v)
    return s
L = 2*3.141592653589793
TOL = 0.05
box("sel_e0", "allvertices", xmin=-TOL, xmax=TOL)
box("sel_eL", "allvertices", xmin=L-TOL, xmax=L+TOL)
uni = comp.selection().create("uni_ends", "Union")
uni.set("entitydim", jpype.JInt(2))
uni.set("input", jsa(["sel_e0", "sel_eL"]))
cpl = comp.selection().create("cpl_wall", "Complement")
cpl.set("entitydim", jpype.JInt(2))
cpl.set("input", jsa(["uni_ends"]))
log("selections ok")
msh = comp.mesh().create("mesh1", "geom1")
tet = msh.create("ftet1", "FreeTet")
sz = tet.create("size", "Size")
sz.set("hauto", jpype.JInt(3))
msh.run()
log("mesh built")
j.param().set("mu_f", "0.001[Pa*s]", "nu=1 mm^2/s * rho")
j.param().set("rho_f", "1000[kg/m^3]", "density")
mat = comp.material().create("mat1", "Common")
mat.propertyGroup("def").set("density", "rho_f")
mat.propertyGroup("def").set("dynamicviscosity", "mu_f")
ph = comp.physics().create("spf", "LaminarFlow", "geom1")
vf = ph.create("vf1", "VolumeForce", 3)
vf.selection().all()
vf.set("F", jsa(["0.81[N/m^3]", "0[N/m^3]", "0[N/m^3]"]))
outa = ph.create("outa", "OutletBoundary", 2)
outa.selection().named("sel_e0")
outa.set("p0", "0[Pa]")
try:
    outa.set("SuppressBackflow", False)
    print("suppress backflow OFF e0")
except Exception as e:
    print("SuppressBackflow n/a: %s" % str(e)[:80])
outb = ph.create("outb", "OutletBoundary", 2)
outb.selection().named("sel_eL")
outb.set("p0", "0[Pa]")
try:
    outb.set("SuppressBackflow", False)
    print("suppress backflow OFF eL")
except Exception as e:
    print("SuppressBackflow n/a: %s" % str(e)[:80])
model.save(os.path.join(OUT, "anchor_pipe_stage.mph"))
st = j.study().create("std1")
st.create("stat", "Stationary")
log("solving...")
j.study("std1").run()
log("solved")
r = j.result()
def mknum(tag, kind, expr, sel, unit, selnum=None):
    n = r.numerical().create(tag, kind)
    n.set("data", "dset1")
    if sel:
        n.selection().named(sel)
    if selnum is not None:
        n.selection().set(jpype.JInt(selnum))
    n.set("expr", jsa([expr]))
    n.set("unit", jsa([unit]))
    n.setResult()
    return float(n.getReal()[0][0])
tx = "2*spf.mu*mean(d(u,x))*nx+spf.mu*(mean(d(u,y))+mean(d(v,x)))*ny+spf.mu*(mean(d(u,z))+mean(d(w,x)))*nz"
ty = "spf.mu*(mean(d(u,y))+mean(d(v,x)))*nx+2*spf.mu*mean(d(v,y))*ny+spf.mu*(mean(d(v,z))+mean(d(w,y)))*nz"
tz = "spf.mu*(mean(d(u,z))+mean(d(w,x)))*nx+spf.mu*(mean(d(v,z))+mean(d(w,y)))*ny+2*spf.mu*mean(d(w,z))*nz"
WSS = ("sqrt(("+tx+")^2+("+ty+")^2+("+tz+")^2-("+tx+"*nx+"+ty+"*ny+"+tz+"*nz)^2)")
wm = mknum("ap_wm", "AvSurface", WSS, "cpl_wall", "Pa")
wx = mknum("ap_wx", "MaxSurface", WSS, "cpl_wall", "Pa")
ub = mknum("ap_ub", "AvVolume", "u", None, "mm/s", selnum=1)
qin = mknum("ap_q", "IntSurface", "u", "sel_e0", "mm^3/s")
res = {"tau_mean_mPa": wm*1000, "tau_max_mPa": wx*1000, "U_b_mm_s": ub,
 "analytic_tau_mPa": 1.2723, "analytic_Ub_mm_s": 1.0013,
 "ratio_tau": wm*1000/1.2723, "ratio_Ub": ub/1.0013, "Q_in_mm3_s": qin}
print("RESULT:", json.dumps(res, indent=1))
S = json.load(open(os.path.join(OUT, "t4_summary.json"), encoding="utf-8"))
S["comsol_anchor_pipe"] = res
fh = open(os.path.join(OUT, "t4_summary.json"), "w", encoding="utf-8")
json.dump(S, fh, ensure_ascii=False, indent=1); fh.close()
model.save(os.path.join(OUT, "anchor_pipe_comsol.mph"))
log("done")
