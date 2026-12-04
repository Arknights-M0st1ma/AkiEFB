// Standalone HTTP Range ZIP reader: uses only Node built-ins so the updater can run independently.
import { inflateRawSync } from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const TAIL_FETCH_SIZE = 131072; // 128 KiB covers EOCD + Central Directory in one request for typical packages.

export function parseEndOfCentralDirectory(tailBuf, totalSize) {
  if (!Buffer.isBuffer(tailBuf) || tailBuf.length < 22) throw new Error('ZIP tail is too small');
  const minOffset = Math.max(0, tailBuf.length - 65557);
  for (let i = tailBuf.length - 22; i >= minOffset; i--) {
    if (tailBuf.readUInt32LE(i) !== EOCD_SIG) continue;
    const commentLen = tailBuf.readUInt16LE(i + 20);
    if (i + 22 + commentLen !== tailBuf.length) continue;
    const diskNumber = tailBuf.readUInt16LE(i + 4);
    const cdDisk = tailBuf.readUInt16LE(i + 6);
    const cdCount = tailBuf.readUInt16LE(i + 10);
    const cdSize = tailBuf.readUInt32LE(i + 12);
    const cdOffset = tailBuf.readUInt32LE(i + 16);
    if (diskNumber !== 0 || cdDisk !== 0 || cdCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      throw new Error('ZIP64 or multi-disk archives require full download');
    }
    if (cdOffset + cdSize > totalSize) throw new Error('ZIP central directory bounds are invalid');
    return { cdOffset, cdSize, cdCount };
  }
  throw new Error('ZIP end of central directory record not found');
}

export function parseCentralDirectory(cdBuf, cdOffset) {
  const entries = new Map();
  const allOffsets = [];
  let pos = 0;
  while (pos < cdBuf.length) {
    if (pos + 46 > cdBuf.length || cdBuf.readUInt32LE(pos) !== CD_SIG) {
      throw new Error('ZIP central directory entry is corrupted');
    }
    const method = cdBuf.readUInt16LE(pos + 10);
    const compressedSize = cdBuf.readUInt32LE(pos + 20);
    const uncompressedSize = cdBuf.readUInt32LE(pos + 24);
    const nameLen = cdBuf.readUInt16LE(pos + 28);
    const extraLen = cdBuf.readUInt16LE(pos + 30);
    const commentLen = cdBuf.readUInt16LE(pos + 32);
    const localHeaderOffset = cdBuf.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen + extraLen + commentLen > cdBuf.length) {
      throw new Error('ZIP central directory entry is truncated');
    }
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw new Error('ZIP64 entries require full download');
    }
    // Windows .NET ZipFile writes backslashes in entry names; normalize to POSIX slashes.
    const name = cdBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
    allOffsets.push(localHeaderOffset);
    if (!name.endsWith('/')) {
      entries.set(name, {
        name,
        method,
        compressedSize,
        uncompressedSize,
        nameLen,
        localHeaderOffset,
        spanEnd: localHeaderOffset + 30 + nameLen + compressedSize - 1,
      });
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }

  // Use sorted local header offsets to determine an exact upper bound (including local extra fields) for each entry.
  allOffsets.sort((a, b) => a - b);
  const nextByOffset = new Map();
  for (let i = 0; i < allOffsets.length; i++) {
    const start = allOffsets[i];
    const next = i + 1 < allOffsets.length ? allOffsets[i + 1] : cdOffset;
    if (!nextByOffset.has(start)) nextByOffset.set(start, next);
  }
  for (const entry of entries.values()) {
    const nextBoundary = nextByOffset.get(entry.localHeaderOffset) ?? cdOffset;
    const cap = entry.localHeaderOffset + 30 + entry.nameLen + 4096 + entry.compressedSize;
    const endExclusive = Math.max(entry.localHeaderOffset + 30 + entry.nameLen + entry.compressedSize, Math.min(nextBoundary, cap));
    entry.spanEnd = endExclusive - 1;
  }

  return entries;
}

