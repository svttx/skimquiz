#!/usr/bin/env python3
# SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE.
# Excel and CSV: import Kahoot, Wayground, Kazakh and Russian sheets; export a quiz, the template and results as .xlsx and read them back.
# Needs: pip install playwright openpyxl && python3 -m playwright install chromium
# Usage: python3 tests/sheets_e2e.py http://127.0.0.1:8899
import asyncio, os, sys, tempfile
import openpyxl
from playwright.async_api import async_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8899'
passed = failed = 0
def check(cond, name):
    global passed, failed
    if cond: passed += 1; print('PASS', name)
    else: failed += 1; print('FAIL', name)

def make_fixtures(d):
    wb = openpyxl.Workbook(); ws = wb.active
    ws.append(['Quiz template']); ws.append([]); ws.append(['Add questions, at least two answer alternatives, time limit and choose correct answers.'])
    ws.append(['Question - max 120 characters', 'Answer 1 - max 75 characters', 'Answer 2 - max 75 characters', 'Answer 3 - max 75 characters', 'Answer 4 - max 75 characters', 'Time limit (sec) – 5, 10, 20, 30, 60, 90, 120, or 240 secs', 'Correct answer(s) - choose at least one'])
    ws.append(['Capital of France?', 'Berlin', 'Paris', 'Rome', 'Madrid', 30, 2])
    ws.append(['Pick prime numbers', '2', '4', '5', '9', 30, '1,3'])
    ws.append(['No answer marked', 'a', 'b', '', '', 20, ''])
    wb.save(os.path.join(d, 'kahoot.xlsx'))
    wb = openpyxl.Workbook(); ws = wb.active
    ws.append(['Question Text', 'Question Type', 'Option 1', 'Option 2', 'Option 3', 'Option 4', 'Option 5', 'Correct Answer', 'Time in seconds', 'Image Link', 'Answer explanation'])
    ws.append(['2 + 2 = ?', 'Multiple Choice', '3', '4', '5', '', '', 2, 30, '', 'Basic addition'])
    ws.append(['Even numbers', 'Checkbox', '1', '2', '3', '4', '', '2,4', 30, '', ''])
    ws.append(['Water formula', 'Fill-in-the-Blank', 'H2O', 'h2o', '', '', '', '', 30, '', ''])
    ws.append(['How do you feel?', 'Poll', 'Good', 'Bad', '', '', '', '', 30, '', ''])
    wb.save(os.path.join(d, 'wayground.xlsx'))
    wb = openpyxl.Workbook(); ws = wb.active
    ws.append(['Сұрақ', 'Нұсқа A', 'Нұсқа B', 'Нұсқа C', 'Дұрыс жауап', 'Тақырып'])
    ws.append(['0.1 + 0.2 =', 0.3, 0.4, 0.5, 'A', 'Математика'])
    ws.append(['Абай туған жыл', '', '', '', '1845', 'Тарих'])
    wb.save(os.path.join(d, 'kk.xlsx'))
    with open(os.path.join(d, 'ru.csv'), 'w', encoding='utf-8-sig') as f:
        f.write('Вопрос;Вариант 1;Вариант 2;Вариант 3;Правильный ответ;Пояснение\n"Столица Казахстана; какая?";Алматы;Астана;Шымкент;Астана;"С 1997 года ""Астана"""\nСколько будет 3*3;6;9;12;2;\n')
    with open(os.path.join(d, 'broken.xlsx'), 'wb') as f: f.write(b'not a zip')
    with open(os.path.join(d, 'old.xls'), 'wb') as f: f.write(b'\xd0\xcf\x11\xe0old')

