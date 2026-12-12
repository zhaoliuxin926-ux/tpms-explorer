# -*- coding: utf-8 -*-
"""sim/p2_* 离线单测：纯标准库（unittest / tempfile / hashlib / pathlib / subprocess），零 ABAQUS、零 odbAccess、零第三方依赖。

被测对象 = p2_static_setup.py（前处理组装器）/ p2_energy_audit.py（Explicit 能量审计）/ p2_force_balance.py（顶底反力平衡）。
odbAccess 只在 read_energies() / frame_reactions() 函数体内惰性导入——本文件不调用这两个函数（能量门以桩能量史
顶替 read_energies），每个用例结束后断言 sys.modules 里没有 odbAccess。

用例分组：
  A. p2_static_setup：最小合成 C3D10 网格驱动 assemble()——缺省路径确定性与 Z2 前 golden sha256、
     Explicit+畸变控制两件套、--strain-tag 防互覆、--out 显式路径；CLI 互斥守卫与新开关接线
  B. p2_energy_audit：合成 .sta → read_sta_mass()；桩能量史 → 真实 audit() 的 ALLDC/ALLIE 三级门与窗口统计
  C. p2_force_balance：合成顶/底反力帧 → 真实 audit() 的比值门 / 惯性滞后门 PASS/WARN/FAIL 边界
  D. 三个脚本的 CLI usage 退出码 + py_compile 语法自检

运行（仓库根）：
  python -m unittest -v sim/test_p2_offline.py
  python sim/test_p2_offline.py                     # 直接运行（任意工作目录均可）
  加 -B 可连测试模块自身的字节码缓存也不落盘（被测脚本的缓存已由 dont_write_bytecode 关闭）。
临时文件全部落 tempfile.TemporaryDirectory()，跑完零残留。

口径说明：
  - 合成 .sta 按 read_sta_mass() 自身的解析契约构造（行首=整数增量号、≥9 列、第 2 列=步时间、末列=PERCENT CHNG MASS）。
    宿舍机无真 .sta 样本，真实列义未经实算校准——若真表前两列是 STEP 号 / 增量号，tok[1] 取到的就不是步时间。
  - golden sha256 取自 2026-12-12 Z2 改动前的 p2_static_setup.py（缺省开关全关时文件名与 deck 逐字节兼容）。
    deck 文本先做 CRLF→LF 归一再哈希：Path.write_text 在 Windows 写 CRLF、类 Unix 写 LF，内容本身逐字节相同。
"""
import hashlib
import io
import os
import py_compile
import re
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True          # 导入被测脚本不落 sim/__pycache__
SIM_DIR = Path(__file__).resolve().parent
if str(SIM_DIR) not in sys.path:
    sys.path.insert(0, str(SIM_DIR))

import p2_energy_audit
import p2_force_balance
import p2_static_setup

# T4 塑性段标定口径（p2_static_setup.py 文件头 docstring 的典型组合，不含 --distortion-control）
T4_KW = dict(plastic=True, nlgeom=True, contact=True, friction=0.3, explicit_ms=5.0, mass_dt=2e-7)
T4_FEATS = "NLGEOM+PLASTIC+CONTACT+MU0.3+EXPL5ms"

# Z2 改动前缺省路径 deck 的 golden：sha256(CRLF→LF 归一后的 deck 文本)。
# 缺省文件名与 deck 内容必须与历史版本逐字节一致（cae-daemon.mjs 调用链、历史 T4 标定再生 sha256 零漂移）。
# 有意改动 deck 格式时再同步更新：对 build(mesh, strain, **kw) 返回的 text.encode("utf-8") 求 sha256 即可。
GOLDEN_CASES = (
    ("LE 缺省", 0.02, dict()),
    ("Standard 组合", 0.30, dict(plastic=True, nlgeom=True, contact=True, contact_stab=True)),
    ("Explicit 无 DC", 0.45, dict(explicit_ms=2.0)),
    ("Explicit+DC（T4 口径）", 0.45, dict(distortion_control=True, **T4_KW)),
)
GOLDEN_SHA256 = {
    "LE 缺省": "ee112f011d189d90f57798fcf012e7d25fea8bd770096f5244dba27c003f73d4",
    "Standard 组合": "4ba58d612ac625efad884af5565f03c19a7393c2564b685e3fdc8d37c7fec76f",
    "Explicit 无 DC": "bb191b6b1c335349a97b55409ef7f16dbced578a4790c148072ada0ec5e6e3be",
    "Explicit+DC（T4 口径）": "ad6d3e8e02bce35d95bebe356b3d5a89d5a8ad596681dda447369ee50a47b1bb",
}


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def write_tetra10_mesh(path):
    """最小合成有效 C3D10 网格（meshio 裸网格口径：只有 *NODE/*ELEMENT，无单元集）。

    单个二阶四面体，Abaqus C3D10 节点序（1-4 角点，5-10 依次为棱 12/23/31/14/24/34 的中点）；
    高 12 mm（fit-batch 档位 12±1 内）、宽 8 mm、厚 4 mm：底面 z=0 节点 {1,2,3,5,6,7}，顶面 z=12 仅角点 4。
    """
    xyz = [(0.0, 0.0, 0.0), (8.0, 0.0, 0.0), (0.0, 4.0, 0.0), (0.0, 0.0, 12.0),
           (4.0, 0.0, 0.0), (4.0, 2.0, 0.0), (0.0, 2.0, 0.0), (0.0, 0.0, 6.0), (4.0, 0.0, 6.0), (0.0, 2.0, 6.0)]
    lines = ["*NODE"] + ["%d, %s" % (i, ", ".join("%.1f" % c for c in p)) for i, p in enumerate(xyz, 1)]
    lines += ["*ELEMENT, TYPE=C3D10, ELSET=Eall", "1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10"]
    path.write_bytes(("\n".join(lines) + "\n").encode("utf-8"))
    return path


