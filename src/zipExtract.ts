// Pure Node.js ZIP extractor with zip-slip protection and zero external dependencies.
import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";

const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_CD = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

const MAX_ENTRIES = 20_000;
const MAX_TOTAL_BYTES = 1024 * 1024 * 1024; // 1 GiB

export interface ExtractZipOptions {
  /** Skip entries whose normalized path starts with any of these prefixes. */
  skipPrefixes?: string[];
  /** Strip a leading directory prefix if present on an entry. */
  stripPrefix?: string;
}

export interface ZipEntryInfo {
  name: string;
  isDirectory: boolean;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  flags: number;
  externalAttributes: number;
}

/** True when the buffer starts with a ZIP local file header or empty archive signature. */
export function isZipBuffer(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  const sig = buf.readUInt32LE(0);
  return sig === SIG_LOCAL || sig === SIG_EOCD;
}

/** True when a file name represents an archive that should be extracted (not an Office document). */
export function isExtractableZipName(name: string): boolean {
  return name.toLowerCase().endsWith(".zip");
}

function isOsNoise(normalized: string): boolean {
  const parts = normalized.split("/");
  const last = parts[parts.length - 1];
  return (
    parts.slice(0, -1).some((p) => p.toLowerCase() === "__macosx") ||
    last.startsWith("._") ||
    last.toLowerCase() === ".ds_store" ||
    last.toLowerCase() === "thumbs.db" ||
    last.toLowerCase() === "desktop.ini"
  );
}

/** Normalizes an archive entry path and rejects path traversal, absolute paths, drive letters, and NUL bytes. */
export function safeArchivePath(rawName: string): string | null {
  if (rawName.includes("\0")) throw new Error(`Invalid archive entry path: ${rawName}`);
  const normalized = rawName.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized) return null;
  if (/^[A-Za-z]:/.test(normalized)) throw new Error(`Absolute archive entry path is not allowed: ${rawName}`);
  const parts = normalized.split("/");
  for (const part of parts) {
    if (part === "..") throw new Error(`Path traversal is not allowed in archive entry: ${rawName}`);
  }
  const clean = parts.filter((p) => p !== "" && p !== ".").join("/");
  return clean || null;
}

function findEocd(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) return i;
    }
  }
  throw new Error("Invalid ZIP archive: end of central directory record not found.");
}

function parseZip64Extra(
  extra: Buffer,
  needUncomp: boolean,
  needComp: boolean,
  needOffset: boolean,
): { uncomp?: number; comp?: number; offset?: number } {
  let pos = 0;
  while (pos + 4 <= extra.length) {
    const id = extra.readUInt16LE(pos);
    const size = extra.readUInt16LE(pos + 2);
    pos += 4;
    if (id === 0x0001 && pos + size <= extra.length) {
      let cur = pos;
      const result: { uncomp?: number; comp?: number; offset?: number } = {};
      if (needUncomp && cur + 8 <= pos + size) {
        result.uncomp = Number(extra.readBigUInt64LE(cur));
        cur += 8;
      }
      if (needComp && cur + 8 <= pos + size) {
        result.comp = Number(extra.readBigUInt64LE(cur));
        cur += 8;
      }
      if (needOffset && cur + 8 <= pos + size) {
        result.offset = Number(extra.readBigUInt64LE(cur));
      }
      return result;
    }
    pos += size;
  }
  return {};
}

/** Parses Central Directory entries from a ZIP buffer. */
export function listZipEntries(buf: Buffer): ZipEntryInfo[] {
  if (buf.length < 22) throw new Error("Invalid ZIP archive: file is too short.");
  const eocdOffset = findEocd(buf);
  let entryCount = buf.readUInt16LE(eocdOffset + 10);
  let cdSize = buf.readUInt32LE(eocdOffset + 12);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locatorOffset = eocdOffset - 20;
    if (locatorOffset >= 0 && buf.readUInt32LE(locatorOffset) === SIG_ZIP64_LOCATOR) {
      const zip64Offset = Number(buf.readBigUInt64LE(locatorOffset + 8));
      if (zip64Offset >= 0 && zip64Offset + 56 <= buf.length && buf.readUInt32LE(zip64Offset) === SIG_ZIP64_EOCD) {
        entryCount = Number(buf.readBigUInt64LE(zip64Offset + 32));
        cdSize = Number(buf.readBigUInt64LE(zip64Offset + 40));
        cdOffset = Number(buf.readBigUInt64LE(zip64Offset + 48));
      }
    }
  }

  if (entryCount > MAX_ENTRIES) {
    throw new Error(`ZIP archive has too many entries (${entryCount}, max ${MAX_ENTRIES}).`);
  }
  if (cdOffset < 0 || cdOffset + cdSize > buf.length) {
    throw new Error("Invalid ZIP archive: central directory lies outside buffer.");
  }

  const entries: ZipEntryInfo[] = [];
  let pos = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== SIG_CD) {
      throw new Error("Invalid ZIP archive: corrupted central directory header.");
    }
    const flags = buf.readUInt16LE(pos + 8);
    const compressionMethod = buf.readUInt16LE(pos + 10);
    let compressedSize = buf.readUInt32LE(pos + 20);
    let uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const externalAttributes = buf.readUInt32LE(pos + 38);
    let localHeaderOffset = buf.readUInt32LE(pos + 42);

    const nameStart = pos + 46;
    const extraStart = nameStart + nameLen;
    const nextPos = extraStart + extraLen + commentLen;
    if (nextPos > buf.length) throw new Error("Invalid ZIP archive: truncated central directory entry.");

    const name = buf.subarray(nameStart, extraStart).toString("utf8");
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      const z64 = parseZip64Extra(
        buf.subarray(extraStart, extraStart + extraLen),
        uncompressedSize === 0xffffffff,
        compressedSize === 0xffffffff,
        localHeaderOffset === 0xffffffff,
      );
      if (z64.uncomp !== undefined) uncompressedSize = z64.uncomp;
      if (z64.comp !== undefined) compressedSize = z64.comp;
      if (z64.offset !== undefined) localHeaderOffset = z64.offset;
    }

    entries.push({
      name,
      isDirectory: name.endsWith("/") || name.endsWith("\\"),
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      flags,
      externalAttributes,
    });
    pos = nextPos;
  }
  return entries;
}

