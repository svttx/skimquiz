"""The teacher's phone as a remote: it starts the quiz, sees who answered and the right answer, moves on, and is never counted
as a player. Someone using the remote's name without the secret gets no control. Usage: python3 tests/remote_e2e.py URL"""
import asyncio, sys
from playwright.async_api import async_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
MD = "---\ntitle: Remote test\nseconds_per_question: 0\n---\n\n## 2 + 2?\n- [x] 4\n- [ ] 5\n\n## Capital of Kazakhstan?\n- [x] Astana\n- [ ] Almaty\n"
res = []
def check(c, n): res.append(bool(c)); print(('PASS ' if c else 'FAIL ') + n, flush=True)
async def main():
    errs = []
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=['--no-sandbox'])
        async def page(url, w=1280):
            ctx = await b.new_context(bypass_csp=True, viewport={'width': w, 'height': 900}); p = await ctx.new_page(); p.on('pageerror', lambda e: errs.append(str(e)))
            await p.goto(url); await p.wait_for_function('typeof setView === "function" && state.db'); return p
        t = await page(BASE + '/')
        await t.evaluate("async (md) => { await ensureEditor(); setView('make'); setMode('text'); $('#markdownInput').value = md; $('#markdownInput').dispatchEvent(new Event('input', {bubbles:true})); }", MD)
        await t.evaluate('ensureHost().then(() => hostLiveQuiz())')
        await t.wait_for_function("state.host && state.host.status === 'waiting' && state.host.code", timeout=15000)
        await t.click('[data-remote-toggle]')
        await t.wait_for_selector('.remote-box .qr svg', timeout=8000)
        check(True, 'host shows a QR code for the phone remote')
        link = await t.evaluate('hostRemoteLink(state.host)')
        # an impostor: right room key, the remote's name, wrong secret
        bad = link.rsplit('.', 1)[0] + '.' + 'x' * 43
        imp = await page(bad, 390)
        await asyncio.sleep(1.5)
        r = await page(link, 390)
        await r.wait_for_selector('[data-rc="code"]', timeout=15000)
        check(True, 'remote connects and shows its controls')
        await t.wait_for_function("state.host.remotes && state.host.remotes.size === 1", timeout=8000)
        check(await t.evaluate("state.host.players.length") == 0, 'remote (and the impostor) are not players')
        check('Waiting' not in await imp.inner_text('#remoteStage') and await imp.locator('[data-rc]').count() == 0, 'impostor without the secret gets no controls')
        jl = await t.evaluate('hostJoinLink(state.host)')
        p = await page(jl, 390); await p.wait_for_selector('#playerName'); await p.fill('#playerName', 'Ana'); await p.click('#joinForm button[type=submit]')
        await r.wait_for_function("document.querySelector('#remoteStage').textContent.includes('1 player joined')", timeout=15000)
        check(True, 'remote sees the player join')
        await r.click('[data-rc="start"]')
        await p.wait_for_function("state.player.current && state.player.current.index === 0", timeout=15000)
        check(True, 'remote started the quiz')
        await r.wait_for_function("document.querySelector('.remote-answer') && document.querySelector('.remote-answer').textContent.includes('4')", timeout=10000)
        txt = await r.inner_text('#remoteStage')
        check('0 of 1 answered' in txt and 'Ana' in txt, 'remote shows the right answer and who is still answering')
        await p.locator('.play-option').nth(await p.evaluate("state.player.current.options.indexOf('4')")).click(); await p.click('#liveSubmitButton')
        await r.wait_for_function("document.querySelector('#remoteStage').textContent.includes('1 of 1 answered') || document.querySelector('#remoteStage').textContent.includes('Showing the answer')", timeout=10000)
        check(True, 'remote count updates when the player answers')
        await r.screenshot(path='test-shots/remote-phone.png', full_page=True)
        await r.wait_for_selector('[data-rc="next"]:not([disabled])', timeout=10000)
        await r.click('[data-rc="next"]')
        await t.wait_for_function("state.host.status === 'review' || state.host.questionIndex === 1", timeout=10000)
        if await t.evaluate("state.host.status === 'review'"):
            await r.wait_for_selector('[data-rc="next"]:not([disabled])', timeout=10000)
            await r.click('[data-rc="next"]')
        await p.wait_for_function("state.player.current && state.player.current.index === 1", timeout=15000)
        check(True, 'remote moved to the next question')
        await r.click('[data-rc="lb"]') if await r.locator('[data-rc="lb"]').count() else None
        await r.click('[data-rc="code"]')
        await t.wait_for_function("state.host.showCode === true", timeout=8000)
        check(True, 'remote shows the join code on the class screen')
        await imp.evaluate("state.remote && remoteSend(state.remote, { type: 'remote_cmd', cmd: 'next' })")
        await asyncio.sleep(1)
        check(await t.evaluate("state.host.questionIndex") == 1 and await t.evaluate("state.host.status") == 'live', 'impostor commands are ignored')
        await b.close()
    check(not errs, 'no page errors ' + ' | '.join(errs[:3]))
    print(f"{sum(res)} passed, {len(res) - sum(res)} failed")
asyncio.run(main())
