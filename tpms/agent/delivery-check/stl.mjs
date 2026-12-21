// delivery-check/stl.mjs —— 二进制 STL 独立读回：结构 / 坐标 / 拓扑（序列化后按坐标重建）/ 几何量。
// 零依赖，不调用平台导出器或解析器。口径见 TOLERANCES：
//  · 顶点归并规则 = float32 三分量逐位相等（−0 归一为 +0），零焊接容差——导出器写前已按 1e-5 mm
//    十进制格量化再转 float32，本应重合的顶点必然同值；放大焊接容差只会抹掉坏边。
//  · 边统计在重建拓扑上独立进行：开放边（配对数 1）/ 非流形边（>2）/ 定向错边（2 条同向）。
//  · 退化面两判据：索引级（三角内重复顶点）+ 尺度无关面积（area/maxEdge² < 1e-12）。
import { BudgetError, mk } from './common.mjs';

export const STL_LIMITS = Object.freeze({ maxBytes: 512 * 2 ** 20, maxTriangles: 10_000_000 });
const NEG_ZERO = 0x80000000;
const AREA_EPS = 1e-12;

/** 近重合顶点诊断（不参与归并）：间距 ≤ cell 的未归并顶点对数。仅在存在坏边时调用。 */
export function nearDuplicatePairs(xyz, count, cell = 1e-4) {
  const grid = new Map();
  const cellKey = (i, j, k) => `${i},${j},${k}`;
  let pairs = 0;
  let minDist = Infinity;
  for (let v = 0; v < count; v++) {
    const x = xyz[v * 3], y = xyz[v * 3 + 1], z = xyz[v * 3 + 2];
    const ci = Math.floor(x / cell), cj = Math.floor(y / cell), ck = Math.floor(z / cell);
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (let dk = -1; dk <= 1; dk++) {
      const list = grid.get(cellKey(ci + di, cj + dj, ck + dk));
      if (!list) continue;
      for (const u of list) {
        const d = Math.hypot(xyz[u * 3] - x, xyz[u * 3 + 1] - y, xyz[u * 3 + 2] - z);
        if (d <= cell) { pairs++; if (d < minDist) minDist = d; }
      }
    }
    const key = cellKey(ci, cj, ck);
    const list = grid.get(key);
    if (list) list.push(v); else grid.set(key, [v]);
  }
  return { pairs, minDist: pairs ? minDist : null };
}

/**
 * @param {Buffer} buf 二进制 STL 全量字节
 * @returns 结构化读回结果；fatal 非空表示文件级问题（截断/长度不符/ASCII）
 */
