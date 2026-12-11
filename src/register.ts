import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { CAPS, identifier, integer } from "./cartridge/binary.js";
import { intakeReport } from "./cartridge/inbox.js";
import { compareShift, timeline } from "./drive/continuity.js";
import { holdReport, reviewBoard, sourceIndex } from "./drive/audit.js";
import { reviewShift } from "./drive/review.js";
import { assembleDispatch, inspectDispatch } from "./handoff/dispatch.js";
import { evidenceCoverage, inspectOriginal, traceShift } from "./handoff/witness.js";
import { deliveryFile, fileWithin, inputSet, receiptFile } from "./handoff/files.js";
import { compareEvidence, confirmTurnover, issueTurnover, readReceipt } from "./handoff/receipt.js";

export const usage = [
  "intake FILE...",
  "shift ZONE SHIFT FILE...",
  "holds ZONE SHIFT MINUTE FILE...",
  "sources ZONE SHIFT LIMIT FILE...",
  "timeline ZONE FIRST LAST FILE...",
  "board ZONE FIRST LAST LIMIT FILE...",
  "compare ZONE SHIFT BEFORE... -- AFTER...",
  "issue ZONE SHIFT RECEIPT FILE...",
  "check RECEIPT FILE...",
  "evidence RECEIPT FILE...",
  "coverage RECEIPT FILE...",
  "witness RECEIPT POSITION ORIGINAL FILE...",
  "trace ZONE SHIFT LIMIT FILE...",
  "send RECEIPT MAX_BYTES FILE...",
  "check-delivery ENVELOPE",
].join("\n");

function need(args: string[], n: number, field: string) {
  const value = args[n];
  if (!value) {
    throw new RangeError("missing " + field);
  }
  return value;
}

function number(args: string[], n: number, field: string, min = 1, max = 65535) {
  const value = need(args, n, field);
  if (!/^(0|[1-9][0-9]{0,9})$/.test(value)) {
    throw new RangeError("invalid " + field);
  }
  return integer(Number(value), min, max, field);
}

async function contents(args: string[]) {
  return (await inputSet(args)).inbox;
}

async function output(command: string, args: string[]) {
  if (command === "intake") {
    return intakeReport(await contents(args));
  }
  if (command === "check-delivery") {
    if (args.length !== 1) {
      throw new RangeError("provide one delivery path");
    }
    return inspectDispatch(await deliveryFile(args[0]));
  }
  if (command === "witness") {
    const receipt = await receiptFile(need(args, 0, "receipt"));
    const position = number(args, 1, "evidence position", 1, 30_000);
    const original = await fileWithin(need(args, 2, "original"), CAPS.file);
    return inspectOriginal(await contents(args.slice(3)), receipt, position, original);
  }
  if (command === "coverage") {
    const receipt = await receiptFile(need(args, 0, "receipt"));
    return evidenceCoverage(await contents(args.slice(1)), receipt);
  }
  if (command === "check" || command === "evidence" || command === "send") {
    const receipt = await receiptFile(need(args, 0, "receipt"));
    if (command === "send") {
      const cap = number(args, 1, "byte ceiling", 1, CAPS.total);
      const { materials, inbox } = await inputSet(args.slice(2));
      const outcome = assembleDispatch(inbox, materials, receipt, cap);
      return outcome.ready ? { receipt: readReceipt(receipt), originals: outcome.cargo.map(item => item.raw.toString("base64")) } : outcome;
    }
    const inbox = await contents(args.slice(1));
    return command === "check" ? confirmTurnover(inbox, receipt) : compareEvidence(inbox, receipt);
  }
  const zone = identifier(need(args, 0, "zone"));
  const shift = number(args, 1, "shift");
  if (command === "shift") {
    return reviewShift(await contents(args.slice(2)), zone, shift);
  }
  if (command === "holds") {
    const at = number(args, 2, "minute", 0, 1440);
    return holdReport(await contents(args.slice(3)), zone, shift, at);
  }
  if (command === "trace") {
    const max = number(args, 2, "limit", 1, 200);
    return traceShift(await contents(args.slice(3)), zone, shift, max);
  }
  if (command === "sources") {
    const max = number(args, 2, "limit", 1, 200);
    return sourceIndex(await contents(args.slice(3)), zone, shift, max);
  }
  if (command === "timeline" || command === "board") {
    const end = number(args, 2, "last shift");
    if (command === "timeline") {
      return timeline(await contents(args.slice(3)), zone, shift, end);
    }
    const max = number(args, 3, "maximum diagnostics", 1, 200);
    return reviewBoard(await contents(args.slice(4)), zone, shift, end, max);
  }
  if (command === "issue") {
    const file = need(args, 2, "new receipt path");
    const inbox = await contents(args.slice(3));
    const receipt = issueTurnover(inbox, zone, shift);
    if (!receipt) {
      return { ready: false, issues: reviewShift(inbox, zone, shift).issues };
    }
    await writeFile(file, JSON.stringify(receipt) + "\n", { flag: "wx" });
    return { ready: true, receipt };
  }
  if (command === "compare") {
    const i = args.indexOf("--", 2);
    if (i <= 2 || i === args.length - 1 || args.indexOf("--", i + 1) >= 0) {
      throw new RangeError("separate the two sets using --");
    }
    const before = await contents(args.slice(2, i));
    const after = await contents(args.slice(i + 1));
    return compareShift(before, after, zone, shift);
  }
  throw new RangeError(usage);
}

export async function command(args: string[]) {
  const [action, ...parameters] = args;
  if (!action || action === "--help" || action === "help") {
    return usage;
  }
  return output(action, parameters);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const value = await command(process.argv.slice(2));
    process.stdout.write((typeof value === "string" ? value : JSON.stringify(value, null, 2)) + "\n");
  } catch (error) {
    process.exitCode = 1;
    process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  }
}
