#!/usr/bin/env python3
# SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE.
# Batch 4: homework that survives a closed tab and a lost connection (resume on another device, automatic hand-in), opening time,
# class gradebook, paper test, question bank, "My mistakes", maths/chemistry formatting.
# Usage: python3 tests/batch4_e2e.py http://127.0.0.1:8899
import asyncio, os, sys, time
from playwright.async_api import async_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
QUIZ = """---
title: Resume test
seconds_per_question: 0
shuffle_questions: true
shuffle_options: true
---

## Capital of France?
- [x] Paris
- [ ] Rome
- [ ] Berlin

## Formula of water
= H_2O

## 2 + 2 = ?
- [ ] 3
- [x] 4
- [ ] 5

## Largest planet?
- [x] Jupiter
- [ ] Mars
- [ ] Venus
"""
res = []
def check(c, n): res.append(bool(c)); print(('PASS ' if c else 'FAIL ') + n, flush=True)

async def page_at(b, url, errs, label):
    ctx = await b.new_context(bypass_csp=True, accept_downloads=True)
    p = await ctx.new_page()
    p.on('pageerror', lambda e: errs.append(f'{label}: {e}'))
    p.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
    await p.goto(url); await p.wait_for_function('typeof setView === "function" && state.db')
    return p

async def set_quiz(p, md):
    await p.evaluate("""async (md) => { await ensureEditor(); setView('make'); showMake(true); setMode('text'); $('#markdownInput').value = md; $('#markdownInput').dispatchEvent(new Event('input', {bubbles:true})); }""", md)

async def sign_in(p, sid, code):
    await p.wait_for_selector('#hwSid', timeout=15000)
    await p.select_option('#hwSid', sid); await p.fill('#hwCode', code)
    await p.click('#hwStartForm button[type=submit]')
    await p.wait_for_function("state.localRun && state.localRun.homework", timeout=15000)

async def answer_current(p, right=True):
    q = await p.evaluate("(() => { const r = state.localRun; const q = r.questions[r.index]; return { text: q.kind === 'text', correct: q.correctIndexes || [], n: (q.options || []).length, prompt: q.prompt }; })()")
    if q['text']:
        await p.fill('#localTyped', 'H2O' if right else 'water?')
    else:
        pick = q['correct'][0] if right else next(i for i in range(q['n']) if i not in q['correct'])
        await p.click(f'[data-local-option="{pick}"]')
    await p.click('#localContinue')
    await p.wait_for_timeout(150)
    if await p.locator('#localContinue:not([disabled])').count(): await p.click('#localContinue')
    await p.wait_for_timeout(150)
    return q['prompt']

