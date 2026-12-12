"""Sounds, videos and the picture library: adding them in the maker, playing them alone, in a live room and in homework,
and carrying them through a downloaded .md file. Usage: python3 tests/media_e2e.py http://127.0.0.1:8899"""
import asyncio, sys, os, re
from playwright.async_api import async_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
HERE = os.path.dirname(os.path.abspath(__file__))
SOUND = os.path.join(HERE, 'fixtures', 'tone.mp3')
VIDEO = os.path.join(HERE, 'fixtures', 'clip.webm')
res = []
def check(c, n): res.append(bool(c)); print(('PASS ' if c else 'FAIL ') + n, flush=True)

async def page_at(b, url, errs, label, **ctx):
    c = await b.new_context(**ctx); p = await c.new_page()
    p.on('pageerror', lambda e: errs.append(f'{label}: {e}'))
    p.on('console', lambda m: errs.append(f'{label} CSP: {m.text}') if 'Content Security Policy' in m.text else None)
    p.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
    await p.goto(url); await wait_js(p, 'typeof setView === "function" && state.db'); return p

async def wait_js(p, expr, timeout=15000):
    # Polls from Python: wait_for_function would need eval, which the app's CSP blocks (this test keeps the CSP on).
    for _ in range(timeout // 250):
        if await p.evaluate(f"(() => {{ try {{ return Boolean({expr}); }} catch {{ return false; }} }})()"): return
        await asyncio.sleep(0.25)
    raise TimeoutError(expr)

async def playable(p, sel):
    return await p.evaluate("""async (sel) => { const el = document.querySelector(sel); if (!el) return 'missing';
      if (el.readyState < 1) await new Promise((r) => { el.addEventListener('loadedmetadata', r, { once: true }); el.addEventListener('error', r, { once: true }); setTimeout(r, 5000); });
      return el.error ? 'error ' + el.error.code : el.duration > 1 ? 'ok' : 'duration ' + el.duration; }""", sel)

async def main():
    errs = []
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        t = await page_at(b, BASE + '/', errs, 'teacher', viewport={'width': 1280, 'height': 900}, permissions=['microphone'])
        await t.evaluate("async () => { await ensureEditor(); setView('make'); showMake(true); loadEditor('', 'untitled-quiz.md', true); }")
        await t.wait_for_selector('#builderQuestions .bq')
        await t.fill('#bTitle', 'Media check')
        # 1: a sound file
        await t.fill('.bq[data-q="0"] [data-f="prompt"]', 'Which note is this?')
        async with t.expect_file_chooser() as fc:
            await t.click('.bq[data-q="0"] [data-bq="addimg"]')
        await (await fc.value).set_files(SOUND)
        await t.wait_for_selector('.bq[data-q="0"] audio.q-audio', timeout=8000)
        check(await playable(t, '.bq[data-q="0"] audio') == 'ok', 'sound file plays in the maker')
        await t.fill('.bq[data-q="0"] [data-f="opt"][data-j="0"]', 'A'); await t.fill('.bq[data-q="0"] [data-f="opt"][data-j="1"]', 'C')
        await t.evaluate("state.builder.questions[0].options = ['A', 'C']; renderBuilder()")
        # 2: a video
        await t.evaluate("state.builder.questions.push(newQuestion()); state.bqCur = 1; renderBuilder();")
        await t.fill('.bq[data-q="1"] [data-f="prompt"]', 'What moves in the video?')
        async with t.expect_file_chooser() as fc:
            await t.click('.bq[data-q="1"] [data-bq="addimg"]')
        await (await fc.value).set_files(VIDEO)
        await t.wait_for_selector('.bq[data-q="1"] video.q-video', timeout=8000)
        check(await playable(t, '.bq[data-q="1"] video') == 'ok', 'video plays in the maker')
        await t.evaluate("state.builder.questions[1].options = ['Stripes', 'Nothing']; renderBuilder()")
        # 3: picture library (clock at 7:15)
        await t.evaluate("state.builder.questions.push(newQuestion()); state.bqCur = 2; renderBuilder();")
        await t.fill('.bq[data-q="2"] [data-f="prompt"]', 'What time is it?')
        await t.click('.bq[data-q="2"] [data-bq="piclib"]')
        await t.wait_for_selector('#picLibrary .pic-thumb')
        n = await t.locator('#picLibrary .pic-thumb').count()
        check(n >= 25, f'picture library lists {n} drawings')
        await t.screenshot(path='test-shots/picture-library.png')
        await t.click('#picLibrary [data-pic="clock"]')
        await t.fill('#picLibrary [data-opt="time"]', '7:15')
        await t.wait_for_timeout(200)
        await t.screenshot(path='test-shots/picture-clock.png')
        await t.click('#picLibrary [data-pic-use]')
        await t.wait_for_selector('.bq[data-q="2"] .bq-media img[src]', timeout=8000)
        kind = await t.evaluate("(() => { const id = state.builder.questions[2].image.id; return mediaKinds.get(id) + ':' + (mediaSize.get(id) || 0); })()")
        check(kind.startswith('image:') and 1000 < int(kind.split(':')[1]) < 500000, f'library picture saved as a small PNG ({kind})')
        await t.evaluate("state.builder.questions[2].options = ['7:15', '3:35']; renderBuilder()")
        # every drawing renders with its default settings
        bad = await t.evaluate("""async () => { await ensurePictures(); const out = []; for (const p of PICTURES) { try { const d = await pictureToPNG(pictureSVG(p, pictureDefaults(p))); if (!/^data:image\\/png/.test(d) || d.length < 3000) out.push(p.id); } catch (e) { out.push(p.id + ' ' + e.message); } } return out; }""")
        check(not bad, f'every library drawing renders: {bad}')
        # 4: record a sound (fake microphone)
        await t.evaluate("state.builder.questions.push(newQuestion()); state.bqCur = 3; renderBuilder();")
        await t.fill('.bq[data-q="3"] [data-f="prompt"]', 'Repeat after me')
        rec = await t.locator('.bq[data-q="3"] [data-bq="record"]').count()
        check(rec == 1, 'record button shown on a secure page')
        if rec:
            await t.click('.bq[data-q="3"] [data-bq="record"]')
            await t.wait_for_selector('#recordDialog', timeout=5000)
            await t.wait_for_timeout(2500)
            await t.click('#recordDialog [data-rec="stop"]')
            await t.wait_for_selector('.bq[data-q="3"] audio.q-audio', timeout=8000)
            st = await playable(t, '.bq[data-q="3"] audio')
            check(st == 'ok' or st.startswith('duration'), f'recorded sound is on the question ({st})')
        await t.evaluate("state.builder.questions[3].options = ['OK', 'Again']; renderBuilder()")
        ok = await t.evaluate("builderGate()")
        md = await t.evaluate("$('#markdownInput').value")
        check(ok and md.count('](img:') == 4, 'quiz file refers to all four')
        # 5: solo play
        await t.evaluate("async (md) => { await ensurePlay(); startLocalQuiz({ raw: md }); }", md)
        await t.wait_for_selector('#playStage audio.q-audio', timeout=8000)
        check(await playable(t, '#playStage audio') == 'ok', 'sound plays in solo play')
        check(await t.evaluate("document.querySelector('#playStage audio').autoplay === false && document.querySelector('#playStage audio').paused"), 'sound never starts by itself')
        await t.screenshot(path='test-shots/media-solo.png')
        await t.evaluate("state.localRun = null; setView('dashboard')")
        # 6: .md download carries small sounds inside, and reads back
        out = await t.evaluate("async (md) => (await inlineMedia(md)).text", md)
        check(len(re.findall(r'\]\(data:audio/mpeg;base64,', out)) == 1 and len(re.findall(r'\]\(data:video/webm;base64,', out)) == 1, 'downloaded .md carries the sound and video inside')
        back = await t.evaluate("async (text) => { const md = await absorbInlineImages(text); return parseMarkdownQuiz(md).questions.map(q => q.image && mediaKinds.get(q.image.id)); }", out)
        check(back[:3] == ['audio', 'video', 'image'], f'importing it again keeps them: {back}')
        # 7: a live room: the phone gets the sound and can play it
        await t.evaluate("async (md) => { await ensureEditor(); setView('make'); setMode('text'); $('#markdownInput').value = md; $('#markdownInput').dispatchEvent(new Event('input', {bubbles:true})); }", md)
        await t.evaluate('ensureHost().then(() => hostLiveQuiz())')
        await wait_js(t, "state.host && state.host.status === 'waiting' && state.host.code")
        link = await t.evaluate('hostJoinLink(state.host)')
        s = await page_at(b, link, errs, 'phone')
        await s.wait_for_selector('#playerName'); await s.fill('#playerName', 'Ana'); await s.click('#joinForm button[type=submit]')
        await t.wait_for_timeout(2500); await t.click('#hostStartButton')
        await s.wait_for_selector('#livePlayerStage audio.q-audio', timeout=30000)
        check(await playable(s, '#livePlayerStage audio') == 'ok', 'the phone in a live room gets the sound and can play it')
        await s.screenshot(path='test-shots/media-phone.png')
        await t.screenshot(path='test-shots/media-host.png')
        check(await t.locator('#hostStage audio, .host-stage audio, audio.q-audio').count() >= 1, 'the class screen shows the sound player too')
        # 8: homework: the student link carries the sound and video, and they play for the student
        t2 = await page_at(b, BASE + '/', errs, 'teacher2')
        await t2.evaluate("async (text) => { await ensureEditor(); setView('make'); showMake(true); setMode('text'); $('#markdownInput').value = await absorbInlineImages(text); $('#markdownInput').dispatchEvent(new Event('input', {bubbles:true})); }", out)
        await t2.click('#quizSettingsButton'); await t2.click('#qsTab-homework')
        await t2.click('#homeworkButton')
        await wait_js(t2, "(JSON.parse(localStorage.getItem('skimquiz-homework')||'[]')[0]||{}).reg === true", 30000)
        hw = await t2.evaluate("JSON.parse(localStorage.getItem('skimquiz-homework'))[0]")
        st = await page_at(b, hw['link'], errs, 'student')
        await st.wait_for_selector('#hwName', timeout=15000)
        await st.fill('#hwName', 'Mia'); await st.click('#hwStartForm button[type=submit]')
        await st.wait_for_selector('#playStage audio.q-audio', timeout=15000)
        check(await playable(st, '#playStage audio') == 'ok', 'homework: the sound plays for the student')
        await st.evaluate("state.localRun.selected = 0; $('#localContinue').disabled = false")
        await st.click('#localContinue'); await asyncio.sleep(0.5)
        if await st.locator('#localNext, #localContinue').count(): await st.click('#localNext' if await st.locator('#localNext').count() else '#localContinue')
        await st.wait_for_selector('#playStage video.q-video', timeout=15000)
        check(await playable(st, '#playStage video') == 'ok', 'homework: the video plays for the student')
        await b.close()
    check(not errs, 'no page errors or blocked media ' + ' | '.join(errs[:3]))
    print(f"{sum(res)} passed, {len(res) - sum(res)} failed")

asyncio.run(main())
