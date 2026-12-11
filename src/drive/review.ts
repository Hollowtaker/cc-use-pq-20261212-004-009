import { openShift, records, type Group, type Inbox, type Located } from "../cartridge/inbox.js";
import type { ShiftPlan, Turnover } from "../cartridge/rows.js";
import type { Source } from "../cartridge/stream.js";
import { coherentSources, shiftProgress } from "./advance.js";
import { coverage } from "./coverage.js";
import { verified, activeInterlocks } from "./interlocks.js";

type Confirmed = ReturnType<typeof shiftProgress>;
type Supports = ReturnType<typeof coverage>;
type Closing = { owner: string; receiver: string; minute: number; front: number; sources: Source[] };
export interface Review {
  zone: string;
  shift: number;
  state: "no-plan" | "pending" | "ready";
  progress: Confirmed | null;
  coverage: Supports;
  handover: Closing | null;
  issues: string[];
  source: Source[];
}

function closing(inbox: Inbox, group: Group, plan: ShiftPlan, front: number, issues: string[]) {
  const item = records(group, "turnover")[0] as Located<Turnover> | undefined;
  const verifiedTurn = item ? verified(inbox, item) : null;
  if (!verifiedTurn) {
    issues.push("no unambiguous sealed turnover record");
    return null;
  }
  const proof = verifiedTurn.row;
  if (proof.owner !== plan.owner || proof.minute < plan.close || !proof.acknowledged) {
    issues.push("turnover is not acknowledged by the receiving team");
    return null;
  }
  if (proof.front !== front) {
    issues.push("reported turnover does not match confirmed front");
    return null;
  }
  return { owner: proof.owner, receiver: proof.to, minute: proof.minute, front, sources: verifiedTurn.sources };
}

export function reviewShift(inbox: Inbox, zone: string, shift: number): Review {
  const group = openShift(inbox, zone, shift);
  const result: Review = { zone, shift, state: "no-plan", progress: null, coverage: [], handover: null, issues: [], source: [] };
  const item = records(group, "plan")[0];
  const plan = item ? verified(inbox, item) : null;
  if (!plan) {
    result.issues.push("no unambiguous sealed shift plan");
    return result;
  }

  result.progress = shiftProgress(inbox, group, plan.row);
  result.coverage = coverage(inbox, group, plan.row, result.progress.front, result.progress.steps);
  result.handover = closing(inbox, group, plan.row, result.progress.front, result.issues);
  if (result.progress.front === plan.row.front) {
    result.issues.push("no confirmed advance");
  }
  if (result.progress.steps.some(step => step.status === "blocked")) {
    result.issues.push("reported advancement still needs review");
  }
  if (result.coverage.some(item => item.state !== "passed")) {
    result.issues.push("support inspection is incomplete");
  }
  const held = activeInterlocks(result.progress.holds, result.handover?.minute ?? plan.row.close);
  if (held.length) {
    result.issues.push("hold open " + held.map(item => item.ticket).join(", "));
  }
  if (group.disputed.length) {
    result.issues.push("competing shift activities");
  }
  result.state = result.issues.length || !result.handover ? "pending" : "ready";
  result.source = coherentSources([
    ...plan.sources,
    ...result.progress.steps.flatMap(step => step.sources),
    ...result.progress.holds.flatMap(item => item.evidence),
    ...result.coverage.flatMap(item => item.sources),
    ...(result.handover?.sources ?? []),
  ]);
  return result;
}
