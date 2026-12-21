// PNG tEXt 元数据注入（RFC 2083 §11.3.4.3）：在 IHDR 之后插入 tEXt 块（keyword\0text，Latin-1），
// CRC32 重算，像素数据（IDAT）不动。供论文配图自带分辨率 / iso / 几何标识 / 读数有效性，图片与 sidecar 可互相关联。

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** 标准 PNG CRC-32（IEEE，初值与结果均取反） */
export function pngCrc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IHDR_END = 8 + 4 + 4 + 13 + 4;   // 签名 + 长度 + 类型 + 数据(13) + CRC

function latin1(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0xff) throw new Error('PNG tEXt 只支持 Latin-1 字符');
    out[i] = code;
  }
  return out;
}

/** 返回插入 tEXt 块后的新 PNG（原数组不动）；非 PNG 或首块不是 IHDR 时抛错 */
export function pngInsertText(png: Uint8Array, texts: Record<string, string>): Uint8Array {
  if (png.length < IHDR_END || !SIG.every((b, i) => png[i] === b)) throw new Error('不是有效的 PNG 文件');
  if (String.fromCharCode(png[12], png[13], png[14], png[15]) !== 'IHDR') throw new Error('PNG 首块不是 IHDR');
  const chunks: Uint8Array[] = [];
  for (const [keyword, text] of Object.entries(texts)) {
    // 关键字：1–79 个 Latin-1 可打印字符（RFC 2083 / RFC 1955 建议）
    if (!/^[\x20-\x7e]{1,79}$/.test(keyword)) throw new Error(`PNG tEXt 关键字非法：${keyword}`);
    const data = new Uint8Array(keyword.length + 1 + text.length);
    data.set(latin1(keyword), 0);
    data.set(latin1(text), keyword.length + 1);
    const chunk = new Uint8Array(12 + data.length);
    const dv = new DataView(chunk.buffer);
    dv.setUint32(0, data.length);
    chunk.set(latin1('tEXt'), 4);
    chunk.set(data, 8);
    dv.setUint32(8 + data.length, pngCrc32(chunk.subarray(4, 8 + data.length)));
    chunks.push(chunk);
  }
  const out = new Uint8Array(png.length + chunks.reduce((n, c) => n + c.length, 0));
  out.set(png.subarray(0, IHDR_END), 0);
  let off = IHDR_END;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  out.set(png.subarray(IHDR_END), off);
  return out;
}

/** 读回全部 tEXt 块（CRC 不符的块跳过）——自检与测试用 */
export function pngReadText(png: Uint8Array): Record<string, string> {
  if (png.length < 8 || !SIG.every((b, i) => png[i] === b)) throw new Error('不是有效的 PNG 文件');
  const out: Record<string, string> = {};
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const dec = new TextDecoder('latin1');
  for (let off = 8; off + 12 <= png.length;) {
    const len = dv.getUint32(off);
    const type = String.fromCharCode(png[off + 4], png[off + 5], png[off + 6], png[off + 7]);
    const end = off + 12 + len;
    if (end > png.length) break;
    if (type === 'tEXt' && dv.getUint32(end - 4) === pngCrc32(png.subarray(off + 4, end - 4))) {
      const data = png.subarray(off + 8, end - 4);
      const z = data.indexOf(0);
      if (z > 0) out[dec.decode(data.subarray(0, z))] = dec.decode(data.subarray(z + 1));
    }
    if (type === 'IEND') break;
    off = end;
  }
  return out;
}
