import type { AppState, FrameTier, FrameMeta } from '../types';

/**
 * Geometry 结果 LRU 缓存：参数回退时瞬间恢复。
 * 【2026-12-20 第三轮 T2】条目自带版本字段（FrameMeta：实际 R / 档位 / iso 来源 / 校正状态 + mmPerWc 尺度）：
 * 命中时逐项核对，不能仅凭键里相同的 R 认定版本一致。
 */
export interface GeoCacheEntry extends FrameMeta {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  vertCount: number;
  faceCount: number;
  /** Worker-side observables needed to restore stats on a cache hit. */
  porosityEstimate: number;
  meshSolidFraction: number | null;
  /** 网格是否闭合（统一绕向时的边配对）；false 时 meshSolidFraction 只是估计 */
  meshClosed?: boolean;
  isoUsed: number;
  surfaceArea?: number;
  envelopeVolume?: number;
  /** 该帧指标所用的 wc→mm 因子（外部容器 = domain.scale/π；内建容器 = effectiveMmFactor） */
  mmPerWc: number;
}

const TIER_RANK: Record<FrameTier, number> = { preview: 0, l2: 1, hd: 2, export: 3 };
/** 档位序：数值越大越正式（preview < l2 < hd < export） */
export function frameTierRank(tier: FrameTier): number {
  return TIER_RANK[tier];
}

/**
 * 缓存条目是否对得上当前请求：实际 R、iso 与 mm 尺度都必须与请求一致。
 * 版本字段缺失或不相符即视为过期（调用方删除重算），不得复用。
 */
export function cachedFrameValid(
  e: GeoCacheEntry | undefined,
  R: number,
  mmPerWc: number,
): e is GeoCacheEntry {
  return !!e
    && e.resolution === R
    && Number.isFinite(e.isoUsed)
    && typeof e.mmPerWc === 'number'
    && Number.isFinite(e.mmPerWc)
    && Math.abs(e.mmPerWc - mmPerWc) <= 1e-12 * Math.max(1, Math.abs(mmPerWc));
}

export const geoCache = new Map<string, GeoCacheEntry>();
/** 条数上限（历史契约）；再叠加字节预算防 HD 网格把内存吃满 */
export const MAX_GEO_CACHE = 12;
/** 12 条 R96 HD 网格可达数百 MB——按字节淘汰，至少保留 1 条（当前几何） */
export const MAX_GEO_CACHE_BYTES = 256 * 1024 * 1024;

function entryBytes(e: GeoCacheEntry): number {
  return e.positions.byteLength + e.normals.byteLength + e.indices.byteLength;
}

function totalBytes(): number {
  let n = 0;
  for (const e of geoCache.values()) n += entryBytes(e);
  return n;
}

/** LRU 写入 + 条数/字节双预算淘汰（调用方勿再手写 size 淘汰） */
export function geoCacheSet(key: string, entry: GeoCacheEntry): void {
  geoCache.delete(key);
  geoCache.set(key, entry);
  while (geoCache.size > 1 && (geoCache.size > MAX_GEO_CACHE || totalBytes() > MAX_GEO_CACHE_BYTES)) {
    const oldest = geoCache.keys().next().value;
    if (oldest === undefined) break;
    geoCache.delete(oldest);
  }
}

/** 命中后移到队尾（纯 LRU 刷新，不改内容） */
export function geoCacheTouch(key: string): void {
  const e = geoCache.get(key);
  if (!e) return;
  geoCache.delete(key);
  geoCache.set(key, e);
}

export function cacheKey(s: Readonly<AppState>, R: number): string {
  const m = s.manifold;
  // SW 段（批六 UI 独立尺寸）：wc 几何不随总宽变，但缓存条目携带 worker 按生效因子
  // 算好的 mm 口径指标（surfaceArea/envelopeVolume）——宽度变更必须整键失效重算，
  // 否则命中旧因子指标静默错误。geometryStateKey 经本函数自动继承（任务流 stale 指纹）。
  return `${s.type}|${s.model}|${s.cellSize}|${R}|${s.porosity}|${s.structureMode}|${s.containerShape}|${s.thickness}|${s.gradientDir}|${s.isoGrad.enabled ? `IG${s.isoGrad.hard}/${s.isoGrad.soft}b${s.isoGrad.band}` : ''}|${s.hybrid.enabled ? `H${s.hybrid.typeB}@${s.hybrid.axis}c${s.hybrid.blendCenter}w${s.hybrid.blendWidth}f${s.hybrid.blendFunction}` : ''}|${s.customFormula}|${s.weights.join(',')}|EP${s.endplateMm}|SW${s.specimenSizeMm ?? 'auto'}|M${m.kind}r${m.radius}s${m.scale}a${m.axis}|${s.stress.preset !== 'none' ? `SD${s.stress.preset}s${s.stress.strength}a${s.stress.anisotropy}` : ''}|${s.hierarchical.enabled ? `HR${s.hierarchical.microType}n${s.hierarchical.frequency}l${s.hierarchical.amplitude}` : ''}|${s.neural.enabled ? `NR${s.neural.z.map((v) => v.toFixed(2)).join(',')}` : ''}`;
}
