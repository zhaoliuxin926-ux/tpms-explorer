/**
 * check_dist_parity.mjs — 跨平台部署产物对拍
 * 替代 GNU 专属 `diff -r -w --strip-trailing-cr`（macOS runner 秒挂根因）。
 * 对拍 `tpms/tpms-platform/dist`（重建产物）与 `docs/platform`（提交/Pages 产物）：
 *   - 递归收集相对路径（统一 `/`、排序），排除 `*.map`；
 *   - 文本扩展名做 EOL 归一后比内容：`\r+\n` → `\n`（覆盖 CRLF 与 Windows Vite HTML
 *     变换残留的 `\r\r\n` 重 CR 伪影，不引入额外换行），再删除残留孤立 `\r`；
 *     其余按二进制 `Buffer.equals` 比对；
 *   - 返回 `{ ok, checkedCount, diffs }`，CLI 退出码 0/1。
 * 纯 Node ESM，零第三方依赖。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..', '..');

const TEXT_EXTS = new Set([
  '.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.webmanifest', '.xml', '.md',
]);

function listRelFiles(root) {
  /** @type {string[]} */
  const out = [];
  const walk = (dir, rel) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const relPath = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(path.join(dir, ent.name), relPath);
      } else if (ent.isFile()) {
        if (ent.name.endsWith('.map')) continue;
        out.push(relPath.replace(/\\/g, '/'));
      }
    }
  };
  walk(root, '');
  out.sort();
  return out;
}

function readComparable(absPath) {
  const buf = fs.readFileSync(absPath);
  const ext = path.extname(absPath).toLowerCase();
  if (TEXT_EXTS.has(ext)) {
    return { text: buf.toString('utf8').replace(/\r+\n/g, '\n').replace(/\r/g, '') };
  }
  return { buf };
}

/**
 * @param {string} distDir 重建产物目录（基准）
 * @param {string} deployedDir 已部署/已提交产物目录
 * @returns {{ ok: boolean, checkedCount: number, diffs: Array<{type: string, file: string}> }}
 */
export function compareDistDirs(distDir, deployedDir) {
  const filesA = listRelFiles(distDir);
  const filesB = listRelFiles(deployedDir);
  const setA = new Set(filesA);
  const setB = new Set(filesB);
  /** @type {Array<{type: string, file: string}>} */
  const diffs = [];
  for (const f of filesA) {
    if (!setB.has(f)) diffs.push({ type: 'missing-in-deployed', file: f });
  }
  for (const f of filesB) {
    if (!setA.has(f)) diffs.push({ type: 'extra-in-deployed', file: f });
  }
  let checkedCount = 0;
  for (const f of filesA) {
    if (!setB.has(f)) continue;
    checkedCount += 1;
    const a = readComparable(path.join(distDir, f));
    const b = readComparable(path.join(deployedDir, f));
    const same = a.text !== undefined && b.text !== undefined
      ? a.text === b.text
      : a.buf.equals(b.buf);
    if (!same) diffs.push({ type: 'content', file: f });
  }
  return { ok: diffs.length === 0, checkedCount, diffs };
}

const FIX_COMMAND = '本地修复: cd tpms/tpms-platform && npx vite build && cd ../.. '
  + '&& rm -rf docs/platform && cp -r tpms/tpms-platform/dist docs/platform '
  + '&& find docs/platform -name "*.map" -delete';

function main(argv) {
  const distDir = path.resolve(REPO, argv[0] || 'tpms/tpms-platform/dist');
  const deployedDir = path.resolve(REPO, argv[1] || 'docs/platform');
  if (!fs.existsSync(distDir) || !fs.existsSync(deployedDir)) {
    console.error(`::error::对拍目录缺失 dist=${distDir} deployed=${deployedDir}`);
    process.exit(1);
  }
  const { ok, checkedCount, diffs } = compareDistDirs(distDir, deployedDir);
  if (ok) {
    console.log(`docs/platform 与重建产物一致 (${checkedCount} files)`);
    process.exit(0);
  }
  console.error('::error::docs/platform 与源码重建产物不一致——Pages 正在部署陈旧产物。');
  console.error(FIX_COMMAND);
  for (const d of diffs.slice(0, 30)) {
    console.error(`  [${d.type}] ${d.file}`);
  }
  if (diffs.length > 30) console.error(`  … 其余 ${diffs.length - 30} 条未列出`);
  process.exit(1);
}

const isCliMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCliMain) {
  main(process.argv.slice(2));
}
