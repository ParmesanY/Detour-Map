import { API_BASE } from "../api.js";
import { MAX_BODY_BYTES, sites, checkSite, review, shareBlock } from "./model.js";

const $ = (id) => document.getElementById(id);
$("back").search = location.search;
if (location.hash === "#how") $("how").open = true;

function message(id, text) {
  $(id).textContent = text;
  $(id).hidden = !text;
}

// Browser reachability is never converted into a probe report.
const checks = sites.map(({ id, host, name }) => {
  const item = document.createElement("label");
  item.innerHTML = '<input type="checkbox" checked><span><b></b><small></small></span><span class="result"></span>';
  item.querySelector("b").textContent = name;
  item.querySelector("small").textContent = host;
  $("sites").append(item);
  return { id, input: item.querySelector("input"), result: item.querySelector(".result") };
});
const all = $("all");
const run = $("run");
let active;

function selection() {
  const n = checks.filter((c) => c.input.checked).length;
  all.checked = n === checks.length;
  all.indeterminate = n > 0 && !all.checked;
  all.disabled = false;
  run.disabled = !n;
  run.textContent = "Начать проверку";
  $("count").textContent = `Выбрано ${n} из ${checks.length}`;
  for (const { result } of checks) result.textContent = "";
  message("advice", "");
}

$("sites").addEventListener("change", selection);
all.addEventListener("change", () => {
  for (const { input } of checks) input.checked = all.checked;
  selection();
});
selection();

const outcomes = { failed: "Нет ответа", timeout: "Тайм-аут", cancelled: "Отменено" };
run.addEventListener("click", async () => {
  if (active) {
    active.abort();
    return;
  }
  const picked = checks.filter((c) => c.input.checked);
  for (const { input } of checks) input.disabled = true;
  all.disabled = true;
  message("advice", "");
  run.textContent = "Остановить";
  active = new AbortController();
  const { signal } = active;
  const timer = setTimeout(() => active.abort("timeout"), 8000);
  let answered = 0;
  let done = 0;
  $("count").textContent = `Проверено 0 из ${picked.length}`;
  await Promise.all(picked.map(async ({ id, result }) => {
    result.dataset.status = "pending";
    result.textContent = "Проверка…";
    const { status, ms } = await checkSite(id, signal);
    result.dataset.status = status;
    result.textContent = status === "response" ? `Ответ · ${ms} мс` : outcomes[status];
    if (status === "response") answered++;
    if (status !== "cancelled") $("count").textContent = `Проверено ${++done} из ${picked.length}`;
  }));
  clearTimeout(timer);
  active = null;
  for (const { input } of checks) input.disabled = false;
  all.disabled = false;
  run.textContent = "Повторить";
  $("count").textContent = done < picked.length ? `Проверено ${done} из ${picked.length}` : `Ответы · ${answered} из ${picked.length}`;
  message("advice", done < picked.length
    ? "Проверка остановлена. Отменённые запросы можно повторить."
    : answered === picked.length
      ? "Все выбранные сайты ответили. Для проверки конкретных функций, например воспроизведения видео, откройте сам сервис."
      : "Отсутствие ответа ещё не доказывает блокировку. Проверьте подключение и повторите тест в другой сети или без расширений.");
});

// Local probe files. Only the validated, reduced report below can reach the collector.
const verdictNames = {
  ok: "Ответ получен", dns: "Проблема с DNS", ip: "Нет соединения по IP", sni: "Фильтрация по имени сайта (SNI)",
  freeze16k: "Передача остановилась", stall: "Нет ответа после TLS", throttle: "Замедление",
  quic: "Нет ответа по QUIC", server: "Сервер отклонил соединение", unknown: "Недостаточно данных",
};
const file = $("file");
const choose = $("choose");
const consent = $("consent");
const send = $("send");
let current;

