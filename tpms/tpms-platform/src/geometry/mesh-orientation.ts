/**
 * mesh-orientation.ts —— 三角网格统一绕向与有向体积（纯几何、零依赖）。
 *
 * STL 导出（stl-exporter）与网格实测体积（surface-nets 第 11 段）共用本实现：界面/报告里的
 * 孔隙率与导出 STL 的闭合体积出自同一份绕向规则，不再各算一套。
 *
 * 算法（半边哈希 + 邻接二着色，全 typed array；不改写入参，返回新索引数组）：
 *   ① 无向边登记：每条无向边登记入射半边；恰 2 个入射半边才是可配对边（1=开放边，>2=非流形边）。
 *   ② 三角邻接图 BFS 二着色：共享边上两三角原始方向相同 ⇒ 邻接三角翻转。着色只依赖原始
 *      拓扑，无中途状态过期；遍历序 = 种子升序、边 0→1→2（与 2026-09-05 起的导出器逐位一致）。
 *   ③ 逐连通分量取外向：分量的有向体积为负则整分量翻转。
 *   ④ 嵌套深度定符号：一个分量落在奇数个其他分量内部 ⇒ 它是内腔边界，取负号
 *      （含内腔实体体积 = 外边界 − 内腔；不得逐面或逐壳取绝对值后求和）。
 *      封闭流形上 ② 使定向错边由构造归零；③④ 决定各分量相对实体的朝向。
 *
 * 单分量封闭网格的结果与旧导出器（全局体积符号翻转）逐位相同；多分量网格上旧实现只能
 * 保证总量为正，各分量朝向取决于种子三角的原始绕向——本实现逐分量取外向并按嵌套定号。
 */

export interface OrientedSurface {
  /** 统一绕向后的索引（新数组，长度 = triCount×3；入参不变） */
  indices: Uint32Array;
  /** BFS 判定需翻转的三角数（相对原始索引流的局部绕向） */
  flipped: number;
  /** 连通分量数（经可配对边相连） */
  components: number;
  /** 只被 1 个三角引用的边 */
  openEdges: number;
  /** 被 2 个以上三角引用的边 */
  nonManifoldEdges: number;
  /** 统一绕向后的有向体积 ×6（嵌套符号已计入；坐标随入参——wc 域即 wc³，mm 域即 mm³） */
  volume6: number;
  /** 多分量时是否做了嵌套定号；连通块数超过 NEST_MAX_COMPONENTS 时为 false（全部按外边界计） */
  nestingChecked: boolean;
}

const nextPow2 = (n: number): number => { let c = 16; while (c < n) c <<= 1; return c; };
/** 嵌套分析的连通块数上限（二重循环 O(C²) 的兜底；超出即跳过嵌套定号） */
export const NEST_MAX_COMPONENTS = 20000;

/** 射线方向（1, √2−1, √3−1）：三个分量比均非有理简单比，避免打在轴对齐边/面上的退化命中 */
const RAY_DIRS: readonly (readonly [number, number, number])[] = [
  [1, 0.41421356237309515, 0.7320508075688773],
  [1, 0.2679491924311227, 1.4142135623730951],
  [1, 0.7320508075688772, 0.31783724519578205],
];
const EDGE_EPS = 1e-9;

/** Möller–Trumbore：返回 { t } 或 null；nearEdge=命中落在三角边界附近（退化判定，换方向重投） */
function rayTri(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number,
  ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): { t: number; nearEdge: boolean } | null {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (det === 0) return null;
  const inv = 1 / det;
  const tx = ox - ax, ty = oy - ay, tz = oz - az;
  const u = (tx * px + ty * py + tz * pz) * inv;
  if (u < -EDGE_EPS || u > 1 + EDGE_EPS) return null;
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < -EDGE_EPS || u + v > 1 + EDGE_EPS) return null;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  if (t <= 0) return null;
  return { t, nearEdge: u < EDGE_EPS || v < EDGE_EPS || u + v > 1 - EDGE_EPS };
}

/**
 * 统一三角网格绕向并给出有向体积。
 * @param positions  顶点坐标（长度可大于 vertCount×3，只读前 vertCount×3）
 * @param vertCount  有效顶点数（决定边键的基数）
 * @param indices    三角索引（长度可大于 triCount×3）
 * @param triCount   有效三角数
 */
