/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* Spreadsheets: Excel (.xlsx) and CSV, with no libraries and nothing sent anywhere.
   - Import a quiz from a sheet: SkimQuiz's own template, Kahoot's and Wayground (Quizizz)'s spreadsheet templates, or any sheet
     with a "Question" column, answer-option columns and a "Correct" column (number, letter or the answer's text).
   - Export: results, class codes, a quiz, and an empty template, as real .xlsx files that Excel, Google Sheets, Numbers and
     LibreOffice open.
   An .xlsx file is a zip of XML files. Writing stores them uncompressed, so it works in every browser. Reading compressed files
   needs DecompressionStream('deflate-raw') (Chrome/Edge 103+, Safari 16.4+, Firefox 113+); older browsers are asked to save the
   sheet as CSV, which they can always read. Text cells are written as plain strings, never formulas, so a name like "=cmd|..."
   cannot run anything when the file is opened. */

const SHEET_FILE_MAX = 10 * 1024 * 1024; // bytes of .xlsx/.csv
const SHEET_PART_MAX = 40 * 1024 * 1024; // bytes after unzipping one part (stops zip bombs)
const SHEET_ROWS_MAX = 2000;
const SHEET_COLS_MAX = 40;
const SHEET_QUESTIONS_MAX = 200; // the most one quiz can hold (js/02-parser.js)
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SHEET_NOT_XLSX =
  'This file is not an Excel .xlsx workbook. In Excel use File > Save As > Excel Workbook (.xlsx) or CSV.';

// --- zip ---
const SHEET_CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function sheetCrc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = SHEET_CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipStored(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const name = enc.encode(file.name);
    const data = typeof file.data === 'string' ? enc.encode(file.data) : file.data;
    const crc = sheetCrc32(data);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(12, 0x21, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const head = new Uint8Array(46 + name.length);
    const cv = new DataView(head.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(14, 0x21, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    head.set(name, 46);
    parts.push(local, data);
    central.push(head);
    offset += local.length + data.length;
  }
  const size = central.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, size, true);
  ev.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: XLSX_TYPE });
}

function unzipIndex(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error(SHEET_NOT_XLSX);
  const count = view.getUint16(end + 10, true);
  let p = view.getUint32(end + 16, true);
  const dec = new TextDecoder();
  const entries = new Map();
  for (let n = 0; n < count && p + 46 <= bytes.length; n += 1) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error(SHEET_NOT_XLSX);
    const nameLength = view.getUint16(p + 28, true);
    const entry = {
      method: view.getUint16(p + 10, true),
      size: view.getUint32(p + 20, true),
      full: view.getUint32(p + 24, true),
      at: view.getUint32(p + 42, true),
    };
    entries.set(dec.decode(bytes.subarray(p + 46, p + 46 + nameLength)), entry);
    p += 46 + nameLength + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
  }
  async function text(name) {
    const entry = entries.get(name);
    if (!entry) return null;
    if (entry.full > SHEET_PART_MAX)
      throw new Error('This workbook is too large. Copy the questions into a new, smaller sheet.');
    const start = entry.at + 30 + view.getUint16(entry.at + 26, true) + view.getUint16(entry.at + 28, true);
    const raw = bytes.subarray(start, start + entry.size);
    if (entry.method === 0) return dec.decode(raw);
    if (entry.method !== 8) throw new Error(SHEET_NOT_XLSX);
    let stream;
    try {
      stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    } catch {
      throw new Error(
        'This browser cannot open Excel files. In Excel use File > Save As > CSV, and import the CSV file instead, or update the browser.'
      );
    }
    const out = await new Response(stream).arrayBuffer();
    if (out.byteLength > SHEET_PART_MAX)
      throw new Error('This workbook is too large. Copy the questions into a new, smaller sheet.');
    return dec.decode(out);
  }
  return { text };
}

// --- reading ---
const sheetColumn = ref => {
  let n = 0;
  for (const ch of String(ref)
    .replace(/[^A-Z]/gi, '')
    .toUpperCase())
    n = n * 26 + ch.charCodeAt(0) - 64;
  return Math.max(0, n - 1);
};
// Excel stores 0.1 + 0.2 as 0.30000000000000004; show what the cell showed.
const sheetNumber = text =>
  /^-?\d+(\.\d+)?(E[-+]?\d+)?$/i.test(text) ? String(Number(Number(text).toPrecision(12))) : text;
const xmlDoc = text => new DOMParser().parseFromString(text, 'application/xml');
const xmlText = node =>
  Array.from(node.getElementsByTagName('t'))
    .filter(t => !t.parentNode || t.parentNode.nodeName !== 'rPh')
    .map(t => t.textContent)
    .join('');

