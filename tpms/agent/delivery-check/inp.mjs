// delivery-check/inp.mjs —— Abaqus INP（本项目 C3D8 体素压缩模板）流式读回。
// 零依赖；逐行读取（readline），不整文件拆分常驻。范围=本项目模板关键字；其余关键字记为 unknown，
// 由调用方判为“超出支持范围”。只还原文件实况（关键字/记录），不补约束、不做可解性推断。
import { createReadStream, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { BudgetError } from './common.mjs';

export const INP_LIMITS = Object.freeze({ maxBytes: 1024 ** 3, maxNodes: 8_000_000, maxElements: 8_000_000, maxSetEntries: 40_000_000 });

/** 本项目 INP 模板会出现的关键字（abaqus-inp-exporter.ts）；其余关键字记为 unknown，由调用方判为“超出支持范围” */
export const TEMPLATE_KEYWORDS = Object.freeze(['HEADING', 'NODE', 'ELEMENT', 'NSET', 'SOLID SECTION', 'MATERIAL', 'ELASTIC',
  'STEP', 'STATIC', 'BOUNDARY', 'OUTPUT', 'ELEMENT OUTPUT', 'NODE OUTPUT', 'END STEP']);

function parseKeyword(line) {
  const parts = line.split(',').map((s) => s.trim());
  const params = {};
  for (const p of parts.slice(1)) {
    if (!p) continue;
    const eq = p.indexOf('=');
    if (eq < 0) params[p.toUpperCase()] = true;
    else params[p.slice(0, eq).trim().toUpperCase()] = p.slice(eq + 1).trim();
  }
  return { name: parts[0].slice(1).trim().toUpperCase(), params };
}

// 按宽度成倍扩容的定长 typed array（避免 JS 数组存百万级数值）
function dyn(Type, width, cap = 1 << 14) {
  let a = new Type(cap * width), n = 0;
  return {
    get array() { return a.subarray(0, n * width); },
    get count() { return n; },
    push(values) {
      if (n >= cap) { cap *= 2; const g = new Type(cap * width); g.set(a); a = g; }
      for (let i = 0; i < width; i++) a[n * width + i] = values[i];
      n++;
    },
  };
}

/**
 * @param {string} file INP 绝对路径
 * @returns {Promise<object>} 关键字序列、节点/单元/集合/材料/边界/步与输出的读回结果
 */
export async function readInp(file) {
  const size = statSync(file).size;
  if (size > INP_LIMITS.maxBytes) throw new BudgetError(`INP ${size} 字节超过读取上限 ${INP_LIMITS.maxBytes}（1 GiB）`);
  const r = {
    keywords: [], unknownKeywords: [], malformed: [], continuationLines: 0, heading: null,
    elemType: null, elset: null, sectionMaterial: null, materials: [], elastic: [], elasticUnsupported: null,
    nodeIds: dyn(Float64Array, 1), nodeXyz: dyn(Float64Array, 3), nodeIndexById: new Map(), duplicateNodeIds: 0,
    elemConn: dyn(Uint32Array, 8), elemIds: dyn(Float64Array, 1), elemTypeCounts: {}, elemBadArity: 0,
    nsets: new Map(), nsetGenerate: [], setEntries: 0,
    boundary: [], boundaryUnsupported: [],
    outputs: { field: { element: new Set(), node: new Set() }, history: { node: new Map() }, unknown: 0 },
  };
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  let kw = null, lineNo = 0, outputKind = null;
  for await (const raw of rl) {
    lineNo++;
    const line = raw.trim();
    if (!line || line.startsWith('**')) continue;
    if (line.startsWith('*')) {
      const k = parseKeyword(line);
      kw = { ...k, lineNo, dataLines: 0 };
      r.keywords.push(kw);
      if (!TEMPLATE_KEYWORDS.includes(k.name)) r.unknownKeywords.push(k.name);
      if (k.name === 'ELEMENT') {
        r.elemTypeCounts[k.params.TYPE ?? '?'] = (r.elemTypeCounts[k.params.TYPE ?? '?'] ?? 0) + 1;
        if (k.params.TYPE && k.params.TYPE.toUpperCase() === 'C3D8') r.elemType = 'C3D8';
        if (k.params.ELSET) r.elset = k.params.ELSET.toUpperCase();
      }
      if (k.name === 'NSET' && k.params.GENERATE !== undefined) r.nsetGenerate.push(k.params.NSET ?? '?');
      if (k.name === 'SOLID SECTION') r.sectionMaterial = k.params.MATERIAL ? k.params.MATERIAL.toUpperCase() : null;
      if (k.name === 'MATERIAL') r.materials.push((k.params.NAME ?? '').toUpperCase());
      if (k.name === 'ELASTIC' && (k.params.TYPE !== undefined || k.params.DEPENDENCY !== undefined)) r.elasticUnsupported = k.params.TYPE ?? 'DEPENDENCY';
      if (k.name === 'OUTPUT') {
        // 输出种类是后续 *ELEMENT OUTPUT / *NODE OUTPUT 的上下文：挂在状态变量而非关键字块上
        outputKind = k.params.FIELD !== undefined ? 'field' : k.params.HISTORY !== undefined ? 'history' : null;
        if (!outputKind) r.outputs.unknown++;
      }
      if (k.name === 'STEP' || k.name === 'END STEP') outputKind = null;
      continue;
    }
    kw.dataLines++;
    if (line.endsWith(',')) r.continuationLines++;
    const f = line.split(',').map((s) => s.trim());
    if (kw.name === 'HEADING' && r.heading === null) r.heading = line; // 模板身份：首行标题
    switch (kw.name) {
      case 'NODE': {
        if (f.length !== 4 || f.some((s) => s === '')) { if (r.malformed.length < 5) r.malformed.push({ lineNo, where: 'NODE', line }); break; }
        const id = Number(f[0]), x = Number(f[1]), y = Number(f[2]), z = Number(f[3]);
        if (!Number.isFinite(id) || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) { if (r.malformed.length < 5) r.malformed.push({ lineNo, where: 'NODE', line }); break; }
        if (r.nodeIds.count >= INP_LIMITS.maxNodes) throw new BudgetError(`INP 节点数超过读取上限 ${INP_LIMITS.maxNodes}`);
        if (r.nodeIndexById.has(id)) r.duplicateNodeIds++;
        r.nodeIndexById.set(id, r.nodeIds.count);
        r.nodeIds.push([id]);
        r.nodeXyz.push([x, y, z]);
        break;
      }
      case 'ELEMENT': {
        if (r.elemType !== 'C3D8') break; // 非模板单元类型：不解析连接，由调用方判 unsupported
        if (f.length !== 9) { r.elemBadArity++; break; }
        const ids = f.map(Number);
        if (ids.some((v) => !Number.isInteger(v))) { r.elemBadArity++; break; }
        if (r.elemConn.count >= INP_LIMITS.maxElements) throw new BudgetError(`INP 单元数超过读取上限 ${INP_LIMITS.maxElements}`);
        r.elemConn.push(ids.slice(1));
        r.elemIds.push([ids[0]]);
        break;
      }
      case 'NSET': {
        const name = (kw.params.NSET ?? '').toUpperCase();
        let list = r.nsets.get(name);
        if (!list) { list = []; r.nsets.set(name, list); }
        for (const s of f) {
          const v = Number(s);
          if (!Number.isInteger(v)) { if (r.malformed.length < 5) r.malformed.push({ lineNo, where: 'NSET', line }); continue; }
          list.push(v);
          if (++r.setEntries > INP_LIMITS.maxSetEntries) throw new BudgetError(`INP 集合条目超过读取上限 ${INP_LIMITS.maxSetEntries}`);
        }
        break;
      }
      case 'ELASTIC': {
        if (r.elasticUnsupported) break;
        const v = f.map(Number);
        if (f.length === 2 && v.every(Number.isFinite)) r.elastic.push(v);
        else r.elasticUnsupported = f.length > 2 ? '温度相关弹性参数' : '无法解析';
        break;
      }
      case 'BOUNDARY': {
        const type = kw.params.TYPE ? kw.params.TYPE.toUpperCase() : 'DISPLACEMENT';
        const nums = f.slice(1).map(Number);
        if (type === 'DISPLACEMENT' && f.length === 4 && nums.every(Number.isFinite)) {
          r.boundary.push({ label: f[0].toUpperCase(), first: nums[0], last: nums[1], mag: nums[2], lineNo, raw: line });
        } else if (type === 'DISPLACEMENT' && f.length === 2 && Number.isNaN(Number(f[1]))) {
          r.boundary.push({ label: f[0].toUpperCase(), type: f[1].toUpperCase(), lineNo, raw: line }); // 如 ENCASTRE
        } else {
          r.boundaryUnsupported.push({ lineNo, raw: line });
        }
        break;
      }
      case 'ELEMENT OUTPUT':
        if (!outputKind) break;
        for (const s of f) if (s) r.outputs[outputKind].element.add(s.toUpperCase());
        break;
      case 'NODE OUTPUT': {
        const vars = f.filter(Boolean).map((s) => s.toUpperCase());
        if (outputKind === 'history') {
          const key = kw.params.NSET ? kw.params.NSET.toUpperCase() : '(all)';
          let set = r.outputs.history.node.get(key);
          if (!set) { set = new Set(); r.outputs.history.node.set(key, set); }
          for (const v of vars) set.add(v);
        } else if (outputKind === 'field') {
          for (const v of vars) r.outputs.field.node.add(v);
        }
        break;
      }
      default:
        break; // HEADING/MATERIAL/STATIC/STEP/OUTPUT 等无结构化数据
    }
  }
  return r;
}
