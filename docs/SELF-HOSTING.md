# Running SkimQuiz yourself

SkimQuiz is free and has no accounts, no ads and no tracking. Anyone can run their own copy. Pick the option that fits:

| | Classroom Wi-Fi hub | School or own server (recommended) | Your own Cloudflare account |
|---|---|---|---|
| Internet needed | No | Yes | Yes |
| Cost | Nothing | A spare PC, a Raspberry Pi or a small VPS | Free plan |
| HTTPS (encryption, sharing, homework links, graded homework, classes) | No | Yes | Yes |
| Live rooms | Yes | Yes | Yes |
| Data stays | On the teacher's laptop | On your server, encrypted with your `DATA_KEY` | In your Cloudflare account, encrypted with your `DATA_KEY` |

Why HTTPS matters: browsers turn encryption (WebCrypto) off on plain `http://` addresses. Without it, live rooms still work but are not end-to-end encrypted, and anything that needs encryption is unavailable: sharing, short homework links, **graded homework**, **class lists** and **Send to another device**.

## 1. Classroom Wi-Fi hub (no internet)

One computer runs the hub; everyone on the same Wi-Fi opens its address.

```bash
node lan-hub.mjs          # Node 18 or later; no npm install
```

It prints addresses such as `http://192.168.1.25:8787`. Allow Node through the firewall for private networks if asked. Use it only on a network you trust: plain http is readable by anyone on the same Wi-Fi.

## 2. School or own server with HTTPS (Docker)

You need a machine that stays on (an old PC, a Raspberry Pi 4 or a small VPS is plenty for a school) and, for a public address, a domain name pointing at it.

```bash
cd deploy
cp .env.example .env
openssl rand -base64 32          # paste the result after DATA_KEY= in .env
nano Caddyfile                   # put your domain instead of quiz.example.org
docker compose up -d
```

Caddy gets and renews the HTTPS certificate on its own. Open `https://your-domain` and you are done.

