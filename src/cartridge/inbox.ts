import { CAPS } from "./binary.js";
import { context, occurrence, type Row } from "./rows.js";
import { decodeCartridge, type Reading, type Scan, type Source } from "./stream.js";

export type Located<R extends Row = Row> = { row: R; sources: Source[] };
export type Dispute = { key: string; options: Reading[] };
export type Group = {
  zone: string;
  shift: number;
  agreed: Located[];
  disputed: Dispute[];
};
export interface Inbox {
  cartridges: Map<number, Scan>;
  copies: Map<number, number>;
  groups: Map<string, Group>;
  notes: Array<{ position: number; reason: string; cartridge?: number }>;
}

function assemble(groups: Map<string, Reading[]>) {
  const result = new Map<string, Group>();
  for (const [key, rows] of Array.from(groups).sort(([a], [b]) => a.localeCompare(b, "en"))) {
    const { zone, shift } = rows[0].row;
    const group: Group = { zone, shift, agreed: [], disputed: [] };
    const claimed = new Map<string, Reading[]>();
    for (const item of rows) {
      const identity = occurrence(item.row);
      const options = claimed.get(identity) ?? [];
      options.push(item);
      claimed.set(identity, options);
    }
    for (const [identity, options] of claimed) {
      const first = options[0].row;
      if (options.some(item => JSON.stringify(item.row) !== JSON.stringify(first))) {
        group.disputed.push({ key: identity, options });
      } else {
        group.agreed.push({ row: first, sources: options.map(item => item.source) });
      }
    }
    group.agreed.sort((a, b) => a.row.minute - b.row.minute || occurrence(a.row).localeCompare(occurrence(b.row), "en"));
    group.disputed.sort((a, b) => a.key.localeCompare(b.key, "en"));
    result.set(key, group);
  }
  return result;
}

export function loadInbox(inputs: readonly Buffer[]): Inbox {
  if (inputs.length > CAPS.files || inputs.reduce((total, value) => total + value.length, 0) > CAPS.total) {
    throw new RangeError("material input limit exceeded");
  }
  const source = new Map<number, Array<{ position: number; scan: Scan }>>();
  const notes: Inbox["notes"] = [];
  for (const [position, raw] of inputs.entries()) {
    try {
      const scan = decodeCartridge(raw);
      const options = source.get(scan.cartridge) ?? [];
      options.push({ position, scan });
      source.set(scan.cartridge, options);
    } catch (error) {
      if (!(error instanceof RangeError)) {
        throw error;
      }
      notes.push({ position, reason: error.message });
    }
  }
  const cartridges = new Map<number, Scan>();
  const copies = new Map<number, number>();
  const groups = new Map<string, Reading[]>();
  let accepted = 0;
  for (const [id, options] of Array.from(source).sort(([a], [b]) => a - b)) {
    const first = options[0].scan;
    if (options.some(option => option.scan.checksum !== first.checksum)) {
      for (const option of options) {
        notes.push({ position: option.position, cartridge: id, reason: "different originals claim cartridge" });
      }
      continue;
    }
    cartridges.set(id, first);
    copies.set(id, options.length - 1);
    if (!first.complete) {
      notes.push({ position: options[0].position, cartridge: id, reason: "cartridge unsealed" });
    }
    accepted += first.entries.length;
    if (accepted > 30_000) {
      throw new RangeError("too many accepted shift records");
    }
    for (const item of first.entries) {
      const tag = context(item.row.zone, item.row.shift);
      const list = groups.get(tag) ?? [];
      list.push(item);
      groups.set(tag, list);
    }
  }
  notes.sort((a, b) => a.position - b.position);
  return { cartridges, copies, groups: assemble(groups), notes };
}

export function openShift(inbox: Inbox, zone: string, shift: number): Group {
  return inbox.groups.get(context(zone, shift)) ?? { zone, shift, agreed: [], disputed: [] };
}

export function records<K extends Row["kind"]>(group: Group, kind: K): Located<Extract<Row, { kind: K }>>[] {
  return group.agreed.filter((item): item is Located<Extract<Row, { kind: K }>> => item.row.kind === kind);
}

export function isSealed(inbox: Inbox, source: Source) {
  return inbox.cartridges.get(source.cartridge)?.complete ?? false;
}

export function intakeReport(inbox: Inbox) {
  const cartridges = Array.from(inbox.cartridges.values()).map(item => ({
    id: item.cartridge, edition: item.edition, complete: item.complete, fingerprint: item.checksum,
    copies: inbox.copies.get(item.cartridge)!, accepted: item.entries.length, problems: item.problems,
  }));
  const shifts = Array.from(inbox.groups.values()).map(group => ({
    zone: group.zone, shift: group.shift, records: group.agreed.length, disputed: group.disputed.map(x => x.key),
  }));
  return { cartridges, shifts, notes: inbox.notes };
}
