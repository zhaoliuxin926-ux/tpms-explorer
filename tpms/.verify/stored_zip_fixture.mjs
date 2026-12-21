// stored_zip_fixture.mjs —— 测试夹具：最小 STORED ZIP 写入器、本地头读取器与 CRC32（零依赖）。
// 与平台 buildStoredZip 同构：version 20、flags 0、无 extra/注释、EOCD 22 字节。
// 供 check_delivery_test.mjs（合成交付包）与 delivery_zip_e2e.mjs（真实包派生样本）共用；
// 只用于测试侧造样本，验收工具 tpms/agent/check-delivery.mjs 不依赖本文件。
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

/**
 * @param {{name:string,data:Buffer,method?:number,crc?:number}[]} members  method/crc 可注入错误
 * @param {{prefix?:Buffer,adjustOffsets?:boolean}} [opt]
 *   prefix：在包前放一段字节；adjustOffsets=true 时各偏移同步加上前缀长度
 *   （结构自洽，只剩“数据区须自 0 起连续排布”一条可抓）
 */
export function buildStoredZip(members, { prefix = null, adjustOffsets = false } = {}) {
  const local = [], central = [];
  let offset = adjustOffsets && prefix ? prefix.length : 0;
  for (const m of members) {
    const name = Buffer.from(m.name, 'utf8');
    const method = m.method ?? 0, crc = m.crc ?? crc32(m.data), size = m.data.length;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(size, 18); lh.writeUInt32LE(size, 22); lh.writeUInt16LE(name.length, 26);
    const ce = Buffer.alloc(46);
    ce.writeUInt32LE(0x02014b50, 0); ce.writeUInt16LE(20, 4); ce.writeUInt16LE(20, 6); ce.writeUInt16LE(0, 8); ce.writeUInt16LE(method, 10);
    ce.writeUInt32LE(crc, 16); ce.writeUInt32LE(size, 20); ce.writeUInt32LE(size, 24);
    ce.writeUInt16LE(name.length, 28); ce.writeUInt32LE(offset, 42);
    local.push(lh, name, m.data); central.push(ce, name);
    offset += 30 + name.length + m.data.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(members.length, 8); eocd.writeUInt16LE(members.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...(prefix ? [prefix] : []), ...local, cd, eocd]);
}

/** 按本地文件头顺序读出成员数据（独立于验收工具的中央目录解析；读法同 delivery_consistency_check.mjs） */
export function readLocalEntries(buf) {
  const out = new Map();
  for (let pos = 0; pos + 30 <= buf.length && buf.readUInt32LE(pos) === 0x04034b50;) {
    const size = buf.readUInt32LE(pos + 18), n = buf.readUInt16LE(pos + 26), extra = buf.readUInt16LE(pos + 28);
    const name = buf.toString('utf8', pos + 30, pos + 30 + n), head = pos + 30 + n + extra;
    if (out.has(name) || head + size > buf.length) break;
    out.set(name, buf.subarray(head, head + size));
    pos = head + size;
  }
  return out;
}