export function orientSurface(positions: Float32Array, vertCount: number, indices: Uint32Array, triCount: number): OrientedSurface {
  const out = indices.slice(0, triCount * 3);
  const result: OrientedSurface = { indices: out, flipped: 0, components: 0, openEdges: 0, nonManifoldEdges: 0, volume6: 0, nestingChecked: false };
  if (triCount === 0 || vertCount === 0) return result;
  const T = triCount;
  const E = T * 3;

  // ── ① 半边登记：link[e] = 该半边所属无向边的首半边（e 自身是首半边时为 -1）；second[f] = 配对半边；over[f] = 第三及以后入射数 ──
  const link = new Int32Array(E).fill(-1);
  const second = new Int32Array(E).fill(-1);
  const over = new Uint8Array(E);
  let cap = nextPow2(Math.ceil(E * 0.75) + 16); // 封闭网格的无向边数 ≈ E/2；开放网格按负载因子增长倍容
  let slotKey = new Float64Array(cap).fill(-1);
  let slotFirst = new Int32Array(cap).fill(-1);
  let nEdges = 0;
  const hashOf = (key: number, c: number): number => (Math.imul(Math.floor(key / 2097152), 0x9e3779b1) ^ Math.imul(key % 2097152, 0x85ebca77)) & (c - 1);
  for (let tri = 0; tri < E; tri += 3) {
    const i0 = indices[tri], i1 = indices[tri + 1], i2 = indices[tri + 2];
    // 退化三角（重复索引）整面不参与配对——与 auditMeshIndices 同口径；只跳过 a===b 那条边会把
    // 另两条边登记成同一无向边上的第 3 个半边，误报非流形
    if (i0 === i1 || i1 === i2 || i0 === i2) continue;
    for (let k = 0; k < 3; k++) {
      const e = tri + k;
      const a = indices[tri + k], b = indices[tri + ((k + 1) % 3)];
      const key = a < b ? a * vertCount + b : b * vertCount + a;
      let h = hashOf(key, cap);
      while (slotKey[h] !== -1 && slotKey[h] !== key) h = (h + 1) & (cap - 1);
      if (slotKey[h] === -1) {
        slotKey[h] = key; slotFirst[h] = e; nEdges++;
        if (nEdges * 3 > cap * 2) {
          // 负载因子 > 2/3：倍容重哈希
          const oldKey = slotKey, oldFirst = slotFirst, oldCap = cap;
          cap <<= 1;
          slotKey = new Float64Array(cap).fill(-1); slotFirst = new Int32Array(cap).fill(-1);
          for (let s = 0; s < oldCap; s++) {
            if (oldKey[s] === -1) continue;
            let h2 = hashOf(oldKey[s], cap);
            while (slotKey[h2] !== -1) h2 = (h2 + 1) & (cap - 1);
            slotKey[h2] = oldKey[s]; slotFirst[h2] = oldFirst[s];
          }
        }
        continue;
      }
      const f = slotFirst[h];
      if (second[f] === -1) second[f] = e; else over[f]++;
      link[e] = f;
    }
  }
  for (let s = 0; s < cap; s++) {
    if (slotKey[s] === -1) continue;
    const f = slotFirst[s];
    if (second[f] === -1) result.openEdges++; else if (over[f] > 0) result.nonManifoldEdges++;
  }

  // ── ② 邻接二着色 ──
  const color = new Int8Array(T).fill(-1);
  const compOf = new Int32Array(T);
  const queue = new Int32Array(T);
  let nComp = 0;
  for (let seed = 0; seed < T; seed++) {
    if (color[seed] !== -1) continue;
    const comp = nComp++;
    color[seed] = 0; compOf[seed] = comp;
    queue[0] = seed;
    let head = 0, tail = 1;
    while (head < tail) {
      const t = queue[head++];
      const base = t * 3;
      for (let k = 0; k < 3; k++) {
        const e = base + k;
        const a = indices[e], b = indices[base + ((k + 1) % 3)];
        if (a === b) continue;
        const f = link[e] >= 0 ? link[e] : e;
        const partner = e === f ? second[f] : f;
        if (partner < 0) continue; // 开放边：无邻接
        const tb = partner - (partner % 3);
        const kb = partner - tb;
        const a2 = indices[partner], b2 = indices[tb + ((kb + 1) % 3)];
        const other = (partner / 3) | 0;
        if (color[other] !== -1) continue;
        color[other] = (a > b) === (a2 > b2) ? color[t] ^ 1 : color[t];
        compOf[other] = comp;
        queue[tail++] = other;
      }
    }
  }
  result.components = nComp;
  for (let t = 0; t < T; t++) {
    if (color[t] !== 1) continue;
    const o = t * 3 + 1, p = t * 3 + 2;
    const tmp = out[o]; out[o] = out[p]; out[p] = tmp;
    result.flipped++;
  }

  // ── ③ 逐分量取外向 + 各分量包围盒/代表点（最大 x 顶点，位于该分量自身外轮廓上） ──
  const vol6 = new Float64Array(nComp);
  const lo = new Float64Array(nComp * 3).fill(Infinity);
  const hi = new Float64Array(nComp * 3).fill(-Infinity);
  const repX = new Float64Array(nComp).fill(-Infinity), repY = new Float64Array(nComp), repZ = new Float64Array(nComp);
  for (let t = 0; t < T; t++) {
    const c = compOf[t];
    const i0 = out[t * 3] * 3, i1 = out[t * 3 + 1] * 3, i2 = out[t * 3 + 2] * 3;
    const x0 = positions[i0], y0 = positions[i0 + 1], z0 = positions[i0 + 2];
    const x1 = positions[i1], y1 = positions[i1 + 1], z1 = positions[i1 + 2];
    const x2 = positions[i2], y2 = positions[i2 + 1], z2 = positions[i2 + 2];
    vol6[c] += x0 * (y1 * z2 - z1 * y2) + y0 * (z1 * x2 - x1 * z2) + z0 * (x1 * y2 - y1 * x2);
    for (let v = 0; v < 3; v++) {
      const i = out[t * 3 + v] * 3;
      const x = positions[i], y = positions[i + 1], z = positions[i + 2];
      const b = c * 3;
      if (x < lo[b]) lo[b] = x; if (x > hi[b]) { hi[b] = x; if (x > repX[c]) { repX[c] = x; repY[c] = y; repZ[c] = z; } }
      if (y < lo[b + 1]) lo[b + 1] = y; if (y > hi[b + 1]) hi[b + 1] = y;
      if (z < lo[b + 2]) lo[b + 2] = z; if (z > hi[b + 2]) hi[b + 2] = z;
    }
  }
  const negComp = new Uint8Array(nComp);
  for (let c = 0; c < nComp; c++) if (vol6[c] < 0) { negComp[c] = 1; vol6[c] = -vol6[c]; }
  for (let t = 0; t < T; t++) {
    if (!negComp[compOf[t]]) continue;
    const o = t * 3 + 1, p = t * 3 + 2;
    const tmp = out[o]; out[o] = out[p]; out[p] = tmp;
  }

  // ── ④ 嵌套深度（仅多分量时执行）：c 落在 d 内部 ⇒ bbox(c) ⊆ bbox(d)，用包围盒完全包含筛候选
  //      （O(C²) 次六分量比较；候选只可能是真正的嵌套对），再对候选做射线奇偶判定。
  //      连通块数超过 NEST_MAX_COMPONENTS（碎块云）时二重循环本身过重：跳过嵌套分析、全部按外边界计，
  //      nestingChecked=false 如实告知（此时体积与旧导出器的“总量为正”口径同级）。──
  if (nComp > 1 && nComp <= NEST_MAX_COMPONENTS) {
    result.nestingChecked = true;
    // 三角按分量分组（CSR），射线只扫候选分量的三角
    const start = new Int32Array(nComp + 1);
    for (let t = 0; t < T; t++) start[compOf[t] + 1]++;
    for (let c = 0; c < nComp; c++) start[c + 1] += start[c];
    const cursor = start.subarray(0, nComp).slice();
    const trisOf = new Int32Array(T);
    for (let t = 0; t < T; t++) trisOf[cursor[compOf[t]]++] = t;
    const flipComp = (c: number): void => {
      for (let i = start[c]; i < start[c + 1]; i++) {
        const t = trisOf[i];
        const o = t * 3 + 1, p = t * 3 + 2;
        const tmp = out[o]; out[o] = out[p]; out[p] = tmp;
      }
    };
    for (let c = 0; c < nComp; c++) {
      if (vol6[c] === 0) continue; // 零体积分量（纯退化三角）对体积无贡献，不做射线判定
      let depth = 0;
      for (let d = 0; d < nComp; d++) {
        if (d === c) continue;
        if (lo[d * 3] > lo[c * 3] || hi[d * 3] < hi[c * 3] || lo[d * 3 + 1] > lo[c * 3 + 1] || hi[d * 3 + 1] < hi[c * 3 + 1]
          || lo[d * 3 + 2] > lo[c * 3 + 2] || hi[d * 3 + 2] < hi[c * 3 + 2]) continue;
        let parity = -1;
        for (const [dx, dy, dz] of RAY_DIRS) {
          let hits = 0, ambiguous = false;
          for (let i = start[d]; i < start[d + 1] && !ambiguous; i++) {
            const t = trisOf[i];
            const i0 = out[t * 3] * 3, i1 = out[t * 3 + 1] * 3, i2 = out[t * 3 + 2] * 3;
            const hit = rayTri(repX[c], repY[c], repZ[c], dx, dy, dz,
              positions[i0], positions[i0 + 1], positions[i0 + 2], positions[i1], positions[i1 + 1], positions[i1 + 2], positions[i2], positions[i2 + 1], positions[i2 + 2]);
            if (!hit) continue;
            if (hit.nearEdge) { ambiguous = true; break; }
            hits++;
          }
          if (!ambiguous) { parity = hits & 1; break; }
        }
        // 三个方向都打在三角边界附近（退化）：按未嵌套计——不影响封闭 TPMS 网格，极端对称嵌套由测试单独覆盖
        if (parity === 1) depth++;
      }
      if (depth & 1) { flipComp(c); vol6[c] = -vol6[c]; }
    }
  }
  let total = 0;
  for (let c = 0; c < nComp; c++) total += vol6[c];
  result.volume6 = total;
  return result;
}
