/**
 * state-helpers.ts — 从 main.ts 抽出的纯/近纯工具函数（M2 解耦）
 * meshCont / fieldAvailable 依赖经 setter 注入；其余纯函数。
 */
import type { AppState, ColoringMode } from '../types';
import { effectiveMmFactor } from './units';
import { cacheKey } from '../geometry/geo-cache';

// meshCont 状态（由 main.ts 注入 getter）
let meshContGetter: () => { tris: number; name: string; scale: number; blend: number; hash: string } | null = () => null;
export function setMeshContGetter(fn: () => { tris: number; name: string; scale: number; blend: number; hash: string } | null): void {
  meshContGetter = fn;
}

// fieldAvailable 依赖 lastIsoUsed/baseGeo（由 main.ts 注入）
let fieldAvailableFn: (s: AppState) => boolean = () => true;
export function setFieldAvailableFn(fn: (s: AppState) => boolean): void {
  fieldAvailableFn = fn;
}

export function effMm(s: Readonly<AppState>): number {
  return effectiveMmFactor(s.cellSize, s.specimenSizeMm);
}

export function effWidthMm(s: Readonly<AppState>): number {
  return s.specimenSizeMm ?? s.cellSize;
}

export function meshContTag(): string {
  const meshCont = meshContGetter();
  // 【2026-12-20 第三轮】键里带内容指纹：只凭三角数/文件名/scale 区分不了「同名、同三角数、同最长边、
  // 不同形状」的两个容器——第二个会命中第一个的缓存几何。
  return meshCont ? `|MC${meshCont.tris}:${meshCont.hash}:${meshCont.scale}:${meshCont.blend}` : '';
}

export function effectiveColoring(s: AppState): ColoringMode {
  if (s.coloring === 'field' && !fieldAvailableFn(s)) return 'elevation';
  if (s.coloring === 'stress_vm' && s.stress.preset === 'none') return 'elevation';
  return s.coloring;
}

export function buildRequestKey(s: Readonly<AppState>, resolution: number): string {
  return `${cacheKey(s, resolution)}${meshContTag()}|C${effectiveColoring(s)}`;
}

export function geometryStateKey(s: Readonly<AppState>): string {
  return cacheKey(s, 0) + meshContTag();
}
