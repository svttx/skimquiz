<div align="center">

<img src="public/assets/icon.svg" alt="" width="88" height="88">

# SkimQuiz

**Quiz games, homework and exams for your class, with real encryption and fair marking. Free, with no accounts, no ads and no tracking.**

A free, open-source alternative to Kahoot and Wayground (Quizizz). Runs on one laptop over the classroom Wi-Fi, on a school
server, or on a free Cloudflare account.

**[Try it at skimquiz.site](https://skimquiz.site)** · [Demo quiz](examples/every-question-type.md) · [Security](SECURITY.md) · [Docs](docs/TECHNICAL.md) · [Changelog](CHANGELOG.md)
<br>English · [Қазақша](README.kk.md) · [Русский](README.ru.md)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/svttx/skimquiz)

[![Tests](https://github.com/svttx/skimquiz/actions/workflows/test.yml/badge.svg)](https://github.com/svttx/skimquiz/actions/workflows/test.yml)
[![Licence: AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-blue)](LICENSE)
[![Cost: $0/month](https://img.shields.io/badge/cost-%240%2Fmonth-brightgreen)](#how-much-server-it-needs)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)](#option-a-cloudflare-free-no-server-to-look-after)
[![End-to-end encrypted](https://img.shields.io/badge/encryption-AES--GCM%20end--to--end-critical)](#exams-you-can-trust-security-and-privacy)
[![Works offline](https://img.shields.io/badge/works-offline-6f42c1)](#exams-you-can-trust-security-and-privacy)
[![No dependencies](https://img.shields.io/badge/browser%20dependencies-0-success)](#tech-stack)
[![Languages: 10](https://img.shields.io/badge/languages-10-informational)](#features)

<img src="docs/screenshots/live-game.gif" alt="A live game on the class screen: six players join, answer a question, see the right answer and the word cloud, then the team podium." width="820">

</div>

> [!TIP]
> **Try it now:** open [skimquiz.site](https://skimquiz.site) and choose **Make a quiz › Demo: every question type**. Nothing to
> install, no account. To run it on your own computer instead: install [Node.js](https://nodejs.org), then
> `git clone https://github.com/svttx/skimquiz.git && cd skimquiz && npm run lan` and open http://localhost:8787.

## Features

- **Live games:** up to 100 players join from their phones with a code or QR code. Points for speed, streaks, a leaderboard and a podium.
- **Teams:** split the class into 2 to 6 teams, with a team podium that is fair to small teams (average points).
- **Phone remote:** start the quiz and move on from your own phone, and see the right answer and who is still answering.
- **12 question types:** multiple choice, select all, true/false, type the answer, numbers with leeway (`9.8 ± 0.1`), put in order, match pairs, sort into groups, fill several blanks, poll, word cloud, open answer and tap on the picture.
- **Pictures, sounds and videos:** add them to any question, or record a sound with the microphone. Good for listening tasks in language lessons.
- **Picture library:** 27 drawings made on the device, offline: clocks at any time, fractions, number lines, shapes, the solar system, the water cycle, moon phases and more.
- **Homework with a link:** due date, opening time, a live countdown, automatic marking and results. Give it to several classes at once, or again with new dates.
- **Graded homework:** the answers are never in the student's link; the server marks them, with partial credit, and you mark open answers as right or wrong.
- **Classes:** a personal code for each student, printable code slips, extra time for students who need it, and a gradebook.
- **Nothing is lost:** a dropped connection or a closed tab carries on where the student stopped, and homework is saved as they go.
- **Import:** Excel and CSV (Kahoot and Wayground templates too), Quizlet sets, Google Forms, or plain text.
- **Paper tests:** print any quiz in up to 4 versions with an answer key.
- **Study modes:** flashcards with spaced repetition, reading passages, lessons with slides, exam tickets, and "My mistakes" to practise wrong answers again.
- **Library:** folders, one-click copies, a question bank to reuse questions, and a gallery of shared quizzes.
- **For students:** no account, "My homework" shows what is still to do, and it works on old phones too.
- **10 languages:** English, Kazakh, Russian, Spanish, German, French, Portuguese, Turkish, Chinese and Arabic.
- **Exams you can trust:** the answer key never reaches students, the server marks the work, student codes are hashed with PBKDF2 and HMAC, and live games are end-to-end encrypted. [Read how.](#exams-you-can-trust-security-and-privacy)

## Exams you can trust: security and privacy

Most quiz apps put the answer key in the page and trust the student's browser to mark itself, so anyone who opens the
developer tools can read every answer. SkimQuiz is built the other way round, and none of it costs anything. Homework for a
class uses personal codes and device flags by default; server marking is one tick (**Quiz settings › Homework › Anti-cheat ›
Check answers on the server**).

### What students cannot do

- **Read the answers.** With server marking, the student's link holds the questions and options only: no right answers, no typed
  answers, no explanations. Order and match questions are shuffled, and group and gap answers are replaced. The key stays on
  the server.
- **Mark their own work.** The student's browser sends only what was chosen; the server marks it with the teacher's points
  rule, with partial credit where it is turned on. Speed bonuses are left out, because a time sent from a student's device
  cannot be trusted.
- **Hand in twice, late, or early.** One hand-in per student, refused before the opening time and after the due date.
- **Hand in as a classmate.** Every student has a personal code. A wrong code is refused, and guessing is slowed down (10 wrong
  tries per name per network in 15 minutes), with a "many wrong codes" flag for the teacher.
- **See other students' codes, the teacher key or the delete key.** None of them is ever in a student's browser.
- **Delete or change results.** Only the teacher's browser holds the teacher key, created silently when homework is assigned.

### How the codes are kept

A student's code never reaches the server. The student's browser stretches it with **PBKDF2-SHA-256 (100,000 rounds, salted
with the homework and the student)** and sends only the result. The server stores that as an **HMAC-SHA-256** keyed with a
secret derived from your `DATA_KEY`. So the server never sees a name or a code, and a stolen copy of its data cannot be checked
against guesses without your key.

### Cheating is flagged, never blocked

For class homework each student's browser makes an **ECDSA P-256 key pair whose private half can never leave the browser**,
and signs a fresh one-time challenge at the start of every attempt. The teacher sees a random 6-character device tag per
student and a flag when a code is used on another browser, when two students use one browser, or when a hand-in arrives
without the starting browser's signature. Nobody is ever locked out: a dead phone or a cleared browser simply shows up as a
flag, and the teacher decides (with a **Reset device** button). No fingerprint, IP address or location is collected.

### Exam mode

Turn on the exam design in Quiz settings for a real test: a whole-test timer with free navigation and bookmarks, answers
revealed only at the end, sections with their own timers, question pools so each student gets a different set, negative
marking or university-style grade bands with a pass mark, and extra time for the students who need it. Combine it with a class
and server marking for an exam where the key never leaves the server.

### Encryption everywhere

```
Live game      host browser ──AES-GCM (key only in the #link)──▶ server relays ciphertext ──▶ player browsers
Shared quiz    browser ──AES-GCM, random 128-bit key in the #link──▶ server stores ciphertext
Student code   student browser: PBKDF2-SHA-256 ×100,000 ──▶ server: HMAC-SHA-256(DATA_KEY) ──▶ stored
Graded work    link holds questions only ──▶ browser sends choices ──▶ server marks with the key it keeps
At rest        everything the server keeps ──AES-GCM(DATA_KEY)──▶ storage
```

| What | How it is protected |
|---|---|
| Live games | A random 128-bit key lives only in the join link (after the `#`, which browsers never send to a server). Every message is **AES-GCM** encrypted on the device; the server relays data it cannot read. A typed room code alone cannot join: players prove they hold the link's key (SHA-256 join proof). |
| Shared quizzes, homework links and device-to-device transfers | Encrypted in the browser with **AES-GCM** before upload; the key is only in the link. |
| Student progress saved mid-homework | gzip-compressed and sealed with **AES-GCM** under a key made from the link's key and the student's code, so the server stores it without being able to read it. |
| Everything the server keeps (leaderboards, answer keys, code checks, device keys) | Stored **AES-GCM** encrypted with your `DATA_KEY`. |
| The page itself | A strict Content-Security-Policy, no third-party scripts, no trackers and no cookies. |

### Privacy in plain words

- Quizzes you make stay in your browser until you share them.
- Students do not make accounts. Class lists, names and codes stay on the teacher's device.
- Results are deleted from the server 7 days after the due date. Nothing is sold, shown to advertisers or tracked.
- **Forget this device** in Settings wipes everything SkimQuiz stored, for shared school computers.

### Tested like an attacker would

About 30 automatic test suites run against both servers, including two penetration-test rounds: forged teacher tokens, guessed
codes, replayed and unsigned hand-ins, players sending teacher-only commands, oversized and malformed messages, prototype
pollution, script injection through every text field, and floods. See [tests/README.md](tests/README.md).

**Honest limits:** the Wi-Fi hub on plain `http` cannot use the browser's encryption. Start it with `npm run lan:https` (its own
certificate, nothing to install) and it can. Device flags make cheating visible, not impossible. [SECURITY.md](SECURITY.md) lists what a
malicious server could still do, and how to report a problem.

## Screenshots

| Class screen | Students' phones |
|---|---|
| <a href="docs/screenshots/live-answer.png"><img src="docs/screenshots/live-answer.png" alt="Class screen after a question: answer bars, the right answer and team scores"></a> | <a href="docs/screenshots/phone-question.png"><img src="docs/screenshots/phone-question.png" alt="A phone showing a multiple-choice question" width="190"></a> <a href="docs/screenshots/phone-order.png"><img src="docs/screenshots/phone-order.png" alt="A phone showing a put-in-order question" width="190"></a> |
| <a href="docs/screenshots/live-word-cloud.png"><img src="docs/screenshots/live-word-cloud.png" alt="A word cloud of the class's answers"></a> | <a href="docs/screenshots/phone-right.png"><img src="docs/screenshots/phone-right.png" alt="A phone after the answer is revealed" width="190"></a> <a href="docs/screenshots/phone-end.png"><img src="docs/screenshots/phone-end.png" alt="A phone at the end: your place and your team's place" width="190"></a> |
| <a href="docs/screenshots/podium.png"><img src="docs/screenshots/podium.png" alt="Team podium and player podium"></a> | <a href="docs/screenshots/live-lobby.png"><img src="docs/screenshots/live-lobby.png" alt="Room code and QR code for joining"></a> |

| Making a quiz | Picture library |
|---|---|
| <a href="docs/screenshots/maker.png"><img src="docs/screenshots/maker.png" alt="The quiz maker with the question-type menu and a tap-on-the-picture question"></a> | <a href="docs/screenshots/picture-library.png"><img src="docs/screenshots/picture-library.png" alt="The picture library with clocks, fractions, shapes and charts"></a> |
| <a href="docs/screenshots/make.png"><img src="docs/screenshots/make.png" alt="Ways to start a quiz, including the demo"></a> | <a href="docs/screenshots/dashboard.png"><img src="docs/screenshots/dashboard.png" alt="The dashboard with join box and recent quizzes"></a> |

## Demos

In the app, open **Make a quiz › Demo: every question type**. The same files are in this repository: open one in any text
editor to see how it is written, or import it with **Make a quiz › Import a file**.

| Demo | What it shows |
|---|---|
| [Every question type](examples/every-question-type.md) | 15 questions: multiple choice, select all, true/false, type the answer, number with leeway, put in order, match pairs, sort into groups, fill in the blanks, a picture, a sound, tap on the picture, poll, word cloud and open answer |
| [Quick science check](examples/quick-science-check.md) | The smallest possible quiz, to learn the file format |
| [Flashcards](public/content/flashcards-spanish-basics.md) | Cards to flip and rate yourself, with spaced repetition |
| [Lesson](public/content/lesson-photosynthesis.md) | Slides the teacher moves through live, with notes only the teacher sees |
| [Reading passage](public/content/passage-water-cycle.md) | A text to read first, then questions about it |
| [Exam tickets](public/content/tickets-uni-exam.md) | Exam questions to learn in short sprints, with memory hints |

A quiz is a plain text file, so it is easy to write by hand, keep in a folder or make with any AI:

```markdown
## Put the planets in order, starting nearest the Sun
> Type: order
- Mercury
- Venus
- Earth

## How fast does a falling object speed up on Earth, in m/s²?
= 9.8 ± 0.1
```

The full format is in [docs/TECHNICAL.md](docs/TECHNICAL.md).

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

**Encrypted Wi-Fi (recommended):** run `npm run lan:https` instead. The hub makes its own certificate (no internet, nothing to
install) and prints `https://` addresses. The first time, each phone shows a warning because the certificate is not from a
public authority: tap **Advanced**, then **Proceed** (or **Show details → visit this website** on iPhone). After that everything
is encrypted, including live games end to end, and the microphone and the phone remote work. Someone who types `http://` is
sent to `https://` automatically. Have your own certificate? Set `HTTPS_CERT` and `HTTPS_KEY` to its PEM files.

> Plain `http` on Wi-Fi is not encrypted, and browsers switch off their own encryption on it, so use it only on a network you
> trust. The options below give you `https` with a certificate phones trust without a warning.

## Run it on a server

### Option A: Cloudflare (free, no server to look after)

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up).

**One click, no terminal (about 5 minutes):**

1. Press [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/svttx/skimquiz)
2. Sign in to Cloudflare and connect GitHub. Cloudflare copies SkimQuiz into your GitHub account and sets everything up.
3. When it asks for **DATA_KEY**, paste a long random value: a password manager's 32+ character password works. Keep a copy
   somewhere safe: it encrypts saved results and class codes, and they cannot be read without it.
4. Press **Deploy**. Your address looks like `https://skimquiz.your-name.workers.dev`.

**To update later:** in your copy on GitHub, open **Actions › Update from SkimQuiz › Run workflow**. Cloudflare deploys the
new version by itself. (The one-click version serves the app files as they are; the terminal way below also minifies them and
adds the copy for very old phones.)

**Or with the terminal:**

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

## Tech stack

- **Browser:** plain JavaScript, HTML and CSS, with no frameworks and no third-party scripts. Installable as an app (PWA) and
  works offline. Older phones get an automatically converted copy.
- **Cloudflare:** one Worker with Durable Objects (SQLite) for rooms, homework and shared quizzes.
- **Wi-Fi hub / own server:** one Node.js file (`lan-hub.mjs`) with the same API, no packages needed.
- **Crypto:** only the browser's built-in Web Crypto (AES-GCM, PBKDF2, HMAC, ECDSA P-256, SHA-256) and Node's `crypto`. No crypto libraries.
- **Tests:** about 30 automatic test suites (browser and API), run against both servers. `npm test` runs the build, security and server tests in about a minute with only Node; GitHub runs them and the main browser tests on every push. See [tests/README.md](tests/README.md).

## Make it yours

It is your copy: change the limits, the look or the wording. The main settings are constants at the top of `src/worker.js` and
`lan-hub.mjs` (for example `ROOM_PLAYERS_MAX = 100` players per room), and every file is commented in plain English.
[docs/TECHNICAL.md](docs/TECHNICAL.md) explains how everything fits together, and [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md)
covers every server setting, backups and school networks.

## FAQ

**Do students need an account or an app?** No. They open a link or scan a QR code in the phone's browser.

**Does it need the internet?** Not on the classroom Wi-Fi: run `npm run lan` and everything stays in the room.

**Is it really free to run on Cloudflare?** Yes for a class or a school: the free plan covers well over 1,000 live games a day.
See [How much server it needs](#how-much-server-it-needs).

**Can I bring my Kahoot, Quizlet or Google Forms quizzes?** Kahoot and Wayground spreadsheets import directly, Quizlet sets
and Google Forms by pasting. A short script in the app exports a Google Form with its right answers.

**Where are my quizzes kept?** In your browser. Make a backup file from **Settings** now and then, or share a quiz to get a link.

**What if this project stops one day?** Your quizzes stay yours. Every quiz is a plain text (Markdown) file you can download
(**Download .md**) or save as Excel, and **Settings › Backup** saves everything at once: quizzes, pictures, classes and
homework. **Automatic backup** can keep a copy in a folder on your computer, and **Move to another device** copies it all to a
new phone or laptop. The app is a set of plain files with no accounts and no paid service behind it, so a school that hosts its
own copy (Wi-Fi hub, Docker or its own Cloudflare account) keeps working no matter what happens to skimquiz.site or this
repository.

**Why AGPL with an extra term?** The AGPL keeps SkimQuiz free: anyone who runs a changed version for others must share their
changes. The extra terms in `NOTICE` are the credit kinds that AGPL section 7 allows: keep the "Source code" link to the
original visible (so teachers can always find the free version), mark a changed version as changed, and do not use the names
SkimQuiz or svttx to advertise it. They do not limit using, hosting or changing SkimQuiz, including paid hosting.

## Contributing

Bug reports, translations and code are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md).
Security problems go privately through [SECURITY.md](SECURITY.md).

## Licence and credit

SkimQuiz is © 2026 [svttx](https://github.com/svttx) and free software under the GNU Affero General Public License, version 3 only (`LICENSE`), with additional terms allowed by its section 7 (`NOTICE`).

- **You may** host SkimQuiz for your school or anyone else (Cloudflare, the Wi-Fi hub, Docker), change it, and share it.
- **You must** keep the "Source code" link to the original project (https://github.com/svttx) visible in the footer and in Settings > About, keep `LICENSE`, `NOTICE` and the copyright line at the top of each file, and, if people use your changed version over a network, offer them its full source code under the same licence.
- **You may not** present a changed version as the original or as someone else's work: mark it, for example "based on SkimQuiz by svttx".

## Support

> [!NOTE]
> **Deployed it, or used it with a class? Tell us.** SkimQuiz has no telemetry, so an issue or an ADOPTERS line is the only way
> anyone knows it works. [Open a "We use SkimQuiz" issue](https://github.com/svttx/skimquiz/issues/new?template=we-use-skimquiz.md).

SkimQuiz is free and has no ads, so hearing from real classrooms is what keeps it going. If you use it with a class:
- add your school (or stay anonymous) to [ADOPTERS.md](ADOPTERS.md);
- if you can, sign a short [letter of support](SUPPORT-LETTER.md) (English, Kazakh and Russian);
- and star the repository so other teachers find it.

<div align="center"><sub>Made by <a href="https://github.com/svttx">svttx</a> · © 2026 · <a href="LICENSE">AGPL-3.0</a> with an attribution term (<a href="NOTICE">NOTICE</a>)</sub></div>
