// A successful HTTP request for the summary does not mean all OONI queries succeeded.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ooniDates } from "./ooni-history.mjs";

const [dir, expectedDay, mode] = process.argv.slice(2);
const currentOnly = mode === "--current-only";
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const { targets } = read(new URL("../../spec/targets.json", import.meta.url));
const { ooni, generated } = read(join(dir, "external.json"));
if (expectedDay) assert.equal(ooni?.until, expectedDay, "Snapshot is not from today");
assert.ok(ooni?.until, "Missing OONI dates");
for (const [field, value] of Object.entries(ooniDates(new Date(ooni.until)))) {
  if (currentOnly && field === "previous_since") continue;
  assert.equal(ooni[field], value, `Invalid OONI ${field}`);
}

let series = 0, earlier = 0;
for (const { id, kind, host } of targets) {
  if (!host || kind === "control") continue;
  const summary = ooni?.targets?.[id];
  assert.ok(!summary?.error && Array.isArray(summary?.history_asns), `Missing OONI summary for ${id}`);
  const dates = new Set(summary.days.map((row) => row.day));
  assert.ok(dates.size === summary.days.length && summary.days.every(({ day }) =>
    day >= ooni.history_since && day < ooni.history_until), `Invalid history dates for ${id}`);
  const week = summary.days.filter(({ day }) => day >= ooni.since && day < ooni.until);
  assert.equal(week.reduce((n, d) => n + d.measurements, 0), summary.measurements, `Invalid week for ${id}`);
  if (!summary.history_asns.length) continue;
  const networks = read(join(dir, "history", `${id}.json`));
  const recent = [];
  for (const [asn, days] of Object.entries(networks)) {
    assert.ok(Array.isArray(days) && days.length && days.every((d) => d.measurements >= 5 &&
      (dates.has(d.day) || (d.day >= ooni.previous_since && d.day < ooni.history_since))), `Invalid series for ${id}`);
    assert.equal(new Set(days.map((d) => d.day)).size, days.length, `Duplicate date for ${id}`);
    if (days.some((d) => dates.has(d.day))) recent.push(Number(asn));
    if (days.some((d) => d.day < ooni.history_since)) earlier++;
  }
  assert.deepEqual(recent, summary.history_asns, `Mismatched networks for ${id}`);
  series += recent.length;
}
assert.ok(series && (currentOnly || earlier), "Missing current or previous provider history");
console.log(`${series} current and ${earlier} previous provider series from ${generated}, ${ooni.previous_since ?? ooni.history_since} through ${ooni.until}`);
