import test from "node:test";
import assert from "node:assert/strict";
import { api, detourPeriod, detourRanking, fetchJson } from "../data.js";
import {
  compareHistory, historyWindow, minimumSampleDays, periodStats, previousPeriod, rankProviders, selection, sourceLines, toggleProvider,
} from "../comparison.js";
import { groupHistory, ooniDates, providerNames } from "../tools/ooni-history.mjs";
import { historyParams, matchesHistory, ooniSeries, parseAsn, providerList, searchProviders } from "../public/history.js";

const scope = { target: "youtube", region: null, net: "", asn: 12389 };
const measurement = (day, asn, n, anomaly = 0, confirmed = 0) => ({
  measurement_start_day: day, probe_asn: asn, measurement_count: n, anomaly_count: anomaly,
  confirmed_count: confirmed, ok_count: n - anomaly - confirmed, failure_count: 0,
});

test("the API distinguishes an empty series from unavailable or malformed data", async (t) => {
  const query = () => api("", "history", historyParams(scope));
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ days: [] }));
  assert.deepEqual(await query(), { days: [] });
  assert.equal(request.mock.calls[0].arguments[0], "/v1/history?target=youtube&asn=12389&days=90");
  for (const response of [new Response("", { status: 503 }), new Response("bad json"), Response.json({ days: {} })]) {
    request.mock.mockImplementation(async () => response);
    assert.equal(await query(), null);
  }
  request.mock.mockImplementation(async () => { throw new Error("offline"); });
  assert.equal(await query(), null);
});

test("a stalled JSON body also times out after the headers arrive", async (t) => {
  t.mock.method(globalThis, "fetch", async (_, { signal }) => ({
    ok: true,
    json: () => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
  }));
  await assert.rejects(fetchJson("data/external.json", 10), { name: "AbortError" });
});

test("rapid additions reuse pending history requests only for the same network and filters", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ days: [] }));
  const query = (fields) => api("", "history", historyParams({ ...scope, ...fields }));
  await Promise.all([query(), query(), query({ asn: 8359 }), query({ region: "MOW" })]);
  assert.equal(request.mock.callCount(), 3);
  await query();
  assert.equal(request.mock.callCount(), 4);
});

test("parse numeric and AS-prefixed identifiers, rejecting invalid URL input", () => {
  for (const id of ["12389", "AS12389", 12389, "as 12389"]) assert.equal(parseAsn(id), 12389);
  for (const id of [null, 0, "", "AS", "1.5", "1e2", -1, "123&net=mobile", 4294967296]) {
    assert.equal(parseAsn(id), null);
  }
});

test("fetch the same 90-day history for every map and chart period and check the API scope", () => {
  const params = historyParams({ ...scope, days: "1", period: "7", layer: "outages", region: "TA", net: "mobile" });
  assert.deepEqual(params, { target: "youtube", region: "TA", net: "mobile", asn: 12389, days: 90 });
  const result = { target: "youtube", region: "TA", asn: 12389, days: [] };
  assert.ok(matchesHistory(result, params));
  for (const mismatch of [{ asn: null }, { asn: 8359 }, { target: "x" }, { region: null }, { days: {} }]) {
    assert.equal(matchesHistory({ ...result, ...mismatch }, params), false);
  }
});

test("chart presets include the current UTC day independently of local dates and the map", () => {
  const now = Date.parse("2027-01-03T01:45:00+03:00");
  for (const [period, first] of [["7", "2026-12-27"], ["14", "2026-12-20"], ["30", "2026-12-04"], ["90", "2026-10-05"]]) {
    const window = historyWindow({ days: "1", period }, now);
    assert.equal(window.period, period);
    assert.equal(window.dates.length, Number(period));
    assert.equal(window.dates[0], first);
    assert.equal(window.dates.at(-1), "2027-01-02");
    assert.equal(window.min, "2026-10-05");
    assert.equal(window.max, "2027-01-02");
  }
});

