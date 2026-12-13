import sys
import asyncio
from playwright.async_api import async_playwright
BASE = (sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899').rstrip('/')
MD = open('tests/fixtures/allkinds.md').read()
async def answer(p, q):
    k = q['kind']
    if k == 'order':
        for target in range(len(q['options'])):
            while True:
                cur = await p.evaluate("[...document.querySelectorAll('[data-qk-order] li')].map((li) => Number(li.dataset.i))")
                want = q['key'][target]; pos = cur.index(want)
                if pos == target: break
                await p.locator('[data-qk-order] li').nth(pos).locator('[data-qk-up]').click()
    elif k == 'match':
        for i, v in enumerate(q['key']): await p.select_option(f'[data-qk-match="{i}"]', str(v))
    elif k == 'groups':
        for i, g in enumerate(q['key']): await p.click(f'[data-qk-group="{i}:{g}"]')
    elif k == 'blanks': await p.fill('[data-qk-blank="0"]', '100'); await p.fill('[data-qk-blank="1"]', '212')
    elif k == 'poll': await p.click('[data-qk-pick="0"]')
    elif k == 'open': await p.fill('[data-qk-text]', 'Plants make sugar')
    elif k == 'cloud': await p.fill('[data-qk-text]', 'Fun')
    elif k == 'text': await p.fill('#liveTyped', '9.8')
    else: await p.locator('.play-option').nth(q['correct'][0]).click()
    await p.click('#liveSubmitButton')
async def main():
    leaks = []
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=['--no-sandbox'])
        async def page(url):
            ctx = await b.new_context(bypass_csp=True); p = await ctx.new_page(); errs = []; p.on('pageerror', lambda e: errs.append(str(e))); p.errs = errs
            await p.goto(url); await p.wait_for_function('typeof setView === "function" && state.db'); return p
        t = await page(BASE + '/')
        await t.evaluate("async (md) => { await ensureEditor(); setView('make'); setMode('text'); $('#markdownInput').value = md; $('#markdownInput').dispatchEvent(new Event('input', {bubbles:true})); }", MD)
        await t.evaluate('ensureHost().then(() => hostLiveQuiz())')
        await t.wait_for_function("state.host && state.host.status === 'waiting' && state.host.code", timeout=15000)
        link = await t.evaluate('hostJoinLink(state.host)')
        p = await page(link); await p.wait_for_selector('#playerName'); await p.fill('#playerName', 'Ana'); await p.click('#joinForm button[type=submit]')
        await t.wait_for_timeout(1500); await t.click('#hostStartButton')
        for qi in range(9):
            await p.wait_for_function(f"state.player.current && state.player.current.index === {qi}", timeout=15000)
            pub = await p.evaluate("JSON.stringify(state.player.current)")
            hq = await t.evaluate(f"(() => {{ const q = state.host.quiz.questions[{qi}]; return {{ kind: q.kind || 'choice', key: q.key || null, options: q.options, correct: q.correctIndexes }}; }})()")
            leak = hq['key'] is not None and '"key"' in pub
            await answer(p, hq)
            await t.wait_for_function(f"state.host.status === 'review' || Object.keys(state.host.answers || {{}}).length >= 1", timeout=15000)
            if await t.evaluate("state.host.status") != 'review':
                await t.evaluate("hostReveal ? hostReveal() : null") if await t.evaluate("typeof hostReveal === 'function'") else None
            await t.wait_for_function("state.host.status === 'review'", timeout=20000)
            stat = await t.evaluate(f"(() => {{ const s = state.host.qStats[{qi}]; return {{ right: s.right, got: s.got, texts: s.texts || null }}; }})()")
            chart = await t.evaluate("(document.querySelector('.host-bars, .qk-cloud, .qk-open-list') || {}).textContent || ''")
            await p.wait_for_timeout(400)
            ptxt = (await p.inner_text('#livePlayerStage')).replace('\n', ' ')[:110]
            print(qi, hq['kind'], 'right', stat['right'], 'got', stat['got'], 'leak' if leak else 'no-leak', '| host:', chart[:50].replace('\n',' '), '| phone:', ptxt)
            leaks.append(bool(leak))
            if qi < 8: await t.click('#hostNextButton')
        score = await t.evaluate("state.host.players[0].score")
        print('score', score, 'errors', t.errs, p.errs)
        checks = [(score == 3000, 'every scored question marked right on the host (3000 points)'), (not any(leaks), 'no right answers sent to the phone'), (not t.errs and not p.errs, 'no page errors')]
        for ok, name in checks: print(('PASS ' if ok else 'FAIL ') + name)
        print(f"{sum(ok for ok, _ in checks)} passed, {sum(not ok for ok, _ in checks)} failed")
        await b.close()
asyncio.run(main())
