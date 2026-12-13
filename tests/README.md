**Quick check:** `npm test` builds the app and runs every Node test (security, student codes, server marking, graded homework,
two penetration-test rounds), each against a fresh Wi-Fi hub on a free port. No Python, no browser, about a minute.
GitHub runs it and the main browser tests on every push (`.github/workflows/test.yml`).

# Tests

The browser tests (`*.py`) need Python and Playwright: `pip install playwright && python3 -m playwright install chromium`. Pass the server's address to each test, for example `python3 tests/classroom_e2e.py http://127.0.0.1:8899`.

Start a server first (`npx wrangler dev --port 8899 --var DATA_KEY:test --var ADMIN_TOKEN:adm1n-secret --var TURN_URLS:turn:turn.example.com:3478`, or `PORT=8899 ADMIN_TOKEN=adm1n-secret TURN_URLS=turn:turn.example.com:3478 node lan-hub.mjs`), then:

- `node tests/points.test.mjs` — scoring rules (no server needed)
- `node tests/security.test.mjs` — attacks that must fail (room takeover, code-only joins, kicks, locks, homework tampering, admin, gallery)
- `python3 tests/batch4_e2e.py URL` — homework resumed on another device after a closed tab, offline hand-in sent by itself, sealed progress, opening time, gradebook, paper test, question bank, My mistakes, formulas
- `python3 tests/gallery_big_e2e.py URL` — a 1,000-quiz gallery with very long titles on a small phone: paging, the 240-card cap, no overflow (uses a fake gallery, creates no data)
- `python3 tests/sheets_e2e.py URL` — Excel and CSV: Kahoot, Wayground, Kazakh and Russian sheets, export and re-import, formula-safe cells (also needs `pip install openpyxl`; LibreOffice is used if installed)
- `node tests/codes.test.mjs URL` — student codes: PBKDF2 code keys with the server's DATA_KEY HMAC, wrong and old-style codes, older homework still accepted
- `node tests/graded-api.test.mjs http://127.0.0.1:8899 1`, then restart the server and run with `2` — graded homework and persistence
- `python3 tests/classroom_e2e.py`, `python3 tests/graded_e2e.py`, `python3 tests/points_e2e.py` — full browser runs (Playwright + Chrome; pass the base URL as an argument)
- `python3 tests/device_lock_e2e.py` — device check: a second browser and an unsigned hand-in are accepted and flagged for the teacher, teacher reset
- `node tests/pentest_api.mjs URL` — student-side attacks on a locked class homework (run the Wi-Fi hub with TRUST_PROXY=1 so its forwarded-address steps count as separate networks)
- `python3 tests/pentest_browser_dump.py` — dumps a student browser and searches it for secrets
- `node tests/pentest_round2.mjs URL` — second round: players sending host commands, forged rejoin, floods, malformed/oversized/prototype-pollution payloads, unregistered homework, gallery/share/admin abuse, path tricks
- `python3 tests/xss_e2e.py URL` — script injection through every text field (CSP switched off, so it tests escaping alone)
- `npm run bench` — server CPU, memory and network data (idle, page loads, live games of 10–100 players, homework); writes the numbers used in the README charts with `--json docs/metrics/results.json`
- `node tests/load.mjs URL` — a full room of 100 players over 20 questions, the 101st refused, and a 3,000-request flood while a teacher uses the site
- `python3 tests/batch3_e2e.py URL` — fair typed answers, redemption questions (solo and student-paced live), extra time, saved quiz settings, the All-questions view, automatic folder backup, class lists in live rooms, and resuming a live game after the teacher's tab closes (and taking it over on another device)
- `python3 tests/kinds_solo_e2e.py URL`, `python3 tests/kinds_live_e2e.py URL` — the other question types (order, match, groups, several blanks, poll, open answer, word cloud, number ranges) played alone and in a live room: marking, no answers sent to phones, poll bars, word cloud and open-answer list on the teacher screen
- `python3 tests/kinds_graded_e2e.py URL` — the same types in graded class homework: answers hidden or shuffled in the student link, server marking with partial credit, the teacher marking open answers, right answers after closing
- `node tests/kinds-api.test.mjs URL` — server marking of every type (number ranges, tap on the picture, junk answers, marking open answers twice, who may mark)
- `python3 tests/kinds_builder_e2e.py URL` — the question-type picker in the maker, live checks, clicking the picture to mark the right place, and playing it
- `python3 tests/kinds_sheets_e2e.py URL` — every type through Excel export and import, and Wayground poll and open-ended rows
- `python3 tests/media_e2e.py URL` — sounds and videos in questions (file, recorded with a fake microphone), the picture library (every drawing renders), solo play, the .md download carrying them inside, a live room's phone and class screen, and homework
- `python3 tests/teams_e2e.py URL` — teams: 4 phones split evenly, the team podium and the player podium on the class screen, "Your team won!" and "Your team came 2nd" on the phones
- `python3 tests/remote_e2e.py URL` — the teacher's phone as a remote: start, next, the right answer and who is still answering, and an impostor with the remote's name but no secret
- `python3 tests/conveniences_e2e.py URL` — copy a quiz, folders, Quizlet and Google Forms paste import, homework for several classes, giving homework again, and the student's "My homework" list and dashboard card
- `python3 tests/demo_e2e.py URL` — the demo with every question type: the Make a quiz tile loads it, its picture and sound are kept, it saves, and it plays to the end with every scored question right