test("custom periods include both endpoints and fall back safely for expired or malformed links", () => {
  const now = Date.parse("2024-03-01T00:00:00Z");
  const range = (from, to) => historyWindow({ period: "custom", from, to }, now);
  assert.deepEqual(range("2024-02-28", "2024-03-01").dates, ["2024-02-28", "2024-02-29", "2024-03-01"]);
  assert.deepEqual(range("2024-02-01", "2024-02-01").dates, ["2024-02-01"]);
  assert.equal(range("2024-02-01", "2024-03-01").period, "custom");
  assert.deepEqual(range("2023-12-03", "2024-03-01").dates, historyWindow({ period: "90" }, now).dates);
  const month = historyWindow({}, now);
  assert.equal(month.dates.length, 30);
  for (const [from, to] of [["2024-02-02", "2024-02-01"], ["2023-12-02", "2024-02-09"],
    ["2024-02-01", "2024-03-02"], ["2024-02-30", "2024-03-01"], ["2024-02-01", null], ["", ""]]) {
    assert.deepEqual(range(from, to), month);
  }
  for (const period of ["", "007", "7.0", "91", "7&from=1"]) {
    assert.deepEqual(historyWindow({ period }, now), month);
  }
});

test("the preceding UTC window has the same length and ends immediately before the first selected day", () => {
  assert.deepEqual(previousPeriod(["2024-03-01"]), ["2024-02-29"]);
  assert.deepEqual(previousPeriod(["2027-01-02", "2027-01-03"]), ["2026-12-31", "2027-01-01"]);
  const { dates } = historyWindow({ period: "90" }, Date.parse("2026-12-27"));
  const previous = previousPeriod(dates);
  assert.equal(previous[0], "2026-07-01");
  assert.equal(previous.at(-1), "2026-09-28");
  assert.equal(new Set([...previous, ...dates]).size, 180);
});

test("changing dates recomputes source, weighted totals and common days from the same data", () => {
  const now = Date.parse("2026-12-24T11:00Z");
  const series = [12389, 8359].map((asn) => ({
    asn,
    days: [{ day: "2026-12-24", probes: 8, blocked: 0.25 }],
    ooni: [
      { day: "2026-12-12", measurements: 90, anomaly: 1, confirmed: 1 },
      { day: "2026-12-13", measurements: 10, anomaly: 7, confirmed: 1 },
    ],
  }));
  const week = compareHistory(series, historyWindow({ period: "7" }, now).dates);
  assert.equal(week.source, "detour");
  assert.equal(week.both, false);
  assert.equal(week.lines[0].total, 8);
  const fortnight = compareHistory(series, historyWindow({ period: "14" }, now).dates);
  assert.equal(fortnight.source, "ooni");
  assert.equal(fortnight.common, 2);
  assert.equal(fortnight.lines[0].share, 0.1);
  const day = compareHistory(series, historyWindow({ period: "custom", from: "2026-12-13", to: "2026-12-13" }, now).dates);
  assert.equal(day.common, 1);
  assert.equal(day.lines[0].total, 10);
  assert.equal(day.lines[0].share, 0.8);
});

test("weekly, national and per-provider totals use separate windows and sample floors", () => {
  const dates = ooniDates(new Date("2026-12-27T14:00:00Z"));
  assert.deepEqual(dates, { since: "2026-12-20", until: "2026-12-27", history_since: "2026-09-29",
    history_until: "2026-12-28", previous_since: "2026-07-01" });
  const data = groupHistory([
    measurement("2026-06-30", 12389, 15),
    measurement("2026-07-01", 12389, 12, 1),
    measurement("2026-07-02", 12389, 4),
    measurement("2026-09-28", 12389, 15),
    measurement("2026-09-29", 12389, 12, 4),
    measurement("2026-12-10", 12389, 8, 3, 1),
    measurement("2026-12-20", "AS12389", 4, 2),
    measurement("2026-12-20", 8359, 6, 1),
    measurement("2026-12-21", 12389, 5),
    measurement("2026-12-22", 0, 5, 1),
    measurement("2026-12-27", 12389, 5, 1),
    measurement("2026-12-28", 12389, 5),
  ], dates);
  assert.deepEqual([data.measurements, data.anomaly, data.confirmed], [20, 4, 0]);
  assert.deepEqual(data.asns.map((s) => [s.asn, s.measurements]), [[12389, 9], [8359, 6]]);
  assert.equal(data.days[2].measurements, 10);
  assert.equal(data.days[0].day, dates.history_since);
  assert.deepEqual(data.providers[12389], [
    { day: "2026-07-01", measurements: 12, anomaly: 1, confirmed: 0 },
    { day: "2026-09-28", measurements: 15, anomaly: 0, confirmed: 0 },
    { day: "2026-09-29", measurements: 12, anomaly: 4, confirmed: 0 },
    { day: "2026-12-10", measurements: 8, anomaly: 3, confirmed: 1 },
    { day: "2026-12-21", measurements: 5, anomaly: 0, confirmed: 0 },
    { day: "2026-12-27", measurements: 5, anomaly: 1, confirmed: 0 },
  ]);
  assert.equal(data.providers[0], undefined);
});

