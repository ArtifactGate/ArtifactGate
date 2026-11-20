import { crc32, deflateRawSync } from 'node:zlib';

/** DOS date/time fields of a ZIP header (local time, 2-second resolution, 1980+). */
function dosTime(d: Date): { time: number; date: number } {
  const y = Math.max(d.getFullYear(), 1980);
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * Minimal in-memory ZIP writer (deflate, or stored when deflate doesn't help; UTF-8 names via flag bit 11).
 * ponytail: no zip64, so archives must stay under 4 GB / 65535 entries — uploads are capped far below that.
 */
export function zip(files: { path: string; bytes: Uint8Array; mtime?: Date }[]): Uint8Array {
  const now = new Date();
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.path, 'utf8');
    const deflated = deflateRawSync(f.bytes);
    const stored = deflated.byteLength >= f.bytes.byteLength;
    const data = stored ? Buffer.from(f.bytes) : deflated;
    const crc = crc32(f.bytes);
    const { time, date } = dosTime(f.mtime ?? now);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.byteLength, 18);
    local.writeUInt32LE(f.bytes.byteLength, 22);
    local.writeUInt16LE(name.byteLength, 26);
    // 28: extra length 0

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    local.copy(central, 8, 6, 30); // flags … name length are identical
    // 30: extra, 32: comment, 34: disk, 36: internal attrs, 38: external attrs — all 0
    central.writeUInt32LE(offset, 42);

    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.byteLength + name.byteLength + data.byteLength;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.byteLength, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}
