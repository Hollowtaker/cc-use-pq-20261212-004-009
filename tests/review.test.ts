import assert from "node:assert/strict";
import test from "node:test";
import { loadInbox, openShift } from "../src/cartridge/inbox.js";
import { encodeCartridge } from "../src/cartridge/stream.js";
import { reviewShift } from "../src/drive/review.js";
import { compareShift, timeline } from "../src/drive/continuity.js";
import { holdReport, reviewBoard, sourceIndex } from "../src/drive/audit.js";
import { traceShift } from "../src/handoff/witness.js";
import { flaw, scenario, SHIFT, ZONE } from "../examples/fixtures.js";

const extra = encodeCartridge.bind(null, 10, 2);

test("complete file set closes the shift and proves physical effects of each release", () => {
  const s = scenario();
  const inbox = loadInbox(s.full);
  const result = reviewShift(inbox, ZONE, SHIFT);
  assert.equal(result.state, "ready");
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.progress?.steps.map(r => [r.run, r.status, r.start, r.end]),
    [[1, "covered", 100, 110], [2, "covered", 110, 120]]);
  assert.deepEqual(result.coverage.map(r => [r.from, r.through, r.state, r.inspectedAt]),
    [[100, 110, "passed", 13], [110, 120, "passed", 45]]);
  assert.deepEqual(result.progress?.holds.map(r => [r.ticket, r.opened, r.released]), [["AREA-9", 16, 30]]);
  assert.equal(result.handover?.receiver, "CREW-B");
  assert.equal(result.source.length, 11);
  assert.deepEqual(reviewShift(loadInbox(s.full.toReversed()), ZONE, SHIFT), result);
});

test("latest ground window must cover the actual front and operating measurements", () => {
  const f = scenario();
  const revised = extra([{ ...f.ground, limit: 119, minute: 30, maximumTorque: 70, minimumFlow: 40 }]);
  const result = reviewShift(loadInbox([...f.full, revised]), ZONE, SHIFT);
  assert.equal(result.state, "pending");
  assert.equal(result.progress?.front, 110);
  assert.deepEqual(result.progress?.steps[1].issues,
    ["permitted front limit exceeded", "torque above window", "flow below window"]);
  assert.deepEqual(result.progress?.steps[1].conditions, { torque: 78, flow: 35 });
  assert.equal(result.handover, null);
  assert.equal(result.coverage.length, 1);
});

test("disputed window stops only work for which the competing limits were in force", () => {
  const f = scenario();
  const one = extra([{ ...f.ground, minute: 22, limit: 140 }]);
  const two = encodeCartridge(11, 2, [{ ...f.ground, minute: 22, limit: 112 }]);
  const inbox = loadInbox([...f.full, one, two]);
  const report = reviewShift(inbox, ZONE, SHIFT);
  assert.equal(report.progress?.steps[0].status, "covered");
  assert.equal(report.progress?.steps[1].status, "blocked");
  assert.ok(report.progress?.steps[1].issues.includes("ground authorization is disputed"));
  assert.ok(report.issues.includes("competing shift activities"));
  assert.deepEqual(openShift(inbox, ZONE, SHIFT).disputed.map(item => item.key), ["ground/22"]);
});

test("time and unit are required to accept either measurement or advance", () => {
  const f = scenario();
  const wrongData = encodeCartridge(f.id + 2, 2, [
    f.run1, { ...f.measure1, minute: 7 }, f.hold, f.release,
    { ...f.run2, unit: "OTHER-8", minute: 50 }, f.measure2,
  ]);
  const report = reviewShift(loadInbox([f.manifest, f.survey, wrongData]), ZONE, SHIFT);
  assert.equal(report.progress?.steps[0].status, "blocked");
  assert.ok(report.progress?.steps[0].issues.includes("no matching measurement"));
  assert.ok(report.progress?.steps[1].issues.includes("advance outside assigned operation"));
  assert.ok(report.progress?.steps[1].issues.includes("advance does not extend confirmed front"));
  assert.equal(report.progress?.front, 100);
  assert.deepEqual(report.coverage, []);
  assert.ok(report.issues.includes("no confirmed advance"));
});

test("unsealed sources are inspectable and do not authorize qualified activity", () => {
  const f = scenario();
  const trimmed = f.field.subarray(0, -1);
  const report = reviewShift(loadInbox([f.manifest, trimmed, f.survey]), ZONE, SHIFT);
  assert.equal(report.state, "pending");
  assert.ok(report.progress?.steps.every(x => x.issues.includes("advance is not from a sealed cartridge")));
  assert.equal(report.progress?.holds[0].reason, "hold source requires confirmation");
  const noPlan = reviewShift(loadInbox([f.manifest.subarray(0, -1), f.field, f.survey]), ZONE, SHIFT);
  assert.equal(noPlan.state, "no-plan");
  assert.equal(noPlan.progress, null);
});

test("lone non-independent or mistimed release cannot clear an open ticket", () => {
  const f = scenario();
  const variants = [
    { release: { ...f.release, inspector: f.plan.owner }, reason: "release not independent" },
    { release: { ...f.release, minute: f.hold.minute }, reason: "release outside active period" },
    { release: { ...f.release, minute: 51 }, reason: "release outside active period" },
  ];
  for (const { release, reason } of variants) {
    const field = encodeCartridge(f.id + 2, 1, [f.run1, f.measure1, f.hold, release, f.run2, f.measure2]);
    const report = reviewShift(loadInbox([f.manifest, field, f.survey]), ZONE, SHIFT);
    assert.equal(report.progress?.holds[0].reason, reason);
    assert.equal(report.progress?.holds[0].released, null);
    assert.deepEqual(report.progress?.steps[1].issues, ["unreleased hold AREA-9"]);
    assert.ok(report.issues.includes("hold open AREA-9"));
  }
});

