// zipFixedTimes returns a copy of a zip archive whose every entry carries one
// fixed modification time and whose entries are ordered by name, so archives
// built from the same files at different times, and listed in another order,
// are byte-identical. vsce lists an extension's files in no fixed order. It
// rewrites the DOS time and date in each local and central header and the times
// in each extended-timestamp (0x5455) field, which vsce writes, then moves each
// local record unchanged and corrects the offsets that point at it. Sizes, CRCs
// and compressed data stay unchanged.
//
// The fixed time is npm's tarball time, 1985-10-26 08:15:00 UTC.
export const fixedUnixTime = 499162500
const fixedDosTime = (8 << 11) | (15 << 5)
const fixedDosDate = ((1985 - 1980) << 9) | (10 << 5) | 26

export function zipFixedTimes(input) {
  const zip = Buffer.from(input)
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (eocd < 0 || eocd + 22 > zip.length) throw new Error("zipFixedTimes: no end of central directory record")
  const entries = zip.readUInt16LE(eocd + 10)
  let at = zip.readUInt32LE(eocd + 16)
  if (entries === 0xffff || at === 0xffffffff) throw new Error("zipFixedTimes: zip64 archives are not supported")
  for (let i = 0; i < entries; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error(`zipFixedTimes: central header ${i} is malformed`)
    zip.writeUInt16LE(fixedDosTime, at + 12)
    zip.writeUInt16LE(fixedDosDate, at + 14)
    const name = zip.readUInt16LE(at + 28), extra = zip.readUInt16LE(at + 30), comment = zip.readUInt16LE(at + 32)
    fixExtra(zip, at + 46 + name, extra)
    const local = zip.readUInt32LE(at + 42)
    if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error(`zipFixedTimes: local header ${i} is malformed`)
    zip.writeUInt16LE(fixedDosTime, local + 10)
    zip.writeUInt16LE(fixedDosDate, local + 12)
    fixExtra(zip, local + 30 + zip.readUInt16LE(local + 26), zip.readUInt16LE(local + 28))
    at += 46 + name + extra + comment
  }
  return byName(zip, eocd, entries)
}

// byName rewrites the archive with its local records and central headers in
// the byte order of their names. A local record runs to the next record or to
// the central directory, so a trailing data descriptor moves with it.
function byName(zip, eocd, count) {
  const directory = zip.readUInt32LE(eocd + 16)
  const entries = []
  for (let i = 0, at = directory; i < count; i++) {
    const length = 46 + zip.readUInt16LE(at + 28) + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
    entries.push({ name: zip.subarray(at + 46, at + 46 + zip.readUInt16LE(at + 28)), central: Buffer.from(zip.subarray(at, at + length)), local: zip.readUInt32LE(at + 42) })
    at += length
  }
  // Anything between the last central header and the end record (a digital
  // signature, a zip64 locator, padding) would be dropped, so refuse it.
  const consumed = entries.reduce((sum, entry) => sum + entry.central.length, directory)
  if (consumed !== eocd || directory + zip.readUInt32LE(eocd + 12) !== eocd) throw new Error("zipFixedTimes: bytes between the central directory and its end record are not supported")
  const starts = entries.map(entry => entry.local).sort((a, b) => a - b)
  // An empty archive's directory offset is the length of whatever precedes it.
  if ((count > 0 ? starts[0] : directory) !== 0) throw new Error("zipFixedTimes: data before the first local header is not supported")
  for (let i = 0; i < starts.length; i++) {
    if (starts[i] >= directory) throw new Error("zipFixedTimes: local header offset outside local data is not supported")
    if (i > 0 && starts[i] === starts[i - 1]) throw new Error("zipFixedTimes: duplicate local header offset is not supported")
  }
  const end = local => starts.find(start => start > local) ?? directory
  const locals = [], centrals = []
  let offset = 0
  for (const entry of entries.sort((a, b) => Buffer.compare(a.name, b.name))) {
    const record = zip.subarray(entry.local, end(entry.local))
    entry.central.writeUInt32LE(offset, 42)
    locals.push(record)
    centrals.push(entry.central)
    offset += record.length
  }
  const tail = Buffer.from(zip.subarray(eocd))
  tail.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...centrals, tail])
}

function fixExtra(zip, start, length) {
  for (let at = start; at + 4 <= start + length;) {
    const id = zip.readUInt16LE(at), size = zip.readUInt16LE(at + 2)
    // Extended timestamp: a flags byte, then 4-byte Unix times.
    if (id === 0x5455) for (let t = at + 5; t + 4 <= at + 4 + size; t += 4) zip.writeUInt32LE(fixedUnixTime, t)
    else if (id === 0x000a) throw new Error("zipFixedTimes: NTFS timestamp fields are not supported")
    at += 4 + size
  }
}
