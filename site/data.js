import { sourceLines } from "./comparison.js";
import { historyParams, matchesHistory, parseAsn } from "./public/history.js";

// Keep the timeout active while reading the body, even if the server sent its headers immediately.
export async function fetchJson(url, timeout, cache = "default") {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, { signal: controller.signal, cache });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

const rows = { summary: "targets", map: "regions", isps: "isps", "transport-isps": "isps", history: "days" };
const pending = new Map();

export function api(base, path, params) {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== null && v !== ""));
  const url = `${base}/v1/${path}?${q}`;
  // A second selection can arrive before the first network's history finishes.
  if (!pending.has(url)) {
    pending.set(url, fetchJson(url, 4500)
      .then((data) => Array.isArray(data?.[rows[path]]) ? data : null)
      .catch(() => null)
      .finally(() => pending.delete(url)));
  }
  return pending.get(url);
}

// Prefer one exact aggregate. Older collectors ignore "to", so only use their
// daily series for windows fully covered by the published provider list.
export async function detourRanking(base, scope, dates, current) {
  const { target, region, net, historyIsps, histories, isps } = scope;
  const from = dates[0], to = dates[dates.length - 1];
  const matches = (data) => data?.target === target && (data.region ?? null) === region;
  const covered = matches(historyIsps) && historyIsps.from <= from && historyIsps.to >= to;
  const asns = covered ? historyIsps.isps.map((i) => parseAsn(i.asn)).filter(Boolean) : [];
  if (covered && !asns.length) return [];
  const pending = asns.filter((asn) => !histories.has(asn));
  const today = new Date().toISOString().slice(0, 10);
  if (to === today || !covered || pending.length) {
    const exact = (data) => matches(data) && data.from === from && data.to === to;
    const data = [isps, historyIsps].find(exact) ?? await api(base, "isps", {
      target, region, net, days: dates.length, to: to === today ? null : to,
    });
    if (exact(data)) {
      if (data.isps.some((i) => i.sample_days > dates.length)) return null;
      return data.isps.map((i) => ({ asn: i.asn, days: i.sample_days, total: i.probes, share: i.blocked }));
    }
    if (to === today || !covered) return null;
  }
  async function load() {
    while (pending.length && current()) {
      const filter = historyParams({ target, region, net, asn: pending.pop() });
      const data = await api(base, "history", filter);
      if (!matchesHistory(data, filter)) {
        pending.length = 0;
        return;
      }
      histories.set(filter.asn, data);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, load));
  if (asns.some((asn) => !histories.has(asn))) return null;
  return sourceLines(asns.map((asn) => histories.get(asn)), "detour", new Set(dates));
}

// For up to four selected networks we need daily rows to intersect shared days.
export async function detourPeriod(base, scope, dates) {
  const to = dates.at(-1);
  const series = await Promise.all(scope.asns.map(async (asn) => {
    const filter = { ...historyParams({ ...scope, asn }), days: dates.length, to };
    const data = await api(base, "history", filter);
    return matchesHistory(data, filter) && data.from === dates[0] && data.to === to ? data : null;
  }));
  return series.every(Boolean) ? series : null;
}
