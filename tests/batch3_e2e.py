"""Browser tests for: fair typed answers, redemption questions (solo and student-paced live), extra time, saved quiz settings,
the All-questions view, automatic folder backup, class lists in live rooms, and resuming a live game after the teacher's tab closes.
Usage: python3 tests/batch3_e2e.py [BASE_URL]   (needs a running server, like the other browser tests)"""
import asyncio, json, sys, os
from playwright.async_api import async_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
results = []
def check(cond, name):
    results.append((bool(cond), name))
    print(('PASS ' if cond else 'FAIL ') + name, flush=True)

TYPED = """---
title: Typed fairness
seconds_per_question: 0
---

## Capital of Kazakhstan's south?
= Шымкент

## Город?
= Қала
"""

REDEEM = """---
title: Redemption test
seconds_per_question: 0
redemption: on
points_correct: 100
points_speed: 0
---

## One plus one?
- [x] 2
- [ ] 3

## Two plus two?
- [x] 4
- [ ] 5

## Three plus three?
- [x] 6
- [ ] 7
"""

async def new_page(browser, errors, label, url=None, ctx=None):
    ctx = ctx or await browser.new_context(bypass_csp=True)
    page = await ctx.new_page()
    page.on('pageerror', lambda e: errors.append(f'{label}: {e}'))
    page.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
    await page.goto(url or (BASE + '/'))
    await page.wait_for_function('typeof setView === "function" && state.db')
    return ctx, page

async def load(page, md):
    await page.evaluate("""async (md) => { await ensureEditor(); setView('make'); showMake(true); setMode('text');
      $('#markdownInput').value = md; $('#markdownInput').dispatchEvent(new Event('input', {bubbles:true})); }""", md)

async def solo_answer(page, choice):
    await page.click(f'[data-local-option="{choice}"]')
    await page.click('#localContinue')  # Check answer
    await page.wait_for_function("!document.getElementById('localContinue') || !document.getElementById('localContinue').disabled")
    await page.click('#localContinue')  # Next question / See results

