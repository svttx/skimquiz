# SkimQuiz: technical details

Everything about how SkimQuiz works inside: the quiz file format, storage, the hub protocol, security notes, builds and the project
layout. For installing and running it, start with the [README](../README.md).

A lightweight, Markdown-powered, offline-first quiz platform. The project intentionally uses plain HTML, CSS, and JavaScript with no frontend framework and no runtime CDN dependencies.

## Included in this starter

- Responsive dashboard with **Dashboard**, **Make a quiz**, **Join a quiz**, **Library**, and **Settings**.
- Quiz builder (type questions, tick the right answer) plus a text editor with live preview, validation, import, export, and local save. Quizzes can be imported or exported as `.txt`, `.md` or Excel (`.xlsx`), and imported from CSV. Spreadsheets made from Kahoot's or Wayground (Quizizz)'s templates import directly, as does any sheet with a Question column, option columns and a Correct column (column names in English, Russian or Kazakh). A ready template is on the Make page. Results and class codes download as Excel or CSV.
- **Paper tests:** print any quiz (or save it as PDF) in up to 4 versions with their own question and answer order, with name/class/date lines, a line for typed answers and an answer key per version.
- **Question bank:** in the quiz builder, *+ From my other quizzes* searches every question saved in this browser by words, topic or quiz name and copies the ticked ones in.
- **Maths and chemistry:** write `x^2`, `x^{n+1}`, `H_2O`, `->`, `<=`, `>=`, `!=`, `+-`, `sqrt(x)` and players see x², xⁿ⁺¹, H₂O, →, ≤, ≥, ≠, ±, √(x). Typed answers ignore the marks when checking, so H2O, H₂O and H_2O are all right. Spreadsheets are read and written in the browser with no libraries; reading a compressed .xlsx needs Chrome/Edge 103+, Safari 16.4+ or Firefox 113+ (older browsers can import the CSV).
- Local quiz player with question timer, answer feedback, and score summary.
- **Images in questions** (optional): one picture per question, kept only in the browser and compressed when added. Pictures of 500 KB or less go into the downloaded `.md`. In a live room a small quiz (500 KB or less in all) sends its pictures through the hub; a bigger quiz (up to 100 MB) lets each player download the pictures straight from the host's browser (peer to peer). A quiz over 100 MB is blocked. See **Images in questions** below.
- IndexedDB storage for quiz files and Service Worker caching for the application shell.
- A **hub-only** server: a tiny Cloudflare Worker + Durable Object that relays messages between a host and players. It never reads the quiz or the answers. The one thing it stores is the **leaderboard** (nickname and points only), for 7 days (homework results: until 7 days after the due date).
- The host's browser runs the game (timer, scoring, reveal), so the `.md` and its answer key stay on the host's device.
- A zero-dependency **Wi-Fi hub** (`node lan-hub.mjs`) for classrooms with no internet.
- A calm, light default design (white top bar, black accent, flat cards, outlined answer buttons with grey chips) that stays cheap to render: one stylesheet, one font (Manrope, with system fallback), no images, no animation by default. The bolder **Playful** look (solid purple bar, chunky 3D buttons, colour-filled tiles and answer buttons) is an optional theme. See **Design and performance notes** below.
- End-to-end encrypted live rooms (AES-GCM). The key lives only in the join link after the `#`, which browsers never send to a server.
- **Join by QR code:** the host screen shows a QR code for the join link (including the encryption key). Players scan it with their phone camera and land on the join screen with the code filled in. The 4 KB encoder (`public/qr.js`) is only loaded when a host opens a room.
- Optional theme and animation packs as separate `.css` files in `public/packs/` (Playful, Midnight, Pop). Nothing is downloaded until a person picks one. The chosen theme is applied before first paint, so it does not flash.

The UI starts with an empty quiz library. Example content is only inserted when someone presses **Insert example**.

## 1. Run locally

Requirements: a recent Node.js LTS release and npm.

```bash
npm install
npm run dev
```

Open the local address printed by Wrangler, normally `http://localhost:8787`.

To run the Worker and Durable Object locally, Wrangler creates a local development environment. This does not require deploying to Cloudflare.

## Free, private, self-hostable

SkimQuiz has no accounts, no ads, no tracking and no paid tier. Anyone can run a copy: a classroom Wi-Fi hub, a school server with HTTPS (Docker + Caddy files in `deploy/`) or their own free Cloudflare account. See **[docs/SELF-HOSTING.md](SELF-HOSTING.md)**. It also explains how to protect your Cloudflare account from spam with the free firewall rule.

## 2. Run over Wi-Fi (no internet, no npm install)

One computer hosts. It needs only Node 18+ and this folder.

```bash
node lan-hub.mjs
```

It prints addresses such as `http://192.168.1.25:8787`. Everyone on the same Wi-Fi opens that address. The host makes or loads a quiz and presses **Host live quiz**; players choose **Join a quiz** and enter the code. Allow Node through the firewall for private networks if asked. Plain-HTTP pages cannot install the offline Service Worker, which is fine because the page comes from the host computer.

If the host's tab closes, players see a notice and the host's browser reconnects automatically with the same room code.

## 3. Deploy to Cloudflare

1. Create or sign in to a Cloudflare account.
2. From this project folder, run:

   ```bash
   npx wrangler login
   ```

