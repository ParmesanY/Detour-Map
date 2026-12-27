// Bundled for static hosting. Keep the browser and the collector on the same report schema and rules.
import { MAX_BODY_BYTES, parseReport } from "../collector/src/report.ts";
import { TARGET_BY_ID } from "../collector/src/targets.ts";
import { classify, reportFlags, ReportFlag } from "../collector/src/verdicts.ts";

export { MAX_BODY_BYTES };
export const sites = ["youtube", "telegram", "discord", "whatsapp", "github", "chatgpt", "google", "twitch"]
  .map((id) => TARGET_BY_ID.get(id));

export async function checkSite(id, signal) {
  const site = sites.find((s) => s.id === id);
  if (!site) throw new Error("Unknown site");
  const start = performance.now();
  try {
    // Opaque responses include HTTP errors. Only measure whether the browser got a response.
    await fetch(`https://${site.host}/`, {
      method: "HEAD", mode: "no-cors", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", signal,
    });
    return { status: "response", ms: Math.round(performance.now() - start) };
  } catch {
    return { status: signal.aborted ? (signal.reason === "timeout" ? "timeout" : "cancelled") : "failed" };
  }
}

export function review(text) {
  const report = parseReport(JSON.parse(text));
  if (new Date(report.ts).toISOString() !== report.ts.slice(0, -1) + ":00.000Z") throw new Error("Invalid date");
  // The DNS answer can be a private address. It isn't needed for classification or aggregation.
  for (const result of report.results) delete result.dns_ip;
  const rows = report.results.map((r) => ({ target: TARGET_BY_ID.get(r.t), verdicts: classify(r) }));
  return { report, rows, flags: reportFlags(report) };
}

export function shareBlock({ report, flags }, now = new Date()) {
  if (flags.includes(ReportFlag.Untrusted)) return "Во время замера работал VPN или обход DPI. Повторите замер без них.";
  if (flags.includes(ReportFlag.NoNetwork)) return "Контрольные сайты не ответили. Проверьте подключение и повторите замер.";
  // The collector groups by the UTC day of arrival, even for an old file.
  if (report.ts.slice(0, 10) !== now.toISOString().slice(0, 10) || Date.parse(report.ts) > now.getTime()) {
    return "На карту можно отправить только сегодняшний замер по UTC. Проверьте часы или сделайте новый замер.";
  }
  return "";
}
