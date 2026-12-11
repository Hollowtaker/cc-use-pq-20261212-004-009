import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { CAPS, Reader, checksum, digest, identifier, integer, name } from "../src/cartridge/binary.js";
import { loadInbox, openShift, intakeReport } from "../src/cartridge/inbox.js";
import { decodeRow, encodeRow } from "../src/cartridge/rows.js";
import { decodeCartridge, encodeCartridge } from "../src/cartridge/stream.js";
import { fileWithin, inputSet } from "../src/handoff/files.js";
import { flaw, scenario, SHIFT, ZONE } from "../examples/fixtures.js";

test("edition frames give the same records with different physical footprints", () => {
  const s = scenario();
  const data = [s.plan, s.ground, s.run1, s.hold, s.release, s.inspect1, s.turnover, s.measure1];
  const first = decodeCartridge(encodeCartridge(1, 1, data));
  const next = decodeCartridge(encodeCartridge(1, 2, data));
  assert.equal(first.complete, true);
  assert.equal(next.complete, true);
  assert.deepEqual(first.entries.map(x => x.row), data);
  assert.deepEqual(next.entries.map(x => x.row), data);
  assert.notEqual(first.checksum, next.checksum);
  assert.deepEqual(first.entries.map(x => x.source.sequence), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(first.entries.every((x, i) => x.source.digest !== next.entries[i].source.digest));
  assert.deepEqual(first.problems, []);
  assert.deepEqual(next.problems, []);
});

test("numeric and length-prefix helpers operate in the correct endianness", () => {
  const r = new Reader(Buffer.concat([Buffer.from([0, 0xaa, 8, 0x78, 0x56, 0x34, 0x12]), name("T-3")]));
  assert.equal(r.byte(), 0);
  assert.equal(r.short(), 0x08aa);
  assert.equal(r.word(), 0x12345678);
  assert.equal(r.name(), "T-3");
  assert.throws(() => r.byte(), /incomplete/);
  r.done();
  assert.throws(() => new Reader(Buffer.from([1])).done(), /trailing/);
  assert.throws(() => new Reader(Buffer.from([1, 255])).name(), /ASCII/);
  assert.throws(() => identifier("雪"), /invalid identifier/);
  assert.throws(() => integer(5.1, 1, 10, "index"), /invalid index/);
  assert.equal(checksum(Buffer.from("123456789")), 0xcbf43926);
  assert.match(digest(Buffer.from("123456789")), /^[a-f0-9]{64}$/);
});

test("well-formed empty cartridges remain sealed and have no business row", () => {
  const empty = encodeCartridge(1, 1, []);
  assert.equal(empty.length, 32);
  const scan = decodeCartridge(empty);
  assert.equal(scan.cartridge, 1);
  assert.equal(scan.complete, true);
  assert.deepEqual(scan.entries, []);
  assert.deepEqual(scan.problems, []);
  assert.throws(() => encodeCartridge(0, 2, []), /cartridge/);
  assert.throws(() => encodeCartridge(1, 2, Array.from({ length: CAPS.rows + 1 }, () => scenario().plan)), /count/);
});

test("unreadable header does not authorize any scan of its purported rows", () => {
  const { manifest } = scenario();
  for (const size of [0, 4, 19]) {
    assert.throws(() => decodeCartridge(manifest.subarray(0, size)), /header/);
  }
  const magic = Buffer.from(manifest);
  magic[0] ^= 1;
  assert.throws(() => decodeCartridge(magic), /header/);
  const version = Buffer.from(manifest);
  version[4] = 99;
  assert.throws(() => decodeCartridge(version), /edition/);
  const changed = Buffer.from(manifest);
  changed[8] = 9;
  assert.throws(() => decodeCartridge(changed), /validate cartridge header/);
  const reserved = Buffer.from(manifest);
  reserved[7] = 1;
  assert.throws(() => decodeCartridge(reserved), /validate cartridge header/);
});

test("incomplete sealing is visible separately from an intact final frame", () => {
  const { field } = scenario();
  const partial = field.subarray(0, field.length - 2);
  const scan = decodeCartridge(partial);
  assert.equal(scan.complete, false);
  assert.equal(scan.entries.length, 6);
  assert.equal(scan.problems[0].issue, "no complete closing marker");
  const wrong = Buffer.from(field);
  wrong[wrong.length - 1] ^= 1;
  const res = decodeCartridge(wrong);
  assert.equal(res.entries.length, 6);
  assert.equal(res.complete, false);
  assert.equal(res.problems[0].issue, "incorrect closing marker");
});

test("length and content failures preserve the next actual frames", () => {
  const { field } = scenario();
  const original = decodeCartridge(field);
  for (const load of [flaw(field, 3), flaw(field, 4)]) {
    const scan = decodeCartridge(load);
    const bad = scan.problems.find(item => item.issue === "frame checksum mismatch");
    assert.ok(bad?.sequence);
    assert.deepEqual(scan.entries.map(item => item.source.sequence),
      original.entries.map(item => item.source.sequence).filter(value => value !== bad.sequence));
    assert.equal(scan.complete, true);
    assert.ok(scan.problems.some(item => item.issue === "missing accepted sequence"));
  }
  const invalid = Buffer.from(field);
  invalid.writeUInt16LE(65535, original.entries[2].source.from + 6);
  const parsed = decodeCartridge(invalid);
  assert.ok(parsed.problems.some(item => item.issue === "invalid frame boundary"));
  assert.deepEqual(parsed.entries.map(item => item.source.sequence), [1, 2, 4, 5, 6]);
});

test("duplicate frame positions stay disputed even with valid individual checksums", () => {
  const { field } = scenario();
  const adjusted = Buffer.from(field);
  const two = decodeCartridge(field).entries[1].source;
  adjusted.writeUInt32LE(1, two.from + 8);
  adjusted.writeUInt32LE(checksum(adjusted.subarray(two.from, two.to - 4)), two.to - 4);
  const after = decodeCartridge(adjusted);
  assert.deepEqual(after.entries.map(x => x.source.sequence), [3, 4, 5, 6]);
  assert.ok(after.problems.some(row => row.issue === "duplicate frame sequence"));
});

test("an unsupported type or malformed typed value is never materialized", () => {
  const f = scenario();
  assert.throws(() => decodeRow(90, Buffer.alloc(0)), /unknown log category/);
  const encoded = encodeRow(f.plan);
  assert.throws(() => decodeRow(encoded.code, Buffer.concat([encoded.bytes, Buffer.from([0])])), /trailing/);
  assert.throws(() => encodeRow({ ...f.plan, close: f.plan.open }), /shift plan/);
  assert.throws(() => encodeRow({ ...f.ground, maximumTorque: 0 }), /torque ceiling/);
  assert.throws(() => encodeRow({ ...f.release, inspector: f.release.owner }), /separate inspector/);
  assert.throws(() => encodeRow({ ...f.turnover, to: f.turnover.owner }), /receiving team/);
  assert.throws(() => encodeRow({ ...f.inspect1, through: f.inspect1.from }), /no coverage/);
});

test("inbox does not count physical copies twice or select a competing original", () => {
  const s = scenario();
  const original = loadInbox([...s.full, s.field]);
  const state = intakeReport(original);
  assert.equal(state.cartridges[1].copies, 1);
  assert.equal(state.shifts[0].records, 11);
  assert.deepEqual(state.notes, []);
  const suspect = loadInbox([s.manifest, s.field, flaw(s.field, 5), s.survey, Buffer.alloc(0)]);
  assert.equal(suspect.cartridges.has(s.id + 2), false);
  assert.deepEqual(suspect.notes.map(row => [row.position, row.cartridge]), [[1, s.id + 2], [2, s.id + 2], [4, undefined]]);
  assert.equal(openShift(suspect, ZONE, SHIFT).agreed.length, 5);
});

test("semantic agreement preserves both sources, disagreement preserves both rivals", () => {
  const s = scenario();
  const s1 = encodeCartridge(81, 1, [s.measure2]);
  const agreed = openShift(loadInbox([...s.full, s1]), ZONE, SHIFT);
  assert.equal(agreed.disputed.length, 0);
  assert.deepEqual(agreed.agreed.find(x => x.row.kind === "condition" && x.row.run === 2)?.sources.map(x => x.cartridge), [81, 172]);
  const contrary = encodeCartridge(82, 2, [{ ...s.measure2, torque: 99 }]);
  const found = openShift(loadInbox([...s.full, s1, contrary]), ZONE, SHIFT);
  assert.deepEqual(found.disputed.map(x => [x.key, x.options.length]), [["condition/2", 3]]);
  assert.equal(found.agreed.some(x => x.row.kind === "condition" && x.row.run === 2), false);
});

test("bounded files reject a directory and byte limits prior to archive intake", async t => {
  const dir = await mkdtemp(join(tmpdir(), "drive-archive-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { field, survey } = scenario();
  const one = join(dir, "west.bin");
  const two = join(dir, "north.bin");
  await Promise.all([writeFile(one, field), writeFile(two, survey)]);
  assert.deepEqual(await fileWithin(one, field.length), field);
  await assert.rejects(fileWithin(one, field.length - 1), /outside agreed limit/);
  await assert.rejects(fileWithin(dir, 900), /outside agreed limit/);
  await assert.rejects(inputSet([]), /provide between/);
  await assert.rejects(inputSet(Array(33).fill(one)), /provide between/);
  const data = await inputSet([one, two]);
  assert.deepEqual(data.materials, [field, survey]);
  assert.equal(data.inbox.cartridges.size, 2);
});