test("rolling history equals a full 180-day import after corrections and expiry", () => {
  const dates = ooniDates(new Date("2026-12-27T04:30:00Z"));
  const older = [measurement("2026-07-01", 12389, 10), measurement("2026-09-28", 8359, 7),
    measurement("2026-09-29", 12389, 7), measurement("2026-12-19", 8359, 8)];
  const previous = groupHistory([
    measurement("2026-06-30", 1, 50), ...older, measurement("2026-12-20", 12389, 20),
    measurement("2026-12-24", 1, 8), measurement("2026-12-26", 8359, 5),
  ], ooniDates(new Date("2026-12-26T04:30:00Z")));
  const recent = [measurement("2026-12-20", 12389, 4), measurement("2026-12-26", 8359, 15, 2), measurement("2026-12-27", 31213, 6)];
  const rolled = groupHistory(recent, dates, previous);
  assert.deepEqual(rolled, groupHistory([...older, ...recent], dates));
  assert.equal(rolled.measurements, 19);
  assert.deepEqual(Object.keys(rolled.providers), ["8359", "12389", "31213"]);
  const series = [12389, 8359].map((asn) => ({ asn, days: [], ooni: rolled.providers[asn] }));
  const at = Date.parse(dates.until);
  const quarter = compareHistory(series, historyWindow({ period: "90" }, at).dates);
  assert.equal(quarter.lines[0].total, 7);
  assert.equal(quarter.lines[1].total, 23);
  assert.equal(compareHistory(series, historyWindow({ period: "30" }, at).dates).lines[0].total, 0);
});

test("country data never fills an absent, regional or connection-specific provider series", () => {
  const country = { days: [{ measurements: 110 }] };
  const networks = { 12389: [{ measurements: 6 }, { measurements: 3 }] };
  assert.deepEqual(ooniSeries(country, scope, networks), [{ measurements: 6 }]);
  assert.deepEqual(ooniSeries(country, { ...scope, asn: null }, networks), country.days);
  for (const filter of [{ asn: 8359 }, { region: "MOW" }, { net: "mobile" }, { asn: null, net: "home" }]) {
    assert.deepEqual(ooniSeries(country, { ...scope, ...filter }, networks), []);
  }
  assert.deepEqual(ooniSeries(country, scope, null), []);
});

test("provider picker merges sources by ASN and keeps different networks of the same ISP", () => {
  const names = providerNames("12389 ROSTELECOM-AS PJSC Rostelecom, RU\n8359 MTS MTS PJSC, RU\n31 TEST Ignore, GB", new Set([12389, 8359]));
  assert.deepEqual(names, { 12389: "PJSC Rostelecom", 8359: "MTS PJSC" });
  const list = providerList([{ asn: 42610, as_org: "PJSC Rostelecom" }],
    { asns: [{ asn: 12389, measurements: 10 }], history_asns: [12389, 8359, 42610] }, names, 65505);
  assert.equal(list.size, 4);
  assert.equal(list.get(65505), "AS65505");
  assert.equal(searchProviders(list, "ростел").length, 2);
  assert.equal(searchProviders(list, "AS 12389")[0][0], 12389);
  assert.equal(searchProviders(list, "МТС")[0][0], 8359);
  assert.equal(searchProviders(list, "abc").length, 0);
});

