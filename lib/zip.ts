// A small ZIP writer for "Download all" (app/api/attachments/zip). Pure, no imports, tested in
// test/zip.test.ts.
//
// Files are stored, not compressed: what people send (PDFs, pictures, Office files) is compressed
// already, and storing lets each file go out the moment it is read, so the archive streams and is
// never held whole in memory. File names are UTF-8 (general purpose flag bit 11). No ZIP64: the
// route caps the archive well under 4 GB (MAX_ZIP_FILES, MAX_ZIP_BYTES).

export const MAX_ZIP_FILES = 50;
export const MAX_ZIP_BYTES = 500_000_000;

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// MS-DOS date and time, in the local time of whoever runs it (as zip tools do). 1980 is the earliest.
export function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

const UTF8 = 0x0800;

type Entry = { name: Uint8Array; extra: Uint8Array; crc: number; size: number; offset: number; time: number; date: number };

// The Info-ZIP Unicode Path field (0x7075) beside the UTF-8 flag: some unzip tools (macOS's
// /usr/bin/unzip among them) ignore the flag and garble "Résumé.pdf" without it. Plain ASCII
// names need neither.
function unicodePath(name: Uint8Array): Uint8Array {
  if (name.every((b) => b < 0x80)) return new Uint8Array();
  const out = new Uint8Array(9 + name.length);
  const v = new DataView(out.buffer);
  v.setUint16(0, 0x7075, true);
  v.setUint16(2, 5 + name.length, true);
  out[4] = 1; // version
  v.setUint32(5, crc32(name), true); // of the name in the header, which is this same name
  out.set(name, 9);
  return out;
}

// Feed files one at a time with add(); each call returns the bytes to send for it. finish() returns
// the central directory and the end record.
export class ZipWriter {
  private entries: Entry[] = [];
  private offset = 0;
  private when: { time: number; date: number };

  constructor(when: Date = new Date()) {
    this.when = dosDateTime(when);
  }

  get count(): number {
    return this.entries.length;
  }

  add(filename: string, data: Uint8Array): Uint8Array[] {
    if (this.entries.length >= 0xffff) throw new Error("Too many files for one zip");
    if (this.offset + data.length + 30 + filename.length * 3 > 0xfffffffe) throw new Error("Zip too large");
    const name = new TextEncoder().encode(filename);
    const extra = unicodePath(name);
    const entry: Entry = { name, extra, crc: crc32(data), size: data.length, offset: this.offset, ...this.when };
    const head = new Uint8Array(30 + name.length + extra.length);
    const v = new DataView(head.buffer);
    v.setUint32(0, 0x04034b50, true); // local file header
    v.setUint16(4, 20, true); // version needed (2.0: UTF-8 names)
    v.setUint16(6, UTF8, true);
    v.setUint16(8, 0, true); // stored
    v.setUint16(10, entry.time, true);
    v.setUint16(12, entry.date, true);
    v.setUint32(14, entry.crc, true);
    v.setUint32(18, entry.size, true);
    v.setUint32(22, entry.size, true);
    v.setUint16(26, name.length, true);
    v.setUint16(28, extra.length, true);
    head.set(name, 30);
    head.set(extra, 30 + name.length);
    this.entries.push(entry);
    this.offset += head.length + data.length;
    return [head, data];
  }

  finish(): Uint8Array {
    const dirSize = this.entries.reduce((n, e) => n + 46 + e.name.length + e.extra.length, 0);
    const out = new Uint8Array(dirSize + 22);
    const v = new DataView(out.buffer);
    let p = 0;
    for (const e of this.entries) {
      v.setUint32(p, 0x02014b50, true); // central directory header
      v.setUint16(p + 4, 20, true); // made by
      v.setUint16(p + 6, 20, true); // needed
      v.setUint16(p + 8, UTF8, true);
      v.setUint16(p + 10, 0, true);
      v.setUint16(p + 12, e.time, true);
      v.setUint16(p + 14, e.date, true);
      v.setUint32(p + 16, e.crc, true);
      v.setUint32(p + 20, e.size, true);
      v.setUint32(p + 24, e.size, true);
      v.setUint16(p + 28, e.name.length, true);
      v.setUint16(p + 30, e.extra.length, true);
      // comment, disk, internal attributes: 0
      v.setUint32(p + 38, 0, true); // external attributes
      v.setUint32(p + 42, e.offset, true);
      out.set(e.name, p + 46);
      out.set(e.extra, p + 46 + e.name.length);
      p += 46 + e.name.length + e.extra.length;
    }
    v.setUint32(p, 0x06054b50, true); // end of central directory
    v.setUint16(p + 8, this.entries.length, true);
    v.setUint16(p + 10, this.entries.length, true);
    v.setUint32(p + 12, dirSize, true);
    v.setUint32(p + 16, this.offset, true);
    return out;
  }
}

// Names inside one archive must differ: the second "scan.pdf" becomes "scan (2).pdf".
export function uniqueNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((n) => {
    if (!used.has(n.toLowerCase())) {
      used.add(n.toLowerCase());
      return n;
    }
    const dot = n.lastIndexOf(".");
    const [stem, ext] = dot > 0 ? [n.slice(0, dot), n.slice(dot)] : [n, ""];
    for (let i = 2; ; i++) {
      const next = `${stem} (${i})${ext}`;
      if (!used.has(next.toLowerCase())) {
        used.add(next.toLowerCase());
        return next;
      }
    }
  });
}
