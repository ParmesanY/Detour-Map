import { HISTORY_DAYS, parseAsn } from "./public/history.js";

export const MAX_PROVIDERS = 4;

// Both sources have the same rolling UTC window. A preset moves with today, an explicit date stays fixed.
export function historyWindow({ period, from, to }, now = Date.now()) {
  const dates = Array.from({ length: HISTORY_DAYS }, (_, i) =>
    new Date(now - (HISTORY_DAYS - 1 - i) * 86400_000).toISOString().slice(0, 10));
  const min = dates[0];
  const max = dates[HISTORY_DAYS - 1];
  const start = dates.indexOf(from);
  const end = dates.indexOf(to);
  if (period === "custom" && start >= 0 && end >= start) {
    return { period, min, max, dates: dates.slice(start, end + 1) };
  }
  const preset = ["7", "14", "30", "90"].includes(period) ? period : "30";
  return { period: preset, min, max, dates: dates.slice(-Number(preset)) };
}

export function selection(values) {
  const asns = new Set();
  for (const value of values) {
    const asn = parseAsn(value);
    if (asn) asns.add(asn);
    if (asns.size === MAX_PROVIDERS) break;
  }
  return [...asns];
}

export function toggleProvider(selected, asn) {
  if (!asn) return [];
  if (selected.includes(asn)) return selected.filter((n) => n !== asn);
  return selected.length === MAX_PROVIDERS ? selected : [...selected, asn];
}

function sourceLines(series, source, visible) {
  const detour = source === "detour";
  return series.map(({ asn, days, ooni }) => {
    const points = new Map();
    let total = 0;
    let affected = 0;
    for (const row of detour ? days : ooni) {
      if (!visible.has(row?.day) || points.has(row.day)) continue;
      const count = detour ? row.probes : row.measurements;
      const part = detour ? row.blocked * count : row.anomaly + row.confirmed;
      if (!Number.isSafeInteger(count) || count <= 0 || !Number.isFinite(part) || part < 0 || part > count) continue;
      points.set(row.day, { share: part / count, count });
      total += count;
      affected += part;
    }
    return { asn, points, total, share: total ? affected / total : null };
  });
}

// Use one method across all networks. Prefer wider coverage, then more days with data.
export function compareHistory(series, dates, preferred = "auto", commonOnly = false) {
  const visible = new Set(dates);
  const detour = sourceLines(series, "detour", visible);
  const ooni = sourceLines(series, "ooni", visible);
  const networks = (lines) => lines.filter((line) => line.points.size).length;
  const days = (lines) => lines.reduce((sum, line) => sum + line.points.size, 0);
  const ours = networks(detour);
  const theirs = networks(ooni);
  const both = ours > 0 && theirs > 0;
  const preferOoni = theirs > ours || (theirs === ours && days(ooni) > days(detour));
  const source = both && preferred !== "auto" ? preferred : preferOoni ? "ooni" : "detour";
  const lines = source === "ooni" ? ooni : detour;
  const sampled = dates.filter((day) => lines.some((line) => line.points.has(day)));
  const shared = sampled.filter((day) => lines.every((line) => line.points.has(day)));
  // Keep the source fixed and recompute weighted totals on the same dates for every network.
  return {
    source, both, hasData: sampled.length > 0, common: shared.length,
    sampled: commonOnly ? shared : sampled,
    lines: commonOnly && shared.length < sampled.length ? sourceLines(series, source, new Set(shared)) : lines,
  };
}