test("query at opening and release boundaries follows the verified tickets", () => {
  const f = scenario();
  const state = loadInbox(f.full);
  assert.equal(holdReport(state, ZONE, SHIFT, 15).later.length, 1);
  assert.equal(holdReport(state, ZONE, SHIFT, 16).active.length, 1);
  assert.equal(holdReport(state, ZONE, SHIFT, 29).active.length, 1);
  const transition = holdReport(state, ZONE, SHIFT, 30);
  assert.deepEqual(transition.active, []);
  assert.equal(transition.history[0].ticket, "AREA-9");
  const missing = holdReport(loadInbox([]), ZONE, SHIFT, 30);
  assert.equal(missing.established, false);
  assert.throws(() => holdReport(state, ZONE, SHIFT, 1441), /minute/);
});

test("support records cannot cover work before it exists and history is localized", () => {
  const f = scenario();
  const misleading = encodeCartridge(f.id + 3, 2, [
    { ...f.inspect1, minute: 11 },
    f.inspect2,
    { ...f.inspect2, minute: 48, from: 115, grade: "reject" },
  ]);
  const state = reviewShift(loadInbox([f.manifest, f.field, misleading]), ZONE, SHIFT);
  assert.deepEqual(state.coverage.map(item => [item.from, item.through, item.state]),
    [[100, 110, "no-inspection"], [110, 115, "passed"], [115, 120, "rejected"]]);
  assert.ok(state.issues.includes("support inspection is incomplete"));
  assert.equal(state.state, "pending");
  assert.equal(state.progress?.front, 120);
});

test("nearby completed shifts are independent while the receiving team link is checked", () => {
  const first = scenario();
  const second = scenario({ shift: SHIFT + 1, owner: "CREW-B", to: "CREW-C", start: 120 });
  const third = scenario({ shift: SHIFT + 2, owner: "CREW-E", to: "CREW-F", start: 145 });
  const complete = timeline(loadInbox([...third.full, ...second.full, ...first.full]), ZONE, SHIFT, SHIFT + 2);
  assert.deepEqual(complete.shifts.map(s => [s.state, s.front, s.transition]),
    [["ready", 120, null], ["ready", 140, null], ["ready", 165, "receiving team differs"]]);
  assert.equal(complete.verifiedLinks, 1);
  const fourth = scenario({ shift: SHIFT + 3, owner: "CREW-F", to: "CREW-G", start: 166 });
  const gap = timeline(loadInbox([...third.full, ...fourth.full]), ZONE, SHIFT + 2, SHIFT + 3);
  assert.equal(gap.shifts[1].transition, "fronts are not continuous");
  assert.throws(() => timeline(loadInbox([]), ZONE, SHIFT, SHIFT + 48), /report window/);
});

test("comparison and trace expose actual reasons and cap output", () => {
  const f = scenario();
  const before = loadInbox(f.full);
  const after = loadInbox([f.manifest, flaw(f.field, 4), f.survey]);
  const report = compareShift(before, after, ZONE, SHIFT);
  assert.deepEqual([report.was, report.now, report.beforeFront, report.afterFront], ["ready", "pending", 120, 110]);
  assert.deepEqual(report.differences.map(row => [row.run, row.current?.state]), [[2, "blocked"]]);
  assert.ok(report.removed.length > 0);
  const trace = traceShift(after, ZONE, SHIFT, 2);
  assert.equal(trace.entries.length, 2);
  assert.ok(trace.proofCount > 2);
  assert.ok(trace.entries[0].duties.includes("plan"));
  assert.equal(trace.front, 110);
});

test("inventory and review board keep accurate totals with bounded results", () => {
  const f = scenario();
  const absent = loadInbox([f.manifest, f.survey]);
  const board = reviewBoard(absent, ZONE, SHIFT, SHIFT + 2, 2);
  assert.deepEqual(board.states, { ready: 0, pending: 1, "no-plan": 2 });
  assert.equal(board.totals.held, 3);
  assert.equal(board.rows.length, 2);
  assert.equal(board.omitted, board.count - 2);
  assert.ok(board.rows.every(row => row.shift === SHIFT));
  const origins = sourceIndex(loadInbox(f.full), ZONE, SHIFT, 3);
  assert.equal(origins.displayed, 3);
  assert.deepEqual(origins.originals.map(o => o.numberOfRecords), [3, 6, 2]);
  assert.deepEqual(origins.originals.map(o => o.positions.length), [3, 0, 0]);
  assert.throws(() => sourceIndex(absent, ZONE, SHIFT, 0), /records cap/);
});

test("concurrent inspections of equal authority cannot certify opposite conclusions", () => {
  const f = scenario();
  const rival = encodeCartridge(12, 1, [{ ...f.inspect2, from: 115, grade: "reject" }]);
  const inbox = loadInbox([...f.full, rival]);
  const review = reviewShift(inbox, ZONE, SHIFT);
  assert.equal(review.progress?.front, 120);
  assert.deepEqual(review.coverage.map(span => [span.from, span.through, span.state]),
    [[100, 110, "passed"], [110, 115, "passed"], [115, 120, "disputed"]]);
  assert.deepEqual(review.coverage[2].sources.map(source => source.cartridge), [12, 173]);
  const accepted = encodeCartridge(13, 1, [{ ...f.inspect2, minute: 48 }]);
  const updated = reviewShift(loadInbox([...f.full, rival, accepted]), ZONE, SHIFT);
  assert.equal(updated.state, "ready");
  assert.deepEqual(updated.coverage.map(span => [span.from, span.through, span.inspectedAt]), [[100, 110, 13], [110, 120, 48]]);
});
