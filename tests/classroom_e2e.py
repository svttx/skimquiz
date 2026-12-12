import asyncio, json, sys, os
from playwright.async_api import async_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
OUT = 'test-shots'
os.makedirs(OUT, exist_ok=True)
results = []
def check(cond, name):
    results.append((bool(cond), name))
    print(('PASS ' if cond else 'FAIL ') + name, flush=True)

# 1x1 red PNG as a question picture
PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='
QUIZ = f"""---
title: Browser test quiz
seconds_per_question: 0
---

## What is 2 + 2?
![sum]({PNG})
- [ ] 3
- [x] 4

## Capital of France?
- [x] Paris
- [ ] Rome

## Water is?
- [x] H2O
- [ ] CO2
"""

async def new_page(browser, errors, label, url=None):
    ctx = await browser.new_context(accept_downloads=True, bypass_csp=True)
    page = await ctx.new_page()
    page.on('pageerror', lambda e: errors.append(f'{label}: {e}'))
    page.on('console', lambda m: errors.append(f'{label} console: {m.text}') if m.type == 'error' and 'Content Security Policy' in m.text else None)
    page.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
    await page.goto(url or (BASE + '/'))
    await page.wait_for_function('typeof setView === "function" && state.db')
    return ctx, page

async def load_quiz(page):
    await page.evaluate("""async (md) => {
      await ensureEditor(); setView('make'); setMode('text');
      $('#markdownInput').value = md; $('#markdownInput').dispatchEvent(new Event('input', {bubbles:true}));
    }""", QUIZ)