export async function readRemoteZipIndex(fetchRange, knownTotalSize = null) {
  let totalSize = knownTotalSize;
  if (!Number.isSafeInteger(totalSize) || totalSize <= 0) {
    const probe = await fetchRange(0, 0);
    totalSize = probe.totalSize;
    if (!Number.isSafeInteger(totalSize) || totalSize < 22) {
      throw new Error('Remote server did not report total archive size');
    }
  }
  const tailStart = Math.max(0, totalSize - TAIL_FETCH_SIZE);
  const tail = await fetchRange(tailStart, totalSize - 1);
  const { cdOffset, cdSize } = parseEndOfCentralDirectory(tail.buffer, totalSize);
  let cdBuf;
  if (cdOffset >= tailStart && cdOffset + cdSize <= tailStart + tail.buffer.length) {
    cdBuf = tail.buffer.subarray(cdOffset - tailStart, cdOffset - tailStart + cdSize);
  } else {
    const fetched = await fetchRange(cdOffset, cdOffset + cdSize - 1);
    cdBuf = fetched.buffer;
  }
  const entries = parseCentralDirectory(cdBuf, cdOffset);
  return { entries, totalSize, cdOffset, cdSize };
}

export function coalesceRanges(entries, { maxGap = 16384, maxChunk = 2 * 1024 * 1024 } = {}) {
  const sorted = [...entries].sort((a, b) => a.localHeaderOffset - b.localHeaderOffset);
  const batches = [];
  for (const entry of sorted) {
    const start = entry.localHeaderOffset;
    const end = entry.spanEnd;
    const prev = batches.at(-1);
    if (prev && start - prev.end - 1 <= maxGap && end - prev.start + 1 <= maxChunk) {
      prev.end = Math.max(prev.end, end);
      prev.entries.push(entry);
    } else {
      batches.push({ start, end, entries: [entry] });
    }
  }
  return batches;
}

export function extractEntryFromBuffer(batchBuf, batchStart, entry) {
  const rel = entry.localHeaderOffset - batchStart;
  if (rel < 0 || rel + 30 > batchBuf.length) {
    throw new Error(`ZIP local header out of range for ${entry.name}`);
  }
  if (batchBuf.readUInt32LE(rel) !== LFH_SIG) {
    throw new Error(`Invalid ZIP local header signature for ${entry.name}`);
  }
  const lfhNameLen = batchBuf.readUInt16LE(rel + 26);
  const lfhExtraLen = batchBuf.readUInt16LE(rel + 28);
  const dataStart = rel + 30 + lfhNameLen + lfhExtraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > batchBuf.length) {
    const err = new Error(`ZIP entry payload truncated for ${entry.name}`);
    err.code = 'ZIP_TRUNCATED_ENTRY';
    err.requiredEnd = entry.localHeaderOffset + 30 + lfhNameLen + lfhExtraLen + entry.compressedSize - 1;
    throw err;
  }
  const payload = batchBuf.subarray(dataStart, dataEnd);
  let output;
  if (entry.method === 0) output = Buffer.from(payload);
  else if (entry.method === 8) output = inflateRawSync(payload);
  else throw new Error(`Unsupported ZIP compression method (${entry.method}) for ${entry.name}`);
  if (output.length !== entry.uncompressedSize) {
    throw new Error(`Decompressed size mismatch for ${entry.name}`);
  }
  return output;
}

export async function extractRemoteEntry(fetchRange, entry) {
  const res = await fetchRange(entry.localHeaderOffset, entry.spanEnd);
  try {
    return extractEntryFromBuffer(res.buffer, entry.localHeaderOffset, entry);
  } catch (err) {
    if (err.code === 'ZIP_TRUNCATED_ENTRY' && Number.isSafeInteger(err.requiredEnd)) {
      const exact = await fetchRange(entry.localHeaderOffset, err.requiredEnd);
      return extractEntryFromBuffer(exact.buffer, entry.localHeaderOffset, entry);
    }
    throw err;
  }
}
