# Changelog

Notable changes to SkimQuiz. Dates are in UTC+5.

## 0.3.0 — 2026-12-13

**Question types**
- Ten new kinds: put in order, match pairs, sort into groups, fill several blanks, poll, open answer, word cloud, tap on the
  picture, numbers with leeway (`9.8 ± 0.1`, `9.7..9.9`) and a true/false shortcut. They work in solo play, live rooms,
  student-paced rooms, graded homework, paper tests and Excel.
- Graded homework hides the answers of every new type; the server marks them, with partial credit. Teachers mark open answers
  with right or wrong on the results page.

**Media**
- Sounds and short videos in questions (MP3, M4A, WAV, OGG, MP4, WebM, up to 15 MB each), and recording a sound with the microphone.
- A built-in picture library of 27 drawings made on the device, offline: clocks, fractions, number lines, shapes, charts, the
  solar system, the water cycle, moon phases, weather and more, with optional letters on diagrams.

**Live games**
- Team podium, a podium that rises 3rd → 2nd → 1st, and "Your team won!" on phones.
- The teacher's phone as a remote, protected by its own secret.

**Teachers and students**
- Copy a quiz, folders in the library, import from Quizlet and Google Forms (with a script that exports a form's answers).
- Homework for several classes at once, and giving homework again with new dates.
- "My homework" for students, with a dashboard reminder of what is still to do.
- A demo quiz with every question type (Make a quiz › Demo: every question type, and `examples/`).

**Repository**
- New README with screenshots and a live-game GIF, a Deploy to Cloudflare button, a one-click update workflow,
  README in Kazakh and Russian, SECURITY.md, CONTRIBUTING.md and CODE_OF_CONDUCT.md.
- `npm test` runs the syntax check, build, old-browser check and every server test on a fresh hub; GitHub Actions runs it
  plus the browser tests on each push and pull request.
- The JavaScript is formatted with Prettier (120 columns), checked in CI. Stopping homework early now always shows
  the answers straight away (before, a request in the same millisecond could still see them hidden).

**Privacy and the Wi-Fi hub**
- Nothing loads from Google any more. The Classic theme's Manrope font is served from the site (SIL Open Font License), and
  the Content-Security-Policy no longer allows Google Fonts.
- STUN for direct phone links is a setting (`STUN_URLS`, or `none`). The default is Cloudflare's STUN server instead of Google's.
- The Wi-Fi hub can run on https: `npm run lan:https` makes its own certificate with Node's built-in crypto (no openssl, no
  packages), names every address of the computer in it, and sends `http://` visitors to `https://` on the same port. Own
  certificate files work too (`HTTPS_CERT`, `HTTPS_KEY`). With https the browser's encryption, the microphone and the phone
  remote work on Wi-Fi.
- SECURITY.md lists the outside services (only STUN). The README answers "what if the project stops?" and explains the licence terms.
- "Uni Ticket Defense" is now "Exam Ticket Practice"; new share banner and page description; screenshots show skimquiz.site.

**Languages**
- Spanish, German, French, Portuguese, Turkish, Chinese and Arabic are now complete: about 800 strings that only Kazakh
  and Russian had before.

## 0.2.0 — 2026-12-11

- Classes with personal student codes, stored as PBKDF2 + HMAC; graded homework marked by the server.
- Device flags with ECDSA P-256 keys (flags only, nobody is blocked).
- Homework that survives a lost connection (sealed progress on the server, hand-ins that wait offline), opening times and a live countdown.
- Gradebook, paper tests in up to 4 versions, question bank, "My mistakes", Excel import and export (Kahoot and Wayground templates).
- Two penetration-test rounds against both servers, and the fixes they led to.

## 0.1.0

- First public version: live quiz games for up to 100 players, homework links, flashcards, lessons, reading passages, exam
  tickets, shared quizzes and a gallery, the Wi-Fi hub and the Cloudflare Worker, 10 interface languages.
