import asyncio, sys
from playwright.async_api import async_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
P = ['<img src=x onerror="window.__pwned=1">', '"><svg onload=window.__pwned=2>', '</textarea><script>window.__pwned=3</script>', "';window.__pwned=4;'", '{{constructor.constructor("window.__pwned=5")()}}']
QUIZ = f"""---
title: T {P[0]} {P[1]}
description: D {P[2]}
seconds_per_question: 0
---

## Q1 {P[0]} {P[3]} #tag{P[1].replace(' ', '')}
![{P[1]}](img:mdoesnotexist1)
- [x] A {P[0]}
- [ ] B {P[2]}
> Explanation: E {P[1]} {P[4]}

## Q2 {P[2]}
= {P[0]}
"""
CHECK = """() => ({ pwned: window.__pwned || 0, handlers: [...document.querySelectorAll('*')].filter(el => [...el.attributes].some(a => /^on/i.test(a.name))).length, inlineScripts: [...document.scripts].filter(s => !s.src).length })"""
res = []
def check(c, n): res.append(bool(c)); print(('SAFE   ' if c else 'BROKEN ') + n, flush=True)
async def page_at(b, url, label):
    ctx = await b.new_context(bypass_csp=True); p = await ctx.new_page()
    p.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
    await p.goto(url); await p.wait_for_function('typeof setView === "function" && state.db'); return p
async def look(p, where):
    r = await p.evaluate(CHECK)
    check(r['pwned'] == 0 and r['handlers'] == 0 and r['inlineScripts'] == 0, f"{where}: no injected code ran or landed in the page {r}")
async def main():
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=['--no-sandbox'])
        t = await page_at(b, BASE + '/', 'teacher')
        await t.evaluate("""async (md) => { await ensureEditor(); setView('make'); showMake(true); setMode('text'); $('#markdownInput').value = md; $('#markdownInput').dispatchEvent(new Event('input', {bubbles:true})); }""", QUIZ)
        await t.wait_for_timeout(800); await look(t, 'editor live preview')
        await t.evaluate("saveCurrentQuiz()"); await t.evaluate("setView('library')"); await t.wait_for_timeout(500); await look(t, 'library cards')
        await t.evaluate("setView('dashboard')"); await t.wait_for_timeout(300); await look(t, 'dashboard')
        # classes with hostile names
        await t.evaluate("""(p) => localStorage.setItem('skimquiz-classes', JSON.stringify([{ id: 'clsxss01', name: 'C ' + p[0], created: Date.now(), students: [{ id: 'aaaaa4', name: 'S ' + p[1], code: 'AAAAA4' }] }]))""", P)
        await t.evaluate("ensureHomework().then(() => { state.hwOpen = null; state.hw = { classes: true, classOpen: 'clsxss01' }; setView('homework'); })")
        await t.wait_for_timeout(700); await look(t, 'class list page')
        # solo play + review
        await t.evaluate("""async (md) => { await ensurePlay(); startLocalQuiz({ raw: md }); }""", QUIZ)
        await t.wait_for_timeout(600); await look(t, 'solo question screen')
        await t.click('[data-local-option="0"]'); await t.click('#localContinue'); await t.wait_for_timeout(400); await look(t, 'solo answer feedback')
        # live: hostile nickname
        await t.evaluate("""async (md) => { await ensureEditor(); setView('make'); showMake(true); setMode('text'); $('#markdownInput').value = md; }""", QUIZ)
        await t.evaluate('ensureHost().then(() => hostLiveQuiz())')
        await t.wait_for_function("state.host && state.host.status === 'waiting'", timeout=15000)
        link = await t.evaluate('hostJoinLink(state.host)')
        s = await page_at(b, link, 'student')
        await s.fill('#playerName', P[0][:24]); await s.click('#joinForm button[type=submit]')
        await t.wait_for_function("state.host.players.length === 1", timeout=10000)
        await t.wait_for_timeout(300); await look(t, 'teacher lobby with hostile nickname')
        await t.click('#hostStartButton')
        await s.wait_for_function("state.player.current", timeout=10000); await s.wait_for_timeout(1200); await look(s, 'student live question')
        await s.locator('.play-option').nth(0).click(); await s.click('#liveSubmitButton')
        await t.wait_for_function("state.host.status === 'review'", timeout=10000); await t.wait_for_timeout(500)
        await look(t, 'teacher reveal + leaderboard'); await look(s, 'student reveal')
        await b.close()
    print(f"\n{sum(res)} safe, {len(res)-sum(res)} broken")
asyncio.run(main())
