/**
 * Read-only archive readers for the verification lab.
 *
 * Release artifacts are untrusted third-party bytes. Nothing here writes an
 * archive member to disk and nothing here executes one: a tarball or zip is
 * decompressed in memory and exposed as `{ path, data }` records. That keeps
 * the "downloaded packages are only read, never run" constraint structural
 * (there is no extracted tree to run by accident, and no symlink or `..`
 * member can escape anywhere because no member is ever materialised).
 */
import { createHash } from "node:crypto";
import * as zlib from "node:zlib";
import { gunzipSync, inflateRawSync } from "node:zlib";

export interface CorpusFile {
  /** Path inside the archive, with the single top-level wrapper directory removed. */
  path: string;
  data: Buffer;
}

export interface Corpus {
  files: CorpusFile[];
  /** Sum of member sizes (regular files only). */
  unpackedBytes: number;
  /** Size of the downloaded archive. */
  archiveBytes: number;
  archiveSha256: string;
}

export class ArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArchiveError";
  }
}

const BLOCK = 512;

function octal(buf: Buffer, start: number, length: number): number {
  const first = buf[start];
  // GNU base-256 extension for sizes that do not fit 11 octal digits.
  if (first !== undefined && (first & 0x80) !== 0) {
    let value = 0;
    for (let i = start + 1; i < start + length; i += 1) {
      value = value * 256 + (buf[i] ?? 0);
    }
    return value;
  }
  const text = buf.toString("latin1", start, start + length).replace(/\0.*$/s, "").trim();
  if (text === "") return 0;
  const value = Number.parseInt(text, 8);
  if (!Number.isFinite(value) || value < 0) {
    throw new ArchiveError(`tar: invalid octal field "${text}"`);
  }
  return value;
}

function cString(buf: Buffer, start: number, length: number): string {
  let end = start;
  const limit = start + length;
  while (end < limit && buf[end] !== 0) end += 1;
  return buf.toString("utf8", start, end);
}

function parsePax(data: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space < 0) break;
    const length = Number.parseInt(data.toString("latin1", offset, space), 10);
    if (!Number.isFinite(length) || length <= 0) break;
    const record = data.toString("utf8", space + 1, offset + length - 1);
    const eq = record.indexOf("=");
    if (eq > 0) out.set(record.slice(0, eq), record.slice(eq + 1));
    offset += length;
  }
  return out;
}

/** Parse an uncompressed tar stream into regular-file members. */
export function readTar(tar: Buffer): CorpusFile[] {
  const files: CorpusFile[] = [];
  let offset = 0;
  let longName: string | null = null;
  let paxPath: string | null = null;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    // Two zero blocks terminate the archive; one is enough for us to stop.
    if (header.every((byte) => byte === 0)) break;
    const size = octal(tar, offset + 124, 12);
    const typeflag = String.fromCharCode(tar[offset + 156] ?? 0);
    const dataStart = offset + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) throw new ArchiveError("tar: member exceeds archive length");
    const next = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (typeflag === "L") {
      longName = cString(tar, dataStart, size);
    } else if (typeflag === "x") {
      paxPath = parsePax(tar.subarray(dataStart, dataEnd)).get("path") ?? null;
    } else if (typeflag === "g") {
      // Global pax header: nothing we need.
    } else {
      let name = cString(tar, offset, 100);
      const magic = tar.toString("latin1", offset + 257, offset + 262);
      if (magic === "ustar") {
        const prefix = cString(tar, offset + 345, 155);
        if (prefix) name = `${prefix}/${name}`;
      }
      if (longName !== null) name = longName;
      if (paxPath !== null) name = paxPath;
      longName = null;
      paxPath = null;
      if (typeflag === "0" || typeflag === "\0") {
        files.push({ path: name, data: tar.subarray(dataStart, dataEnd) });
      }
    }
    offset = next;
  }
  return files;
}

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