function closeReport() {
  current = null;
  file.value = "";
  consent.checked = false;
  send.disabled = true;
  $("share").hidden = $("preview").hidden = true;
  $("payload").parentElement.open = false;
  $("totals").parentElement.open = true;
  $("rows").replaceChildren();
  for (const id of ["report-info", "totals", "payload"]) $(id).textContent = "";
  for (const id of ["notice", "flags", "file-error"]) message(id, "");
}

function showReport(data) {
  const { report, rows, flags } = data;
  const net = report.net === "home" ? "Домашняя сеть" : "Мобильная сеть";
  $("report-info").textContent = `${net} · ${report.ts.slice(0, 16).replace("T", " ")} UTC`;
  const ok = (row) => row.verdicts[0] === "ok";
  const n = rows.filter(ok).length;
  $("totals").textContent = `Без замечаний — ${n} из ${rows.length}`;
  for (const { target, verdicts } of rows.sort((a, b) => Number(ok(a)) - Number(ok(b)))) {
    const row = $("rows").insertRow();
    const label = row.insertCell();
    if (target.kind === "control") {
      label.textContent = target.name;
    } else {
      const link = document.createElement("a");
      const params = new URLSearchParams(location.search);
      params.set("t", target.id);
      params.set("layer", "blocks");
      link.href = `../?${params}`;
      link.textContent = target.name;
      link.title = "Открыть на карте";
      label.append(link);
    }
    const result = row.insertCell();
    result.textContent = verdicts.map((v) => verdictNames[v] ?? v).join(", ");
    if (verdicts[0] === "ok") result.className = "muted";
  }
  if (flags.includes("whitelist")) message("flags", "Контрольные сайты ответили, но зарубежные узлы недоступны. Возможен режим белых списков.");
  const block = shareBlock(data);
  message("notice", block);
  $("share").hidden = Boolean(block);
  if (!block) $("payload").textContent = JSON.stringify(report, null, 2);
  $("how").open = false;
  $("preview").hidden = false;
  current = data;
}

choose.disabled = false;
choose.addEventListener("click", () => file.click());
$("clear").addEventListener("click", () => {
  closeReport();
  choose.focus();
});
file.addEventListener("change", async () => {
  const selected = file.files[0];
  if (!selected) return;
  closeReport();
  if (selected.size > MAX_BODY_BYTES) {
    message("file-error", "Файл больше 32 КБ. Выберите JSON одного замера detour-probe.");
    return;
  }
  choose.disabled = true;
  try {
    showReport(review(await selected.text()));
  } catch {
    closeReport();
    message("file-error", "Не удалось прочитать отчёт. Выберите detour-probe-report.json с результатами замера.");
  } finally {
    choose.disabled = false;
  }
});

consent.addEventListener("change", () => { send.disabled = !consent.checked; });
send.addEventListener("click", async () => {
  if (!current || !consent.checked || send.disabled) return;
  const block = shareBlock(current);
  if (block) {
    $("share").hidden = true;
    message("notice", block);
    return;
  }
  send.disabled = consent.disabled = choose.disabled = $("clear").disabled = true;
  message("notice", "Отправляем замер…");
  try {
    const response = await fetch(`${API_BASE}/v1/report`, {
      method: "POST", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(current.report),
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 202 && (await response.json()).accepted === true) {
      $("share").hidden = true;
      message("notice", "Замер принят. Данные появятся в статистике, когда наберётся достаточно участников.");
    } else {
      message("notice", response.status === 429 ? "Достигнут лимит замеров. Попробуйте через час."
        : response.status >= 500 ? "Сборщик временно недоступен. Попробуйте позже."
        : "Сборщик отклонил замер. Проверьте подключение и создайте новый отчёт.");
    }
  } catch {
    message("notice", "Не удалось подтвердить отправку. Автоматически повторять её не будем.");
  } finally {
    consent.checked = false;
    consent.disabled = choose.disabled = $("clear").disabled = false;
  }
});
