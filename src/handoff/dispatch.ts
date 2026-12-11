import { CAPS, digest, integer } from "../cartridge/binary.js";
import { loadInbox, type Inbox } from "../cartridge/inbox.js";
import { confirmTurnover, readReceipt, type Receipt } from "./receipt.js";

export interface Cargo {
  id: number;
  raw: Buffer;
}

export function assembleDispatch(inbox: Inbox, originals: Buffer[], input: unknown, cap: number) {
  integer(cap, 1, CAPS.total, "dispatch ceiling");
  if (!confirmTurnover(inbox, input).valid) {
    return { ready: false as const, reason: "receipt not confirmed" };
  }
  if (originals.length > CAPS.files || originals.reduce((sum, raw) => sum + raw.length, 0) > CAPS.total) {
    throw new RangeError("invalid set of dispatch originals");
  }
  const receipt = readReceipt(input);
  const picked = new Map(originals.map(raw => [digest(raw), raw]));
  const missing = [];
  const cargo: Cargo[] = [];
  let bytes = 0;
  for (const original of receipt.summary.originals) {
    const stored = picked.get(original.hash);
    if (!stored) {
      missing.push(original.id);
    } else {
      cargo.push({ id: original.id, raw: stored });
      bytes += stored.length;
    }
  }
  if (missing.length) {
    return { ready: false as const, reason: "missing original", missing };
  }
  if (bytes > cap) {
    return { ready: false as const, reason: "dispatch over budget", required: bytes };
  }
  const replay = confirmTurnover(loadInbox(cargo.map(row => row.raw)), receipt);
  if (!replay.valid) {
    return { ready: false as const, reason: "independent replay failed" };
  }
  return { ready: true as const, bytes, cargo };
}

type DeliveryRead = { receipt: Receipt; payload: Buffer[] };

function loadDelivery(raw: unknown): DeliveryRead {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new RangeError("invalid dispatch envelope");
  }
  const row = raw as Record<string, unknown>;
  if (!Object.hasOwn(row, "receipt") || !Object.hasOwn(row, "originals") || Object.keys(row).length !== 2) {
    throw new RangeError("invalid dispatch fields");
  }
  const receipt = readReceipt(row.receipt);
  if (!Array.isArray(row.originals) || row.originals.length < 1 || row.originals.length > CAPS.files
      || row.originals.length !== receipt.summary.originals.length) {
    throw new RangeError("wrong dispatch original count");
  }
  const payload: Buffer[] = [];
  let remaining: number = CAPS.total;
  for (const original of row.originals) {
    if (typeof original !== "string" || original.length === 0
        || original.length > Math.ceil(Math.min(CAPS.file, remaining) / 3) * 4
        || original.length % 4 !== 0 || !/^[0-9A-Za-z+/]+={0,2}$/.test(original)) {
      throw new RangeError("invalid dispatch byte string");
    }
    const decoded = Buffer.from(original, "base64");
    if (decoded.toString("base64") !== original || decoded.length > remaining || decoded.length > CAPS.file) {
      throw new RangeError("inconsistent dispatch bytes");
    }
    remaining -= decoded.length;
    payload.push(decoded);
  }
  const actual = payload.map(raw => digest(raw)).sort();
  const expected = receipt.summary.originals.map(original => original.hash).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new RangeError("dispatch originals changed");
  }
  return { receipt, payload };
}

export function inspectDispatch(raw: unknown) {
  try {
    const decoded = loadDelivery(raw);
    return confirmTurnover(loadInbox(decoded.payload), decoded.receipt);
  } catch (error) {
    if (!(error instanceof RangeError)) {
      throw error;
    }
    return { valid: false as const, reason: error.message };
  }
}
