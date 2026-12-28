// Bundle the catalog and geometry so the map starts even when the collector is unreachable.
import { TARGETS, WHITELIST_TARGET as WHITELIST } from "../collector/src/targets.ts";
import geo from "./public/regions.json";
import { API_BASE, ON_PAGES } from "./public/api.js";
import { api, detourPeriod, detourRanking, fetchJson } from "./data.js";
import {
  MAX_PROVIDERS, compareHistory, historyWindow, minimumSampleDays, periodStats, previousPeriod, rankProviders,
  selection, sourceLines, toggleProvider,
} from "./comparison.js";
import { HISTORY_DAYS, historyParams, matchesHistory, ooniSeries, parseAsn, providerList, searchProviders } from "./public/history.js";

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

const state = {
  target: "youtube", days: "1", net: "", region: null, layer: "auto", asns: [], source: "auto",
  period: "30", from: null, to: null, commonOnly: false,
  rank: "", rankSort: "rate", descending: false, coverage: "0",
};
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
  state.asns = selection(p.getAll("asn"));
  state.from = p.get("from");
  state.to = p.get("to");
  state.period = p.has("from") || p.has("to") ? "custom" : p.get("period") ?? "30";
  state.source = state.asns.length > 1 && ["detour", "ooni"].includes(p.get("source")) ? p.get("source") : "auto";
  state.commonOnly = state.asns.length > 1 && p.get("common") === "1";
  state.rank = ["all", "selected", "detour", "ooni"].includes(p.get("rank")) ? p.get("rank") : "";
  state.rankSort = state.rank && p.get("sort") === "change" ? "change" : "rate";
  state.descending = Boolean(state.rank) && p.get("order") === "desc";
  const coverage = p.get("coverage") ?? (p.get("full") === "1" ? "100" : "0");
  state.coverage = state.rank && ["50", "70", "100"].includes(coverage) ? coverage : "0";
  state.layer = ["blocks", "outages"].includes(p.get("layer")) ? p.get("layer") : "auto";
}

function writeUrl() {
  const p = new URLSearchParams();
  p.set("t", state.target);
  if (state.days !== "1") p.set("days", state.days);
  if (state.net) p.set("net", state.net);
  if (state.region) p.set("region", state.region);
  for (const asn of state.asns) p.append("asn", asn);
  if (state.period === "custom") {
    p.set("from", state.from);
    p.set("to", state.to);
  } else if (state.period !== "30") p.set("period", state.period);
  if (state.source !== "auto") p.set("source", state.source);
  if (state.commonOnly) p.set("common", "1");
  if (state.rank) {
    p.set("rank", state.rank);
    if (state.rankSort === "change") p.set("sort", "change");
    if (state.descending) p.set("order", "desc");
    if (state.coverage !== "0") p.set("coverage", state.coverage);
  }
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
    seg.addEventListener("keydown", (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      const buttons = [...seg.querySelectorAll("button:enabled")];
      if (buttons.length < 2) return;
      const next = buttons[(buttons.indexOf(e.target) + step + buttons.length) % buttons.length];
      next.focus();
      next.click();
    });
    for (const b of seg.querySelectorAll("button")) {
      b.addEventListener("click", () => {
        state[name] = b.dataset.value;
        if (name === "coverage") return reorderRanking();
        refresh();
      });
    }
  }
  $("history-dates").addEventListener("change", changeDates);
  $("common-only").addEventListener("change", (e) => {
    state.commonOnly = e.target.checked;
    refresh();
  });
  $("region").addEventListener("change", (e) => selectRegion(e.target.value || null));
  $("region-clear").addEventListener("click", () => selectRegion(null));
  for (const id of ["region-rows", "map"]) {
    $(id).addEventListener("click", (e) => {
      const code = e.target.dataset.code;
      if (code) selectRegion(state.region === code ? null : code);
    });
  }
  for (const id of ["retry", "rank-retry"]) {
    $(id).addEventListener("click", () => {
      shown = {};
      if (!external) externalTask = loadExternal();
      refresh();
    });
  }
  initProviderPicker();
  initRanking();
}

