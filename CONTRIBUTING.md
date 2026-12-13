# Contributing

Thank you for helping. SkimQuiz is used in real classrooms, so the bar is: simple for teachers, safe for students, light on old phones.

## Ways to help without code

- Tell us you use it: add your school to [ADOPTERS.md](ADOPTERS.md) or open a "We use SkimQuiz" issue.
- Report a bug with the steps, the browser and the device. Screenshots help.
- Improve a translation: the files are in `public/i18n/` (English text → your language). Kazakh and Russian are complete;
  the other languages have gaps.
- Share a quiz in the in-app gallery.

## Working on the code

```bash
git clone https://github.com/svttx/skimquiz.git
cd skimquiz
npm install
npm run lan            # the app at http://localhost:8787, no internet needed
npm test               # build, security and server tests, about a minute, Node only
npm run format         # Prettier: formats the JavaScript the same way everywhere
npm run build          # what gets deployed (minified, plus the copy for old phones)
```

- The front end is plain JavaScript files in `public/js/`, loaded on demand. They share one global scope, and the build fails
  if two files define the same top-level name.
- The server code is in two files that must stay in step: `src/worker.js` (Cloudflare) and `lan-hub.mjs` (Wi-Fi hub and own server).
  A change to marking, homework or rooms goes into both.
- Run `npm run format` and `npm test` before a pull request; GitHub also runs it, plus the main browser tests, on every push. The browser tests
  (Python and Playwright) are described in [tests/README.md](tests/README.md): run the ones for the part you changed.
- Write interface text in plain English for teachers and students, and add it to `public/i18n/kk.json` and `ru.json` if you can.

## Rules for changes

- No trackers, analytics, ads, third-party scripts or accounts.
- Never send a student's answers key, a code or a name to the server in readable form.
- Keep it working offline and on the Wi-Fi hub.
- Security problems: see [SECURITY.md](SECURITY.md), not a public issue.

By contributing you agree that your work is released under the project's licence ([LICENSE](LICENSE) and [NOTICE](NOTICE)).