3. Sharing (secret links and the public gallery) needs no extra setup: encrypted quizzes are stored in SQLite-backed Durable Objects (binding `SHARE`, class `ShareBox`, migration `v3` in `wrangler.jsonc`), which the Workers Free plan includes (5 GB in total, no card needed). Uploads are limited to 5 a minute per network address by the `SHARE_RATE` rate-limiting binding (needs Wrangler 4.36 or later; counted per Cloudflare location, so approximate). If a deploy ever complains about `ratelimits`, delete that block: the code works without it.

4. Deploy:

   ```bash
   npm run deploy
   ```

Wrangler deploys the static assets and Worker together. The Durable Object binding and initial SQLite migration are declared in `wrangler.jsonc`.

After deployment, open the `*.workers.dev` URL shown by Wrangler. The site and the room API must be served from the same origin (the Worker serves both), so there is no hub address to configure.

The project uses Cloudflare Workers Static Assets and a SQLite-backed Durable Object. Cloudflare currently lists SQLite-backed Durable Objects as available on Workers Free; its published Free allowance includes 100,000 Durable Object requests per day and 13,000 GB-seconds per day (WebSocket messages and alarm invocations count as requests). These are shared account quotas, not a promise of a particular class size. Check the current [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) and [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) before running large classes or public events.

### Shared quizzes and the gallery

The Share button on a library card uploads the quiz (its .md with every picture inside), encrypted in the browser with a new AES-GCM key.

- **Secret link** (`/#q=ID.KEY`): the key lives only after the `#`, which browsers never send to a server, so neither the server nor its owner can read the quiz.
- **Public gallery**: the gallery entry stores the key next to the title so anyone can browse and open it. That means anyone, including the server owner, can read it. There is no moderation or reporting tool; the person who shared it can delete it from the Gallery page; the server owner can remove an entry from the `gallery` Durable Object (table `entries`) in the Cloudflare dashboard.
- Shared quizzes stay for 30 days, or until the person who shared them deletes them from the Gallery page on the same device (the delete key is kept in that browser only; the server stores its SHA-256). All shares together are capped at `SHARE_TOTAL_MB` (4096 MB by default, under the 5 GB free allowance), so nobody can fill the account's storage.
- **Language of a quiz:** when sharing to the gallery, the quiz's language is guessed from its text (Kazakh letters, Cyrillic, Latin and so on) and can be changed; it is no longer the app's interface language.
- **When links stop working:** the share dialog, the shared links list and the result after sharing show the exact date each link stops working (30 days after sharing), with a clear warning in the last week. Closed homework shows how many days are left before its results are deleted (7 days after the due date).
- **Finding quizzes:** the gallery has a search box, a **Filters** button and a Sort menu. Filters opens one panel: subject (tick several), level, length (up to 10, 11 to 25, 26 or more questions), type, language and "only quizzes I can edit and download". The number on the button shows how many filters are on; each one also shows as a chip under the search box that removes it with one tap. Filtering and sorting happen on the server (`GET /api/gallery?q=&subject=math,physics&level=&type=&len=s|m|l&lang=&open=1&sort=new|most|few`), so paging stays correct. Unknown values are ignored.
- **Moderating the gallery:** every gallery card has a **Report** button. A quiz reported from 3 different networks is hidden from the gallery. Set a secret with `npx wrangler secret put ADMIN_TOKEN` (or the `ADMIN_TOKEN` environment variable for `lan-hub.mjs`), then, with the header `x-admin-token: <your token>`: `GET /api/admin/reported` lists reported quizzes, `DELETE /api/admin/share/ID` deletes one, `POST /api/admin/unhide/ID` clears its reports. Each share can be at most 25 MB.
- Whoever opens a link can play it without saving, save it to their library (pictures included), or download a `.md` with the pictures inside, or a `.zip` with the `.md` and picture files.
- The Wi-Fi hub (`lan-hub.mjs`) offers the same API and keeps shares in a `shares/` folder next to it.

### Interface languages

Settings > Language switches the app's buttons and messages to Қазақша, Русский, العربية (right to left), Français, Español, Português, Deutsch, Türkçe or 中文（简体）. First-time visitors get their browser's language when it is one of these. Quizzes themselves are never translated. The translations live in `public/i18n/<code>.json` and were written by AI, so a native speaker should review them. Kazakh and Russian cover every screen, the newest ones included; the other languages show English for the text added in this version (gallery filters, quiz settings tabs, classes, backups, redemption and resuming a live game) until someone translates it. When a dictionary changes, raise `I18N_VERSION` in `js/00-i18n.js` and the `v` field in every file so browsers fetch them again.

## 4. Markdown quiz format

Each `##` heading is one question. Each option is a Markdown task-list item. Mark the correct answer with a lowercase or uppercase `x`. Mark two or more and the question becomes a select-all-that-apply question: players must pick exactly the marked options to score (all or nothing). In the `.txt` format write `Answer: A, C`. The optional `> Explanation:` line is shown after the answer in solo play and in the multiplayer reveal.

```markdown
---
title: Quick science check
description: A short practice quiz
seconds_per_question: 20
shuffle_questions: false
---

## What is the chemical symbol for water?
- [ ] CO2
- [x] H2O
- [ ] O2
- [ ] NaCl
> Explanation: A water molecule has two hydrogen atoms and one oxygen atom.

## Which planet is closest to the Sun?
- [x] Mercury
- [ ] Venus
- [ ] Earth
- [ ] Mars
```

Supported frontmatter keys:

| Key | Meaning | Default |
|---|---|---|
| `title` | Quiz title | `Untitled quiz` |
| `description` | Short library description | Empty |
| `seconds_per_question` | Time allowed per question, from 0 to 180 | `20` |
| `shuffle_questions` | Shuffle questions and their options in solo play | `false` |

