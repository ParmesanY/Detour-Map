// Bundle the catalog and geometry so the map starts even when the collector is unreachable.
import { TARGETS, WHITELIST_TARGET as WHITELIST } from "../collector/src/targets.ts";
import geo from "./public/regions.json";
import { API_BASE, ON_PAGES } from "./public/api.js";
import { api, fetchJson } from "./data.js";
import { historyParams, matchesHistory, ooniSeries, parseAsn, providerList, searchProviders } from "./public/history.js";

const PAGES = "https://parmesany.github.io/Detour-Map/";

const METHODS = {
  dns: "DNS-подмена",
  ip: "Блок по IP",
  sni: "DPI по имени (SNI)",
  freeze: "Заморозка 16 КБ",
  stall: "Тишина после TLS",
  throttle: "Замедление",
};
const GROUPS = { site: "Сервисы", hosting: "Хостинги (VPN-серверы)", ip: "Адреса", special: "Режим сети" };
const targets = TARGETS.filter((t) => t.kind !== "control");
targets.push({ id: WHITELIST, name: "Белые списки", kind: "special" });
const HELP_MAP = '<a data-check href="check/#how">Помочь карте</a>';
/** Upper bounds of the blocked-share classes c0..c3; c4 is the rest. */
const BINS = [0.1, 0.3, 0.6, 0.9];
const BIN_LABELS = ["<10%", "10–30", "30–60", "60–90", "90%+"];

const $ = (id) => document.getElementById(id);
const layout = document.querySelector("main");
const pct = (x) => `${Math.round(x * 100)}%`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const binOf = (share) => {
  const i = BINS.findIndex((b) => share < b);
  return i === -1 ? 4 : i;
};
const methodName = (m) => (m ? METHODS[m] ?? m : "—");

/** Outage layer (IODA): hours with an outage per region over 7 days. */
const HOUR_BINS = [1, 6, 24, 72];
const HOUR_LABELS = ["<1 ч", "1–6", "6–24", "24–72", "72 ч+"];
const SOURCE_NAMES = { bgp: "BGP", "ping-slash24": "активный пинг", "merit-nt": "телескоп", gtr: "Google" };

const state = { target: "youtube", days: "1", net: "", region: null, layer: "auto", asn: null };
const narrow = matchMedia("(max-width: 820px)");
/** What the map shows right now: the chosen layer, or outages when ours has nothing for this target. */
let mapMode = "blocks";
const regionShapes = new Map();
let regionData = new Map();

// ---- URL state ------------------------------------------------------------------------------------

function readUrl() {
  const p = new URLSearchParams(location.search);
  state.target = p.get("t") ?? state.target;
  state.days = ["1", "7", "30"].includes(p.get("days")) ? p.get("days") : "1";
  state.net = ["home", "mobile"].includes(p.get("net")) ? p.get("net") : "";
  state.region = regionShapes.has(p.get("region")) ? p.get("region") : null;
  state.asn = parseAsn(p.get("asn"));
  state.layer = ["blocks", "outages"].includes(p.get("layer")) ? p.get("layer") : "auto";
}

function writeUrl() {
  const p = new URLSearchParams();
  p.set("t", state.target);
  if (state.days !== "1") p.set("days", state.days);
  if (state.net) p.set("net", state.net);
  if (state.region) p.set("region", state.region);
  if (state.asn) p.set("asn", state.asn);
  if (state.layer !== "auto") p.set("layer", state.layer);
  history.replaceState(null, "", `?${p}`);
}

// ---- Tooltip --------------------------------------------------------------------------------------

const tip = $("tip");

function showTip(html, event) {
  tip.innerHTML = html;
  tip.hidden = false;
  const pad = 14;
  const { innerWidth: w, innerHeight: h } = window;
  const r = tip.getBoundingClientRect();
  let x = event.clientX + pad;
  let y = event.clientY + pad;
  if (x + r.width > w - 8) x = event.clientX - r.width - pad;
  if (y + r.height > h - 8) y = event.clientY - r.height - pad;
  tip.style.left = `${Math.max(8, x)}px`;
  tip.style.top = `${Math.max(8, y)}px`;
}

const hideTip = () => (tip.hidden = true);

function statRows(s) {
  const rows = [
    ["Блокировка", pct(s.blocked)],
    ["Основной способ", methodName(s.main)],
    ...(!s.day ? [["Дней с данными", s.sample_days ?? "—"]] : []),
    ["Замеры", s.probes],
  ];
  for (const [k, name] of Object.entries(METHODS)) {
    if (s.methods?.[k] > 0 && k !== s.main) rows.push([name, pct(s.methods[k])]);
  }
  return rows.map(([a, b]) => `<div class="row"><span>${esc(a)}</span><span>${esc(b)}</span></div>`).join("");
}

// ---- Controls -------------------------------------------------------------------------------------

function initControls() {
  $("targets").open = !narrow.matches;
  narrow.addEventListener("change", () => ($("targets").open = !narrow.matches));
  for (const seg of document.querySelectorAll(".seg")) {
    const name = seg.dataset.name;
    for (const b of seg.querySelectorAll("button")) {
      b.addEventListener("click", () => {
        state[name] = b.dataset.value;
        refresh();
      });
    }
  }
  $("region").addEventListener("change", (e) => selectRegion(e.target.value || null));
  $("region-clear").addEventListener("click", () => selectRegion(null));
  for (const id of ["region-rows", "map"]) {
    $(id).addEventListener("click", (e) => {
      const code = e.target.dataset.code;
      if (code) selectRegion(state.region === code ? null : code);
    });
  }
  $("retry").addEventListener("click", () => {
    shown = {};
    if (!external) externalTask = loadExternal();
    refresh();
  });
  initProviderPicker();
}

