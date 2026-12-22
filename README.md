# upcheck

Uptime monitoring for a small business. It checks your websites, ports and DNS records every minute, alerts Slack, Discord or any webhook when one goes down and again when it recovers, and gives your customers a public status page. Node.js 22 and MongoDB 8.0, with one dependency: the MongoDB driver.

**[Click through the demo](https://leonard-ccna.github.io/upcheck/)**: a saved copy with a made-up Nairobi online shop and 90 days of history. To use it for real, [run it](#run-it) with Docker, or try it in memory with `npm run demo`.

![The monitors page: eight monitors with their status, the last hour's response times, uptime for 24 hours and 30 days, and days left on each certificate. The supplier portal is down and its row is tinted red](docs/images/dashboard.png)

## What it does

- **Three kinds of check.** A website or API: the status code you expect (like `200-399` or `200,301`), optionally text the page must contain, redirects, response time and days left on the TLS certificate. A port: does something answer, like a mail or database server. A DNS record: does the name resolve, optionally to the value you expect.
- **No false alarms from one blip.** A monitor is only called down after a number of failed checks in a row (two by default). The incident starts at the first failure, so the downtime shown is the real downtime.
- **Alerts** go to Slack, Discord or any URL as JSON, signed with HMAC-SHA256 if you set a secret, when a monitor goes down, when it comes back (with how long it was down), every so often while it stays down if you ask for reminders, and once a day while a certificate is close to expiring. Failed deliveries are retried, and every attempt is logged on the settings page.
- **Maintenance windows**, one-off or weekly ("every Sunday 02:00 for an hour"). Checks still run and are recorded, but nothing alerts, no incident opens, and that time doesn't count against uptime.
- **A public status page** with a headline ("All systems operational"), 90-day uptime bars per service, planned maintenance and the last two weeks' incidents. You choose which monitors appear on it and how they're grouped. Internal ones stay internal.
- **Each monitor's page** has a 24-hour response time chart with outages shaded, uptime for 24 hours, 7 and 30 days, average and 95th-percentile response, incidents and the latest checks.
- **Live updates**: the monitors page updates as checks finish, without reloading.
- **A JSON API** for adding, reading and removing monitors from scripts, and a public `/api/status` for embedding your status elsewhere.

![One monitor: down for 26 minutes with HTTP 503, its 24-hour response chart with the outage shaded red, 90 daily bars, the incidents and the latest checks](docs/images/monitor.png)

## How uptime is counted

Every check is saved, and also added to a per-day roll-up for that monitor: how many checks, how many were up, slow, down or in maintenance, the total response time and a histogram of response times. Raw checks are kept for 14 days (a MongoDB TTL index deletes older ones); roll-ups are kept for good. So the charts for the last day use raw checks, and everything longer, up to the 90-day bars, reads at most 90 small documents per monitor.

- **Uptime** is answered checks over all checks, leaving out maintenance. Percentages are rounded down, so 99.996% shows as 99.99%, never as 100%.
- **The 95th percentile** comes from the histogram, so it's reported as the bucket it falls in, like "750 ms". Exact percentiles over 30 days would mean keeping every check for 30 days.
- **Days** are calendar days in your time zone (Africa/Nairobi by default), not in UTC, so "today" ends at your midnight.
- Roll-ups are updated with a single atomic `$inc` per check, so two checks finishing at once can't lose a count.

## Security

- **One admin password**, hashed with scrypt. You can give upcheck the hash (`npm run hash-password`) so the password itself never sits in the environment. Ten wrong passwords from one address in 15 minutes and it has to wait.
- **Sessions** are signed cookies (HMAC-SHA256), HttpOnly and SameSite=Lax, marked Secure behind HTTPS, and replaced with a new one at login. They last 12 hours.
- **CSRF**: every form carries a token tied to the session, and every POST without the right one is refused.
- **Escaping**: pages are built with a small `html` template tag that escapes every value unless it's marked safe, so there's one way to build a page and it's the safe one. A Content-Security-Policy forbids inline scripts and styles anyway.
- **The API** needs a bearer token of at least 24 characters, compared in constant time. With no token set, the API is off.
- Login redirects only go to pages on this site. Static files come from a fixed list. Request bodies are capped at 64 KB.
- upcheck can check internal addresses (your VPN, your payroll server), because that's often the point. So only the admin can add monitors, and the status page only shows the ones marked public.

## Run it

With Docker, this starts MongoDB and upcheck:

```bash
cp .env.example .env      # then set ADMIN_PASSWORD (or ADMIN_PASSWORD_HASH) and SESSION_SECRET
docker compose up -d --build
```

Open http://localhost:3000 and log in. The public status page is at `/status`.

To try it without MongoDB or any setup, with the demo shop (you need Node.js 22 or newer):

```bash
npm install
npm run demo
```

It prints a one-off password. Everything is kept in memory and goes when you stop it. The demo's sites are made up, so its checks are simulated rather than sent anywhere.

| Setting | What it does |
|---|---|
| `ADMIN_PASSWORD` or `ADMIN_PASSWORD_HASH` | The admin password (12 characters or more), or its scrypt hash. One is required. |
| `SESSION_SECRET` | Signs sessions. Without it, a random one is used and everyone is logged out on restart. |
| `MONGO_URL`, `MONGO_DB` | Where to keep everything. Without `MONGO_URL`, upcheck keeps it in memory, for trying it out only. |
| `API_TOKEN` | Turns on the JSON API. 24 characters or more. |
| `TIMEZONE` | For days, charts and weekly maintenance. Default `Africa/Nairobi`. |
| `PUBLIC_URL` | upcheck's address, for links in alerts. |
| `SECURE_COOKIES` | `true` when upcheck is served over HTTPS. |
| `CHECK_CONCURRENCY` | How many checks run at once. Default 8. |
| `PORT`, `HOST` | Default `3000` on `0.0.0.0`. |

The API, with `Authorization: Bearer <token>`:

```bash
curl -H "Authorization: Bearer $API_TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Online shop","type":"http","target":"https://shop.example.co.ke","keyword":"Add to cart"}' \
  http://localhost:3000/api/monitors
```

`GET /api/monitors` lists them, `GET /api/monitors/:id` adds uptime figures, `DELETE /api/monitors/:id` removes one. `GET /api/status` is public and needs no token.

## How it's built

```
src/
  checks/      runCheck(monitor): HTTP, TCP and DNS checks. Never throws; failures become readable messages
  monitor/     state.js (the up/down state machine, pure), stats.js (roll-ups, uptime, percentiles),
               maintenance.js, validate.js, scheduler.js (timers, jitter, a concurrency limit)
  notify/      webhook.js: Slack, Discord and JSON payloads, signing and retries
  store/       memory.js and mongo.js, the same interface, tested by the same contract tests
  web/         app.js (routes on plain node:http), auth.js, html.js, views/ (pages and SVG charts drawn on the server)
tools/         demo data, the Pages snapshot, hash-password, the Docker smoke test
```

- **No web framework.** Routing, forms, cookies, sessions and CSRF are a few hundred lines on `node:http`, which was the point: to see what a framework does for you. Charts are SVG drawn on the server, so pages work without JavaScript; the only script adds live updates.
- **The state machine is pure.** `applyResult(monitor, previousState, checkResult, now, inMaintenance)` returns the new state, the events to alert on, and which incident to open or close. All the rules (retries, recovery, maintenance, certificate warnings) are tested without timers, a network or a database.
- **Storage is behind one interface**, so the same contract tests run against the in-memory store and against real MongoDB in CI.
- **The demo history isn't faked in the database.** 90 days of simulated checks are played through the real scheduler with a moving clock, so incidents and roll-ups come out exactly as real monitoring would make them.

## Tests

`npm test` runs 66 tests with Node's built-in test runner:

- the state machine: retries, recovery, incidents starting at the first failure, maintenance, certificate warnings once a day
- roll-ups, uptime, percentiles and the 90-day bars, including time-zone day boundaries and weekly maintenance across midnight
- real HTTP and TCP checks against local servers: status ranges, keywords, redirects, timeouts (including a server that drips a byte at a time), endless responses, refused connections; and DNS lookups that fail cleanly
- the store contract, against both stores
- the scheduler and alerts: retries on 5xx, none on 4xx, signatures
- the web app over real HTTP: login, a fresh session at login, tampered cookies, CSRF (missing, forged and from another session), open redirects, escaping, the API token, the status page hiding private monitors, path traversal, and the login throttle

CI runs them on Node 22 and 24, again against MongoDB 8.0, and then starts the Docker Compose stack, adds a monitor through the API, waits for it to be checked and come up, restarts the app and checks the monitor is still there.

## What I practised

- **Node.js** without a framework: streams and request bodies, cookies, Server-Sent Events, timers and graceful shutdown.
- **MongoDB**: document design for time series (raw checks plus daily roll-ups), compound and TTL indexes, atomic `$inc`/`$max` upserts and handling the duplicate-key race on upsert.
- **Networking** from the CCNA and Google IT Support courses, used for real: what a TCP handshake failure looks like (refused versus timed out), DNS record types, TLS certificates, HTTP status codes and redirects.
- **Security**: password hashing, signed sessions, CSRF, output escaping, CSP and HMAC-signed webhooks.
- **Testing** logic separately from I/O, and running the same tests against two implementations.

## Known limits

- One admin account. There are no separate users or roles.
- Checks run from one place, so if upcheck's own connection drops, everything looks down. Running a second copy somewhere else is the usual fix.
- Incidents are recorded automatically; there's no way to write updates on them for customers.
- Alerts are webhooks only (Slack, Discord or your own endpoint). There's no email or SMS.

## Licence

MIT. The Archivo font is under the SIL Open Font License ([`src/web/public/OFL.txt`](src/web/public/OFL.txt)).
