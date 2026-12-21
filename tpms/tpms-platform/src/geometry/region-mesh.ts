import type { TpmType } from '../types';
import { regionWeight } from '../core/region-grad';
import { getDefaultWeights, getTpmsFunction } from '../core/tpms-functions';
import { marchingTetrahedra } from './marching-tetrahedra';

/** Shared clipped field in the MT domain [-1, 1]³. Each family supplies its own weights. */
export function buildRegionField(outerType: TpmType, innerType: TpmType, rSplit: number, blend: number, periods: number, R: number) {
  const invKP = 1 / (periods * Math.PI);
  const rb = 1 - 0.5 / R; // Half-cell inset to keep the extracted surface inside the cube.
  const fA = getTpmsFunction(outerType), wA = getDefaultWeights(outerType);
  const fB = getTpmsFunction(innerType), wB = getDefaultWeights(innerType);
  return (X: number, Y: number, Z: number): number => {
    const s = regionWeight(Math.hypot(X, Y), rSplit, blend);
    const mx = X / invKP, my = Y / invKP, mz = Z / invKP;
    const v = s * fA(mx, my, mz, wA) + (1 - s) * fB(mx, my, mz, wB);
    return Math.max(v, Math.abs(X) - rb, Math.abs(Y) - rb, Math.abs(Z) - rb);
  };
}

/** Shared geometry and millimetre scale for Web and CLI region STL exports. */
export function buildRegionMesh(outerType: TpmType, innerType: TpmType, rSplit: number, blend: number, periods: number, R: number) {
  const field = buildRegionField(outerType, innerType, rSplit, blend, periods, R);
  const mt = marchingTetrahedra(field, R);
  // Drop triangles whose vertices coincide at the audit weld tolerance (δ=1e-6).
  {
    const Pm = mt.positions, D = 1e6;
    const weldMap = new Map<string, number>();
    const remap = new Int32Array(Pm.length / 3);
    let wCount = 0;
    for (let v = 0; v < remap.length; v++) {
      const key = Math.round(Pm[v * 3] * D) + ',' + Math.round(Pm[v * 3 + 1] * D) + ',' + Math.round(Pm[v * 3 + 2] * D);
      let id = weldMap.get(key);
      if (id === undefined) { id = wCount++; weldMap.set(key, id); }
      remap[v] = id;
    }
    const keep: number[] = [];
    for (let t = 0; t < mt.indices.length; t += 3) {
      const a = remap[mt.indices[t]], b = remap[mt.indices[t + 1]], c = remap[mt.indices[t + 2]];
      if (a === b || b === c || a === c) continue;
      keep.push(mt.indices[t], mt.indices[t + 1], mt.indices[t + 2]);
    }
    mt.indices = Uint32Array.from(keep);
    mt.triCount = keep.length / 3;
  }
  let vol6 = 0;
  const Pp = mt.positions, Ii = mt.indices;
  for (let t = 0; t < Ii.length; t += 3) {
    const i0 = Ii[t] * 3, i1 = Ii[t + 1] * 3, i2 = Ii[t + 2] * 3;
    vol6 += Pp[i0] * (Pp[i1 + 1] * Pp[i2 + 2] - Pp[i1 + 2] * Pp[i2 + 1])
      + Pp[i0 + 1] * (Pp[i1 + 2] * Pp[i2] - Pp[i1] * Pp[i2 + 2])
      + Pp[i0 + 2] * (Pp[i1] * Pp[i2 + 1] - Pp[i1 + 1] * Pp[i2]);
  }
  const volN = Math.abs(vol6) / 6;
  return {
    positions: mt.positions, normals: mt.normals, indices: mt.indices, triCount: mt.triCount,
    porosity: Math.max(0, Math.min(1, 1 - volN / 8)),   // Unit-domain cube volume is 8.
    signedVolumeSign: Math.sign(vol6),
    scaleMm: periods / 2,                              // Domain width 2 maps to periods mm.
  };
}
