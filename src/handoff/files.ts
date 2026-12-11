import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { CAPS } from "../cartridge/binary.js";
import { loadInbox } from "../cartridge/inbox.js";

const envelopeLimit = Math.ceil(CAPS.total / 3) * 4 + CAPS.file + 1024;

export async function fileWithin(path: string, max: number) {
  if (!Number.isSafeInteger(max) || max < 0 || max > envelopeLimit) {
    throw new RangeError("invalid file allowance");
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(max)) {
      throw new RangeError("source file outside agreed limit");
    }
    const bytes = Buffer.alloc(Number(before.size));
    let next = 0;
    while (next < bytes.length) {
      const { bytesRead } = await file.read(bytes, next, bytes.length - next, next);
      if (!bytesRead) {
        throw new RangeError("source ended during read");
      }
      next += bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) {
      throw new RangeError("source changed during read");
    }
    return bytes;
  } finally {
    await file.close();
  }
}

export async function inputSet(paths: string[]) {
  if (!paths.length || paths.length > CAPS.files) {
    throw new RangeError("provide between 1 and 32 material files");
  }
  const materials = [];
  let available: number = CAPS.total;
  for (const file of paths) {
    const bytes = await fileWithin(file, Math.min(available, CAPS.file));
    materials.push(bytes);
    available -= bytes.length;
  }
  return { materials, inbox: loadInbox(materials) };
}

export async function receiptFile(path: string) {
  const input = await fileWithin(path, CAPS.file);
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input)) as unknown;
}

export async function deliveryFile(path: string) {
  const input = await fileWithin(path, envelopeLimit);
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input)) as unknown;
}