### Other question types

Add a `> Type:` line under the question heading. The maker's question-type menu writes the same lines for you.

| Type | Lines under the question | Marked how |
|---|---|---|
| `order` | `- item` lines in the right order (2–12) | All in place = right; partial credit counts items in place |
| `match` | `- left = right` lines (2–12) | Each left side must get its right side |
| `groups` | `> Groups: A \| B`, then `- item = group` lines | Each item in its group |
| `blanks` | `___` in the question for each gap (1–6), then one `= answer` line per gap; `\|` for several accepted answers | Every gap right; partial credit counts gaps |
| `poll` | `- choice` lines | No right answer, no points; the class sees bars |
| `open` | Optional `= model answer` | No points live; in graded homework the teacher marks each answer |
| `cloud` | Nothing | No points; the teacher screen shows a word cloud |
| `hotspot` | A picture, then `= x, y, radius` lines in % of the picture (up to 5) | A tap inside any circle is right |

A typed answer can be a number with leeway: `= 9.8 ± 0.1`, `= 9.8 +- 0.1` or `= 9.7..9.9` (a comma also works as the decimal mark).

```markdown
## Put the planets in order from the Sun
> Type: order
- Mercury
- Venus
- Earth

## Water boils at ___ °C, which is ___ °F
> Type: blanks
= 100
= 212
```

Graded homework hides the answers of these types too: order and match items are shuffled in the student link, group and gap answers are replaced, and the server keeps the key. Exam mode, Mastery drills and My mistakes use only choice and typed questions. The plain `.txt` format has only choice and typed questions; Excel export keeps every type except tap-on-the-picture (it needs the picture), with a `Type` column.

### Classes and graded homework

Everyday homework needs none of this: pick a due date and press **Assign as homework**. Everything below lives in the optional **Anti-cheat** section of the homework settings, closed and off by default. The teacher key (below) is always created, silently: it is what stops a student from deleting everyone's results, and the teacher never has to type or see it.


