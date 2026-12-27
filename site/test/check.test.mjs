import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sites, checkSite, review, shareBlock } from "../public/check/model.js";

const now = new Date("2026-12-27T13:15Z");
const base = {
  v: 1, client: "probe-cli/0.1.0", targets_ver: 1, net: "home", ts: "2026-12-27T12:00Z",
  env: { vpn_adapter: false, dpi_bypass: false, nic: true },
  results: [{ t: "telegram", tcp: "ok", tls: "timeout", tls_ctrl: "ok" }],
};
const load = (fields) => review(JSON.stringify({ ...base, ...fields }));

test("the map entry point includes its own regions, targets and history code", () => {
  const read = (file) => readFileSync(new URL("../public/" + file, import.meta.url), "utf8");
  const entry = read("index.html").match(/<script type="module" src="([^"?]+)/)[1];
  const app = read(entry);
  assert.doesNotMatch(app, /^import\b/m);
  assert.match(app, /"YouTube"/);
  assert.ok(app.includes(JSON.parse(read("regions.json")).regions[0].d));
  assert.ok(app.includes("history-provider"));
});

test("browser requests are limited to known sites and omit cookies, referrer and cache", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async () => ({ type: "opaque", status: 0 }));
  const { signal } = new AbortController();
  await assert.rejects(checkSite("example.org", signal));
  assert.equal(request.mock.callCount(), 0);
  for (const site of sites) {
    const result = await checkSite(site.id, signal);
    assert.equal(result.status, "response");
    assert.ok(result.ms >= 0);
    assert.deepEqual(request.mock.calls.at(-1).arguments, [`https://${site.host}/`, {
      method: "HEAD", mode: "no-cors", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", signal,
    }]);
  }
});

test("cancel, timeout and network failure remain distinct", async (t) => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  const result = async (signal) => (await checkSite("youtube", signal)).status;
  assert.equal(await result(new AbortController().signal), "failed");
  assert.equal(await result(AbortSignal.abort()), "cancelled");
  assert.equal(await result(AbortSignal.abort("timeout")), "timeout");
});

test("the dedicated page and the Worker policy allow the same fixed hosts", () => {
  const read = (file) => readFileSync(new URL("../public/" + file, import.meta.url), "utf8");
  const policy = read("check/index.html").match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.ok(read("_headers").includes(`Content-Security-Policy: ${policy}; frame-ancestors 'none'`));
  assert.deepEqual(policy.match(/connect-src ([^;]+)/)[1].split(" "), [
    "'self'", "https://detour-map-collector.detour-map-collector.workers.dev", ...sites.map((site) => "https://" + site.host),
  ]);
  assert.ok(!read("index.html").includes("https://www.youtube.com"));
});

test("only known measurements and allowed fields reach the preview and payload", () => {
  const data = load({
    comment: "private", env: { ...base.env, deviceName: "private" },
    results: [{ ...base.results[0], dns_ip: "192.168.1.1", extra: "private" }, { t: "unknown" }],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(data.report)), base);
  assert.deepEqual(data.rows.map((row) => [row.target.name, row.verdicts]), [["Telegram", ["sni"]]]);
  assert.equal(shareBlock(data, now), "");
});

test("bad files, unknown targets, duplicate targets and impossible dates are rejected", () => {
  assert.throws(() => review("{"));
  for (const patch of [{ v: 2 }, { ts: "2026-02-31T12:00Z" }, { results: [] }, { results: [{ t: "unknown" }] },
    { results: [...base.results, ...base.results] }, { results: [{ t: "telegram", tcp: "<script>" }] }]) {
    assert.throws(() => load(patch));
  }
});

test("re-check sharing eligibility at submission, including the UTC day boundary", () => {
  assert.ok(shareBlock(load({}), new Date("2026-12-28T00:00Z")));
  assert.ok(shareBlock(load({ ts: "2026-12-27T14:00Z" }), now));
  assert.ok(shareBlock(load({ env: { ...base.env, dpi_bypass: true } }), now));
  assert.ok(shareBlock(load({ env: { vpn_adapter: true, nic: false } }), now));
  assert.ok(shareBlock(load({ results: [{ t: "vk", tcp: "timeout" }] }), now));
});
