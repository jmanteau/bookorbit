import { createReadStream } from 'fs';
import { open } from 'fs/promises';
import { Readable, Transform, pipeline, type TransformCallback } from 'stream';
import { createInflateRaw, inflateRawSync } from 'zlib';

const EOCD_SIG = 0x06054b50;
const CDFH_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const ZIP64_EOCD_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_EXTRA_FIELD_ID = 0x0001;
const UINT32_MAX = 0xffffffff;
const UINT16_MAX = 0xffff;
const MAX_EOCD_SEARCH_BYTES = 65_535 + 22;
const MAX_CENTRAL_DIRECTORY_BYTES = 64 * 1024 * 1024;

/**
 * The most one archive entry may expand to. The sizes in a ZIP header are the sender's word, so a
 * few kilobytes can claim to hold gigabytes; a real comic page, even a lossless scan, stays well
 * under this.
 */
export const MAX_CBZ_ENTRY_BYTES = 256 * 1024 * 1024;

/** Passes bytes through until `limit`, then fails the stream rather than carry on decompressing. */
class EntrySizeGuard extends Transform {
  private seen = 0;

  constructor(private readonly limit: number) {
    super();
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    this.seen += chunk.length;
    if (this.seen > this.limit) {
      callback(new RangeError(`ZIP entry expands past ${this.limit} bytes`));
      return;
    }
    callback(null, chunk);
  }
}

type FileHandle = Awaited<ReturnType<typeof open>>;

export interface CbzZipEntry {
  name: string;
  compression: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  /** Resolved lazily from the local file header when the entry is opened or extracted. */
  dataStart?: number;
}

export interface CbzZipIndex {
  entries: CbzZipEntry[];
  comment: string | null;
}

interface EocdInfo {
  cdOffset: number;
  cdSize: number;
  comment: string | null;
}