- **Homework that survives a lost connection:** a closed tab, a reload or a phone that kills the browser no longer hands the homework in. Where the student is (question order, shuffled options, answers, points, time left) is saved after every answer on the device and, for class-list homework, on the server as a small gzip-compressed blob sealed with AES-GCM under a key made from the link's key and the student's code key, so the server cannot read it (about 200–2,000 characters). Opening the link again, on the same device or another one, carries on from the same question; the copy is deleted at hand-in. A hand-in that cannot reach the server waits on the device and is sent by itself when the connection is back (graded answers too).
- **Opening time:** homework can open at a set time (Quiz settings → Homework → *Opens at*); students see a countdown, and the server refuses results before then.
- **Gradebook** (Classes → a class → *Show every homework result*): every student × every homework assigned to that class from this browser, points and % right, average, Excel/CSV. Result lists are also kept in the teacher's browser, so the gradebook still works after the server deletes them (7 days after the due date).
- **My mistakes** (students): wrong answers from practice, homework and live games are kept only on the student's device, where the right answer is already shown (never in graded homework before its due date). Practising them takes a question off the list after two right answers in a row.
- **Classes** (Homework page → *Classes and student codes*): paste the student names; each student gets a fixed 6-character code to hand out once (print the slips or download a CSV). The list lives only in the teacher's browser (and in backups / *Send to another device*). When homework is assigned to a class, the names travel inside the encrypted student link, and the server only receives each code stretched with PBKDF2-SHA-256 (100,000 rounds, salted with the homework and student id), which it stores as an HMAC-SHA-256 keyed with a secret derived from `DATA_KEY`. Students' browsers do the same PBKDF2 run and send only the result. The server never sees a name or a code, a stolen copy of its data cannot be checked against guesses without `DATA_KEY`, and it still refuses a result from anyone who does not know that student's code and keeps one result per student. The teacher's view lists who has not handed in, and the CSV includes the whole class.
- **Graded by the server** (Settings → Homework tab → Anti-cheat): the student link carries the questions and options but **no answers, typed answers or explanations**. The quiz plays with nothing marked; at the end the student's browser sends the answers and the server marks them with the teacher's points rule (no speed bonus: answer times from a student's device cannot be trusted), stores the result and shows the student their score and right/wrong per question. Right answers and explanations are shown after the due date, or as soon as the teacher stops the homework. One hand-in per student (unlimited practice keeps the best). This needs HTTPS and the server.
- **Device lock** (on by default for class homework; untick *Lock to one browser per student* to turn it off): the student's browser makes an ECDSA P-256 key pair whose private half can never be exported, kept in its own IndexedDB database (`skimquiz-device`). The server keeps the public half for that student. Every run starts with a fresh single-use challenge the browser signs, so the server knows which browser started each run. **Nobody is ever blocked for their device:** the same code on another browser, or a hand-in without the starting browser's signature, still counts and is flagged. The teacher sees a random 6-character device tag per student and flags (code used on another browser, two students on one browser, hand-in without a signature) with a **Reset device** button that makes the current device the student's first one. Flags are never acted on automatically: the teacher decides. Wrong codes are still refused, because a wrong code is not the student. No device fingerprint, address or location is collected; students see a one-line notice on the sign-in screen. It makes cheating visible, not impossible: a cleared browser or a new phone simply shows up as a flag.
- **Second penetration round (tests/pentest_round2.mjs, xss_e2e.py, load.mjs):** refused on both servers: players sending host-only commands (write leaderboard, kick, lock, broadcast), forged rejoin keys, oversized/binary/malformed and flooding WebSocket messages, prototype-pollution ids, odd answer types against the server marker, deeply nested and oversized JSON, results for homework no teacher registered, re-registering someone's homework, gallery HTML and bad subjects, guessed admin tokens, upload and room spam, and path tricks for server files. Script injection through every text field (titles, questions, options, explanations, typed answers, image captions, tags, nicknames, class and student names) never ran, even with the CSP switched off. A full room of 100 players over 20 questions delivered every message; the 101st player is refused. Per-address limits are sized for a whole school behind one address (joins 200/min per room, reads 1,500/min, homework writes 600/min, rooms 30/min). **A request flood still costs Worker requests even when refused** (about 3 minutes to use the free daily allowance at local speed), which is why the Cloudflare rate limiting rule in docs/SELF-HOSTING.md matters.
- **What the device tag is:** the first 6 characters of SHA-256("device:" + the browser's public key). It is a label, not a secret, and cannot be turned back into the key. The public keys themselves are stored with the rest of the homework data, encrypted with `DATA_KEY`.
- **Penetration test results (tests/pentest_*):** refused on both servers: a guessed teacher token, a student resetting a lock, and code guessing (10 wrong codes per name per network in 15 minutes, 60 per name per hour; the teacher gets a "many wrong codes" flag). A student's browser holds no other student's code, no teacher key, no share delete key and, for graded homework, no answers or explanations. Replayed or unsigned hand-ins and a code used from another browser are **not** refused: they count and are flagged for the teacher (flags only). **Known limit:** browsers keep the non-extractable key unencrypted in their own files, so a technically skilled student with access to a laptop's disk could copy it into another browser and avoid the flag. On phones the app sandbox prevents this. Only hardware-backed keys (passkeys) would close it, which SkimQuiz deliberately does not use. The check makes cheating visible, not impossible.
- **Encryption at rest:** set `DATA_KEY` to a long random value (`openssl rand -base64 32`; a short password would weaken it) (`npx wrangler secret put DATA_KEY`, or the environment variable for `lan-hub.mjs`). Leaderboards, homework settings, answer keys and code checks are then stored AES-GCM encrypted; the Wi-Fi hub saves them to `DATA_DIR/boards.enc` so a restart keeps them.
- **Forget this device** (Settings → Storage and privacy) wipes everything SkimQuiz stored in that browser, for shared school computers.

### Points (one rule for every question)

The teacher decides what every question is worth in **Settings → Points**: pick a preset or type the numbers, then **Add to quiz file** so live rooms, homework and solo play all use it.

| Key | Meaning | Default |
|---|---|---|
| `points_correct` | Points for a right answer (0–10000) | `500` |
| `points_speed` | Most extra points for answering fast; only with a timer (0 = off) | `500` |
| `points_wrong` | Points taken away for a wrong answer | `0` |
| `points_blank` | Points taken away when time runs out with no answer | `0` |
| `partial_credit` | Select-all questions: (right picks − wrong picks) ÷ right options, as a share of `points_correct` | `off` |

Presets: **Game** (500 + up to 500 for speed, the old behaviour), **Simple test** (1 per right answer), **Negative marking** (+4 / −1) and **Partial credit** (10 each). A total never goes below 0; streak bonus and Boost only add to a right answer. Players see the rule in the lobby and on the homework page. In `.txt` files write `Points correct: 4`, `Points wrong: 1`, `Partial credit: on`. Exam-design quizzes keep their own `exam_points` / `exam_penalty` grading.

A value of `seconds_per_question: 0` disables the timer. A quiz may contain 1–200 questions. Each question must have 2–12 options and at least one marked correct answer. Two options that read the same (ignoring case and spacing) are flagged in red in the builder and must be changed before the quiz can be played, hosted or downloaded.

### Images in questions

Each question can have one image. In the builder press **+ Add image** under the question; in the text editor press **Insert image** (it adds a line below the cursor). In the file it is one line inside the question:

```markdown
## Which structure is shown?
![Three-hinged arch](img:m1k2j3h4g5f6)
- [x] Three-hinged arch
- [ ] Beam
```

- **Stored on the device only.** The picture lives in this browser's IndexedDB (`media` store). It is never uploaded to the Worker, to Cloudflare storage, or to any CDN.
- **500 KB rule.** A picture of 500 KB or less is written into the `.md` as a `data:` URI when you download it, so the file is self-contained and importing it restores the picture. A picture over 500 KB (only a GIF can be) stays on this device: the download keeps the `img:ID` line only.
- **Compression.** Every PNG, JPEG or WebP over 64 KB is scaled to 1280 px at most and re-encoded (WebP, or JPEG where WebP is unavailable) at the best quality that fits in 500 KB; the smaller of the original and the re-encoded copy is kept, and transparency becomes white. Smaller pictures are kept as they are. A GIF up to 2 MB is kept as it is so it keeps animating; a bigger one becomes a still picture. Files over 12 MB are refused.
- **Live rooms and quiz size.** Quiz size is the text plus every distinct picture. Up to 500 KB: the host sends the pictures through the hub in 7 KB encrypted chunks, as before. Over 500 KB and up to 100 MB: the lobby (and the question) shows each player a **Download quiz** button. The pictures then travel from the host's browser to the player's over a WebRTC data channel; the hub only relays the small sealed handshake. The download holds the pictures only, never the questions or the answer key. The host serves 3 downloads at a time and the rest wait in line. A player who skips it sees a note instead of each picture. Over 100 MB: the quiz cannot be saved, hosted or downloaded. If a direct connection fails (strict network or firewall) the player can try again or play without pictures.
- **Limits.** One image per question; PNG, JPEG, WebP or GIF only (no SVG, no web links). Embedded pictures do not count towards the 250 KB text limit of a quiz file. `.txt` files cannot hold images; **Download .txt** leaves them out.

### Plain-text (.txt) format

For people who would rather not use Markdown. Number each question, label options A–L, and give the answer letter. `Title`, `Description`, `Time` (seconds, 0 = no timer) and `Shuffle` are optional lines at the top. `Explanation` is optional per question.

```text
Title: IELTS vocabulary
Time: 20

1. Which word means "very large"?
A. Tiny
B. Enormous
C. Narrow
Answer: B
Explanation: Enormous means extremely large.
```

Both formats follow the same limits and can be pasted into the Text file tab or imported. The builder always saves the Markdown form; **Download .txt** exports the text form.

## 5. Storage and offline behavior

- Application shell: Service Worker + Cache API.
- Quiz files and settings: IndexedDB in the current browser profile. Question images are in a second IndexedDB store (`media`) and are removed when no saved quiz refers to them any more.
- Theme and animation packs: the files stay on the server in `public/packs/` (`playful.css`, `midnight.css`, `pop.css`). Default and Off download and store nothing. Settings has one **Themes and animations** button that opens a page with a grid of preview images (`public/packs/previews/*.png`); picking a card downloads that pack into this browser (localStorage, so it applies before first paint without a flash); going back to Default or Off deletes that copy, and the Service Worker never caches `/packs/*` (`public/_headers` also sets `no-store`). A selected pack is re-checked against the server on each load, so server updates apply automatically. Only one theme is active at a time; an animation pack can be used alongside any theme.
- Fonts: the default look uses the device's own fonts. The optional **Classic** theme uses Manrope, served from this site (`public/packs/fonts/`, SIL Open Font License), so it works offline and no font request leaves the server. No page loads anything from Google.
- Multiplayer: the server stores the host token, the hash of the join proof, the list of removed players, the lock switch and, while the room is open, a **saved copy of the game** sealed in the teacher's browser with a second key that only the teacher has (players and the server cannot read it). All of it expires with the room.
- **Live game survives a closed tab:** every few seconds while something changes, the game (questions, players, points, where everyone is) is saved to the room (`PUT /room/CODE/snap`, host token required). Players stay connected while the teacher is away. Reopening SkimQuiz in the same browser shows **Continue hosting** on the dashboard; **Continue on another device** in the host panel gives a link (and QR code) that takes the game over on another phone or computer, and the first one stops. Timers restart from the saved clock times. Pictures are read again from the device that continues. On the Wi-Fi hub the room waits 30 minutes for the teacher.
- **Moving to another device:** Settings > Storage and privacy > **Send to another device** packs every quiz and picture from IndexedDB plus the homework list (with teacher keys), share delete keys and the student's own homework results and practice history from localStorage, encrypts it in the browser and uploads it like a shared quiz. The other device opens the one-time link (or scans its QR code); it restores everything (merging, never deleting) and then deletes the server copy. Unopened links expire after 30 days. **Export backup** writes the same data to a `.json` file for offline moves.

Browser storage is not a permanent backup, so the app adds safety nets:
- After each change it asks the browser to keep this site's data when the disk fills up (`navigator.storage.persist`; silent in Chrome, Edge and Safari, skipped in Firefox where it would ask a question).
- **Automatic backup** (Settings > Storage and privacy, Chrome and Edge on computers): pick a folder once and a backup file (`skimquiz-auto-backup-DATE.json`, the newest 7 days kept) is written there a few seconds after every change to quizzes, homework, classes or shares, without questions. After a browser restart the browser may need one click to allow it again; the dashboard shows a "Resume backup" button then.
- Other browsers get a dashboard reminder when quizzes changed and there has been no backup for 2 weeks.
- Clearing site data still removes everything in the browser, so the folder backup or an exported file is what protects the work.

The app's core frontend does not load scripts, fonts, or images from third-party CDNs. Live multiplayer requires network connectivity to the selected Worker; solo play and the cached app shell do not.

## 6. Hub protocol and safety notes

- Connect to `/room/CODE?role=host&token=SECRET&jh=HASH` (host) or `?role=player&name=NAME&jp=PROOF` (player). The first host to use a code owns it until the room expires, **connected or not**: another token is refused (409), so nobody can take a room over while the teacher's connection is down. Players get 404 if no host is connected. The Worker refuses WebSockets whose `Origin` is another site, and limits room creation (`HUB_RATE`, 30 a minute per network address) and joins (40 a minute per address per room).
- **Join proof:** `PROOF` is SHA-256 of `skimquiz-join:` + the link's key, and the host sends `jh` = SHA-256 of that. A player without the full link (code typed alone, or guessed) gets `{"t":"denied","why":"key"}` and never appears on the teacher's screen. The hub never sees the key.
- **Remove and lock:** the host can send `{"kick": playerId}` (the player is told, disconnected and refused if they come back with the same identity) and `{"lock": true|false}` (no new players; players who drop out can still rejoin). The host panel has **Remove** buttons and **Lock room**.
- Host to hub: `{"d": message, "to": "playerId"?}`. Without `to`, the message goes to every player.
- Player to hub: any JSON; the host receives `{"t":"p","id":playerId,"d":message}`. The host also gets `join` and `leave` events.
- The hub keeps no quiz data, answers or timers. The only thing it stores is the leaderboard (see "Leaderboards" below). The host picks when a live room closes with the **Live room open until** box next to **Host live quiz** (5 minutes to 3 days from now; 6 hours by default). The choice is sent as `expires` (ms since 1970) when the host connects; the hub clamps it to that range, fixes it when the room first opens (a host who reconnects does not extend it) and, at that time, closes every socket and deletes the room. `lan-hub.mjs` does the same with a timer.
- **Fewer server requests:** leaderboard pages refresh every 5 seconds only while something changes, slowing to once a minute when nothing does; the TURN/ICE settings are fetched only when a live room opens, at most once a day.
- **Leaderboards (live rooms: kept 7 days, nickname and points only):** the host's browser sends the plain list `{"board": [{"n": nickname, "s": points}]}` to the hub whenever it changes (these are the only unsealed host messages). The room's Durable Object stores it and anyone can read it live with `GET /api/board/CODE`; the host panel has a **Copy live leaderboard link** button (`/#board=CODE`) and the dashboard lists recent boards. When the room closes, the board stays until 7 days after its first entry, then the alarm deletes it. The host panel's **Download results (CSV)** button saves every player's points and right/wrong per question, plus the class percentage per question, from the host's own browser.
- **Homework:** when the teacher assigns it, their browser registers it with `PUT /api/hw/ID` `{del, due, practice, proof, n}`: `del` is the SHA-256 of a secret teacher token kept in the teacher's browser, `proof` the hash of a value derived from the link's key. The server then refuses results after the due date (plus 15 minutes' grace), results without the link proof, raising a score in normal homework (only unlimited-practice homework keeps a best score), more than 60 new rows from one network address, and `DELETE` (wipe) or `PATCH {stop:1}` (close now) without the teacher token in `x-delete-token`. A student's browser posts `{k, n, s, r, p}` (`r` = one character per question: 1 right, 0 wrong, - not asked) when it finishes. Classmates see nicknames and points; the teacher's view also gets the marks, shows the share of students right on each question and downloads a CSV. Due dates can be up to 14 days ahead; results stay until 7 days after the due date. Homework can include pictures (they travel inside the encrypted copy). The link still holds the answer key and the score is worked out by the student's own browser, so a determined student can cheat: use it for homework and practice, not graded exams. `lan-hub.mjs` keeps the same lists in memory.
- **Encryption:** the host's browser makes a random 128-bit key and puts it in the join link (`https://site/#join=CODE.KEY`). Every message body is AES-GCM encrypted before it reaches the hub, so the hub only relays ciphertext (apart from the leaderboard above). It can still see the room code, player names, message sizes and timing. Players must open the link (or paste it into Join a quiz); a bare code cannot decrypt.
- **Limits:** browsers disable WebCrypto on plain `http`, so the Wi-Fi hub at `http://192.168.x.x` runs unencrypted (the hub is the host's own computer). Anyone with the join link can read the quiz, and the link's key is visible in the host's address bar history.
- **Direct links (fewer hub requests):** right after joining, each player opens a WebRTC data channel to the host (sealed `game_offer` / `game_answer` through the hub, then nothing). While it is open, that player's answers and the host's replies to that player (`answer_ack`, per-player lobby and picture messages) go over it and cost no hub request. Broadcasts (question, reveal, results) stay on the hub because one message reaches every player. The host keeps up to 60 links (`GAME_LINK_MAX`); players beyond that, or whose link fails or drops, use the hub meanwhile. A player's browser opens the link again in the background: 3 seconds after a drop, then after 10 s, 30 s and every 60 s, at most 12 retries per room (each costs one of the 600 messages the Worker allows a player, so the cap protects the connection). A link that stayed open for 30 seconds or more starts again at the 3-second wait; one that keeps flapping backs off. Each offer carries an attempt number that the host echoes in its reply, so a late reply to an old attempt is ignored. A new offer from a player replaces that player's old link, which the host may not have noticed is dead. Rough cost of a game on the hub: about one request per player to connect plus a few per question, instead of several per player per question. The Worker also closes a player connection that sends more than 600 messages in total (enough for a 200-question quiz without a direct link) or more than 20 in 5 seconds; `lan-hub.mjs` uses the same limits. A direct link never passes the Worker, so the host's browser also limits every player to 20 messages per 5 seconds on either path (`hostPlayerAllowed`): a player over the limit loses the direct link and carries on through the hub, and the host also accepts at most 4 direct-link offers per player per minute.
- **Images:** for a quiz of 500 KB or less, each picture is sent as `{type:"img", id, i, n, data}` chunks (7,000 characters of the data URI each, so a sealed frame stays near 9.5 KB, under the 12,000-character relay limit), once per room before the question that uses it; a player who joins late gets the current one on its own. Players keep them in memory only. On Cloudflare each chunk is one incoming WebSocket message, which Durable Objects billing counts at 20:1, so a 500 KB picture costs about 5 of the 100,000 free requests per day, and nothing is stored. For a bigger quiz (up to 100 MB) the pictures never use the hub: the lobby message carries `media:{bytes,count}`, a player sends a sealed `{type:"p2p_offer", sdp}`, the host answers with `{type:"p2p_answer", sdp}` (or `p2p_wait` / `p2p_fail`), and the bundle (`[4-byte header length][header JSON][image bytes]`) is streamed over a WebRTC data channel in 16 KB messages. WebRTC uses a STUN server only to find a route between the two browsers: Cloudflare's `stun:stun.cloudflare.com:3478` by default, or the ones in `STUN_URLS` (comma separated `stun:` URLs, or `none`; on one Wi-Fi network no STUN is needed). School networks often block direct connections; to add a TURN relay set `TURN_URLS` (comma separated `turn:`/`turns:` URLs), `TURN_USERNAME` and `TURN_CREDENTIAL` (Worker vars/secrets, or environment variables for `lan-hub.mjs`). Browsers read them from `GET /api/ice` at start-up (`loadIceServers` in `public/js/01-core.js`).
- **Who an answer belongs to:** the hub stamps every player message with the id of the socket it arrived on, and a direct link is bound to the id of the player whose offer opened it (the answer goes only to that player, and WebRTC's DTLS key ties the channel to that offer), so a player can only answer as themselves. A one-use token would add nothing on top, because it would be a bearer secret travelling over the same channel. An answer is `{type:"answer", index, optionIndex}`: `index` is the question the player was looking at, and the host ignores an answer for any other question, so a late answer never counts for the next one. The host accepts one answer per player per question and requires `optionIndex` to be an integer in range, and answers with `answer_ack` (which also names the question; an ack for any other question is ignored). A link can die without telling anyone, so if an answer sent on it is not acknowledged within 3 seconds the player sends it again through the hub (harmless: one answer per question) and treats the link as dropped.
- Players cannot see correct answers until the host reveals them. Scoring is trusted to the host's browser, which suits classrooms, not prize contests.
- **Security headers:** `public/_headers` sends the Content-Security-Policy, `X-Frame-Options` and related headers on every static file (Cloudflare serves those without running the Worker). Classic theme's Google font is the only outside host allowed.
- **Wi-Fi hub:** plain `http` cannot be encrypted, so anyone on the same Wi-Fi can read room traffic; use it on a trusted classroom network. Set `HOST=127.0.0.1` to keep it on one computer. It caps rooms (500), leaderboards (2,000), shared quizzes (`SHARE_TOTAL_MB`, 2 GB by default, deleted after 30 days) and uploads at once (4). Sharing, homework short links and **Send to another device** need https, because browsers turn encryption off on plain http; use **Export backup** or `.md` files there.

## Playing full page

Solo play, homework, hosting and joining a live game take over the whole page: the top menu and footer are hidden and the quiz fills the window (on screens over 1500 px wide, such as projectors, it grows up to 1500 px). The browser's own full-screen mode (F11) is never switched on; the browser's tabs and address bar stay as they are.

## Themes and animations

Only the built-in themes (Default, Classic, Playful, Midnight) and animations (Pop, Slide, Arcade) exist. They are CSS files shipped with the app in `public/packs/`, so nobody can send styling to another person's screen.

User-made custom skins were removed. They let anyone push CSS to other people through shared quizzes, skin links and live rooms. Even sanitized, that is an attack surface the app does not need. What older versions left behind is handled like this:

- On start, the app deletes the old skin list, any `custom:` theme CSS and old skin background images, then falls back to Default if a custom skin was active.
- `skin:` lines in old quiz files, `skin` fields in old shared links, live lobbies and backups, and old `#skin=` links are all ignored.

## Builds for deploying

- `npm run deploy`: builds `dist/` and deploys it. `dist/` holds two copies of the scripts: `js/` (minified, for modern browsers) and `js-es5/` (converted to ES2015, for old phones: Android 5+ / Chrome 51+, iOS 10+). `js/00-loader.js` picks the right one in each browser, so one deploy serves everyone; `npm run check:compat` checks the old-phone copy before deploying. `npm run lan:build` serves the same build on the Wi-Fi hub, and the Docker image builds it too. Running the source folder directly (`npm run lan`) serves modern browsers only.
- `npm run run:compat`: builds and checks the old-phone version and runs it locally on Wrangler (`npm run lan:compat` does the same on the Wi-Fi hub, no npm install needed).
- `npm run deploy:compat`: builds `dist-compat/` for old phones (Android 5 / Chrome 51+, iOS 10+): every script converted to ES2015 and minified the same way, then checked with `npm run check:compat` (a strict ES2015 parser, regular expressions included) before deploying. Built-ins that old phones lack (`Object.entries`, `padStart`, `Promise.prototype.finally`, `Array.prototype.flat`...) are polyfilled in `js/00-boot.js`.
- Both keep top-level and helper names: the classic scripts share one global scope, and shortened names from different files would overwrite each other.
- Keep new code ES2015-convertible: no `\p{...}` or lookbehind in regular expressions, no named capture groups, no `.at()`; `npm run check:compat` catches these.

## 7. Useful commands

```bash
npm run dev       # local development
node lan-hub.mjs  # Wi-Fi hub, no install needed
npm run typecheck # JavaScript syntax checks
npm run deploy    # deploy Worker and static assets
```

## Design and performance notes

The default look is deliberately plain and calm. The Playful theme pack (`public/packs/playful.css`) adds the Quizizz-style game look on top of it. Both are built from flat colour only so old phones and Chromebooks stay smooth:

- No blur or spread shadows, gradients, filters, `backdrop-filter`, or decorative images (question images are optional and load only when a question has one). The "3D" button feel in Playful is a solid 0-blur offset shadow.
- No transitions or animations by default (the optional Pop pack adds them). Press feedback is instant.
- Hover effects exist only on devices that can hover (`@media (hover:hover)`), so touch screens never run them.
- Cards avoid `content-visibility`, `-webkit-line-clamp` and `overflow:hidden` clipping. Measured with the CPU throttled 6×, each of these added layout work or dropped frames while scrolling a 40-quiz library.
- Icons are inline SVG symbols (one sprite at the top of `index.html`; no icon font, no emoji). They have no background shape and use `currentColor`, so every theme recolours them with its own text colour. Quiz covers get an icon from a hash of the quiz id: a colour stripe on the default, a full colour fill in Playful. The QR code is fixed black on white and is not themed.
- On phones (≤640px) the tabs become a fixed bottom bar; no JavaScript is involved.
- Answer buttons also carry a ✓ / ✗ mark and an outline, so correct/incorrect never depends on colour alone.
- The default and Playful share the same markup and layout; Playful only changes colours, borders, shadows and press feedback (plus the A/B/C/D art in the dashboard banner). Rules in a pack that the phone layout also sets are limited to `@media (min-width:641px)`, otherwise a pack, which loads after `styles.css`, would undo the phone layout.
- Theme packs override tokens. Colour tokens: `--bg --surface --surface-2 --surface-3 --text --muted --line --line-strong --edge --primary --primary-dark --primary-soft --on-primary --ptext`. Border width: `--bw` (1px default, 2px in Playful). The six answer/cover colours are `--c1`…`--c6` (with darker `--c1d`…`--c6d` edges).
- When changing `styles.css` or a bundled pack, bump `CACHE_NAME` in `public/sw.js` so installed copies pick up the new files.

## Project structure

```text
skimquiz/
├── public/                # the website (served as-is by `npm run lan`, built into dist/ by `npm run build`)
│   ├── index.html
│   ├── styles.css, exam.css
│   ├── js/                # classic scripts sharing one global scope; 00-loader.js loads them in order
│   ├── i18n/              # interface translations (kk, ru, ar, de, es, fr, pt, tr, zh)
│   ├── packs/             # built-in themes and animations, with previews
│   ├── content/           # example lesson, passage, flashcards and exam tickets
│   ├── sw.js, qr.js, _headers, manifest.webmanifest
│   └── assets/            # icon and social preview image
├── src/worker.js          # Cloudflare Worker and Durable Objects (rooms, shares, homework)
├── lan-hub.mjs            # Wi-Fi hub for a classroom or school server (no dependencies)
├── scripts/               # build (modern + old-phone copy), compat check, backup
├── deploy/                # Docker Compose, Caddy and .env.example for self-hosting
├── docs/SELF-HOSTING.md
├── tests/                 # API, security and browser tests (see tests/README.md)
├── examples/quick-science-check.md
├── Dockerfile, wrangler.jsonc, package.json
├── LICENSE, NOTICE        # GNU AGPL-3.0 and the attribution terms
├── ADOPTERS.md, SUPPORT-LETTER.md
└── README.md
```

## Classes, extra time and fair answers

- **Classes tab:** make class lists (names stay in the teacher's browser), print code slips, and set **extra time** per student (50% more or twice as long). Extra time applies to homework assigned to that class: every question's timer and the exam time limit. Students can also give themselves extra time for solo practice (Settings > Reading & focus comfort); homework ignores that setting.
- **Class lists in live rooms:** Settings > Live room > Class list. A student who joins must pick their name and type their code before playing; the check runs in the teacher's browser through sealed messages, so the hub never sees names or codes. A wrong code is refused (8 tries), the teacher sees who has not joined yet, and a student whose phone dies can sign in again on another device and keep their points. Without a class list, a second "Aruzhan" is shown as "Aruzhan (2)".
- **Typed answers are matched fairly**, in the app, on the Worker and on the Wi-Fi hub alike: letter case, extra spaces, quotes, brackets and punctuation don't count; accents are dropped (ё = е, é = e); Latin and Cyrillic look-alike letters are the same; Kazakh letters typed on a Russian keyboard count (қ = к, ә = а, ү = у, і = и). Numbers stay exact ("3,5" = "3.5", but "-3" is not "3").
- **Graded homework** shows each student which questions were right or wrong right after they hand in; the right answers appear after the due date.
- **Redemption questions** (`redemption: on`, Quiz settings > Points): at the end, another try at questions the player missed (1, plus 1 for every 15 questions, 3 at most, picked at random). A right answer wins back the question's points; nothing is taken away, and accuracy and question statistics keep the first try. Works in solo play, ordinary homework and student-paced live rooms. Host-paced rooms move everyone together, and server-graded homework never tells the student which answers were wrong before the due date, so neither has a redemption round.

## Making a quiz and its settings

- **Quiz maker:** the title, time per question, Edit as text, Import, Settings and Save sit in one bar at the top. Questions are listed on the left (a row of numbers on phones); you edit one at a time, or switch to **All questions** to proofread the whole quiz. Answers are coloured tiles: tap the circle on every right answer. Topic and explanation are folded away until you need them. Play, Give as homework and Host live are at the bottom. If saving finds a problem, the maker jumps to that question.
- **Settings:** four ready setups at the top (Quick game, Class test, Exam, Practise) set several options with one click; each option can still be changed afterwards. **Use these settings for my new quizzes** remembers the current settings (points rule included) in this browser, and every new quiz starts from them. The options are split into tabs: Basics, Timing, Points, Exam, Live room and Homework. Lessons, flashcards and exam tickets show only the tabs that apply to them. The rarely used university exam options (rules, grades, topic quotas, parts) are folded into "More exam options", and anti-cheat stays folded and off.