async def main():
    errs = []
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=['--no-sandbox'])
        t = await page_at(b, BASE + '/', errs, 'teacher')
        await t.evaluate("""() => localStorage.setItem('skimquiz-classes', JSON.stringify([{ id: 'cls00004', name: '9B', created: Date.now(), students: [{ id: 'aaaaa4', name: 'Alex', code: 'AAAAA4' }, { id: 'bbbbb4', name: 'Mia', code: 'BBBBB4' }, { id: 'ccccc4', name: 'Dana', code: 'CCCCC4' }] }]))""")
        await set_quiz(t, QUIZ)
        await t.click('#quizSettingsButton'); await t.click('#qsTab-homework')
        await t.click('#hwAntiCheat summary'); await t.select_option('#hwClass', 'cls00004')
        await t.click('#homeworkButton')
        await t.wait_for_function("(JSON.parse(localStorage.getItem('skimquiz-homework')||'[]')[0]||{}).reg === true", timeout=20000)
        hw = await t.evaluate("JSON.parse(localStorage.getItem('skimquiz-homework'))[0]")

        # --- 1. closing the tab mid-homework does not hand it in; another device carries on from the same question ---
        p1 = await page_at(b, hw['link'], errs, 'phone1')
        await sign_in(p1, 'aaaaa4', 'AAAAA4')
        order1 = await p1.evaluate("state.localRun.questions.map((q) => q.prompt + '|' + (q.options || []).join(','))")
        await answer_current(p1, True); await answer_current(p1, False)
        await p1.close(run_before_unload=True)  # the tab is closed: the page saves where the student is
        await asyncio.sleep(1)
        await asyncio.sleep(1.5)
        rows = await t.evaluate(f"""async () => (await (await fetch('/api/hw/{hw['id']}', {{ headers: {{ 'x-delete-token': '{hw['token']}' }} }})).json()).rows || []""")
        check(len(rows) == 0, f'closing the tab handed nothing in (rows: {len(rows)})')
        p2 = await page_at(b, hw['link'], errs, 'phone2')
        await sign_in(p2, 'aaaaa4', 'AAAAA4')
        await p2.wait_for_timeout(500)
        info = await p2.evaluate("({ i: state.localRun.index, resumed: Boolean(state.localRun.resumed), order: state.localRun.questions.map((q) => q.prompt + '|' + (q.options || []).join(',')), toasts: [...document.querySelectorAll('.toast')].map((x) => x.textContent).join(' | '), score: state.localRun.score })")
        check(info['resumed'] and info['i'] == 2, f"another device carries on at question 3 (index {info['i']})")
        check(info['order'] == order1, 'same question and answer order as on the first phone')
        check('Carrying on from question 3 of 4' in info['toasts'], 'student is told where they carry on')
        await answer_current(p2, True); await answer_current(p2, True)
        await p2.wait_for_function("document.querySelector('#hwSendNote') && /leaderboard/.test(document.querySelector('#hwSendNote').textContent) && !/Sending/.test(document.querySelector('#hwSendNote').textContent)", timeout=15000)
        rows = await t.evaluate(f"""async () => (await (await fetch('/api/hw/{hw['id']}', {{ headers: {{ 'x-delete-token': '{hw['token']}' }} }})).json()).rows || []""")
        alex = next((r for r in rows if r.get('sid') == 'aaaaa4'), None)
        check(alex is not None and alex.get('r', '').count('1') == 3 and alex.get('r', '').count('0') == 1, f"hand-in has all 4 answers: 3 right, 1 wrong ({alex and alex.get('r')})")
        gone = await p2.evaluate(f"""async () => {{ const r = await fetch('/api/hw/{hw['id']}', {{ method: 'POST', headers: {{ 'content-type': 'application/json' }}, body: JSON.stringify({{ op: 'progress-get', sid: 'aaaaa4', code: await studentCodeKey('{hw['id']}', 'aaaaa4', 'AAAAA4'), p: await hwProof(state.hwOpen.key) }}) }}); return r.json(); }}""")
        check(gone.get('submitted') and not gone.get('d'), 'saved progress is deleted at hand-in')
        sealed = await p2.evaluate("localStorage.getItem('skimquiz-hw-prog-' + state.hwOpen.id)")
        check(sealed is None, "this device's saved progress is cleared at hand-in")

        # --- 2. no connection at the end: kept on the phone and sent by itself when the connection is back ---
        p3 = await page_at(b, hw['link'], errs, 'phone3')
        await sign_in(p3, 'bbbbb4', 'BBBBB4')
        for _ in range(3): await answer_current(p3, True)
        await p3.context.set_offline(True)
        await answer_current(p3, False)
        await p3.wait_for_function("document.querySelector('#hwSendNote') && /No connection/.test(document.querySelector('#hwSendNote').textContent)", timeout=15000)
        check(True, 'offline hand-in: the student is told it is saved and will be sent')
        outbox = await p3.evaluate("JSON.parse(localStorage.getItem('skimquiz-hw-outbox') || '[]')")
        check(hw['id'] in outbox, 'the hand-in waits in the outbox')
        await p3.context.set_offline(False)
        await p3.wait_for_function("JSON.parse(localStorage.getItem('skimquiz-hw-outbox') || '[]').length === 0", timeout=40000)
        rows = await t.evaluate(f"""async () => (await (await fetch('/api/hw/{hw['id']}', {{ headers: {{ 'x-delete-token': '{hw['token']}' }} }})).json()).rows || []""")
        check(any(r.get('sid') == 'bbbbb4' for r in rows), 'sent by itself when the connection came back')

        # --- 3. sealed progress: the server cannot read it ---
        p4 = await page_at(b, hw['link'], errs, 'phone4')
        await sign_in(p4, 'ccccc4', 'CCCCC4')
        prompt = await answer_current(p4, True)
        await p4.wait_for_timeout(1200)
        blob = await p4.evaluate(f"""async () => {{ const r = await fetch('/api/hw/{hw['id']}', {{ method: 'POST', headers: {{ 'content-type': 'application/json' }}, body: JSON.stringify({{ op: 'progress-get', sid: 'ccccc4', code: await studentCodeKey('{hw['id']}', 'ccccc4', 'CCCCC4'), p: await hwProof(state.hwOpen.key) }}) }}); return (await r.json()).d || ''; }}""")
        check(len(blob) > 20 and not any(w in blob for w in ['Paris', 'Capital', 'Jupiter', 'planet', 'Formula', 'water', 'Berlin']), f'server copy is sealed ({len(blob)} characters, no readable text)')
        wrong = await p4.evaluate(f"""async () => (await fetch('/api/hw/{hw['id']}', {{ method: 'POST', headers: {{ 'content-type': 'application/json' }}, body: JSON.stringify({{ op: 'progress-get', sid: 'ccccc4', code: await studentCodeKey('{hw['id']}', 'ccccc4', 'WRONG4'), p: await hwProof(state.hwOpen.key) }}) }})).status""")
        check(wrong == 403, f'another code cannot read the saved progress ({wrong})')
        await p4.context.close()

        # --- 4. gradebook ---
        await t.evaluate("state.classOpen = 'cls00004'; setView('classes')")
        await t.wait_for_selector('#clsGradebookOpen', timeout=15000)
        await t.click('#clsGradebookOpen')
        await t.wait_for_selector('.gradebook', timeout=15000)
        gb = await t.inner_text('.gradebook')
        check('Alex' in gb and '75%' in gb and 'Mia' in gb and 'Dana' in gb, 'gradebook shows each student with points and % right')
        cached = await t.evaluate(f"JSON.parse(localStorage.getItem('skimquiz-hw-results-{hw['id']}') || 'null')")
        check(cached and len(cached['rows']) >= 2 and all('n' not in r for r in cached['rows']), 'results kept in the teacher browser (ids and marks only)')
        async with t.expect_download() as dl:
            await t.click('#gbXlsx')
        d = await dl.value; path = await d.path()
        print('gradebook file:', d.suggested_filename, os.path.getsize(path))
        check(os.path.getsize(path) > 500 and d.suggested_filename.endswith('.xlsx'), 'gradebook downloads as Excel')

        # --- 4b. renaming a student keeps their code, and teacher views show the new name ---
        await t.fill('[data-rename="aaaaa4"]', 'Alexander'); await t.press('[data-rename="aaaaa4"]', 'Tab')
        await t.wait_for_timeout(500)
        cls = await t.evaluate("JSON.parse(localStorage.getItem('skimquiz-classes'))[0].students.find((s) => s.id === 'aaaaa4')")
        check(cls['name'] == 'Alexander' and cls['code'] == 'AAAAA4', f"rename keeps the student's id and code ({cls})")
        await t.click('#clsGradebookOpen'); await t.wait_for_selector('.gradebook', timeout=15000)
        check('Alexander' in await t.inner_text('.gradebook'), 'gradebook shows the new name')
        names = await t.evaluate(f"hwRosterNames(JSON.parse(localStorage.getItem('skimquiz-homework')).find((h) => h.id === '{hw['id']}'))")
        check(names.get('aaaaa4') == 'Alexander', 'homework results show the new name')

        # --- 5. homework that opens later ---
        await set_quiz(t, QUIZ.replace('Resume test', 'Opens later'))
        await t.click('#quizSettingsButton'); await t.click('#qsTab-homework')
        await t.evaluate("() => { const d = new Date(Date.now() + 2 * 3600e3); const pad = (n) => String(n).padStart(2, '0'); document.querySelector('#hwOpens').value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; }")
        await t.click('#homeworkButton')
        await t.wait_for_function("(JSON.parse(localStorage.getItem('skimquiz-homework')||'[]')[0]||{}).title === 'Opens later' && JSON.parse(localStorage.getItem('skimquiz-homework'))[0].reg", timeout=20000)
        later = await t.evaluate("JSON.parse(localStorage.getItem('skimquiz-homework'))[0]")
        p5 = await page_at(b, later['link'], errs, 'phone5')
        await p5.wait_for_function("document.querySelector('#homeworkStage') && /Opens/.test(document.querySelector('#homeworkStage').textContent)", timeout=15000)
        txt = await p5.inner_text('#homeworkStage')
        check('Opens' in txt and 'Start homework' not in txt, 'student sees when it opens, and no Start button yet')
        c1 = await p5.inner_text('#hwOpensIn'); await p5.wait_for_timeout(1300); c2 = await p5.inner_text('#hwOpensIn')
        import re as _re
        check(_re.fullmatch(r'\d{2}:\d{2}:\d{2}', c1) and c1 != c2, f'live countdown ticks every second ({c1} -> {c2})')
        status = await p5.evaluate(f"""async () => (await fetch('/api/hw/{later['id']}', {{ method: 'POST', headers: {{ 'content-type': 'application/json' }}, body: JSON.stringify({{ k: 'early-bird-1', n: 'Early', s: 100 }}) }})).status""")
        check(status == 403, f'server refuses a hand-in before the opening time ({status})')

        # --- 6. paper test ---
        await set_quiz(t, QUIZ)
        await t.evaluate("window.print = () => {}")
        await t.evaluate("async () => { await ensurePrint(); printQuizDialog(parseMarkdownQuiz($('#markdownInput').value)); }")
        await t.select_option('#ptVersions', '3'); await t.click('#printDialog button[type=submit]')
        await t.wait_for_selector('#printTest', state='attached', timeout=10000)
        sheet = await t.evaluate("({ papers: document.querySelectorAll('#printTest .pt-paper:not(.pt-key)').length, key: document.querySelectorAll('#printTest .pt-key-version').length, sub: document.querySelector('#printTest').innerHTML.includes('H<sub>2</sub>O'), letters: [...document.querySelectorAll('#printTest .pt-version')].map((x) => x.textContent) })")
        check(sheet['papers'] == 3 and sheet['key'] == 3 and sheet['letters'] == ['Version A', 'Version B', 'Version C'], f'3 versions plus an answer key for each ({sheet})')
        check(sheet['sub'], 'formula printed with a subscript (H₂O)')
        await t.emulate_media(media='print')
        await t.screenshot(path='test-shots/paper-test.png', full_page=True)
        await t.emulate_media(media='screen')

        # --- 7. question bank ---
        await set_quiz(t, QUIZ.replace('Resume test', 'Bank source'))
        saved = await t.evaluate("async () => { state.editingId = null; try { return Boolean(await saveCurrentQuiz()); } catch (e) { return String(e.stack); } }")
        print('bank source saved:', saved)
        await t.evaluate("async () => { await ensureEditor(); setView('make'); showMake(true); state.editingId = null; state.builder = blankModel(); state.builder.questions = [newQuestion()]; setMode('build'); renderBuilder(); }")
        await t.click('#addFromBank')
        await t.wait_for_function("document.querySelector('#bankList') && document.querySelectorAll('#bankList input').length > 0", timeout=15000)
        await t.fill('#bankSearch', 'planet')
        await t.wait_for_timeout(200)
        n = await t.evaluate("document.querySelectorAll('#bankList input').length")
        await t.check('#bankList input >> nth=0')
        await t.fill('#bankSearch', 'water'); await t.wait_for_timeout(200)
        await t.check('#bankList input >> nth=0')
        await t.click('#bankAdd')
        got = await t.evaluate("state.builder.questions.map((q) => q.prompt)")
        check(n >= 1 and len(got) == 2 and any('planet' in g for g in got) and any('water' in g for g in got), f'question bank: search and add questions from other quizzes ({got})')

        # --- 8. My mistakes + formula display + typed formula matching ---
        s = await page_at(b, BASE + '/', errs, 'student')
        await s.evaluate("async (md) => { await ensurePlay(); startLocalQuiz({ raw: md }); }", QUIZ.replace('shuffle_questions: true', 'shuffle_questions: false'))
        html = await s.evaluate("document.querySelector('#playStage').innerHTML")
        for i in range(4):
            if i == 1:
                check('H<sub>2</sub>O' in await s.evaluate("document.querySelector('#playStage').innerHTML") or 'Formula of water' in await s.evaluate("document.querySelector('#playStage').textContent"), 'typed question shown')
            await answer_current(s, right=(i % 2 == 1))
        mist = await s.evaluate("JSON.parse(localStorage.getItem('skimquiz-mistakes') || '[]').map((m) => m.prompt)")
        check(len(mist) == 2 and 'Capital of France?' in mist, f'wrong answers kept on this device ({mist})')
        await s.evaluate("state.localRun = null; setView('dashboard')")
        await s.wait_for_selector('#mistakesCard:not([hidden])', timeout=5000)
        check('2 questions' in await s.inner_text('#mistakesCard'), 'dashboard shows "My mistakes" with the count')
        await s.click('#mistakesOpen'); await s.wait_for_selector('#mistakesPlayAll', timeout=10000)
        for round_ in range(2):
            if round_: await s.evaluate("setView('mistakes')")
            await s.wait_for_selector('#mistakesPlayAll', timeout=10000); await s.click('#mistakesPlayAll')
            await s.wait_for_function("state.localRun && state.localRun.quiz.mistakes", timeout=10000)
            for _ in range(2): await answer_current(s, True)
            await s.evaluate("state.localRun = null")
        left = await s.evaluate("JSON.parse(localStorage.getItem('skimquiz-mistakes') || '[]').length")
        check(left == 0, f'right twice in a row = learned, off the list ({left} left)')
        typed = await s.evaluate("(() => normText('H_2O') === normText('h₂o') && normText('x ≠ y') !== normText('x = y'))()")
        check(typed, 'typed answers: H_2O = H₂O = H2O, and ≠ is not =')
        rich = await s.evaluate("richText('CO_2 + H_2O -> H_2CO_3, x^2 <= 4, <b>')")
        check(rich == 'CO<sub>2</sub> + H<sub>2</sub>O → H<sub>2</sub>CO<sub>3</sub>, x<sup>2</sup> ≤ 4, &lt;b&gt;', f'formula formatting, and text still escaped ({rich})')

        check(not errs, f'no page errors {errs[:3]}')
        await b.close()
    print(f'\n{sum(res)} passed, {len(res) - sum(res)} failed')
    sys.exit(0 if all(res) else 1)

os.makedirs('test-shots', exist_ok=True)
asyncio.run(main())
