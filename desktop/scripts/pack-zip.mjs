/**
 * desktop/scripts/pack-zip.mjs — 便携绿色包压缩（gitignored 产物）
 * 将 desktop/release/win-unpacked/ 压成 desktop/release/TPMS-Explorer-v*-win-x64.zip
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.resolve(__dirname, '..');
const UNPACKED = path.join(DESKTOP, 'release', 'win-unpacked');
const RELEASE = path.join(DESKTOP, 'release');

function version() {
  try {
    const pkg = JSON.parse(readFileSync(path.join(DESKTOP, 'package.json'), 'utf8'));
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function main() {
  if (!existsSync(UNPACKED)) {
    throw new Error(`未找到 ${UNPACKED}（先 npm run desktop:build:dir）`);
  }
  mkdirSync(RELEASE, { recursive: true });
  const zipName = `TPMS-Explorer-v${version()}-win-x64.zip`;
  const zipPath = path.join(RELEASE, zipName);
  // Windows：PowerShell Compress-Archive（参数数组，无 shell 拼接）
  const ps = [
    '-NoProfile', '-NonInteractive', '-Command',
    `Compress-Archive -Path '${UNPACKED}\\*' -DestinationPath '${zipPath}' -Force`,
  ];
  const r = spawnSync('powershell.exe', ps, { shell: false, encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error(`Compress-Archive 失败:\n${r.stdout || ''}\n${r.stderr || ''}`);
  }
  const st = statSync(zipPath);
  console.log(`✓ ${zipPath} (${st.size.toLocaleString()} bytes)`);
}

try {
  main();
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
