/**
 * app-context.ts — 主应用共享可变状态（M2 解耦单源）
 * ES export let 活绑定：import 侧可直接读；写入须调 setter。
 * 仅供 controllers/* 与 main.ts 消费；禁止在其中放业务逻辑。
 */
import type * as THREE from 'three';
import type { PhononicResult } from '../physics/phononic-bandgap';

export let baseGeo: THREE.BufferGeometry | null = null;
export function setBaseGeo(g: THREE.BufferGeometry | null): void { baseGeo = g; }

export let lastIsoUsed = 0;
export function setLastIsoUsed(v: number): void { lastIsoUsed = v; }

export let nlRebuildWaiters: Array<() => void> = [];
export function setNlRebuildWaiters(v: Array<() => void>): void { nlRebuildWaiters = v; }
export function takeNlRebuildWaiters(): Array<() => void> {
  const w = nlRebuildWaiters; nlRebuildWaiters = []; return w;
}

export let nlPendingExport: { fmt: 'stl' | '3mf'; name?: string } | null = null;
export function setNlPendingExport(v: { fmt: 'stl' | '3mf'; name?: string } | null): void { nlPendingExport = v; }

export let caeOverlayGroup: THREE.Group | null = null;
export function setCaeOverlayGroup(g: THREE.Group | null): void { caeOverlayGroup = g; }

export let lastMicroTort: string | null = null;
export function setLastMicroTort(v: string | null): void { lastMicroTort = v; }
export let lastMicroStiff: string | null = null;
export function setLastMicroStiff(v: string | null): void { lastMicroStiff = v; }
export let lastPhysicsMetrics: { anisotropy: number } | null = null;
export function setLastPhysicsMetrics(v: { anisotropy: number } | null): void { lastPhysicsMetrics = v; }
export let lastImpactStats: { peakG: number; ms: number; energy: number } | null = null;
export function setLastImpactStats(v: { peakG: number; ms: number; energy: number } | null): void { lastImpactStats = v; }

export let lastPhonon: PhononicResult | null = null;
export function setLastPhonon(v: PhononicResult | null): void { lastPhonon = v; }
