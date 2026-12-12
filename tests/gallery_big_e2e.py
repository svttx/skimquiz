#!/usr/bin/env python3
# SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE.
# A gallery with 1,000 quizzes and very long titles: pages load 30 at a time, cards are added (not redrawn), the page stops at 240
# cards, and nothing spills out of its card on a phone. The server is replaced by a fake list, so no data is created.
# Usage: python3 tests/gallery_big_e2e.py http://127.0.0.1:8899
import asyncio, json, os, sys, urllib.parse
from playwright.async_api import async_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
res = []
def check(c, n): res.append(bool(c)); print(('PASS ' if c else 'FAIL ') + n, flush=True)
LONG = 'Photosynthesisandcellularrespirationwithoutanyspaces' * 3
ITEMS = [{'id': f'g{i:08d}a', 'at': 1_800_000_000_000 - i, 'title': (LONG if i % 7 == 0 else f'Quiz number {i} about a very long topic name that goes on and on ' * 2), 'description': 'x' * 500, 'subject': 'science', 'level': 'secondary', 'count': 20, 'type': 'quiz', 'lang': 'en', 'dl': True, 'reuse': True, 'tags': ['averyveryverylongtagwithoutspaces' * 2]} for i in range(1000)]
async def main():
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=['--no-sandbox'])
        ctx = await b.new_context(viewport={'width': 360, 'height': 780}, is_mobile=True, bypass_csp=True)
        pg = await ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        calls = []
        async def fake(route):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(route.request.url).query)
            start = int(q.get('cursor', ['0'])[0]); calls.append(start)
            await route.fulfill(content_type='application/json', body=json.dumps({'items': ITEMS[start:start + 30], 'cursor': str(start + 30) if start + 30 < len(ITEMS) else None}))
        await pg.route('**/api/gallery?*', fake); await pg.route('**/api/gallery', fake)
        await pg.goto(BASE); await pg.wait_for_function('typeof setView === "function" && state.db')
        await pg.evaluate("setView('gallery')")
        await pg.wait_for_selector('.gallery-card', timeout=15000)
        check(await pg.locator('.gallery-card').count() == 30, 'first page: 30 cards')
        first = await pg.evaluate("document.querySelector('.gallery-card')")
        await pg.evaluate("document.querySelector('.gallery-card').dataset.marker = 'kept'")
        for _ in range(12):
            if not await pg.locator('#galleryMore').count(): break
            await pg.click('#galleryMore'); await pg.wait_for_timeout(250)
        n = await pg.locator('.gallery-card').count()
        check(n == 240, f'stops at 240 cards ({n})')
        check(await pg.evaluate("document.querySelector('.gallery-card').dataset.marker === 'kept'"), 'Show more adds cards without redrawing the old ones')
        check('Search or use Filters' in await pg.inner_text('#galleryList'), 'tells the user to search past the cap')
        over = await pg.evaluate("""() => { const vw = document.documentElement.clientWidth; const bad = [];
          for (const el of document.querySelectorAll('#galleryList *')) { const r = el.getBoundingClientRect(); if (r.width && (r.right > vw + 1)) bad.push(el.className || el.tagName); }
          return { page: document.documentElement.scrollWidth > vw + 1, bad: bad.slice(0, 5) }; }""")
        check(not over['page'] and not over['bad'], f'nothing sticks out sideways on a 360 px phone {over}')
        await pg.screenshot(path='test-shots/gallery-big.png')
        check(not errs, f'no page errors {errs[:2]}')
        await b.close()
    print(f'\n{sum(res)} passed, {len(res) - sum(res)} failed'); sys.exit(0 if all(res) else 1)
os.makedirs('test-shots', exist_ok=True)
asyncio.run(main())
