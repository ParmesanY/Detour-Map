<div align="center">

# Detour Map

**What is blocked in Russia, by which ISP, in which region, and how — and what gets through.**

A crowdsourced block map, a diagnostic tool and a shared database of DPI bypass strategies.

[![CI](https://github.com/ParmesanY/Detour-Map/actions/workflows/ci.yml/badge.svg)](https://github.com/ParmesanY/Detour-Map/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/code-MIT-blue.svg)](LICENSE)
[![Data: CC BY 4.0](https://img.shields.io/badge/data-CC%20BY%204.0-lightgrey.svg)](#data-and-licenses)

[**Open the map**](https://detour-map-collector.detour-map-collector.workers.dev) ·
[Mirror on GitHub Pages](https://parmesany.github.io/Detour-Map/) ·
[По-русски](README.ru.md)

</div>

---

Most block lists say *that* a site is blocked. Detour Map measures *how*: a DNS stub, a dead IP address, DPI cutting
the TLS handshake by site name (SNI), the "16 KB freeze" on foreign hosting, a dropped QUIC, throttling. Then it goes one
step further: it finds a bypass strategy that works on your ISP, and shares it, so the next person on the same ISP
gets an answer in seconds instead of minutes of trial and error.

It is part of the [Detour](https://github.com/ParmesanY/Detour) family: the Detour client for Windows measures for the
map (opt-in) and uses the probe library from this repository.

## Three tools, one loop

```mermaid
flowchart LR
    T["<b>trace</b><br/>how is this site blocked?"] --> U["<b>tune</b><br/>which strategy gets through?"]
    U -- "--share" --> R[("<b>registry</b><br/>strategies × ISP")]
    R -- "--registry" --> U
    P["<b>probe</b><br/>36 sites, every vector"] --> M[("<b>map</b><br/>regions × ISPs × days")]
```

| | What it does | Where |
|---|---|---|
| **probe** | Measures ~36 sites and hosts (DNS, TCP, TLS/SNI, 16 KB freeze, QUIC, throttling) and sends an anonymous report to the map | `detour-probe`, Detour |
| **trace** | Takes one site apart: which vector blocks it and what helps, as a colored report, JSON or Markdown for a bug report | `detour-probe trace <site>` |
| **tune** | Picks a working [zapret](https://github.com/bol-van/zapret) (winws) or [ByeDPI](https://github.com/hufrea/byedpi) strategy, guided by the trace | `detour-probe tune <site>` |
| **registry** | Which strategies work for which ISP; every hint is re-checked locally before it is used | `GET /v1/strategies` |
| **map** | The public site: shares of blocked probes by region, ISP and day, plus other open sources | [the map](https://detour-map-collector.detour-map-collector.workers.dev) |

**Compare a region with the whole country.** Pick a region on the map, in the selector or in the table.
The comparison uses the same period and connection type for both shares. The service list, ISPs and
history chart follow the region, which stays in the URL even when data is sparse. A dash means there
are too few measurements to publish. OONI and VPN protocol results are countrywide.

**[Compare ISPs over 90 days](https://parmesany.github.io/Detour-Map/?t=youtube&asn=12389&asn=8359&period=90).**
Choose up to four networks in the table or search by name or network number (ASN) above the chart.
Select a name in the legend to highlight its line or × to remove it. Each network has its own `asn` in the URL.
The selection affects the chart, daily table and ranking of selected networks.

Choose the last 7, 14, 30 or 90 days independently of the map window.
Custom dates can cover any part of the last 90 days, including both endpoints. Days follow UTC.
Today's counts are partial. Links preserve the rolling period (for example `period=90`) or fixed dates (`from` and `to`).
The chart defaults to 30 days. Each percentage uses all available measurements for that network within the selected period.
Enable [Only shared days](https://parmesany.github.io/Detour-Map/?t=youtube&asn=12389&asn=8359&asn=31213&period=90&common=1)
to limit the chart, percentages and table to dates with measurements for every selected network.
The count beside the checkbox shows how many days qualify. Links preserve this setting (`common=1`).
Hover or tap to see daily values. Skipped dates leave gaps in the chart. When both sources are available,
the Detour and OONI buttons switch all lines together.

Detour's blocked share follows the region and connection type. OONI appears only with the whole country
and all connection types selected. Its line includes anomalies and confirmed blocks for the chosen network
on days with at least five measurements. An anomaly alone cannot establish blocking.

**[ISP ranking over 90 days](https://parmesany.github.io/Detour-Map/?t=youtube&period=90&rank=ooni&coverage=100).**
Choose «Рейтинг» in the provider panel to rank networks for the service and dates shown on the chart.
Lower shares come first. Click «Доля» to reverse the order. Click «Изм., п. п.» to [sort by change](https://parmesany.github.io/Detour-Map/?t=youtube&rank=ooni&sort=change&coverage=50),
starting with the largest decrease. Click again to see the largest increase first.
For ties to the nearest 0.1 percentage point, the larger sample in the selected period comes first.

«Изм., п. п.» compares each network with the immediately preceding period of equal length. A rise from 12% to 15%
shows as +3 percentage points with the previous share underneath. A dash means there is too little data to compare.
Both periods use the same source, region and connection type. Shared days are calculated separately for each period.

«Дни с замерами» requires measurements on at least one day, 50%, 70% or all days of the period.
The minimum rounds up, so 70% of a week requires 5 days. To show a change, the previous period must also meet the threshold.
When sorted by change, networks without a comparison appear last without a rank.

Choose Detour or OONI for the overall ranking.
Search by name or ASN without changing the ranks. Click a network to add it to the chart.
The [ranking of selected networks](https://parmesany.github.io/Detour-Map/?t=youtube&asn=12389&asn=8359&asn=31213&period=90&rank=selected&common=1)
uses the chart's source and shared-day setting. Links preserve the ranking view, coverage filter and sort order.

## Quick start

[**Check my network in the browser**](https://parmesany.github.io/Detour-Map/check/). Choose the sites and start
the check. The browser waits up to eight seconds for a response. Even an error page can respond.
A missing response alone cannot establish the cause of an outage.

For details, run `detour-probe --net home` or `detour-probe --net mobile`. Open `detour-probe-report.json`
on the same page for a local review. To contribute a measurement from today (UTC), inspect the payload
and confirm submission from the same network with VPN and proxy off. The page strips DNS answer addresses
and unrelated fields.

**Download** [detour-probe](https://github.com/ParmesanY/Detour-Map/releases/latest) for Windows or Linux: no install, no .NET
needed, checksums in `SHA256SUMS.txt`. Run it from a terminal: `detour-probe trace x.com`. Nothing is sent anywhere unless
you ask for it.

Or run from source with the [.NET 10 SDK](https://dotnet.microsoft.com/download):

```sh
# How exactly is a site blocked, and what helps?
dotnet run --project probe/Detour.NetProbe.Cli -- trace x.com

# The same as Markdown, ready for a GitHub issue or a forum post
dotnet run --project probe/Detour.NetProbe.Cli -- trace rutracker.org --markdown

# Find a zapret strategy (run as administrator; stop any running zapret first)
dotnet run --project probe/Detour.NetProbe.Cli -- tune rutracker.org --winws C:\zapret\bin\winws.exe

# ByeDPI needs no admin rights; --registry tries what worked for others on your ISP first
dotnet run --project probe/Detour.NetProbe.Cli -- tune x.com --byedpi C:\byedpi\ciadpi.exe \
    --registry https://detour-map-collector.detour-map-collector.workers.dev --share

# Measure every target and send the report to the map
dotnet run --project probe/Detour.NetProbe.Cli -- --net home --send https://detour-map-collector.detour-map-collector.workers.dev
```

<details>
<summary><b>Example: <code>trace</code> and <code>tune</code> on a site blocked by SNI</b></summary>

```text
trace: DPI by site name (SNI)

  This starts winws.exe (the WinDivert driver) up to 10 times, for TCP 443 to rutracker.org only,
  on network card "Ethernet". Other traffic is untouched; winws is stopped at the end.
  Continue? [y/N] y

  strategy                 result   time
  no bypass                0/2      timeout
  fake-ts                  2/2      620 ms

  Note: DPI reassembled the split ClientHello in the trace: plain splits are skipped, fakes go first.

  Best: fake-ts
  --filter-tcp=443 --hostlist-domains=rutracker.org --dpi-desync=fake --dpi-desync-repeats=6 --dpi-desync-fooling=ts --dpi-desync-fake-tls="%BIN%tls_clienthello_www_google_com.bin"
```

</details>

## What gets measured

| Vector | How it is told apart | What helps |
|---|---|---|
| DNS substitution | The ISP's resolver vs DoH (1.1.1.1, 8.8.8.8): a stub, NXDOMAIN or other addresses | Encrypted DNS |
| IP block | TCP to the real address fails, with any name | VPN |
| DPI by name (SNI) | TLS with the real name is cut, the same address with a neutral name works, and the name is cut on an unrelated server too | zapret, ByeDPI, VPN |
| Segment reassembly | A ClientHello split into TCP segments gets through or not | Picks between split and fake strategies |
| 16 KB freeze | The transfer stops after ~16 KB on foreign hosting (Cloudflare, Hetzner, OVH…) | Sometimes fake+split, always a VPN |
| Stall, throttling | Silence after the handshake; data far below normal speed | Depends |
| QUIC | A QUIC handshake to the same address | Falling back to TCP |
| Block page | Plain HTTP answers with the ISP's stub or HTTP 451 | HTTPS |

Every connection is bound to the physical network card, so a running VPN doesn't hide the ISP. A running DPI bypass
would, so reports made with one are refused.

## Privacy

- **No IP addresses are stored.** The collector uses the address only to learn the ISP (ASN) and region from
  Cloudflare, and to make a pseudonym for the day: an HMAC with a random salt that is deleted when the day ends.
  Pseudonyms are cleared after two days, raw reports after 30.
- **Daily threshold.** Only daily groups with at least three distinct IP pseudonyms contribute to published results. The site counts measurements. The API field `reporters` sums daily counts and cannot identify unique people across days.
- **No site names you didn't choose to share.** Tune results carry a site only if it is in the public
  [target list](spec/targets.json).
- **The map loads no third-party analytics, fonts or map tiles.** The separate network check contacts the selected
  sites only after you start it. The sites see your connection's IP. The browser sends HEAD requests without cookies
  and keeps these results in the current tab.

## Data and licenses

| | License |
|---|---|
| Code | [MIT](LICENSE) |
| The map's aggregated data (`/v1/*`) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| [OONI](https://ooni.org/) Web Connectivity, 7 full days for the summary, 90 days for the chart and 90 more for comparison | [CC BY-NC-SA 4.0](https://github.com/ooni/license), shown separately and attributed |
| Network names | [RIPE NCC](https://ftp.ripe.net/ripe/asnames/) |
| Connectivity outages by region ([IODA](https://ioda.inetintel.cc.gatech.edu/), Georgia Tech), the map's fallback layer | attributed; IODA publishes no data license, we show derived hours and link back |
| RKN register status ([antifilter.download](https://antifilter.download/) export) | facts from a public register |
| Event timeline ([spec/events.json](spec/events.json)) | each event links its source |
| Region borders ([Natural Earth](https://www.naturalearthdata.com/)) | public domain |

Other sources are never mixed into our verdicts: each has its own method, so each is its own layer.

## API

Everything is open and CORS-enabled.

| Endpoint | |
|---|---|
| `GET /v1/targets` | What is measured |
| `GET /v1/summary?days=1\|7\|30&net=home\|mobile[&region=MOW]` | Every target, nationwide or in the selected region |
| `GET /v1/map?target=youtube` | One target by region |
| `GET /v1/isps?target=youtube&region=MOW` | One target by ISP |
| `GET /v1/history?target=youtube&days=90&asn=12389&region=MOW&net=home` | One target over 1–90 days with optional ISP, region and connection filters |
| `GET /v1/strategies?engine=winws\|byedpi[&asn=N][&target=ID]` | Strategies that work for an ISP (the asking connection's ISP by default) |
| `POST /v1/report`, `POST /v1/strategies` | Reports from the probe and from tune |

For `/v1/isps` and `/v1/history`, `to=YYYY-MM-DD` sets the inclusive UTC end date, defaulting to today.
Each request covers 1–90 days within the last 180 days.

## Repository

```text
probe/Detour.NetProbe         measurement library: probe, trace, tune, registry client (shared with Detour)
probe/Detour.NetProbe.Cli     detour-probe (native AOT)
probe/Detour.NetProbe.Tests   TUnit tests
collector/                    Cloudflare Worker + D1: ingest, aggregates, API, static site
site/public                   the map: plain HTML/CSS/JS, pre-projected SVG regions
site/tools                    region geometry builder, other-sources fetcher
spec/                         targets, events, verdict and strategy-key cases shared by C# and TypeScript
docs/PLAN.md                  design and roadmap (in Russian)
```

<details>
<summary><b>Run the collector and the site locally</b></summary>

```sh
cd collector
npm install
npm run db:migrate:local
npm run seed:local     # invented numbers, local database only
npm run dev            # http://localhost:8787
npm test               # vitest in workerd against a local D1
npm run test:check     # build the map and test /check/ without live network probes
node --test ../site/test/history.test.mjs  # ISP filters and OONI aggregation
```

For static hosting, run `npm run build:check` in `collector` before publishing `site/public`.
Wrangler and GitHub Pages do this automatically. The build bundles `site/app.js` with the target list and region shapes.
The map and public data remain usable when the collector is unreachable. The check page shares its validator and classifier with the collector.
To refresh external data, run `node site/tools/fetch-external.mjs` at the repository root.
Publish `data/external.json` with the matching files under `data/history/`.
For interface-only pushes, Pages can reuse a complete snapshot from the same UTC day.
Daily runs fetch the last seven complete days and today from OONI, keeping older days from a verified snapshot for the same domain.
Manual runs and runs without a matching snapshot fetch the full 180 days.
If OONI queries fail or history files are missing, the previous site stays live.

Deploying your own instance: `npx wrangler login --device`, `npx wrangler d1 create detour-map` (put the id into
`wrangler.jsonc`), `npx wrangler d1 migrations apply detour-map --remote`, `npx wrangler deploy`.

</details>

## Status

The probe, trace, tune, the registry and the map work; the instance above is a test stand. Next: Detour applies
strategies from the registry on its own, other countries' target lists, a Linux build for routers. See
[docs/PLAN.md](docs/PLAN.md).

Detour Map is a measurement tool. It reports what networks do; it doesn't run anything on your computer unless you
ask (`tune` asks again before it starts winws).
