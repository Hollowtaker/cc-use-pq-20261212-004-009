import { openShift, type Inbox } from "../cartridge/inbox.js";
import { integer } from "../cartridge/binary.js";
import { context } from "../cartridge/rows.js";
import { reviewShift } from "./review.js";
import { activeInterlocks } from "./interlocks.js";

export function reviewBoard(inbox: Inbox, zone: string, from: number, through: number, limit: number) {
  context(zone, from);
  context(zone, through);
  integer(through - from, 0, 47, "board length");
  integer(limit, 1, 200, "result cap");
  const states = { ready: 0, pending: 0, "no-plan": 0 };
  const totals = { held: 0, blockedRuns: 0, openTickets: 0, missingCoverage: 0 };
  const rows = [];
  let count = 0;
  for (let shift = from; shift <= through; shift++) {
    const report = reviewShift(inbox, zone, shift);
    states[report.state]++;
    if (report.state === "ready") {
      continue;
    }
    const held = report.progress?.holds.filter(item => item.released === null) ?? [];
    const advances = report.progress?.steps.filter(item => item.status === "blocked") ?? [];
    const support = report.coverage.filter(item => item.state !== "passed");
    totals.held++;
    totals.blockedRuns += advances.length;
    totals.openTickets += held.length;
    totals.missingCoverage += support.length;
    const diagnostic = [
      ...advances.map(item => ({ subject: "advance " + item.run, time: item.minute, reason: item.issues.join(", ") })),
      ...held.map(item => ({ subject: "hold " + item.ticket, time: item.opened, reason: item.reason })),
      ...support.map(item => ({ subject: "inspection " + item.from + ".." + item.through, time: item.inspectedAt, reason: item.state })),
      ...report.issues.map(reason => ({ subject: "shift", time: null, reason })),
    ];
    count += diagnostic.length;
    if (rows.length < limit) {
      for (const row of diagnostic.slice(0, limit - rows.length)) {
        rows.push({ shift, ...row });
      }
    }
  }
  return { zone, from, through, states, totals, count, omitted: count - rows.length, rows };
}

export function sourceIndex(inbox: Inbox, zone: string, shift: number, limit: number) {
  integer(limit, 1, 200, "records cap");
  const selected = openShift(inbox, zone, shift);
  const grouped = new Map<number, { positions: Set<number>; categories: Set<string>; disputed: Set<number> }>();
  for (const entry of [
    ...selected.agreed.flatMap(item => item.sources.map(source => ({ kind: item.row.kind, source, disputed: false }))),
    ...selected.disputed.flatMap(item => item.options.map(entry => ({ kind: entry.row.kind, source: entry.source, disputed: true }))),
  ]) {
    let row = grouped.get(entry.source.cartridge);
    if (!row) {
      row = { positions: new Set(), categories: new Set(), disputed: new Set() };
      grouped.set(entry.source.cartridge, row);
    }
    row.positions.add(entry.source.sequence);
    row.categories.add(entry.kind);
    if (entry.disputed) {
      row.disputed.add(entry.source.sequence);
    }
  }
  let remaining = limit;
  const originals = Array.from(grouped.entries()).sort(([a], [b]) => a - b).map(([cartridge, data]) => {
    const positions = Array.from(data.positions).sort((a, b) => a - b).slice(0, remaining);
    remaining -= positions.length;
    return { cartridge, positions, numberOfRecords: data.positions.size,
      categories: Array.from(data.categories).sort(), disputed: Array.from(data.disputed).sort((a, b) => a - b).slice(0, positions.length),
      sealed: inbox.cartridges.get(cartridge)!.complete };
  });
  return { zone, shift, displayed: limit - remaining, originals };
}

export function holdReport(inbox: Inbox, zone: string, shift: number, at: number) {
  integer(at, 0, 1440, "minute");
  const result = reviewShift(inbox, zone, shift);
  const holders = result.progress?.holds ?? [];
  return {
    zone, shift, minute: at,
    established: result.state !== "no-plan",
    active: activeInterlocks(holders, at),
    history: holders.filter(hold => hold.released !== null && hold.released <= at),
    later: holders.filter(hold => hold.opened > at),
  };
}
