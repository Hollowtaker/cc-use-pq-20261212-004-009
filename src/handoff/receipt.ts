import { digest, identifier, integer } from "../cartridge/binary.js";
import type { Source } from "../cartridge/stream.js";
import type { Inbox } from "../cartridge/inbox.js";
import { reviewShift } from "../drive/review.js";

export interface Summary {
  zone: string;
  shift: number;
  front: number;
  receiver: string;
  originals: { id: number; hash: string }[];
  evidence: Source[];
}

export interface Receipt {
  edition: "turnover/3";
  summary: Summary;
  seal: string;
}

export function issueTurnover(inbox: Inbox, zone: string, shift: number): Receipt | null {
  const current = reviewShift(inbox, zone, shift);
  if (current.state !== "ready" || !current.handover || !current.source.length) {
    return null;
  }
  const originals = Array.from(new Set(current.source.map(row => row.cartridge)))
    .sort((x, y) => x - y).map(id => ({ id, hash: inbox.cartridges.get(id)!.checksum }));
  const summary: Summary = { zone, shift, front: current.handover.front, receiver: current.handover.receiver,
    originals, evidence: current.source };
  const seal = digest(Buffer.from(JSON.stringify(summary)));
  return { edition: "turnover/3", summary, seal };
}

function object(input: unknown, keys: string[]) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new RangeError("expected a typed receipt object");
  }
  const valid = input as Record<string, unknown>;
  if (Object.keys(valid).length !== keys.length || !keys.every(key => Object.hasOwn(valid, key))) {
    throw new RangeError("unexpected receipt members");
  }
  return valid;
}

function checkHash(value: unknown) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) {
    throw new RangeError("invalid material digest");
  }
  return value;
}

function orderedOriginals(raw: unknown) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 32) {
    throw new RangeError("invalid set of original cartridges");
  }
  let previous = 0;
  return raw.map(value => {
    const row = object(value, ["id", "hash"]);
    const id = integer(row.id as number, previous + 1, 0xffffffff, "original cartridge");
    previous = id;
    return { id, hash: checkHash(row.hash) };
  });
}

function orderedEvidence(raw: unknown, originals: Set<number>) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 30_000) {
    throw new RangeError("invalid evidence list");
  }
  const accepted: Source[] = [];
  for (const value of raw) {
    const row = object(value, ["cartridge", "sequence", "from", "to", "digest"]);
    const cartridge = integer(row.cartridge as number, 1, 0xffffffff, "cartridge");
    const sequence = integer(row.sequence as number, 1, 6000, "sequence");
    const from = integer(row.from as number, 20, 8_388_608, "frame start");
    const to = integer(row.to as number, from + 1, 8_388_608, "frame end");
    const last = accepted.at(-1);
    if (!originals.has(cartridge) || last && (last.cartridge > cartridge
        || last.cartridge === cartridge && last.sequence >= sequence)) {
      throw new RangeError("evidence list contains unregistered or repeated positions");
    }
    accepted.push({ cartridge, sequence, from, to, digest: checkHash(row.digest) });
  }
  return accepted;
}

export function readReceipt(input: unknown): Receipt {
  const raw = object(input, ["edition", "summary", "seal"]);
  if (raw.edition !== "turnover/3") {
    throw new RangeError("unknown turnover receipt");
  }
  const inner = object(raw.summary, ["zone", "shift", "front", "receiver", "originals", "evidence"]);
  const originals = orderedOriginals(inner.originals);
  const summary = {
    zone: identifier(inner.zone as string), shift: integer(inner.shift as number, 1, 65535, "shift"),
    front: integer(inner.front as number, 0, 0xffffffff, "front"), receiver: identifier(inner.receiver as string),
    originals, evidence: orderedEvidence(inner.evidence, new Set(originals.map(row => row.id))),
  };
  const seal = checkHash(raw.seal);
  if (seal !== digest(Buffer.from(JSON.stringify(summary)))) {
    throw new RangeError("receipt checksum differs");
  }
  return { edition: raw.edition, summary, seal };
}

export function confirmTurnover(inbox: Inbox, input: unknown) {
  let saved: Receipt;
  try {
    saved = readReceipt(input);
  } catch (error) {
    if (!(error instanceof RangeError)) {
      throw error;
    }
    return { valid: false as const, reason: "invalid receipt" };
  }
  const absent = saved.summary.originals.filter(row => inbox.cartridges.get(row.id)?.checksum !== row.hash);
  if (absent.length) {
    return { valid: false as const, reason: "material missing or changed", cartridges: absent.map(row => row.id) };
  }
  const { zone, shift } = saved.summary;
  const replayed = issueTurnover(inbox, zone, shift);
  if (!replayed || replayed.seal !== saved.seal) {
    return { valid: false as const, reason: "turnover cannot be reproduced" };
  }
  return { valid: true as const };
}

export function compareEvidence(inbox: Inbox, input: unknown) {
  const receipt = readReceipt(input);
  const byId = new Map(receipt.summary.originals.map(row => [row.id, row.hash]));
  const records = new Map<number, Map<number, Source>>();
  for (const id of byId.keys()) {
    records.set(id, new Map(inbox.cartridges.get(id)?.entries.map(row => [row.source.sequence, row.source]) ?? []));
  }
  return receipt.summary.evidence.map(ref => {
    const cartridge = inbox.cartridges.get(ref.cartridge);
    const found = records.get(ref.cartridge)?.get(ref.sequence);
    let state: "absent" | "record-missing" | "frame-changed" | "cartridge-changed" | "confirmed";
    if (!cartridge) {
      state = "absent";
    } else if (!found) {
      state = "record-missing";
    } else if (ref.from !== found.from || ref.to !== found.to || ref.digest !== found.digest) {
      state = "frame-changed";
    } else if (cartridge.checksum !== byId.get(ref.cartridge)) {
      state = "cartridge-changed";
    } else {
      state = "confirmed";
    }
    return { ref, state };
  });
}
