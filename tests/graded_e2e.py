import asyncio, json, sys
from playwright.async_api import async_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
QUIZ = """---
title: Graded test
seconds_per_question: 0
shuffle_questions: true
shuffle_options: true
points_correct: 10
points_speed: 0
points_wrong: 2
partial_credit: on
---

## Capital of France?
- [x] Paris
- [ ] Rome
- [ ] Berlin
> Explanation: Paris has been the capital for centuries.

## Pick the even numbers
- [x] 2
- [x] 4
- [ ] 5

## Type the chemical symbol for water
= H2O | h2o
"""
res=[]
def check(c,n): res.append(bool(c)); print(('PASS ' if c else 'FAIL ')+n, flush=True)
async def page_at(b, url, errs, label):
    ctx = await b.new_context(bypass_csp=True); p = await ctx.new_page()
    p.on('pageerror', lambda e: errs.append(f'{label}: {e}'))
    p.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
    await p.goto(url); await p.wait_for_function('typeof setView === "function" && state.db'); return p
async def main():
    errs=[]
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=['--no-sandbox'])
        t = await page_at(b, BASE + '/', errs, 'teacher')
        # class via the UI
        await t.click('[data-view="classes"]')
        await t.wait_for_selector('#clsNewName')
        await t.fill('#clsNewName', '9B Physics'); await t.fill('#clsNewNames', 'Alex Petrov\nMia Ivanova\nOleg Sidorov')
        await t.click('#clsCreate')
        await t.wait_for_selector('.class-table')
        cls = await t.evaluate("JSON.parse(localStorage.getItem('skimquiz-classes'))[0]")
        check(len(cls['students']) == 3 and all(len(s['code']) == 6 for s in cls['students']), 'class with 3 students and 6-character codes')
        await t.screenshot(path='test-shots/class.png', full_page=True)
        # assign graded homework to the class
        await t.evaluate("""async (md) => { await ensureEditor(); setView('make'); showMake(true); setMode('text'); $('#markdownInput').value = md; $('#markdownInput').dispatchEvent(new Event('input', {bubbles:true})); }""", QUIZ)
        await t.click('#quizSettingsButton')
        await t.click('#qsTab-homework')
        await t.click('#hwAntiCheat summary')
        await t.select_option('#hwClass', cls['id'])
        await t.check('#hwLock')
        await t.check('#hwGraded')
        await t.click('#homeworkButton')
        await t.wait_for_function("(JSON.parse(localStorage.getItem('skimquiz-homework')||'[]')[0]||{}).reg === true", timeout=20000)
        hw = await t.evaluate("JSON.parse(localStorage.getItem('skimquiz-homework'))[0]")
        check(hw['graded'] and hw['classId'] == cls['id'], 'graded class homework registered')
        # the student copy has no answers
        bundle = await t.evaluate("""async (link) => { const m = link.match(/#hw=s([a-z2-9]{9})\\.([\\w-]{22})/); const r = await fetch('/api/share/' + m[1]); return (await decryptBundle(new Uint8Array(await r.arrayBuffer()), m[2])).hw.m; }""", hw['link'])
        check('Rome' in bundle and 'Explanation' not in bundle and 'H2O' not in bundle and '[x] 5' not in bundle, 'student copy has questions but no answers or explanations')
        alex, mia = cls['students'][0], cls['students'][1]
        s = await page_at(b, hw['link'], errs, 'alex')
        await s.wait_for_selector('#hwSid', timeout=15000)
        check(await s.locator('#hwSid option').count() == 4, 'student picks name from class list')
        await s.select_option('#hwSid', alex['id']); await s.fill('#hwCode', mia['code'])
        await s.click('#hwStartForm button[type=submit]')
        await s.wait_for_timeout(1500)
        check(not await s.evaluate("Boolean(state.localRun)"), "someone else's code is refused before playing")
        await s.fill('#hwCode', alex['code'].lower())
        await s.click('#hwStartForm button[type=submit]')
        await s.wait_for_function("state.localRun && state.localRun.homework && state.localRun.homework.graded", timeout=10000)
        # play: Paris right, evens: pick 2 and 5 (partial 0 -> wrong), water typed right
        for i in range(3):
            await s.wait_for_function(f"state.localRun && state.localRun.index === {i}", timeout=10000)
            q = await s.evaluate("(() => { const q = state.localRun.questions[state.localRun.index]; return { prompt: q.prompt, options: q.options, kind: q.kind || '' }; })()")
            if q['kind'] == 'text':
                await s.fill('#localTyped', 'h2o.')
            else:
                want = ['Paris'] if 'France' in q['prompt'] else ['2', '5']
                for w in want: await s.click(f'[data-local-option="{q["options"].index(w)}"]')
            await s.click('#localContinue')
        await s.wait_for_function("document.querySelector('#playStage') && /Handed in|Not handed in/.test(document.querySelector('#playStage').textContent)", timeout=15000)
        text = await s.inner_text('#playStage')
        print(text[:300])
        # score: 10 (Paris) + 0 (2+5: hits1 - wrong1 = 0 -> wrong -2) + 10 = 18
        check('18' in text and '2 of 3' in text, 'server marked the answers: 2 of 3 right, 18 points')
        await s.screenshot(path='test-shots/graded-result.png', full_page=True)
        await s.click('#hwShowAnswers'); await s.wait_for_timeout(800)
        check(await s.locator('.end-review-why').count() == 0, 'right answers hidden before the due date')
        # second hand-in refused
        again = await s.evaluate(f"""async () => {{ const r = await fetch('/api/hw/{hw['id']}', {{ method: 'POST', headers: {{'content-type':'application/json'}}, body: JSON.stringify({{ check: 1, sid: '{alex['id']}', code: await studentCodeKey('{hw['id']}', '{alex['id']}', '{alex['code']}'), p: await hwProof(state.hwOpen.key), pub: (await deviceKey()).pub }}) }}); return r.json(); }}""")
        check(again.get('submitted') is True, 'cannot hand in twice')
        early = await s.evaluate(f"fetch('/api/hw/{hw['id']}?answers=1').then(r => r.status)")
        check(early == 403, 'answers endpoint refuses students before the due date')
        # teacher view
        await t.evaluate(f"state.hwOpen = null; state.hw = {{ selected: '{hw['id']}' }}; setView('homework')")
        await t.wait_for_selector('[data-board-csv]', timeout=15000)
        await t.wait_for_function("document.querySelector('#hwBoard') && /Alex Petrov/.test(document.querySelector('#hwBoard').textContent)", timeout=15000)
        board = await t.inner_text('#hwBoard')
        print(board[:400])
        check('Alex Petrov' in board and 'Mia Ivanova' in board and 'Not handed in yet' in board, 'teacher sees names and who has not handed in')
        async with t.expect_download() as dl:
            await t.click('[data-board-csv]')
        csv = open(await (await dl.value).path(), encoding='utf-8-sig').read()
        print(csv)
        check('Alex Petrov,18' in csv and 'Oleg Sidorov' in csv and 'not handed in' in csv, 'CSV lists the whole class')
        await t.screenshot(path='test-shots/graded-teacher.png', full_page=True)
        # stop homework -> answers become available to the student
        await t.click('#hwStop')
        await t.wait_for_timeout(1500)
        await s.evaluate("ensureHomework().then(() => { state.localRun = null; setView('homework'); renderHomeworkStudent(); })")
        await s.wait_for_selector('#hwShowAnswers', timeout=15000)
        await s.click('#hwShowAnswers')
        await s.wait_for_selector('.end-review', timeout=10000)
        rev = await s.inner_text('#hwAnswers')
        check('Paris has been the capital' in rev and '2, 4' in rev, 'after closing, student sees right answers and explanations')
        await b.close()
    check(not errs, 'no page errors ' + ' | '.join(errs[:3]))
    print(f"{sum(res)} passed, {len(res)-sum(res)} failed")
asyncio.run(main())
