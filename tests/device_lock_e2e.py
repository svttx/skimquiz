import asyncio, sys
from playwright.async_api import async_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
QUIZ = """---
title: Lock test
seconds_per_question: 0
---

## Capital of France?
- [x] Paris
- [ ] Rome
"""
res=[]
def check(c,n): res.append(bool(c)); print(('PASS ' if c else 'FAIL ')+n, flush=True)
async def page_at(b, url, errs, label):
    ctx = await b.new_context(bypass_csp=True); p = await ctx.new_page()
    p.on('pageerror', lambda e: errs.append(f'{label}: {e}'))
    p.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
    await p.goto(url); await p.wait_for_function('typeof setView === "function" && state.db'); return p
async def start(p, sid, code):
    await p.wait_for_selector('#hwSid', timeout=15000)
    await p.select_option('#hwSid', sid); await p.fill('#hwCode', code)
    await p.click('#hwStartForm button[type=submit]')
async def play(p):
    await p.wait_for_function("state.localRun && state.localRun.homework", timeout=10000)
    await p.click('[data-local-option="0"]'); await p.click('#localContinue')
    if await p.locator('#localContinue:not([disabled])').count(): await p.click('#localContinue')
    await p.wait_for_function("document.querySelector('#hwSendNote') && !/Sending/.test(document.querySelector('#hwSendNote').textContent)", timeout=15000)
async def main():
    errs=[]
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=['--no-sandbox'])
        t = await page_at(b, BASE + '/', errs, 'teacher')
        await t.evaluate("""() => localStorage.setItem('skimquiz-classes', JSON.stringify([{ id: 'cls00001', name: '10A', created: Date.now(), students: [{ id: 'aaaaa2', name: 'Alex', code: 'AAAAA2' }, { id: 'bbbbb2', name: 'Mia', code: 'BBBBB2' }] }]))""")
        await t.evaluate("""async (md) => { await ensureEditor(); setView('make'); showMake(true); setMode('text'); $('#markdownInput').value = md; $('#markdownInput').dispatchEvent(new Event('input', {bubbles:true})); }""", QUIZ)
        await t.click('#quizSettingsButton')
        await t.click('#qsTab-homework')
        check(not await t.evaluate("document.querySelector('#hwAntiCheat').open") and 'off' in await t.inner_text('#hwAntiCheatState'), 'anti-cheat is closed and off by default')
        await t.click('#hwAntiCheat summary')
        check(await t.is_disabled('#hwLock'), 'one-phone option waits until a class is picked')
        await t.select_option('#hwClass', 'cls00001')
        await t.check('#hwLock')
        state = await t.inner_text('#hwAntiCheatState'); print('summary line:', state)
        check('one phone each' in state, 'summary line shows what is on')
        await t.click('#homeworkButton')
        await t.wait_for_function("(JSON.parse(localStorage.getItem('skimquiz-homework')||'[]')[0]||{}).reg === true", timeout=20000)
        hw = await t.evaluate("JSON.parse(localStorage.getItem('skimquiz-homework'))[0]")
        check(hw.get('lock'), 'homework registered with device lock')
        phone1 = await page_at(b, hw['link'], errs, 'phone1')
        check('Using a different one later is fine' in await phone1.inner_text('#homeworkStage'), 'student sees the one-time notice (no consent click)')
        await start(phone1, 'aaaaa2', 'AAAAA2'); await play(phone1)
        check('on the class leaderboard' in await phone1.inner_text('#hwSendNote'), 'Alex hands in from phone 1')
        # Mia starts on her own phone (phone3), then finishes on a second browser (phone2): let in and flagged, never blocked
        phone3 = await page_at(b, hw['link'], errs, 'phone3')
        await start(phone3, 'bbbbb2', 'BBBBB2'); await phone3.wait_for_function("state.localRun && state.localRun.homework", timeout=10000)
        await phone3.evaluate("state.localRun = null; setView('dashboard')")
        phone2 = await page_at(b, hw['link'], errs, 'phone2')
        await start(phone2, 'bbbbb2', 'BBBBB2'); await phone2.wait_for_timeout(1500)
        check(await phone2.evaluate("Boolean(state.localRun)"), "Mia's code works on a second browser (not blocked)")
        toast2 = await phone2.evaluate("[...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ')")
        check('different phone or computer' in toast2, 'the student is told honestly that the teacher sees a note')
        await play(phone2)
        check('on the class leaderboard' in await phone2.inner_text('#hwSendNote'), "Mia's hand-in from the second browser counts")
        # forged hand-in without signature: still not blocked for the device (Mia already handed in, so 409), and flagged
        status = await phone2.evaluate(f"""async () => (await fetch('/api/hw/{hw['id']}', {{ method: 'POST', headers: {{'content-type':'application/json'}}, body: JSON.stringify({{ sid: 'bbbbb2', code: await studentCodeKey('{hw['id']}', 'bbbbb2', 'BBBBB2'), s: 999999, p: await hwProof(state.hwOpen.key) }}) }})).status""")
        check(status != 423, f'a hand-in without the browser signature is not blocked for the device ({status})')
        # Alex's code on Mia's own phone -> "shared" flag (Alex already handed in, so it says so)
        await phone3.evaluate("localStorage.removeItem('skimquiz-hw-done-' + state.hwOpen.id); setView('homework')")
        await start(phone3, 'aaaaa2', 'AAAAA2'); await phone3.wait_for_timeout(1500)
        # teacher view
        await t.evaluate(f"state.hwOpen = null; state.hw = {{ selected: '{hw['id']}' }}; setView('homework')")
        await t.wait_for_function("document.querySelector('#hwBoard') && /Phone check/.test(document.querySelector('#hwBoard').textContent)", timeout=15000)
        txt = await t.inner_text('#hwBoard'); print(txt[:700])
        check('on a different phone or computer' in txt and 'The work counted' in txt, 'teacher sees the "other device" flag, and that the work counted')
        check('used the same phone or computer' in txt, 'teacher sees "same browser" flag')
        check('without the signature' in txt, 'teacher sees the unsigned hand-in flag')
        await t.screenshot(path='test-shots/device-check.png', full_page=True)
        # reset Mia's device: the teacher's button still works (her next device becomes the first one)
        await t.click('[data-dev-reset="bbbbb2"] >> nth=0')
        await t.wait_for_timeout(1500)
        await phone2.evaluate("localStorage.removeItem('skimquiz-hw-done-' + state.hwOpen.id); state.localRun = null; setView('homework')")
        await start(phone2, 'bbbbb2', 'BBBBB2'); await phone2.wait_for_timeout(1500)
        toast = await phone2.evaluate("[...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ')")
        check('already handed in' in toast, 'after reset, the device is accepted (and told she already handed in)')
        await b.close()
    check(not errs, 'no page errors ' + ' | '.join(errs[:3]))
    print(f"{sum(res)} passed, {len(res)-sum(res)} failed")
asyncio.run(main())
