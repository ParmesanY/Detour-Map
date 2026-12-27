import { HISTORY_DAYS, parseAsn } from "../public/history.js";

// OONI's upper bound is exclusive. Rankings can compare two full chart windows.
export function ooniDates(now) {
  const day = (offset) => new Date(now.getTime() + offset * 86400_000).toISOString().slice(0, 10);
  return {
    since: day(-7), until: day(0), history_since: day(1 - HISTORY_DAYS), history_until: day(1),
    previous_since: day(1 - 2 * HISTORY_DAYS),
  };
}

function addCounts(total, row) {
  total.measurements += row.measurement_count;
  total.anomaly += row.anomaly_count;
  total.confirmed += row.confirmed_count;
  total.ok += row.ok_count;
}

// The same OONI query supplies the national line and per-ASN series. Keep even small
// cells in the country totals, but apply the chart's five-measurement floor per network.
export function groupHistory(rows, dates, previous) {
  // Replace the entire recent week, even when a late correction removes a day or an ASN.
  const keep = ({ day }) => day >= dates.previous_since && day < dates.since;
  const country = new Map((previous?.days ?? []).filter((d) => keep(d) && d.day >= dates.history_since).map((d) => [d.day, d]));
  const providers = {};
  for (const [asn, days] of Object.entries(previous?.providers ?? {})) {
    const older = days.filter(keep);
    if (older.length) providers[asn] = older;
  }
  const start = previous ? dates.since : dates.previous_since;
  const week = { measurements: 0, anomaly: 0, confirmed: 0, failure: 0, ok: 0 };
  const networks = new Map();
  for (const r of rows) {
    const day = String(r.measurement_start_day).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < start || day >= dates.history_until || !(r.measurement_count > 0)) continue;
    if (day >= dates.history_since) {
      const total = country.get(day) ?? { day, measurements: 0, anomaly: 0, confirmed: 0, ok: 0 };
      addCounts(total, r);
      country.set(day, total);
    }

    const asn = parseAsn(r.probe_asn);
    if (day >= dates.since && day < dates.until) {
      addCounts(week, r);
      week.failure += r.failure_count;
      if (asn) {
        const net = networks.get(asn) ?? { asn, measurements: 0, anomaly: 0, confirmed: 0, ok: 0 };
        addCounts(net, r);
        networks.set(asn, net);
      }
    }
    if (r.measurement_count < 5 || !asn) continue;
    (providers[asn] ??= []).push({
      day, measurements: r.measurement_count, anomaly: r.anomaly_count, confirmed: r.confirmed_count,
    });
  }
  const asns = [...networks.values()].sort((a, b) => b.measurements - a.measurements).slice(0, 8);
  return { ...week, asns, days: [...country.values()].sort((a, b) => a.day.localeCompare(b.day)), providers };
}

// One RIPE download covers hundreds of networks without a separate API request per ASN.
export function providerNames(text, asns) {
  const names = {};
  for (const line of text.split("\n")) {
    const id = Number(line.slice(0, line.indexOf(" ")));
    if (!asns.has(id)) continue;
    const match = line.trim().match(/^\d+\s+([^,\s]+)(?:\s+(?:- )?(.+))?, [A-Z]{2}$/);
    if (match) names[id] = match[2] || match[1];
  }
  return names;
}
