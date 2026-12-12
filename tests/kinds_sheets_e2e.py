import asyncio, sys
from playwright.async_api import async_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
MD = open('tests/fixtures/allkinds.md').read()
res=[]
def check(c,n): res.append(bool(c)); print(('PASS ' if c else 'FAIL ')+n, flush=True)
async def main():
    errs=[]
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=['--no-sandbox']); p = await b.new_page()
        p.on('pageerror', lambda e: errs.append(str(e)))
        await p.goto(BASE + '/'); await p.wait_for_function('typeof setView === "function" && state.db')
        out = await p.evaluate("""async (md) => { await ensureParse(); await ensureSheets(); const quiz = parseMarkdownQuiz(md);
          const rows = quizToSheetRows(quiz);
          const blob = xlsxBlob(rows, 'Quiz');
          const back = await readXlsxRows(await blob.arrayBuffer());
          const sheet = sheetToQuiz(back, quiz.title);
          const again = parseMarkdownQuiz(sheet.markdown);
          const sig = (q) => JSON.stringify([q.kind || (isText(q) ? 'text' : 'choice'), q.prompt, q.options, q.lefts, q.rights, q.groups, q.groupOf, q.blanks, q.accepted, correctOf(q)]);
          return { before: quiz.questions.map(sig), after: again.questions.map(sig), skipped: sheet.skipped, head: rows[0] }; }""", MD)
        check('Type' in out['head'], 'export adds a Type column')
        check(out['before'] == out['after'], 'every question type survives Excel export and import')
        if out['before'] != out['after']:
            for a, c in zip(out['before'], out['after']):
                if a != c: print(' before', a); print(' after ', c)
        wg = await p.evaluate("""() => { const rows = [['Question Text','Question Type','Option 1','Option 2','Correct Answer'],['Favourite?','Poll','Red','Blue',''],['Why?','Open-Ended','','',''],['Pick','Multiple Choice','A','B','1']];
          const s = sheetToQuiz(rows, 'WG'); return { kinds: parseMarkdownQuiz(s.markdown).questions.map(q => q.kind || 'choice'), skipped: s.skipped.length }; }""")
        check(wg['kinds'] == ['poll', 'open', 'choice'] and wg['skipped'] == 0, f'Wayground poll and open-ended questions import: {wg}')
        await b.close()
    check(not errs, 'no page errors ' + ' | '.join(errs[:3]))
    print(f"{sum(res)} passed, {len(res)-sum(res)} failed")
asyncio.run(main())