function syncControls() {
  document.querySelector('[data-value="outages"]').disabled = !external?.ioda?.regions;
  for (const a of document.querySelectorAll("a[data-check]")) a.search = location.search;
  $("region").value = state.region ?? "";
  $("current-target").textContent = targetName(state.target);
  for (const seg of document.querySelectorAll(".seg")) {
    for (const b of seg.querySelectorAll("button")) {
      // The layer switch shows what the map shows (in "auto" that may be outages), not the stored choice.
      const current = seg.dataset.name === "layer" ? mapMode : state[seg.dataset.name];
      b.setAttribute("aria-checked", String(b.dataset.value === current));
    }
  }
}

// ---- Target list ----------------------------------------------------------------------------------

function renderTargets(summary) {
  // The Pages mirror can update before the collector understands the region parameter.
  const unavailable = state.region && summary.region !== state.region;
  $("targets-hint").textContent = state.region || state.net
    ? `Доля замеров с блокировкой · ${state.region ? regionName(state.region) : "вся страна"}`
    : "Доля замеров с блокировкой. ≈ означает аномалии OONI за 7 дней.";
  if (unavailable) $("targets-hint").textContent = "Региональная сводка пока недоступна.";
  const byId = new Map(unavailable ? [] : summary.targets.map((t) => [t.target, t]));
  const rank = (t) => {
    const s = byId.get(t.id);
    if (s) return 2 + s.blocked;
    const o = ooniOf(t.id);
    return o ? 1 + o.share : 0;
  };
  const list = $("target-list");
  list.innerHTML = "";
  for (const kind of Object.keys(GROUPS)) {
    const group = targets
      .filter((t) => t.kind === kind)
      // Ours first (by share), then OONI-only (by share), then nothing; OONI never outranks our own data.
      .sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name));
    if (group.length === 0) continue;
    const h = document.createElement("li");
    h.className = "group";
    h.setAttribute("role", "presentation");
    h.textContent = GROUPS[kind];
    list.append(h);
    for (const t of group) {
      const s = byId.get(t.id);
      const li = document.createElement("li");
      li.setAttribute("role", "option");
      li.dataset.id = t.id;
      const o = s ? null : ooniOf(t.id);
      li.innerHTML = s
        ? `<span class="name">${esc(t.name)}</span><span class="meter"><i data-w="${Math.round(s.blocked * 100)}"></i></span><span class="val">${pct(s.blocked)}</span>`
        : o
          ? `<span class="name">${esc(t.name)}</span><span class="meter ooni"><i data-w="${Math.round(o.share * 100)}"></i></span><span class="val ooni">≈${pct(o.share)}</span>`
          : `<span class="name">${esc(t.name)}</span><span></span><span class="val nodata-dash">—</span>`;
      li.title = s
        ? `${t.name} · с блокировкой ${pct(s.blocked)} · замеров ${num(s.probes)}`
        : o
          ? `${t.name} · OONI за 7 дней · аномалии в ${pct(o.share)} из ${num(o.measurements)} замеров`
          : `${t.name} · нет данных`;
      const pick = () => {
        state.target = t.id;
        if (narrow.matches) {
          $("targets").open = false;
          $("targets").querySelector("summary").focus();
        }
        refresh();
      };
      li.addEventListener("click", pick);
      li.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          pick();
        } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
          e.preventDefault();
          const options = [...list.querySelectorAll("[role=option]")];
          const i = options.indexOf(li);
          const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: options.length - 1 };
          options[next[e.key]]?.focus();
        }
      });
      list.append(li);
    }
  }
}

// Meter widths go through data-w: the CSP blocks style="" in markup, but not styles set from script.
function applyMeters() {
  for (const i of document.querySelectorAll(".meter > i[data-w]")) {
    i.style.width = `${i.dataset.w}%`;
    delete i.dataset.w;
  }
}

// ---- Map ------------------------------------------------------------------------------------------

function initMap() {
  const svg = $("map");
  svg.setAttribute("viewBox", `0 0 ${geo.width} ${geo.height}`);
  const ns = "http://www.w3.org/2000/svg";
  for (const r of geo.regions) {
    $("region").add(new Option(r.name, r.code));
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", r.d);
    p.dataset.code = r.code;
    p.classList.add("nodata");
    svg.append(p);
    regionShapes.set(r.code, { ...r, el: p });
  }
  svg.addEventListener("pointermove", (e) => {
    const code = e.target.dataset?.code;
    if (!code) return hideTip();
    const shape = regionShapes.get(code);
    if (mapMode === "outages") {
      const o = external?.ioda?.regions?.[code];
      const rows = o
        ? `<div class="row"><span>Сбои связи</span><span>${hours(o.hours)}</span></div>
           <div class="row"><span>События</span><span>${o.events}</span></div>
           <div class="row"><span>Заметили</span><span>${esc(o.sources.map((s) => SOURCE_NAMES[s] ?? s).join(", "))}</span></div>`
        : '<div class="row"><span>Сбоев не замечено</span><span></span></div>';
      return showTip(`<b>${esc(shape.name)}</b>${rows}`, e);
    }
    const s = regionData.get(code);
    showTip(`<b>${esc(shape.name)}</b>${s ? statRows(s) : '<div class="row"><span>Нет данных</span><span></span></div>'}`, e);
  });
  svg.addEventListener("pointerleave", hideTip);
}