export function analyzeStl(buf) {
  const out = { bytes: buf.length };
  if (buf.length < 84) return { ...out, fatal: `文件仅 ${buf.length} 字节，不足二进制 STL 头（84 字节）` };
  out.header = buf.toString('latin1', 0, 80).replace(/\0+$/, '');
  out.unitsDeclared = /units=mm/.test(out.header);
  out.triCount = buf.readUInt32LE(80);
  out.expectedBytes = 84 + 50 * out.triCount;
  // 先判格式、后判预算：非 STL 文本（如 ASCII STL）的“三角数”字段是垃圾值，不得被当成超限
  if (out.triCount === 0) return { ...out, fatal: '三角数为 0' };
  if (buf.length !== out.expectedBytes) {
    out.ascii = /^\s*solid\b/i.test(out.header) && !out.header.startsWith('TPMS Explorer binary STL');
    out.fatal = out.ascii
      ? `不是本项目二进制 STL（头以 solid 开头、长度 ${buf.length} ≠ 84+50×${out.triCount}）——疑似 ASCII STL，超出支持范围`
      : buf.length < out.expectedBytes
        ? `文件截断：三角数 ${out.triCount} 应有 ${out.expectedBytes} 字节，实际仅 ${buf.length}`
        : `文件长度 ${buf.length} 与三角数 ${out.triCount} 不符（应为 ${out.expectedBytes}）`;
    return out;
  }
  if (buf.length > STL_LIMITS.maxBytes) throw new BudgetError(`STL ${buf.length} 字节超过读取上限 ${STL_LIMITS.maxBytes}（512 MiB）`);
  if (out.triCount > STL_LIMITS.maxTriangles) throw new BudgetError(`STL 三角数 ${out.triCount} 超过读取上限 ${STL_LIMITS.maxTriangles}`);
  const n = out.triCount;
  const vmap = new Map();
  const triV = new Uint32Array(n * 3);
  let xyzCap = 1 << 14;
  let xyz = new Float64Array(xyzCap * 3);
  const key = Buffer.alloc(12);
  const P = new Float64Array(9);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let nonFinite = 0, degenerateIndex = 0, degenerateArea = 0, normalDisagree = 0, zeroNormal = 0, v6 = 0;
  for (let t = 0; t < n; t++) {
    const o = 84 + t * 50;
    let finite = true;
    for (let v = 0; v < 3; v++) {
      for (let c = 0; c < 3; c++) {
        const x = buf.readFloatLE(o + 12 + v * 12 + c * 4);
        P[v * 3 + c] = x;
        if (Number.isFinite(x)) { if (x < lo[c]) lo[c] = x; if (x > hi[c]) hi[c] = x; } else finite = false;
      }
      if (!finite) break;
      buf.copy(key, 0, o + 12 + v * 12, o + 24 + v * 12);
      for (let c = 0; c < 3; c++) if (key.readUInt32LE(c * 4) === NEG_ZERO) key.writeUInt32LE(0, c * 4);
      const k = key.toString('hex');
      let id = vmap.get(k);
      if (id === undefined) {
        id = vmap.size;
        vmap.set(k, id);
        if (id >= xyzCap) { xyzCap *= 2; const grown = new Float64Array(xyzCap * 3); grown.set(xyz); xyz = grown; }
        xyz[id * 3] = P[v * 3]; xyz[id * 3 + 1] = P[v * 3 + 1]; xyz[id * 3 + 2] = P[v * 3 + 2];
      }
      triV[t * 3 + v] = id;
    }
    if (!finite) { nonFinite++; continue; }
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = P;
    v6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    const a = triV[t * 3], b = triV[t * 3 + 1], c = triV[t * 3 + 2];
    if (a === b || b === c || a === c) { degenerateIndex++; continue; }
    const ux = bx - ax, uy = by - ay, uz = bz - az, wx = cx - ax, wy = cy - ay, wz = cz - az;
    const kx = uy * wz - uz * wy, ky = uz * wx - ux * wz, kz = ux * wy - uy * wx;
    const area2 = Math.hypot(kx, ky, kz);
    const maxE = Math.max(ux * ux + uy * uy + uz * uz, wx * wx + wy * wy + wz * wz,
      (cx - bx) ** 2 + (cy - by) ** 2 + (cz - bz) ** 2);
    if (area2 * area2 < AREA_EPS * maxE * maxE) { degenerateArea++; continue; }
    const nx = buf.readFloatLE(o), ny = buf.readFloatLE(o + 4), nz = buf.readFloatLE(o + 8);
    if (nx === 0 && ny === 0 && nz === 0) { zeroNormal++; continue; }
    if (nx * kx + ny * ky + nz * kz <= 0) normalDisagree++;
  }
  const vertexCount = vmap.size;
  // 相对竖直轴（z 向、过包围盒中心）的最大径向距离：圆柱容器的截面圆 / 直径核对用（平台圆柱口径 = 轴线 z）
  const cx = (lo[0] + hi[0]) / 2, cy = (lo[1] + hi[1]) / 2;
  let maxRadial = 0;
  for (let v = 0; v < vertexCount; v++) { const r = Math.hypot(xyz[v * 3] - cx, xyz[v * 3 + 1] - cy); if (r > maxRadial) maxRadial = r; }
  // 边统计：无向边键 = min·K + max（K=2^26，上限 1000 万三角 ⇒ 顶点 < 2^25，键 < 2^51 可被 double 精确表示）
  const K = 1 << 26;
  let edgeUse = 0;
  const codes = new Float64Array(n * 3);
  for (let t = 0; t < n; t++) {
    const a = triV[t * 3], b = triV[t * 3 + 1], c = triV[t * 3 + 2];
    if (a === b || b === c || a === c) continue;
    codes[edgeUse++] = (a < b ? a * K + b : b * K + a) * 2 + (a < b ? 0 : 1);
    codes[edgeUse++] = (b < c ? b * K + c : c * K + b) * 2 + (b < c ? 0 : 1);
    codes[edgeUse++] = (c < a ? c * K + a : a * K + c) * 2 + (c < a ? 0 : 1);
  }
  codes.subarray(0, edgeUse).sort();
  let openEdges = 0, nonManifoldEdges = 0, misorientedEdges = 0, edgeCount = 0;
  for (let i = 0; i < edgeUse;) {
    const keyEdge = Math.floor(codes[i] / 2);
    let j = i, fwd = 0;
    while (j < edgeUse && Math.floor(codes[j] / 2) === keyEdge) { if (codes[j] % 2 === 0) fwd++; j++; }
    const total = j - i;
    edgeCount++;
    if (total === 1) openEdges++;
    else if (total > 2) nonManifoldEdges++;
    else if (fwd !== 1) misorientedEdges++;
    i = j;
  }
  Object.assign(out, {
    bboxMin: lo, bboxMax: hi, spans: hi.map((v, i) => v - lo[i]),
    signedVolume: v6 / 6, vertexCount, edgeCount, openEdges, nonManifoldEdges, misorientedEdges, maxRadial,
    nonFinite, degenerateIndex, degenerateArea, normalDisagree, zeroNormal,
    mergeRule: 'float32 三分量逐位相等（−0 归一为 +0），零焊接容差',
  });
  if (openEdges || nonManifoldEdges || misorientedEdges) {
    out.nearDuplicate = nearDuplicatePairs(xyz, vertexCount);
  }
  return out;
}

