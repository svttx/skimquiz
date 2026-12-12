"""Teacher and student conveniences: duplicate a quiz, folders, Quizlet and Google Forms paste import, homework for several
classes at once, giving homework again with new dates, and the student's "My homework" list and dashboard card.
Usage: python3 tests/conveniences_e2e.py http://127.0.0.1:8899"""
import asyncio, sys
from playwright.async_api import async_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
QUIZ = "---\ntitle: Planets\nseconds_per_question: 0\n---\n\n## Largest planet?\n- [x] Jupiter\n- [ ] Mars\n\n## Closest to the Sun?\n- [x] Mercury\n- [ ] Venus\n"
QUIZLET = "perro\tdog\ngato\tcat\ncasa\thouse\nlibro\tbook\nagua\twater\n"
FORM = """Science check
Answer every question.
* Indicates required question
Email *
Your email
Which gas do plants take in? *
1 point
Oxygen
Carbon dioxide
Nitrogen
How many legs does a spider have? *
1 point
6
8
10
Explain photosynthesis in one sentence
Your answer
Submit
Clear form
Never submit passwords through Google Forms.
This content is neither created nor endorsed by Google. Report Abuse - Terms of Service - Privacy Policy
Google Forms
"""
res = []
def check(c, n): res.append(bool(c)); print(('PASS ' if c else 'FAIL ') + n, flush=True)
async def main():
    errs = []
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=['--no-sandbox'])
        async def page(url, w=1280):
            ctx = await b.new_context(bypass_csp=True, viewport={'width': w, 'height': 900}); p = await ctx.new_page(); p.on('pageerror', lambda e: errs.append(str(e)))
            p.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
            await p.goto(url); await p.wait_for_function('typeof setView === "function" && state.db'); return p
        t = await page(BASE + '/')
        # duplicate + folders
        await t.evaluate("async (md) => { await ensureEditor(); setView('make'); showMake(true); setMode('text'); $('#markdownInput').value = md; $('#markdownInput').dispatchEvent(new Event('input', {bubbles:true})); await saveCurrentQuiz(); }", QUIZ)
        await t.evaluate("setView('library')")
        await t.wait_for_selector('#libraryQuizzes [data-action="duplicate"]')
        await t.click('#libraryQuizzes [data-action="duplicate"]')
        await t.wait_for_function("state.quizzes.length === 2", timeout=8000)
        copy = await t.evaluate("(async () => { const q = state.quizzes.find(q => q.title.endsWith('(copy)')); const r = await getQuizRecord(q.id); return [q.title, r.raw.includes('title: Planets (copy)'), r.raw.includes('Jupiter')]; })()")
        check(copy == ['Planets (copy)', True, True], f'duplicate makes "Planets (copy)" with the same questions: {copy}')
        await t.click('#libraryQuizzes .quiz-card:first-child [data-action="folder"]')
        await t.fill('#folderName', 'Grade 7')
        await t.click('#folderDialog button[type=submit]')
        await t.wait_for_selector('#libraryFolders:not([hidden]) .folder-chip')
        chips = await t.inner_text('#libraryFolders')
        check('Grade 7' in chips and 'No folder' in chips, 'folder chips appear')
        await t.click('#libraryFolders [data-folder="Grade 7"]')
        check(await t.locator('#libraryQuizzes .quiz-card').count() == 1, 'the folder chip shows only its quizzes')
        # the folder survives saving the quiz again from the editor
        fid = await t.evaluate("state.quizzes.find(q => q.folder === 'Grade 7').id")
        await t.evaluate("async (id) => { await editQuiz(id); await saveCurrentQuiz(); }", fid)
        check(await t.evaluate("(id) => state.quizzes.find(q => q.id === id).folder", fid) == 'Grade 7', 'saving the quiz again keeps its folder')
        await t.evaluate("setView('library')"); await t.click('#libraryFolders [data-folder=""]')
        await t.screenshot(path='test-shots/library-folders.png')
        # Quizlet
        for mode, want in [('choice', 'choice'), ('typed', 'text'), ('flashcards', 'flashcards')]:
            await t.evaluate("setView('make'); showMake(false)")
            await t.evaluate("pickMake('paste-import')")
            await t.wait_for_selector('#pasteImport #pasteText')
            await t.fill('#pasteImport #pasteText', QUIZLET)
            found = await t.inner_text('#pasteFound')
            await t.select_option('#pasteMode', mode)
            await t.click('#pasteImport button[type=submit]')
            await asyncio.sleep(0.4)
            md = await t.evaluate("state.mode === 'build' ? (builderGate(), $('#markdownInput').value) : $('#markdownInput').value")
            if want == 'flashcards': ok = 'type: flashcards' in md and '## perro' in md
            else:
                qs = await t.evaluate("(md) => parseMarkdownQuiz(md).questions.map(q => [q.kind || 'choice', q.options.length, (q.accepted||[]).join()])", md)
                ok = len(qs) == 5 and all((q[0] == want) for q in qs) and (want != 'choice' or all(q[1] == 4 for q in qs))
            check('Found 5 cards' in found and ok, f'Quizlet set becomes {mode}')
        # Google Forms
        await t.evaluate("setView('make'); showMake(false)")
        await t.evaluate("pickMake('paste-import')")
        await t.wait_for_selector('#pasteImport #pasteText')
        await t.fill('#pasteImport #pasteText', FORM)
        await asyncio.sleep(0.2)
        tab = await t.evaluate("document.querySelector('#pasteImport [data-src=forms]').getAttribute('aria-selected')")
        found = await t.inner_text('#pasteFound')
        check(tab == 'true' and 'Found 3 questions' in found, f'pasted form text is recognised: {found}')
        check(await t.evaluate("document.querySelector('.paste-script-text').value.includes('isCorrectAnswer')"), 'dialog offers the export script for the answers')
        await t.click('#pasteImport button[type=submit]')
        await asyncio.sleep(0.4)
        qs = await t.evaluate("state.builder.questions.map(q => [q.prompt, q.kind || 'choice', q.kind ? 0 : q.options.filter(Boolean).length, q.kind ? 0 : q.correct.length])")
        check(qs == [['Which gas do plants take in?', 'choice', 3, 0], ['How many legs does a spider have?', 'choice', 3, 0], ['Explain photosynthesis in one sentence', 'open', 0, 0]], f'form questions land in the maker with nothing ticked: {qs}')
        check(await t.evaluate("builderGate()") is False, 'saving asks to tick the right answers first')
        await t.screenshot(path='test-shots/forms-import.png')
        # classes
        await t.evaluate("state.dirty = false")
        # three classes (the Classes page is tested in classroom_e2e.py; here they are written the way that page saves them)
        await t.evaluate("""() => { const code = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
          const sid = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => 'abcdefghijkmnpqrstuvwxyz23456789'[b % 32]).join('');
          const make = (name, kids) => ({ id: sid() + sid(), name, students: kids.map((n) => ({ id: sid(), name: n, code: code() })), created: Date.now() });
          localStorage.setItem('skimquiz-classes', JSON.stringify([make('7A', ['Ana', 'Ben']), make('7B', ['Cai', 'Dee']), make('7C', ['Eva'])])); }""")
        cls = await t.evaluate("JSON.parse(localStorage.getItem('skimquiz-classes'))")
        ids = {c['name']: c['id'] for c in cls}
        await t.evaluate("async (md) => { await ensureEditor(); setView('make'); showMake(true); setMode('text'); $('#markdownInput').value = md; $('#markdownInput').dispatchEvent(new Event('input', {bubbles:true})); }", QUIZ)
        await t.click('#quizSettingsButton'); await t.click('#qsTab-homework')
        await t.click('#hwAntiCheat summary')
        await t.select_option('#hwClass', ids['7A'])
        await t.wait_for_selector('#hwMoreClasses:not([hidden]) input')
        await t.check(f'#hwMoreClasses input[value="{ids["7B"]}"]')
        await t.check(f'#hwMoreClasses input[value="{ids["7C"]}"]')
        check(await t.locator('#hwMoreClasses input:checked').count() == 2, 'other classes can be ticked')
        await t.click('#homeworkButton')
        await t.wait_for_function("JSON.parse(localStorage.getItem('skimquiz-homework')||'[]').filter(h => h.reg).length === 3", timeout=40000)
        hws = await t.evaluate("JSON.parse(localStorage.getItem('skimquiz-homework'))")
        check(sorted(h['className'] for h in hws) == ['7A', '7B', '7C'] and len({h['link'] for h in hws}) == 3, 'one homework per class, each with its own link')
        # a student of 7B opens their link: only 7B names
        h7b = [h for h in hws if h['className'] == '7B'][0]
        s = await page(h7b['link'], 390)
        await s.wait_for_selector('#hwSid', timeout=15000)
        names = await s.evaluate("[...document.querySelectorAll('#hwSid option')].map(o => o.textContent).slice(1)")
        check(names == ['Cai', 'Dee'], f'each class link lists only that class: {names}')
        cai = [c for c in cls if c['name'] == '7B'][0]['students'][0]
        await s.select_option('#hwSid', cai['id']); await s.fill('#hwCode', cai['code']); await s.click('#hwStartForm button[type=submit]')
        await s.wait_for_function("state.localRun && state.localRun.homework", timeout=15000)
        await s.evaluate("state.localRun.selected = 0; $('#localContinue').disabled = false"); await s.click('#localContinue')
        # leave mid-way: the dashboard says there is homework to do
        await s.evaluate("hwProgressSave && hwProgressSave(state.localRun, { now: true })")
        await s.goto(BASE + '/'); await s.wait_for_function('typeof setView === "function" && state.db')
        await s.wait_for_selector('#hwTodoCard:not([hidden])', timeout=8000)
        card = await s.inner_text('#hwTodoCard')
        check('Homework to do: 1' in card and 'Planets' in card, 'student dashboard shows homework to do')
        await s.click('#hwTodoOpen')
        await s.wait_for_selector('.hw-mine-row', timeout=8000)
        row = await s.inner_text('.hw-mine-row')
        check('Started, not finished' in row and 'Continue' in row, f'My homework shows it as started: {row}')
        await s.screenshot(path='test-shots/my-homework.png')
        await s.click('[data-hw-mine]')
        await s.wait_for_selector('#hwStartForm, #hwSid', timeout=15000)
        check(await s.locator('#hwSid').count() == 1, 'Continue opens the homework again')
        # give it again with new dates
        await t.evaluate(f"state.hwOpen = null; state.hw = {{ selected: '{h7b['id']}' }}; setView('homework')")
        await t.wait_for_selector('#hwAgain')
        await t.click('#hwAgain')
        await t.wait_for_function("document.querySelector('#quizSettingsDialog').open", timeout=8000)
        again = await t.evaluate("[$('#hwClass').value, $('#markdownInput').value.includes('Jupiter'), $('#hwDue').value !== '']")
        check(again == [ids['7B'], True, True], f'"Give it again" opens the settings with the same class and quiz: {again}')
        await b.close()
    check(not errs, 'no page errors ' + ' | '.join(errs[:3]))
    print(f"{sum(res)} passed, {len(res) - sum(res)} failed")
asyncio.run(main())
