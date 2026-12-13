"""The demo quiz with every question type: the Make a quiz tile loads it, every question reads back with its type, the picture
and sound are kept, it saves, and it plays from start to end. Usage: python3 tests/demo_e2e.py URL"""
import asyncio, sys
from playwright.async_api import async_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
res = []
def check(c, n): res.append(bool(c)); print(('PASS ' if c else 'FAIL ') + n, flush=True)
async def main():
    errs = []
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=['--no-sandbox'])
        ctx = await b.new_context(bypass_csp=True, viewport={'width': 1280, 'height': 900}); p = await ctx.new_page(); p.on('pageerror', lambda e: errs.append(str(e)))
        await p.goto(BASE + '/'); await p.wait_for_function('typeof setView === "function" && state.db')
        await p.evaluate("setView('make')")
        await p.click('[data-make="demo"]')
        await p.wait_for_function("state.builder && state.builder.questions.length === 15", timeout=10000)
        kinds = await p.evaluate("state.builder.questions.map(q => q.kind || 'choice')")
        check(kinds == ['choice', 'choice', 'choice', 'text', 'text', 'order', 'match', 'groups', 'blanks', 'choice', 'choice', 'hotspot', 'poll', 'cloud', 'open'], f'demo opens in the maker with every type: {kinds}')
        media = await p.evaluate("state.builder.questions.filter(q => q.image).map(q => mediaKinds.get(q.image.id))")
        check(media == ['image', 'audio', 'image'], f'its picture, sound and tap-on-picture image are kept: {media}')
        await p.wait_for_timeout(600)
        await p.screenshot(path='test-shots/demo-maker.png')
        check(await p.evaluate("builderGate()") is True, 'it saves without changes')
        await p.evaluate("saveCurrentQuiz()")
        await p.wait_for_function("state.quizzes.some(q => q.title.startsWith('SkimQuiz demo'))", timeout=8000)
        md = await p.evaluate("$('#markdownInput').value")
        await p.evaluate("async (md) => { await ensurePlay(); startLocalQuiz({ raw: md }); }", md)
        for i in range(15):
            try: await p.wait_for_function(f"state.localRun && state.localRun.index === {i}", timeout=10000)
            except Exception:
                print('STUCK at', i, await p.evaluate("JSON.stringify({ index: state.localRun && state.localRun.index, sel: state.localRun && state.localRun.selected })"), (await p.inner_text('#playStage'))[:400]); raise
            q = await p.evaluate("(() => { const q = state.localRun.questions[state.localRun.index]; return { kind: q.kind || (isText(q) ? 'text' : 'choice'), key: q.key, correct: isSpecial(q) || isText(q) ? [] : correctOf(q) }; })()")
            k = q['kind']
            if k == 'text':
                await p.fill('#localTyped', 'astana' if i == 3 else '9,75')
            else:
                choice = {'poll': 0, 'cloud': 'great', 'open': 'The Earth spins', 'hotspot': [50, 11], 'blanks': ['100', '212']}.get(k, q['key'])
                if k == 'choice': choice = q['correct'] if len(q['correct']) > 1 else q['correct'][0]
                await p.evaluate("(c) => { state.localRun.selected = c; $('#localContinue').disabled = false; }", choice)
            await p.click('#localContinue')
            await asyncio.sleep(0.3)
            if i < 14 and await p.evaluate(f"state.localRun && state.localRun.index === {i}") and await p.locator('#localContinue').count():
                await p.click('#localContinue')  # the same button turns into "Next" after the answer is shown
        await asyncio.sleep(1)
        if await p.locator('#localContinue').count(): await p.click('#localContinue')
        await p.wait_for_function("document.querySelector('#playStage').textContent.includes('Correct answers')", timeout=15000)
        txt = await p.inner_text('#playStage')
        check('12/12' in txt and '100%' in txt, 'played to the end: every scored question right (12/12)')
        await p.screenshot(path='test-shots/demo-end.png')
        await b.close()
    check(not errs, 'no page errors ' + ' | '.join(errs[:3]))
    print(f"{sum(res)} passed, {len(res) - sum(res)} failed")
asyncio.run(main())
