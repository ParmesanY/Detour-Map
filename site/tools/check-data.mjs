// A successful HTTP request for the summary does not mean all OONI queries succeeded.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ooniDates } from "./ooni-history.mjs";

const [dir, expectedDay] = process.argv.slice(2);
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const { targets } = read(new URL("../../spec/targets.json", import.meta.url));
const { ooni, generated } = read(join(dir, "external.json"));
if (expectedDay) assert.equal(ooni?.until, expectedDay, "Snapshot is not from today");
assert.ok(ooni?.until, "Missing OONI dates");
for (const [field, value] of Object.entries(ooniDates(new Date(ooni.until)))) {
  assert.equal(ooni[field], value, `Invalid OONI ${field}`);
}

let series = 0;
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
  assert.deepEqual(Object.keys(networks).map(Number), summary.history_asns, `Mismatched networks for ${id}`);
  for (const days of Object.values(networks)) {
    assert.ok(Array.isArray(days) && days.length && days.every((d) => dates.has(d.day) && d.measurements >= 5), `Invalid series for ${id}`);
    assert.equal(new Set(days.map((d) => d.day)).size, days.length, `Duplicate date for ${id}`);
    series++;
  }
}
assert.ok(series, "No provider history available");
console.log(`${series} provider series from ${generated}, ${ooni.history_since} through ${ooni.until}`);
