// Builds site/public/data/external.json: what other open sources say about each target.
//   - OONI: Web Connectivity by ISP (ASN), 7-day summary and two 90-day windows under data/history/.
//     OONI data is CC BY-NC-SA 4.0 (https://github.com/ooni/license), shown as a separate, attributed layer.
//   - The RKN register as exported by antifilter.download (domains.lst), and antifilter's community list of
//     domains that need a bypass without being in the register (or are geo-blocked by the service itself).
//   - The hand-curated event timeline in spec/events.json.
// Run: node site/tools/fetch-external.mjs   (Node 20+; the GitHub Pages workflow runs it daily.)
// Each source is optional: if one is down, the others are still written and that part keeps "error".
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { groupHistory, ooniDates, providerNames } from "./ooni-history.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const out = join(root, "site", "public", "data", "external.json");
const UA = "detour-map-external/0.1 (+https://github.com/ParmesanY/Detour-Map)";
const OONI_DAYS = 7;

const { targets } = JSON.parse(await readFile(join(root, "spec", "targets.json"), "utf8"));
const { events } = JSON.parse(await readFile(join(root, "spec", "events.json"), "utf8"));
const withHost = targets.filter((t) => t.host && (t.kind ?? "site") !== "control");

const day = (d) => d.toISOString().slice(0, 10);
const until = new Date();
const since = new Date(until.getTime() - OONI_DAYS * 86400_000);
const dates = ooniDates(until);

async function get(url, timeoutMs = 60_000) {
  const request = () => fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(timeoutMs) });
  let res = await request();
  if (res.status === 429) {
    const retry = res.headers.get("Retry-After");
    const ms = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
    await res.body?.cancel();
    await delay(Number.isFinite(ms) ? Math.max(ms, 1500) : 60_000);
    res = await request();
  }
  if (!res.ok) throw Object.assign(new Error(`${url}: HTTP ${res.status}`), { status: res.status });
  return res;
}

// ---- OONI ----

async function ooniRows(domain, since, until) {
  const q = new URLSearchParams({
    probe_cc: "RU",
    test_name: "web_connectivity",
    domain,
    since,
    until,
    axis_x: "measurement_start_day",
    axis_y: "probe_asn",
    time_grain: "day",
  });
  for (let attempt = 0; ; attempt++) {
    await delay(attempt ? 15_000 : 1500);
    try {
      const body = await (await get(`https://api.ooni.io/api/v1/aggregation?${q}`, 90_000)).json();
      if (!Array.isArray(body.result)) throw new Error("Missing OONI results");
      return body.result;
    } catch (e) {
      // OONI also returns 400 when large historical queries time out. Split on a UTC boundary.
      const span = (Date.parse(until) - Date.parse(since)) / 86400_000;
      if (e.status === 400 && span > 21) {
        const mid = day(new Date(Date.parse(since) + Math.floor(span / 2) * 86400_000));
        return (await ooniRows(domain, since, mid)).concat(await ooniRows(domain, mid, until));
      }
      if (attempt || (e.status && e.status !== 400 && e.status < 500)) throw e;
      console.warn("Retrying OONI", domain, e.message);
    }
  }
}

async function ooniFor(domain, saved) {
  const previous = saved?.domain === domain ? saved : null;
  const recent = await ooniRows(domain, previous ? dates.since : dates.history_since, dates.history_until);
  return { domain, ...groupHistory(recent, dates, previous) };
}

async function asnNames(asns) {
  if (!asns.length) return {};
  try {
    const text = await (await get("https://ftp.ripe.net/ripe/asnames/asn.txt")).text();
    return providerNames(text, new Set(asns));
  } catch (e) {
    console.warn("RIPE names unavailable", e.message);
    return {};
  }
}