def build(mesh, strain=0.02, **kw):
    """静默调用 assemble()（E / nu 走缺省 2000 / 0.3，可用关键字覆盖）。

    -> (输出 Path, deck 原始字节, CRLF→LF 归一文本, 控制台输出)
    """
    buf = io.StringIO()
    with redirect_stdout(buf):
        out = p2_static_setup.assemble(mesh, strain, kw.pop("E", 2000.0), kw.pop("nu", 0.3), **kw)
    raw = out.read_bytes()
    return out, raw, raw.replace(b"\r\n", b"\n").decode("utf-8"), buf.getvalue()


def run_py(script, *args, cwd=None):
    """子进程运行 sim/ 下的脚本；UTF-8 收发（Windows 管道下中文报错不依赖本地编码）。"""
    env = dict(os.environ, PYTHONIOENCODING="utf-8", COLUMNS="200")
    cmd = [sys.executable or "python", str(SIM_DIR / script)] + [str(a) for a in args]
    return subprocess.run(cmd, cwd=str(cwd) if cwd else None, env=env,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8", timeout=180)


class OfflineCase(unittest.TestCase):
    """公共夹具：每个用例后断言全程未出现 odbAccess 模块（零 ABAQUS 约束）。"""

    def tearDown(self):
        self.assertNotIn("odbAccess", sys.modules)


# ───────────────────────────── A. p2_static_setup ─────────────────────────────


class TestStaticSetupAssemble(OfflineCase):

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="p2offline_")
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name)
        self.mesh = write_tetra10_mesh(self.tmp / "tiny.inp")

    def test_default_le_deck_is_deterministic(self):
        """纯 LE 缺省路径：重复调用两次 sha256 逐位一致；含 ESOLID / NSET_BOTTOM / NSET_TOP。"""
        out1, raw1, text, console1 = build(self.mesh)
        out2, raw2, _, console2 = build(self.mesh)
        self.assertEqual(out1.name, "tiny_LE_static.inp")
        self.assertEqual(out2, out1)
        self.assertEqual(sha256(raw1), sha256(raw2))
        self.assertEqual(console1, console2)
        for needle in (
                "*HEADING\nTPMS Static compression (H=12.0000 W=8.0000 T=4.0000 mm, E=2000.0 MPa, nu=0.3)\n",
                "\n*ELEMENT, TYPE=C3D10, ELSET=Eall\n",                      # Standard 保留 C3D10
                "*ELSET, ELSET=ESOLID, GENERATE\n1, 1, 1\n",
                "*NSET, NSET=NSET_BOTTOM\n1, 2, 3, 5, 6, 7\n",
                "*NSET, NSET=NSET_TOP\n4\n",
                "*SOLID SECTION, ELSET=ESOLID, MATERIAL=TPMS_MAT\n",
                "*STEP, NAME=COMPRESSION, NLGEOM=NO, INC=1000\n*STATIC\n0.05, 1.0, 1e-5, 0.05\n",
                "NSET_BOTTOM, 1, 3, 0.0\nNSET_TOP, 3, 3, -0.240000\n",
        ):
            self.assertIn(needle, text)
        self.assertEqual(console1, "[setup] tiny_LE_static.inp[LE]: nodes=10 elems=1(ESOLID 1..1) bot=6 top=1 "
                                   "disp=-0.2400mm H=12.0000 W=8.0000 T=4.0000 A0=32.00mm2 [档位OK]\n")

    def test_default_decks_match_pre_z2_golden(self):
        """缺省开关全关：deck 内容与 Z2 改动前版本逐字节一致（golden sha256，CRLF→LF 归一后）。"""
        for label, strain, kw in GOLDEN_CASES:
            with self.subTest(case=label):
                text = build(self.mesh, strain, **kw)[2]
                self.assertEqual(sha256(text.encode("utf-8")), GOLDEN_SHA256[label])

    def test_explicit_distortion_control_deck(self):
        """Explicit + 畸变控制：C3D10→C3D10M、SECTION CONTROLS=SCDIST、CONTROLS=SCDIST、能量输出含 ALLDC。"""
        out, _, text, console = build(self.mesh, 0.45, distortion_control=True, **T4_KW)
        self.assertEqual(out.name, "tiny_%s+DC_static.inp" % T4_FEATS)
        self.assertIn("\n*ELEMENT, TYPE=C3D10M, ELSET=Eall\n", text)
        self.assertIsNone(re.search(r"TYPE=C3D10(?!M)", text))
        self.assertIn("*SECTION CONTROLS, NAME=SCDIST, DISTORTION CONTROL=YES\n1.0,\n", text)
        self.assertIn("*SOLID SECTION, ELSET=ESOLID, MATERIAL=TPMS_MAT, CONTROLS=SCDIST\n", text)
        self.assertIn("*ENERGY OUTPUT\nALLKE, ALLIE, ALLPW, ALLCW, ALLAE, ALLVD, ALLFD, ETOTAL, ALLDC\n", text)
        self.assertIn("*STEP, NAME=COMPRESSION\n*DYNAMIC, EXPLICIT\n", text)
        self.assertIn("*VARIABLE MASS SCALING, DT=2.0e-07, TYPE=BELOW MIN, FREQUENCY=10\n", text)
        self.assertIn("NSET_TOP, 3, 3, -5.400000\n", text)
        self.assertIn("[%s+DC]" % T4_FEATS, console)

    def test_explicit_without_distortion_control(self):
        """非 DC 的 Explicit 路径：仍换 C3D10M，但不含 SCDIST 与 ALLDC（能量行存在，断言非空转）。"""
        out, _, text, _ = build(self.mesh, 0.45, **T4_KW)
        self.assertEqual(out.name, "tiny_%s_static.inp" % T4_FEATS)
        self.assertIn("\n*ELEMENT, TYPE=C3D10M, ELSET=Eall\n", text)
        self.assertIn("*SOLID SECTION, ELSET=ESOLID, MATERIAL=TPMS_MAT\n", text)
        self.assertIn("*ENERGY OUTPUT\nALLKE, ALLIE, ALLPW, ALLCW, ALLAE, ALLVD, ALLFD, ETOTAL\n", text)
        self.assertNotIn("SECTION CONTROLS", text)
        self.assertNotIn("SCDIST", text)
        self.assertNotIn("ALLDC", text)

    def test_strain_tag_keeps_two_strains_apart(self):
        """--strain-tag：0.45 与 0.60 两份 Explicit+DC deck 文件名不同（+s45 / +s60），同目录并存、先写的逐字节不动。"""
        a, raw_a, text_a, console_a = build(self.mesh, 0.45, strain_tag=True, distortion_control=True, **T4_KW)
        b, raw_b, text_b, console_b = build(self.mesh, 0.60, strain_tag=True, distortion_control=True, **T4_KW)
        self.assertEqual(a.name, "tiny_%s+DC+s45_static.inp" % T4_FEATS)
        self.assertEqual(b.name, "tiny_%s+DC+s60_static.inp" % T4_FEATS)
        self.assertNotEqual(a, b)
        self.assertEqual(console_a.split(":")[0], "[setup] tiny_%s+DC+s45_static.inp[%s+DC+s45]" % (T4_FEATS, T4_FEATS))
        self.assertEqual(console_b.split(":")[0], "[setup] tiny_%s+DC+s60_static.inp[%s+DC+s60]" % (T4_FEATS, T4_FEATS))
        # 绝不互覆：两份都在，先写的 0.45 deck 在第二次调用后逐字节未变
        self.assertTrue(a.exists() and b.exists())
        self.assertEqual(a.read_bytes(), raw_a)
        self.assertEqual(b.read_bytes(), raw_b)
        self.assertIn("NSET_TOP, 3, 3, -5.400000\n", text_a)
        self.assertIn("NSET_TOP, 3, 3, -7.200000\n", text_b)
        # 两份 deck 仅加载位移一行不同（标题 / 材料 / 步定义全同）；标签只进文件名，deck 字节与不带标签时一致
        diff = [x for x, y in zip(text_a.splitlines(), text_b.splitlines()) if x != y]
        self.assertEqual(diff, ["NSET_TOP, 3, 3, -5.400000"])
        self.assertEqual(len(text_a.splitlines()), len(text_b.splitlines()))
        self.assertEqual(raw_a, build(self.mesh, 0.45, distortion_control=True, **T4_KW)[1])

    def test_strain_tag_text_format(self):
        """应变片段格式：|strain|×100 的 %g，小数点写作 p；符号不进名（deck 只用 abs(strain)，正负同内容）。"""
        for strain, tag in ((0.45, "s45"), (0.60, "s60"), (0.025, "s2p5"), (0.02, "s2"), (0.005, "s0p5"),
                            (0.225, "s22p5"), (0.29, "s29"), (0.07, "s7"), (0.0, "s0"), (-0.45, "s45")):
            with self.subTest(strain=strain):
                self.assertEqual(p2_static_setup.strain_tag_text(strain), tag)
        for strain, name in ((0.45, "tiny_LE+s45_static.inp"), (0.60, "tiny_LE+s60_static.inp"),
                             (0.025, "tiny_LE+s2p5_static.inp")):
            with self.subTest(strain=strain):
                self.assertEqual(build(self.mesh, strain, strain_tag=True)[0].name, name)

    def test_without_strain_tag_keeps_historical_names(self):
        """不加 --strain-tag：文件名与历史格式逐字一致（feats 串各档）；--strain 不进缺省名。"""
        cases = (
            (dict(), "tiny_LE_static.inp"),
            (dict(nlgeom=True), "tiny_NLGEOM_static.inp"),
            (dict(plastic=True, nlgeom=True, contact=True, contact_stab=True), "tiny_NLGEOM+PLASTIC+CONTACT_static.inp"),
            (dict(contact=True, friction=0.3), "tiny_CONTACT+MU0.3_static.inp"),
            (dict(explicit_ms=2.0), "tiny_EXPL2ms_static.inp"),
            (dict(explicit_ms=5.0, mass_dt=2e-7), "tiny_EXPL5ms_static.inp"),
            (dict(explicit_ms=5.0, distortion_control=True), "tiny_EXPL5ms+DC_static.inp"),
            (dict(distortion_control=True, **T4_KW), "tiny_%s+DC_static.inp" % T4_FEATS),
        )
        for kw, name in cases:
            with self.subTest(name=name):
                self.assertEqual(build(self.mesh, 0.45, **kw)[0].name, name)
        # 缺省名不含应变 = 兼容红线保留的现状（bugs.md 2026-12-04）：仅应变不同的两份 deck 同名，防互覆须显式开 --strain-tag
        self.assertEqual(build(self.mesh, 0.45, **T4_KW)[0], build(self.mesh, 0.60, **T4_KW)[0])

    def test_out_explicit_path(self):
        """--out：显式路径生效且同目录不再生成缺省名 deck；str 传入亦可；指定后 --strain-tag 不改文件名。"""
        target = self.tmp / "decks" / "run_b_s60.inp"
        target.parent.mkdir()
        out, raw, text, console = build(self.mesh, 0.60, out=target, strain_tag=True)
        self.assertEqual(out, target)
        self.assertEqual(target.read_bytes(), raw)
        self.assertIn("NSET_TOP, 3, 3, -7.200000\n", text)
        self.assertIn("[setup] run_b_s60.inp[LE+s60]:", console)
        out2, _, _, _ = build(self.mesh, 0.45, out=str(target))
        self.assertEqual(out2, target)                      # 同一显式路径 = 调用方自管覆盖
        self.assertIn("NSET_TOP, 3, 3, -5.400000\n",
                      target.read_bytes().replace(b"\r\n", b"\n").decode("utf-8"))
        self.assertEqual(list(self.tmp.rglob("*_static.inp")), [])
        self.assertEqual(self.mesh.read_bytes(), write_tetra10_mesh(self.tmp / "again.inp").read_bytes())