**No public domain (school network only):** use the `tls internal` block in `deploy/Caddyfile` with a local name such as `quiz.school.lan` (add it to the school's DNS or router). Caddy then issues its own certificate; install Caddy's root certificate (`docker compose exec caddy cat /data/caddy/pki/authorities/local/root.crt`) on the school's devices once, through your device management, so browsers trust it.

**Without Docker:** run `DATA_DIR=/var/lib/skimquiz DATA_KEY=... TRUST_PROXY=1 HOST=127.0.0.1 node lan-hub.mjs` under systemd (or any service manager) and put Caddy or nginx in front for HTTPS.

### Settings (environment variables)

| Variable | What it does |
|---|---|
| `DATA_KEY` | Encrypts saved results, homework settings, answer keys and class-list code checks on disk (AES-256-GCM). It also keys the student-code checks, so a stolen copy of the data cannot be used to guess codes. **Use a long random value (`openssl rand -base64 32`), never a password, and keep a copy somewhere safe**: without it the saved data cannot be read and class-list homework codes cannot be checked. |
| `DATA_DIR` | Where shared quizzes and saved results are kept (default: next to `lan-hub.mjs`; `/data` in Docker). |
| `--https` or `HTTPS=1` | Serve over https with a self-signed certificate the hub makes itself (kept in `DATA_DIR/hub-https/`, made again when the computer's addresses change). Plain `http://` on the same port is redirected. |
| `HTTPS_CERT`, `HTTPS_KEY` | Paths to your own certificate and key (PEM). Setting both turns https on. |
| `TRUST_PROXY=1` | Behind Caddy or nginx: rate limits use the visitor's address instead of the proxy's. Only set it when a proxy is in front. |
| `HOST` / `PORT` | Listen address and port (default `0.0.0.0:8787`; `8080` in Docker). |
| `ADMIN_TOKEN` | Lets you list and remove reported gallery quizzes (`GET /api/admin/reported`, header `x-admin-token`). |
| `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` | A TURN relay for picture downloads on networks that block direct connections (for example your own coturn). |
| `STUN_URLS` | STUN servers that help two phones find a direct route for big picture downloads. Default `stun:stun.cloudflare.com:3478`; your own (`stun:stun.example.org:3478`, comma separated) or `none`. On one Wi-Fi network none is needed. |
| `SHARE_TOTAL_MB` | Total space for shared quizzes (default 2048). |

### Backups and updates

- **Automatic:** the hub copies its results file (`boards.enc`, encrypted with `DATA_KEY`) into `DATA_DIR/backups` when it starts and every 6 hours (`BACKUP_EVERY_HOURS` to change), keeping the newest 28 (a week). To roll back: stop the hub, copy a snapshot over `boards.enc`, start it.
- **Full backup:** `npm run backup` (or `DATA_DIR=/path node scripts/backup.mjs`) writes `DATA_DIR/backups/skimquiz-full-<date>.tar.gz` with the results, their snapshots and the shared quizzes. Run it from cron or Task Scheduler for daily backups, and copy the archives off the machine now and then. Restore: stop the hub, `tar -xzf skimquiz-full-....tar.gz -C <DATA_DIR>`, start it. The archive is safe to store elsewhere because the results inside stay encrypted; keep `DATA_KEY` separately, since without it they cannot be read.
- **Docker:** the same, inside the volume (`docker compose exec skimquiz node scripts/backup.mjs` needs the scripts folder; simpler is `docker run --rm -v deploy_skimquiz-data:/data -v "$PWD":/b alpine tar czf /b/skimquiz-data.tgz /data`).
- **Update:** `git pull && docker compose up -d --build`. Saved data stays in the volume.
- Everything the server keeps expires by itself: live leaderboards after 7 days, homework results 7 days after the due date, shared quizzes after 30 days.

## 3. Your own Cloudflare account (free plan)

```bash
npm install
npx wrangler login
npx wrangler secret put DATA_KEY       # paste a long random value (openssl rand -base64 32); keep a copy
npx wrangler secret put ADMIN_TOKEN    # optional
npm run deploy
```

The free plan's daily allowance covers a lot of classes because live answers travel directly between browsers and leaderboards slow their refresh when nothing changes. If one school uses it heavily, give that school its own copy (option 2) rather than paying for a bigger plan.

## Protecting your Cloudflare account from spam

Anyone can read a website's code (every site works this way), so the protection is on the server, not in hiding the code. SkimQuiz keeps no secrets in the browser code: no keys, no passwords, no answers for graded homework. What someone *can* try is to spam your API to use up the free plan's daily allowance (100,000 requests, reset at midnight UTC). If that happens the site still loads (static files are free and unlimited) and live rooms and homework pause until the reset; nothing is lost.

Defences already in the code: per-network limits on room creation (`HUB_RATE`), homework writes (`HW_RATE`), uploads (`SHARE_RATE`) and reads (`READ_RATE`), per-player message caps, wrong-code throttling, size limits and a total storage cap. These still run the Worker, so each blocked request counts once.

The strongest defence stops requests **before** the Worker runs, so they do not count at all. It needs your own domain on Cloudflare (a cheap domain is enough; `*.workers.dev` cannot have firewall rules):

1. Add your domain to Cloudflare and route the Worker to it (Workers & Pages → your Worker → Settings → Domains & Routes → add a custom domain).
2. Security → WAF → **Rate limiting rules** → create one rule (the free plan includes one):
   - *If incoming requests match*: URI Path starts with `/api/` **or** URI Path starts with `/room/`
   - *With the same characteristics*: IP
   - *When rate exceeds*: the highest number of requests the dashboard offers for its shortest period (a whole class behind one school address can make many requests at the start of a game, so do not set it low)
   - *Then*: Block
3. Workers & Pages → your Worker → Settings: turn on usage notifications, so you get an email if the daily allowance runs low.
4. Optional: point busy schools at their own copy (option 2 above). Their traffic then never touches your account.

`npm run deploy` publishes a minified copy (`dist/`, built by `scripts/build.mjs`): about 30% smaller, so it loads faster on old phones. It is also harder to read, but that is a side effect, not protection.

## Backups on Cloudflare

Cloudflare stores the Worker's data (Durable Objects with SQLite storage) durably and keeps 30 days of history for every object. Nothing needs switching on. To undo a mistake or vandalism, for example a homework's results wiped or the gallery spammed, put that one object back the way it was at a moment in the past 30 days (needs `ADMIN_TOKEN`):

```bash
curl -X POST https://your-domain/api/admin/restore \
  -H "x-admin-token: YOUR_ADMIN_TOKEN" -H "content-type: application/json" \
  -d '{"kind": "hw", "id": "HOMEWORK_ID", "at": "2026-12-11T10:00:00Z"}'
```

`kind` is `hw` (a homework, its id is in the homework link's details), `room` (a live room's leaderboard, the room code), `share` (a shared quiz id) or `gallery`. The object restarts with its data as it was at that time. This only works on Cloudflare itself; `wrangler dev` answers that its local storage has no history.

## What the server stores

- **Live rooms:** the room code, a hash of the join proof, removed players and the lock switch (gone when the room closes); the leaderboard of nicknames and points (7 days).
- **Homework:** points and per-question marks; nicknames, or for class-list homework only a random student id (names and codes never reach the server, only each code stretched with PBKDF2 in the browser and then keyed with `DATA_KEY`); for graded homework the answer key and explanations. Encrypted with `DATA_KEY`.
- **Shared quizzes and device transfers:** ciphertext only (the key is in the link), except public gallery entries.
- No accounts, no emails, no analytics. Network addresses are never saved as such: the per-network limits keep only salted hashes (random salt per homework), which cannot be turned back into an address.