async def main():
    d = tempfile.mkdtemp()
    make_fixtures(d)
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--no-sandbox'])
        ctx = await b.new_context(accept_downloads=True)
        pg = await ctx.new_page()
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        await pg.goto(BASE); await pg.wait_for_timeout(1500)

        async def imp(name):
            await pg.set_input_files('#fileInput', os.path.join(d, name))
            await pg.wait_for_timeout(1200)
            toast = await pg.evaluate("() => Array.from(document.querySelectorAll('.toast')).map((t) => t.textContent).pop() || ''")
            md = await pg.evaluate("() => document.querySelector('#markdownInput')?.value || ''")
            return md, toast

        md, toast = await imp('kahoot.xlsx')
        check('## Capital of France?' in md and '- [x] Paris' in md and '- [ ] Berlin' in md, 'Kahoot sheet: question and right answer')
        check('- [x] 2' in md and '- [x] 5' in md and '- [ ] 4' in md, 'Kahoot sheet: several right answers ("1,3")')
        check('seconds_per_question: 30' in md, 'Kahoot sheet: time limit')
        toasts = await pg.evaluate("() => Array.from(document.querySelectorAll('.toast')).map((t) => t.textContent).join(' | ')")
        check('No answer marked' not in md and 'rows 7' in toasts, f'Kahoot sheet: row with no right answer skipped and reported')
        md, toast = await imp('wayground.xlsx')
        check('- [x] 4' in md and '> Explanation: Basic addition' in md, 'Wayground sheet: answer and explanation')
        check('## Even numbers' in md and md.count('- [x]') == 3, 'Wayground sheet: checkbox question')
        check('= H2O' in md and '= h2o' in md, 'Wayground sheet: fill-in-the-blank becomes a typed answer')
        check('## How do you feel' in md and '> Type: poll' in md, 'Wayground sheet: poll becomes a poll question')
        md, toast = await imp('kk.xlsx')
        check('- [x] 0.3' in md and '> Topic: Математика' in md, 'Kazakh sheet: letters, numbers without float noise, topic')
        check('= 1845' in md, 'Kazakh sheet: empty options + answer = typed question')
        md, toast = await imp('ru.csv')
        check('## Столица Казахстана; какая?' in md and '- [x] Астана' in md and 'С 1997 года "Астана"' in md, 'Russian CSV with semicolons and quotes')
        check('- [x] 9' in md, 'Russian CSV: number in "Правильный ответ"')
        saved = await pg.evaluate("async () => { const q = await saveCurrentQuiz(); return Boolean(q); }")
        check(saved, 'imported quiz saves without errors')
        _, toast = await imp('broken.xlsx')
        check('not an Excel' in toast, 'broken file: clear message')
        _, toast = await imp('old.xls')
        check('.xlsx' in toast and 'Save As' in toast, 'old .xls: tells how to convert')

        # export the current quiz and read it back with openpyxl, then import our own file again
        await imp('wayground.xlsx')
        await pg.evaluate("() => { const b = document.querySelector('#downloadSheetButton'); b.hidden = false; }")
        async with pg.expect_download() as dl:
            await pg.evaluate("() => downloadSheet()")
        path = os.path.join(d, 'export.xlsx'); await (await dl.value).save_as(path)
        ws = openpyxl.load_workbook(path).active
        rows = [[c.value for c in r] for r in ws.iter_rows()]
        check(rows[0][0] == 'Question' and 'Correct' in rows[0], 'exported quiz opens in openpyxl with the SkimQuiz header')
        check(any(r[0] == 'Even numbers' and 'B, D' in [str(x) for x in r] for r in rows), 'exported quiz: right answers as letters')
        check(any(r[0] == 'Water formula' and 'H2O | h2o' in [str(x) for x in r] for r in rows), 'exported quiz: typed answers joined with |')
        md, _ = await imp('export.xlsx')
        check('## Even numbers' in md and md.count('- [x]') == 3 and '= H2O' in md, 'our own Excel file imports back the same')
        async with pg.expect_download() as dl:
            await pg.evaluate("async () => { await ensureSheets(); downloadQuizTemplate(); }")
        tpath = os.path.join(d, 'template.xlsx'); await (await dl.value).save_as(tpath)
        md, toast = await imp('template.xlsx')
        check('- [x] Astana' in md and '= H2O' in md and '- [x] 2' in md and '- [x] 4' in md, 'template imports as a ready quiz')
        # formula injection: a name starting with = stays text
        async with pg.expect_download() as dl:
            await pg.evaluate("async () => { await ensureSheets(); downloadXLSX('names.xlsx', [['Name', 'Points'], ['=cmd|\\' /C calc\\'!A0', '18'], ['Аружан <b>&', 7]]); }")
        npath = os.path.join(d, 'names.xlsx'); await (await dl.value).save_as(npath)
        ws = openpyxl.load_workbook(npath).active
        check(ws['A2'].data_type == 's' and ws['A2'].value.startswith('=cmd'), 'cell starting with = is stored as text, not a formula')
        check(ws['B2'].value == 18 and ws['A3'].value == 'Аружан <b>&', 'numbers stay numbers, Unicode and <&> survive')
        check(not errors, f'no page errors {errors[:2]}')
        await b.close()
    # LibreOffice must open our files too (it is stricter than openpyxl about the zip and XML)
    if os.system(f'cd {d} && timeout 120 soffice --headless --convert-to csv export.xlsx > /dev/null 2>&1') == 0 and os.path.exists(os.path.join(d, 'export.csv')):
        text = open(os.path.join(d, 'export.csv'), encoding='utf-8', errors='replace').read()
        check('Even numbers' in text, 'LibreOffice opens the exported .xlsx')
    else:
        print('SKIP LibreOffice not available')
    print(f'\n{passed} passed, {failed} failed')
    sys.exit(1 if failed else 0)

asyncio.run(main())
