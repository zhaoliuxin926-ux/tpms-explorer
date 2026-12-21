// delivery-check/zip.mjs —— Web 交付包（tpms-delivery/1.0，STORED ZIP）独立读回 + 验收编排。
// 不解压到磁盘：先只读文件尾部与中央目录，核对条目数/偏移/长度/名称与各成员预算，再逐成员读取
// （CRC32 分块流式计算；只有清单、设计文件和清单指定的 STL 进入内存）。范围：平台「导出交付包」
// 写出的包（export-controller.ts pkg 分支 + buildStoredZip）。压缩存储、端板、渐变、自定义公式等超出当前实现的
// 情形逐项标 unsupported，不替收件人下结论。
// 支持的尺寸口径（2026-12-21，工具 1.1.0）：立方体（总宽 L、包络 L³）；圆柱（直径与高度均为 L、包络 πL³/4、
// 截面圆核对）；外部 STL 容器（清单 container 段的原文件外形与体积——原文件不随包，只核对清单字段之间、
// 清单与 STL 独立积分之间的一致性）。容器段缺失或不全的包仍标 unsupported，不按周期推断。
import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { BudgetError, memberNameProblem, mk, sha16 } from './common.mjs';
import { GYROID_STRENGTH } from './report.mjs';
import { analyzeStl, stlStructuralChecks, STL_LIMITS } from './stl.mjs';

export const ZIP_LIMITS = Object.freeze({ maxBytes: 2 * 1024 ** 3, maxEntries: 64, maxCentralBytes: 16 * 2 ** 20, maxSmallMemberBytes: 4 * 2 ** 20 });
const SIZE_REL_TOL = 0.02;   // 立方体/圆柱：三轴跨度 ±2%·总宽
const POROSITY_WARN = 0.02;  // Web 包无显式目标容差：STL 孔隙率与设计目标相差 >2pp 仅提示
const CLAIM_WARN = 0.01;     // 清单 E*/Es 隐含孔隙率与 STL 实测相差 >1pp 提示
const CLAIM_FAIL = 0.02;     // >2pp 判不合格（标准真包实测差 <0.01pp）

const SIG_LOCAL = 0x04034b50, SIG_CENTRAL = 0x02014b50, SIG_EOCD = 0x06054b50, SIG_ZIP64_LOCATOR = 0x07064b50;
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
const fmt = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : String(v));
const num = (v) => typeof v === 'number' && Number.isFinite(v);

function fileSha16(file) {
  const h = createHash('sha256');
  const fd = openSync(file, 'r');
  const chunk = Buffer.allocUnsafe(1 << 20);
  try {
    for (let pos = 0; ; ) {
      const n = readSync(fd, chunk, 0, chunk.length, pos);
      if (!n) break;
      h.update(chunk.subarray(0, n));
      pos += n;
    }
  } finally { closeSync(fd); }
  return h.digest('hex').slice(0, 16);
}

