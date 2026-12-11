import { isSealed, records, type Group, type Inbox, type Located } from "../cartridge/inbox.js";
import type { Ground, Hold, Release, ShiftPlan } from "../cartridge/rows.js";
import type { Source } from "../cartridge/stream.js";

export interface GroundWindow {
  rows: Located<Ground>[];
  rejected: Array<{ minute: number; reason: string; sources: Source[] }>;
}

export function verified<T extends Located>(inbox: Inbox, item: T): T | null {
  const sources = item.sources.filter(x => isSealed(inbox, x));
  return sources.length ? { ...item, sources } : null;
}

export function groundWindows(inbox: Inbox, group: Group, plan: ShiftPlan): GroundWindow {
  const result: GroundWindow = { rows: [], rejected: [] };
  for (const item of records(group, "ground")) {
    const ground = item.row;
    if (ground.owner !== "GEO" || ground.minute > plan.close || ground.limit < plan.front) {
      result.rejected.push({ minute: ground.minute, reason: "ground authorization is outside plan", sources: item.sources });
      continue;
    }
    const accepted = verified(inbox, item);
    if (!accepted) {
      result.rejected.push({ minute: ground.minute, reason: "ground authorization is unsealed", sources: item.sources });
      continue;
    }
    result.rows.push(accepted);
  }
  return result;
}

export interface Closure {
  ticket: string;
  opened: number;
  released: number | null;
  reason: string;
  evidence: Source[];
}
type ReleaseItem = Located<Release>;
type HoldItem = Located<Hold>;

function qualify(hold: HoldItem, release: ReleaseItem | undefined, plan: ShiftPlan) {
  if (!release) {
    return { closed: false, reason: "release missing" };
  }
  if (release.row.owner !== "SAFETY" || release.row.inspector === plan.owner) {
    return { closed: false, reason: "release not independent" };
  }
  if (release.row.minute <= hold.row.minute || release.row.minute > plan.close) {
    return { closed: false, reason: "release outside active period" };
  }
  return { closed: true, reason: "released" };
}

export function interlocks(inbox: Inbox, group: Group, plan: ShiftPlan) {
  const released = new Map<string, ReleaseItem>();
  for (const record of records(group, "release")) {
    const safe = verified(inbox, record);
    if (safe) {
      released.set(record.row.ticket, safe);
    }
  }
  const holds: Closure[] = [];
  for (const hold of records(group, "hold")) {
    const row = hold.row;
    const hasEvidence = verified(inbox, hold);
    const release = released.get(row.ticket);
    const checked = qualify(hold, release, plan);
    const cleared = Boolean(hasEvidence && checked.closed);
    holds.push({ ticket: row.ticket, opened: row.minute, released: cleared ? release!.row.minute : null,
      evidence: [...(hasEvidence?.sources ?? hold.sources), ...(release?.sources ?? [])],
      reason: hasEvidence ? checked.reason : "hold source requires confirmation" });
  }
  for (const conflict of group.disputed.filter(item => item.key.startsWith("hold/"))) {
    holds.push({ ticket: conflict.key.slice(5), opened: Math.min(...conflict.options.map(x => x.row.minute)),
      released: null, evidence: conflict.options.map(x => x.source), reason: "hold has competing records" });
  }
  return holds.sort((a, b) => a.opened - b.opened || a.ticket.localeCompare(b.ticket, "en"));
}

export function activeInterlocks(windows: readonly Closure[], minute: number) {
  return windows.filter(item => item.opened <= minute && (item.released === null || item.released > minute));
}