/** STL 结构类检查（与报告/清单期望无关）：格式 / 单位 / 坐标 / 拓扑 / 退化 / 法线。
 *  claim = 报告或清单声称的水密三项 { openEdges, nonManifoldEdges, degenTris }（可选）。
 *  返回 { checks, usable }：usable=false 表示文件级结构不合法或网格有坏边，后续体积/孔隙率不应核算。 */
export function stlStructuralChecks(stl, claim) {
  const c = [];
  const one = (id, title, bad, measured, expected, next) => c.push(mk(id, title, bad ? 'fail' : 'pass', { measured, expected, ...(bad ? { reason: `${measured}（应为 ${expected}）`, next } : {}) }));
  if (stl.fatal) {
    c.push(mk('stl.format', 'STL 结构（头/三角数/长度 84+50n）', stl.ascii ? 'unsupported' : 'fail', { measured: stl.fatal, expected: '本项目二进制 STL：80 字节头 + uint32 三角数 + 50 字节/三角', next: stl.ascii ? '仅支持二进制 STL' : '重新导出 STL（文件被截断或损坏）' }));
    return { checks: c, usable: false };
  }
  c.push(mk('stl.format', 'STL 结构（头/三角数/长度 84+50n）', 'pass', { measured: `二进制 STL，三角 ${stl.triCount}，${stl.bytes} 字节`, expected: `84+50×${stl.triCount}`, source: '文件头与实际长度' }));
  c.push(mk('stl.units', 'STL 单位声明（头 units=mm）', stl.unitsDeclared ? 'pass' : 'warn', { measured: stl.unitsDeclared ? 'units=mm' : `头未声明单位：${JSON.stringify(stl.header.slice(0, 40))}`, reason: stl.unitsDeclared ? undefined : '尺寸按 mm 判定；若文件来自其他工具请先确认单位' }));
  one('stl.coordinates', 'STL 坐标有限性', stl.nonFinite > 0, stl.nonFinite ? `${stl.nonFinite} 个三角含 NaN/Inf 坐标` : '全部有限', '0', '重新导出 STL');
  const badEdges = stl.openEdges + stl.nonManifoldEdges + stl.misorientedEdges;
  const claimZero = claim && claim.openEdges === 0 && claim.nonManifoldEdges === 0 && claim.degenTris === 0;
  c.push(mk('stl.topology', 'STL 闭合/流形/定向（序列化后按坐标重建拓扑）', badEdges ? 'fail' : 'pass', {
    measured: `开放边 ${stl.openEdges} / 非流形边 ${stl.nonManifoldEdges} / 定向错边 ${stl.misorientedEdges}（共 ${stl.edgeCount} 条边）`, expected: '0 / 0 / 0',
    source: `独立边配对统计；顶点归并=${stl.mergeRule}`,
    reason: badEdges ? ['网格不闭合或非流形，不是可用的实体', claimZero ? '报告/清单却声称开放边/非流形/退化面全零' : '', stl.nearDuplicate?.pairs ? `另有 ${stl.nearDuplicate.pairs} 对间距 ≤1e-4 mm 的近重合顶点（疑似顶点分裂）` : ''].filter(Boolean).join('；') : undefined,
    next: badEdges ? '重新导出 STL；仍失败则提高分辨率或更换曲面族（不要手工焊接顶点）' : undefined,
  }));
  const degen = stl.degenerateIndex + stl.degenerateArea;
  one('stl.degenerate', 'STL 退化面（索引重复 / 尺度无关面积）', degen > 0, degen ? `${stl.degenerateIndex} 个重复顶点三角 + ${stl.degenerateArea} 个零面积三角` : '0', '0', '重新导出 STL');
  const nrm = stl.normalDisagree + stl.zeroNormal;
  one('stl.normals', 'STL 法线与绕向一致', nrm > 0, nrm ? `${stl.normalDisagree} 个三角法线与绕向相反，${stl.zeroNormal} 个零法线` : '全部一致', '0', '重新导出 STL（下游 CAE 依赖法线约定重建实体）');
  return { checks: c, usable: badEdges === 0 && degen === 0 && stl.nonFinite === 0 };
}