test("comparison links keep selection order, reject invalid ASNs and cap requests at four networks", () => {
  const query = new URLSearchParams("asn=AS12389&asn=bad&asn=8359&asn=12389&asn=0&asn=8402&asn=31213&asn=1");
  const picked = selection(query.getAll("asn"));
  assert.deepEqual(picked, [12389, 8359, 8402, 31213]);
  assert.equal(toggleProvider(picked, 42), picked);
  const removed = toggleProvider(picked, 8359);
  assert.deepEqual(removed, [12389, 8402, 31213]);
  assert.deepEqual(toggleProvider(removed, 8359), [12389, 8402, 31213, 8359]);
  assert.deepEqual(toggleProvider(removed, null), []);
  assert.deepEqual(selection(["AS12389"]), [12389]);
});

test("one source per comparison with weighted totals, real zeroes, missing networks and non-overlapping dates", () => {
  const dates = ["2026-12-24", "2026-12-25", "2026-12-26"];
  const series = [
    { asn: 12389, days: [{ day: dates[0], probes: 20, blocked: 0.1 }, { day: dates[1], probes: 5, blocked: 1 }],
      ooni: [{ day: dates[0], measurements: 15, anomaly: 0, confirmed: 0 }, { day: dates[2], measurements: 5, anomaly: 3, confirmed: 1 }] },
    { asn: 8359, days: [{ day: "2025-01-01", probes: 99, blocked: 1 }],
      ooni: [{ day: dates[1], measurements: 6, anomaly: 5, confirmed: 1 }, { day: dates[2], measurements: 8, anomaly: 4, confirmed: 0 }] },
  ];
  const auto = compareHistory(series, dates, "auto");
  assert.equal(auto.source, "ooni");
  assert.equal(auto.both, true);
  assert.equal(auto.common, 1);
  assert.deepEqual(auto.sampled, dates);
  assert.equal(auto.lines[0].share, 4 / 20);
  assert.equal(auto.lines[0].points.get(dates[0]).share, 0);
  assert.ok(!auto.lines[0].points.has(dates[1]));
  const shared = compareHistory(series, dates, "auto", true);
  assert.equal(shared.source, "ooni");
  assert.deepEqual(shared.sampled, [dates[2]]);
  assert.deepEqual(shared.lines.map((l) => [l.total, l.share]), [[5, 4 / 5], [8, 4 / 8]]);
  const ours = compareHistory(series, dates, "detour");
  assert.equal(ours.lines[0].share, 7 / 25);
  assert.equal(ours.lines[1].share, null);
  assert.equal(ours.lines[1].points.size, 0);
  assert.equal(ours.common, 0);
  const none = compareHistory(series, dates, "detour", true);
  assert.equal(none.source, "detour");
  assert.ok(none.both && none.hasData);
  assert.deepEqual(none.sampled, []);
  assert.ok(none.lines.every((l) => !l.points.size && !l.total && l.share === null));
  const scoped = compareHistory(series.map((s) => ({ ...s, ooni: [] })), dates, "ooni");
  assert.equal(scoped.source, "detour");
  assert.equal(scoped.both, false);
});

test("shared days require every network and recompute weighted shares without filling gaps", () => {
  const dates = ["2026-12-24", "2026-12-25", "2026-12-26"];
  const series = [12389, 8359, 8402, 31213].map((asn, i) => ({
    asn, ooni: [],
    days: [
      { day: dates[0], probes: 18, blocked: 0 },
      { day: dates[1], probes: i === 3 ? 0 : 80, blocked: 1 },
      { day: dates[2], probes: 2, blocked: 1 },
      { day: "2026-12-27", probes: 100, blocked: 1 },
    ],
  }));
  const shared = compareHistory(series, dates, "auto", true);
  assert.equal(shared.common, 2);
  assert.deepEqual(shared.sampled, [dates[0], dates[2]]);
  for (const line of shared.lines) {
    assert.deepEqual([...line.points.keys()], shared.sampled);
    assert.equal(line.total, 20);
    assert.equal(line.share, 0.1);
  }
  assert.equal(compareHistory(series, dates).lines[0].total, 100);
  assert.equal(compareHistory(series.slice(0, 3), dates, "auto", true).common, 3);
});