async function readXlsxRows(buffer) {
  const zip = unzipIndex(buffer);
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const book = await zip.text('xl/workbook.xml');
  const rels = await zip.text('xl/_rels/workbook.xml.rels');
  if (!book) throw new Error(SHEET_NOT_XLSX);
  if (rels) {
    const first = xmlDoc(book).getElementsByTagName('sheet')[0];
    const id =
      first &&
      (first.getAttribute('r:id') ||
        first.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'));
    const rel = Array.from(xmlDoc(rels).getElementsByTagName('Relationship')).find(r => r.getAttribute('Id') === id);
    const target = rel?.getAttribute('Target') || '';
    if (target) sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  }
  const shared = [];
  const strings = await zip.text('xl/sharedStrings.xml');
  if (strings) for (const si of Array.from(xmlDoc(strings).getElementsByTagName('si'))) shared.push(xmlText(si));
  const sheet = await zip.text(sheetPath);
  if (!sheet) throw new Error('The first sheet of this workbook could not be found.');
  const rows = [];
  for (const row of Array.from(xmlDoc(sheet).getElementsByTagName('row'))) {
    const index = (Number.parseInt(row.getAttribute('r'), 10) || rows.length + 1) - 1;
    if (index >= SHEET_ROWS_MAX) break;
    const cells = [];
    let col = 0;
    for (const cell of Array.from(row.getElementsByTagName('c'))) {
      if (cell.getAttribute('r')) col = sheetColumn(cell.getAttribute('r'));
      if (col >= SHEET_COLS_MAX) break;
      const type = cell.getAttribute('t');
      const value = cell.getElementsByTagName('v')[0]?.textContent ?? '';
      let text;
      if (type === 's') text = shared[Number(value)] ?? '';
      else if (type === 'inlineStr') text = xmlText(cell);
      else if (type === 'b') text = value === '1' ? 'TRUE' : 'FALSE';
      else if (type === 'str' || type === 'e') text = value;
      else text = sheetNumber(value);
      cells[col] = text;
      col += 1;
    }
    rows[index] = Array.from(cells, x => (x == null ? '' : String(x)));
  }
  return Array.from(rows, x => x || []);
}

// CSV as Excel writes it: comma, semicolon (Russian/Kazakh Excel) or tab, quotes doubled inside quoted cells.
function readCsvRows(text) {
  text = String(text).replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const count = ch => firstLine.split(ch).length - 1;
  const sep = [';', '\t', ','].sort((a, b) => count(b) - count(a))[0];
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row.slice(0, SHEET_COLS_MAX));
      row = [];
      cell = '';
      if (rows.length >= SHEET_ROWS_MAX) break;
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row.slice(0, SHEET_COLS_MAX));
  }
  return rows;
}

// --- sheet -> quiz ---
// End of a word in any script (\b only knows Latin letters).
const WORD_END = '(?=$|[^0-9a-zа-яёәғқңөұүһі])';
const SHEET_HEAD = {
  question: new RegExp(
    `^(question( text)?|questions?|prompt|вопрос|вопросы|сұрақ|сұрақтар|сұрақ мәтіні|текст вопроса)${WORD_END}`
  ),
  type: /^(question type|type|тип( вопроса)?|сұрақ түрі|түрі)$/,
  option: new RegExp(`^(option|answer|choice|variant|вариант|ответ|жауап|нұсқа)\\s*(\\d{1,2}|[a-lа-е])${WORD_END}`),
  correct:
    /^(correct|right|correct answers?|correct answer\(s\)|correct option|key|правильн|верн|дұрыс)|^(answers?|ответ|жауап)$/,
  time: /(time|seconds|secs?|время|секунд|уақыт)/,
  explanation: /^(explanation|answer explanation|why|объяснение|пояснение|түсіндірме)/,
  topic: /^(topic|tag|тема|тақырып)/,
};
const sheetLetter = n => 'ABCDEFGHIJKL'[n] || '';

