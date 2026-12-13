# Security

SkimQuiz is used for homework and exams, so its security model is part of the product. This page says what it protects, how,
and what it does not protect. The full details are in [docs/TECHNICAL.md](docs/TECHNICAL.md).

## Reporting a problem

Please report security problems privately: use **Security › Report a vulnerability** on
[github.com/svttx/skimquiz](https://github.com/svttx/skimquiz/security), or open an issue that only says you have something to
report, without the details. You will get an answer within a week. There is no bounty, but you will be credited in the
changelog if you want.

## How it works in one picture

```
Live game      host browser ──AES-GCM (key only in the #link)──▶ server relays ciphertext ──▶ player browsers
Shared quiz    browser ──AES-GCM, random 128-bit key in the #link──▶ server stores ciphertext
Student code   student browser: PBKDF2-SHA-256 ×100,000 ──▶ server: HMAC-SHA-256(DATA_KEY) ──▶ stored
Graded work    link holds questions only ──▶ browser sends choices ──▶ server marks with the key it keeps
At rest        everything the server keeps ──AES-GCM(DATA_KEY)──▶ storage
```

## What it protects

| Threat | Protection |
|---|---|
| A student reads the answers in the page or the network traffic | With server marking, answers, typed answers and explanations are never sent to students until the due date. Order and match items are shuffled; group and gap answers are replaced. |
| A student marks their own work or changes their score | The browser sends only the choices; the server marks them. Speed is not scored in graded work, because a device's clock cannot be trusted. |
| A student hands in as a classmate | Personal codes, checked on the server. Wrong codes are refused and rate-limited (10 per name per network in 15 minutes, 60 per hour) and flagged. |
| A copy of the server's data leaks | Codes are stretched with PBKDF2 in the browser and stored as HMAC with a key derived from `DATA_KEY`; everything stored is AES-GCM encrypted with `DATA_KEY`. Without that key the copy is unreadable and cannot be tested against guesses. |
| The server operator reads live games, shared quizzes or saved progress | End-to-end encrypted in the browser; keys travel only in the part of the link after `#`, which browsers never send. |
| A student deletes or changes results | Only the teacher's browser holds the teacher key (its hash is on the server). |
| Someone joins a live room with a guessed code | A join proof derived from the link's key is required; a typed code alone is refused. |
| A student uses someone else's device, or two students share one | An ECDSA P-256 key that cannot leave the browser signs each attempt; mismatches are flagged for the teacher (never blocked). |
| Script injection through quiz text or names | Every text is escaped; a strict Content-Security-Policy blocks inline and third-party scripts. Tested through every text field. |

## What it does not protect

Being honest about limits matters more than a long list above.

- **A malicious server operator** cannot read live games, shared quizzes or saved progress, but it can see room codes,
  nicknames, message sizes and timing, can refuse or delay messages, and could serve a changed version of the app. Host it
  yourself, or on a host you trust.
- **Without server marking**, ordinary homework and solo play carry the answer key in the page (that is what lets them work
  offline). Use server marking for anything graded.
- **Device flags make cheating visible, not impossible.** A technically skilled student with access to a laptop's disk could
  copy the browser's key. On phones the app sandbox prevents this. SkimQuiz deliberately does not use passkeys or accounts.
- **The Wi-Fi hub on plain `http`** cannot use the browser's encryption. Start it with `--https` (`npm run lan:https`): it makes
  its own certificate, so phones show a one-time warning, but the connection and live games are then encrypted.
- **Live game scores** are worked out by the teacher's browser: fine for a classroom, not for prize contests.
- **Floods of requests** are refused but still count against a Cloudflare plan; add the rate-limiting rule in
  [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md).

## Outside services

SkimQuiz loads nothing from Google or any other third party: no analytics, no ads, no fonts or scripts from a CDN. The
Content-Security-Policy only allows the site itself. The optional Classic theme's font is served from the site.

The one outside service is a **STUN server**, which two browsers ask "what is my public address?" so they can connect
directly for big picture downloads in live games. It sees that address and nothing else. The default is Cloudflare's
(`stun.cloudflare.com`), the company that already hosts skimquiz.site; set `STUN_URLS` to your own server, or to `none`.
On one Wi-Fi network no STUN server is needed.

## Cryptography used

Only the browser's built-in Web Crypto and Node's `crypto`: AES-GCM (128-bit keys in links, 256-bit derived at rest),
PBKDF2-SHA-256 (100,000 rounds), HMAC-SHA-256, SHA-256, ECDSA P-256 (non-extractable keys) and `crypto.getRandomValues` for
every random value. No crypto libraries, no `Math.random` for anything secret.
