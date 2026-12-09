/**
 * cli-flags.ts — 界面高级配置 → CLI 参数序列化（v1.5-R1 单源）
 * 供 runtime-adapter / export-controller / scaffold-sim-controller / 单测共同导入。
 * 与 tpms/agent/tpms.mjs parseIsoGrad / parseHybrid 同口径；不支持组合显式 fail-closed。
 */
import type { AppState } from '../types';

/** CLI --iso-grad 严格白名单（防注入） */
export const ISO_GRAD_RE = /^-?\d+(?:\.\d+)?(?:,-?\d+(?:\.\d+)?){1,5}(?:@\d+(?:\.\d+)?)?$/;

/** CLI --hybrid 严格白名单（防注入） */
export const HYBRID_RE = /^[a-z0-9_-]{1,32}(?::(?:linear|sigmoid)(?::-?\d+(?:\.\d+)?(?::\d+(?:\.\d+)?(?::(?:x|y|z|radial))?)?)?)?$/i;

export type CliAdvancedFlags =
  | { ok: true; isoGrad?: string; hybrid?: string }
  | { ok: false; reason: string };

/**
 * 序列化界面高级配置为 CLI --iso-grad / --hybrid。
 * 不支持的组合显式拒绝，绝不静默退化成均匀几何。
 */
export function serializeCliAdvancedFlags(s: AppState): CliAdvancedFlags {
  if (s.type === 'custom') {
    return {
      ok: false,
      reason: '本机 CLI 引擎不支持自定义公式，请改用内置 26 族或常规浏览器导出',
    };
  }
  if (s.endplateMm > 0) {
    return {
      ok: false,
      reason: '本机 CLI 网格暂不含加载端板，请先将端板厚度调回 0 或改用常规浏览器导出',
    };
  }
  const isoOn = !!s.isoGrad?.enabled;
  const hybOn = !!s.hybrid?.enabled;
  if (isoOn && hybOn) {
    return {
      ok: false,
      reason: 'CLI 暂不支持同时启用轴向梯度与双族混合，请关闭其一',
    };
  }
  if ((isoOn || hybOn) && s.structureMode !== 'solid_network') {
    return {
      ok: false,
      reason: 'CLI 的 --iso-grad / --hybrid 仅支持实体网络 solid_network 模式',
    };
  }
  const exploratory: Array<[boolean, string]> = [
    [!!s.manifold?.kind && s.manifold.kind !== 'identity', '空间映射 manifold'],
    [!!s.stress?.preset && s.stress.preset !== 'none', '应力场引导 stress'],
    [!!s.hierarchical?.enabled, '多级分形 hierarchical'],
    [!!s.neural?.enabled, '隐式神经场 neural'],
  ];
  const on = exploratory.filter(([f]) => f).map(([, n]) => n);
  if (on.length) {
    return {
      ok: false,
      reason: `CLI 暂不支持探索场：${on.join('、')}——请关闭后仅用常规/梯度/混合设计`,
    };
  }

  const out: { ok: true; isoGrad?: string; hybrid?: string } = { ok: true };
  if (isoOn) {
    const isoGrad = `${s.isoGrad.hard},0,${s.isoGrad.soft}@${s.isoGrad.band}`;
    if (!ISO_GRAD_RE.test(isoGrad)) {
      return { ok: false, reason: 'isoGrad 参数非法（数值越界或格式错误）' };
    }
    out.isoGrad = isoGrad;
  }
  if (hybOn) {
    const hybrid = `${s.hybrid.typeB}:${s.hybrid.blendFunction}:${s.hybrid.blendCenter}:${s.hybrid.blendWidth}:${s.hybrid.axis}`;
    if (!HYBRID_RE.test(hybrid)) {
      return { ok: false, reason: 'hybrid 参数非法（typeB/blend/axis 越界）' };
    }
    out.hybrid = hybrid;
  }
  return out;
}

/** 算例名后缀：开启梯度/混合时追加可辨识片段（满足 SCAFFOLD_NAME_RE） */
export function scaffoldNameSuffix(s: AppState): string {
  if (s.isoGrad?.enabled) return '-grad';
  if (s.hybrid?.enabled) return `-hyb-${s.hybrid.typeB}`;
  return '';
}
