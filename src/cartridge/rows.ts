import { atom, identifier, integer, name, Reader, short, word } from "./binary.js";

type Common = { zone: string; shift: number; minute: number; owner: string };

export type ShiftPlan = Common & {
  kind: "plan";
  unit: string;
  open: number;
  close: number;
  front: number;
  target: number;
};
export type Advance = Common & {
  kind: "advance";
  unit: string;
  run: number;
  start: number;
  end: number;
};
export type Condition = Common & {
  kind: "condition";
  unit: string;
  run: number;
  torque: number;
  flow: number;
};
export type Ground = Common & {
  kind: "ground";
  limit: number;
  maximumTorque: number;
  minimumFlow: number;
};
export type Hold = Common & { kind: "hold"; ticket: string; cause: "survey" | "support" | "equipment" };
export type Release = Common & { kind: "release"; ticket: string; inspector: string };
export type Inspection = Common & {
  kind: "inspection";
  from: number;
  through: number;
  grade: "clear" | "reject";
};
export type Turnover = Common & {
  kind: "turnover";
  front: number;
  to: string;
  acknowledged: boolean;
};
export type Row = ShiftPlan | Advance | Condition | Ground | Hold | Release | Inspection | Turnover;

const kindList = ["plan", "advance", "condition", "ground", "hold", "release", "inspection", "turnover"] as const;
const causes = ["survey", "support", "equipment"] as const;

function bounds(row: ShiftPlan | Advance | Inspection) {
  if (row.kind === "plan") {
    if (row.open >= row.close || row.close > 1440 || row.minute > row.open || row.front >= row.target) {
      throw new RangeError("inconsistent shift plan");
    }
  } else if (row.kind === "advance") {
    if (row.start >= row.end) {
      throw new RangeError("advance has no positive length");
    }
  } else if (row.from >= row.through) {
    throw new RangeError("inspection has no coverage");
  }
}

function common(row: Common) {
  return [name(row.zone), short(integer(row.shift, 1, 65535, "shift")), short(integer(row.minute, 0, 1440, "minute")), name(row.owner)];
}

function rowBody(row: Row) {
  switch (row.kind) {
    case "plan":
      bounds(row);
      return [name(row.unit), short(row.open), short(row.close), word(row.front), word(row.target)];
    case "advance":
      bounds(row);
      return [name(row.unit), short(integer(row.run, 1, 65535, "run")), word(row.start), word(row.end)];
    case "condition":
      return [name(row.unit), short(integer(row.run, 1, 65535, "run")), short(row.torque), short(row.flow)];
    case "ground":
      return [word(row.limit), short(integer(row.maximumTorque, 1, 100_000, "torque ceiling")), short(row.minimumFlow)];
    case "hold":
      return [name(row.ticket), atom(integer(causes.indexOf(row.cause), 0, causes.length - 1, "hold cause"))];
    case "release":
      if (row.owner === row.inspector) {
        throw new RangeError("release needs a separate inspector");
      }
      return [name(row.ticket), name(row.inspector)];
    case "inspection":
      bounds(row);
      if (row.grade !== "clear" && row.grade !== "reject") {
        throw new RangeError("invalid inspection grade");
      }
      return [word(row.from), word(row.through), atom(row.grade === "clear" ? 0 : 1)];
    case "turnover":
      if (typeof row.acknowledged !== "boolean" || row.owner === row.to) {
        throw new RangeError("invalid receiving team");
      }
      return [word(row.front), name(row.to), atom(row.acknowledged ? 1 : 0)];
  }
}

export function encodeRow(row: Row) {
  const code = 1 + kindList.indexOf(row.kind);
  integer(code, 1, kindList.length, "row category");
  return { code, bytes: Buffer.concat([...common(row), ...rowBody(row)]) };
}

function readCommon(r: Reader): Common {
  return {
    zone: r.name(), shift: integer(r.short(), 1, 65535, "shift"),
    minute: integer(r.short(), 0, 1440, "minute"), owner: r.name(),
  };
}

function readFields(kind: Row["kind"], outer: Common, r: Reader): Row {
  switch (kind) {
    case "plan":
      return { ...outer, kind, unit: r.name(), open: r.short(), close: r.short(), front: r.word(), target: r.word() };
    case "advance":
      return { ...outer, kind, unit: r.name(), run: r.short(), start: r.word(), end: r.word() };
    case "condition":
      return { ...outer, kind, unit: r.name(), run: r.short(), torque: r.short(), flow: r.short() };
    case "ground":
      return { ...outer, kind, limit: r.word(), maximumTorque: r.short(), minimumFlow: r.short() };
    case "hold": {
      const ticket = r.name();
      const cause = integer(r.byte(), 0, causes.length - 1, "hold cause");
      return { ...outer, kind, ticket, cause: causes[cause] };
    }
    case "release":
      return { ...outer, kind, ticket: r.name(), inspector: r.name() };
    case "inspection": {
      const from = r.word();
      const through = r.word();
      const grade = integer(r.byte(), 0, 1, "inspection grade") === 0 ? "clear" : "reject";
      return { ...outer, kind, from, through, grade };
    }
    case "turnover": {
      const front = r.word();
      const to = r.name();
      const acknowledged = integer(r.byte(), 0, 1, "acknowledgement") === 1;
      return { ...outer, kind, front, to, acknowledged };
    }
  }
}

export function decodeRow(code: number, bytes: Buffer): Row {
  const kind = kindList[code - 1];
  if (!kind) {
    throw new RangeError("unknown log category");
  }
  const r = new Reader(bytes);
  const row = readFields(kind, readCommon(r), r);
  r.done();
  encodeRow(row);
  return row;
}

export function context(zone: string, shift: number) {
  return identifier(zone) + "/" + integer(shift, 1, 65535, "shift");
}

export function occurrence(row: Row) {
  switch (row.kind) {
    case "plan": return "plan";
    case "advance": return "advance/" + row.run;
    case "condition": return "condition/" + row.run;
    case "ground": return "ground/" + row.minute;
    case "hold": return "hold/" + row.ticket;
    case "release": return "release/" + row.ticket;
    case "inspection": return "inspection/" + row.minute + "/" + row.from + "/" + row.through;
    case "turnover": return "turnover";
  }
}