/** Parse a zip (VSIX, wheel) into regular-file members. */
export function readZip(zip: Buffer): CorpusFile[] {
  let eocd = -1;
  const floor = Math.max(0, zip.length - 22 - 0xffff);
  for (let i = zip.length - 22; i >= floor; i -= 1) {
    if (zip.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ArchiveError("zip: end of central directory not found");
  const total = zip.readUInt16LE(eocd + 10);
  let offset = zip.readUInt32LE(eocd + 16);
  if (total === 0xffff || offset === 0xffffffff) {
    throw new ArchiveError("zip: zip64 archives are not supported");
  }
  const files: CorpusFile[] = [];
  for (let i = 0; i < total; i += 1) {
    if (zip.readUInt32LE(offset) !== CEN_SIG) throw new ArchiveError("zip: bad central entry");
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const uncompressedSize = zip.readUInt32LE(offset + 24);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const name = zip.toString("utf8", offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith("/")) continue;
    if (zip.readUInt32LE(localOffset) !== LOC_SIG) throw new ArchiveError("zip: bad local header");
    const localName = zip.readUInt16LE(localOffset + 26);
    const localExtra = zip.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localName + localExtra;
    const raw = zip.subarray(start, start + compressedSize);
    let data: Buffer;
    if (method === 0) data = raw;
    else if (method === 8) data = inflateRawSync(raw);
    else throw new ArchiveError(`zip: unsupported compression method ${method} for ${name}`);
    if (data.length !== uncompressedSize) {
      throw new ArchiveError(`zip: size mismatch for ${name}`);
    }
    files.push({ path: name, data });
  }
  return files;
}

/**
 * Remove the single wrapper directory that npm ("package/"), GitHub
 * ("repo-tag/") and VSIX ("extension/") archives put around their content, so
 * the same file has the same path in two versions of one product.
 */
export function stripCommonTopDirectory(files: CorpusFile[]): CorpusFile[] {
  const first = files[0];
  if (!first) return files;
  const slash = first.path.indexOf("/");
  if (slash <= 0) return files;
  const top = first.path.slice(0, slash + 1);
  if (!files.every((file) => file.path.startsWith(top))) return files;
  return files.map((file) => ({ path: file.path.slice(top.length), data: file.data }));
}

export type ArchiveFormat = "tar.gz" | "tar.zst" | "zip";

export function detectFormat(archive: Buffer): ArchiveFormat {
  if (archive[0] === 0x1f && archive[1] === 0x8b) return "tar.gz";
  if (archive[0] === 0x50 && archive[1] === 0x4b) return "zip";
  if (archive[0] === 0x28 && archive[1] === 0xb5 && archive[2] === 0x2f && archive[3] === 0xfd) return "tar.zst";
  throw new ArchiveError("unknown archive format (not gzip, zstd or zip)");
}

function unzstd(archive: Buffer): Buffer {
  const decode = (zlib as { zstdDecompressSync?: (data: Buffer) => Buffer }).zstdDecompressSync;
  if (typeof decode !== "function") throw new ArchiveError("zstd archives need Node.js 22.15 or newer");
  return decode(archive);
}

export interface ReadOptions {
  /** Treat the bytes as one bare file with this name instead of an archive. */
  rawName?: string;
}

export function readArchive(archive: Buffer, options: ReadOptions = {}): Corpus {
  let members: CorpusFile[];
  if (options.rawName !== undefined) {
    // A bare executable starts with a known magic number; anything else
    // (an error page, a redirect body) is refused rather than "read".
    const elf = archive[0] === 0x7f && archive[1] === 0x45 && archive[2] === 0x4c && archive[3] === 0x46;
    const pe = archive[0] === 0x4d && archive[1] === 0x5a;
    const macho = archive.length >= 4 && [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(archive.readUInt32BE(0));
    if (!elf && !pe && !macho) throw new ArchiveError("raw artifact is not an ELF, PE or Mach-O executable");
    members = [{ path: options.rawName, data: archive }];
  } else {
    const format = detectFormat(archive);
    members =
      format === "tar.gz" ? readTar(gunzipSync(archive)) : format === "tar.zst" ? readTar(unzstd(archive)) : readZip(archive);
  }
  const files = (options.rawName !== undefined ? members : stripCommonTopDirectory(members)).sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  let unpackedBytes = 0;
  for (const file of files) unpackedBytes += file.data.length;
  return {
    files,
    unpackedBytes,
    archiveBytes: archive.length,
    archiveSha256: createHash("sha256").update(archive).digest("hex"),
  };
}