async def main():
    errors = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=['--no-sandbox'])
        tctx, teacher = await new_page(browser, errors, 'teacher')
        await load_quiz(teacher)
        await teacher.evaluate('ensureHost().then(() => hostLiveQuiz())')
        await teacher.wait_for_function("state.host && state.host.status === 'waiting' && state.host.code", timeout=15000)
        link = await teacher.evaluate('hostJoinLink(state.host)')
        code = await teacher.evaluate('state.host.code')
        check('#join=' in link and '.' in link.split('#join=')[1], 'host shows a join link with key')
        check(await teacher.locator('[data-lock-toggle]').count() > 0, 'lock button shown')

        # student 1 joins with the link
        sctx, student = await new_page(browser, errors, 'student', link)
        await student.wait_for_selector('#playerName')
        await student.fill('#playerName', 'Alex')
        await student.click('#joinForm button[type=submit]')
        await teacher.wait_for_function("state.host.players.some(p => p.name === 'Alex')", timeout=10000)
        check(True, 'student with link appears on teacher screen')

        # student 2 types the code only
        cctx, coder = await new_page(browser, errors, 'coder')
        await coder.evaluate("setView('join')")
        await coder.fill('#roomCode', code)
        await coder.fill('#playerName', 'CodeOnly')
        await coder.click('#joinForm button[type=submit]')
        await coder.wait_for_function("state.player && state.player.status === 'error'", timeout=10000)
        msg = await coder.evaluate('state.player.error')
        check('QR' in msg or 'link' in msg, f'code-only student gets a clear message: "{msg[:70]}..."')
        names = await teacher.evaluate('state.host.players.map(p => p.name)')
        check('CodeOnly' not in names, 'code-only student is not on teacher screen')

        # student 3 joins then gets removed
        kctx, kid = await new_page(browser, errors, 'kicked', link)
        await kid.wait_for_selector('#playerName')
        await kid.fill('#playerName', 'Troll')
        await kid.click('#joinForm button[type=submit]')
        await teacher.wait_for_function("state.host.players.some(p => p.name === 'Troll')", timeout=10000)
        await teacher.screenshot(path=f'{OUT}/host-lobby.png', full_page=True)
        tid = await teacher.evaluate("state.host.players.find(p => p.name === 'Troll').id")
        await teacher.click(f'[data-kick="{tid}"]')
        await kid.wait_for_function("state.player && state.player.status === 'error'", timeout=10000)
        check('removed' in await kid.evaluate('state.player.error'), 'removed student sees "removed" message')
        check('Troll' not in await teacher.evaluate('state.host.players.map(p => p.name)'), 'removed student gone from list')

        # play the quiz: Alex answers, teacher reveals, CSV
        await teacher.click('#hostStartButton')
        for i in range(3):
            await student.wait_for_function(f"state.player.current && state.player.current.index === {i}", timeout=10000)
            if i == 0:
                await student.wait_for_function("document.querySelector('#livePlayerStage img[src]')", timeout=10000)
                check(True, 'picture reached the student')
            await student.wait_for_timeout(1200)
            await student.locator('.play-option').nth(1 if i == 0 else 0).click()
            if await student.locator('#liveSubmitButton').count():
                await student.click('#liveSubmitButton')
            await teacher.wait_for_function(f"state.host.questionIndex === {i} && state.host.status === 'review'", timeout=15000)
            if i < 2:
                await teacher.click('#hostNextButton')
        await teacher.evaluate("sendHost('end')")
        await teacher.wait_for_function("state.host.status === 'finished'")
        async with teacher.expect_download() as dl:
            await teacher.click('#hostCsvButton')
        path = await (await dl.value).path()
        csv = open(path, encoding='utf-8-sig').read()
        print(csv)
        check('Alex' in csv and 'Q1' in csv and '% correct' in csv, 'live results CSV has players and questions')

        # homework with a picture
        await load_quiz(teacher)
        await teacher.evaluate("refreshHomeworkDue()")
        await teacher.evaluate("ensureHomework().then(() => homeworkAssign())")
        await teacher.wait_for_function("(JSON.parse(localStorage.getItem('skimquiz-homework')||'[]')[0]||{}).reg === true", timeout=15000)
        hw = await teacher.evaluate("JSON.parse(localStorage.getItem('skimquiz-homework'))[0]")
        check(hw['link'].startswith(BASE + '/#hw=s'), 'homework with picture uses short server link')
        check(hw.get('token') and hw.get('reg'), 'homework registered with teacher key')

        hctx, hs = await new_page(browser, errors, 'hw-student', hw['link'])
        await hs.wait_for_selector('#hwName', timeout=15000)
        await hs.fill('#hwName', 'Mia')
        await hs.click('#hwStartForm button[type=submit]')
        await hs.wait_for_function("state.localRun && state.localRun.homework", timeout=10000)
        await hs.wait_for_function("document.querySelector('#playStage img[src]')", timeout=10000)
        check(True, 'homework picture shown to student')
        # answer all three: first wrong, others right
        for i in range(3):
            await hs.wait_for_function(f"state.localRun && state.localRun.index === {i} && document.querySelector('[data-local-option]')", timeout=10000)
            pick = await hs.evaluate("() => { const q = state.localRun.questions[state.localRun.index]; return state.localRun.index === 0 ? (q.correctIndex === 0 ? 1 : 0) : q.correctIndex; }")
            await hs.click(f'[data-local-option="{pick}"]')
            await hs.click('#localContinue')
            await hs.wait_for_timeout(800)
            await hs.screenshot(path=f'{OUT}/hw-step-{i}.png')
            print('after submit', i, await hs.evaluate("() => ({index: state.localRun && state.localRun.index, locked: state.localRun && state.localRun.locked, buttons: [...document.querySelectorAll('#playStage button')].map(b => (b.id || '') + ':' + b.textContent.trim().slice(0,30))})"))
            await hs.wait_for_function(f"!state.localRun || state.localRun.index > {i} || state.localRun.locked || document.querySelector('#hwSendNote')", timeout=10000)
            if await hs.locator('#localNextButton').count():
                await hs.click('#localNextButton')
            elif await hs.locator('#localContinue:not([disabled])').count():
                await hs.click('#localContinue')
        await hs.wait_for_function("document.querySelector('#hwSendNote') && /leaderboard/.test(document.querySelector('#hwSendNote').textContent) && !/Sending/.test(document.querySelector('#hwSendNote').textContent)", timeout=15000)
        check('on the class leaderboard' in await hs.inner_text('#hwSendNote'), 'student result accepted by server')
        await hs.screenshot(path=f'{OUT}/homework-student.png', full_page=True)

        # teacher details: per-question + CSV
        await teacher.evaluate(f"state.hwOpen = null; state.hw = {{ selected: '{hw['id']}' }}; setView('homework')")
        await teacher.wait_for_selector('[data-board-csv]', timeout=15000)
        await teacher.screenshot(path=f'{OUT}/homework-teacher.png', full_page=True)
        per_q = await teacher.inner_text('.board-questions')
        print(per_q)
        check('%' in per_q and 'Q1' in per_q, 'teacher sees per-question summary')
        async with teacher.expect_download() as dl:
            await teacher.click('[data-board-csv]')
        csv2 = open(await (await dl.value).path(), encoding='utf-8-sig').read()
        print(csv2)
        check('Mia' in csv2 and 'Q3' in csv2, 'homework CSV downloads')

        # move library to another device
        await teacher.evaluate("setView('settings')")
        await teacher.click('#moveSendButton')
        await teacher.wait_for_selector('#moveBody .share-link', timeout=20000)
        move_link = await teacher.input_value('#moveBody .share-link')
        await teacher.screenshot(path=f'{OUT}/move-send.png', full_page=False)
        check('#move=' in move_link, 'one-time transfer link made')
        dctx, device2 = await new_page(browser, errors, 'device2', move_link)
        await device2.wait_for_selector('#moveRestore', timeout=15000)
        await device2.click('#moveRestore')
        await device2.wait_for_function("/Done\\./.test(document.querySelector('#moveBody').textContent)", timeout=15000)
        n = await device2.evaluate("state.quizzes.length")
        hw2 = await device2.evaluate("JSON.parse(localStorage.getItem('skimquiz-homework')||'[]').length")
        check(n >= 1 and hw2 >= 1, f'other device received {n} quiz(zes) and {hw2} homework')
        await device2.screenshot(path=f'{OUT}/move-receive.png', full_page=False)
        # second use of the same link fails
        d3ctx, device3 = await new_page(browser, errors, 'device3', move_link)
        await device3.wait_for_selector('#moveBody .share-error', timeout=15000)
        check('already used' in await device3.inner_text('#moveBody'), 'transfer link works only once')

        await browser.close()
    real_errors = [e for e in errors if 'favicon' not in e]
    check(not real_errors, 'no page errors or CSP violations' + (': ' + ' | '.join(real_errors[:5]) if real_errors else ''))
    print(f"\n{sum(1 for ok, _ in results if ok)} passed, {sum(1 for ok, _ in results if not ok)} failed")

asyncio.run(main())
