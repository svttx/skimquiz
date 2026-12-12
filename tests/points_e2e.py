import asyncio, sys
from playwright.async_api import async_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
QUIZ = """---
title: Points test
seconds_per_question: 0
---

## 2 + 2?
- [ ] 3
- [x] 4

## Pick the even numbers
- [x] 2
- [x] 4
- [ ] 5
- [x] 8
"""
res=[]
def check(c,n): res.append(c); print(('PASS ' if c else 'FAIL ')+n, flush=True)
async def page_at(b, url, errs, label):
    ctx = await b.new_context(bypass_csp=True); p = await ctx.new_page()
    p.on('pageerror', lambda e: errs.append(f'{label}: {e}'))
    p.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
    await p.goto(url); await p.wait_for_function('typeof setView === "function" && state.db'); return p
async def answer(p, i, picks):
    await p.wait_for_function(f"state.player.current && state.player.current.index === {i}", timeout=10000)
    await p.wait_for_timeout(1200)
    for k in picks: await p.locator('.play-option').nth(k).click()
    await p.click('#liveSubmitButton')
async def main():
    errs=[]
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=['--no-sandbox'])
        t = await page_at(b, BASE + '/', errs, 'teacher')
        await t.evaluate("""async (md) => { await ensureEditor(); setView('make'); showMake(true); setMode('text'); $('#markdownInput').value = md; $('#markdownInput').dispatchEvent(new Event('input', {bubbles:true})); }""", QUIZ)
        await t.click('#quizSettingsButton')
        await t.click('#qsTab-points')
        await t.click('[data-g="preset:partial"]')
        await t.click('#roomGame .qs-more summary')
        await t.fill('[data-pt="correct"]', '10'); await t.fill('[data-pt="wrong"]', '3')
        await t.locator('[data-pt="wrong"]').dispatch_event('change')
        note = await t.inner_text('#gPointsNote'); md = await t.inner_text('#gMd')
        print(note); print(md)
        check('loses 3' in note and 'points_wrong: 3' in md and 'partial_credit: on' in md, 'panel shows rule and file lines')
        await t.screenshot(path='test-shots/points-panel.png', full_page=False)
        await t.click('#gApply')
        check('points_wrong: 3' in await t.input_value('#markdownInput'), 'rule written into the quiz file')
        await t.click('#qsTab-live')
        await t.click('#dialogHostButton')
        await t.wait_for_function("state.host && state.host.status === 'waiting'", timeout=15000)
        link = await t.evaluate('hostJoinLink(state.host)')
        players = {}
        for name in ['Ann', 'Ben', 'Cat']:
            p = await page_at(b, link, errs, name); await p.fill('#playerName', name); await p.click('#joinForm button[type=submit]'); players[name] = p
        await t.wait_for_function("state.host.players.length === 3", timeout=10000)
        check('Points: +10 right' in await players['Ann'].inner_text('#livePlayerStage'), 'students see the points rule in the lobby')
        await t.click('#hostStartButton')
        await answer(players['Ann'], 0, [1]); await answer(players['Ben'], 0, [0]); await answer(players['Cat'], 0, [0])
        await t.wait_for_function("state.host.status === 'review' && state.host.questionIndex === 0", timeout=10000)
        await t.click('#hostNextButton')
        await answer(players['Ann'], 1, [0,1,3]); await answer(players['Ben'], 1, [0,1]); await answer(players['Cat'], 1, [0,2])
        await t.wait_for_function("state.host.status === 'review' && state.host.questionIndex === 1", timeout=10000)
        scores = await t.evaluate("Object.fromEntries(state.host.players.map(p => [p.name, p.score]))")
        print(scores)
        # Ann: 10 + 10 = 20. Ben: wrong(-3 -> floor 0) + 2/3 of 10 = 7. Cat: 0 + (1-1)/3 = 0 -> wrong -3 -> 0
        check(scores == {'Ann': 20, 'Ben': 7, 'Cat': 0}, 'live scores follow the teacher rule (20 / 7 / 0)')
        await b.close()
    check(not errs, 'no page errors ' + ' | '.join(errs[:3]))
    print(f"{sum(res)} passed, {len(res)-sum(res)} failed")
asyncio.run(main())
