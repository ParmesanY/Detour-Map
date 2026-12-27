<div align="center">

# Detour Map

**Что блокируют в России, у какого провайдера, в каком регионе и как — и что проходит.**

Народная карта блокировок, инструмент диагностики и общая база стратегий обхода DPI.

[![CI](https://github.com/ParmesanY/Detour-Map/actions/workflows/ci.yml/badge.svg)](https://github.com/ParmesanY/Detour-Map/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/code-MIT-blue.svg)](LICENSE)
[![Data: CC BY 4.0](https://img.shields.io/badge/data-CC%20BY%204.0-lightgrey.svg)](#данные-и-лицензии)

[**Открыть карту**](https://detour-map-collector.detour-map-collector.workers.dev) ·
[Зеркало на GitHub Pages](https://parmesany.github.io/Detour-Map/) ·
[English](README.md)

</div>

---

Списки блокировок говорят, *что* сайт заблокирован. Detour Map меряет, *как*: заглушка в DNS, мёртвый IP-адрес,
DPI, рвущий TLS по имени сайта (SNI), «заморозка 16 КБ» на зарубежных хостингах, сброшенный QUIC, замедление.
И идёт на шаг дальше: подбирает стратегию обхода, которая работает у вашего провайдера, и делится ею — следующий
человек у того же провайдера получает ответ за секунды, а не после минут перебора.

Проект из семьи [Detour](https://github.com/ParmesanY/Detour): клиент Detour для Windows по желанию присылает замеры
на карту и использует библиотеку зонда из этого репозитория.

## Три инструмента, один круг

```mermaid
flowchart LR
    T["<b>trace</b><br/>как заблокирован сайт?"] --> U["<b>tune</b><br/>какая стратегия проходит?"]
    U -- "--share" --> R[("<b>registry</b><br/>стратегии × провайдер")]
    R -- "--registry" --> U
    P["<b>probe</b><br/>36 сайтов, все векторы"] --> M[("<b>карта</b><br/>регионы × провайдеры × дни")]
```

| | Что делает | Где |
|---|---|---|
| **probe** | Меряет ~36 сайтов и хостингов (DNS, TCP, TLS/SNI, заморозка 16 КБ, QUIC, замедление) и анонимно отправляет отчёт на карту | `detour-probe`, Detour |
| **trace** | Разбирает один сайт: каким способом блокируют и что поможет; цветной отчёт, JSON или Markdown для баг-репорта | `detour-probe trace <сайт>` |
| **tune** | Подбирает рабочую стратегию [zapret](https://github.com/bol-van/zapret) (winws) или [ByeDPI](https://github.com/hufrea/byedpi) с учётом trace | `detour-probe tune <сайт>` |
| **registry** | Какие стратегии работают у какого провайдера; каждая подсказка перед применением проверяется локально | `GET /v1/strategies` |
| **карта** | Публичный сайт: доля замеров с блокировкой по регионам, провайдерам и дням, плюс другие открытые источники | [карта](https://detour-map-collector.detour-map-collector.workers.dev) |

**Сравнить свой регион со страной.** Выберите регион на карте, в списке или в таблице. Сводка сопоставит
доли замеров с блокировкой за один и тот же период для выбранного типа подключения. Список сервисов,
провайдеры и график истории покажут данные региона. Выбор сохраняется в ссылке даже при нехватке
замеров. Прочерк означает, что данных недостаточно. Данные OONI и статистика протоколов VPN относятся ко всей стране.

**[Сравнение провайдеров за 90 дней](https://parmesany.github.io/Detour-Map/?t=youtube&asn=12389&asn=8359&period=90).**
Нажмите на названия провайдеров в таблице или выберите «Сравнить» над графиком и найдите сеть по названию или номеру (ASN).
Можно выбрать до четырёх сетей. Нажмите на название в легенде, чтобы выделить линию, или на ×, чтобы убрать сеть.
В ссылке сохраняется отдельный параметр `asn` для каждой сети. Выбор влияет только на историю.

Для графика можно выбрать последние 7, 14, 30 или 90 дней независимо от периода карты.
В режиме «Свои даты» доступны любые даты за последние 90 дней, включая обе границы. Дни считаются по UTC.
Сегодняшние данные неполные. Ссылка сохраняет длительность (например, `period=90`) или точные даты (`from` и `to`).
По умолчанию график охватывает 30 дней.
По умолчанию процент у каждой сети рассчитан по всем её доступным замерам за выбранный период.
Включите [«Только общие дни»](https://parmesany.github.io/Detour-Map/?t=youtube&asn=12389&asn=8359&asn=31213&period=90&common=1),
чтобы график, проценты и таблица учитывали только даты с замерами у всех выбранных сетей.
Счётчик рядом с флажком показывает, сколько таких дней в периоде. Ссылка сохраняет этот выбор (`common=1`).
При наведении или касании видны значения за день. Пропущенные даты остаются разрывами на графике.
Если есть данные обоих источников, кнопки Detour и OONI переключают источник сразу для всех линий.

Доля блокировок Detour учитывает регион и тип подключения. Линия OONI доступна при выборе всей страны
и любого подключения. Она показывает долю аномалий и подтверждённых блокировок в сети провайдера
за дни с пятью и более замерами. Сама по себе аномалия не доказывает блокировку.

## Быстрый старт

[**Проверить мою сеть в браузере**](https://parmesany.github.io/Detour-Map/check/). Выберите сайты и запустите
проверку. Браузер ждёт ответа до 8 секунд. Ответить может и страница с ошибкой. По отсутствию ответа
нельзя установить причину сбоя.

Для подробной проверки запустите `detour-probe --net home` или `detour-probe --net mobile`.
Откройте на той же странице файл `detour-probe-report.json`. Отчёт разбирается локально.
Чтобы поделиться сегодняшним замером по UTC, посмотрите состав данных и подтвердите отправку из той же сети
без VPN и прокси. Адреса из ответов DNS и посторонние поля исключаются.

**Скачайте** [detour-probe](https://github.com/ParmesanY/Detour-Map/releases/latest) для Windows или Linux: без установки, .NET не
нужен, контрольные суммы в `SHA256SUMS.txt`. Запуск из терминала: `detour-probe trace x.com`. Ничего никуда не
отправляется, пока вы не попросите.

Или из исходников, нужен [.NET 10 SDK](https://dotnet.microsoft.com/download):

```sh
# Как именно заблокирован сайт и что поможет?
dotnet run --project probe/Detour.NetProbe.Cli -- trace x.com

# То же в Markdown — сразу для issue на GitHub или форума
dotnet run --project probe/Detour.NetProbe.Cli -- trace rutracker.org --markdown

# Подобрать стратегию zapret (от администратора; запущенный zapret сначала остановить)
dotnet run --project probe/Detour.NetProbe.Cli -- tune rutracker.org --winws C:\zapret\bin\winws.exe

# ByeDPI не нужны права администратора; --registry сначала пробует то, что сработало у других на вашем провайдере
dotnet run --project probe/Detour.NetProbe.Cli -- tune x.com --byedpi C:\byedpi\ciadpi.exe \
    --registry https://detour-map-collector.detour-map-collector.workers.dev --share

# Замерить все цели и отправить отчёт на карту
dotnet run --project probe/Detour.NetProbe.Cli -- --net home --send https://detour-map-collector.detour-map-collector.workers.dev
```

<details>
<summary><b>Пример: <code>trace</code> и <code>tune</code> на сайте, заблокированном по SNI</b></summary>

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

## Что меряется

| Вектор | Как отличается | Что помогает |
|---|---|---|
| Подмена DNS | DNS провайдера против DoH (1.1.1.1, 8.8.8.8): заглушка, «домена нет» или другие адреса | Шифрованный DNS |
| Блок по IP | TCP до настоящего адреса не проходит с любым именем | VPN |
| DPI по имени (SNI) | TLS с настоящим именем рвётся, тот же адрес с нейтральным именем работает, имя режется и на постороннем сервере | zapret, ByeDPI, VPN |
| Сборка сегментов | Проходит ли ClientHello, разрезанный на TCP-сегменты | Выбор между split- и fake-стратегиями |
| Заморозка 16 КБ | Передача замирает после ~16 КБ на зарубежных хостингах (Cloudflare, Hetzner, OVH…) | Иногда fake+split, всегда VPN |
| Тишина, замедление | Ответа нет после рукопожатия; скорость в разы ниже нормы | По ситуации |
| QUIC | Рукопожатие QUIC на тот же адрес | Откат на TCP |
| Страница-заглушка | Обычный HTTP отвечает заглушкой провайдера или HTTP 451 | HTTPS |

Каждое соединение привязано к физической сетевой карте, поэтому запущенный VPN не прячет провайдера. Запущенный
обход DPI прячет, поэтому отчёты, сделанные с ним, не принимаются.

## Приватность

- **IP-адреса не хранятся.** Сборщик использует адрес только чтобы узнать у Cloudflare провайдера (ASN) и регион и
  сделать суточный псевдоним: HMAC со случайной солью, которая удаляется в конце дня. Псевдонимы стираются через два
  дня, сырые отчёты — через 30.
- **Суточный порог.** В статистику попадают только группы с замерами минимум с трёх разных IP-адресов
  за одни сутки. На сайте показано число замеров. Поле API `reporters` суммирует суточные счётчики и может учитывать один адрес несколько раз за период.
- **Никаких имён сайтов, которыми вы не делились.** Результаты tune содержат сайт, только если он есть в публичном
  [списке целей](spec/targets.json).
- **На карте нет сторонней аналитики, шрифтов и тайлов.** На странице проверки браузер обращается к выбранным сайтам
  только после запуска. Сайты видят IP соединения. Браузер отправляет запросы HEAD без cookie и оставляет результаты в этой вкладке.

## Данные и лицензии

| | Лицензия |
|---|---|
| Код | [MIT](LICENSE) |
| Агрегаты карты (`/v1/*`) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| Слой [OONI](https://ooni.org/) Web Connectivity, сводка за 7 полных дней и история за 90 | [CC BY-NC-SA 4.0](https://github.com/ooni/license), отдельно и с указанием источника |
| Названия сетей | [RIPE NCC](https://ftp.ripe.net/ripe/asnames/) |
| Сбои связи по регионам ([IODA](https://ioda.inetintel.cc.gatech.edu/), Georgia Tech) — запасной слой карты | с указанием источника; лицензию на данные IODA не публикует, показываем посчитанные часы и ссылку |
| Есть ли в реестре РКН (выгрузка [antifilter.download](https://antifilter.download/)) | факты из публичного реестра |
| Лента событий ([spec/events.json](spec/events.json)) | у каждого события ссылка на источник |
| Границы регионов ([Natural Earth](https://www.naturalearthdata.com/)) | public domain |

Чужие данные не смешиваются с нашими вердиктами: у каждого источника своя методика, поэтому у каждого свой слой.

## API

Всё открыто, CORS разрешён.

| Адрес | |
|---|---|
| `GET /v1/targets` | Что меряется |
| `GET /v1/summary?days=1\|7\|30&net=home\|mobile[&region=MOW]` | Все цели по стране или в выбранном регионе |
| `GET /v1/map?target=youtube` | Одна цель по регионам |
| `GET /v1/isps?target=youtube&region=MOW` | Одна цель по провайдерам |
| `GET /v1/history?target=youtube&days=90&asn=12389&region=MOW&net=home` | Одна цель за 1–90 дней. Провайдер, регион и тип сети необязательны |
| `GET /v1/strategies?engine=winws\|byedpi[&asn=N][&target=ID]` | Стратегии, работающие у провайдера (по умолчанию — у провайдера запроса) |
| `POST /v1/report`, `POST /v1/strategies` | Отчёты зонда и tune |

## Репозиторий

```text
probe/Detour.NetProbe         библиотека замеров: probe, trace, tune, клиент реестра (общая с Detour)
probe/Detour.NetProbe.Cli     detour-probe (native AOT)
probe/Detour.NetProbe.Tests   тесты TUnit
collector/                    Cloudflare Worker + D1: приём, агрегаты, API, статический сайт
site/public                   карта: чистые HTML/CSS/JS, заранее спроецированные SVG-регионы
site/tools                    сборка геометрии регионов, загрузка других источников
spec/                         цели, события, примеры вердиктов и ключей стратегий, общие для C# и TypeScript
docs/PLAN.md                  устройство и планы
```

<details>
<summary><b>Запустить сборщик и сайт локально</b></summary>

```sh
cd collector
npm install
npm run db:migrate:local
npm run seed:local     # выдуманные числа, только локальная база
npm run dev            # http://localhost:8787
npm test               # vitest в workerd на локальной D1
npm run test:check     # сборка карты и проверка страницы /check/ без сетевых замеров
node --test ../site/test/history.test.mjs  # фильтры истории и сводки OONI
```

Для статического хостинга выполните `npm run build:check` из `collector` перед публикацией `site/public`.
Wrangler и GitHub Pages делают это автоматически. При сборке в `site/app.js` включаются список целей и границы регионов.
Карта и открытые данные доступны даже при сбое сервера Detour. Страница проверки использует валидатор и классификатор сборщика.
Для обновления внешних данных выполните `node site/tools/fetch-external.mjs` из корня проекта.
Публикуйте `data/external.json` вместе с файлами `data/history/` из той же сборки.
При изменениях интерфейса Pages может взять полную выгрузку за текущие сутки по UTC.
При ежедневном обновлении Pages заново загружает у OONI последние семь полных дней и сегодня.
Более ранние дни берутся из проверенной выгрузки для того же домена. При ручном запуске или отсутствии
подходящей выгрузки загружаются все 90 дней. Если OONI недоступен или нет файлов истории, на сайте остаётся предыдущая версия.

Свой экземпляр: `npx wrangler login --device`, `npx wrangler d1 create detour-map` (id — в `wrangler.jsonc`),
`npx wrangler d1 migrations apply detour-map --remote`, `npx wrangler deploy`.

</details>

## Статус

Работают зонд, trace, tune, реестр стратегий и карта; экземпляр по ссылке выше — тестовый стенд. Дальше: Detour сам
применяет стратегии из реестра, списки целей для других стран, сборка для Linux и роутеров. Подробнее —
[docs/PLAN.md](docs/PLAN.md).

Detour Map — инструмент измерений. Он сообщает, что делают сети, и ничего не запускает на компьютере без спроса
(`tune` ещё раз спрашивает перед запуском winws).