async function ooni() {
  const result = { source: "OONI Explorer / API", url: "https://explorer.ooni.org/", license: "CC BY-NC-SA 4.0", ...dates, targets: {} };
  const snapshot = process.env.OONI_SNAPSHOT;
  const saved = snapshot && JSON.parse(await readFile(join(snapshot, "external.json"), "utf8")).ooni;
  const extend = saved?.history_since === dates.history_since && saved.until === dates.until && !saved.previous_since;
  const reusable = saved?.previous_since <= dates.previous_since && saved.until > dates.since && saved.until <= dates.until;
  const dir = join(dirname(out), "history");
  await mkdir(dir, { recursive: true });
  for (const t of withHost) {
    try {
      const previous = reusable || extend ? saved.targets[t.id] : null;
      if (previous?.history_asns?.length) {
        previous.providers = JSON.parse(await readFile(join(snapshot, "history", `${t.id}.json`), "utf8"));
      }
      // OONI's test lists mostly use the bare domain; try what we probe first, then the other form.
      const bare = t.host.replace(/^www\./, "");
      let r = extend ? previous : await ooniFor(t.host, previous);
      if (!extend && r.measurements === 0) {
        const other = await ooniFor(bare === t.host ? `www.${bare}` : bare, previous);
        if (other.measurements || other.days.length > r.days.length) r = other;
      }
      const { providers = {}, ...summary } = r;
      // Keep dormant networks in the rolling archive, out of the 90-day picker.
      const history_asns = Object.keys(providers).filter((asn) => providers[asn].some((d) => d.day >= dates.history_since)).map(Number);
      if (history_asns.length) {
        // Backfill only the chosen domain, and only if there are networks to compare.
        if (!reusable || !previous?.providers || previous.domain !== r.domain) {
          const older = await ooniRows(r.domain, dates.previous_since, dates.history_since);
          const archive = groupHistory(older, dates).providers;
          for (const [asn, rows] of Object.entries(archive)) providers[asn] = rows.concat(providers[asn] ?? []);
        }
        await writeFile(join(dir, `${t.id}.json`), JSON.stringify(providers));
      }
      result.targets[t.id] = { ...summary, history_asns };
    } catch (e) {
      console.warn("OONI unavailable", t.id, e.message);
      result.targets[t.id] = { error: String(e.message ?? e) };
      if (e.status === 429) break;
    }
  }
  result.asn_names = await asnNames(Object.values(result.targets).flatMap((t) => [
    ...(t.asns ?? []).map((a) => a.asn), ...(t.history_asns ?? []),
  ]));
  return result;
}

// ---- IODA: connectivity outages by region ----

const IODA = "https://api.ioda.inetintel.cc.gatech.edu/v2";

/**
 * Hours with an outage per region over the last 7 days. IODA (Georgia Tech) watches BGP, active probing and
 * a network telescope per region; overlapping events of different sources are merged before summing.
 * Its regions carry Natural Earth's id, which ne-region-codes.json turns into our region codes.
 */
async function ioda() {
  const { codes } = JSON.parse(await readFile(join(root, "site", "tools", "ne-region-codes.json"), "utf8"));
  const to = Math.floor(until.getTime() / 1000);
  const from = to - OONI_DAYS * 86400;
  const entities = (await (await get(`${IODA}/entities/query?entityType=region&relatedTo=country/RU&limit=500`)).json()).data ?? [];
  const regionOf = new Map(entities.filter((e) => codes[e.attrs?.ne_region_id]).map((e) => [`region/${e.code}`, codes[e.attrs.ne_region_id]]));
  const events = (await (await get(`${IODA}/outages/events?from=${from}&until=${to}&entityType=region&relatedTo=country/RU&limit=5000&format=codf`)).json()).data ?? [];

  const spans = new Map();
  for (const e of events) {
    const region = regionOf.get(e.location);
    if (!region) continue;
    const start = Math.max(from, e.start);
    const end = Math.min(to, e.start + (e.duration ?? 0));
    if (end <= start) continue;
    const list = spans.get(region) ?? { intervals: [], sources: new Set(), events: 0 };
    list.intervals.push([start, end]);
    list.sources.add(e.datasource);
    list.events++;
    spans.set(region, list);
  }
  const regions = {};
  for (const [region, { intervals, sources, events: n }] of spans) {
    intervals.sort((a, b) => a[0] - b[0]);
    let total = 0;
    let [cs, ce] = intervals[0];
    for (const [s, e] of intervals.slice(1)) {
      if (s <= ce) ce = Math.max(ce, e);
      else {
        total += ce - cs;
        [cs, ce] = [s, e];
      }
    }
    total += ce - cs;
    regions[region] = { hours: Math.round((total / 3600) * 10) / 10, events: n, sources: [...sources].sort() };
  }
  return {
    source: "IODA, Georgia Tech Internet Intelligence Lab",
    url: "https://ioda.inetintel.cc.gatech.edu/country/RU",
    since: day(new Date(from * 1000)),
    until: day(until),
    regions,
  };
}

// ---- Cloudflare Radar: verified outages and traffic anomalies ----

