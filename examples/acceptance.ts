import assert from "node:assert/strict";
import { loadInbox } from "../src/cartridge/inbox.js";
import { reviewShift } from "../src/drive/review.js";
import { timeline } from "../src/drive/continuity.js";
import { issueTurnover, confirmTurnover } from "../src/handoff/receipt.js";
import { assembleDispatch } from "../src/handoff/dispatch.js";
import { scenario, flaw, SHIFT, ZONE } from "./fixtures.js";

const first = scenario();
const next = scenario({ shift: SHIFT + 1, owner: "CREW-B", to: "CREW-C", start: 120 });
const damaged = loadInbox([first.manifest, flaw(first.field, 4), first.survey, ...next.full]);
const pending = reviewShift(damaged, ZONE, SHIFT);
assert.equal(pending.progress?.front, 110);
assert.equal(pending.progress?.steps[1].issues[0], "unreleased hold AREA-9");
assert.equal(issueTurnover(damaged, ZONE, SHIFT), null);
assert.equal(reviewShift(damaged, ZONE, SHIFT + 1).state, "ready");
const materials = [...next.full, ...first.full];
const archive = loadInbox(materials);
const receipt = issueTurnover(archive, ZONE, SHIFT);
assert.ok(receipt);
assert.equal(receipt.summary.front, 120);
assert.equal(timeline(archive, ZONE, SHIFT, SHIFT + 1).verifiedLinks, 1);
const bytes = first.full.reduce((n, x) => n + x.length, 0);
const shipment = assembleDispatch(archive, materials, receipt, bytes);
assert.equal(shipment.ready, true);
assert.deepEqual(confirmTurnover(loadInbox(shipment.cargo.map(row => row.raw).reverse()), receipt), { valid: true });
assert.equal(assembleDispatch(archive, materials, receipt, bytes - 1).ready, false);
console.log(JSON.stringify({ interruption: pending.issues, confirmedFront: receipt.summary.front,
  transferredBytes: shipment.bytes, independentReplay: true }));