class TestStaticSetupCli(OfflineCase):

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="p2offline_")
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name)
        self.mesh = write_tetra10_mesh(self.tmp / "tiny.inp")

    def test_distortion_control_requires_explicit(self):
        """CLI 互斥守卫：--distortion-control 不带 --explicit 必须非 0 退出并报明确错误，且不产出 deck。"""
        proc = run_py("p2_static_setup.py", self.mesh, "--distortion-control", cwd=self.tmp)
        self.assertEqual(proc.returncode, 2)
        self.assertIn("--distortion-control", proc.stderr)
        self.assertIn("--explicit", proc.stderr)
        self.assertIn("须配合", proc.stderr)
        self.assertEqual(proc.stdout, "")
        self.assertEqual(list(self.tmp.glob("*_static.inp")), [])

    def test_cli_wires_strain_tag_and_out(self):
        """CLI 开关接线：--strain-tag 进文件名；--out 指定路径；不带新开关时沿用历史缺省名。"""
        proc = run_py("p2_static_setup.py", self.mesh, "--strain", "0.45", "--explicit", "5.0",
                      "--mass-dt", "2e-7", "--distortion-control", "--strain-tag", cwd=self.tmp)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(proc.stderr, "")
        self.assertTrue((self.tmp / "tiny_EXPL5ms+DC+s45_static.inp").exists())
        self.assertTrue(proc.stdout.startswith("[setup] tiny_EXPL5ms+DC+s45_static.inp[EXPL5ms+DC+s45]: "), proc.stdout)

        target = self.tmp / "elsewhere" / "by_out.inp"
        target.parent.mkdir()
        proc = run_py("p2_static_setup.py", self.mesh, "--strain", "0.60", "--explicit", "5.0",
                      "--strain-tag", "--out", target, cwd=self.tmp)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("NSET_TOP, 3, 3, -7.200000\n", target.read_bytes().replace(b"\r\n", b"\n").decode("utf-8"))
        self.assertFalse((self.tmp / "tiny_EXPL5ms+s60_static.inp").exists())

        proc = run_py("p2_static_setup.py", self.mesh, cwd=self.tmp)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertTrue((self.tmp / "tiny_LE_static.inp").exists())
        self.assertTrue(proc.stdout.startswith("[setup] tiny_LE_static.inp[LE]: "), proc.stdout)

    def test_cli_help_lists_new_options(self):
        proc = run_py("p2_static_setup.py", "--help")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("--strain-tag", proc.stdout)
        self.assertIn("--out PATH", proc.stdout)


