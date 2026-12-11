import { createHash } from "node:crypto";

export const CAPS = {
  file: 8 * 1024 * 1024,
  total: 32 * 1024 * 1024,
  files: 32,
  rows: 6_000,
  payload: 4_096,
} as const;

export class Reader {
  offset = 0;
  constructor(readonly buffer: Buffer) {}

  read(size: number) {
    if (!Number.isSafeInteger(size) || size < 0 || size > this.buffer.length - this.offset) {
      throw new RangeError("incomplete field");
    }
    const result = this.buffer.subarray(this.offset, this.offset + size);
    this.offset += size;
    return result;
  }

  byte() {
    return this.read(1)[0];
  }

  short() {
    return this.read(2).readUInt16LE();
  }

  word() {
    return this.read(4).readUInt32LE();
  }

  name() {
    const raw = this.read(this.byte());
    if (raw.some(byte => byte > 127)) {
      throw new RangeError("only ASCII names are supported");
    }
    return identifier(raw.toString("ascii"));
  }

  done() {
    if (this.offset !== this.buffer.length) {
      throw new RangeError("trailing record bytes");
    }
  }
}

export function integer(input: number, min: number, max: number, subject: string) {
  if (!Number.isSafeInteger(input) || input < min || input > max) {
    throw new RangeError("invalid " + subject);
  }
  return input;
}

export function identifier(raw: string) {
  if (typeof raw !== "string" || !/^[A-Z][A-Z0-9-]{0,23}$/.test(raw)) {
    throw new RangeError("invalid identifier");
  }
  return raw;
}

export function atom(value: number) {
  return Buffer.from([integer(value, 0, 255, "byte")]);
}

export function short(value: number) {
  const binary = Buffer.alloc(2);
  binary.writeUInt16LE(integer(value, 0, 65535, "short"));
  return binary;
}

export function word(value: number) {
  const binary = Buffer.alloc(4);
  binary.writeUInt32LE(integer(value, 0, 0xffffffff, "word"));
  return binary;
}

export function name(value: string) {
  const bytes = Buffer.from(identifier(value), "ascii");
  return Buffer.concat([atom(bytes.length), bytes]);
}

export function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

const crc = new Uint32Array(256);
for (let b = 0; b < crc.length; b++) {
  let value = b;
  for (let n = 0; n < 8; n++) {
    const feedback = value & 1 ? 0xedb88320 : 0;
    value = (value >>> 1) ^ feedback;
  }
  crc[b] = value >>> 0;
}

export function checksum(bytes: Buffer) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value = (value >>> 8) ^ crc[(value ^ byte) & 255];
  }
  return (value ^ 0xffffffff) >>> 0;
}