async def main():
    errors = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=['--no-sandbox'])
        ctx, t = await new_page(browser, errors, 'teacher')

        # --- fair typed answers (solo)
        ok = await t.evaluate("""async (md) => { await ensurePlay(); const q = parseMarkdownQuiz(md).questions;
          return [choiceOk(q[0], 'шымкент.'), choiceOk(q[0], '  ШЫМКЕНТ '), choiceOk(q[1], 'кала'), choiceOk(q[1], 'Kала'), choiceOk(q[1], 'дала')]; }""", TYPED)
        check(ok[:4] == [True, True, True, True] and ok[4] is False, f'typed answers: case, dots, Kazakh letters, look-alikes accepted; wrong word refused {ok}')

        # --- redemption in solo play: miss question 2, win it back
        await load(t, REDEEM)
        await t.evaluate("ensurePlay().then(() => startLocalQuiz({ raw: $('#markdownInput').value }))")
        await t.wait_for_selector('[data-local-option]')
        prompts = []
        for i in range(3):
            prompt = await t.evaluate("state.localRun.questions[state.localRun.index].prompt")
            prompts.append(prompt)
            right = await t.evaluate("correctOf(state.localRun.questions[state.localRun.index])[0]")
            await solo_answer(t, (1 - right) if 'Two' in prompt else right)
        await t.wait_for_selector('#redeemStart', timeout=5000)
        check(True, 'redemption round offered after a miss')
        await t.click('#redeemStart')
        label = await t.inner_text('.play-progress-row span')
        check('REDEMPTION 1 / 1' in label, f'redemption question labelled ({label})')
        right = await t.evaluate("correctOf(state.localRun.questions[state.localRun.index])[0]")
        await solo_answer(t, right)
        await t.wait_for_selector('#finishLocalButton', timeout=5000)
        res = await t.evaluate("({ score: state.localRun.score, correct: state.localRun.correct, n: state.localRun.questions.length, won: state.localRun.redeem.won })")
        check(res == {'score': 300, 'correct': 2, 'n': 3, 'won': 1}, f'redemption won back the points; accuracy keeps the first try {res}')
        check('Redeemed' in await t.inner_text('#playStage'), 'results show the redemption line')

        # --- extra time: own setting in solo, teacher setting in homework
        secs = await t.evaluate("""() => { saveComfort({ extraTime: 100 }); startLocalQuiz({ raw: '---\\ntitle: T\\nseconds_per_question: 10\\n---\\n\\n## Q?\\n- [x] a\\n- [ ] b\\n' });
          const s = state.localRun.quiz.secondsPerQuestion; saveComfort({ extraTime: 0 }); state.localRun = null; return s; }""")
        check(secs == 20, f'solo extra time doubles the timer ({secs}s)')
        hwsecs = await t.evaluate("""() => { saveComfort({ extraTime: 100 }); startLocalQuiz({ raw: '---\\ntitle: T\\nseconds_per_question: 10\\n---\\n\\n## Q?\\n- [x] a\\n- [ ] b\\n' }, { extra: 50 });
          const s = state.localRun.quiz.secondsPerQuestion; saveComfort({ extraTime: 0 }); state.localRun = null; return s; }""")
        check(hwsecs == 15, f"homework uses the teacher's extra time, not the student's ({hwsecs}s)")

        # --- saved settings for new quizzes
        await t.evaluate("ensureEditor().then(() => { setView('make'); showMake(true); state.builder = blankModel(); setMode('build'); })")
        await t.wait_for_selector('#bTitle')
        await t.select_option('#bSeconds', '45')
        await t.click('#quizSettingsButton')
        await t.check('#bShuffleQ')
        await t.click('#qsSaveDefaults')
        await t.click('#quizSettingsClose')
        fresh = await t.evaluate("({ s: blankModel().seconds, sh: blankModel().shuffle })")
        check(fresh == {'s': 45, 'sh': True}, f'new quizzes start with the saved settings {fresh}')
        await t.evaluate("localStorage.removeItem(QUIZ_DEFAULTS_KEY)")

        # --- All questions view
        await t.click('#addQuestion')
        await t.click('[data-mk-view="all"]')
        shown = await t.evaluate("[...document.querySelectorAll('#builderQuestions .bq')].filter((c) => getComputedStyle(c).display !== 'none').length")
        await t.click('[data-mk-view="one"]')
        one = await t.evaluate("[...document.querySelectorAll('#builderQuestions .bq')].filter((c) => getComputedStyle(c).display !== 'none').length")
        check(shown == 2 and one == 1, f'All questions shows every card, One at a time shows one ({shown}/{one})')

        # --- automatic backup to a folder (the folder picker is replaced by the browser's private file system)
        await load(t, REDEEM)
        await t.evaluate("saveCurrentQuiz()")
        await t.evaluate("window.showDirectoryPicker = async () => { const root = await navigator.storage.getDirectory(); return root.getDirectoryHandle('backup-test', { create: true }); }")
        await t.evaluate("setView('settings')")
        await t.wait_for_selector('[data-autobackup="choose"]', timeout=5000)
        await t.click('[data-autobackup="choose"]')
        await t.wait_for_selector('[data-autobackup="stop"]', timeout=5000)
        files = await t.evaluate("""async () => { const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('backup-test'); const out = [];
          for await (const [name, h] of dir.entries()) out.push([name, (await (await h.getFile()).text()).length]); return out; }""")
        check(len(files) == 1 and files[0][0].startswith('skimquiz-auto-backup-') and files[0][1] > 100, f'backup file written to the folder {files}')
        before = files[0][1]
        await load(t, REDEEM.replace('Redemption test', 'Second quiz in backup'))
        await t.evaluate("saveCurrentQuiz()")
        await t.wait_for_timeout(9500)
        after = await t.evaluate("""async () => { const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('backup-test');
          const h = await dir.getFileHandle([...(await (async () => { const n = []; for await (const [k] of dir.entries()) n.push(k); return n; })())][0]); return (await (await h.getFile()).text()); }""")
        check('Second quiz in backup' in after, 'a change is backed up again by itself a few seconds later')

        # --- live room with a class list: sign in with name and code
        await t.evaluate("""localStorage.setItem('skimquiz-classes', JSON.stringify([{ id: 'cls00009', name: '7A', created: Date.now(), students: [{ id: 'aaaaa9', name: 'Aruzhan', code: 'AAAAA9' }, { id: 'bbbbb9', name: 'Dias', code: 'BBBBB9' }] }]))""")
        await load(t, REDEEM)
        await t.evaluate("refreshHomeworkClasses(); refreshRoomExpiry(); document.getElementById('roomClass').value = 'cls00009'; document.getElementById('roomPacing').value = 'student';")
        await t.evaluate('ensureHost().then(() => hostLiveQuiz())')
        await t.wait_for_function("state.host && state.host.status === 'waiting' && state.host.code", timeout=15000)
        link = await t.evaluate('hostJoinLink(state.host)')
        sctx, s = await new_page(browser, errors, 'student', link)
        await s.fill('#playerName', 'anything')
        await s.click('#joinForm button[type=submit]')
        await s.wait_for_selector('#claimForm', timeout=10000)
        check(await t.evaluate("state.host.players.length") == 0, 'a class-list player is not in the game before signing in')
        await s.select_option('#claimSid', 'aaaaa9'); await s.fill('#claimCode', 'WRONG9'); await s.click('#claimForm button[type=submit]')
        await s.wait_for_selector('.claim-card .share-error', timeout=5000)
        check(await t.evaluate("state.host.players.length") == 0, 'a wrong code is refused')
        await s.fill('#claimCode', 'aaaaa9'); await s.click('#claimForm button[type=submit]')
        await t.wait_for_function("state.host.players.some((p) => p.name === 'Aruzhan')", timeout=5000)
        check(True, 'the right code (any letter case) joins under the class-list name')
        check('Not here yet: Dias' in await t.inner_text('#hostStage'), 'teacher sees who has not joined yet')

        # --- student-paced live with redemption, then the teacher's tab closes and the game is resumed
        await t.click('#hostStartButton')
        try: await s.wait_for_selector('[data-live-option]', timeout=10000)
        except Exception:
            print('DEBUG host', await t.evaluate("JSON.stringify([state.host.status, state.host.paced, state.host.players.map(p=>[p.qi,p.done])])"))
            print('DEBUG student', await s.evaluate("JSON.stringify([state.player.status, state.player.current && state.player.current.index])"), errors[:4])
            raise
        for i in range(3):
            await s.wait_for_function(f"state.player.current && state.player.current.index === {i}", timeout=10000)
            prompt = await s.evaluate("state.player.current.prompt")
            await s.click('[data-live-option="1"]' if 'Two' in prompt else '[data-live-option="0"]')
            if await s.locator('#liveSubmitButton').count(): await s.click('#liveSubmitButton')
            await s.wait_for_selector('#liveNextButton', timeout=10000)
            if i < 2: await s.click('#liveNextButton')
        await t.wait_for_timeout(5000)  # let a saved copy reach the server
        score_before = await t.evaluate("state.host.players[0].score")
        await t.close()
        await s.wait_for_timeout(1500)
        _, t2 = await new_page(browser, errors, 'teacher-again', ctx=ctx)
        await t2.wait_for_selector('[data-host-resume="go"]', timeout=5000)
        check(True, 'dashboard offers to continue the live game')
        await t2.click('[data-host-resume="go"]')
        await t2.wait_for_function("state.host && state.host.opened && state.host.status === 'paced'", timeout=15000)
        back = await t2.evaluate("({ n: state.host.players.length, name: state.host.players[0].name, score: state.host.players[0].score })")
        check(back == {'n': 1, 'name': 'Aruzhan', 'score': score_before}, f'game resumed with the player and points {back}')
        await s.click('#liveNextButton')
        await s.wait_for_function("state.player.current && state.player.current.redeem", timeout=10000)
        check('REDEMPTION' in await s.inner_text('.play-progress-row'), 'after resuming, the student gets the redemption question')
        await s.click('[data-live-option="0"]')
        if await s.locator('#liveSubmitButton').count(): await s.click('#liveSubmitButton')
        await s.wait_for_selector('#liveNextButton', timeout=10000)
        won = await t2.evaluate("state.host.players[0].redeem && state.host.players[0].redeem.won")
        check(won == 1, 'redemption point won in a live student-paced room')

        # --- continue on another device
        link2 = await t2.evaluate("hostContinueLink(state.host)")
        octx = await browser.new_context(bypass_csp=True)
        _, other = await new_page(browser, errors, 'other-device', link2, ctx=octx)
        await other.wait_for_function("state.host && state.host.opened", timeout=15000)
        await t2.wait_for_selector('#hostMovedOk', timeout=10000)
        check(await other.evaluate("state.host.players[0].name") == 'Aruzhan', 'another device takes the game over; the first one stops')

        bad = [e for e in errors if 'favicon' not in e]
        check(not bad, f'no page errors {bad[:3]}')
        await browser.close()
    failed = [n for ok, n in results if not ok]
    print(f"{len(results) - len(failed)} passed, {len(failed)} failed")

asyncio.run(main())
