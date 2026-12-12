import asyncio, sys
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as pw:
        b = await pw.chromium.launch(args=['--no-sandbox'])
        ctx = await b.new_context(bypass_csp=True); p = await ctx.new_page()
        errs = []; p.on('pageerror', lambda e: errs.append(str(e)))
        await p.goto(sys.argv[1] + '/'); await p.wait_for_function('typeof i18nUse === "function"')
        out = await p.evaluate("""async () => { const d = await (await fetch('/i18n/ru.json')).json(); i18nUse('ru', d);
          return [i18nText('+50 for each correct answer in a row after the first. Tops out at +200 (5 in a row). A wrong answer resets it.'), i18nText('Delete My quiz'), i18nText('A live room can stay open for 3 days at most. Pick an earlier date.')]; }""")
        for line in out: print(line)
        ok = out[0].startswith('+50 за') and '+200 (5 подряд)' in out[0] and out[1] == 'Удалить «My quiz»' and ' 3 дн.' in out[2]
        print('PASS translation patterns' if ok and not errs else f'FAIL {errs}')
        await b.close()
asyncio.run(main())