test("when both sources cover the same networks, compare the longer series by default", () => {
  const dates = ["2026-12-24", "2026-12-25"];
  const series = [12389, 8359].map((asn) => ({
    asn,
    days: [{ day: dates[0], probes: 8, blocked: 0 }, { day: dates[1], probes: 0, blocked: 0 }],
    ooni: dates.map((day) => ({ day, measurements: 7, confirmed: 1, anomaly: 2 })),
  }));
  assert.equal(compareHistory(series, dates).source, "ooni");
  assert.equal(compareHistory(series, dates, "detour").common, 1);
});

test("rank all networks by weighted share in the selected window, optionally requiring every day", () => {
  const dates = ["2026-12-24", "2026-12-25"];
  const data = {
    1: [
      { day: "2026-12-23", measurements: 300, anomaly: 300, confirmed: 0 },
      { day: dates[0], measurements: 90, anomaly: 1, confirmed: 1 },
      { day: dates[1], measurements: 10, anomaly: 7, confirmed: 1 },
    ],
    2: [{ day: dates[0], measurements: 8, anomaly: 0, confirmed: 0 }],
    3: dates.map((day) => ({ day, measurements: 6, anomaly: 1, confirmed: 0 })),
    4: [{ day: dates[1], measurements: 4, anomaly: 4, confirmed: 0 }],
    5: [{ day: dates[1], measurements: 10, anomaly: 1, confirmed: 0 }],
  };
  const series = [1, 2, 3, 4, 5].map((asn) => ({ asn, days: [], ooni: ooniSeries({}, { asn }, data) }));
  const lines = sourceLines(series, "ooni", new Set(dates));
  assert.deepEqual(rankProviders(lines).map(({ prior, change, ...row }) => row), [
    { place: 1, asn: 2, days: 1, total: 8, rate: 0 },
    { place: 2, asn: 1, days: 2, total: 100, rate: 10 },
    { place: 3, asn: 5, days: 1, total: 10, rate: 10 },
    { place: 4, asn: 3, days: 2, total: 12, rate: 16.7 },
  ]);
  assert.deepEqual(rankProviders(lines, true).map((r) => r.asn), [3, 1, 5, 2]);
  assert.deepEqual(rankProviders(lines, false, dates.length).map((r) => [r.place, r.asn]), [[1, 1], [2, 3]]);
  assert.deepEqual(lines.map((l) => l.asn), [1, 2, 3, 4, 5]);
  const shared = compareHistory(series.slice(0, 3), dates, "ooni", true);
  assert.deepEqual(rankProviders(shared.lines).map((r) => r.rate), [0, 2.2, 16.7]);
  assert.deepEqual(rankProviders(compareHistory(series, dates, "ooni", true).lines), []);
});

test("changes follow the ASN through sorting, use percentage points and keep unmatched current networks", () => {
  const sample = (asn, share, days = 2) => ({ asn, share, total: 100, days });
  const current = [sample(1, 0), sample(2, 0.123), sample(3, 0.3), sample(4, 0), sample(5, 1)];
  const previous = [sample(3, 0.3333), sample(5, 0.5, 1), sample(2, 0), sample(1, 0), sample(4, null), sample(6, 1)];
  const changes = (desc, min) => rankProviders(current, desc, min, previous).map((r) => [r.asn, r.prior?.rate, r.change]);
  assert.deepEqual(changes(false, 1), [[1, 0, 0], [4, undefined, null], [2, 0, 12.3], [3, 33.3, -3.3], [5, 50, 50]]);
  assert.deepEqual(changes(true, 2)[0], [5, undefined, null]);
});