# ───────────────────────────── B. p2_energy_audit ─────────────────────────────

# 合成 .sta 的数据行按 read_sta_mass() 的解析契约：(增量号, 步时间文本, PERCENT CHNG MASS 文本)。
STA_HEADER = [
    "                ABAQUS/EXPLICIT STATUS FILE",
    "",
    "  999   9.9000E+03   1   54321    0      0.00   1.0000E-06   1.0000E-06   1.0000E-06   999.99",  # 表前同形行：不得入表
    "  SOLUTION TIME        INCREMENT    TOTAL TIME AT START OF INCREMENT",
    "      0.0000E+00            0        0.0000E+00",
    "",
    "                PERCENT",                  # 跨行表头：PERCENT 与 CHNG MASS 分在两行
    "                CHNG MASS",
    "   INC   STEP-TIME   ATT   DOF   IF   RESID   INC-OF-TIME   TOTAL-TIME   KIN-ENERGY   PERCENT CHNG MASS",
]
STA_ROWS = [(1, "0.0000E+00", "0.00"), (100, "5.0000E-04", "61.20"), (250, "2.5000E-03", "66.50"),
            (400, "4.0000E-03", "-6.54"), (500, "5.0000E-03", "70.10")]
# 增量号 → 紧随其后的非数据行：status 文件与表交错输出的两类行（代码注释登记）、***WARNING 块、短行、畸形行
STA_NOISE = {
    1: ["  Output Field Frame Number    0  at  0.000000E+00",
        "  Restart Number               0  at  0.000000E+00"],
    100: ["",
          "  ***WARNING: excessive distortion of a single element limits the time increment",
          "        1234    5.678E+02    1.234E-03    0.000E+00    0.000E+00    0.000E+00    1.000E+00    9.870E+01",
          ""],
    250: ["  12 ATTEMPT 2", "  7 not-a-number 1 2 3 4 5 6 7 8"],
    400: ["  Output Field Frame Number  201  at  4.000000E-03"],
}


