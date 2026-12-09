// Minimal ZIP reader: central directory + stored/deflated entries via DecompressionStream.
// Enough for WhatsApp, Google Takeout and ChatGPT/Claude export archives.

function u16(v, o) { return v.getUint16(o, true); }
function u32(v, o) { return v.getUint32(o, true); }

async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function readZip(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (u32(view, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('This file is not a ZIP archive.');
  let count = u16(view, eocd + 10);
  let cdOffset = u32(view, eocd + 16);
  if (cdOffset === 0xffffffff || count === 0xffff) {
    // ZIP64: find the locator just before the EOCD record.
    const loc = eocd - 20;
    if (loc >= 0 && u32(view, loc) === 0x07064b50) {
      const z64 = Number(view.getBigUint64(loc + 8, true));
      count = Number(view.getBigUint64(z64 + 32, true));
      cdOffset = Number(view.getBigUint64(z64 + 48, true));
    }
  }
  const dec = new TextDecoder();
  const entries = [];
  let p = cdOffset;
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (u32(view, p) !== 0x02014b50) break;
    const flags = u16(view, p + 8);
    const method = u16(view, p + 10);
    let csize = u32(view, p + 20);
    let usize = u32(view, p + 24);
    const nameLen = u16(view, p + 28);
    const extraLen = u16(view, p + 30);
    const commentLen = u16(view, p + 32);
    let localOffset = u32(view, p + 42);
    const nameBytes = buf.subarray(p + 46, p + 46 + nameLen);
    const name = (flags & 0x800) ? dec.decode(nameBytes) : dec.decode(nameBytes);
    // ZIP64 extra field
    let e = p + 46 + nameLen;
    const eEnd = e + extraLen;
    while (e + 4 <= eEnd) {
      const id = u16(view, e), size = u16(view, e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (usize === 0xffffffff) { usize = Number(view.getBigUint64(q, true)); q += 8; }
        if (csize === 0xffffffff) { csize = Number(view.getBigUint64(q, true)); q += 8; }
        if (localOffset === 0xffffffff) { localOffset = Number(view.getBigUint64(q, true)); }
      }
      e += 4 + size;
    }
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    entries.push({
      name,
      size: usize,
      async bytes() {
        if (u32(view, localOffset) !== 0x04034b50) throw new Error('Damaged ZIP entry: ' + name);
        const start = localOffset + 30 + u16(view, localOffset + 26) + u16(view, localOffset + 28);
        const data = buf.subarray(start, start + csize);
        if (method === 0) return data;
        if (method === 8) return inflateRaw(data);
        throw new Error(`Unsupported compression in ${name}.`);
      },
      async text() {
        return dec.decode(await this.bytes());
      },
    });
  }
  return entries;
}