/** 文件 [start,end) 区间的 CRC32（分块读，数据不整块留在内存） */
function crc32Range(fd, start, end) {
  let c = 0xffffffff;
  const chunk = Buffer.allocUnsafe(Math.min(1 << 22, Math.max(1, end - start)));
  for (let pos = start; pos < end; ) {
    const n = readSync(fd, chunk, 0, Math.min(chunk.length, end - pos), pos);
    if (!n) break;
    for (let i = 0; i < n; i++) c = CRC_TABLE[(c ^ chunk[i]) & 0xff] ^ (c >>> 8);
    pos += n;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * STORED ZIP 结构读回：结束记录 → 中央目录 → 本地文件头（数据区须自 0 起连续排布）→ 成员 CRC32。
 * 只返回成员元数据，不返回内容；内容用 readMember 按需读取（预算在分配前核对）。
 * @returns {{ problems: string[], unsupported: string[], notZip?: boolean,
 *   entries: Map<string, {name:string,method:number,crc32:number,size:number,dataStart:number,dataEnd:number,crcOk:boolean|null,crcActual?:number}> }}
 */
export function readStoredZip(file) {
  const problems = [], unsupported = [], entries = new Map();
  const out = { problems, unsupported, entries };
  const size = statSync(file).size;
  if (size > ZIP_LIMITS.maxBytes) throw new BudgetError(`ZIP ${size} 字节超过上限 ${ZIP_LIMITS.maxBytes}（2 GiB），未读入`);
  const fd = openSync(file, 'r');
  try {
    const word = Buffer.allocUnsafe(4);
    if (size < 22) {
      if (size >= 4) readSync(fd, word, 0, 4, 0);
      out.notZip = size < 4 || word.readUInt32LE(0) !== SIG_LOCAL;
      problems.push(`文件仅 ${size} 字节，不足 ZIP 结束记录（22 字节）`);
      return out;
    }
    const tail = Buffer.allocUnsafe(Math.min(size, 22 + 65535));
    readSync(fd, tail, 0, tail.length, size - tail.length);
    const tBase = size - tail.length;
    let eocd = -1;
    // 取“注释长度与文件尾部自洽”的最后一个结束记录；注释里偶然出现的签名不会被误认
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) !== SIG_EOCD) continue;
      if (tBase + i + 22 + tail.readUInt16LE(i + 20) === size) { eocd = tBase + i; break; }
    }
    if (eocd < 0) {
      readSync(fd, word, 0, 4, 0);
      out.notZip = word.readUInt32LE(0) !== SIG_LOCAL;
      problems.push(out.notZip ? '不是 ZIP 文件（既无本地文件头又无结束记录）' : '找不到 ZIP 结束记录（EOCD）——文件被截断');
      return out;
    }
    const E = tail.subarray(eocd - tBase);
    const disk = E.readUInt16LE(4), cdDisk = E.readUInt16LE(6), nDisk = E.readUInt16LE(8), nTotal = E.readUInt16LE(10);
    const cdSize = E.readUInt32LE(12), cdOff = E.readUInt32LE(16);
    if (disk !== 0 || cdDisk !== 0) unsupported.push('分卷 ZIP 不支持');
    if (nTotal === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) unsupported.push('ZIP64 扩展不支持');
    if (eocd >= 20) {
      const loc = Buffer.allocUnsafe(20);
      readSync(fd, loc, 0, 20, eocd - 20);
      if (loc.readUInt32LE(0) === SIG_ZIP64_LOCATOR) unsupported.push('ZIP64 扩展不支持');
    }
    if (nDisk !== nTotal) problems.push(`结束记录条目数不一致（本卷 ${nDisk} / 总 ${nTotal}）`);
    if (nTotal > ZIP_LIMITS.maxEntries) throw new BudgetError(`ZIP 条目数 ${nTotal} 超过上限 ${ZIP_LIMITS.maxEntries}`);
    if (cdOff + cdSize !== eocd) problems.push(`中央目录（偏移 ${cdOff}，长度 ${cdSize}）未紧接结束记录（偏移 ${eocd}）——存在未声明数据或记录被改写`);
    const central = [];
    if (cdOff + cdSize <= size) {
      if (cdSize > ZIP_LIMITS.maxCentralBytes) throw new BudgetError(`ZIP 中央目录 ${cdSize} 字节超过上限 ${ZIP_LIMITS.maxCentralBytes}`);
      const cd = Buffer.allocUnsafe(cdSize);
      readSync(fd, cd, 0, cdSize, cdOff);
      let pos = 0;
      while (pos < cdSize) {
        if (pos + 46 > cdSize) { problems.push('中央目录在条目中途截断'); break; }
        if (cd.readUInt32LE(pos) !== SIG_CENTRAL) { problems.push(`中央目录条目签名错误 @${cdOff + pos}`); break; }
        const nLen = cd.readUInt16LE(pos + 28), eLen = cd.readUInt16LE(pos + 30), cLen = cd.readUInt16LE(pos + 32);
        if (pos + 46 + nLen + eLen + cLen > cdSize) { problems.push('中央目录条目长度越界'); break; }
        central.push({
          name: cd.toString('utf8', pos + 46, pos + 46 + nLen), flags: cd.readUInt16LE(pos + 8), method: cd.readUInt16LE(pos + 10),
          crc: cd.readUInt32LE(pos + 16), cSize: cd.readUInt32LE(pos + 20), uSize: cd.readUInt32LE(pos + 24), lho: cd.readUInt32LE(pos + 42),
        });
        pos += 46 + nLen + eLen + cLen;
      }
    }
    if (central.length !== nTotal) problems.push(`中央目录条目数 ${central.length} ≠ 结束记录 ${nTotal}`);
    const names = new Set();
    let expect = 0;
    const lh = Buffer.allocUnsafe(30);
    for (const c of central) {
      const np = memberNameProblem(c.name);
      if (np) problems.push(`成员“${c.name}”被拒绝：${np}`);
      if (names.has(c.name)) problems.push(`重复条目“${c.name}”`);
      names.add(c.name);
      if (c.method !== 0) unsupported.push(`成员“${c.name}”压缩方式 ${c.method}（仅支持 STORED=0）`);
      if (c.flags & 0x08) unsupported.push(`成员“${c.name}”使用数据描述符（flag bit 3）`);
      if (c.cSize !== c.uSize) problems.push(`成员“${c.name}”压缩前后长度不一致`);
      if (c.lho !== expect) problems.push(`成员“${c.name}”本地头偏移 ${c.lho} ≠ 期望 ${expect}（存在未声明数据、重叠或顺序错乱）`);
      if (c.lho + 30 > cdOff) { problems.push(`成员“${c.name}”本地头越界`); continue; }
      readSync(fd, lh, 0, 30, c.lho);
      if (lh.readUInt32LE(0) !== SIG_LOCAL) { problems.push(`成员“${c.name}”本地文件头签名错误`); continue; }
      const ln = lh.readUInt16LE(26), le = lh.readUInt16LE(28);
      const dataStart = c.lho + 30 + ln + le;
      if (lh.readUInt16LE(8) !== c.method || lh.readUInt32LE(14) !== c.crc || lh.readUInt32LE(18) !== c.cSize || lh.readUInt32LE(22) !== c.uSize) {
        problems.push(`成员“${c.name}”本地文件头与中央目录不一致`);
      }
      const nameBuf = Buffer.allocUnsafe(ln);
      readSync(fd, nameBuf, 0, ln, c.lho + 30);
      if (nameBuf.toString('utf8') !== c.name) problems.push(`成员“${c.name}”本地文件头名称不一致（“${nameBuf.toString('utf8')}”）`);
      if (dataStart + c.uSize > cdOff) { problems.push(`成员“${c.name}”数据越界`); continue; }
      entries.set(c.name, { name: c.name, method: c.method, crc32: c.crc, size: c.uSize, dataStart, dataEnd: dataStart + c.uSize, crcOk: null });
      expect = dataStart + c.uSize;
    }
    if (central.length && expect !== cdOff) problems.push(`本地数据区结束于 ${expect}，中央目录起始于 ${cdOff}——之间存在未声明字节`);
    for (const e of entries.values()) {
      if (e.method !== 0) continue;
      const actual = crc32Range(fd, e.dataStart, e.dataEnd);
      e.crcOk = actual === e.crc32;
      if (!e.crcOk) e.crcActual = actual;
    }
    return out;
  } finally { closeSync(fd); }
}

/** 读取一个成员的数据区（须来自 readStoredZip 的 entries：边界已在目录阶段核对，预算在此处、分配之前核对） */
export function readMember(file, e, limit) {
  if (e.size > limit) throw new BudgetError(`ZIP 成员 ${e.name} ${e.size} 字节超过上限 ${limit}，未读取`);
  const buf = Buffer.allocUnsafe(e.size);
  const fd = openSync(file, 'r');
  try { readSync(fd, buf, 0, e.size, e.dataStart); } finally { closeSync(fd); }
  return buf;
}

