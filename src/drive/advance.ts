import { records, type Group, type Inbox } from "../cartridge/inbox.js";
import type { Ground, ShiftPlan } from "../cartridge/rows.js";
import type { Source } from "../cartridge/stream.js";
import { activeInterlocks, groundWindows, interlocks, verified } from "./interlocks.js";

const byIdentity = (a: Source, b: Source) => a.cartridge - b.cartridge || a.sequence - b.sequence;
export function coherentSources(origins: Source[]) {
  const lookup = new Map(origins.map(value => [value.cartridge + "/" + value.sequence, value]));
  return Array.from(lookup.values()).sort(byIdentity);
}

export interface Step {
  run: number;
  minute: number;
  start: number;
  end: number;
  status: "covered" | "blocked";
  issues: string[];
  conditions: { torque: number; flow: number } | null;
  sources: Source[];
}

function reviewConditions(rule: Ground, details: NonNullable<Step["conditions"]>, end: number, issues: string[]) {
  if (end > rule.limit) {
    issues.push("permitted front limit exceeded");
  }
  if (details.torque > rule.maximumTorque) {
    issues.push("torque above window");
  }
  if (details.flow < rule.minimumFlow) {
    issues.push("flow below window");
  }
}

export function shiftProgress(inbox: Inbox, group: Group, plan: ShiftPlan) {
  const ground = groundWindows(inbox, group, plan);
  const holds = interlocks(inbox, group, plan);
  const measures = new Map(records(group, "condition").map(item => [item.row.run, item]));
  const advances = records(group, "advance").sort((a, b) => a.row.minute - b.row.minute || a.row.run - b.row.run);
  const steps: Step[] = [];
  let front = plan.front;
  let last = 0;
  let setting = -1;
  for (const item of advances) {
    const cutting = item.row;
    const confirmed = verified(inbox, item);
    const next: Step = { run: cutting.run, minute: cutting.minute, start: cutting.start, end: cutting.end,
      status: "blocked", issues: [], conditions: null, sources: confirmed?.sources.slice() ?? item.sources.slice() };
    const alarms = next.issues;
    if (!confirmed) {
      alarms.push("advance is not from a sealed cartridge");
    }
    if (cutting.minute < plan.open || cutting.minute >= plan.close || cutting.owner !== plan.owner || cutting.unit !== plan.unit) {
      alarms.push("advance outside assigned operation");
    }
    if (cutting.run <= last || cutting.start !== front || cutting.end > plan.target) {
      alarms.push("advance does not extend confirmed front");
    }
    const pauses = activeInterlocks(holds, cutting.minute);
    if (pauses.length) {
      alarms.push(...pauses.map(hold => "unreleased hold " + hold.ticket));
      next.sources.push(...pauses.flatMap(x => x.evidence));
    }
    while (setting + 1 < ground.rows.length && ground.rows[setting + 1].row.minute <= cutting.minute) {
      setting++;
    }
    const condition = measures.get(cutting.run);
    const measured = condition ? verified(inbox, condition) : null;
    if (!measured || measured.row.owner !== "MONITOR" || measured.row.unit !== cutting.unit
        || measured.row.minute > cutting.minute || measured.row.minute < cutting.minute - 3) {
      alarms.push("no matching measurement");
      if (condition) {
        next.sources.push(...condition.sources);
      }
    } else {
      next.conditions = { torque: measured.row.torque, flow: measured.row.flow };
      next.sources.push(...measured.sources);
    }
    const imposed = ground.rows[setting];
    const relevantDispute = group.disputed.filter(x => x.key.startsWith("ground/")
      && x.options[0].row.minute <= cutting.minute && (!imposed || x.options[0].row.minute >= imposed.row.minute));
    if (relevantDispute.length) {
      alarms.push("ground authorization is disputed");
      next.sources.push(...relevantDispute.flatMap(x => x.options.map(y => y.source)));
    }
    if (!imposed) {
      alarms.push("no qualifying ground window");
    } else {
      next.sources.push(...imposed.sources);
      if (next.conditions) {
        reviewConditions(imposed.row, next.conditions, cutting.end, alarms);
      }
    }
    if (!alarms.length) {
      front = cutting.end;
      last = cutting.run;
      next.status = "covered";
    }
    next.sources = coherentSources(next.sources);
    steps.push(next);
  }
  return { front, lastRun: last, steps, groundNotes: ground.rejected, holds };
}