def write_sta(path, rows, with_header=True):
    """按解析契约写合成 .sta（纯 ASCII、LF）：rows=[(增量号, 步时间, PERCENT CHNG MASS)]。"""
    lines = list(STA_HEADER) if with_header else []
    for inc, t, mass in rows:
        lines.append("  %-7d %-11s 1   54321    0      0.00   1.0000E-06   1.0000E-06   1.0000E-06   1.0000E-03   %s"
                     % (inc, t, mass))
        lines.extend(STA_NOISE.get(inc, []))
    path.write_bytes(("\n".join(lines) + "\n").encode("ascii"))
    return path


EPS_MAX, T_S, N_PTS = 0.45, 5e-3, 2001


def run_energy_audit(dc_pct=None, ke_pct=1.0, pw_pct=0.5, sta=None):
    """以桩能量史驱动真实 audit()：read_energies 被就地顶替，odbAccess 永不导入。

    时间轴 = T=5ms 上均匀 2001 点；ALLIE 恒 100（门限比值无浮点毛刺），ALLKE / ALLPW / ALLDC 按 IE 的百分比给定。
    """
    times = [T_S * i / (N_PTS - 1) for i in range(N_PTS)]
    series = {"ALLIE": [(t, 100.0) for t in times],
              "ALLKE": [(t, ke_pct) for t in times],
              "ALLPW": [(t, pw_pct) for t in times],
              "ETOTAL": [(t, -5.0) for t in times]}
    if dc_pct is not None:
        series["ALLDC"] = [(t, dc_pct) for t in times]
    with mock.patch.object(p2_energy_audit, "read_energies", return_value=(series, 201)):
        return p2_energy_audit.audit("stub_job.odb", EPS_MAX, T_S, sta)


