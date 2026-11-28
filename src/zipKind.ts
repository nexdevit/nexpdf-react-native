// Tells e-book / comic ZIPs (for nexpdf_open_ebook) from Office files, by entry names only.

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Decodes base64 (standard alphabet; whitespace and padding ignored). */
export function base64Bytes(base64: string): Uint8Array {
  const clean = base64.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0, acc = 0, j = 0;
  for (let i = 0; i < clean.length; i++) {
    acc = (acc << 6) | B64.indexOf(clean[i]);
    bits += 6;
    if (bits >= 8) { bits -= 8; out[j++] = (acc >> bits) & 0xff; }
  }
  return out.subarray(0, j);
}

export function isZip(d: Uint8Array): boolean {
  return d.length >= 4 && d[0] === 0x50 && d[1] === 0x4b && d[2] === 3 && d[3] === 4;
}

const u16 = (d: Uint8Array, i: number) => d[i] | (d[i + 1] << 8);
const text = (d: Uint8Array, from: number, to: number) => String.fromCharCode(...d.subarray(from, to));

/** Offset of the end-of-central-directory record, or -1. */
function findEocd(d: Uint8Array): number {
  for (let i = d.length - 22; i >= 0 && i >= d.length - 22 - 0xffff; i--) {
    if (d[i] === 0x50 && d[i + 1] === 0x4b && d[i + 2] === 5 && d[i + 3] === 6) return i;
  }
  return -1;
}

/** Names of up to `count` central-directory entries in `cd` (which starts at the first entry). */
function cdNames(cd: Uint8Array, count: number): string[] {
  const names: string[] = [];
  for (let p = 0; count > 0 && p + 46 <= cd.length; count--) {
    if (cd[p] !== 0x50 || cd[p + 1] !== 0x4b || cd[p + 2] !== 1 || cd[p + 3] !== 2) break;
    const n = u16(cd, p + 28), x = u16(cd, p + 30), c = u16(cd, p + 32);
    if (p + 46 + n > cd.length) break;
    names.push(text(cd, p + 46, p + 46 + n));
    p += 46 + n + x + c;
  }
  return names;
}

/** Entry names from the central directory; empty when it cannot be found. */
export function zipNames(d: Uint8Array): string[] {
  const eocd = findEocd(d);
  if (eocd < 0) return [];
  const offset = u16(d, eocd + 16) + u16(d, eocd + 18) * 65536;
  return offset < eocd ? cdNames(d.subarray(offset, eocd), u16(d, eocd + 10)) : [];
}

/** EPUB, zipped FictionBook, XPS/OpenXPS, or a CBZ holding only pictures. */
export function isEbookZip(d: Uint8Array): boolean {
  if (!isZip(d) || d.length < 30) return false;
  const n = u16(d, 26), x = u16(d, 28);
  if (text(d, 30, 30 + n) === 'mimetype' && text(d, 30 + n + x, 30 + n + x + 20) === 'application/epub+zip') return true;
  return namesAreEbook(zipNames(d));
}

function namesAreEbook(names: string[]): boolean {
  let pictures = 0, others = 0;
  for (const name of names) {
    const k = name.toLowerCase();
    if (k === 'meta-inf/container.xml' || k.endsWith('.fb2') || k.endsWith('.fdseq') || k.endsWith('.fpage') || k.includes('.fpage/')) return true;
    if (k.endsWith('/') || k.startsWith('__macosx/') || k === 'comicinfo.xml' || k.endsWith('.ds_store') || k.endsWith('thumbs.db')) continue;
    if (/\.(jpe?g|png|tiff?)$/.test(k)) pictures++;
    else others++;
  }
  return pictures > 0 && others === 0;
}

/** Decodes bytes [from, to) of a base64 string without decoding the rest (no whitespace allowed). */
function base64Range(base64: string, from: number, to: number): Uint8Array {
  const start = Math.floor(from / 3);
  const chunk = base64Bytes(base64.slice(start * 4, Math.ceil(to / 3) * 4));
  return chunk.subarray(from - start * 3, to - start * 3);
}

/** isEbookZip for base64 input; decodes only the first header and the central directory. */
export function isEbookZipBase64(base64: string): boolean {
  if (!base64.startsWith('UEsDB')) return false;
  if (/\s/.test(base64)) return isEbookZip(base64Bytes(base64));
  const pad = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  const size = (base64.length / 4) * 3 - pad;
  const head = base64Range(base64, 0, Math.min(size, 1024));
  const n = u16(head, 26), x = u16(head, 28);
  if (text(head, 30, 30 + n) === 'mimetype' && text(head, 30 + n + x, 30 + n + x + 20) === 'application/epub+zip') return true;
  const tailFrom = Math.max(0, size - 22 - 0xffff);
  const tail = base64Range(base64, tailFrom, size);
  const eocd = findEocd(tail);
  if (eocd < 0) return false;
  const offset = u16(tail, eocd + 16) + u16(tail, eocd + 18) * 65536;
  if (offset >= tailFrom + eocd) return false;
  return namesAreEbook(cdNames(base64Range(base64, offset, tailFrom + eocd), u16(tail, eocd + 10)));
}