test("day thresholds round up over the entire period, including short custom ranges", () => {
  const thresholds = (days) => ["0", "50", "70", "100"].map((p) => minimumSampleDays(days, p));
  assert.deepEqual(thresholds(1), [1, 1, 1, 1]);
  assert.deepEqual(thresholds(7), [1, 4, 5, 7]);
  assert.deepEqual(thresholds(14), [1, 7, 10, 14]);
  assert.deepEqual(thresholds(19), [1, 10, 14, 19]);
  assert.deepEqual(thresholds(30), [1, 15, 21, 30]);
  assert.deepEqual(thresholds(90), [1, 45, 63, 90]);
});

test("sort signed changes in both directions, separating insufficient coverage from a measured zero", () => {
  const sample = (asn, share, days = 5, total = 100) => ({ asn, share, days, total });
  const current = [sample(1, 0.7), sample(2, 0.2), sample(3, 0), sample(4, 1, 4),
    sample(5, 0.55), sample(6, 0.55, 5, 120), sample(7, 0.55), sample(8, 0.1)];
  const previous = [sample(2, 0.1), sample(1, 0.9), sample(3, 0), sample(4, 0),
    sample(5, 0.45), sample(6, 0.45), sample(7, 0.45), sample(8, 0.9, 4)];
  const rank = (desc) => rankProviders(current, desc, minimumSampleDays(7, 70), previous, "change");
  assert.deepEqual(rank(false).map((r) => [r.asn, r.change, r.place]), [
    [1, -20, 1], [3, 0, 2], [6, 10, 3], [2, 10, 4], [5, 10, 5], [7, 10, 6], [8, null, null],
  ]);
  assert.deepEqual(rank(true).map((r) => r.asn), [6, 2, 5, 7, 3, 1, 8]);
  assert.equal(rankProviders(current, true, 4, previous, "change")[0].asn, 4);
  assert.ok(rankProviders(current, true, 1, [], "change").every((r) => r.place === null));
  assert.equal(rankProviders(current, false, 5, previous).find((r) => r.asn === 8).place, 2);
});

test("the previous period keeps the chart source and recomputes shared dates before weighting", () => {
  const dates = ["2026-12-24", "2026-12-25", "2026-12-26"];
  const before = previousPeriod(dates);
  const series = [12389, 8359].map((asn, i) => ({
    asn, days: before.map((day) => ({ day, probes: 50, blocked: 1 })),
    ooni: [
      { day: before[0], measurements: 90, anomaly: 1, confirmed: 1 },
      { day: before[1], measurements: 10, anomaly: 8, confirmed: 0 },
      ...(!i ? [{ day: before[2], measurements: 100, anomaly: 100, confirmed: 0 }] : []),
      { day: dates[2], measurements: 10, anomaly: 0, confirmed: i },
    ],
  }));
  const chart = compareHistory(series, dates, "auto", true);
  const previous = periodStats(series, chart.source, before, true);
  assert.equal(chart.source, "ooni");
  assert.equal(previous.common, 2);
  const rows = rankProviders(chart.lines, false, 1, previous.lines);
  assert.deepEqual(rows.map((r) => [r.days, r.prior.days, r.prior.total, r.change]), [[1, 2, 100, -10], [1, 2, 100, 0]]);
  const noData = periodStats(series, chart.source, [before[2]], true);
  assert.ok(rankProviders(chart.lines, false, 1, noData.lines).every((r) => r.change === null));
});

test("rank published Detour aggregates without treating missing or malformed data as zero", () => {
  const row = { asn: 8359, days: 5, total: 25, share: 0.6 };
  const lines = [row, { ...row, asn: 12389 }, { ...row, asn: 31213, share: 1 },
    ...[{ share: null }, { share: -1 }, { share: 2 }, { asn: 0 }, { days: 0 }, { total: 0 }].map((v) => ({ ...row, ...v }))];
  assert.deepEqual(rankProviders(lines, true).map((r) => [r.asn, r.rate]), [[31213, 100], [8359, 60], [12389, 60]]);
  assert.deepEqual(rankProviders(lines, false, 7), []);
});