function sheetColumns(head) {
  const cols = { question: -1, type: -1, options: [], correct: -1, time: -1, explanation: -1, topic: -1 };
  head.forEach((raw, index) => {
    const h = String(raw || '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
    if (!h) return;
    if (cols.type < 0 && SHEET_HEAD.type.test(h)) cols.type = index;
    else if (SHEET_HEAD.option.test(h)) cols.options.push(index);
    else if (cols.correct < 0 && SHEET_HEAD.correct.test(h)) cols.correct = index;
    else if (cols.question < 0 && SHEET_HEAD.question.test(h)) cols.question = index;
    else if (cols.explanation < 0 && SHEET_HEAD.explanation.test(h)) cols.explanation = index;
    else if (cols.topic < 0 && SHEET_HEAD.topic.test(h)) cols.topic = index;
    else if (cols.time < 0 && SHEET_HEAD.time.test(h) && !/image|link|сурет/.test(h)) cols.time = index;
  });
  return cols;
}

// Which options are right: "2", "1,3", "B", "A; C", or the answer's own text.
function sheetCorrect(value, options) {
  const text = String(value || '').trim();
  if (!text) return [];
  const exact = options.findIndex(option => option.toLowerCase() === text.toLowerCase());
  if (exact >= 0) return [exact];
  const out = new Set();
  for (const token of text.split(/\s*[,;/]\s*|\s+and\s+|\s+/i).filter(Boolean)) {
    if (/^\d{1,2}$/.test(token)) {
      const n = Number(token) - 1;
      if (n >= 0 && n < options.length) out.add(n);
      else return [];
    } else if (/^[a-l]$/i.test(token)) {
      const n = token.toUpperCase().charCodeAt(0) - 65;
      if (n < options.length) out.add(n);
      else return [];
    } else if (/^[абвгде]$/i.test(token)) {
      const n = 'абвгде'.indexOf(token.toLowerCase());
      if (n < options.length) out.add(n);
      else return [];
    } // Russian/Kazakh А, Б, В…
    else
      return options
        .map((option, index) => (option.toLowerCase() === token.toLowerCase() ? index : -1))
        .filter(n => n >= 0);
  }
  return [...out];
}

// Returns { markdown, count, skipped: [{ row, why }] }.
function sheetToQuiz(rows, title) {
  const lines = [];
  rows = rows.filter((row, index) => {
    const used = row.some(cell => String(cell || '').trim());
    if (used) lines.push(index + 1);
    return used;
  }); // Excel row numbers, for messages
  let headAt = -1;
  let cols = null;
  for (let i = 0; i < Math.min(rows.length, 20); i += 1) {
    const found = sheetColumns(rows[i]);
    if (found.question >= 0 && (found.options.length >= 2 || found.correct >= 0)) {
      headAt = i;
      cols = found;
      break;
    }
  }
  if (!cols)
    throw new Error(
      'No "Question" column found. Use the SkimQuiz Excel template, or name the columns Question, Option A, Option B, … and Correct.'
    );
  const questions = [];
  const skipped = [];
  const times = [];
  let extra = 0; // questions past the 200 a quiz can hold
  for (const [n, row] of rows.slice(headAt + 1).entries()) {
    const line = lines[headAt + 1 + n];
    const cell = index => (index >= 0 ? oneLine(row[index]) : '');
    const prompt = cell(cols.question);
    if (!prompt) continue;
    const kind = cell(cols.type).toLowerCase();
    const allOptions = cols.options.map(index => cell(index));
    const options = allOptions.filter(Boolean);
    const correctCell = cell(cols.correct);
    const time = Number.parseInt(cell(cols.time), 10);
    if (Number.isFinite(time) && time >= 0) times.push(Math.min(180, time > 1000 ? Math.round(time / 1000) : time));
    // Other question types (Wayground "Poll" and "Open-Ended", and the SkimQuiz export's own Type names).
    const special = /^(poll|опрос|сауалнама)/.test(kind)
      ? 'poll'
      : /^(open|ашық|открыт)/.test(kind)
        ? 'open'
        : /word ?cloud|облако/.test(kind)
          ? 'cloud'
          : /^(order|put in order|порядок|рет)/.test(kind)
            ? 'order'
            : /^(match|сопостав|сәйкес)/.test(kind)
              ? 'match'
              : /^(groups|sort into groups|группы|топтар)/.test(kind)
                ? 'groups'
                : /several blanks|fill in the blanks \(several\)/.test(kind)
                  ? 'blanks'
                  : '';
    if (/draw|hotspot|tap on|picture/.test(kind)) {
      skipped.push({ row: line, why: 'kind' });
      continue;
    }
    if (special) {
      const body =
        special === 'poll' || special === 'order' || special === 'match'
          ? options.map(o => `- ${o}`)
          : special === 'groups'
            ? [`> Groups: ${correctCell}`, ...options.map(o => `- ${o}`)]
            : special === 'blanks'
              ? options.map(o => `= ${o}`)
              : special === 'open' && correctCell
                ? [`= ${correctCell}`]
                : [];
      // Checked with the real parser so a broken row is skipped instead of breaking the whole quiz.
      try {
        parseMarkdownQuiz(`---\ntitle: x\n---\n\n## ${prompt}\n> Type: ${special}\n${body.join('\n')}\n`);
      } catch {
        skipped.push({ row: line, why: 'kind' });
        continue;
      }
      const q = {
        prompt,
        special,
        body,
        explanation: cell(cols.explanation),
        topic: cell(cols.topic).replace(/^#/, '').slice(0, 40),
      };
      if (questions.length >= SHEET_QUESTIONS_MAX) {
        extra += 1;
        continue;
      }
      questions.push(q);
      continue;
    }
    const typed = /fill|blank|typed|short|text|жаз|впис|ввод/.test(kind) || (!options.length && correctCell);
    let q;
    if (typed) {
      const accepted = (options.length ? options : correctCell.split(/\s*[|;\n]\s*/)).map(oneLine).filter(Boolean);
      if (!accepted.length) {
        skipped.push({ row: line, why: 'answer' });
        continue;
      }
      q = { prompt, typed: true, accepted: accepted.slice(0, 20) };
    } else {
      if (options.length < 2) {
        skipped.push({ row: line, why: 'options' });
        continue;
      }
      if (options.length > 12) {
        skipped.push({ row: line, why: 'options' });
        continue;
      }
      // Numbers in "Correct" count the option columns as they are in the sheet, so an empty column in between does not shift them.
      const right = sheetCorrect(correctCell, allOptions)
        .map(index => options.indexOf(allOptions[index]))
        .filter(index => index >= 0);
      const byText = right.length ? right : sheetCorrect(correctCell, options);
      if (!byText.length) {
        skipped.push({ row: line, why: 'answer' });
        continue;
      }
      q = { prompt, options, right: byText };
    }
    q.explanation = cell(cols.explanation);
    q.topic = cell(cols.topic).replace(/^#/, '').slice(0, 40);
    if (questions.length >= SHEET_QUESTIONS_MAX) {
      extra += 1;
      continue;
    }
    questions.push(q);
  }
  if (!questions.length)
    throw new Error(
      'No questions could be read. Each row needs a question, at least 2 options and a right answer in the Correct column.'
    );
  const seconds = times.length
    ? times.sort((a, b) => times.filter(t => t === b).length - times.filter(t => t === a).length)[0]
    : 20;
  let md = `---\ntitle: ${oneLine(title).replace(/^[-#\s]+/, '') || 'Imported quiz'}\nseconds_per_question: ${seconds}\nshuffle_questions: false\n---\n`;
  for (const q of questions) {
    md += `\n## ${q.prompt}\n`;
    if (q.special) md += [`> Type: ${q.special}`, ...q.body].join('\n');
    else if (q.typed) md += q.accepted.map(answer => `= ${answer.replace(/\|/g, '/')}`).join('\n');
    else md += q.options.map((option, index) => `- [${q.right.includes(index) ? 'x' : ' '}] ${option}`).join('\n');
    if (q.topic) md += `\n> Topic: ${q.topic}`;
    if (q.explanation) md += `\n> Explanation: ${q.explanation}`;
    md += '\n';
  }
  return { markdown: md, count: questions.length, skipped, extra };
}

async function sheetFileToQuiz(file) {
  if (file.size > SHEET_FILE_MAX)
    throw new Error('This file is larger than 10 MB. Keep only the questions in the sheet.');
  if (/\.xls$/i.test(file.name))
    throw new Error(
      'This is an old .xls file. In Excel use File > Save As > Excel Workbook (.xlsx), then import that.'
    );
  const title = file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
  const rows =
    /\.csv$/i.test(file.name) || file.type === 'text/csv'
      ? readCsvRows(await file.text())
      : await readXlsxRows(await file.arrayBuffer());
  return sheetToQuiz(rows, title);
}

// --- writing ---
const xmlEscape = text =>
  String(text)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const cellRef = (col, row) => {
  let name = '';
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return `${name}${row + 1}`;
};

// rows: arrays of cells; numbers stay numbers, everything else is text. The first row is bold and frozen.
function xlsxBlob(rows, sheetName = 'Sheet1') {
  const widths = [];
  const body = rows
    .map(
      (row, r) =>
        `<row r="${r + 1}">${row
          .map((value, c) => {
            if (value === '' || value == null) return '';
            const text = String(value);
            widths[c] = Math.max(widths[c] || 8, Math.min(60, text.length + 2));
            const style = r === 0 ? ' s="1"' : '';
            if (typeof value === 'number' && Number.isFinite(value))
              return `<c r="${cellRef(c, r)}"${style}><v>${value}</v></c>`;
            return `<c r="${cellRef(c, r)}" t="inlineStr"${style}><is><t xml:space="preserve">${xmlEscape(text)}</t></is></c>`;
          })
          .join('')}</row>`
    )
    .join('');
  const colsXml = widths.length
    ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w || 8}" customWidth="1"/>`).join('')}</cols>`
    : '';
  const name = xmlEscape(
    String(sheetName)
      .replace(/[\\/?*[\]:]/g, ' ')
      .slice(0, 31) || 'Sheet1'
  );
  return zipStored([
    {
      name: '[Content_Types].xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    },
    {
      name: '_rels/.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    },
    {
      name: 'xl/workbook.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    },
    {
      name: 'xl/styles.xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${colsXml}<sheetData>${body}</sheetData></worksheet>`,
    },
  ]);
}

function sheetDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}
// Rows as downloadCSV takes them; numbers that arrive as text ("18", "75%") stay as the reader saw them.
const downloadXLSX = (filename, rows, sheetName) =>
  sheetDownload(
    xlsxBlob(
      rows.map(row =>
        row.map(v =>
          typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && v.length < 15 && !/^0\d/.test(v) ? Number(v) : v
        )
      ),
      sheetName
    ),
    filename
  );

// SkimQuiz's own layout: what the import reads back without guessing.
// The other question types go in the same columns, with a Type column so the sheet reads back the same:
// order = items in the right order; match = "left = right"; groups = "item = group" with the groups in Correct;
// several blanks = one option column per gap. Tap-on-the-picture questions need the picture, so they stay out.
const SHEET_TYPE_NAMES = {
  poll: 'Poll',
  open: 'Open',
  cloud: 'Word cloud',
  order: 'Order',
  match: 'Match',
  groups: 'Groups',
  blanks: 'Several blanks',
};
function sheetSpecialCells(q) {
  if (q.kind === 'match') return { options: q.lefts.map((l, i) => `${l} = ${q.rights[i]}`), correct: '' };
  if (q.kind === 'groups')
    return { options: q.options.map((o, i) => `${o} = ${q.groups[q.groupOf[i]]}`), correct: q.groups.join(' | ') };
  if (q.kind === 'blanks') return { options: q.blanks.map(list => list.join(' | ')), correct: '' };
  if (q.kind === 'open') return { options: [], correct: (q.accepted || [])[0] || '' };
  if (q.kind === 'cloud') return { options: [], correct: '' };
  return { options: q.options, correct: '' };
}
function quizToSheetRows(quiz) {
  const list = quiz.questions.filter(q => q.kind !== 'hotspot');
  const cellsOf = q =>
    isSpecial(q)
      ? sheetSpecialCells(q)
      : isText(q)
        ? { options: [], correct: (q.accepted || []).join(' | ') }
        : {
            options: q.options,
            correct: correctOf(q)
              .map(i => sheetLetter(i))
              .join(', '),
          };
  const width = Math.min(12, Math.max(4, ...list.map(q => cellsOf(q).options.length)));
  const typed = list.some(isSpecial);
  const head = [
    'Question',
    ...Array.from({ length: width }, (_, i) => `Option ${sheetLetter(i)}`),
    'Correct',
    'Explanation',
    'Topic',
    'Time (seconds)',
    ...(typed ? ['Type'] : []),
  ];
  const rows = list.map((q, index) => {
    const { options, correct } = cellsOf(q);
    return [
      q.prompt,
      ...Array.from({ length: width }, (_, i) => options[i] || ''),
      correct,
      q.explanation || '',
      q.topic || '',
      index === 0 ? quiz.secondsPerQuestion : '',
      ...(typed ? [isSpecial(q) ? SHEET_TYPE_NAMES[q.kind] : isText(q) ? 'Type answer' : 'Multiple choice'] : []),
    ];
  });
  return [head, ...rows];
}
function downloadQuizTemplate() {
  downloadXLSX(
    'skimquiz-template.xlsx',
    [
      ['Question', 'Option A', 'Option B', 'Option C', 'Option D', 'Correct', 'Explanation', 'Topic', 'Time (seconds)'],
      [
        'What is the capital of Kazakhstan?',
        'Almaty',
        'Astana',
        'Shymkent',
        'Karaganda',
        'B',
        'Astana has been the capital since 1997.',
        'Geography',
        20,
      ],
      ['Which of these are even numbers?', '2', '3', '4', '5', 'A, C', 'Even numbers divide by 2.', 'Maths', ''],
      [
        'Type the chemical symbol for water',
        '',
        '',
        '',
        '',
        'H2O | water',
        'Leave the options empty for a typed answer; separate accepted answers with |',
        'Science',
        '',
      ],
    ],
    'Quiz'
  );
  toast('Excel template downloaded. Fill in one question per row, then import it.', 'success');
}
