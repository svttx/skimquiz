"""Teams and the podium: 4 phones in 2 teams, the team podium on the class screen, "Your team won!" on the winners' phones.
Usage: python3 tests/teams_e2e.py http://127.0.0.1:8899"""
import asyncio, sys
from playwright.async_api import async_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
MD = "---\ntitle: Team test\nseconds_per_question: 0\n---\n\n## 2 + 2?\n- [x] 4\n- [ ] 5\n\n## Capital of Kazakhstan?\n- [x] Astana\n- [ ] Almaty\n"
res = []
def check(c, n): res.append(bool(c)); print(('PASS ' if c else 'FAIL ') + n, flush=True)
async def main():
    errs = []
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=['--no-sandbox'])
        async def page(url, w=1280):
            ctx = await b.new_context(bypass_csp=True, viewport={'width': w, 'height': 900}); p = await ctx.new_page(); p.on('pageerror', lambda e: errs.append(str(e)))
            await p.goto(url); await p.wait_for_function('typeof setView === "function" && state.db'); return p
        t = await page(BASE + '/')
        await t.evaluate("async (md) => { await ensureEditor(); setView('make'); setMode('text'); $('#markdownInput').value = md; $('#markdownInput').dispatchEvent(new Event('input', {bubbles:true})); }", MD)
        await t.evaluate("$('#roomTeams').value = '2'")  # the Teams setting under Quiz settings > Live
        await t.evaluate('ensureHost().then(() => hostLiveQuiz())')
        await t.wait_for_function("state.host && state.host.status === 'waiting' && state.host.code", timeout=15000)
        check(await t.evaluate("state.host.teams") == 2, 'room opens with 2 teams')
        link = await t.evaluate('hostJoinLink(state.host)')
        phones = []
        for name in ['Ana', 'Ben', 'Cai', 'Dee']:
            p = await page(link, 390); await p.wait_for_selector('#playerName'); await p.fill('#playerName', name); await p.click('#joinForm button[type=submit]'); phones.append(p)
        await t.wait_for_function("state.host.players.length === 4", timeout=20000)
        teams = await t.evaluate("state.host.players.map(p => [p.name, p.team])")
        check(sorted(x[1] for x in teams) == [0, 0, 1, 1], f'players split evenly: {teams}')
        await t.click('#hostStartButton')
        red = {x[0] for x in teams if x[1] == 0}
        for qi in range(2):
            for p, name in zip(phones, ['Ana', 'Ben', 'Cai', 'Dee']):
                await p.wait_for_function(f"state.player.current && state.player.current.index === {qi}", timeout=15000)
                # the red team answers right, the blue team wrong
                right = await p.evaluate("state.player.current.options.indexOf(state.player.current.options.find(o => o === '4' || o === 'Astana'))")
                pick = right if name in red else 1 - right
                await p.locator('.play-option').nth(pick).click(); await p.click('#liveSubmitButton')
            await t.wait_for_function("state.host.status === 'review' || state.host.status === 'finished'", timeout=15000)
            await t.click('#hostNextButton') if await t.locator('#hostNextButton').count() else None
            await asyncio.sleep(0.5)
        await t.wait_for_function("state.host.status === 'finished'", timeout=20000)
        await t.wait_for_selector('.podium-teams', timeout=10000)
        txt = await t.inner_text('.podium-teams')
        check('Red team' in txt and 'average' in txt, 'class screen shows a team podium')
        check(await t.locator('.podium:not(.podium-teams)').count() == 1, 'and the player podium below it')
        await asyncio.sleep(2.5)
        await t.screenshot(path='test-shots/teams-podium.png', full_page=True)
        for p, name in zip(phones, ['Ana', 'Ben', 'Cai', 'Dee']):
            await p.wait_for_selector('#leaveLiveButton', timeout=15000)
        win = await phones[[n for n in ['Ana', 'Ben', 'Cai', 'Dee']].index(sorted(red)[0])].inner_text('#livePlayerStage')
        lose_name = [n for n in ['Ana', 'Ben', 'Cai', 'Dee'] if n not in red][0]
        lose = await phones[['Ana', 'Ben', 'Cai', 'Dee'].index(lose_name)].inner_text('#livePlayerStage')
        check('Your team won!' in win, 'winning phones say "Your team won!"')
        check('Your team came 2nd' in lose, 'the other team sees "Your team came 2nd"')
        await phones[0].screenshot(path='test-shots/teams-phone.png', full_page=True)
        await b.close()
    check(not errs, 'no page errors ' + ' | '.join(errs[:3]))
    print(f"{sum(res)} passed, {len(res) - sum(res)} failed")
asyncio.run(main())
