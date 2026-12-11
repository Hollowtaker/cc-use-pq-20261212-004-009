import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadInbox } from "../src/cartridge/inbox.js";
import { encodeCartridge } from "../src/cartridge/stream.js";
import { assembleDispatch, inspectDispatch } from "../src/handoff/dispatch.js";
import { compareEvidence, confirmTurnover, issueTurnover, readReceipt } from "../src/handoff/receipt.js";
import { evidenceCoverage, inspectOriginal } from "../src/handoff/witness.js";
import { command } from "../src/register.js";
import { flaw, scenario, SHIFT, ZONE } from "../examples/fixtures.js";

test("turnover is issued only for independent inspection and acknowledged source", () => {
  const f = scenario();
  const extra = scenario({ zone: "SOUTH", shift: SHIFT + 1 });
  const book = loadInbox([...f.full, ...extra.full, f.survey]);
  const saved = issueTurnover(book, ZONE, SHIFT);
  assert.ok(saved);
  assert.deepEqual(saved.summary.originals.map(x => x.id), [171, 172, 173]);
  assert.equal(saved.summary.front, 120);
  assert.equal(saved.summary.receiver, "CREW-B");
  assert.deepEqual(readReceipt(JSON.parse(JSON.stringify(saved))), saved);
  assert.deepEqual(confirmTurnover(loadInbox(f.full.toReversed()), saved), { valid: true });
  const altered = encodeCartridge(f.id + 1, 2, [f.plan, f.ground, { ...f.turnover, acknowledged: false }]);
  const missing = loadInbox([altered, f.field, f.survey]);
  assert.equal(issueTurnover(missing, ZONE, SHIFT), null);
});

test("receipt parser rejects out-of-order sources and altered fields before review", () => {
  const f = scenario();
  const archive = loadInbox(f.full);
  const saved = issueTurnover(archive, ZONE, SHIFT)!;
  const changed = structuredClone(saved);
  changed.summary.front++;
  assert.throws(() => readReceipt(changed), /checksum differs/);
  assert.deepEqual(confirmTurnover(archive, changed), { valid: false, reason: "invalid receipt" });
  const unordered = structuredClone(saved);
  unordered.summary.originals.reverse();
  assert.throws(() => readReceipt(unordered), /original cartridge/);
  const range = structuredClone(saved);
  range.summary.evidence[0].from = 2;
  assert.throws(() => readReceipt(range), /frame start/);
  const duplicate = structuredClone(saved);
  duplicate.summary.evidence.splice(1, 0, duplicate.summary.evidence[0]);
  assert.throws(() => readReceipt(duplicate), /repeated positions/);
  assert.deepEqual(confirmTurnover(archive, null), { valid: false, reason: "invalid receipt" });
});

test("precisely reports which cartridge prevents replay and distinguishes source changes", () => {
  const f = scenario();
  const saved = issueTurnover(loadInbox(f.full), ZONE, SHIFT)!;
  const damaged = flaw(f.field, 4);
  const reduced = loadInbox([f.manifest, damaged]);
  assert.deepEqual(confirmTurnover(reduced, saved),
    { valid: false, reason: "material missing or changed", cartridges: [172, 173] });
  const detailed = compareEvidence(reduced, saved);
  assert.deepEqual(detailed.slice(0, 3).map(r => r.state), ["confirmed", "confirmed", "confirmed"]);
  assert.equal(detailed.find(row => row.ref.cartridge === 172 && row.ref.sequence === 4)?.state, "record-missing");
  assert.equal(detailed.find(row => row.ref.cartridge === 172 && row.ref.sequence === 6)?.state, "cartridge-changed");
  assert.deepEqual(detailed.slice(-2).map(r => r.state), ["absent", "absent"]);
});

test("independent packet proof binds a receipt location and role to the original bytes", () => {
  const f = scenario();
  const inbox = loadInbox(f.full);
  const saved = issueTurnover(inbox, ZONE, SHIFT)!;
  const probe = inspectOriginal(inbox, saved, 4, f.field);
  assert.equal(probe.valid, true);
  if (probe.valid) {
    assert.equal(probe.evidence.sequence, 1);
    assert.equal(probe.record.kind, "advance");
    assert.equal(probe.presentInCurrentReview, true);
  }
  assert.deepEqual(inspectOriginal(inbox, saved, 4, f.survey), { valid: false, reason: "different cartridge" });
  assert.deepEqual(inspectOriginal(inbox, saved, 4, flaw(f.field, 6)),
    { valid: false, reason: "original changed or unsealed" });
  assert.throws(() => inspectOriginal(inbox, saved, 0, f.field), /evidence position/);
});

test("coverage comparison separates no longer used sources from changed originals", () => {
  const f = scenario();
  const saved = issueTurnover(loadInbox(f.full), ZONE, SHIFT)!;
  const corrected = encodeCartridge(f.id + 2, 2, [
    f.run1, { ...f.measure1, torque: 60 }, f.hold, f.release, f.run2, f.measure2,
  ]);
  const changed = evidenceCoverage(loadInbox([f.manifest, corrected, f.survey]), saved);
  assert.equal(changed.currentFront, 120);
  assert.equal(changed.unchanged, 10);
  assert.equal(changed.altered[0].prior.sequence, 2);
  assert.deepEqual(changed.missing, []);
  const absent = evidenceCoverage(loadInbox([f.manifest, f.field]), saved);
  assert.equal(absent.state, "pending");
  assert.deepEqual(absent.missing.map(row => row.cartridge), [173, 173]);
});

