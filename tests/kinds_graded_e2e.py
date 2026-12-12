import asyncio, json, sys
from playwright.async_api import async_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
QUIZ = """---
title: Kinds graded
seconds_per_question: 0
shuffle_questions: true
shuffle_options: true
points_correct: 10
points_speed: 0
points_wrong: 0
partial_credit: on
---

## Put the planets in order from the Sun
> Type: order
- Mercury
- Venus
- Earth
- Mars

## Match the country to its capital
> Type: match
- France = Paris
- Italy = Rome
- Japan = Tokyo

## Sort the animals
> Type: groups
> Groups: Mammal | Bird
- Dog = Mammal
- Eagle = Bird
- Whale = Mammal
- Owl = Bird

## Water is ___ and salt is ___
> Type: blanks
= H2O
= NaCl

## g on Earth in m/s²
= 9.8 ± 0.1

## Which fruit do you like?
> Type: poll
- Apple
- Pear

## Explain why the sky is blue
> Type: open
= Light scattering

## Pick a word for science
> Type: cloud
"""
RIGHT = {
  'planets': ['Mercury','Venus','Earth','Mars'],
  'capital': {'France':'Paris','Italy':'Rome','Japan':'Tokyo'},
  'animals': {'Dog':'Mammal','Eagle':'Bird','Whale':'Mammal','Owl':'Bird'},
}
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
        await t.click('[data-view="classes"]')
        await t.wait_for_selector('#clsNewName')
        await t.fill('#clsNewName', '7A'); await t.fill('#clsNewNames', 'Alex Petrov\nMia Ivanova')
        await t.click('#clsCreate')
        await t.wait_for_selector('.class-table')
        cls = await t.evaluate("JSON.parse(localStorage.getItem('skimquiz-classes'))[0]")
        await t.evaluate("""async (md) => { await ensureEditor(); setView('make'); showMake(true); setMode('text'); $('#markdownInput').value = md; $('#markdownInput').dispatchEvent(new Event('input', {bubbles:true})); }""", QUIZ)
        await t.click('#quizSettingsButton')
        await t.click('#qsTab-homework')
        await t.click('#hwAntiCheat summary')
        await t.select_option('#hwClass', cls['id'])
        await t.check('#hwGraded')
        await t.click('#homeworkButton')
        await t.wait_for_function("(JSON.parse(localStorage.getItem('skimquiz-homework')||'[]')[0]||{}).reg === true", timeout=20000)
        hw = await t.evaluate("JSON.parse(localStorage.getItem('skimquiz-homework'))[0]")
        check(hw['graded'], 'graded homework with new question types registered')
        bundle = await t.evaluate("""async (link) => { const m = link.match(/#hw=s([a-z2-9]{9})\\.([\\w-]{22})/); const r = await fetch('/api/share/' + m[1]); return (await decryptBundle(new Uint8Array(await r.arrayBuffer()), m[2])).hw.m; }""", hw['link'])
        check('= Mammal' not in bundle and '= Bird' not in bundle and 'NaCl' not in bundle and 'Light scattering' not in bundle and '9.8' not in bundle, 'student copy hides groups, blanks, model answer and number')
        check('France = Paris' not in bundle or 'Italy = Rome' not in bundle or 'Japan = Tokyo' not in bundle, 'student copy shuffles the match answers')
        alex = cls['students'][0]
        s = await page_at(b, hw['link'], errs, 'alex')
        await s.wait_for_selector('#hwSid', timeout=15000)
        await s.select_option('#hwSid', alex['id']); await s.fill('#hwCode', alex['code'])
        await s.click('#hwStartForm button[type=submit]')
        await s.wait_for_function("state.localRun && state.localRun.homework && state.localRun.homework.graded", timeout=10000)
        n = await s.evaluate("state.localRun.questions.length")
        check(n == 8, 'all 8 questions in the graded run')
        for i in range(n):
            await s.wait_for_function(f"state.localRun && state.localRun.index === {i}", timeout=10000)
            q = await s.evaluate("(() => { const q = state.localRun.questions[state.localRun.index]; return { prompt: q.prompt, kind: q.kind || '', options: q.options, lefts: q.lefts, rights: q.rights, groups: q.groups }; })()")
            p = q['prompt']; k = q['kind']
            if k == 'order': choice = [q['options'].index(x) for x in RIGHT['planets']]
            elif k == 'match': choice = [q['rights'].index(RIGHT['capital'][l]) for l in q['lefts']]
            elif k == 'groups': choice = [q['groups'].index(RIGHT['animals'][o]) for o in q['options']]
            elif k == 'blanks': choice = ['h2o', 'salt']  # one of two right -> half points
            elif k == 'poll': choice = 0
            elif k == 'open': choice = 'Because blue light scatters more'
            elif k == 'cloud': choice = 'atoms'
            else: choice = None
            if k in ('', 'text', 'number') and choice is None:
                await s.fill('#localTyped', '9,75')
            else:
                await s.evaluate("(c) => { state.localRun.selected = c; $('#localContinue').disabled = false; }", choice)
            await s.click('#localContinue')
        await s.wait_for_function("document.querySelector('#playStage') && /Handed in|Not handed in/.test(document.querySelector('#playStage').textContent)", timeout=15000)
        text = await s.inner_text('#playStage')
        # order 10 + match 10 + groups 10 + blanks half 5 + number 10 = 45; 4 of 5 right
        check('45' in text, 'server marked every type (45 points incl. half for blanks)')
        await s.click('#hwShowAnswers'); await s.wait_for_timeout(800)
        rev = await s.inner_text('#playStage')
        check('Waiting for your teacher' in rev, 'open answer waits for the teacher')
        check('Light scattering' not in rev, 'model answer not shown before the due date')
        # teacher marks the open answer
        await t.evaluate(f"state.hwOpen = null; state.hw = {{ selected: '{hw['id']}' }}; setView('homework')")
        await t.wait_for_selector('[data-open-mark]', timeout=15000)
        board = await t.inner_text('#hwBoard')
        check('Because blue light scatters more' in board and '1 waiting' in board, 'teacher sees the open answer to mark')
        await t.click('[data-open-mark][data-ok="1"]')
        await t.wait_for_function("/all marked/.test(document.querySelector('#hwBoard').textContent)", timeout=15000)
        await t.wait_for_function("/55/.test(document.querySelector('#hwBoard').textContent)", timeout=15000)
        check(True, 'marking right adds the points (55)')
        rows = await s.evaluate(f"fetch('/api/hw/{hw['id']}').then(r => r.json())")
        check(all('o' not in r and 'r' not in r for r in rows.get('rows', [])), 'public rows never carry open answers or marks')
        await t.screenshot(path='test-shots/kinds-teacher.png', full_page=True)
        await t.click('#hwStop'); await t.wait_for_timeout(1500)
        await s.evaluate("ensureHomework().then(() => { state.localRun = null; setView('homework'); renderHomeworkStudent(); })")
        await s.wait_for_selector('#hwShowAnswers', timeout=15000)
        await s.click('#hwShowAnswers')
        await s.wait_for_timeout(2500)
        rev = await s.inner_text('#hwAnswers')
        check('Mercury' in rev and 'NaCl' in rev and 'Light scattering' in rev, 'after closing, right answers for the new types are shown')
        await s.screenshot(path='test-shots/kinds-answers.png', full_page=True)
        await b.close()
    check(not errs, 'no page errors ' + ' | '.join(errs[:3]))
    print(f"{sum(res)} passed, {len(res)-sum(res)} failed")
asyncio.run(main())
