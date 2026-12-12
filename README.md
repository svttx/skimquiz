# SkimQuiz

**By [svttx](https://github.com/svttx)**, made as a university project · © 2026 · Free software under the [GNU AGPL-3.0](LICENSE) with an attribution term ([NOTICE](NOTICE)).

A free quiz app for classrooms: live quiz games, homework, exam practice and flashcards. No accounts, no ads, no tracking. It
runs on one laptop over the classroom Wi-Fi, on a school server, or on a free Cloudflare account, and works offline once opened.

**What teachers get**
- Live quiz games for up to 100 players: students join with a code from their phones. Teams with a team podium, and your own phone as a remote.
- 12 question types: multiple choice, true/false, type the answer, numbers with leeway (9.8 ± 0.1), put in order, match pairs, sort into groups, fill several blanks, poll, open answer (you mark it), word cloud and tap on the picture.
- Pictures, sounds (or record one with the microphone) and short videos in questions, plus a built-in picture library (clocks, fractions, shapes, the solar system and more) that works offline.
- Homework with a link: due date, optional opening time, automatic marking, results and a gradebook per class. Give it to several classes at once, or again with new dates.
- Classes with a personal code for each student, extra time for students who need it, and printable code slips.
- Make quizzes in the app, import them from Excel (Kahoot and Wayground templates work too), Quizlet or Google Forms, or write them as text. Folders and one-click copies keep the library tidy.
- Print any quiz as a paper test in up to 4 versions with an answer key.
- Interface in English, Kazakh, Russian and 7 more languages.

**What students get**
- Join without an account. A dropped connection or closed tab loses nothing: they carry on where they stopped.
- "My mistakes": wrong answers saved on their own phone to practise again.
- "My homework": every homework they opened, with what is still to do, on their own phone.
- Works on older phones too: browsers that cannot run the modern version get an automatically converted copy.

---

## Run it on your computer

Good for trying it out, or for one class on one Wi-Fi network. No internet needed.

1. Install **Node.js 20 or newer** from [nodejs.org](https://nodejs.org) (the "LTS" button).
2. Download SkimQuiz and start it:

```bash
git clone https://github.com/svttx/skimquiz.git
cd skimquiz
npm run lan
```

3. Open **http://localhost:8787** on this computer.
4. Students on the same Wi-Fi open the address it prints, for example `http://192.168.1.25:8787`.
   If Windows asks, allow Node.js on **private networks**.

No `git`? Use the green **Code → Download ZIP** button on GitHub, unzip it, open a terminal in that folder and run `npm run lan`.
Stop it with **Ctrl + C**.

> Plain `http` on Wi-Fi is not encrypted, so use it on a network you trust (your classroom). For anything bigger, use one of the
> options below, which give you `https`.

## Run it on a server

### Option A: Cloudflare (free, no server to look after)

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up).

```bash
git clone https://github.com/svttx/skimquiz.git
cd skimquiz
npm install
npx wrangler login
npx wrangler secret put DATA_KEY      # paste a long random value (see below)
npm run deploy
```

For `DATA_KEY`, make a long random value with `openssl rand -base64 32` (macOS, Linux) or
`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` (any system, including Windows).
Keep a copy somewhere safe: it encrypts saved results, and they cannot be read without it.

`npm run deploy` prints your address, such as `https://skimquiz.your-name.workers.dev`.

To update later: `git pull`, then `npm run deploy` again.

### Option B: Your own server with Docker (school server, VPS, Raspberry Pi)

You need a machine that stays on, [Docker](https://docs.docker.com/get-docker/) and, for a public address, a domain name
pointing at it. HTTPS certificates are made automatically.

```bash
git clone https://github.com/svttx/skimquiz.git
cd skimquiz/deploy
cp .env.example .env
openssl rand -base64 32               # paste the result after DATA_KEY= in .env
nano Caddyfile                        # put your domain instead of quiz.example.org
docker compose up -d
```

Open `https://your-domain`. To update later: `git pull`, then `docker compose up -d --build`.

### Option C: Your own server without Docker

```bash
git clone https://github.com/svttx/skimquiz.git
cd skimquiz
npm install
npm run build
DATA_KEY="your-long-random-value" DATA_DIR=/var/lib/skimquiz HOST=127.0.0.1 TRUST_PROXY=1 node lan-hub.mjs --public=dist
```

Put Caddy or nginx in front of it for HTTPS, and run it with systemd (or any service manager) so it starts with the server.
Every setting, backups and school-network setups are in **[docs/SELF-HOSTING.md](docs/SELF-HOSTING.md)**.

## How much server it needs

Measured with `npm run bench` on a small 2-core server (Intel Xeon 2.1 GHz). It is a worst case: every message goes through the
server. In a real class most phones talk to the teacher's device directly, and the server only introduces them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/metrics/server-usage-dark.svg">
  <img alt="Bar charts. Memory: 50 MB idle, 62 MB with 10 players, 62 MB with 30, 64 MB with 60, 69 MB with 100. CPU time per question: 3.5 ms with 10 players, 3 ms with 30, 3.5 ms with 60, 5 ms with 100. Network data per 20-question game: 0.4 MB with 10 players, 1.1 MB with 30, 2.2 MB with 60, 3.6 MB with 100. Data to open the app per phone: 256 KB uncompressed, 71 KB on the first visit, 0 KB on a repeat visit." src="docs/metrics/server-usage-light.svg">
</picture>

| | Idle | 10 players | 30 players | 60 players | 100 players |
|---|---|---|---|---|---|
| Memory (RAM) | 50 MB | 62 MB | 62 MB | 64 MB | 69 MB |
| CPU time per question | 0 | 3.5 ms | 3 ms | 3.5 ms | 5 ms |
| Network data per game (20 questions) | 0 | 0.4 MB | 1.1 MB | 2.2 MB | 3.6 MB |
| Network data per player per game | | 39 KB | 38 KB | 37 KB | 37 KB |

- **CPU:** with a question every 30 seconds, a full class of 100 uses well under 0.1% of one CPU core.
- **Opening the app:** 71 KB per phone the first time (compressed), and almost nothing after that (the phone keeps a copy).
  30 phones opening it at once took 0.4 seconds.
- **Homework:** 30 students handing in at the same moment took 10 ms of CPU and about 38 KB of data.
- **In short:** any computer that can run a web browser can host a class; a Raspberry Pi 4 or the smallest VPS can host a school.
- **On Cloudflare's free plan:** it allows 100,000 Durable Object requests a day, and each incoming live-game message counts as
  1/20 of a request. A 30-player, 20-question game through the server is about 65 requests, so the free plan covers more than
  1,000 such games a day. ([Cloudflare pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/))

The raw numbers are in [docs/metrics/results.json](docs/metrics/results.json). Run `npm run bench` (Linux or macOS) to
measure your own machine.

## Privacy in plain words

- Quizzes you make stay in your browser until you share them.
- Live games and shared quizzes are encrypted on the device; the server passes along data it cannot read.
- Students do not make accounts. A class list keeps names on the teacher's device; the server only sees a random id and a
  scrambled form of each student's code.
- Results are deleted from the server 7 days after the due date. Nothing is sold, shown to advertisers or tracked.

More: **[docs/TECHNICAL.md](docs/TECHNICAL.md)** (quiz file format, storage, security, how everything works) and
**[tests/README.md](tests/README.md)** (the automatic tests).

## Licence and credit

SkimQuiz is © 2026 [svttx](https://github.com/svttx) and free software under the GNU Affero General Public License, version 3 only (`LICENSE`), with additional terms allowed by its section 7 (`NOTICE`).

- **You may** host SkimQuiz for your school or anyone else (Cloudflare, the Wi-Fi hub, Docker), change it, and share it.
- **You must** keep the "Source code" link to the original project (https://github.com/svttx) visible in the footer and in Settings > About, keep `LICENSE`, `NOTICE` and the copyright line at the top of each file, and, if people use your changed version over a network, offer them its full source code under the same licence.
- **You may not** present a changed version as the original or as someone else's work: mark it, for example "based on SkimQuiz by svttx".

## Support the project

SkimQuiz is a university project, and real use in schools is what counts. If you use it with a class:
- add your school (or stay anonymous) to [ADOPTERS.md](ADOPTERS.md), or open a "We use SkimQuiz" issue on [svttx's GitHub](https://github.com/svttx);
- if you can, sign a short [letter of support](SUPPORT-LETTER.md) (English, Kazakh and Russian).