const hours = (h) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} мин` : `${h.toLocaleString("ru-RU")} ч`) + " за 7 дней";

function renderLegend(mode) {
  const labels = mode === "outages" ? HOUR_LABELS : BIN_LABELS;
  const legend = $("legend");
  legend.innerHTML =
    labels.map((l, i) => `<span class="sw${i === 4 ? " last" : ""}"><i class="lg c${i}"></i>${l}</span>`).join("") +
    (mode === "outages" ? `<span class="sw nd zero"><i></i>нет сбоев</span>` : `<span class="sw nd"><i></i>нет данных</span>`);
  // Legend swatches take the map's class colours.
  legend.querySelectorAll("i.lg").forEach((i, n) => (i.style.background = `var(--c${n})`));
}

function hourBin(h) {
  const i = HOUR_BINS.findIndex((b) => h < b);
  return i === -1 ? 4 : i;
}

/** The IODA layer: every region has a value (no outage is a value too). */
function renderOutages(auto) {
  const regions = external.ioda.regions;
  for (const [code, shape] of regionShapes) {
    const o = regions[code];
    shape.el.setAttribute("class", o ? `c${hourBin(o.hours)}` : "zero");
  }
  renderLegend("outages");
  const name = targetName(state.target);
  const why = auto
    ? `Нет данных Detour по ${esc(name)}. ${HELP_MAP} · `
    : "";
  $("map-note").innerHTML =
    `${why}${link(external.ioda.url, "IODA")} отслеживает доступность сети в регионе в целом. Отключения мобильного интернета видны не всегда.` +
    radarNote();
  $("map-note").hidden = false;
  $("target-name").textContent = "Сбои связи";
  $("map-sub").textContent = `IODA · ${fmtDate(external.ioda.since)} — ${fmtDate(external.ioda.until)}`;

  $("region-head").innerHTML = `<tr><th>Регион</th><th class="num">События</th><th class="num">Сбои</th><th>Кто заметил</th></tr>`;
  const rows = Object.entries(regions).sort((a, b) => b[1].hours - a[1].hours);
  $("region-rows").innerHTML = rows.length
    ? rows
        .map(([code, o]) => `<tr><td>${regionButton(code)}</td><td class="num">${o.events}</td><td class="num">${esc(hours(o.hours))}</td><td class="method">${esc(o.sources.map((s) => SOURCE_NAMES[s] ?? s).join(", "))}</td></tr>`)
        .join("")
    : `<tr class="empty"><td colspan="4">За неделю сбоев не замечено</td></tr>`;
}

function regionName(code) {
  return regionShapes.get(code)?.name ?? code;
}

function regionButton(code) {
  if (!regionShapes.has(code)) return esc(code || "—");
  return `<button class="link" data-code="${esc(code)}">${esc(regionName(code))}</button>`;
}

function renderMap(map) {
  for (const [code, shape] of regionShapes) {
    const s = regionData.get(code);
    shape.el.setAttribute("class", s ? `c${binOf(s.blocked)}` : "nodata");
  }
  $("map-note").hidden = map.regions.length > 0;
  renderLegend("blocks");
  if (map.regions.length === 0) {
    // Say what other sources know instead of just "no data".
    const o = ooniOf(state.target);
    $("map-note").innerHTML =
      "Для публикации нужны замеры с трёх разных IP-адресов за одни сутки в одной сети региона. " +
      (o
        ? `За неделю OONI зафиксировала аномалии в <b>${pct(o.share)}</b> из ${num(o.measurements)} замеров по стране. `
        : "") +
      HELP_MAP;
  }

  $("region-head").innerHTML = `<tr><th>Регион</th><th class="num">Замеры</th><th class="num">Блокировка</th><th>Основной способ</th></tr>`;
  const rows = [...map.regions].sort((a, b) => b.blocked - a.blocked || b.probes - a.probes);
  $("region-rows").innerHTML = rows.length
    ? rows
        .map((r) => `<tr><td>${regionButton(r.region)}</td><td class="num">${r.probes}</td><td class="num">${pct(r.blocked)}</td><td class="method">${esc(methodName(r.main))}</td></tr>`)
        .join("")
    : `<tr class="empty"><td colspan="4">Нет доступных замеров по регионам</td></tr>`;
}

function selectRegion(code) {
  state.region = code;
  refresh();
}

function renderRegion(country) {
  const code = state.region;
  for (const [c, shape] of regionShapes) shape.el.classList.toggle("active", c === code);
  $("map").classList.toggle("dim", Boolean(code));
  const marker = $("region-marker");
  marker.hidden = !code;
  if (code) {
    const { cx, cy } = regionShapes.get(code);
    const { width, height } = $("map").viewBox.baseVal;
    marker.style.left = `${(cx / width) * 100}%`;
    marker.style.top = `${(cy / height) * 100}%`;
  }
  for (const b of $("region-rows").querySelectorAll("button")) {
    b.setAttribute("aria-pressed", String(b.dataset.code === code));
  }
  $("region-bar").hidden = !code && (mapMode === "outages" || !country);
  if ($("region-bar").hidden) return;
  $("region-name").textContent = code ? regionName(code) : "Вся страна";
  $("region-clear").hidden = !code;
  const stats = $("region-stats");
  const stat = (name, value) => `<span><span class="label">${name}</span><b>${esc(value)}</b></span>`;
  if (mapMode === "outages") {
    const o = external.ioda.regions[code];
    stats.innerHTML = o
      ? stat("Сбои связи", hours(o.hours)) + stat("События", o.events) + stat("Кто заметил", o.sources.map((s) => SOURCE_NAMES[s] ?? s).join(", "))
      : "<span>За 7 дней IODA не зафиксировала сбоев</span>";
    return;
  }
  const s = code ? regionData.get(code) : country;
  stats.innerHTML =
    (s ? stat(state.target === WHITELIST ? "Белые списки" : "С блокировкой", pct(s.blocked)) : "<span>Нет данных по региону</span>") +
    (code && country ? stat("По стране", pct(country.blocked)) : "") +
    (s ? stat("Замеры", num(s.probes)) : "") +
    (s?.sample_days && state.days !== "1" ? stat("Дней с данными", `${s.sample_days} из ${state.days}`) : "") +
    (s?.main ? stat("Основной способ", methodName(s.main)) : "");
}

// ---- ISPs -----------------------------------------------------------------------------------------

function ispButton(asn, name) {
  const id = parseAsn(asn);
  if (!id) return esc(name || "—");
  return `<button class="link" data-asn="${id}" aria-controls="provider-history" title="История за 30 дней">${esc(name || "Сеть")}<span class="asn">AS${id}</span></button>`;
}

function renderIsps(data) {
  $("isp-rows").innerHTML = data.isps.length
    ? data.isps
        .map(
          (i) => `<tr>
            <td>${ispButton(i.asn, i.as_org)}</td>
            <td class="num">${i.probes}</td>
            <td><span class="bar"><span class="meter"><i data-w="${Math.round(i.blocked * 100)}"></i></span>${pct(i.blocked)}</span></td>
            <td class="method">${esc(methodName(i.main))}</td>
          </tr>`,
        )
        .join("")
    : `<tr class="empty"><td colspan="4">Нет доступных замеров Detour за выбранный период</td></tr>`;
  // OONI knows ISPs but not regions: its rows only for the whole country, under their own heading.
  const o = ooniOf(state.target);
  if (o && o.raw.asns?.length) {
    $("isp-rows").innerHTML +=
      `<tr class="src-head"><td colspan="4">OONI, 7 дней: замеры и доля аномалий</td></tr>` +
      o.raw.asns
        .filter((a) => a.measurements >= 10)
        .map((a) => {
          const sh = (a.anomaly + a.confirmed) / a.measurements;
          return `<tr>
            <td>${ispButton(a.asn, asnName(a.asn))}</td>
            <td class="num">${num(a.measurements)}</td>
            <td><span class="bar"><span class="meter ooni"><i data-w="${Math.round(sh * 100)}"></i></span>≈${pct(sh)}</span></td>
            <td class="method muted">аномалии OONI</td>
          </tr>`;
        })
        .join("");
  }
}

// ---- History --------------------------------------------------------------------------------------

let providers = new Map();

function providerOptions() {
  const matches = searchProviders(providers, $("isp-search").value);
  $("isp-options").innerHTML = matches.map(([asn, label]) =>
    `<button data-asn="${asn ?? ""}" aria-pressed="${asn === state.asn}">${esc(label)}</button>`
  ).join("") || '<p class="muted">Нет совпадений. Введите название или номер сети.</p>';
}

function syncProvider() {
  const label = providers.get(state.asn) ?? (state.asn ? `AS${state.asn}` : "Все провайдеры");
  $("history-provider").textContent = label.length > 64 ? `${label.slice(0, 45)}… · AS${state.asn}` : label;
  $("history-provider").title = label;
  $("history-provider").setAttribute("aria-label", `Провайдер для истории · ${label}`);
  $("isp-clear").hidden = !state.asn;
  for (const button of $("isp-rows").querySelectorAll("[data-asn]")) {
    button.setAttribute("aria-pressed", String(Number(button.dataset.asn) === state.asn));
  }
  if ($("isp-picker").open) providerOptions();
}

function initProviderPicker() {
  const picker = $("isp-picker");
  const search = $("isp-search");
  function close() {
    picker.open = false;
    $("history-provider").focus({ preventScroll: true });
  }
  function select(asn) {
    close();
    if (asn !== state.asn) {
      state.asn = asn;
      syncProvider();
      refresh();
    }
    $("provider-history").scrollIntoView({ block: "nearest" });
  }
  picker.addEventListener("toggle", () => {
    if (!picker.open) {
      search.value = "";
      return;
    }
    providerOptions();
    search.focus();
  });
  search.addEventListener("input", providerOptions);
  picker.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
    if (e.target.matches("button") && ["ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      if (e.key === "ArrowUp") (e.target.previousElementSibling ?? search).focus();
      else e.target.nextElementSibling?.focus();
    }
    if (e.target !== search) return;
    const first = $("isp-options").querySelector("button");
    if (e.key === "Enter") {
      e.preventDefault(); // Focus returns to the summary, where Enter would reopen the picker.
      first?.click();
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      first?.focus();
    }
  });
  for (const id of ["isp-options", "isp-rows"]) {
    $(id).addEventListener("click", (e) => {
      const button = e.target.closest("button[data-asn]");
      if (!button) return;
      const asn = parseAsn(button.dataset.asn);
      select(id === "isp-rows" && state.asn === asn ? null : asn);
    });
  }
  $("isp-clear").addEventListener("click", () => select(null));
  $("history-retry").addEventListener("click", refresh);
}

let historyFile;

async function loadNetworks(target, asn) {
  if (historyFile?.target === target && historyFile.data[asn]) return historyFile.data;
  const url = new URL(`history/${encodeURIComponent(target)}.json`, externalUrl);
  const data = await fetchJson(url, 10000);
  if (!Array.isArray(data?.[asn])) return null;
  historyFile = { target, data };
  return data;
}

const ooniShare = (d) => (d.anomaly + d.confirmed) / d.measurements;
let redrawHistory;
if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => redrawHistory?.()).observe($("history"));

function renderHistory(data) {
  const svg = $("history");
  const today = new Date();
  const days = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i));
    days.push(d.toISOString().slice(0, 10));
  }
  const byDay = new Map(data.days.map((d) => [d.day, d]));
  const ooniByDay = new Map(data.ooni.map((d) => [d.day, d]));
  const sampled = days.filter((day) => byDay.has(day) || ooniByDay.has(day));
  const label = state.target === WHITELIST ? "белые списки" : "блокировки";
  $("history-error").hidden = !data.error;
  $("history-table").hidden = !sampled.length;
  svg.toggleAttribute("hidden", !sampled.length);
  const legend = [];
  const ours = days.map((day) => byDay.get(day)).filter(Boolean);
  const theirs = days.map((day) => ooniByDay.get(day)).filter(Boolean);
  if (ours.length) {
    const n = ours.reduce((sum, d) => sum + d.probes, 0);
    const rate = ours.reduce((sum, d) => sum + d.probes * d.blocked, 0) / n;
    legend.push(`<span><i></i>Detour · ${label} <b>${pct(rate)}</b> · замеров ${num(n)}</span>`);
  }
  if (theirs.length) {
    const n = theirs.reduce((sum, d) => sum + d.measurements, 0);
    const rate = theirs.reduce((sum, d) => sum + d.anomaly + d.confirmed, 0) / n;
    legend.push(`<span><i class="line"></i>OONI · аномалии и блокировки <b>${pct(rate)}</b> · замеров ${num(n)}</span>`);
  }
  $("history-legend").innerHTML = legend.join("");
  const notes = [];
  if (sampled.length) notes.push(`Дней с данными · ${sampled.length} из 30.`);
  else if (data.loading) notes.push("Загружаем историю…");
  else if (!data.error) notes.push(`За 30 дней нет доступных замеров${state.asn ? " для этой сети" : ""}.`);
  if (theirs.length) {
    const confirmed = theirs.reduce((sum, d) => sum + d.confirmed, 0);
    notes.push(`Подтверждённых блокировок OONI · ${num(confirmed)}. Линия учитывает дни с 5 и более замерами. Аномалия сама по себе не доказывает блокировку.`);
  } else if (data.ooniUnavailable) {
    notes.push("Данные OONI временно недоступны.");
  } else if (!sampled.length && (state.region || state.net)) {
    notes.push("Для данных OONI выберите всю страну и любое подключение.");
  }
  $("history-note").textContent = notes.join(" ");
  $("detour-heading").textContent = `Detour · ${label}`;
  $("history-rows").innerHTML = sampled.reverse().map((day) => {
    const d = byDay.get(day);
    const o = ooniByDay.get(day);
    return `<tr><td>${fmtDate(day)}</td>
      <td>${d ? `${pct(d.blocked)} из ${num(d.probes)}${d.main ? ` · ${esc(methodName(d.main))}` : ""}` : "—"}</td>
      <td>${o ? `${pct(ooniShare(o))} из ${num(o.measurements)}${o.confirmed ? ` · подтверждено ${num(o.confirmed)}` : ""}` : "—"}</td></tr>`;
  }).join("");
  if (!sampled.length) {
    redrawHistory = null;
    svg.replaceChildren();
    return;
  }
  redrawHistory = () => drawHistory(svg, days, byDay, ooniByDay);
  redrawHistory();
}

function drawHistory(svg, days, byDay, ooniByDay) {
  const W = Math.max(260, svg.clientWidth);
  const H = 180;
  const m = { l: 36, r: 6, t: 12, b: 24 };
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const iw = W - m.l - m.r;
  const ih = H - m.t - m.b;
  const step = iw / days.length;
  const bw = Math.max(2, step - 2);
  const y = (v) => m.t + ih * (1 - v);
  let out = "";
  for (const v of [0, 0.5, 1]) {
    out += `<line class="${v === 0 ? "baseline" : "gridline"}" x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/>`;
    out += `<text class="tick" x="${m.l - 5}" y="${y(v) + 3}" text-anchor="end">${v * 100}%</text>`;
  }
  days.forEach((day, i) => {
    const x = m.l + i * step + 1;
    const d = byDay.get(day);
    if (d || ooniByDay.has(day)) {
      out += `<rect class="hit" data-day="${day}" x="${x - 1}" y="${m.t}" width="${step}" height="${ih}"/>`;
    }
    if (d?.blocked === 0) {
      out += `<path class="bar zero" d="M${x},${y(0)}h${bw}"/>`;
    } else if (d) {
      const h = Math.max(2, ih * d.blocked);
      // Rounded data-end, square on the baseline.
      const r = Math.min(4, h / 2, bw / 2);
      const top = y(0) - h;
      out += `<path class="bar" d="M${x},${y(0)} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${y(0)} Z"/>`;
    }
    // A date every 7 days, counted from today so the last bar is always labelled.
    if ((days.length - 1 - i) % 7 === 0) {
      const last = i === days.length - 1;
      out += `<text class="tick" x="${last ? W - 1 : x + bw / 2}" y="${H - 6}" text-anchor="${last ? "end" : "middle"}">${day.slice(8, 10)}.${day.slice(5, 7)}</text>`;
    }
  });
  // The line breaks over days OONI has no data for, instead of bridging them.
  let path = "";
  let open = false;
  const dots = [];
  days.forEach((day, i) => {
    const o = ooniByDay.get(day);
    if (!o) {
      open = false;
      return;
    }
    const cx = m.l + i * step + 1 + bw / 2;
    const cy = y(ooniShare(o));
    path += `${open ? "L" : "M"}${cx.toFixed(1)},${cy.toFixed(1)} `;
    open = true;
    dots.push([cx, cy]);
  });
  if (path) {
    out += `<path class="ooni-line" d="${path}"/>`;
    // Isolated days between gaps have no line segment.
    for (const [cx, cy] of dots) out += `<circle class="ooni-dot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3"/>`;
  }
  svg.innerHTML = out;
  for (const hit of svg.querySelectorAll(".hit")) {
    const d = byDay.get(hit.dataset.day);
    const o = ooniByDay.get(hit.dataset.day);
    const ours = d ? statRows(d) : "";
    const theirs = o
      ? `<div class="row ooni"><span>OONI</span><span>${pct(ooniShare(o))} из ${num(o.measurements)}</span></div>
         <div class="row"><span>Подтверждено OONI</span><span>${num(o.confirmed)}</span></div>`
      : "";
    hit.addEventListener("pointermove", (e) => showTip(`<b>${fmtDate(hit.dataset.day)}</b>${ours}${theirs}`, e));
    hit.addEventListener("pointerleave", hideTip);
  }
}

// ---- Other sources --------------------------------------------------------------------------------

let external;
let externalUrl;
let externalTask;

/** data/external.json: rebuilt daily on the Pages mirror; the main site takes that fresh copy and falls back to its own. */
async function loadExternal() {
  const local = ON_PAGES || ["localhost", "127.0.0.1"].includes(location.hostname);
  const urls = local ? ["data/external.json"] : [`${PAGES}data/external.json`, "data/external.json"];
  for (const url of urls) {
    try {
      const data = await fetchJson(url, 6000, "no-cache");
      externalUrl = new URL(url, location.href);
      return data;
    } catch {
      // next one
    }
  }
  return null;
}

const num = (n) => n.toLocaleString("ru-RU");
const share = (part, all) => (all > 0 ? pct(part / all) : "—");
const fmtDate = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
const link = (url, text) => `<a href="${esc(url)}" rel="noopener" target="_blank">${esc(text)}</a>`;

function renderExternal() {
  const box = $("ext");
  if (!external) {
    box.innerHTML = `<p class="muted">Не удалось загрузить данные других источников.</p>`;
    return;
  }
  const id = state.target;
  const blocks = [];

  const rkn = external.rkn?.targets?.[id];
  if (rkn) {
    const reg = rkn.register
      ? `<b class="flag on">в реестре</b> ${rkn.register !== hostOf(id) ? `<span class="muted">(домен ${esc(rkn.register)})</span>` : ""}`
      : `<b class="flag">нет в реестре</b>`;
    const comm = rkn.community
      ? `<div class="ext-line muted">Есть в списке сообщества «нужен обход»: блокируется без записи в реестре или закрыт самим сервисом для России.</div>`
      : "";
    blocks.push(`<div class="ext-block"><div class="ext-head"><span class="label">Реестр Роскомнадзора</span>${link(external.rkn.url, "antifilter.download")}</div>
      <div class="ext-line">${reg}</div>${comm}</div>`);
  }

  const o = external.ooni?.targets?.[id];
  if (o && !o.error) {
    const head = `<div class="ext-head"><span class="label">OONI, ${esc(fmtDate(external.ooni.since))} — ${esc(fmtDate(external.ooni.until))}</span>${link(`https://explorer.ooni.org/chart/mat?probe_cc=RU&test_name=web_connectivity&domain=${encodeURIComponent(o.domain)}&axis_x=measurement_start_day`, "OONI Explorer")}</div>`;
    if (o.measurements === 0) {
      blocks.push(`<div class="ext-block">${head}<div class="ext-line muted">Нет замеров ${esc(o.domain)} из России за неделю.</div></div>`);
    } else {
      const rows = o.asns
        .map((a) => `<tr><td class="mono">AS${a.asn}</td><td class="num">${num(a.measurements)}</td><td class="num">${share(a.anomaly + a.confirmed, a.measurements)}</td></tr>`)
        .join("");
      blocks.push(`<div class="ext-block">${head}
        <div class="ext-line"><b>${num(o.measurements)}</b> замеров ${esc(o.domain)}: аномалия в <b>${share(o.anomaly, o.measurements)}</b>,
          подтверждённая блокировка в <b>${share(o.confirmed, o.measurements)}</b>, без проблем — ${share(o.ok, o.measurements)}</div>
        <table class="data compact"><thead><tr><th>Сеть</th><th class="num">Замеры</th><th class="num">Аномалии</th></tr></thead><tbody>${rows}</tbody></table>
        <div class="ext-line muted">«Аномалия» у OONI — признак вмешательства, но не доказательство; «подтверждённая» — найдена известная заглушка. Данные OONI: CC BY-NC-SA 4.0.</div>
      </div>`);
    }
  }

  const evs = (external.events ?? [])
    .filter((e) => e.targets.includes(id) || e.targets.length === 0)
    .sort((a, b) => b.date.localeCompare(a.date));
  if (evs.length) {
    blocks.push(`<div class="ext-block"><div class="ext-head"><span class="label">События</span></div><ul class="events">${evs
      .map((e) => `<li><span class="mono muted">${esc(fmtDate(e.date))}</span> ${esc(e.ru)} ${link(e.source, "источник")}</li>`)
      .join("")}</ul></div>`);
  }

  const radar = radarBlock();
  if (radar) blocks.push(radar);

  box.innerHTML = blocks.length ? blocks.join("") : `<p class="muted">Для этой цели других источников нет.</p>`;
}

const CAUSES = {
  GOVERNMENT_DIRECTED: "по решению властей",
  POWER_OUTAGE: "отключение электричества",
  CABLE_CUT: "обрыв кабеля",
  TECHNICAL_PROBLEMS: "технические проблемы",
  WEATHER: "погода",
  MILITARY_ACTION: "боевые действия",
  MAINTENANCE: "работы",
};
const isoDate = (s) => (s ? fmtDate(String(s).slice(0, 10)) : "…");

function radarNote() {
  const n = external?.radar?.outages?.length ?? 0;
  return n > 0 ? ` Cloudflare Radar за 4 недели подтвердил отключений: ${n} — список в «Других источниках» ниже.` : "";
}

/** Cloudflare Radar, whole country: verified outages and the ISPs whose traffic dropped. Same for every target. */
function radarBlock() {
  const r = external?.radar;
  if (!r || r.error) return null;
  const outages = (r.outages ?? []).slice(0, 8);
  const anomalies = (r.anomalies ?? []).filter((a) => a.asn?.asn).slice(0, 8);
  if (!outages.length && !anomalies.length) {
    return `<div class="ext-block"><div class="ext-head"><span class="label">Cloudflare Radar, 4 недели</span>${link(r.url, "Radar")}</div>
      <div class="ext-line muted">Отключений и аномалий трафика в России не отмечено.</div></div>`;
  }
  const outageItems = outages
    .map((o) => {
      const who = o.asns.map((a) => a.name || `AS${a.asn}`).join(", ");
      const what = [o.scope, who, CAUSES[o.cause] ?? ""].filter(Boolean).join(" · ");
      return `<li><span class="mono muted">${esc(isoDate(o.start))}</span> ${esc(what || o.description || "отключение")}${o.link ? ` ${link(o.link, "подробнее")}` : ""}</li>`;
    })
    .join("");
  const anomalyItems = anomalies
    .map((a) => `<li><span class="mono muted">${esc(isoDate(a.start))}</span> ${esc(a.asn.name || "—")} <span class="mono muted">AS${a.asn.asn}</span>${a.region ? ` · ${esc(a.region)}` : ""}</li>`)
    .join("");
  return `<div class="ext-block"><div class="ext-head"><span class="label">Cloudflare Radar, 4 недели</span>${link(r.url, "Radar")}</div>
    ${outageItems ? `<div class="ext-line">Подтверждённые отключения</div><ul class="events">${outageItems}</ul>` : ""}
    ${anomalyItems ? `<div class="ext-line">Провалы трафика у провайдеров</div><ul class="events">${anomalyItems}</ul>` : ""}
    <div class="ext-line muted">Данные Cloudflare Radar: CC BY-NC 4.0.</div></div>`;
}

/** OONI's view of a target over 7 days, or null when it has too few measurements to say anything. */
const OONI_MIN = 30;
function ooniOf(id) {
  if (state.region || state.net) return null; // OONI has neither region nor connection type.
  const o = external?.ooni?.targets?.[id];
  if (!o || o.error || !(o.measurements >= OONI_MIN)) return null;
  return { share: (o.anomaly + o.confirmed) / o.measurements, measurements: o.measurements, raw: o };
}

const asnName = (asn) => external?.ooni?.asn_names?.[asn] ?? "";

function hostOf(id) {
  return (targets.find((t) => t.id === id)?.host ?? "").replace(/^www\./, "");
}

// ---- Refresh --------------------------------------------------------------------------------------

function targetName(id) {
  return targets.find((t) => t.id === id)?.name ?? id;
}

function renderLayer(map) {
  $("target-name").textContent = targetName(state.target);
  const period = { 1: "за сутки", 7: "за 7 дней", 30: "за 30 дней" }[state.days];
  const net = { "": "", home: ", домашний интернет", mobile: ", мобильный интернет" }[state.net];
  const metric = state.target === WHITELIST ? "Доля отчётов" : "Блокировки";
  $("map-sub").textContent = `${metric} ${period}${net}`;
  const haveOutages = Boolean(external?.ioda?.regions);
  const auto = state.layer === "auto" && map.regions.length === 0 && haveOutages;
  mapMode = (state.layer === "outages" && haveOutages) || auto ? "outages" : "blocks";
  if (mapMode === "outages") {
    renderOutages(auto);
  } else {
    renderMap(map);
  }
}

// ---- VPN transports by ISP -----------------------------------------------------------------------

const TRANSPORT_NAMES = {
  "vless-reality": "VLESS REALITY", "vless-reality-xhttp": "VLESS REALITY XHTTP", "vless-tls": "VLESS TLS",
  "vless-xhttp": "VLESS XHTTP", "vless-ws": "VLESS WebSocket", "vless-grpc": "VLESS gRPC", vmess: "VMess", trojan: "Trojan",
  shadowsocks: "Shadowsocks", hysteria2: "Hysteria2", tuic: "TUIC", wireguard: "WireGuard", amneziawg: "AmneziaWG",
  warp: "WARP", other: "другие",
};

function renderTransports(data) {
  const rows = [];
  for (const isp of data?.isps ?? []) {
    isp.transports.forEach((t, i) => {
      rows.push(`<tr>
        <td>${i === 0 ? `${esc(isp.as_org || "—")}<span class="asn">AS${isp.asn}</span>` : ""}</td>
        <td>${esc(TRANSPORT_NAMES[t.transport] || t.transport)}</td>
        <td class="num">${t.checks}</td>
        <td><span class="bar"><span class="meter"><i data-w="${Math.round(t.ok * 100)}"></i></span>${pct(t.ok)}</span></td>
        <td><span class="bar"><span class="meter frozen"><i data-w="${Math.round(t.frozen * 100)}"></i></span>${pct(t.frozen)}</span></td>
      </tr>`);
    });
  }
  $("vpn-rows").innerHTML = rows.length
    ? rows.join("")
    : `<tr class="empty"><td colspan="5">Нет доступных замеров протоколов за выбранный период</td></tr>`;
}

let shown = {};
let revision = 0;

function warn(message) {
  if ($("load-message")) $("load-message").textContent = message;
  $("load-error").hidden = !message;
}

function selectTarget() {
  for (const item of $("target-list").querySelectorAll("[role=option]")) {
    const selected = item.dataset.id === state.target;
    item.setAttribute("aria-selected", String(selected));
    item.tabIndex = selected ? 0 : -1;
  }
}

async function refresh() {
  const id = ++revision;
  const { target, region, days, net, layer, asn } = state;
  const filters = { days, net };
  const historyFilter = historyParams(state);
  // The collector rebuilds aggregates every quarter hour, including at the UTC day boundary.
  const interval = Math.floor(Date.now() / (15 * 60_000));
  const sameFilters = days === shown.days && net === shown.net && interval === shown.interval;
  const sameList = sameFilters && region === shown.region;
  const sameMap = sameFilters && target === shown.target;
  const sameDetails = sameList && sameMap;
  const sameScope = target === shown.target && region === shown.region && net === shown.net && interval === shown.interval;
  const sameHistory = sameScope && asn === shown.asn && !shown.historyError;
  const offline = shown.offline && shown.interval === interval;
  const get = (path, params) => offline ? null : api(API_BASE, path, params);
  writeUrl();
  syncControls();
  hideTip();
  layout.setAttribute("aria-busy", "true");
  $("provider-history").setAttribute("aria-busy", String(!sameHistory));
  if (!sameHistory) $("history-table").open = false;
  try {
    let live, networks, ooni, perIsp;
    const collector = Promise.all([
      sameFilters ? shown.country : get("summary", filters),
      sameList ? shown.local : region ? get("summary", { ...filters, region }) : null,
      sameMap ? shown.map : get("map", { target, ...filters }),
      sameDetails ? shown.isps : get("isps", { target, region, ...filters }),
      sameHistory ? shown.history : get("history", historyFilter),
      sameFilters ? shown.vpn : get("transport-isps", filters),
      days === "30" ? null : sameScope ? shown.monthly : get("isps", { target, region, net, days: 30 }),
    ]).then((rows) => { live = rows; });

    function display(preview) {
      const [country, local, map, isps, history, vpn, monthly] = live ?? [];
      const unavailable = live?.every((result) => !result);
      const partial = !country || !map || !isps || !vpn || (region && !local) || (days !== "30" && !monthly);
      if (!sameList) renderTargets(local ?? country ?? { targets: [] });
      selectTarget();
      if (!sameMap) regionData = new Map((map?.regions ?? []).map((r) => [r.region, r]));
      if (!sameMap || layer !== shown.layer || (mapMode === "blocks" && !regionData.size)) renderLayer(map ?? { regions: [] });
      renderRegion(country?.targets.find((t) => t.target === target));
      if (!sameDetails) {
        const scope = `${targetName(target)} · ${region ? regionName(region) : "вся страна"}`;
        $("isps-sub").textContent = scope;
        $("history-sub").textContent = scope + (net === "home" ? " · домашнее" : net === "mobile" ? " · мобильное" : "");
        renderIsps(isps ?? { isps: [] });
        if (!sameScope || days === "30") providers = providerList((monthly ?? isps)?.isps ?? [], ooni, external?.ooni?.asn_names, asn);
      }
      const valid = matchesHistory(history, historyFilter);
      const historyError = !sameHistory && !preview && ((!unavailable && !valid) || Boolean(perIsp && !networks));
      if (!sameHistory) {
        renderHistory({
          days: valid ? history.days : [],
          ooni: ooniSeries(ooni, historyFilter, networks),
          loading: preview,
          error: historyError,
          ooniUnavailable: Boolean(ooni?.error),
        });
        $("provider-history").setAttribute("aria-busy", "false");
      }
      syncProvider();
      if (target !== shown.target && external !== undefined) renderExternal();
      if (!sameFilters) renderTransports(vpn);
      applyMeters();
      syncControls();
      if (preview) return;
      shown = { ...state, interval, country, local, map, isps, history, vpn, monthly: days === "30" ? isps : monthly,
        offline: unavailable, historyError };
      warn(!external && unavailable ? "Не удалось загрузить данные карты."
        : !external ? "Другие источники временно недоступны."
        : unavailable ? "Замеры Detour временно недоступны. Показываем данные открытых источников."
        : partial ? "Часть замеров Detour временно недоступна." : "");
    }

    // Only the first load needs a preview. Neither source should block the other.
    const snapshot = externalTask.then(async (data) => {
      if (id !== revision) return;
      external = data;
      ooni = region || net ? null : external?.ooni?.targets?.[target];
      perIsp = asn && ooni?.history_asns?.includes(asn);
      if (perIsp && !sameHistory) {
        if (!shown.target && !live) display(true);
        networks = await loadNetworks(target, asn).catch(() => null);
      }
    });
    if (!shown.target) {
      await Promise.race([collector, snapshot]);
      if (id !== revision) return;
      if (external || live?.some(Boolean)) display(true);
    }
    await Promise.all([collector, snapshot]);
    if (id === revision) display(false);
  } catch (error) {
    if (id !== revision) return;
    warn("Не удалось обновить карту.");
    console.error(error);
  } finally {
    if (id === revision) {
      layout.setAttribute("aria-busy", "false");
      $("provider-history").setAttribute("aria-busy", "false");
    }
  }
}

async function main() {
  initMap();
  readUrl();
  if (!targets.some((t) => t.id === state.target)) state.target = "youtube";
  initControls();
  renderTargets({ targets: [] });
  selectTarget();
  $("target-name").textContent = targetName(state.target);
  $("map-sub").textContent = "Загружаем данные…";
  $("startup")?.remove();
  externalTask = loadExternal();
  await refresh();
  if (state.asn && revision === 1) $("provider-history").scrollIntoView({ block: "start" });
}

main().catch((error) => {
  $("startup")?.remove();
  layout.setAttribute("aria-busy", "false");
  warn("Не удалось открыть карту.");
  $("retry").addEventListener("click", () => location.reload());
  console.error(error);
});