test("rolling rankings use one exact aggregate and reject stale windows", async (t) => {
  const { dates, max } = historyWindow({ period: "14" });
  const filter = { target: "youtube", region: "MOW", net: "home" };
  const isps = { ...filter, from: dates[0], to: max, isps: [{ asn: 8359, sample_days: 9, probes: 45, blocked: 0.2 }] };
  const request = t.mock.method(globalThis, "fetch", async () => Response.json(isps));
  const read = (scope) => detourRanking("", scope, dates, () => true);
  const expected = [{ asn: 8359, days: 9, total: 45, share: 0.2 }];
  assert.deepEqual(await read({ ...filter, isps }), expected);
  assert.equal(request.mock.callCount(), 0);
  assert.deepEqual(await read(filter), expected);
  assert.equal(request.mock.calls[0].arguments[0], "/v1/isps?target=youtube&region=MOW&net=home&days=14");
  isps.from = dates[1];
  assert.equal(await read(filter), null);
});

test("older rankings reuse daily rows, preserve scope and never rank an incomplete response", async (t) => {
  const dates = ["2025-11-02", "2025-11-03"];
  const historyIsps = { target: "youtube", region: "MOW", from: "2025-11-01", to: "2025-11-30",
    isps: [1, 2, 3, 4, 5, 6].map((asn) => ({ asn })) };
  const scope = { target: "youtube", region: "MOW", net: "mobile", histories: new Map(), historyIsps };
  const read = () => detourRanking("", scope, dates, () => true);
  const request = t.mock.method(globalThis, "fetch", async (url) => {
    const asn = Number(new URL(url, "https://example.com").searchParams.get("asn"));
    return Response.json({ target: "youtube", region: "MOW", asn, days: [
      { day: "2025-11-01", probes: 100, blocked: 1 }, { day: dates[1], probes: 10, blocked: asn / 10 },
    ] });
  });
  assert.deepEqual(rankProviders(await read()).map((r) => r.rate), [10, 20, 30, 40, 50, 60]);
  assert.equal(request.mock.calls[0].arguments[0], "/v1/isps?target=youtube&region=MOW&net=mobile&days=2&to=2025-11-03");
  assert.ok(request.mock.calls.slice(1).every(({ arguments: [url] }) => url.includes("region=MOW&net=mobile&asn=") && url.endsWith("days=90")));
  await read();
  assert.equal(request.mock.callCount(), 7);
  scope.histories.delete(1);
  request.mock.mockImplementation(async () => Response.json({ target: "youtube", region: "SPE", asn: 1, days: [] }));
  assert.equal(await read(), null);
});

test("an older 90-day comparison accepts only exact Detour dates, source scope and ASNs", async (t) => {
  const dates = previousPeriod(historyWindow({ period: "90" }).dates);
  const filter = { target: "youtube", region: "TA", net: "mobile", asns: [12389, 8359] };
  const range = { target: filter.target, region: filter.region, from: dates[0], to: dates.at(-1) };
  const request = t.mock.method(globalThis, "fetch", async (url) => {
    const asn = Number(new URL(url, "https://example.com").searchParams.get("asn"));
    return Response.json(asn ? { ...range, asn, days: [{ day: range.to, probes: 50, blocked: 0.5 }] }
      : { ...range, isps: [{ asn: 12389, sample_days: 1, probes: 50, blocked: 0.5 }] });
  });
  const read = () => detourRanking("", filter, dates, () => true);
  assert.deepEqual(await read(), [{ asn: 12389, days: 1, total: 50, share: 0.5 }]);
  const selected = await detourPeriod("", filter, dates);
  assert.deepEqual(selected.map((s) => s.asn), filter.asns);
  assert.ok(request.mock.calls.every(({ arguments: [url] }) =>
    url.includes("target=youtube&region=TA&net=mobile") && url.endsWith(`days=90&to=${range.to}`)));
  range.from = dates[1];
  assert.equal(await read(), null);
  assert.equal(await detourPeriod("", filter, dates), null);
});