class TestEnergyAudit(OfflineCase):

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="p2offline_")
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name)

    def test_read_sta_mass_parses_wrapped_header_and_skips_noise(self):
        """跨行表头 + 中间插入行 / 警告块：数据行按文件序解析为 (步时间, |PERCENT CHNG MASS|)，其余行全部跳过。"""
        rows = p2_energy_audit.read_sta_mass(write_sta(self.tmp / "job.sta", STA_ROWS))
        self.assertEqual(rows, [(0.0, 0.0), (5e-4, 61.2), (2.5e-3, 66.5), (4e-3, 6.54), (5e-3, 70.1)])

    def test_read_sta_mass_without_mass_table(self):
        """无 PERCENT CHNG MASS 表头的 .sta → []（同形数据行也不得入表）。"""
        sta = write_sta(self.tmp / "std.sta", STA_ROWS, with_header=False)
        self.assertEqual(p2_energy_audit.read_sta_mass(sta), [])

    def test_windows_and_run_summary(self):
        """T=5ms、eps_max=0.45、均匀 2001 点：三应变窗点数 123 / 140 / 545（窗界 lo < eps <= hi，独立手算值）。"""
        res = run_energy_audit()
        self.assertEqual((res["job"], res["strain_max"], res["n_history_points"], res["n_field_frames"]),
                         ("stub_job", EPS_MAX, N_PTS, 201))
        self.assertAlmostEqual(res["strain_reached"], EPS_MAX, places=12)
        self.assertEqual({k: v["n"] for k, v in res["windows"].items()}, {"elastic": 123, "yield": 140, "plateau": 545})
        self.assertAlmostEqual(res["windows"]["plateau"]["ke_ie_max_pct"], 1.0, places=12)
        self.assertEqual(res["etotal_drift_pct_of_ie_peak"], 0.0)
        self.assertIsNone(res["percent_change_mass_max"])
        self.assertTrue(res["quasi_static_certified"])

    def test_dc_gate_thresholds(self):
        """ALLDC/ALLIE 三级门：<= 2% PASS / 2–5% WARN / > 5% FAIL（两个门限都含在下档）。"""
        for dc_pct, gate in ((0.0, "PASS"), (2.0, "PASS"), (2.0001, "WARN"), (5.0, "WARN"), (5.0001, "FAIL")):
            with self.subTest(dc_pct=dc_pct):
                res = run_energy_audit(dc_pct=dc_pct)
                self.assertEqual(res["dc_gate"], gate)
                self.assertAlmostEqual(res["dc_ie_max_pct"], dc_pct, places=9)
                self.assertAlmostEqual(res["windows"]["plateau"]["dc_ie_max_pct"], dc_pct, places=9)

    def test_dc_gate_absent_without_alldc_history(self):
        """非 DC deck（无 ALLDC 历史）→ dc_gate=None，且不阻断认证。"""
        res = run_energy_audit()
        self.assertIsNone(res["dc_gate"])
        self.assertIsNone(res["dc_ie_max_pct"])
        for w in res["windows"].values():
            self.assertIsNone(w["dc_ie_max_pct"])
        self.assertTrue(res["quasi_static_certified"])

    def test_dc_fail_blocks_certification_but_warn_does_not(self):
        self.assertFalse(run_energy_audit(dc_pct=5.0001)["quasi_static_certified"])
        self.assertTrue(run_energy_audit(dc_pct=5.0)["quasi_static_certified"])

    def test_ke_and_pw_gates(self):
        """plateau 主判据：ALLKE/ALLIE 须 < 10%、ALLPW/ALLIE 须 < 1%（门限上不取等）。"""
        self.assertFalse(run_energy_audit(ke_pct=10.0)["quasi_static_certified"])
        self.assertTrue(run_energy_audit(ke_pct=9.9999)["quasi_static_certified"])
        self.assertFalse(run_energy_audit(pw_pct=1.0)["quasi_static_certified"])
        self.assertTrue(run_energy_audit(pw_pct=0.9999)["quasi_static_certified"])

    def test_mass_change_taken_at_window_end(self):
        """各应变窗 mass@end = 步时间 <= 该窗上界时刻的最后一行 .sta。

        窗上界时刻（独立手算的 smooth-step 反解）：elastic 0.1405·T、yield 0.2109·T、plateau 0.7429·T。
        """
        sta = write_sta(self.tmp / "job.sta", [(1, "5.000000E-04", "61.0"), (2, "7.500000E-04", "62.0"),
                                               (3, "2.500000E-03", "66.0"), (4, "4.950000E-03", "70.0")])
        res = run_energy_audit(sta=sta)
        self.assertEqual({k: v["mass_change_at_end_pct"] for k, v in res["windows"].items()},
                         {"elastic": 61.0, "yield": 62.0, "plateau": 66.0})
        self.assertEqual(res["percent_change_mass_initial"], 61.0)
        self.assertEqual(res["percent_change_mass_max"], 70.0)

    def test_missing_history_output_raises(self):
        with mock.patch.object(p2_energy_audit, "read_energies", return_value=({"ALLIE": [(0.0, 1.0)]}, 1)):
            with self.assertRaises(KeyError) as cm:
                p2_energy_audit.audit("x.odb", EPS_MAX, T_S)
        self.assertIn("ALLKE", str(cm.exception))

    def test_smooth_step_and_time_for_strain(self):
        """smooth_step 端点 / 中点 / 截断，time_for_strain 为其反解（eps=½·eps_max 落在 T/2）。"""
        s = p2_energy_audit.smooth_step
        self.assertEqual((s(0.0), s(0.5), s(1.0), s(-1.0), s(2.0)), (0.0, 0.5, 1.0, 0.0, 1.0))
        grid = [s(i / 100.0) for i in range(101)]
        self.assertEqual(grid, sorted(grid))
        self.assertAlmostEqual(p2_energy_audit.time_for_strain(0.225, EPS_MAX, T_S), T_S / 2, delta=T_S * 1e-12)
        for eps in (0.002, 0.01, 0.03, 0.20, 0.225, 0.40, EPS_MAX):
            with self.subTest(eps=eps):
                t = p2_energy_audit.time_for_strain(eps, EPS_MAX, T_S)
                self.assertAlmostEqual(EPS_MAX * s(t / T_S), eps, delta=1e-9)

    def test_cli_usage_exit_code(self):
        proc = run_py("p2_energy_audit.py")
        self.assertEqual(proc.returncode, 2)
        self.assertTrue(proc.stdout.startswith("usage: abaqus python sim/p2_energy_audit.py --odb"), proc.stdout)