function syncControls() {
  document.querySelector('[data-value="outages"]').disabled = !external?.ioda?.regions;
  for (const a of document.querySelectorAll("a[data-check]")) a.search = location.search;
  $("region").value = state.region ?? "";
  $("common-only").checked = state.commonOnly;
  $("current-target").textContent = targetName(state.target);
  for (const seg of document.querySelectorAll(".seg")) {
    for (const b of seg.querySelectorAll("button")) {
      // The layer switch shows what the map shows (in "auto" that may be outages), not the stored choice.
      const current = seg.dataset.name === "layer" ? mapMode : seg.dataset.name === "source" ? comparison?.source : state[seg.dataset.name];
      b.setAttribute("aria-checked", String(b.dataset.value === current));
      b.tabIndex = b.dataset.value === current ? 0 : -1;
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
  return `<button class="link" data-asn="${id}" aria-controls="provider-history">${esc(name || "Сеть")}<span class="asn">AS${id}</span></button>`;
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

// ---- Provider ranking -----------------------------------------------------------------------------

const rankSortButtons = $("rank-scroll").querySelectorAll("button[data-sort]");

function initRanking() {
  function open() {
    state.rank = state.asns.length > 1 ? "selected" : "all";
    refresh();
  }
  $("rank-toggle").addEventListener("click", () => {
    if (!state.rank) return open();
    state.rank = "";
    refresh();
  });
  $("open-ranking").addEventListener("click", () => {
    if (!state.rank) open();
    $("rank-toggle").focus({ preventScroll: true });
    $("provider-list").scrollIntoView({ block: "start" });
  });
  $("rank-period").addEventListener("click", () => {
    $("history-period").querySelector('[aria-checked="true"]').focus({ preventScroll: true });
    $("provider-history").scrollIntoView({ block: "start" });
  });
  $("rank-scope").addEventListener("change", (e) => {
    state.rank = e.target.value;
    refresh();
  });
  $("rank-search").addEventListener("input", renderRankRows);
  for (const button of rankSortButtons) {
    button.addEventListener("click", () => {
      state.descending = state.rankSort === button.dataset.sort && !state.descending;
      state.rankSort = button.dataset.sort;
      reorderRanking();
    });
  }
}

function reorderRanking() {
  renderRankRows();
  writeUrl();
  syncControls();
}

function syncRanking() {
  const active = Boolean(state.rank);
  if (active && state.commonOnly) state.rank = "selected";
  if (state.rank === "selected" && state.asns.length < 2) state.rank = "all";
  $("isps-caption").textContent = active ? "Рейтинг провайдеров" : "Провайдеры";
  $("rank-toggle").textContent = active ? "Сводка карты" : "Рейтинг";
  $("rank-toggle").setAttribute("aria-expanded", String(active));
  $("open-ranking").textContent = active ? "К рейтингу" : "Рейтинг";
  $("ranking").hidden = !active;
  $("isp-summary").hidden = active;
  $("rank-selected").disabled = state.asns.length < 2;
  $("rank-selected").textContent = `На графике · ${state.asns.length}`;
  $("rank-ooni").disabled = Boolean(state.region || state.net);
  $("rank-period").textContent = `Период · ${$("history-range").textContent}`;
}

function changeCell({ prior, change }, days) {
  if (!prior) return '<td class="num muted" aria-label="Нет данных для сравнения">—</td>';
  const tone = change > 0 ? "increase" : change < 0 ? "decrease" : "";
  const delta = (change > 0 ? "+" : change < 0 ? "−" : "") + num(Math.abs(change));
  const detail = `Было ${num(prior.rate)}% · дней ${prior.days}/${days} · замеров ${num(prior.total)}`;
  return `<td class="num ${tone}" title="${detail}" aria-label="${delta} п. п. · ${detail}">${delta}<small>с ${num(prior.rate)}%</small></td>`;
}

function renderRankRows() {
  const { lines, previous, range, source, days, selected } = shown.ranking;
  const minDays = minimumSampleDays(days, state.coverage);
  const rows = rankProviders(lines, state.descending, minDays, previous ?? [], state.rankSort);
  const query = selected ? "" : $("rank-search").value.trim();
  const matches = query ? new Set(searchProviders(providers, query).map(([asn]) => asn)) : null;
  const visible = matches ? rows.filter((row) => matches.has(row.asn)) : rows;
  const names = new Map(shown.historyIsps?.isps.map((i) => [i.asn, i.as_org]));
  for (const button of rankSortButtons) {
    const active = state.rankSort === button.dataset.sort;
    const header = button.closest("th");
    if (active) header.setAttribute("aria-sort", state.descending ? "descending" : "ascending");
    else header.removeAttribute("aria-sort");
    const nextDescending = active && !state.descending;
    if (button.dataset.sort === "change") {
      button.title = nextDescending ? "Сначала наибольший рост" : "Сначала наибольшее снижение";
    } else {
      button.title = nextDescending ? "Сначала большая доля" : "Сначала меньшая доля";
    }
  }
  $("rank-days").textContent = `Дни с замерами · ${minDays < days ? "от " : ""}${minDays} из ${days}`;
  $("rank-scroll").hidden = !visible.length;
  $("rank-scroll").scrollTop = 0;
  const measured = lines.filter((line) => line.total > 0).length;
  const comparable = rows.filter((row) => row.prior).length;
  const notes = [`Прошлый период · ${range}.`];
  if (!previous) notes.push("Данные за прошлый период недоступны.");
  else if (state.commonOnly) notes.push(`Общих дней · ${previous[0]?.points.size ?? 0} из ${days}.`);
  if (previous && comparable < rows.length) {
    notes.push(minDays > 1 ? `Для сравнения нужно минимум ${minDays} из ${days} дней в каждом периоде.` : "Прочерк означает отсутствие замеров.");
  }
  $("rank-previous").textContent = measured ? notes.join(" ") : "";
  let status = `Сетей · ${rows.length}`;
  if (state.rankSort === "change") status = `Сравнимы · ${comparable} из ${rows.length}`;
  else if (selected) status = `С данными · ${rows.length} из ${lines.length}`;
  else if (minDays > 1) status += ` из ${measured}`;
  if (matches) status = `Найдено · ${visible.length} из ${rows.length}`;
  if (!rows.length) {
    if (minDays > 1 && measured) status = "Нет сетей с таким числом дней. Снизьте порог или измените период.";
    else if (state.commonOnly) status = "У выбранных сетей нет общих дней с замерами.";
    else status = "За этот период нет замеров для рейтинга.";
  } else if (!visible.length) status = "Нет совпадений. Введите название или номер сети.";
  $("rank-status").textContent = status;
  $("rank-rows").innerHTML = visible.map((row) => `<tr>
    <td class="num">${row.place ?? "—"}</td>
    <td>${ispButton(row.asn, names.get(row.asn) || asnName(row.asn))}</td>
    <td class="num">${row.days}/${days}<small class="rank-count">${num(row.total)}</small></td>
    <td class="num">${num(row.total)}</td>
    <td class="num">${num(row.rate)}%<span class="meter${source === "ooni" ? " ooni" : ""}"><i data-w="${row.rate}"></i></span></td>
    ${changeCell(row, days)}
  </tr>`).join("");
  syncProvider();
  applyMeters();
}

function rankUnavailable() {
  $("ranking").setAttribute("aria-busy", "false");
  $("rank-scroll").hidden = true;
  $("rank-error").hidden = false;
  $("rank-status").textContent = "";
}

async function loadRanking(dates, id, ooni) {
  const selected = state.rank === "selected";
  const before = previousPeriod(dates);
  let source = "detour";
  let lines, series, previous;
  if (selected) {
    source = comparison.source;
    series = comparison.series;
    const incomplete = shown.historyError && comparison.lines.some((line) => !line.total);
    if (!incomplete && !(source === "detour" && shown.offline)) lines = comparison.lines;
  } else {
    const scoped = state.region || state.net;
    if ((state.rank !== "ooni" || scoped) && !shown.offline) {
      lines = await detourRanking(API_BASE, shown, dates, () => revision === id);
      if (revision !== id) return;
    }
    const asns = ooni?.history_asns ?? [];
    const fallback = state.rank === "all" && asns.length && !lines?.some((line) => line.total);
    if (!scoped && (state.rank === "ooni" || fallback)) {
      source = "ooni";
      const data = asns.length ? await loadNetworks(state.target, asns) : null;
      if (revision !== id) return;
      if (external && !ooni?.error && asns.every((asn) => Array.isArray(data?.[asn]))) {
        series = asns.map((asn) => ({ asn, ooni: ooniSeries(ooni, { asn }, data) }));
        lines = sourceLines(series, source, new Set(dates));
      } else lines = null;
    }
  }
  $("rank-scope").value = selected ? "selected" : source;
  $("rank-scope").hidden = state.commonOnly;
  $("rank-search").hidden = selected;
  const metric = source === "ooni"
    ? "OONI · аномалии и подтверждённые блокировки. От 5 замеров в день на сеть. Аномалия сама по себе не доказывает блокировку."
    : state.target === WHITELIST ? "Detour · доля отчётов с белыми списками." : "Detour · доля замеров с блокировкой.";
  const partial = state.to === new Date().toISOString().slice(0, 10) ? " За сегодня данные неполные." : "";
  $("rank-metric").textContent = (state.commonOnly ? "На графике · только общие дни. " : "") + metric + partial;
  if (!lines) return rankUnavailable();
  if (lines.some((line) => line.total)) {
    if (source === "detour" && !selected) {
      previous = await detourRanking(API_BASE, shown, before, () => revision === id);
    } else {
      if (source === "detour" && before[0] < $("history-from").min) {
        series = await detourPeriod(API_BASE, shown, before);
        if (revision !== id) return;
      }
      if (source === "ooni" && before[0] < (external.ooni.previous_since ?? external.ooni.history_since)) series = null;
      if (series) previous = periodStats(series, source, before, state.commonOnly).lines;
    }
    if (revision !== id) return;
  }
  $("ranking").setAttribute("aria-busy", "false");
  shown.ranking = { source, lines, previous, range: dateRange(before), days: dates.length, selected };
  $("rank-search").disabled = !lines.length;
  $("rank-coverage").hidden = false;
  renderRankRows();
}

// ---- History --------------------------------------------------------------------------------------

let providers = new Map();
let comparison;

function changeDates() {
  const from = $("history-from");
  const to = $("history-to");
  const note = $("period-note");
  const invalid = !from.validity.valid || !to.validity.valid;
  if (invalid || from.value > to.value) {
    note.textContent = invalid
      ? `Укажите обе даты с ${fmtDate(from.min)} по ${fmtDate(from.max)}. График пока не изменился.`
      : "Дата начала позже даты окончания. График пока не изменился.";
    note.hidden = false;
    return;
  }
  state.from = from.value;
  state.to = to.value;
  refresh();
}

function dateRange(dates) {
  const start = fmtDate(dates[0]);
  return (dates.length === 1 ? start : `${start} — ${fmtDate(dates.at(-1))}`) + " UTC";
}

function syncPeriod() {
  const { period, min, max, dates } = historyWindow(state);
  const note = $("period-note");
  note.hidden = period === state.period;
  if (!note.hidden) note.textContent = "Этот период недоступен. Показаны последние 30 дней.";
  state.period = period;
  state.from = dates[0];
  state.to = dates[dates.length - 1];
  $("history-dates").hidden = period !== "custom";
  for (const key of ["from", "to"]) {
    const input = $(`history-${key}`);
    input.min = min;
    input.max = max;
    input.value = state[key];
  }
  $("history-range").textContent = dateRange(dates);
  return dates;
}

function providerName(asn) {
  const name = asnName(asn);
  return providers.get(asn) ?? (name ? `${name} · AS${asn}` : `AS${asn}`);
}

function providerOptions() {
  const selected = state.asns;
  const list = new Map([...selected.map((asn) => [asn, providerName(asn)]), ...providers]);
  const matches = searchProviders(list, $("isp-search").value).filter(([asn]) => asn || !selected.length);
  $("isp-hint").textContent = selected.length === MAX_PROVIDERS
    ? "Чтобы добавить другую сеть, снимите одну из отметок."
    : `Выберите до ${MAX_PROVIDERS} сетей. Повторное нажатие убирает сеть.`;
  $("isp-options").innerHTML = matches.map(([asn, label]) => {
    const active = asn ? selected.includes(asn) : !selected.length;
    const disabled = asn && !active && selected.length === MAX_PROVIDERS;
    return `<button data-asn="${asn ?? ""}" aria-pressed="${active}"${disabled ? " disabled" : ""}>${esc(label)}</button>`;
  }).join("") || '<p class="muted">Нет совпадений. Введите название или номер сети.</p>';
}

function syncProvider() {
  const selected = state.asns;
  const count = selected.length;
  const full = count === MAX_PROVIDERS;
  const label = count > 1 ? `${count} сети` : count ? providerName(selected[0]) : "Все провайдеры";
  $("provider-label").textContent = label;
  $("provider-action").textContent = full ? "Изменить" : count > 1 ? "+ Добавить" : "Сравнить";
  $("history-provider").title = count ? selected.map(providerName).join(", ") : "Выбрать провайдеров для сравнения";
  $("history-caption").textContent = count > 1 ? "Сравнение" : "История";
  $("provider-history").classList.toggle("comparing", count > 1);
  $("isp-clear").hidden = !count;
  for (const button of document.querySelectorAll("#isp-rows [data-asn], #rank-rows [data-asn]")) {
    const index = selected.indexOf(Number(button.dataset.asn));
    button.setAttribute("aria-pressed", String(index >= 0));
    button.disabled = full && index === -1;
    button.title = index >= 0 ? "Убрать с графика" : full ? "Уже выбраны четыре сети" : count ? "Добавить к сравнению" : "Показать историю";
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
    const asns = toggleProvider(state.asns, asn);
    if (asns !== state.asns) {
      state.asns = asns;
      if (asns.length < 2) {
        state.source = "auto";
        state.commonOnly = false;
      }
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
    const first = $("isp-options").querySelector("button:enabled");
    if (e.key === "Enter") {
      e.preventDefault(); // Focus returns to the summary, where Enter would reopen the picker.
      first?.click();
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      first?.focus();
    }
  });
  for (const id of ["isp-options", "isp-rows", "rank-rows", "history-legend"]) {
    $(id).addEventListener("click", (e) => {
      const button = e.target.closest("button[data-asn]");
      if (!button) return;
      select(parseAsn(button.dataset.asn));
    });
  }
  $("isp-clear").addEventListener("click", () => select(null));
  $("history-retry").addEventListener("click", refresh);
  document.addEventListener("pointerdown", hideTip, true);
  window.addEventListener("scroll", hideTip, { passive: true });
}

let historyFile;

async function loadNetworks(target, asns) {
  if (historyFile?.target !== target) {
    const url = new URL(`history/${encodeURIComponent(target)}.json`, externalUrl);
    historyFile = { target, request: fetchJson(url, 10000, "no-cache").catch(() => null) };
  }
  const file = historyFile;
  const data = await file.request;
  if (file === historyFile && asns.some((asn) => !Array.isArray(data?.[asn]))) historyFile = null;
  return data;
}

const ooniShare = (d) => (d.anomaly + d.confirmed) / d.measurements;
let redrawHistory;
if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => redrawHistory?.()).observe($("history"));

function renderHistory(series, days, status) {
  const svg = $("history");
  const label = state.target === WHITELIST ? "белые списки" : "блокировки";
  $("history-error").hidden = !status.error;
  $("compare-metric").hidden = series.length === 1;
  comparison = series.length > 1 ? compareHistory(series, days, state.source, state.commonOnly) : null;
  if (comparison) {
    renderComparison(comparison, days.length, status, label);
    showHistory(svg, days, comparison.sampled, new Map(), comparison.lines);
    return;
  }
  const [data] = series;
  const byDay = new Map(data.days.map((d) => [d.day, d]));
  const ooniByDay = new Map(data.ooni.map((d) => [d.day, d]));
  const sampled = days.filter((day) => byDay.has(day) || ooniByDay.has(day));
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
  if (sampled.length) notes.push(`Дней с данными · ${sampled.length} из ${days.length}.`);
  else if (status.loading) notes.push("Загружаем историю…");
  else if (!status.error) notes.push(`За выбранный период нет доступных замеров${data.asn ? " для этой сети" : ""}.`);
  if (theirs.length) {
    const confirmed = theirs.reduce((sum, d) => sum + d.confirmed, 0);
    notes.push(`Подтверждённых блокировок OONI · ${num(confirmed)}. Линия учитывает дни с 5 и более замерами. Аномалия сама по себе не доказывает блокировку.`);
  } else if (status.ooniUnavailable) {
    notes.push("Данные OONI временно недоступны.");
  } else if (!sampled.length && (state.region || state.net)) {
    notes.push("Для данных OONI выберите всю страну и любое подключение.");
  }
  $("history-note").textContent = notes.join(" ");
  $("history-head").innerHTML = `<th>Дата, UTC</th><th>Detour · ${label}</th><th>OONI · аномалии и блокировки</th>`;
  $("history-rows").innerHTML = sampled.reverse().map((day) => {
    const d = byDay.get(day);
    const o = ooniByDay.get(day);
    return `<tr><td>${fmtDate(day)}</td>
      <td>${d ? `${pct(d.blocked)} из ${num(d.probes)}${d.main ? ` · ${esc(methodName(d.main))}` : ""}` : "—"}</td>
      <td>${o ? `${pct(ooniShare(o))} из ${num(o.measurements)}${o.confirmed ? ` · подтверждено ${num(o.confirmed)}` : ""}` : "—"}</td></tr>`;
  }).join("");
  showHistory(svg, days, sampled, byDay, [{ points: ooniByDay }]);
}

function pointShape(index, x, y) {
  const shape = [
    '<circle r="3"/>',
    '<path d="M0 -4 L4 0 L0 4 L-4 0 Z"/>',
    '<rect x="-3" y="-3" width="6" height="6" rx=".7"/>',
    '<path d="M0 -4 L4 3 L-4 3 Z"/>',
  ][index];
  return `<g class="point" transform="translate(${x} ${y})">${shape}</g>`;
}

function seriesKey(index) {
  return `<svg class="series-key tone-${index}" width="22" height="12" aria-hidden="true"><path class="trace-line" d="M0 6h22"/>${pointShape(index, 11, 6)}</svg>`;
}

function renderComparison({ source, both, lines, sampled, common, hasData }, length, status, label) {
  $("history-sources").hidden = !both;
  $("metric-label").textContent = !hasData ? "" : source === "ooni" ? "OONI · аномалии и блокировки" : `Detour · ${label}`;
  $("common-count").textContent = !common && (status.loading || status.error) ? "" : `${common} из ${length}`;
  const noOverlap = hasData && !sampled.length && !status.error;
  const empty = status.loading ? "Загрузка…" : noOverlap ? "Нет общих дней" : "Нет данных";
  $("history-legend").innerHTML = lines.map(({ asn, points, total, share }, index) => {
    const name = esc(providerName(asn));
    const volume = total ? `Дней · ${points.size} &nbsp; Замеров · ${num(total)}` : empty;
    return `<div class="compare-entry">
      <button type="button" class="series-toggle" data-line="${asn}" title="Выделить линию на графике" aria-pressed="false"${total ? "" : " disabled"}>
        ${seriesKey(index)}
        <span class="series-name"><span>${name}</span><small>${volume}</small></span>
        <b>${share === null ? "—" : pct(share)}</b>
      </button>
      <button type="button" class="link" data-asn="${asn}" aria-label="Убрать ${name} из сравнения" title="Убрать из сравнения">×</button>
    </div>`;
  }).join("");
  const toggles = $("history-legend").querySelectorAll(".series-toggle:enabled");
  for (const button of toggles) {
    button.addEventListener("click", () => {
      const press = button.getAttribute("aria-pressed") !== "true";
      for (const other of toggles) other.setAttribute("aria-pressed", String(press && other === button));
      highlightLine();
    });
    button.addEventListener("pointerenter", (e) => {
      if (e.pointerType === "mouse") highlightLine(button.dataset.line);
    });
    button.addEventListener("pointerleave", () => highlightLine());
  }
  const notes = [];
  if (sampled.length) {
    notes.push(state.commonOnly
      ? "График, проценты и таблица учитывают только дни с замерами у всех сетей."
      : "Пропуски означают отсутствие данных.");
    if (source === "ooni") notes.push("Для OONI нужно не менее 5 замеров в день на сеть. Аномалия сама по себе не доказывает блокировку.");
  } else if (status.loading) notes.push("Загружаем историю…");
  else if (noOverlap) notes.push("Нет дней с замерами у всех выбранных сетей. Измените период или снимите флажок «Только общие дни».");
  else if (!status.error) notes.push("За выбранный период нет данных для этих сетей.");
  if (state.region || state.net) notes.push("Для данных OONI выберите всю страну и любое подключение.");
  else if (status.ooniUnavailable) notes.push("Данные OONI временно недоступны.");
  $("history-note").textContent = notes.join(" ");
  $("history-head").innerHTML = '<th>Дата, UTC</th>' + lines.map(({ asn }, i) =>
    `<th scope="col" class="num" title="${esc(providerName(asn))}">${seriesKey(i)}AS${asn}</th>`
  ).join("");
  $("history-rows").innerHTML = sampled.slice().reverse().map((day) => {
    const cells = lines.map(({ points }) => {
      const point = points.get(day);
      return `<td class="num">${point ? `${pct(point.share)}<small>из ${num(point.count)}</small>` : "—"}</td>`;
    });
    return `<tr><td>${fmtDate(day)}</td>${cells.join("")}</tr>`;
  }).join("");
}

function highlightLine(asn = $("history-legend").querySelector('[aria-pressed="true"]')?.dataset.line) {
  for (const trace of $("history").querySelectorAll(".trace")) {
    trace.classList.toggle("faded", Boolean(asn && trace.dataset.asn !== asn));
  }
}

function showHistory(svg, days, sampled, byDay, lines) {
  $("history-table").hidden = !sampled.length;
  svg.toggleAttribute("hidden", !sampled.length);
  if (!sampled.length) {
    redrawHistory = null;
    svg.replaceChildren();
    return;
  }
  if (sampled.includes(new Date().toISOString().slice(0, 10))) $("history-note").textContent += " За сегодня данные неполные.";
  redrawHistory = () => drawHistory(svg, days, byDay, lines);
  redrawHistory();
}

function drawHistory(svg, days, byDay, lines) {
  const comparing = lines.length > 1;
  const W = Math.max(260, svg.clientWidth);
  const H = comparing ? 216 : 180;
  const m = { l: 36, r: 6, t: 12, b: 24 };
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const iw = W - m.l - m.r;
  const ih = H - m.t - m.b;
  const step = iw / days.length;
  // Dense series still plot every daily value. Space out markers but keep isolated days visible.
  const markerStep = step < 7 ? Math.ceil(32 / step) : 1;
  svg.classList.toggle("dense", markerStep > 1);
  const center = (i) => m.l + (i + 0.5) * step;
  const bw = Math.min(48, Math.max(2, step - 2));
  const y = (v) => m.t + ih * (1 - v);
  let out = "";
  for (const v of comparing ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.5, 1]) {
    out += `<line class="${v === 0 ? "baseline" : "gridline"}" x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/>`;
    out += `<text class="tick" x="${m.l - 5}" y="${y(v) + 3}" text-anchor="end">${v * 100}%</text>`;
  }
  // Keep the first and last dates visible even for short periods on narrow screens.
  const minDaysBetweenLabels = Math.ceil(54 / step);
  const intervals = Math.min(6, Math.floor((days.length - 1) / minDaysBetweenLabels));
  for (let tick = 0; tick <= intervals; tick++) {
    const i = intervals ? Math.round(tick * (days.length - 1) / intervals) : 0;
    const x = Math.min(W - 20, center(i));
    out += `<text class="tick" x="${x}" y="${H - 6}" text-anchor="middle">${fmtDate(days[i]).slice(0, 5)}</text>`;
  }
  days.forEach((day, i) => {
    const x = center(i) - bw / 2;
    const d = byDay.get(day);
    if (d || lines.some((line) => line.points.has(day))) {
      out += `<rect class="hit" data-day="${day}" x="${m.l + i * step}" y="${m.t}" width="${step}" height="${ih}"/>`;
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
  });
  // Each gap starts a new path segment. A single measured day still has a visible marker.
  lines.forEach(({ asn, points }, index) => {
    let path = "";
    let open = false;
    const dots = [];
    days.forEach((day, i) => {
      const row = points.get(day);
      if (!row) {
        open = false;
        return;
      }
      const cx = center(i).toFixed(2);
      const cy = y(comparing ? row.share : ooniShare(row)).toFixed(2);
      path += `${open ? "L" : "M"}${cx},${cy} `;
      if (!open || i % markerStep === 0 || !points.has(days[i + 1])) {
        dots.push(comparing ? pointShape(index, cx, cy) : `<circle class="ooni-dot" cx="${cx}" cy="${cy}" r="3"/>`);
      }
      open = true;
    });
    if (!path) return;
    if (comparing) out += `<g class="trace tone-${index}" data-asn="${asn}"><path class="trace-line" d="${path}"/>${dots.join("")}</g>`;
    else out += `<path class="ooni-line" d="${path}"/>${dots.join("")}`;
  });
  svg.innerHTML = out;
  if (comparing) highlightLine();
  for (const hit of svg.querySelectorAll(".hit")) {
    const day = hit.dataset.day;
    const d = byDay.get(day);
    const o = lines[0].points.get(day);
    const rows = comparing ? lines.map(({ asn, points }, i) => {
      const point = points.get(day);
      return `<div class="row"><span>${seriesKey(i)} AS${asn}</span><span>${point ? `${pct(point.share)} из ${num(point.count)}` : "—"}</span></div>`;
    }).join("") : (d ? statRows(d) : "") + (o
      ? `<div class="row ooni"><span>OONI</span><span>${pct(ooniShare(o))} из ${num(o.measurements)}</span></div>
         <div class="row"><span>Подтверждено OONI</span><span>${num(o.confirmed)}</span></div>`
      : "");
    const source = comparing ? (comparison.source === "ooni" ? " · OONI" : " · Detour") : "";
    const show = (event) => showTip(`<b>${fmtDate(day)}${source}</b>${rows}`, event);
    hit.addEventListener("pointermove", show);
    hit.addEventListener("pointerdown", (e) => {
      // Allow a finger to move across several narrow days in one gesture.
      if (hit.hasPointerCapture(e.pointerId)) hit.releasePointerCapture(e.pointerId);
      show(e);
    });
    hit.addEventListener("pointerleave", (e) => {
      if (e.pointerType !== "touch") hideTip();
    });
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
  const dates = syncPeriod();
  syncRanking();
  const { target, region, days, net, layer, asns, source } = state;
  const filters = { days, net };
  const historyFilters = (asns.length ? asns : [null]).map((asn) => historyParams({ target, region, net, asn }));
  // The collector rebuilds aggregates every quarter hour, including at the UTC day boundary.
  const interval = Math.floor(Date.now() / (15 * 60_000));
  const sameFilters = days === shown.days && net === shown.net && interval === shown.interval;
  const sameList = sameFilters && region === shown.region;
  const sameMap = sameFilters && target === shown.target;
  const sameDetails = sameList && sameMap;
  const sameScope = target === shown.target && region === shown.region && net === shown.net && interval === shown.interval;
  const samePeriod = sameScope && state.from === shown.from && state.to === shown.to;
  const sameHistory = samePeriod && asns === shown.asns && source === shown.source && !shown.historyError
    && state.commonOnly === shown.commonOnly;
  const ranking = samePeriod && state.rank === shown.rank && (state.rank !== "selected" || sameHistory) ? shown.ranking : null;
  const offline = shown.offline && shown.interval === interval;
  const get = (path, params) => offline ? null : api(API_BASE, path, params);
  writeUrl();
  syncControls();
  hideTip();
  layout.setAttribute("aria-busy", "true");
  $("provider-history").setAttribute("aria-busy", String(!sameHistory));
  if (!sameScope || asns !== shown.asns) $("history-table").open = false;
  if (state.rank && !ranking) {
    $("ranking").setAttribute("aria-busy", "true");
    $("rank-error").hidden = true;
    $("rank-scroll").hidden = true;
    $("rank-search").disabled = true;
    $("rank-coverage").hidden = true;
    $("rank-days").textContent = "";
    if (!sameScope || state.rank !== shown.rank) $("rank-search").value = "";
    $("rank-metric").textContent = "";
    $("rank-previous").textContent = "";
    $("rank-status").textContent = "Загружаем рейтинг…";
  }
  if (!ranking && (state.rank || shown.rank)) {
    // A quick return to the previous filters must also restore the rows cleared here.
    shown.ranking = null;
    $("rank-rows").replaceChildren();
  }
  try {
    let live, networks, ooni;
    let expected = [];
    const collector = Promise.all([
      sameFilters ? shown.country : get("summary", filters),
      sameList ? shown.local : region ? get("summary", { ...filters, region }) : null,
      sameMap ? shown.map : get("map", { target, ...filters }),
      sameDetails ? shown.isps : get("isps", { target, region, ...filters }),
      sameFilters ? shown.vpn : get("transport-isps", filters),
      sameScope ? shown.historyIsps : get("isps", { target, region, net, days: HISTORY_DAYS }),
      ...historyFilters.map((filter) => {
        const cached = sameScope && shown.histories.get(filter.asn);
        return cached || get("history", filter);
      }),
    ]).then((rows) => { live = rows; });

    function displayHistory(histories, preview, unavailable) {
      let error = false;
      const series = historyFilters.map((filter) => {
        const history = histories.get(filter.asn);
        const listed = expected.includes(filter.asn);
        const missing = listed && !Array.isArray(networks?.[filter.asn]);
        if (!preview && ((!unavailable && !history) || missing)) error = true;
        return {
          asn: filter.asn,
          days: history?.days ?? [],
          ooni: ooniSeries(ooni, filter, listed && !missing ? networks : null),
        };
      });
      renderHistory(series, dates, { loading: preview, error, ooniUnavailable: Boolean(ooni?.error) });
      $("provider-history").setAttribute("aria-busy", "false");
      return error;
    }

    function display(preview) {
      const [country, local, map, isps, vpn, historyIsps, ...responses] = live ?? [];
      const unavailable = live?.every((result) => !result);
      const partial = !country || !map || !isps || !vpn || (region && !local) || !historyIsps;
      if (!sameList) renderTargets(local ?? country ?? { targets: [] });
      selectTarget();
      if (!sameMap) regionData = new Map((map?.regions ?? []).map((r) => [r.region, r]));
      if (!sameMap || layer !== shown.layer || (mapMode === "blocks" && !regionData.size)) renderLayer(map ?? { regions: [] });
      renderRegion(country?.targets.find((t) => t.target === target));
      if (!sameDetails) {
        const scope = `${targetName(target)} · ${region ? regionName(region) : "вся страна"}`;
        $("history-sub").textContent = scope + (net === "home" ? " · домашнее" : net === "mobile" ? " · мобильное" : "");
        $("isps-sub").textContent = $("history-sub").textContent;
        renderIsps(isps ?? { isps: [] });
        if (!sameScope) providers = providerList((historyIsps ?? isps)?.isps ?? [], ooni, external?.ooni?.asn_names);
      }
      const histories = new Map(sameScope ? shown.histories : []);
      for (const [index, response] of responses.entries()) {
        const filter = historyFilters[index];
        if (matchesHistory(response, filter)) histories.set(filter.asn, response);
      }
      const historyError = !sameHistory && displayHistory(histories, preview, unavailable);
      syncProvider();
      if (target !== shown.target && external !== undefined) renderExternal();
      if (!sameFilters) renderTransports(vpn);
      applyMeters();
      syncControls();
      if (preview) return;
      shown = { ...state, interval, country, local, map, isps, histories, vpn, historyIsps, ranking,
        offline: unavailable, historyError };
      warn(!external && unavailable ? "Не удалось загрузить данные карты."
        : !external ? "Другие источники временно недоступны."
        : unavailable ? "Замеры Detour временно недоступны. Показываем данные открытых источников."
        : partial ? "Часть замеров Detour временно недоступна." : "");
    }

    // Neither source should block the first paint or hide an available comparison.
    const snapshot = externalTask.then(async (data) => {
      if (id !== revision) return;
      external = data;
      ooni = region || net ? null : external?.ooni?.targets?.[target];
      expected = asns.filter((asn) => ooni?.history_asns?.includes(asn));
      if (expected.length && !sameHistory) {
        if (!shown.target && !live) display(true);
        networks = await loadNetworks(target, expected);
      }
      if (id === revision && sameDetails && !sameHistory && !live && asns.length > 1) {
        displayHistory(shown.histories, true, offline);
      }
    });
    if (!shown.target) {
      await Promise.race([collector, snapshot]);
      if (id !== revision) return;
      if (external || live?.some(Boolean)) display(true);
    }
    await Promise.all([collector, snapshot]);
    if (id !== revision) return;
    display(false);
    if (state.rank && !ranking) {
      await loadRanking(dates, id, ooni).catch((error) => {
        if (id !== revision) return;
        rankUnavailable();
        console.error(error);
      });
    }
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
  if (revision === 1 && (state.rank || state.asns.length)) {
    $(state.rank ? "provider-list" : "provider-history").scrollIntoView({ block: "start" });
  }
}

main().catch((error) => {
  $("startup")?.remove();
  layout.setAttribute("aria-busy", "false");
  warn("Не удалось открыть карту.");
  $("retry").addEventListener("click", () => location.reload());
  console.error(error);
});