/**
 * Needs CLOUDFLARE_RADAR_TOKEN (an API token with Account → Radar → Read; a GitHub Actions secret).
 * Radar data is CC BY-NC 4.0. Fields are read defensively: whatever Radar leaves out stays out.
 */
async function radar() {
  const token = process.env.CLOUDFLARE_RADAR_TOKEN;
  if (!token) return { error: "no CLOUDFLARE_RADAR_TOKEN" };
  const call = async (path) => {
    const res = await fetch(`https://api.cloudflare.com/client/v4/radar/${path}`, {
      headers: { Authorization: `Bearer ${token}`, "User-Agent": UA },
      signal: AbortSignal.timeout(60_000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.success === false) {
      throw new Error(`${path.split("?")[0]}: HTTP ${res.status} ${JSON.stringify(body.errors ?? "").slice(0, 200)}`);
    }
    return body.result ?? {};
  };
  const asnInfo = (a) => ({ asn: Number(a?.asn), name: a?.name ?? "" });
  const result = {
    source: "Cloudflare Radar",
    url: "https://radar.cloudflare.com/ru",
    license: "CC BY-NC 4.0",
    since: day(since),
    until: day(until),
  };
  try {
    const r = await call("annotations/outages?location=RU&dateRange=28d&limit=50&format=json");
    result.outages = (r.annotations ?? []).map((a) => ({
      start: a.startDate ?? null,
      end: a.endDate ?? null,
      scope: a.scope ?? "",
      description: a.description ?? "",
      cause: a.outage?.outageCause ?? "",
      type: a.outage?.outageType ?? "",
      asns: (a.asnsDetails ?? []).map(asnInfo),
      link: a.linkedUrl ?? "",
    }));
  } catch (e) {
    result.outages_error = String(e.message ?? e);
  }
  try {
    const r = await call("traffic_anomalies?location=RU&dateRange=28d&limit=50&format=json");
    result.anomalies = (r.trafficAnomalies ?? []).map((a) => ({
      start: a.startDate ?? null,
      end: a.endDate ?? null,
      type: a.type ?? "",
      status: a.status ?? "",
      asn: a.asnDetails ? asnInfo(a.asnDetails) : null,
      region: a.locationDetails?.name ?? a.locationDetails?.code ?? "",
    }));
  } catch (e) {
    result.anomalies_error = String(e.message ?? e);
  }
  if (result.outages_error && result.anomalies_error) throw new Error(`${result.outages_error}; ${result.anomalies_error}`);
  return result;
}

// ---- RKN register (antifilter) ----

async function lines(url) {
  const text = await (await get(url, 180_000)).text();
  const set = new Set();
  for (const raw of text.split("\n")) {
    const s = raw.trim().replace(/^"+|"+$/g, "").replace(/^\*\./, "").toLowerCase();
    if (s && !s.startsWith("#")) set.add(s);
  }
  return set;
}

/** The domain itself or the closest listed parent ("redirector.googlevideo.com" → "googlevideo.com"). */
function match(set, host) {
  const parts = host.toLowerCase().split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    const d = parts.slice(i).join(".");
    if (set.has(d)) return d;
  }
  return null;
}

async function rkn() {
  const result = {
    source: "antifilter.download (выгрузка реестра Роскомнадзора)",
    url: "https://antifilter.download/",
    community_url: "https://community.antifilter.download/",
    updated: day(new Date()),
    targets: {},
  };
  const [register, community] = await Promise.all([
    lines("https://antifilter.download/list/domains.lst"),
    lines("https://community.antifilter.download/list/domains.lst"),
  ]);
  if (register.size < 10_000) throw new Error(`register list looks truncated: ${register.size} domains`);
  result.size = register.size;
  for (const t of withHost) {
    result.targets[t.id] = { register: match(register, t.host), community: match(community, t.host) };
  }
  return result;
}

// ---- write ----

const settle = async (fn) => {
  try {
    return await fn();
  } catch (e) {
    return { error: String(e.message ?? e) };
  }
};

const data = { generated: new Date().toISOString(), ooni: await settle(ooni), rkn: await settle(rkn), ioda: await settle(ioda), radar: await settle(radar), events };
await mkdir(dirname(out), { recursive: true });
await writeFile(out, JSON.stringify(data));
const ok = (x) => (x.error ? `error: ${x.error}` : "ok");
console.log(`external.json: ooni ${ok(data.ooni)}, rkn ${ok(data.rkn)}, ioda ${ok(data.ioda)}, radar ${ok(data.radar)}, ${events.length} events`);
