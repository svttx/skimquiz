# Tests

The browser tests (`*.py`) need Python and Playwright: `pip install playwright && python3 -m playwright install chromium`. Pass the server's address to each test, for example `python3 tests/classroom_e2e.py http://127.0.0.1:8899`.

Start a server first (`npx wrangler dev --port 8899 --var DATA_KEY:test --var ADMIN_TOKEN:adm1n-secret --var TURN_URLS:turn:turn.example.com:3478`, or `PORT=8899 ADMIN_TOKEN=adm1n-secret TURN_URLS=turn:turn.example.com:3478 node lan-hub.mjs`), then:

- `node tests/points.test.mjs` — scoring rules (no server needed)
- `node tests/security.test.mjs` — attacks that must fail (room takeover, code-only joins, kicks, locks, homework tampering, admin, gallery)
- `node tests/codes.test.mjs URL` — student codes: PBKDF2 code keys with the server's DATA_KEY HMAC, wrong and old-style codes, older homework still accepted
- `node tests/graded-api.test.mjs http://127.0.0.1:8899 1`, then restart the server and run with `2` — graded homework and persistence
- `python3 tests/classroom_e2e.py`, `python3 tests/graded_e2e.py`, `python3 tests/points_e2e.py` — full browser runs (Playwright + Chrome; pass the base URL as an argument)
- `python3 tests/device_lock_e2e.py` — device check: a second browser and an unsigned hand-in are accepted and flagged for the teacher, teacher reset
- `node tests/pentest_api.mjs URL` — student-side attacks on a locked class homework (run the Wi-Fi hub with TRUST_PROXY=1 so its forwarded-address steps count as separate networks)
- `python3 tests/pentest_browser_dump.py` — dumps a student browser and searches it for secrets
- `node tests/pentest_round2.mjs URL` — second round: players sending host commands, forged rejoin, floods, malformed/oversized/prototype-pollution payloads, unregistered homework, gallery/share/admin abuse, path tricks
- `python3 tests/xss_e2e.py URL` — script injection through every text field (CSP switched off, so it tests escaping alone)
- `node tests/load.mjs URL` — a full room of 100 players over 20 questions, the 101st refused, and a 3,000-request flood while a teacher uses the site
- `python3 tests/batch3_e2e.py URL` — fair typed answers, redemption questions (solo and student-paced live), extra time, saved quiz settings, the All-questions view, automatic folder backup, class lists in live rooms, and resuming a live game after the teacher's tab closes (and taking it over on another device)