# ──────────────────────────── C. p2_force_balance ────────────────────────────

H_MM = 10.0
EPS_GRID = (0.0, 0.04, 0.06, 0.10, 0.15, 0.20, 0.30, 0.40, 0.50)


def balance(f_top, f_bot=lambda e: 100.0):
    """合成 FIELD 帧 → 真实 audit()。f_top / f_bot 为 eps → 反力(N，压缩为正)；帧首列 = 顶面平均位移。"""
    rows = [(e * H_MM, f_top(e), f_bot(e)) for e in EPS_GRID]
    return p2_force_balance.audit(rows, H_MM, "stub_job")


def lagging(lag, at):
    """除 at 处顶反力偏低 lag·峰值 外，全程顶底各 100 N。"""
    return lambda e: 100.0 - 100.0 * lag if abs(e - at) < 1e-9 else 100.0


class TestForceBalance(OfflineCase):

    def test_balanced_reactions_pass(self):
        res, eps, ft, fb, lag = balance(lambda e: 100.0)
        self.assertEqual((res["ratio_verdict"], res["lag_verdict"], res["overall"]), ("PASS", "PASS", "PASS"))
        self.assertEqual(res["lag_max_pct"], 0.0)
        self.assertEqual((res["job"], res["eps_end"], res["frames"]), ("stub_job", 0.5, len(EPS_GRID)))
        # eps=0.10 不入平台窗（下界开区间）、0.50 入；尾窗 = (0.40, 0.50]
        self.assertEqual({k: v["n"] for k, v in res["windows"].items()}, {"plateau_10_50": 5, "tail_10": 1})
        self.assertEqual((len(eps), len(ft), len(fb), len(lag)), (len(EPS_GRID),) * 4)

    def test_lag_gate_thresholds(self):
        """惯性滞后门 |Ft−Fb|/峰值：恰好 5% → WARN（严格 <5% 才 PASS）；恰好 10% → FAIL（严格 <10% 才 WARN）。"""
        for lag, verdict in ((0.049999, "PASS"), (0.05, "WARN"), (0.099999, "WARN"), (0.10, "FAIL"), (0.100001, "FAIL")):
            with self.subTest(lag=lag):
                res = balance(lagging(lag, 0.20))[0]
                self.assertEqual((res["lag_verdict"], res["overall"]), (verdict, verdict))
                self.assertEqual(res["ratio_verdict"], "PASS")
                self.assertAlmostEqual(res["lag_max_pct"], 100.0 * lag, places=6)
                self.assertEqual(res["lag_max_at_eps"], 0.20)

    def test_ratio_gate_thresholds(self):
        """顶/底反力比值门：各窗均值须落在 [0.95, 1.05]（含端点）；比值 FAIL 则 overall FAIL。"""
        for ratio, verdict in ((0.95, "PASS"), (1.05, "PASS"), (0.9499, "FAIL"), (1.0501, "FAIL")):
            with self.subTest(ratio=ratio):
                res = balance(lambda e: 100.0 * ratio)[0]
                self.assertEqual(res["ratio_verdict"], verdict)
                for w in res["windows"].values():
                    self.assertAlmostEqual(w["ratio_mean"], ratio, places=9)
                self.assertEqual(res["overall"], "FAIL" if verdict == "FAIL" else res["lag_verdict"])

    def test_overall_verdict_composition(self):
        """overall：两门 PASS → PASS；比值 PASS + 滞后 WARN → WARN；任一 FAIL → FAIL。"""
        cases = ((lambda e: 100.0, ("PASS", "PASS", "PASS")),
                 (lagging(0.05, 0.20), ("PASS", "WARN", "WARN")),
                 (lagging(0.10, 0.20), ("PASS", "FAIL", "FAIL")),
                 (lambda e: 105.01, ("FAIL", "PASS", "FAIL")))
        for f_top, expected in cases:
            with self.subTest(expected=expected):
                res = balance(f_top)[0]
                self.assertEqual((res["ratio_verdict"], res["lag_verdict"], res["overall"]), expected)

    def test_frames_up_to_five_percent_strain_do_not_drive_lag_verdict(self):
        """现有口径：lag 判决只取 eps > 5% 的帧——5% 以内的大滞后不改变判决，但仍计入 lag_max_pct。"""
        res = balance(lagging(0.33, 0.04))[0]
        self.assertEqual((res["lag_verdict"], res["overall"]), ("PASS", "PASS"))
        self.assertAlmostEqual(res["lag_max_pct"], 33.0, places=9)

    def test_zero_force_frames_are_excluded_from_ratio(self):
        """|Fb| <= 1e-3·峰值的帧不进比值窗（不除零、不拉偏均值）。"""
        zero = lambda e: 0.0 if abs(e - 0.15) < 1e-9 else 100.0     # noqa: E731
        res = balance(zero, zero)[0]
        self.assertEqual(res["windows"]["plateau_10_50"]["n"], 4)
        self.assertEqual(res["ratio_verdict"], "PASS")

    def test_no_frame_above_five_percent_strain_raises(self):
        """现有行为：全程 eps <= 5% 时无帧可判，max() 抛 ValueError 而非给出判决。"""
        with self.assertRaises(ValueError):
            p2_force_balance.audit([(0.0, 100.0, 100.0), (0.2, 100.0, 99.0), (0.5, 100.0, 100.0)], H_MM, "j")

    def test_cli_usage_exit_code(self):
        proc = run_py("p2_force_balance.py")
        self.assertEqual(proc.returncode, 2)
        self.assertTrue(proc.stdout.startswith("usage: abaqus python sim/p2_force_balance.py --odb"), proc.stdout)


# ─────────────────── D. 零 ABAQUS 约束与语法自检 ───────────────────


class TestOfflineContract(OfflineCase):

    def test_odb_access_never_imported(self):
        self.assertNotIn("odbAccess", sys.modules)

    def test_modules_compile(self):
        """py_compile 三个脚本与本文件；.pyc 产物落临时目录，不写 sim/__pycache__。"""
        with tempfile.TemporaryDirectory(prefix="p2offline_") as tmp:
            for name in ("p2_static_setup.py", "p2_energy_audit.py", "p2_force_balance.py", "test_p2_offline.py"):
                with self.subTest(module=name):
                    py_compile.compile(str(SIM_DIR / name), cfile=os.path.join(tmp, name + "c"), doraise=True)


if __name__ == "__main__":
    unittest.main(verbosity=2)
