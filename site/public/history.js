export const HISTORY_DAYS = 90;

export function parseAsn(value) {
  const match = /^(?:AS\s*)?([1-9]\d{0,9})$/i.exec(String(value).trim());
  return match && Number(match[1]) <= 4294967295 ? Number(match[1]) : null;
}

// Keep filters specific to the chart separate from the comparison table and map.
export function historyParams({ target, region, net, asn }) {
  return { target, region, net, asn, days: HISTORY_DAYS };
}

export function matchesHistory(data, { target, region, asn }) {
  return data?.target === target && (data.region ?? null) === region && (data.asn ?? null) === asn && Array.isArray(data.days);
}

export function providerList(isps, ooni, names, selected) {
  const providers = new Map();
  function add(value, org) {
    const asn = parseAsn(value);
    if (!asn || providers.has(asn)) return;
    const name = org || names?.[asn];
    providers.set(asn, name ? `${name} · AS${asn}` : `AS${asn}`);
  }
  for (const isp of isps) add(isp.asn, isp.as_org);
  for (const isp of ooni?.asns ?? []) if (isp.measurements >= 10) add(isp.asn);
  for (const asn of ooni?.history_asns ?? []) add(asn);
  add(selected);
  return providers;
}

// RIPE publishes legal names in Latin script. Accept familiar spellings in the search as well.
const aliases = [
  ["rostelecom", "ростелеком"], ["mts", "мтс"], ["megafon", "мегафон"],
  ["vimpelcom", "вымпелком билайн beeline"], ["er-telecom", "эр-телеком дом.ру dom.ru"],
  ["moscow city telephone network", "мгтс mgts"],
];

export function searchProviders(providers, query) {
  const q = query.trim().toLowerCase();
  if (!q) return [[null, "Все провайдеры"], ...providers];
  const exact = parseAsn(q);
  const matches = [];
  for (const [asn, label] of providers) {
    const name = label.toLowerCase();
    if (asn === exact) matches.unshift([asn, label]);
    else if (name.includes(q) || aliases.some(([key, words]) => name.includes(key) && words.includes(q))) {
      matches.push([asn, label]);
    }
  }
  if (exact && !matches.length) matches.push([exact, `AS${exact}`]);
  return matches;
}

// Never use a national series as a substitute for an individual network.
export function ooniSeries(ooni, { asn, region, net }, providers) {
  if (!ooni || region || net) return [];
  const days = asn ? providers?.[asn] : ooni.days;
  return (days ?? []).filter((d) => d.measurements >= 5);
}
