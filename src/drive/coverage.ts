import { records, type Group, type Inbox } from "../cartridge/inbox.js";
import type { ShiftPlan } from "../cartridge/rows.js";
import type { Source } from "../cartridge/stream.js";
import { coherentSources, type Step } from "./advance.js";
import { verified } from "./interlocks.js";

export type CoverageState = "passed" | "no-inspection" | "rejected" | "disputed";

interface Interval {
  from: number;
  through: number;
  state: CoverageState;
  inspectedAt: number | null;
  sources: Source[];
}

export function coverage(inbox: Inbox, group: Group, plan: ShiftPlan, front: number, steps: Step[]) {
  if (front <= plan.front) {
    return [];
  }
  const spans = records(group, "inspection").filter(item => item.row.owner === "SUPPORT"
    && item.row.minute >= plan.open && item.row.minute <= plan.close
    && item.row.through > plan.front && item.row.from < front
  ).flatMap(item => {
    const qualified = verified(inbox, item);
    return qualified ? [qualified] : [];
  });
  const conflicting = group.disputed.filter(item => item.key.startsWith("inspection/")).flatMap(item => item.options)
    .filter(item => item.row.kind === "inspection" && item.row.owner === "SUPPORT"
      && item.row.minute >= plan.open && item.row.minute <= plan.close
      && item.row.through > plan.front && item.row.from < front);
  const markers = new Set([plan.front, front]);
  for (const { row } of [...spans, ...conflicting]) {
    if (row.kind === "inspection") {
      markers.add(Math.max(row.from, plan.front));
      markers.add(Math.min(row.through, front));
    }
  }
  if (markers.size > 512) {
    throw new RangeError("inspection boundary budget exceeded");
  }
  const advances = steps.filter(step => step.status === "covered");
  for (const step of advances) {
    markers.add(step.end);
  }
  if (markers.size > 2048) {
    throw new RangeError("inspection and advance boundary limit exceeded");
  }
  const points = Array.from(markers).sort((a, b) => a - b);
  const result: Interval[] = [];
  let progress = 0;
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1];
    const through = points[i];
    while (advances[progress].end < through) {
      progress++;
    }
    const cutAt = advances[progress].minute;
    const applicable = spans.filter(item => item.row.from <= from && item.row.through >= through && item.row.minute >= cutAt);
    const latest = applicable.reduce((minute, item) => Math.max(minute, item.row.minute), -1);
    const newest = applicable.filter(item => item.row.minute === latest);
    const candidates = conflicting.filter(item => item.row.kind === "inspection" && item.row.from <= from
      && item.row.through >= through && item.row.minute >= latest && item.row.minute >= cutAt);
    const grades = new Set(newest.map(item => item.row.grade));
    let state: CoverageState = "no-inspection";
    if (grades.size > 1 || candidates.length) {
      state = "disputed";
    } else if (grades.has("clear")) {
      state = "passed";
    } else if (grades.has("reject")) {
      state = "rejected";
    }
    const inspectedAt = candidates.reduce((n, item) => Math.max(n, item.row.minute), latest);
    const sources = coherentSources([...newest.flatMap(item => item.sources), ...candidates.map(item => item.source)]);
    const last = result.at(-1);
    const distinct = !last || state !== last.state || inspectedAt !== (last.inspectedAt ?? -1)
      || JSON.stringify(sources) !== JSON.stringify(last.sources);
    if (distinct) {
      result.push({ from, through, state, inspectedAt: inspectedAt < 0 ? null : inspectedAt, sources });
    } else {
      last.through = through;
    }
  }
  return result;
}
