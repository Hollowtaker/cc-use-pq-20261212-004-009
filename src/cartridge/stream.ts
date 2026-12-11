import { CAPS, checksum, digest, integer, word } from "./binary.js";
import { decodeRow, encodeRow, type Row } from "./rows.js";

export interface Source {
  cartridge: number;
  sequence: number;
  from: number;
  to: number;
  digest: string;
}

export interface Reading {
  row: Row;
  source: Source;
}

export interface Scan {
  cartridge: number;
  edition: number;
  checksum: string;
  complete: boolean;
  entries: Reading[];
  problems: Array<{ offset: number; issue: string; sequence?: number }>;
}

const prefix = Buffer.from([126, 65, 68, 86]);
const headSize = 20;
const rowHeader = 12;
const footerSize = 12;
const marker = 0xc7;
const footer = Buffer.from("END3");
const magic = Buffer.from("TBM3");

function head(id: number, edition: 1 | 2, rows: number) {
  const out = Buffer.alloc(headSize);
  magic.copy(out);
  out[4] = integer(edition, 1, 2, "edition");
  out.writeUInt32LE(integer(id, 1, 0xffffffff, "cartridge"), 8);
  out.writeUInt32LE(integer(rows, 0, CAPS.rows, "row count"), 12);
  out.writeUInt32LE(checksum(out.subarray(0, 16)), 16);
  return out;
}

function frame(row: Row, sequence: number, edition: 1 | 2) {
  const { code, bytes } = encodeRow(row);
  integer(bytes.length, 1, CAPS.payload, "payload");
  const out = Buffer.alloc(rowHeader);
  prefix.copy(out);
  out[4] = marker;
  out[5] = code;
  out.writeUInt16LE(bytes.length, 6);
  out.writeUInt32LE(sequence, 8);
  const raw = Buffer.concat([out, bytes]);
  const crc = word(checksum(edition === 1 ? bytes : raw));
  return Buffer.concat([raw, crc]);
}

export function encodeCartridge(id: number, edition: 1 | 2, rows: readonly Row[]) {
  const header = head(id, edition, rows.length);
  const frames = rows.map((row, index) => frame(row, index + 1, edition));
  const size = header.length + footerSize + frames.reduce((a, row) => a + row.length, 0);
  integer(size, footerSize + headSize, CAPS.file, "cartridge size");
  const summary = Buffer.concat([footer, word(rows.length)]);
  return Buffer.concat([header, ...frames, summary, word(checksum(summary))], size);
}

function readHead(input: Buffer) {
  if (input.length < headSize || input.length > CAPS.file || !input.subarray(0, 4).equals(magic)) {
    throw new RangeError("unrecognized cartridge header");
  }
  const edition = integer(input[4], 1, 2, "edition");
  if (input[5] || input.readUInt16LE(6) || checksum(input.subarray(0, 16)) !== input.readUInt32LE(16)) {
    throw new RangeError("cannot validate cartridge header");
  }
  const cartridge = integer(input.readUInt32LE(8), 1, 0xffffffff, "cartridge");
  const count = integer(input.readUInt32LE(12), 0, CAPS.rows, "row count");
  return { edition, cartridge, count };
}

function shape(input: Buffer, offset: number, end: number, count: number) {
  if (end - offset < rowHeader + 4 || !input.subarray(offset, offset + 4).equals(prefix)) {
    return null;
  }
  const code = input[offset + 5];
  const size = input.readUInt16LE(offset + 6);
  const sequence = input.readUInt32LE(offset + 8);
  const dataFrom = offset + rowHeader;
  const dataTo = dataFrom + size;
  const next = dataTo + 4;
  if (input[offset + 4] !== marker || size < 1 || size > CAPS.payload || sequence < 1 || sequence > count || next > end) {
    return null;
  }
  return { code, sequence, dataFrom, dataTo, next };
}

export function decodeCartridge(input: Buffer): Scan {
  const { edition, cartridge, count } = readHead(input);
  const scan: Scan = { cartridge, edition, checksum: digest(input), complete: false, entries: [], problems: [] };
  let end = input.length;
  if (end >= headSize + footerSize && input.subarray(end - footerSize, end - footerSize + 4).equals(footer)) {
    end -= footerSize;
    const data = input.subarray(end, end + 8);
    if (data.readUInt32LE(4) === count && checksum(data) === input.readUInt32LE(end + 8)) {
      scan.complete = true;
    } else {
      scan.problems.push({ offset: end, issue: "incorrect closing marker" });
    }
  } else {
    scan.problems.push({ offset: end, issue: "no complete closing marker" });
  }

  let offset = headSize;
  let physical = 0;
  let recoveryAllowance = input.length * 2;
  const seen = new Set<number>();
  const disputed = new Set<number>();
  while (offset < end) {
    const found = input.indexOf(prefix, offset);
    if (found < 0 || found >= end) {
      scan.problems.push({ offset, issue: "unreadable tail" });
      break;
    }
    if (found !== offset) {
      scan.problems.push({ offset, issue: "gap before next frame" });
    }
    physical++;
    if (physical > CAPS.rows * 2) {
      scan.problems.push({ offset: found, issue: "frame scan budget exhausted" });
      break;
    }
    const boundary = shape(input, found, end, count);
    if (!boundary) {
      scan.problems.push({ offset: found, issue: "invalid frame boundary" });
      offset = found + prefix.length;
      continue;
    }
    const payload = input.subarray(boundary.dataFrom, boundary.dataTo);
    const hashed = edition === 1 ? payload : input.subarray(found, boundary.dataTo);
    recoveryAllowance -= hashed.length;
    if (recoveryAllowance < 0) {
      scan.problems.push({ offset: found, issue: "checksum scan budget exhausted" });
      break;
    }
    if (checksum(hashed) !== input.readUInt32LE(boundary.dataTo)) {
      scan.problems.push({ offset: found, sequence: boundary.sequence, issue: "frame checksum mismatch" });
      offset = found + prefix.length;
      continue;
    }
    offset = boundary.next;
    if (seen.has(boundary.sequence)) {
      scan.problems.push({ offset: found, sequence: boundary.sequence, issue: "duplicate frame sequence" });
      disputed.add(boundary.sequence);
      continue;
    }
    seen.add(boundary.sequence);
    try {
      const row = decodeRow(boundary.code, payload);
      scan.entries.push({ row, source: {
        cartridge, sequence: boundary.sequence, from: found, to: offset, digest: digest(input.subarray(found, offset)),
      } });
    } catch (error) {
      if (!(error instanceof RangeError)) {
        throw error;
      }
      scan.problems.push({ offset: found, sequence: boundary.sequence, issue: error.message });
    }
  }
  scan.entries = scan.entries.filter(item => !disputed.has(item.source.sequence)).sort((a, b) => a.source.sequence - b.source.sequence);
  if (scan.entries.length !== count) {
    scan.problems.push({ offset: end, issue: "missing accepted sequence" });
  }
  return scan;
}
