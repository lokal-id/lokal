import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = process.env.LOKAL_AUDIT_CHECKOUT ?? process.cwd();
const load = (file) => import(pathToFileURL(path.resolve(root, file)).href);
const { Samaran } = await load("packages/core/dist/index.js");
const { NerNames, MODEL } = await load("packages/ner/dist/index.js");
const input = process.argv[2] ?? new URL("./cases.jsonl", import.meta.url);
const cases = readFileSync(input, "utf8").trimEnd().split("\n").map(JSON.parse);
const overlap = (a, b) => a.start < b.end && b.start < a.end;

function letters(text, start, end) {
  const offsets = [];
  for (const match of text.slice(start, end).matchAll(/[\p{L}\p{N}]/gu)) offsets.push(start + match.index);
  return offsets;
}

function stats() {
  return {
    cases: 0, labelledNames: 0, protectedNames: 0, nameBearingCases: 0, exposedCases: 0,
    noNameCases: 0, noNameCasesWithFalsePositive: 0, falsePositives: 0, spillMatches: 0,
    roundTripFailures: 0, times: [], examples: { falsePositive: [], missed: [], spill: [] },
  };
}

function audit(score, item, result, samaran, ms) {
  score.cases++;
  score.times.push(ms);
  const { text, spans } = item;
  const hits = result.matches;
  assert.equal(hits.every((hit) => text.slice(hit.start, hit.end) === hit.value), true, item.id);
  if (samaran.unmask(result.text) !== text) score.roundTripFailures++;
  score.labelledNames += spans.length;
  score.nameBearingCases += Number(spans.length > 0);
  score.noNameCases += Number(spans.length === 0);
  let exposed = false;
  for (const span of spans) {
    const protectedName = letters(text, span.start, span.end).every((i) => hits.some((hit) => i >= hit.start && i < hit.end));
    if (protectedName) score.protectedNames++;
    else {
      exposed = true;
      if (score.examples.missed.length < 10) score.examples.missed.push({ id: item.id, name: span.value, text, masked: result.text });
    }
  }
  score.exposedCases += Number(exposed);
  let falsePositive = false;
  for (const hit of hits.filter((m) => m.type === "NAME")) {
    if (!spans.some((span) => overlap(span, hit))) {
      falsePositive = true;
      score.falsePositives++;
      if (score.examples.falsePositive.length < 10) score.examples.falsePositive.push({ id: item.id, text, masked: result.text, value: hit.value });
    } else if (letters(text, hit.start, hit.end).some((i) => !spans.some((span) => i >= span.start && i < span.end))) {
      score.spillMatches++;
      if (score.examples.spill.length < 10) score.examples.spill.push({ id: item.id, text, masked: result.text, value: hit.value });
    }
  }
  if (falsePositive && !spans.length) score.noNameCasesWithFalsePositive++;
}

function summarize(score) {
  const { times, ...result } = score;
  times.sort((a, b) => a - b);
  const p = (q) => +times[Math.ceil(times.length * q) - 1].toFixed(3);
  return { ...result, latencyMs: { p50: p(.5), p95: p(.95), max: p(1) } };
}
const started = performance.now();
const ner = await NerNames.load({ download: false });
const modelLoadMs = +(performance.now() - started).toFixed(1);
const modes = { rules: stats(), withNer: stats() };
const groups = new Map();
let peakRssMiB = process.memoryUsage.rss() / 1024 ** 2;
try {
  for (const warmup of ["silakan cek status pengantaran besok", "alamat di aplikasi perlu diperbarui"]) await ner.find(warmup);
  for (const item of cases) {
    for (const span of item.spans) assert.equal(item.text.slice(span.start, span.end), span.value);
    if (!groups.has(item.group)) groups.set(item.group, { rules: stats(), withNer: stats() });
    for (const mode of Object.keys(modes)) {
      const samaran = new Samaran();
      const now = performance.now();
      const extra = mode === "withNer" ? await ner.find(item.text) : undefined;
      const masked = samaran.mask(item.text, extra);
      const ms = performance.now() - now;
      audit(modes[mode], item, masked, samaran, ms);
      audit(groups.get(item.group)[mode], item, masked, samaran, ms);
    }
    peakRssMiB = Math.max(peakRssMiB, process.memoryUsage.rss() / 1024 ** 2);
  }
} finally {
  await ner.close();
}
const summary = (m) => Object.fromEntries(Object.entries(m).map(([key, score]) => [key, summarize(score)]));
console.log(JSON.stringify({
  model: MODEL.name,
  node: process.version,
  modelLoadMs,
  peakRssMiB: Math.round(peakRssMiB),
  total: summary(modes),
  groups: Object.fromEntries([...groups].map(([group, m]) => [group, summary(m)])),
}, null, 2));