// 杨氏模量比幂律常数的 FEA 标定族镜像（gibson-ashby.ts C1_MAP / GA_EXPONENT_MAP / NOMINAL_TO_MEASURED；
// check_delivery_test 逐项对源码钉死）。其余族为 C1·ρ̄²，C1 取清单自身的 metrics.C1（只能自洽核对）。
export const E_LAW_FEA = Object.freeze({
  gyroid: { C1: 0.9914, n: 2.2028, map: GYROID_STRENGTH.map },
  diamond: { C1: 0.7871, n: 2.0709, map: [1.04157, 1.06235] },
});
// 由清单声称的 E*/Es 反解其隐含的孔隙率；无法反解返回 null
function impliedPorosity(type, E, manifestC1) {
  const f = E_LAW_FEA[type];
  if (f) return 1 - Math.pow(Math.pow(E / f.C1, 1 / f.n) / f.map[0], 1 / f.map[1]);
  return num(manifestC1) && manifestC1 > 0 ? 1 - Math.sqrt(E / manifestC1) : null;
}

/** 读取 ZIP 内的交付包并验收 */
export function checkZip(zipReal) {
  const input = { kind: 'zip', path: zipReal, sha256_16: null };
  const checks = [];
  const facts = {};
  input.sha256_16 = fileSha16(zipReal);
  input.bytes = statSync(zipReal).size;
  const z = readStoredZip(zipReal);
  const brief = (list) => list.slice(0, 5).join('；') + (list.length > 5 ? `；另 ${list.length - 5} 项` : '');
  const MANIFEST_TITLE = '清单 manifest.json（tpms-delivery/1.0）';
  const DESIGN_TITLE = '设计文件 design.json（tpms-design/1.0）';
  const CLAIM_TITLE = '清单 modelProvenance.metrics.gibsonAshbyE 与几何一致（E*/Es 只取决于曲面族与孔隙率）';

  checks.push(mk('zip.structure', 'ZIP 结构（结束记录/中央目录/本地文件头/偏移/长度/名称/条目数）', z.problems.length ? (z.notZip ? 'unsupported' : 'fail') : 'pass', {
    measured: z.problems.length ? brief(z.problems) : `STORED ZIP，${z.entries.size} 个成员，${input.bytes} 字节`,
    reason: z.problems.length && !z.notZip ? 'ZIP 结构非法（截断/越界/重复/穿越/未声明数据）' : undefined,
    next: z.problems.length ? (z.notZip ? '仅支持平台导出的 tpms-delivery/1.0 STORED 交付包' : '重新导出交付包；不要手工压缩、追加或改写') : undefined,
  }));
  if (z.notZip || z.entries.size === 0) {
    checks.push(mk('zip.content', '交付包内容核对', 'unsupported', { reason: 'ZIP 结构无法读出成员，内容核对未执行' }));
    return { input, checks, facts };
  }
  checks.push(mk('zip.compression', 'ZIP 压缩方式（仅 STORED，不用数据描述符）', z.unsupported.length ? 'unsupported' : 'pass', {
    measured: z.unsupported.length ? brief(z.unsupported) : '全部成员 STORED（method=0）',
    reason: z.unsupported.length ? '格式合法但超出当前实现支持的存储方式' : undefined,
    next: z.unsupported.length ? '请使用平台「导出交付包」原始 ZIP（未二次压缩）' : undefined,
  }));
  const crcBad = [...z.entries].filter(([, e]) => e.crcOk === false).map(([name, e]) => `${name}：记录 ${e.crc32.toString(16)} ≠ 实算 ${e.crcActual.toString(16)}`);
  const crcUnverified = [...z.entries].filter(([, e]) => e.crcOk === null).map(([name]) => name);
  checks.push(mk('zip.crc', 'ZIP 成员 CRC32', crcBad.length ? 'fail' : crcUnverified.length ? 'unsupported' : 'pass', {
    measured: crcBad.length ? brief(crcBad) : crcUnverified.length ? `${brief(crcUnverified)} 非 STORED，CRC32 无法验证` : `${z.entries.size} 个成员 CRC32 全部相符`,
    reason: crcBad.length ? '成员内容与 CRC 不符——数据被改动或损坏' : undefined, next: crcBad.length ? '重新导出交付包' : undefined,
  }));
  facts.members = [...z.entries].map(([name, e]) => ({ name, bytes: e.size }));
  if (z.unsupported.length) {
    checks.push(mk('zip.content', '交付包内容核对', 'unsupported', { reason: '存在当前实现无法读取的压缩成员或分卷，清单/设计/STL 核对未执行' }));
    return { input, checks, facts };
  }

  const readJsonMember = (name) => {
    const e = z.entries.get(name);
    if (!e) return { missing: true };
    try { return { value: JSON.parse(readMember(zipReal, e, ZIP_LIMITS.maxSmallMemberBytes).toString('utf8')) }; }
    catch (err) { if (err instanceof BudgetError) throw err; return { error: err.message }; } // 超预算归入口判为“超出范围”，不是坏 JSON
  };

  // 清单：格式 → 逐成员字节数与 sha256_16、无缺失/重复/未声明成员（清单无法收录自身摘要，豁免 manifest.json）
  let manifest = null, stlEntry = null;
  const m = readJsonMember('manifest.json');
  const stlNames = [];
  if (m.missing) checks.push(mk('zip.manifest', MANIFEST_TITLE, 'fail', { measured: '包内无 manifest.json', reason: '交付包缺少清单，无法核对文件完整性', next: '重新导出交付包' }));
  else if (m.error) checks.push(mk('zip.manifest', MANIFEST_TITLE, 'fail', { measured: `不是合法 JSON（${m.error}）`, next: '重新导出交付包' }));
  else if (m.value?.format !== 'tpms-delivery/1.0') checks.push(mk('zip.manifest', MANIFEST_TITLE, 'unsupported', { measured: `format=${JSON.stringify(m.value?.format)}`, reason: '未支持的交付包格式版本', next: '仅支持 tpms-delivery/1.0' }));
  else {
    manifest = m.value;
    const mp = [];
    const declared = Array.isArray(manifest.files) ? manifest.files : [];
    if (!declared.length) mp.push('清单 files 为空');
    const seen = new Set();
    for (const f of declared) {
      const name = f?.name;
      if (typeof name !== 'string' || memberNameProblem(name)) { mp.push(`清单含非法成员名 ${JSON.stringify(name)}`); continue; }
      if (seen.has(name)) mp.push(`清单重复列出 ${name}`);
      seen.add(name);
      const e = z.entries.get(name);
      if (!e) { mp.push(`清单声明的 ${name} 在包内缺失`); continue; }
      const isStl = /\.stl$/i.test(name);
      const d = readMember(zipReal, e, isStl ? STL_LIMITS.maxBytes : ZIP_LIMITS.maxSmallMemberBytes);
      if (d.length !== f.bytes) mp.push(`${name}：清单 ${f.bytes} 字节 ≠ 实际 ${d.length}`);
      const actual = sha16(d);
      if (actual !== f.sha256_16) mp.push(`${name}：清单 sha256_16=${f.sha256_16} ≠ 实算 ${actual}`);
      if (isStl) stlNames.push({ name, bytes: d });
    }
    for (const name of z.entries.keys()) if (!seen.has(name) && name !== 'manifest.json') mp.push(`包内存在清单未声明的成员 ${name}`);
    if (!stlNames.length) mp.push('清单未指定 STL');
    else if (stlNames.length > 1) mp.push(`清单声明了多个 STL（${stlNames.map((s) => s.name).join('、')}）——无法确定交付几何`);
    else stlEntry = stlNames[0];
    checks.push(mk('zip.manifest', '清单 manifest.json（逐成员字节数与 sha256_16；无缺失、无重复、无未声明成员）', mp.length ? 'fail' : 'pass', {
      measured: mp.length ? brief(mp) : declared.map((f) => f.name).join('、') + '：字节数与 sha256_16 全部相符',
      reason: mp.length ? '文件与自带清单不相符（注意：完整性相符不证明来源真实或适合制造）' : undefined, next: mp.length ? '重新导出交付包；不要向包内增删文件' : undefined,
    }));
  }

  // 设计文件
  let state = null, designDoc = null;
  const dj = readJsonMember('design.json');
  if (dj.missing) checks.push(mk('zip.design', DESIGN_TITLE, 'fail', { measured: '包内无 design.json', reason: '交付包缺少设计文件，无法核对设计与几何是否同一版', next: '重新导出交付包' }));
  else if (dj.error) checks.push(mk('zip.design', DESIGN_TITLE, 'fail', { measured: `不是合法 JSON（${dj.error}）`, next: '重新导出交付包' }));
  else if (dj.value?.format !== 'tpms-design/1.0') checks.push(mk('zip.design', DESIGN_TITLE, 'unsupported', { measured: `format=${JSON.stringify(dj.value?.format)}`, reason: '未支持的设计文件格式版本', next: '仅支持 tpms-design/1.0' }));
  else if (!dj.value.state || typeof dj.value.state !== 'object') checks.push(mk('zip.design', DESIGN_TITLE, 'fail', { measured: 'design.json 缺少 state', next: '重新导出交付包' }));
  else {
    state = dj.value.state;
    designDoc = dj.value;
    checks.push(mk('zip.design', DESIGN_TITLE, 'pass', { measured: `state：${state.type} / 孔隙率 ${state.porosity}% / ${state.structureMode} / ${state.containerShape} / ${state.cellSize} 周期 / 材料 ${state.material}` }));
  }

  // 清单 ↔ 设计字段
  const sc = manifest?.sizeContract ?? {}, prov = manifest?.modelProvenance ?? {};
  const cont = manifest?.container ?? null;                                   // 外部 STL 容器包的追溯段（平台「导出交付包」写入）
  const designWidth = state ? (state.specimenSizeMm ?? state.cellSize) : null; // effWidthMm(s)：显式总宽优先，否则 1 周期 = 1 mm
  if (manifest && state) {
    const dp = [];
    const width = designWidth;
    const eq = (label, a, b) => { if (a !== b) dp.push(`${label}：清单 ${JSON.stringify(a)} ≠ 设计 ${JSON.stringify(b)}`); };
    eq('曲面族', prov.type, state.type);
    eq('结构模式', prov.structureMode, state.structureMode);
    eq('容器', prov.containerShape, state.containerShape);
    eq('材料', prov.material, state.material);
    eq('周期数', sc.periods, state.cellSize);
    if (sc.totalWidthMm !== null) {
      eq('总宽 mm', sc.totalWidthMm, width);
      if (num(sc.cellSizeMm) && num(width)) eq('单胞 mm', +sc.cellSizeMm.toFixed(9), +(width / state.cellSize).toFixed(9));
    }
    const stlExpected = `tpms-${state.type}-p${state.porosity}-${state.structureMode}.stl`;
    if (stlEntry && stlEntry.name !== stlExpected) dp.push(`STL 文件名 ${stlEntry.name} 与设计 ${stlExpected} 不符——几何与设计不是同一版`);
    checks.push(mk('zip.design_vs_manifest', '清单与设计字段一致（曲面/结构/容器/材料/周期/总宽/单胞/STL 名）', dp.length ? 'fail' : 'pass', {
      measured: dp.length ? brief(dp)
        : sc.totalWidthMm === null
          ? `${prov.type}/${prov.structureMode}/${prov.containerShape}/${prov.material}；${sc.periods} 周期 × ${fmt(sc.cellSizeMm, 4)} mm（单胞 = wc 域全宽 ${fmt(sc.domainWidthMm, 4)} mm ÷ 周期；外部容器不记总宽）`
          : `${prov.type}/${prov.structureMode}/${prov.containerShape}/${prov.material}；${sc.periods} 周期 × ${fmt(sc.cellSizeMm, 4)} mm = ${sc.totalWidthMm} mm`,
      reason: dp.length ? '清单与设计字段相互矛盾——包内混入了另一版设计或字段被改写' : undefined, next: dp.length ? '重新导出交付包（导出期间不要改动设计参数）' : undefined,
    }));
  }

  // 尺寸与包络基准（STL 跨度 / 孔隙率分母）：
  //   立方体 = 清单总宽 L（三轴跨度 L、包络 L³）；
  //   圆柱   = 直径与高度均为 L、包络 πL³/4（平台 surface-nets 解析包络口径，轴线 z）；
  //   外部 STL 容器 = 清单 container 段的原文件外形与体积（原文件不随包：体积不重算，只核对它与 STL 积分孔隙率、清单字段之间的一致性）。
  // 超出当前实现的情形逐项列出（不虚构结论）
  const scope = [];
  if (manifest && !state) scope.push('设计文件缺失或无法解析——尺寸与孔隙率的核对基准无法确定');
  const isCylinder = state?.containerShape === 'cylinder';
  const containerExt = Array.isArray(cont?.extentsMm) && cont.extentsMm.length === 3 ? cont.extentsMm : null;
  // 外部容器包 = 清单总宽为空且 container 段完整（外形三个正数 + 体积正数）；段缺失或不全的包仍超出支持范围（不按周期推断）
  const containerOk = !!(manifest && sc.totalWidthMm === null && cont && containerExt && containerExt.every((v) => num(v) && v > 0) && num(cont.volumeMm3) && cont.volumeMm3 > 0);
  if (manifest && sc.totalWidthMm === null && !containerOk) {
    scope.push(cont
      ? '外部 STL 容器（清单 container 段字段不全或非法：需 extentsMm 三个正数与 volumeMm3）'
      : '外部 STL 容器（sizeContract.totalWidthMm 为空且清单无 container 段，总宽与单胞无法按周期推断）');
  }
  if (state) {
    if (state.containerShape === 'mesh') { if (sc.totalWidthMm !== null) scope.push('外部 STL 容器（清单却给出总宽，字段矛盾）'); }
    else if (state.containerShape !== 'cube' && state.containerShape !== 'cylinder') scope.push(`容器 ${JSON.stringify(state.containerShape)}`);
    if (num(state.endplateMm) && state.endplateMm > 0) scope.push(`实心端板 ${state.endplateMm} mm（STL 含端板，孔隙率与尺寸口径不同）`);
    if (typeof state.customFormula === 'string' && state.customFormula.trim()) scope.push('自定义公式曲面');
    if (state.hybrid?.enabled) scope.push('异族拼接（hybrid）');
    if (state.isoGrad?.enabled) scope.push('渐变等值场（isoGrad）');
    if (state.hierarchical?.enabled) scope.push('层级嵌套（hierarchical）');
    if (state.neural?.enabled) scope.push('神经隐式场（neural）');
    if (state.stress?.preset && state.stress.preset !== 'none') scope.push(`应力场引导（${state.stress.preset}）`);
    if (state.manifold?.kind && state.manifold.kind !== 'identity') scope.push(`非欧度规映射（${state.manifold.kind}）`);
    if (state.model && state.model !== 'surface') scope.push(`模型类型 ${state.model}`);
  }
  let basis = null;
  if (containerOk) basis = { kind: 'container', extents: containerExt, envelope: cont.volumeMm3, domainWidthMm: sc.domainWidthMm, resolution: prov.resolution };
  else if (manifest && num(sc.totalWidthMm) && sc.totalWidthMm > 0) {
    basis = isCylinder
      ? { kind: 'cylinder', L: sc.totalWidthMm, envelope: (Math.PI * sc.totalWidthMm ** 3) / 4, resolution: prov.resolution }
      : { kind: 'cube', L: sc.totalWidthMm, envelope: sc.totalWidthMm ** 3 };
  }
  if (manifest && state && !basis && !scope.length) scope.push('清单 sizeContract 缺少可用的尺寸基准（totalWidthMm / container）');
  checks.push(mk('zip.scope', '交付包类型在支持范围内（标准曲面 / 立方体、圆柱或外部 STL 容器 / 无端板 / 无渐变与自定义）', scope.length ? 'unsupported' : 'pass', {
    measured: scope.length ? brief(scope) : `标准曲面设计（${basis?.kind === 'container' ? '外部 STL 容器' : basis?.kind === 'cylinder' ? '圆柱容器' : '立方体'}）`, reason: scope.length ? '以下情形超出当前验收实现，尺寸/孔隙率/指标核对未执行' : undefined,
    next: scope.length ? '本工具目前只验收标准曲面设计的交付包；上述情形请另行核对' : undefined,
  }));

  // 外部容器包：清单追溯字段自洽（container 段 / wc 域全宽 / mm/wc / 单胞 / 包络 / 设计文件声明）——原文件不随包，只能核对清单内部与几何的一致性
  if (containerOk) {
    const tp = [];
    if (cont.source !== 'external-stl') tp.push(`container.source=${JSON.stringify(cont.source)}（应为 external-stl）`);
    if (typeof cont.file !== 'string' || !cont.file) tp.push('container.file 缺失');
    if (!/^[0-9a-f]{16}$/.test(String(cont.fingerprint ?? ''))) tp.push('container.fingerprint 不是 16 位十六进制内容指纹');
    if (typeof cont.note !== 'string' || !/不在交付包内|重新上传/.test(cont.note)) tp.push('container.note 未明示原文件不在包内');
    if (!Array.isArray(designDoc?.notCaptured) || !designDoc.notCaptured.some((x) => /容器/.test(String(x)))) tp.push('design.json 未声明容器原文件不在设计文件内');
    if (!num(sc.domainWidthMm) || sc.domainWidthMm <= 0) tp.push('sizeContract.domainWidthMm 缺失或非法');
    else {
      const longest = Math.max(...containerExt);
      if (Math.abs(longest - 0.95 * sc.domainWidthMm) > 1e-6 * sc.domainWidthMm) tp.push(`容器最长轴 ${fmt(longest, 6)} mm ≠ 0.95 × wc 域全宽 ${fmt(sc.domainWidthMm, 6)} mm`);
      if (!num(sc.mmPerWc) || sc.mmPerWc <= 0 || Math.abs(sc.mmPerWc - sc.domainWidthMm / (2 * Math.PI)) > 1e-9 * sc.domainWidthMm) tp.push('sizeContract.mmPerWc ≠ wc 域全宽 ÷ 2π');
      else if (num(cont.mmPerWc) && Math.abs(cont.mmPerWc - sc.mmPerWc) > 1e-9 * sc.mmPerWc) tp.push(`container.mmPerWc ${fmt(cont.mmPerWc, 9)} ≠ sizeContract.mmPerWc ${fmt(sc.mmPerWc, 9)}`);
      if (num(sc.periods) && sc.periods > 0 && num(sc.cellSizeMm) && Math.abs(sc.cellSizeMm - sc.domainWidthMm / sc.periods) > 1e-9 * sc.cellSizeMm) tp.push('sizeContract.cellSizeMm ≠ wc 域全宽 ÷ 周期');
    }
    if (num(prov.envelopeVolumeMm3) && Math.abs(prov.envelopeVolumeMm3 - cont.volumeMm3) > 1e-6 * cont.volumeMm3) tp.push(`清单包络 ${fmt(prov.envelopeVolumeMm3, 6)} mm³ ≠ 容器体积 ${fmt(cont.volumeMm3, 6)} mm³`);
    checks.push(mk('zip.container_trace', '外部容器追溯字段自洽（container 段 / wc 域全宽 = 最长轴 ÷ 0.95 / mm/wc = 域全宽 ÷ 2π / 单胞 / 包络 / 设计文件声明）', tp.length ? 'fail' : 'pass', {
      measured: tp.length ? brief(tp) : `${cont.file}：外形 ${containerExt.map((v) => fmt(v, 4)).join(' × ')} mm，容器体积 ${fmt(cont.volumeMm3, 3)} mm³，指纹 ${cont.fingerprint}`,
      reason: tp.length ? '清单字段相互矛盾或追溯信息不全——包内几何无法对应到确定的容器原文件' : undefined,
      next: tp.length ? '重新导出交付包（用修复后的平台重新上传同一容器文件）' : undefined,
    }));
  }

  // STL：复用结构类读回 + 清单 meshHash + 尺寸 + 孔隙率披露（Web 包无显式目标容差，不套用 G60 硬门）
  let stl = null, stlUsable = false, pStl = null;
  if (!stlEntry) checks.push(mk('stl.content', 'STL 读回', 'unsupported', { reason: stlNames.length > 1 ? '清单声明了多个 STL，无法确定交付几何' : '包内无可验收的 STL（清单缺失或未指定）' }));
  else {
    stl = analyzeStl(stlEntry.bytes);
    const struct = stlStructuralChecks(stl, manifest?.meshAudit);
    stlUsable = struct.usable;
    checks.push(...struct.checks);
    const hashSuffix = /^([0-9a-z]+)-(\d+)$/.exec(String(prov.meshHash ?? ''));
    const hashOk = hashSuffix !== null && Number(hashSuffix[2]) === stl.vertexCount;
    checks.push(mk('stl.mesh_hash', '清单 meshHash 的顶点数段与 STL 重建顶点数一致（哈希段基于未导出的坐标，无法由 STL 复核）', !hashSuffix || stl.fatal ? 'unsupported' : hashOk ? 'pass' : 'fail', {
      measured: stl.fatal ? undefined : `STL 重建顶点 ${stl.vertexCount}`, expected: hashSuffix ? `meshHash 顶点段 ${hashSuffix[2]}` : undefined,
      reason: hashSuffix && !stl.fatal ? (hashOk ? undefined : 'STL 与清单记录的不是同一版网格') : `meshHash 格式无法识别（${JSON.stringify(prov.meshHash)}）`,
      next: hashSuffix && !hashOk && !stl.fatal ? '重新导出交付包' : undefined,
    }));
    const L = basis && basis.kind !== 'container' ? basis.L : null;
    const inScope = scope.length === 0 && !!basis;
    if (stl.fatal || !inScope) checks.push(mk('stl.size', 'STL 三轴跨度 vs 清单总宽', 'unsupported', { reason: stl.fatal ? 'STL 文件级结构不合法' : `总宽不可核对——${brief(scope)}` }));
    else if (basis.kind === 'container') {
      // 外部容器：每轴跨度 ≤ 原文件外形 + 离散容差（等值面在容器壁的线性插值外凸，实测约 ≤2 体素），且不小于外形的 80%
      //（填充到位的实体三轴都延伸到容器壁；小得多 = 几何偏小或换错了容器）。原文件不随包，外形取自清单 container.extentsMm。
      const voxel = num(basis.resolution) && basis.resolution > 0 && num(basis.domainWidthMm) && basis.domainWidthMm > 0 ? basis.domainWidthMm / basis.resolution : null;
      const tolOf = (e) => (voxel ? 2 * voxel : 0.03 * e) + 1e-6;
      const over = stl.spans.map((s, a) => ({ axis: 'xyz'[a], span: s, over: s - basis.extents[a], tol: tolOf(basis.extents[a]) })).filter((o) => o.over > o.tol);
      const small = stl.spans.map((s, a) => ({ axis: 'xyz'[a], span: s, extent: basis.extents[a] })).filter((o) => o.span < 0.8 * o.extent);
      const badC = over.length + small.length;
      checks.push(mk('stl.size', `STL 三轴跨度 vs 容器原文件外形 ${basis.extents.map((v) => fmt(v, 4)).join(' / ')} mm（外凸 ≤ ${voxel ? `${fmt(2 * voxel, 4)} mm（2 体素）` : '3% × 外形'}/轴；不小于外形的 80%）`, badC ? 'fail' : 'pass', {
        measured: stl.spans.map((s) => fmt(s, 4)).join(' / ') + ' mm', expected: `${basis.extents.map((v) => fmt(v, 4)).join(' / ')} mm + 容差`, unit: 'mm',
        reason: badC ? [
          over.length ? `${over.map((o) => `${o.axis} 轴 ${fmt(o.span, 4)} mm 超出外形 ${fmt(o.over, 4)} mm（容差 ${fmt(o.tol, 4)}）`).join('、')}——尺度错配（如按周期数或 π 倍换算）` : '',
          small.length ? `${small.map((o) => `${o.axis} 轴 ${fmt(o.span, 4)} mm`).join('、')}不足外形的 80%——几何偏小或换错了容器` : '',
        ].filter(Boolean).join('；') : undefined,
        next: badC ? '核对容器原文件与导出设置后重新导出交付包' : undefined,
      }));
    } else {
      const tol = SIZE_REL_TOL * L;
      const bad = stl.spans.map((s, a) => ({ axis: 'xyz'[a], span: s })).filter((o) => Math.abs(o.span - L) > tol);
      // 圆柱：直径（x / y）与高度（z）均为 L；截面圆另见 stl.cross_section
      checks.push(mk('stl.size', basis.kind === 'cylinder' ? `STL 三轴跨度（圆柱直径 × 2 与高度均为清单总宽 ${L} mm，每轴 ±${fmt(tol, 4)} mm）` : `STL 三轴跨度（清单总宽 ${L} mm，每轴 ±${fmt(tol, 4)} mm）`, bad.length ? 'fail' : 'pass', {
        measured: stl.spans.map((s) => fmt(s, 4)).join(' / ') + ' mm', expected: `${L} / ${L} / ${L} mm`, unit: 'mm', tolerance: '±2%',
        reason: bad.length ? `${bad.map((o) => `${o.axis} 轴 ${fmt(o.span, 4)} mm`).join('、')}与清单总宽不符——尺度错配` : undefined,
        next: bad.length ? '核对设计的试样总宽后重新导出交付包' : undefined,
      }));
    }
    // 圆柱：截面圆——相对 z 轴（过包围盒中心）的最大径向距离 ≈ 直径/2。容差 3 体素（壁面线性插值外凸实测约 1.7 体素）；
    // 立方体角点在 L/√2 ≈ 0.707 L，远在容差之外——把立方体标成圆柱在此被抓出
    if (!stl.fatal && inScope && basis.kind === 'cylinder') {
      const tolR = num(basis.resolution) && basis.resolution > 0 ? (3 * L) / basis.resolution : 0.05 * L;
      const okR = num(stl.maxRadial) && Math.abs(stl.maxRadial - L / 2) <= tolR;
      checks.push(mk('stl.cross_section', `STL 截面圆（相对 z 轴的最大径向距离 ≈ 直径/2 = ${fmt(L / 2, 4)} mm，容差 ±${fmt(tolR, 4)} mm）`, okR ? 'pass' : 'fail', {
        measured: num(stl.maxRadial) ? `${fmt(stl.maxRadial, 4)} mm` : undefined, expected: `${fmt(L / 2, 4)} mm`, unit: 'mm',
        reason: okR ? undefined : `径向最大距离 ${fmt(stl.maxRadial, 4)} mm 偏离半径 ${fmt(L / 2, 4)} mm——截面不是该直径的圆（立方体角点在 ${fmt(L / Math.SQRT2, 4)} mm）`,
        next: okR ? undefined : '重新导出交付包（核对容器形状与总宽）',
      }));
    }
    // 圆柱 / 外部容器的分母口径（πL³/4 / 容器体积）不靠清单字段（清单不记录包络体积），由下面两项交叉核对抓出：
    // stl.porosity_manifest（清单 porosityMesh vs 本工具独立积分）与 zip.metrics_claim（清单 E*/Es 的隐含孔隙率）
    if (stl.fatal || !stlUsable || !inScope) checks.push(mk('stl.porosity_disclosure', 'STL 孔隙率披露（闭合体积 / 容器体积）', 'unsupported', { reason: stl.fatal || !stlUsable ? '网格有坏边/退化面，闭合体积不成立' : `孔隙率口径不可核对——${brief(scope)}` }));
    else {
      const env = basis.envelope;
      pStl = 1 - Math.abs(stl.signedVolume) / env;
      const target = num(state?.porosity) ? state.porosity / 100 : null;
      const dev = target === null ? null : Math.abs(pStl - target);
      const envelope = basis.kind === 'cube' ? `L³ = ${fmt(env, 3)}`
        : basis.kind === 'cylinder' ? `πL³/4 = ${fmt(env, 3)}（L = ${fmt(L, 6)} mm）`
          : `容器体积 ${fmt(env, 3)}（清单 container.volumeMm3；原文件不随包，本工具不重算）`;
      checks.push(mk('stl.porosity_disclosure', `STL 孔隙率披露（设计目标 ${state?.porosity}%；Web 包无显式目标容差，相差 >2pp 仅提示）`, dev === null ? 'unsupported' : dev > POROSITY_WARN ? 'warn' : 'pass', {
        measured: fmt(pStl, 6), expected: target, unit: '小数', source: `分母 ${envelope} mm³；实体体积 ${fmt(Math.abs(stl.signedVolume), 3)} mm³`,
        reason: dev === null ? '设计文件缺少孔隙率' : `与设计目标相差 ${(dev * 100).toFixed(3)} pp${dev > POROSITY_WARN ? '（>2pp）：请核对是否为预期' : ''}`,
      }));
      facts.porosity = { stl: pStl, target, devPp: dev === null ? null : dev * 100, volume: Math.abs(stl.signedVolume), envelope };
      // 圆柱 / 外部容器：清单 porosityMesh（平台按同一包络算）须与本工具的独立积分一致——分母或几何不一致在此抓出
      if (basis.kind !== 'cube') {
        const pm = prov.porosityMesh;
        const pmOk = num(pm) && Math.abs(pStl - pm) <= 1e-3;
        checks.push(mk('stl.porosity_manifest', `清单 porosityMesh 与 STL 独立积分孔隙率一致（相差 ≤0.001；分母 ${envelope} mm³）`, !num(pm) ? 'not_applicable' : pmOk ? 'pass' : 'fail', {
          measured: `STL 独立积分 ${fmt(pStl, 6)}`, expected: num(pm) ? `清单 porosityMesh ${fmt(pm, 6)}` : '清单未记录 porosityMesh', unit: '小数', tolerance: '0.001',
          reason: num(pm) && !pmOk ? `清单孔隙率与包内 STL 按同一包络的独立积分相差 ${fmt(Math.abs(pStl - pm) * 100, 4)} pp——分母口径或几何不一致` : undefined,
          next: num(pm) && !pmOk ? '重新导出交付包；不要引用清单孔隙率与物理指标' : undefined,
        }));
      }
    }
    facts.stl = { file: stlEntry.name, bytes: stlEntry.bytes.length, triCount: stl.triCount, vertexCount: stl.vertexCount, spans: stl.spans,
      openEdges: stl.openEdges, nonManifoldEdges: stl.nonManifoldEdges, misorientedEdges: stl.misorientedEdges };
  }

  // 清单物理指标：E*/Es 只取决于曲面族与孔隙率，平台按网格实测孔隙率计算 → 其隐含孔隙率应与这份 STL 的实测值一致
  const claimed = prov.metrics?.gibsonAshbyE;
  if (manifest && state) {
    const fea = E_LAW_FEA[state.type];
    if (!num(claimed)) checks.push(mk('zip.metrics_claim', CLAIM_TITLE, 'not_applicable', { reason: '清单未附 E*/Es 指标，无需核对' }));
    else if (scope.length || !stlUsable || !num(pStl)) checks.push(mk('zip.metrics_claim', CLAIM_TITLE, 'unsupported', { measured: `gibsonAshbyE=${claimed}`, reason: scope.length ? '设计超出支持范围，指标口径无法核对' : 'STL 实测孔隙率不可用，指标没有对照基准' }));
    else if (fea && num(prov.metrics.C1) && Math.abs(prov.metrics.C1 - fea.C1) > 1e-9) {
      checks.push(mk('zip.metrics_claim', CLAIM_TITLE, 'unsupported', { measured: `清单 C1=${prov.metrics.C1}，本工具镜像的 ${state.type} 标定常数 C1=${fea.C1}`, reason: '平台标定常数可能与本工具镜像不一致，需同步更新本工具后复核' }));
    } else {
      const implied = impliedPorosity(state.type, claimed, prov.metrics.C1);
      const law = fea ? 'FEA 标定幂律' : `C1=${prov.metrics.C1}·ρ̄²（C1 取自清单自身，仅自洽核对）`;
      if (!num(implied)) checks.push(mk('zip.metrics_claim', CLAIM_TITLE, 'unsupported', { measured: `gibsonAshbyE=${claimed}`, reason: '无法由清单指标反解孔隙率' }));
      else {
        const dev = Math.abs(implied - pStl);
        checks.push(mk('zip.metrics_claim', CLAIM_TITLE, dev > CLAIM_FAIL ? 'fail' : dev > CLAIM_WARN ? 'warn' : 'pass', {
          measured: `gibsonAshbyE=${claimed.toExponential(6)}，隐含孔隙率 ${fmt(implied, 6)}`,
          expected: `与 STL 实测孔隙率 ${fmt(pStl, 6)} 之差 ≤${CLAIM_FAIL}（小数；${state.type}，${law}）`, unit: '小数', tolerance: `提示线 ${CLAIM_WARN} / 不合格线 ${CLAIM_FAIL}`,
          source: '由清单 E*/Es 按幂律反解；解析预测值之间的核对，不涉及求解或试验',
          reason: dev > CLAIM_WARN ? `清单指标的隐含孔隙率与这份 STL 相差 ${(dev * 100).toFixed(3)} pp——指标不是按包内几何算出来的，不可引用` : undefined,
          next: dev > CLAIM_WARN ? '不要引用清单/界面给出的 E*、屈服、渗透率等物理指标；几何按其余检查项判定；请导出方核对导出时的总宽与周期设置后重新导出' : undefined,
        }));
        facts.metricsClaim = { gibsonAshbyE: claimed, impliedPorosity: implied, stlPorosity: pStl, devPp: dev * 100, law };
      }
    }
  }
  facts.design = state ? {
    type: state.type, target: num(state.porosity) ? state.porosity / 100 : null, material: state.material, periods: state.cellSize, mode: state.structureMode, container: state.containerShape,
    sizeMm: sc.totalWidthMm, cellSizeMm: sc.cellSizeMm, explicitWidth: state.specimenSizeMm ?? null,
    buildResolution: prov.resolution ?? null, isoUsed: prov.isoUsed ?? null, exactSolver: prov.exactSolver ?? null,
    resolutionNote: '界面请求的分辨率不随包保存（design.json 无该字段），此处仅为清单记录的实际构建值，两者无法对照',
  } : null;
  if (containerOk) {
    facts.container = { file: cont.file, fingerprint: cont.fingerprint, extentsMm: containerExt, volumeMm3: cont.volumeMm3, domainWidthMm: sc.domainWidthMm, mmPerWc: sc.mmPerWc,
      note: '外部 STL 容器口径：原文件不随包；外形与体积取自清单 container 段，本工具核对 STL 跨度 / 独立积分孔隙率与清单字段的一致性' };
  } else if (manifest && sc.totalWidthMm === null) facts.sizeContract = '外部 STL 容器口径：清单总宽为空且无完整 container 段，未按周期推断';
  if (basis?.kind === 'cylinder') facts.cylinder = { diameterMm: basis.L, heightMm: basis.L, envelopeMm3: basis.envelope, maxRadialMm: stl?.maxRadial ?? null };
  facts.notObtained = ['求解结果（交付包不含 INP，也未运行求解器）', '实体压缩试验数据'];
  return { input, checks, facts };
}
