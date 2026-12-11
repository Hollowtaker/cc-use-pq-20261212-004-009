import { encodeCartridge, decodeCartridge } from "../src/cartridge/stream.js";
import type { Row } from "../src/cartridge/rows.js";

export const ZONE = "NORTH";
export const SHIFT = 17;

export function scenario(options: { shift?: number; zone?: string; owner?: string; to?: string; start?: number } = {}) {
  const { shift = SHIFT, zone = ZONE, owner = "CREW-A", to = "CREW-B", start = 100 } = options;
  const scope = { zone, shift };
  const [mid, end] = [start + 10, start + 20];
  const plan: Row = { ...scope, kind: "plan", minute: 0, owner, unit: "DRIVE-9", open: 5, close: 50, front: start, target: end + 20 };
  const ground: Row = { ...scope, kind: "ground", minute: 4, owner: "GEO", limit: end + 20, maximumTorque: 82, minimumFlow: 18 };
  const run1: Row = { ...scope, kind: "advance", minute: 12, owner, unit: "DRIVE-9", run: 1, start, end: mid };
  const run2: Row = { ...scope, kind: "advance", minute: 32, owner, unit: "DRIVE-9", run: 2, start: mid, end };
  const measure1: Row = { ...scope, kind: "condition", minute: 10, owner: "MONITOR", unit: "DRIVE-9", run: 1, torque: 61, flow: 42 };
  const measure2: Row = { ...scope, kind: "condition", minute: 31, owner: "MONITOR", unit: "DRIVE-9", run: 2, torque: 78, flow: 35 };
  const hold: Row = { ...scope, kind: "hold", minute: 16, owner, ticket: "AREA-9", cause: "support" };
  const release: Row = { ...scope, kind: "release", minute: 30, owner: "SAFETY", ticket: "AREA-9", inspector: "REVIEWER" };
  const inspect1: Row = { ...scope, kind: "inspection", minute: 13, owner: "SUPPORT", from: start, through: mid, grade: "clear" };
  const inspect2: Row = { ...scope, kind: "inspection", minute: 45, owner: "SUPPORT", from: mid, through: end, grade: "clear" };
  const turnover: Row = { ...scope, kind: "turnover", minute: 51, owner, to, front: end, acknowledged: true };
  const id = shift * 10;
  const manifest = encodeCartridge(id + 1, 1, [plan, ground, turnover]);
  const field = encodeCartridge(id + 2, 2, [run1, measure1, hold, release, run2, measure2]);
  const survey = encodeCartridge(id + 3, 2, [inspect1, inspect2]);
  const full = [manifest, field, survey];
  return { full, manifest, field, survey, id, plan, ground, run1, run2, measure1, measure2, inspect1, inspect2, hold, release, turnover };
}

export function flaw(input: Buffer, sequence: number) {
  const match = decodeCartridge(input).entries.find(row => row.source.sequence === sequence);
  if (!match) {
    throw new Error("frame fixture is missing");
  }
  const copy = Buffer.from(input);
  copy[match.source.from + 12] ^= 8;
  return copy;
}
