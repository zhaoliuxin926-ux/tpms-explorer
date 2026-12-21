// node tpms/.verify/scenario_contract_check.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, unlinkSync, writeFileSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cli = path.join(root, 'tpms', 'agent', 'tpms.mjs');
const reference = path.join(root, 'tpms', 'agent', 'examples', 'gyroid-g60-reference.json');
const dir = mkdtempSync(path.join(tmpdir(), 'tpms-scenario-contract-'));
const write = (name, data) => writeFileSync(path.join(dir, name), JSON.stringify(data), 'utf8');
function run(code, ...args) {
  const r = spawnSync(process.execPath, [cli, ...args, '--json'], {
    cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 180_000,
  });
  if (r.error) throw r.error;
  assert.equal(r.status, code, args.join(' ') + ': ' + r.stderr.slice(-600));
  return JSON.parse(r.stdout);
}
function stlMetrics(buf) {
  const count = buf.readUInt32LE(80);
  assert(count > 0 && buf.length === 84 + 50 * count, 'invalid binary STL');
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const p = new Float64Array(9);
  let v6 = 0;
  for (let n = 0; n < count; n++) {
    for (let j = 0; j < 9; j++) {
      const v = buf.readFloatLE(96 + 50 * n + 4 * j);
      assert(Number.isFinite(v));
      p[j] = v;
      lo[j % 3] = Math.min(lo[j % 3], v); hi[j % 3] = Math.max(hi[j % 3], v);
    }
    const [a,b,c,d,e,f,g,h,i] = p;
    v6 += a*(e*i-f*h) + b*(f*g-d*i) + c*(d*h-e*g);
  }
  return { span: hi.map((v, i) => v-lo[i]), volume: Math.abs(v6) / 6 };
}
try {
  const base = { type: 'gyroid', porosity: .65, material: 'tc4', periods: 4, resolution: 48 };
  for (const [i,tolerance] of ['bad', null, 0, .201].entries()) {
    const filename = 'bad-' + i + '.json';
    write(filename, { ...base, tolerance, out: 'unexpected-verify.stl' });
    const bad = run(3, 'verify', '--design', filename);
    assert.equal(bad.stage, 'parameter');
    assert(bad.paramErrors.some(x => x.includes('tolerance')));
    assert(!existsSync(path.join(dir, 'unexpected-verify.stl')));
  }
  write('tight-verify.json', { ...base, tolerance: 1e-8, out: 'verify-audit.stl' });
  const verified = run(0, 'verify', '--design', 'tight-verify.json');
  const pv = verified.attempts.at(-1).checks.porosity_deviation;
  assert.equal(pv.effectiveTolerance, .03);
  assert.equal(pv.requestedTolerance, 1e-8);
  assert.equal(pv.withinRequestedTolerance, false);
  assert.equal(pv.pass, true);
  console.log('PASS verify validates tolerance and separates the 3pp gate from the user request');

  write('reject.json', { ...base, tolerance: 0.01, out: 'rejected' });
  const reject = run(3, 'scenario', '--design', 'reject.json');
  assert.equal(reject.stage, 'porosity_deviation');
  assert.equal(reject.porosityAcceptance.enforced, true);
  assert.equal(reject.porosityAcceptance.pass, false);
  assert.deepEqual(reject.files, []);
  assert(!readdirSync(dir).some(name => name.startsWith('rejected.')));
  console.log('PASS explicit out-of-tolerance scenario writes no delivery artifacts');

  const result = run(0, 'scenario', '--design', reference);
  assert.equal(result.porosityAcceptance.pass, true);
  assert.equal(result.porosityAcceptance.enforced, true);
  assert.equal(result.design.specimenSizeMm, 20);
  assert.equal(result.design.cellSizeMm, 2.5);
  assert(Number.isFinite(result.geometry.voxelIsoUsed));
  assert.deepEqual(Object.values(result.geometry.watertight), [0,0,0]);
  assert.equal(result.files.length, 2);
  const [stl, inp] = result.files;
  for (const { path: f, bytes, sha256_16 } of [stl, inp]) {
    const data = readFileSync(path.join(dir, f));
    assert.equal(data.length, bytes);
    assert.equal(createHash('sha256').update(data).digest('hex').slice(0,16), sha256_16);
  }
  const actual = stlMetrics(readFileSync(path.join(dir, stl.path)));
  for (const span of actual.span) assert(Math.abs(span-20) <= .4);
  assert(Math.abs(1-actual.volume/8000-result.geometry.meshPorosity) < 2e-5);
  const md = readFileSync(path.join(dir,'gyroid-g60-reference.report.md'),'utf8');
  assert(md.includes('分别求解等值参数') && !md.includes('同一 iso'));
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir,'gyroid-g60-reference.report.json'),'utf8')), result);
  console.log('PASS Gyroid 60%: measured porosity ' + (result.geometry.meshPorosity*100).toFixed(3) +
    '%, STL XYZ ' + actual.span.map(x => x.toFixed(3)).join(' / ') + ' mm, STL/INP hashes verified');

  const mesh = run(0, 'mesh', '--type', 'gyroid', '--porosity', '0.65', '--periods', '4',
    '--resolution', '48', '--specimen-size', '20', '--out', path.join(dir,'mesh-scale.stl'));
  assert.equal(mesh.specimenSizeMm, 20);
  assert(Math.abs(mesh.scaleMmPerWc - 20/(2*Math.PI)) < 1e-12);
  for (const span of stlMetrics(readFileSync(path.join(dir,'mesh-scale.stl'))).span) assert(Math.abs(span-20) <= .4);
  console.log('PASS mesh metadata and all three STL dimensions share the scale');
} finally {
  for (const name of readdirSync(dir)) unlinkSync(path.join(dir, name));
  rmdirSync(dir);
}
