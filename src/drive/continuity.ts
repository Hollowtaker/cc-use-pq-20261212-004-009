import { context } from "../cartridge/rows.js";
import type { Inbox } from "../cartridge/inbox.js";
import { reviewShift, type Review } from "./review.js";

function issueBetween(previous: Review, current: Review) {
  if (!previous.handover || previous.state !== "ready") {
    return "prior shift not certified";
  }
  if (!current.handover || current.state !== "ready") {
    return "next shift still pending";
  }
  if (previous.handover.receiver !== current.handover.owner) {
    return "receiving team differs";
  }
  if (previous.handover.front !== current.progress?.steps[0]?.start) {
    return "fronts are not continuous";
  }
  return null;
}

export function timeline(inbox: Inbox, zone: string, from: number, to: number) {
  context(zone, from);
  context(zone, to);
  if (from > to || to - from >= 48) {
    throw new RangeError("invalid report window");
  }
  const shifts = [];
  let accepted = 0;
  let prior: Review | null = null;
  for (let shift = from; shift <= to; shift++) {
    const detail = reviewShift(inbox, zone, shift);
    const issue = prior ? issueBetween(prior, detail) : null;
    shifts.push({ shift, state: detail.state, front: detail.progress?.front ?? null,
      receiver: detail.handover?.receiver ?? null, problems: detail.issues, transition: issue });
    if (prior && !issue) {
      accepted++;
    }
    prior = detail;
  }
  return { zone, from, through: to, verifiedLinks: accepted, shifts };
}

export function compareShift(a: Inbox, b: Inbox, zone: string, shift: number) {
  const left = reviewShift(a, zone, shift);
  const right = reviewShift(b, zone, shift);
  const before = new Map(left.progress?.steps.map(row => [row.run, row]) ?? []);
  const after = new Map(right.progress?.steps.map(row => [row.run, row]) ?? []);
  const runs = Array.from(new Set([...before.keys(), ...after.keys()])).sort((x, y) => x - y);
  const differences = [];
  for (const run of runs) {
    const x = before.get(run);
    const y = after.get(run);
    if (JSON.stringify(x) === JSON.stringify(y)) {
      continue;
    }
    differences.push({ run,
      older: x ? { state: x.status, end: x.end, issues: x.issues } : null,
      current: y ? { state: y.status, end: y.end, issues: y.issues } : null,
    });
  }
  const sourcesA = new Set(left.source.map(x => x.cartridge + "/" + x.sequence + "/" + x.digest));
  const sourcesB = new Set(right.source.map(x => x.cartridge + "/" + x.sequence + "/" + x.digest));
  return { zone, shift, was: left.state, now: right.state,
    beforeFront: left.progress?.front ?? null, afterFront: right.progress?.front ?? null, differences,
    removed: Array.from(sourcesA).filter(x => !sourcesB.has(x)),
    added: Array.from(sourcesB).filter(x => !sourcesA.has(x)),
  };
}