/** The files of an archive, as their paths inside it. */
function fileNames(entries: ZipEntryInfo[]): string[] {
  return entries.filter((e) => !e.isDirectory).flatMap((e) => {
    const rel = safeArchivePath(e.name);
    return rel && !isOsNoise(rel) ? [rel] : [];
  });
}

/**
 * The top folder of the archive that has the name of the folder it is unpacked into, as a prefix, so that it is not made twice.
 * Empty when there is none, or when it holds a readme of its own, which would take the place of the guide.
 */
function ownFolder(entries: ZipEntryInfo[], destDir: string): string {
  const name = `${path.basename(path.resolve(destDir))}/`.toLowerCase();
  const inside = fileNames(entries).filter((f) => f.toLowerCase().startsWith(name));
  if (inside.length === 0 || inside.some((f) => f.toLowerCase() === `${name}readme.md`)) return "";
  return inside[0].slice(0, name.length);
}

/** Where the files of an archive would land below destDir, in lower case as Windows compares them. */
export function plannedFiles(buf: Buffer, destDir: string): string[] {
  const entries = listZipEntries(buf);
  const own = ownFolder(entries, destDir);
  return fileNames(entries).map((f) => (f.startsWith(own) ? f.slice(own.length) : f).toLowerCase());
}

/** What an archive brings at its top, its folder as a rule, in lower case. */
export function topNames(buf: Buffer): string[] {
  return [...new Set(fileNames(listZipEntries(buf)).map((f) => f.split("/")[0].toLowerCase()))];
}

/** Extracts a ZIP buffer into destDir and returns the normalized relative paths of all written files. */
export function extractZip(buf: Buffer, destDir: string, options: ExtractZipOptions = {}): string[] {
  const entries = listZipEntries(buf);
  const root = path.resolve(destDir);
  fs.mkdirSync(root, { recursive: true });
  const rootPrefix = root.endsWith(path.sep) ? root : root + path.sep;
  const skipPrefixes = (options.skipPrefixes ?? []).map((p) => p.replace(/\\/g, "/").replace(/^\/+/, ""));
  const stripPrefix = options.stripPrefix?.replace(/\\/g, "/").replace(/^\/+/, "") ?? ownFolder(entries, root);

  const written: string[] = [];
  let totalBytes = 0;

  for (const entry of entries) {
    if ((entry.flags & 0x01) !== 0) {
      throw new Error(`Encrypted ZIP entries are not supported: ${entry.name}`);
    }
    const unixMode = (entry.externalAttributes >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new Error(`Symbolic links are not allowed in ZIP archives: ${entry.name}`);
    }

    let rel = safeArchivePath(entry.name);
    if (!rel || isOsNoise(rel)) continue;
    if (stripPrefix && rel.startsWith(stripPrefix)) {
      rel = rel.slice(stripPrefix.length);
      if (!rel) continue;
    }
    if (skipPrefixes.some((prefix) => rel === prefix.replace(/\/$/, "") || rel.startsWith(prefix))) {
      continue;
    }

    const target = path.resolve(root, ...rel.split("/"));
    if (target !== root && !target.startsWith(rootPrefix)) {
      throw new Error(`Archive entry escapes destination folder: ${entry.name}`);
    }

    if (entry.isDirectory) {
      fs.mkdirSync(target, { recursive: true });
      continue;
    }

    const loc = entry.localHeaderOffset;
    if (loc < 0 || loc + 30 > buf.length || buf.readUInt32LE(loc) !== SIG_LOCAL) {
      throw new Error(`Invalid local file header for entry: ${entry.name}`);
    }
    const localNameLen = buf.readUInt16LE(loc + 26);
    const localExtraLen = buf.readUInt16LE(loc + 28);
    const dataStart = loc + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > buf.length) {
      throw new Error(`Truncated file data for entry: ${entry.name}`);
    }

    const compressed = buf.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (entry.compressionMethod === 0) {
      data = compressed;
    } else if (entry.compressionMethod === 8) {
      data = zlib.inflateRawSync(compressed);
    } else {
      throw new Error(`Unsupported ZIP compression method ${entry.compressionMethod} for entry: ${entry.name}`);
    }

    totalBytes += data.length;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new Error("ZIP archive exceeds maximum allowed extracted size.");
    }

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    written.push(rel);
  }

  return written;
}
