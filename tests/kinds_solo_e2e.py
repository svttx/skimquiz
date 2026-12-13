import asyncio, sys
from playwright.async_api import async_playwright
BASE = (sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899').rstrip('/')
MD = open('tests/fixtures/allkinds.md').read()
async def main():
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=['--no-sandbox']); ctx = await b.new_context(bypass_csp=True, viewport={'width': 420, 'height': 900}); p = await ctx.new_page()
        errs = []; p.on('pageerror', lambda e: errs.append(str(e)))
        await p.goto(BASE); await p.wait_for_function('typeof setView === "function" && state.db')
        await p.evaluate("async (md) => { await ensurePlay(); startLocalQuiz({ raw: md }); }", MD)
        for i in range(9):
            q = await p.evaluate("(() => { const r = state.localRun; const q = r.questions[r.index]; return { kind: q.kind || 'choice', key: q.key || null, n: (q.options || []).length, lefts: (q.lefts || []).length, groups: q.groups || null, correct: q.correctIndexes }; })()")
            k = q['kind']
            if k == 'order':
                # press arrows until correct: move items according to key
                for target in range(q['n']):
                    while True:
                        cur = await p.evaluate("[...document.querySelectorAll('[data-qk-order] li')].map((li) => Number(li.dataset.i))")
                        want = q['key'][target]; pos = cur.index(want)
                        if pos == target: break
                        await p.locator('[data-qk-order] li').nth(pos).locator('[data-qk-up]').click()
            elif k == 'match':
                for i2, v in enumerate(q['key']): await p.select_option(f'[data-qk-match="{i2}"]', str(v))
            elif k == 'groups':
                for i2, g in enumerate(q['key']): await p.click(f'[data-qk-group="{i2}:{g}"]')
            elif k == 'blanks':
                await p.fill('[data-qk-blank="0"]', '100'); await p.fill('[data-qk-blank="1"]', '212')
            elif k == 'poll': await p.click('[data-qk-pick="1"]')
            elif k == 'open': await p.fill('[data-qk-text]', 'Plants make sugar from light')
            elif k == 'cloud': await p.fill('[data-qk-text]', 'fun')
            elif k == 'text': await p.fill('#localTyped', '9,75')
            else: await p.click(f"[data-local-option=\"{q['correct'][0]}\"]")
            await p.screenshot(path=f'/tmp/shots/kind{i}-{k}.png')
            await p.click('#localContinue'); await p.wait_for_timeout(200)
            fb = await p.inner_text('#localFeedback')
            print(i, k, '->', fb[:90].replace('\n', ' '))
            await p.click('#localContinue'); await p.wait_for_timeout(200)
        res = await p.evaluate("({ score: state.localRun?.score, correct: state.localRun?.correct, text: document.querySelector('#playStage').innerText.slice(0, 200) })")
        print('result', res, 'errors', errs)
        checks = [(res['correct'] == 6 and res['score'] == 3000 and '100%' in res['text'], 'every scored question marked right (6/6, 3000 points)'), (not errs, 'no page errors')]
        for ok, name in checks: print(('PASS ' if ok else 'FAIL ') + name)
        print(f"{sum(ok for ok, _ in checks)} passed, {sum(not ok for ok, _ in checks)} failed")
        await b.close()
asyncio.run(main())