test("bounded dispatch includes exactly expected originals and respects its ceiling", () => {
  const f = scenario();
  const r = scenario({ zone: "SOUTH", shift: SHIFT + 1 });
  const all = [r.field, ...f.full, f.field];
  const archive = loadInbox(all);
  const saved = issueTurnover(archive, ZONE, SHIFT)!;
  const bytes = f.full.reduce((n, x) => n + x.length, 0);
  const pack = assembleDispatch(archive, all, saved, bytes);
  assert.equal(pack.ready, true);
  if (pack.ready) {
    assert.equal(pack.bytes, bytes);
    assert.deepEqual(pack.cargo.map(row => row.id), [171, 172, 173]);
    const envelope = { receipt: saved, originals: pack.cargo.map(x => x.raw.toString("base64")).reverse() };
    assert.deepEqual(inspectDispatch(envelope), { valid: true });
    envelope.originals[0] = r.field.toString("base64");
    assert.deepEqual(inspectDispatch(envelope), { valid: false, reason: "dispatch originals changed" });
  }
  assert.deepEqual(assembleDispatch(archive, all, saved, bytes - 1),
    { ready: false, reason: "dispatch over budget", required: bytes });
  assert.deepEqual(assembleDispatch(archive, [f.field], saved, bytes),
    { ready: false, reason: "missing original", missing: [171, 173] });
});

test("CLI refuses to replace a sworn receipt and checks transferred files", async t => {
  const f = scenario();
  const dir = await mkdtemp(join(tmpdir(), "tunnel-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const paths = await Promise.all(f.full.map(async (raw, i) => {
    const path = join(dir, "data-" + i);
    await writeFile(path, raw);
    return path;
  }));
  const saved = join(dir, "receipt.json");
  const print = await command(["issue", ZONE, String(SHIFT), saved, ...paths]);
  assert.ok(print && typeof print === "object" && "receipt" in print);
  assert.deepEqual(await command(["check", saved, ...paths]), { valid: true });
  await assert.rejects(command(["issue", ZONE, String(SHIFT), saved, ...paths]), /EEXIST/);
  const delivery = await command(["send", saved, "2048", ...paths]);
  const file = join(dir, "delivery.json");
  await writeFile(file, JSON.stringify(delivery));
  assert.deepEqual(await command(["check-delivery", file]), { valid: true });
  assert.equal(JSON.parse(await readFile(saved, "utf-8")).summary.zone, ZONE);
  await assert.rejects(command(["compare", ZONE, String(SHIFT), ...paths]), /separate the two sets/);
  await assert.rejects(command(["sources", ZONE, String(SHIFT), "0200", ...paths]), /invalid limit/);
});

test("delivery envelope rejects duplicate originals, malformed Base64 and mismatched counts", () => {
  const f = scenario();
  const inbox = loadInbox(f.full);
  const saved = issueTurnover(inbox, ZONE, SHIFT)!;
  const [one, two, three] = f.full.map(raw => raw.toString("base64"));
  const samples = [
    { originals: [one, one, three], error: "dispatch originals changed" },
    { originals: [one, two], error: "wrong dispatch original count" },
    { originals: [one, "***=", three], error: "invalid dispatch byte string" },
    { originals: [one, "YR==", three], error: "inconsistent dispatch bytes" },
    { originals: [one, two, ""], error: "invalid dispatch byte string" },
  ];
  for (const { originals, error } of samples) {
    assert.deepEqual(inspectDispatch({ receipt: saved, originals }), { valid: false, reason: error });
  }
  const issued = { receipt: saved, originals: [one, two, three] };
  assert.deepEqual(inspectDispatch({ ...issued, alternate: true }), { valid: false, reason: "invalid dispatch fields" });
  assert.deepEqual(inspectDispatch(null), { valid: false, reason: "invalid dispatch envelope" });
  assert.throws(() => assembleDispatch(inbox, f.full, saved, 0), /dispatch ceiling/);
});

test("repeat audit after an additional consistent original distinguishes change from tampering", () => {
  const f = scenario();
  const initial = loadInbox(f.full);
  const past = issueTurnover(initial, ZONE, SHIFT)!;
  const then = loadInbox([...f.full, encodeCartridge(100, 2, [f.inspect1])]);
  const revised = issueTurnover(then, ZONE, SHIFT);
  assert.ok(revised);
  assert.equal(revised.summary.front, past.summary.front);
  assert.notEqual(revised.seal, past.seal);
  assert.deepEqual(confirmTurnover(then, past), { valid: false, reason: "turnover cannot be reproduced" });
  assert.deepEqual(confirmTurnover(then, revised), { valid: true });
  assert.ok(compareEvidence(then, past).every(row => row.state === "confirmed"));
});
