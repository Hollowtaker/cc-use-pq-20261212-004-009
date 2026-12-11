import { decodeCartridge, type Source } from "../cartridge/stream.js";
import { digest, integer } from "../cartridge/binary.js";
import { openShift, type Inbox } from "../cartridge/inbox.js";
import { readReceipt } from "./receipt.js";
import { reviewShift } from "../drive/review.js";

export function inspectOriginal(inbox: Inbox, input: unknown, position: number, raw: Buffer) {
  const saved = readReceipt(input);
  const expected = saved.summary.evidence[integer(position, 1, saved.summary.evidence.length, "evidence position") - 1];
  const expectedOriginal = saved.summary.originals.find(row => row.id === expected.cartridge)!;
  const material = decodeCartridge(raw);
  if (material.cartridge !== expected.cartridge) {
    return { valid: false as const, reason: "different cartridge" };
  }
  if (material.checksum !== expectedOriginal.hash || !material.complete) {
    return { valid: false as const, reason: "original changed or unsealed" };
  }
  const found = material.entries.find(item => item.source.sequence === expected.sequence);
  if (!found || found.source.from !== expected.from || found.source.to !== expected.to
      || digest(raw.subarray(expected.from, expected.to)) !== expected.digest) {
    return { valid: false as const, reason: "record not at claimed range" };
  }
  const { zone, shift } = saved.summary;
  const report = reviewShift(inbox, zone, shift);
  return { valid: true as const, evidence: expected, record: found.row, presentInCurrentReview: report.source.some(source =>
    source.cartridge === expected.cartridge && source.sequence === expected.sequence && source.digest === expected.digest) };
}

export function traceShift(inbox: Inbox, zone: string, shift: number, capacity: number) {
  integer(capacity, 1, 200, "trace capacity");
  const report = reviewShift(inbox, zone, shift);
  const group = openShift(inbox, zone, shift);
  const matched = new Map<string, { source: Source; duties: Set<string> }>();
  for (const entry of report.source) {
    matched.set(entry.cartridge + "/" + entry.sequence, { source: entry, duties: new Set() });
  }
  function attach(label: string, sources: Source[]) {
    for (const origin of sources) {
      matched.get(origin.cartridge + "/" + origin.sequence)?.duties.add(label);
    }
  }
  for (const item of group.agreed) {
    attach(item.row.kind, item.sources);
  }
  for (const run of report.progress?.steps ?? []) {
    attach(run.status + " run " + run.run, run.sources);
  }
  for (const span of report.coverage) {
    attach("support " + span.from + ".." + span.through, span.sources);
  }
  for (const hold of report.progress?.holds ?? []) {
    attach("ticket " + hold.ticket, hold.evidence);
  }
  if (report.handover) {
    attach("handover to " + report.handover.receiver, report.handover.sources);
  }
  const all = Array.from(matched.values()).map(item => ({
    source: item.source, duties: Array.from(item.duties).sort(),
  }));
  const disputes = group.disputed.map(item => ({
    key: item.key, rivals: item.options.map(row => row.source),
  }));
  return { zone, shift, state: report.state, front: report.progress?.front ?? null,
    proofCount: all.length, entries: all.slice(0, capacity), disputes, issueList: report.issues };
}

export function evidenceCoverage(inbox: Inbox, input: unknown) {
  const expected = readReceipt(input);
  const current = reviewShift(inbox, expected.summary.zone, expected.summary.shift);
  const verified = new Map(current.source.map(item => [item.cartridge + "/" + item.sequence, item]));
  const missing = [];
  const altered = [];
  let unchanged = 0;
  for (const origin of expected.summary.evidence) {
    const candidate = verified.get(origin.cartridge + "/" + origin.sequence);
    if (!candidate) {
      missing.push(origin);
    } else if (candidate.digest !== origin.digest || candidate.from !== origin.from || candidate.to !== origin.to) {
      altered.push({ prior: origin, current: candidate });
    } else {
      unchanged++;
    }
  }
  return { expectedFront: expected.summary.front, currentFront: current.progress?.front ?? null, unchanged,
    missing, altered, state: current.state };
}