interface Zip64EntryFields {
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function isSafeNonNegativeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function isRangeInside(start: number, length: number, totalSize: number): boolean {
  return isSafeNonNegativeInteger(start) && isSafeNonNegativeInteger(length) && start <= totalSize && length <= totalSize - start;
}

function readUInt64AsSafeNumber(buf: Buffer, offset: number): number | null {
  const value = buf.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(value);
}

async function readExactly(fh: FileHandle, position: number, length: number): Promise<Buffer | null> {
  if (!isSafeNonNegativeInteger(position) || !isSafeNonNegativeInteger(length)) return null;
  const buf = Buffer.allocUnsafe(length);
  let bytesRead = 0;

  while (bytesRead < length) {
    const result = await fh.read(buf, bytesRead, length - bytesRead, position + bytesRead);
    if (result.bytesRead === 0) return null;
    bytesRead += result.bytesRead;
  }

  return buf;
}

async function readZip64Eocd(fh: FileHandle, eocdOffset: number): Promise<Pick<EocdInfo, 'cdOffset' | 'cdSize'> | null> {
  if (eocdOffset < 20) return null;

  const locator = await readExactly(fh, eocdOffset - 20, 20);
  if (!locator || locator.readUInt32LE(0) !== ZIP64_EOCD_LOCATOR_SIG) return null;

  const zip64EocdOffset = readUInt64AsSafeNumber(locator, 8);
  if (zip64EocdOffset == null) return null;

  const record = await readExactly(fh, zip64EocdOffset, 56);
  if (!record || record.readUInt32LE(0) !== ZIP64_EOCD_SIG) return null;

  const cdSize = readUInt64AsSafeNumber(record, 40);
  const cdOffset = readUInt64AsSafeNumber(record, 48);
  if (cdSize == null || cdOffset == null) return null;

  return { cdOffset, cdSize };
}

async function readEocd(fh: FileHandle, fileSize: number): Promise<EocdInfo | null> {
  if (fileSize < 22) return null;

  const tailLength = Math.min(fileSize, MAX_EOCD_SEARCH_BYTES);
  const tailOffset = fileSize - tailLength;
  const tail = await readExactly(fh, tailOffset, tailLength);
  if (!tail) return null;

  for (let pos = tail.length - 22; pos >= 0; pos--) {
    if (tail.readUInt32LE(pos) !== EOCD_SIG) continue;

    const commentLength = tail.readUInt16LE(pos + 20);
    if (pos + 22 + commentLength !== tail.length) continue;

    const eocdOffset = tailOffset + pos;
    const rawCdSize = tail.readUInt32LE(pos + 12);
    const rawCdOffset = tail.readUInt32LE(pos + 16);
    const totalEntries = tail.readUInt16LE(pos + 10);
    const comment = commentLength > 0 ? tail.subarray(pos + 22).toString('utf-8') : null;

    if (rawCdSize === UINT32_MAX || rawCdOffset === UINT32_MAX || totalEntries === UINT16_MAX) {
      const zip64 = await readZip64Eocd(fh, eocdOffset);
      return zip64 ? { ...zip64, comment } : null;
    }

    return { cdOffset: rawCdOffset, cdSize: rawCdSize, comment };
  }

  return null;
}

function findZip64Extra(extra: Buffer): Buffer | null {
  let pos = 0;

  while (pos + 4 <= extra.length) {
    const headerId = extra.readUInt16LE(pos);
    const dataSize = extra.readUInt16LE(pos + 2);
    const dataStart = pos + 4;
    const dataEnd = dataStart + dataSize;
    if (dataEnd > extra.length) return null;
    if (headerId === ZIP64_EXTRA_FIELD_ID) return extra.subarray(dataStart, dataEnd);
    pos = dataEnd;
  }

  return null;
}

function parseZip64EntryFields(
  rawCompressedSize: number,
  rawUncompressedSize: number,
  rawLocalHeaderOffset: number,
  extra: Buffer,
): Zip64EntryFields | null {
  const needsCompressedSize = rawCompressedSize === UINT32_MAX;
  const needsUncompressedSize = rawUncompressedSize === UINT32_MAX;
  const needsLocalHeaderOffset = rawLocalHeaderOffset === UINT32_MAX;

  if (!needsCompressedSize && !needsUncompressedSize && !needsLocalHeaderOffset) {
    return {
      compressedSize: rawCompressedSize,
      uncompressedSize: rawUncompressedSize,
      localHeaderOffset: rawLocalHeaderOffset,
    };
  }

  const zip64 = findZip64Extra(extra);
  if (!zip64) return null;

  let pos = 0;
  const readNext = (): number | null => {
    if (pos + 8 > zip64.length) return null;
    const value = readUInt64AsSafeNumber(zip64, pos);
    pos += 8;
    return value;
  };

  const uncompressedSize = needsUncompressedSize ? readNext() : rawUncompressedSize;
  const compressedSize = needsCompressedSize ? readNext() : rawCompressedSize;
  const localHeaderOffset = needsLocalHeaderOffset ? readNext() : rawLocalHeaderOffset;

  if (uncompressedSize == null || compressedSize == null || localHeaderOffset == null) return null;
  return { compressedSize, uncompressedSize, localHeaderOffset };
}

async function readDataStart(fh: FileHandle, fileSize: number, localHeaderOffset: number): Promise<number | null> {
  if (!isRangeInside(localHeaderOffset, 30, fileSize)) return null;

  const header = await readExactly(fh, localHeaderOffset, 30);
  if (!header || header.readUInt32LE(0) !== LFH_SIG) return null;

  const fileNameLength = header.readUInt16LE(26);
  const extraLength = header.readUInt16LE(28);
  const dataStart = localHeaderOffset + 30 + fileNameLength + extraLength;
  if (!isRangeInside(localHeaderOffset, dataStart - localHeaderOffset, fileSize)) return null;

  return dataStart;
}

export async function readCbzZipIndex(filePath: string): Promise<CbzZipIndex | null> {
  let fh: FileHandle | undefined;

  try {
    fh = await open(filePath, 'r');
    const stat = await fh.stat();
    const fileSize = stat.size;
    if (!isSafeNonNegativeInteger(fileSize)) return null;

    const eocd = await readEocd(fh, fileSize);
    if (!eocd || !isRangeInside(eocd.cdOffset, eocd.cdSize, fileSize) || eocd.cdSize > MAX_CENTRAL_DIRECTORY_BYTES) return null;

    const entries: CbzZipEntry[] = [];
    // Read the entire central directory in one I/O and defer local-header reads until an entry is
    // actually opened. Avoids O(N) random-offset preads across network shares.
    const cdBuf = eocd.cdSize === 0 ? Buffer.alloc(0) : await readExactly(fh, eocd.cdOffset, eocd.cdSize);
    if (!cdBuf) return null;

    let pos = 0;
    while (pos + 46 <= cdBuf.length) {
      if (cdBuf.readUInt32LE(pos) !== CDFH_SIG) break;

      const compression = cdBuf.readUInt16LE(pos + 10);
      const rawCompressedSize = cdBuf.readUInt32LE(pos + 20);
      const rawUncompressedSize = cdBuf.readUInt32LE(pos + 24);
      const fileNameLength = cdBuf.readUInt16LE(pos + 28);
      const extraLength = cdBuf.readUInt16LE(pos + 30);
      const commentLength = cdBuf.readUInt16LE(pos + 32);
      const rawLocalHeaderOffset = cdBuf.readUInt32LE(pos + 42);
      const variableStart = pos + 46;
      const nextPos = variableStart + fileNameLength + extraLength + commentLength;

      if (nextPos > cdBuf.length) return null;

      const name = cdBuf.subarray(variableStart, variableStart + fileNameLength).toString('utf-8');
      const extra = cdBuf.subarray(variableStart + fileNameLength, variableStart + fileNameLength + extraLength);
      const zip64Fields = parseZip64EntryFields(rawCompressedSize, rawUncompressedSize, rawLocalHeaderOffset, extra);
      if (
        zip64Fields &&
        isRangeInside(zip64Fields.localHeaderOffset, 30, fileSize) &&
        isRangeInside(zip64Fields.localHeaderOffset + 30, zip64Fields.compressedSize, fileSize)
      ) {
        entries.push({
          name,
          compression,
          compressedSize: zip64Fields.compressedSize,
          uncompressedSize: zip64Fields.uncompressedSize,
          localHeaderOffset: zip64Fields.localHeaderOffset,
        });
      }

      pos = nextPos;
    }

    return { entries, comment: eocd.comment };
  } catch {
    return null;
  } finally {
    await fh?.close();
  }
}

async function resolveDataStartOnHandle(fh: FileHandle, fileSize: number, entry: CbzZipEntry): Promise<number | null> {
  if (entry.dataStart != null) {
    return isRangeInside(entry.dataStart, entry.compressedSize, fileSize) ? entry.dataStart : null;
  }
  const dataStart = await readDataStart(fh, fileSize, entry.localHeaderOffset);
  if (dataStart == null || !isRangeInside(dataStart, entry.compressedSize, fileSize)) return null;
  entry.dataStart = dataStart;
  return dataStart;
}

/** Resolves and caches an entry's payload offset by reading its 30-byte local file header once. */
export async function resolveCbzZipEntryDataStart(filePath: string, entry: CbzZipEntry): Promise<number | null> {
  if (entry.dataStart != null) return entry.dataStart;

  let fh: FileHandle | undefined;
  try {
    fh = await open(filePath, 'r');
    const stat = await fh.stat();
    if (!isSafeNonNegativeInteger(stat.size)) return null;
    return await resolveDataStartOnHandle(fh, stat.size, entry);
  } catch {
    return null;
  } finally {
    await fh?.close();
  }
}

export function isSupportedCbzZipCompression(entry: CbzZipEntry): boolean {
  return entry.compression === 0 || entry.compression === 8;
}

export function createCbzZipEntryReadStream(filePath: string, entry: CbzZipEntry, maxBytes = MAX_CBZ_ENTRY_BYTES): NodeJS.ReadableStream {
  if (!isSupportedCbzZipCompression(entry)) {
    throw new Error(`Unsupported ZIP compression method: ${entry.compression}`);
  }
  if (entry.compressedSize === 0) {
    return Readable.from(Buffer.alloc(0));
  }
  if (entry.dataStart == null) {
    throw new Error('CBZ ZIP entry dataStart must be resolved before streaming');
  }

  const raw = createReadStream(filePath, {
    start: entry.dataStart,
    end: entry.dataStart + entry.compressedSize - 1,
  });

  if (entry.compression === 0) return raw;

  // `pipeline`, unlike `pipe`, carries an error or an early close from any stage to all of them,
  // so a rejected entry or a client that goes away does not leave the file open.
  const guard = new EntrySizeGuard(maxBytes);
  pipeline(raw, createInflateRaw(), guard, () => undefined);
  return guard;
}

/**
 * The whole entry in memory, or null when it is unreadable or would expand past `maxBytes`. The
 * declared size alone is not trusted: inflation itself is capped, since a header can understate.
 */
export async function extractCbzZipEntry(filePath: string, entry: CbzZipEntry, maxBytes = MAX_CBZ_ENTRY_BYTES): Promise<Buffer | null> {
  if (!isSupportedCbzZipCompression(entry)) return null;
  if (entry.uncompressedSize > maxBytes || entry.compressedSize > maxBytes) return null;

  let fh: FileHandle | undefined;
  try {
    fh = await open(filePath, 'r');
    const stat = await fh.stat();
    if (!isSafeNonNegativeInteger(stat.size)) return null;
    const dataStart = await resolveDataStartOnHandle(fh, stat.size, entry);
    if (dataStart == null) return null;

    const payload = await readExactly(fh, dataStart, entry.compressedSize);
    if (!payload) return null;
    if (entry.compression === 0) return payload;
    try {
      return inflateRawSync(payload, { maxOutputLength: maxBytes });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') return null;
      throw error;
    }
  } finally {
    await fh?.close();
  }
}
