/**
 * desktop/scripts/bundle-core.mjs — 预打包 TPMS 核心为单文件 ESM（M3/P1 独立包）
 *
 * 导出符号清单单源：复用 tpms/agent/core-loader.mjs 的 buildCoreEntryCode()，
 * 严禁手抄第二份清单。
 * 产物：desktop/generated/tpms-core.bundle.mjs（gitignored）
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(DESKTOP, '..');
const PLATFORM = path.join(REPO_ROOT, 'tpms', 'tpms-platform');
const OUT_DIR = path.join(DESKTOP, 'generated');
const OUT_FILE = path.join(OUT_DIR, 'tpms-core.bundle.mjs');

async function main() {
  // 同源复用导出符号清单
  const loaderUrl = pathToFileURL(path.join(REPO_ROOT, 'tpms', 'agent', 'core-loader.mjs')).href;
  const { buildCoreEntryCode } = await import(loaderUrl);
  const entryCode = buildCoreEntryCode(PLATFORM);

  mkdirSync(OUT_DIR, { recursive: true });
  const entryFile = path.join(OUT_DIR, '.core-entry.ts');
  writeFileSync(entryFile, entryCode, 'utf8');

  // rolldown：tpms-platform 的 vite 传递依赖。路径含空格时 Windows 需引号包裹；
  // 全部路径为构建期常量（非用户输入），与 core-loader 运行时打包同一模式。
  const bin = path.join(PLATFORM, 'node_modules', '.bin', process.platform === 'win32' ? 'rolldown.cmd' : 'rolldown');
  if (!existsSync(bin)) {
    throw new Error(`rolldown 不存在：${bin}（先 cd tpms/tpms-platform && npm install）`);
  }
  const cmdLine = `"${bin}" "${entryFile}" --format esm --file "${OUT_FILE}"`;
  const r = spawnSync(cmdLine, {
    shell: true,
    encoding: 'utf8',
    cwd: PLATFORM,
  });
  try { rmSync(entryFile, { force: true }); } catch { /* ignore */ }
  if (r.status !== 0) {
    throw new Error(`rolldown 打包失败:\n${r.stdout || ''}\n${r.stderr || ''}`);
  }
  const { statSync } = await import('node:fs');
  const st = statSync(OUT_FILE);
  console.log(`✓ tpms-core.bundle.mjs → ${OUT_FILE} (${st.size.toLocaleString()} bytes)`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
