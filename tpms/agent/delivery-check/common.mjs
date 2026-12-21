// delivery-check/common.mjs —— 交付验收工具公共件：检查项构造、材料表镜像、判定汇总、清单路径安全。
// 只依赖 Node 内置模块；不加载平台核心/求解器/浏览器/网络。
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

export const TOOL_VERSION = '1.1.0';   // 1.1.0（2026-12-21）：Web 交付包新增外部 STL 容器包与圆柱容器包的验收（此前退出 4）

/** 基体材料表：镜像自 gibson-ashby.ts（BASE_MODULUS / BASE_YIELD_STRENGTH）与 tpms.mjs（POISSON_BY_MATERIAL）。
 *  两处若有改动须同步本表——check_delivery_test.mjs 对源码逐项钉死，防镜像漂移。 */
export const MATERIALS = Object.freeze({
  tc4: { label: 'Ti-6Al-4V', modulusGPa: 110, poisson: 0.34, yieldMPa: 880 },
  polymer: { label: 'PLLA/PLA', modulusGPa: 3.5, poisson: 0.4, yieldMPa: 50 },
  thermal: { label: '高导热复合材料(≈Al-SiC)', modulusGPa: 70, poisson: 0.3, yieldMPa: 300 },
});

/** 强度侧有 FEA 标定（Rp0.2 与平台应力双口径）的曲面族——镜像自 gibson-ashby.ts FEA_STRENGTH 的键。
 *  这些族的 yieldStrength 必须标为 Rp0.2；其余族为 Gibson-Ashby 经验估计、平台应力无模型。 */
export const FEA_STRENGTH_FAMILIES = Object.freeze(['gyroid']);

export const sha16 = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 16);

/** 检查项：稳定 ID + 状态 + 实测/期望/单位/容差/来源/原因/下一步 */
export const mk = (id, title, status, info = {}) => ({ id, title, status, ...info });

const WIN_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

/** 清单成员名只允许“单段普通文件名”。返回 null=可用，否则为拒绝原因。 */
export function memberNameProblem(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 255) return '名称须为 1~255 字符的字符串';
  if (name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
    if (/^[A-Za-z]:[\\/]/.test(name) || /^[\\/]/.test(name) || name.startsWith('\\\\')) return '绝对路径（含盘符或根）——只允许入口文件所在目录内的文件名';
    return '含路径分隔符或目录引用（只允许入口文件同目录下的文件名）';
  }
  if (/^[A-Za-z]:$/.test(name) || name.startsWith('~')) return '含盘符或用户目录前缀（绝对路径）';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(name)) return '含控制字符';
  if (WIN_RESERVED.test(name)) return 'Windows 保留设备名';
  if (name.endsWith('.') || name.endsWith(' ')) return '以点或空格结尾（Windows 会静默归一化）';
  return null;
}

/** 把清单成员名安全地解析到 entryDir 内；返回 { file } 或 { problem }。不跟随指向目录外的链接。 */
export function resolveMember(entryDirReal, name) {
  const problem = memberNameProblem(name);
  if (problem) return { problem };
  const file = path.join(entryDirReal, name);
  let st;
  try { st = lstatSync(file); } catch (e) { return { problem: `无法访问（${e.code ?? e.message}）`, file }; }
  if (st.isSymbolicLink()) return { problem: '是符号链接/Junction（可能指向目录外）', file };
  if (!st.isFile()) return { problem: '不是普通文件', file };
  return { file, size: st.size };
}

/** 汇总判定：任一 fail → 不合格(3)；否则任一 unsupported → 超出范围/证据不足(4)；否则通过(0)。 */
export function summarize(checks) {
  const counts = { pass: 0, fail: 0, warn: 0, not_applicable: 0, unsupported: 0 };
  for (const c of checks) counts[c.status]++;
  const verdict = counts.fail ? 'fail' : counts.unsupported ? 'unsupported' : 'pass';
  return { counts, verdict, exitCode: counts.fail ? 3 : counts.unsupported ? 4 : 0 };
}

export class BudgetError extends Error {
  constructor(message) { super(message); this.name = 'BudgetError'; }
}
