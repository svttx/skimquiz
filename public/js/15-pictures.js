/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
/* Built-in picture library: simple drawings made on this device (no downloads, works offline).
   Some pictures have settings (a clock's time, a fraction, a number line's range). "Letters" puts A, B, C… on the parts of a
   diagram, so a question can ask "Which letter shows the root?" or use it with "Tap on the picture".
   The drawing is an SVG turned into a PNG, so it is stored, shared and printed like any other picture. */

const PIC_W = 800;
const PIC_H = 600;
const PIC_INK = '#1d1d1f';
const PIC_COLORS = ['#2f6fde', '#e0533d', '#2e9e5b', '#f2b233', '#8a55d6', '#1aa3b8', '#e66aa1', '#8c6b4f'];
const picEsc = text =>
  String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const picText = (x, y, text, size = 28, extra = '') =>
  `<text x="${x}" y="${y}" font-size="${size}" text-anchor="middle" dominant-baseline="middle" font-family="Arial, Helvetica, sans-serif" fill="${PIC_INK}" ${extra}>${picEsc(text)}</text>`;
// A lettered marker (white circle with a letter) for "which letter shows…" questions.
const picTag = (x, y, letter) =>
  `<g><circle cx="${x}" cy="${y}" r="24" fill="#fff" stroke="${PIC_INK}" stroke-width="3"/>${picText(x, y + 1, letter, 26, 'font-weight="700"')}</g>`;
const picLetters = (points, on) => (on ? points.map(([x, y], i) => picTag(x, y, 'ABCDEFGH'[i])).join('') : '');
const picPoly = points => points.map(p => p.map(v => v.toFixed(1)).join(',')).join(' ');
const regular = (cx, cy, r, n, turn = -Math.PI / 2) =>
  Array.from({ length: n }, (_, i) => [
    cx + r * Math.cos(turn + (2 * Math.PI * i) / n),
    cy + r * Math.sin(turn + (2 * Math.PI * i) / n),
  ]);
const picClamp = (v, lo, hi, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d;
};
const arrowHead = `<defs><marker id="ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="${PIC_INK}"/></marker></defs>`;

/* ---------- Pictures ---------- */
// Each: { id, group, name, opts: [{ k, label, type: 'number'|'text'|'select'|'check', ... }], draw(o) -> SVG body }
const PICTURES = [
  {
    id: 'clock',
    group: 'Maths',
    name: 'Clock',
    opts: [
      { k: 'time', label: 'Time', type: 'text', value: '3:30' },
      { k: 'nums', label: 'Numbers', type: 'check', value: true },
    ],
    draw(o) {
      const [h, m] = String(o.time).split(/[:.]/).map(Number);
      const hh = Number.isFinite(h) ? h % 12 : 3;
      const mm = Number.isFinite(m) ? picClamp(m, 0, 59, 0) : 0;
      const cx = 400;
      const cy = 300;
      const r = 250;
      let s = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#fff" stroke="${PIC_INK}" stroke-width="10"/>`;
      for (let i = 0; i < 60; i += 1) {
        const a = (Math.PI * 2 * i) / 60;
        const inner = i % 5 ? r - 18 : r - 34;
        s += `<line x1="${cx + inner * Math.sin(a)}" y1="${cy - inner * Math.cos(a)}" x2="${cx + (r - 8) * Math.sin(a)}" y2="${cy - (r - 8) * Math.cos(a)}" stroke="${PIC_INK}" stroke-width="${i % 5 ? 3 : 7}"/>`;
      }
      if (o.nums)
        for (let n = 1; n <= 12; n += 1) {
          const a = (Math.PI * 2 * n) / 12;
          s += picText(cx + (r - 72) * Math.sin(a), cy - (r - 72) * Math.cos(a), n, 42, 'font-weight="700"');
        }
      const ha = (Math.PI * 2 * (hh + mm / 60)) / 12;
      const ma = (Math.PI * 2 * mm) / 60;
      s += `<line x1="${cx}" y1="${cy}" x2="${cx + 140 * Math.sin(ha)}" y2="${cy - 140 * Math.cos(ha)}" stroke="${PIC_INK}" stroke-width="16" stroke-linecap="round"/>`;
      s += `<line x1="${cx}" y1="${cy}" x2="${cx + 210 * Math.sin(ma)}" y2="${cy - 210 * Math.cos(ma)}" stroke="${PIC_COLORS[1]}" stroke-width="9" stroke-linecap="round"/>`;
      return `${s}<circle cx="${cx}" cy="${cy}" r="14" fill="${PIC_INK}"/>`;
    },
  },
  {
    id: 'fraction-circle',
    group: 'Maths',
    name: 'Fraction (circle)',
    opts: [
      { k: 'parts', label: 'Parts', type: 'number', value: 8, min: 1, max: 24 },
      { k: 'shaded', label: 'Shaded', type: 'number', value: 3, min: 0, max: 24 },
    ],
    draw(o) {
      const n = picClamp(o.parts, 1, 24, 8);
      const k = picClamp(o.shaded, 0, n, 3);
      const cx = 400;
      const cy = 300;
      const r = 250;
      if (n === 1)
        return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${k ? PIC_COLORS[0] : '#fff'}" stroke="${PIC_INK}" stroke-width="6"/>`;
      let s = '';
      for (let i = 0; i < n; i += 1) {
        const a1 = -Math.PI / 2 + (2 * Math.PI * i) / n;
        const a2 = a1 + (2 * Math.PI) / n;
        s += `<path d="M${cx} ${cy}L${cx + r * Math.cos(a1)} ${cy + r * Math.sin(a1)}A${r} ${r} 0 ${n === 2 ? 0 : 0} 1 ${cx + r * Math.cos(a2)} ${cy + r * Math.sin(a2)}Z" fill="${i < k ? PIC_COLORS[0] : '#fff'}" stroke="${PIC_INK}" stroke-width="5" stroke-linejoin="round"/>`;
      }
      return s;
    },
  },
  {
    id: 'fraction-bar',
    group: 'Maths',
    name: 'Fraction (bar)',
    opts: [
      { k: 'parts', label: 'Parts', type: 'number', value: 5, min: 1, max: 20 },
      { k: 'shaded', label: 'Shaded', type: 'number', value: 2, min: 0, max: 20 },
    ],
    draw(o) {
      const n = picClamp(o.parts, 1, 20, 5);
      const k = picClamp(o.shaded, 0, n, 2);
      const w = 680 / n;
      return Array.from(
        { length: n },
        (_, i) =>
          `<rect x="${60 + i * w}" y="220" width="${w}" height="160" fill="${i < k ? PIC_COLORS[2] : '#fff'}" stroke="${PIC_INK}" stroke-width="5"/>`
      ).join('');
    },
  },
  {
    id: 'number-line',
    group: 'Maths',
    name: 'Number line',
    opts: [
      { k: 'from', label: 'From', type: 'number', value: 0, min: -1000, max: 1000 },
      { k: 'to', label: 'To', type: 'number', value: 10, min: -1000, max: 1000 },
      { k: 'step', label: 'Step', type: 'number', value: 1, min: 0.1, max: 500, step: 0.1 },
      { k: 'blank', label: 'Hide numbers (except ends)', type: 'check', value: false },
      { k: 'mark', label: 'Arrow at', type: 'text', value: '' },
    ],
    draw(o) {
      let a = Number(o.from);
      let b = Number(o.to);
      let st = Math.abs(Number(o.step)) || 1;
      if (!Number.isFinite(a)) a = 0;
      if (!Number.isFinite(b) || b === a) b = a + 10;
      if (b < a) [a, b] = [b, a];
      while ((b - a) / st > 40) st *= 2;
      const x = v => 60 + ((v - a) / (b - a)) * 680;
      let s = `${arrowHead}<line x1="30" y1="300" x2="770" y2="300" stroke="${PIC_INK}" stroke-width="5" marker-start="url(#ah)" marker-end="url(#ah)"/>`;
      const count = Math.round((b - a) / st);
      for (let i = 0; i <= count; i += 1) {
        const v = +(a + i * st).toFixed(6);
        s += `<line x1="${x(v)}" y1="282" x2="${x(v)}" y2="318" stroke="${PIC_INK}" stroke-width="4"/>`;
        if (!o.blank || i === 0 || i === count)
          s += picText(x(v), 352, String(v).replace('-', '−'), count > 20 ? 18 : 26);
      }
      const at = Number(String(o.mark).replace(',', '.'));
      if (String(o.mark).trim() && Number.isFinite(at) && at >= a && at <= b)
        s += `<path d="M${x(at)} 270l-16-34h32z" fill="${PIC_COLORS[1]}"/>`;
      return s;
    },
  },
  {
    id: 'grid',
    group: 'Maths',
    name: 'Coordinate grid',
    opts: [
      { k: 'size', label: 'Up to', type: 'number', value: 5, min: 2, max: 10 },
      { k: 'points', label: 'Points (x,y; x,y)', type: 'text', value: '2,3; -3,1' },
      { k: 'names', label: 'Name the points A, B…', type: 'check', value: true },
    ],
    draw(o) {
      const n = picClamp(o.size, 2, 10, 5);
      const cell = 520 / (2 * n);
      const cx = 400;
      const cy = 300;
      let s = '';
      for (let i = -n; i <= n; i += 1) {
        s += `<line x1="${cx + i * cell}" y1="${cy - n * cell}" x2="${cx + i * cell}" y2="${cy + n * cell}" stroke="#c9ced6" stroke-width="2"/><line x1="${cx - n * cell}" y1="${cy + i * cell}" x2="${cx + n * cell}" y2="${cy + i * cell}" stroke="#c9ced6" stroke-width="2"/>`;
        if (i)
          s +=
            picText(cx + i * cell, cy + 20, String(i).replace('-', '−'), 16) +
            picText(cx - 18, cy - i * cell, String(i).replace('-', '−'), 16);
      }
      s += `${arrowHead}<line x1="${cx - n * cell - 20}" y1="${cy}" x2="${cx + n * cell + 24}" y2="${cy}" stroke="${PIC_INK}" stroke-width="4" marker-end="url(#ah)"/><line x1="${cx}" y1="${cy + n * cell + 20}" x2="${cx}" y2="${cy - n * cell - 24}" stroke="${PIC_INK}" stroke-width="4" marker-end="url(#ah)"/>`;
      s +=
        picText(cx + n * cell + 40, cy, 'x', 24, 'font-style="italic"') +
        picText(cx, cy - n * cell - 40, 'y', 24, 'font-style="italic"');
      String(o.points)
        .split(';')
        .map(p => p.split(',').map(v => Number(v.trim().replace('−', '-'))))
        .filter(p => p.length === 2 && p.every(Number.isFinite) && Math.abs(p[0]) <= n && Math.abs(p[1]) <= n)
        .slice(0, 8)
        .forEach(([px, py], i) => {
          s += `<circle cx="${cx + px * cell}" cy="${cy - py * cell}" r="9" fill="${PIC_COLORS[i % 8]}"/>`;
          if (o.names) s += picText(cx + px * cell + 20, cy - py * cell - 20, 'ABCDEFGH'[i], 24, 'font-weight="700"');
        });
      return s;
    },
  },
  {
    id: 'angle',
    group: 'Maths',
    name: 'Angle',
    opts: [
      { k: 'deg', label: 'Degrees', type: 'number', value: 60, min: 1, max: 359 },
      { k: 'show', label: 'Show the number', type: 'check', value: false },
    ],
    draw(o) {
      const d = picClamp(o.deg, 1, 359, 60);
      const a = (d * Math.PI) / 180;
      const cx = 300;
      const cy = 400;
      const L = 330;
      const large = d > 180 ? 1 : 0;
      let s = `<line x1="${cx}" y1="${cy}" x2="${cx + L}" y2="${cy}" stroke="${PIC_INK}" stroke-width="7" stroke-linecap="round"/><line x1="${cx}" y1="${cy}" x2="${cx + L * Math.cos(a)}" y2="${cy - L * Math.sin(a)}" stroke="${PIC_INK}" stroke-width="7" stroke-linecap="round"/>`;
      s +=
        d === 90
          ? `<path d="M${cx + 50} ${cy}V${cy - 50}H${cx}" fill="none" stroke="${PIC_COLORS[1]}" stroke-width="5"/>`
          : `<path d="M${cx + 70} ${cy}A70 70 0 ${large} 0 ${cx + 70 * Math.cos(a)} ${cy - 70 * Math.sin(a)}" fill="none" stroke="${PIC_COLORS[1]}" stroke-width="5"/>`;
      if (o.show)
        s += picText(cx + 120 * Math.cos(a / 2), cy - 120 * Math.sin(a / 2), `${d}°`, 34, 'font-weight="700"');
      return s;
    },
  },
  {
    id: 'shape2d',
    group: 'Maths',
    name: '2D shape',
    opts: [
      {
        k: 'shape',
        label: 'Shape',
        type: 'select',
        value: 'triangle',
        choices: [
          'triangle',
          'right triangle',
          'square',
          'rectangle',
          'circle',
          'pentagon',
          'hexagon',
          'octagon',
          'parallelogram',
          'trapezium',
          'rhombus',
        ],
      },
    ],
    draw(o) {
      const f = `fill="${PIC_COLORS[0]}" fill-opacity=".18" stroke="${PIC_INK}" stroke-width="7" stroke-linejoin="round"`;
      const shapes = {
        triangle: `<polygon points="400,90 640,480 160,480" ${f}/>`,
        'right triangle': `<polygon points="220,90 220,480 600,480" ${f}/><path d="M220 440h40v40" fill="none" stroke="${PIC_INK}" stroke-width="4"/>`,
        square: `<rect x="210" y="110" width="380" height="380" ${f}/>`,
        rectangle: `<rect x="120" y="170" width="560" height="260" ${f}/>`,
        circle: `<circle cx="400" cy="300" r="220" ${f}/>`,
        pentagon: `<polygon points="${picPoly(regular(400, 315, 230, 5))}" ${f}/>`,
        hexagon: `<polygon points="${picPoly(regular(400, 300, 230, 6, 0))}" ${f}/>`,
        octagon: `<polygon points="${picPoly(regular(400, 300, 230, 8, Math.PI / 8))}" ${f}/>`,
        parallelogram: `<polygon points="250,160 690,160 550,440 110,440" ${f}/>`,
        trapezium: `<polygon points="280,160 520,160 680,440 120,440" ${f}/>`,
        rhombus: `<polygon points="400,70 600,300 400,530 200,300" ${f}/>`,
      };
      return shapes[o.shape] || shapes.triangle;
    },
  },
  {
    id: 'shape3d',
    group: 'Maths',
    name: '3D shape',
    opts: [
      {
        k: 'shape',
        label: 'Shape',
        type: 'select',
        value: 'cube',
        choices: ['cube', 'cuboid', 'cylinder', 'cone', 'sphere', 'pyramid', 'triangular prism'],
      },
    ],
    draw(o) {
      const st = `stroke="${PIC_INK}" stroke-width="6" stroke-linejoin="round"`;
      const dash = `stroke="${PIC_INK}" stroke-width="4" stroke-dasharray="14 10" fill="none"`;
      const fill = (c, op = 0.25) => `fill="${c}" fill-opacity="${op}"`;
      const box = (x, y, w, h, d) =>
        `<polygon points="${x},${y} ${x + w},${y} ${x + w + d},${y - d} ${x + d},${y - d}" ${fill(PIC_COLORS[0], 0.15)} ${st}/><polygon points="${x + w},${y} ${x + w + d},${y - d} ${x + w + d},${y + h - d} ${x + w},${y + h}" ${fill(PIC_COLORS[0], 0.35)} ${st}/><rect x="${x}" y="${y}" width="${w}" height="${h}" ${fill(PIC_COLORS[0], 0.25)} ${st}/><path d="M${x} ${y + h}l${d} ${-d}h${w}M${x + d} ${y + h - d}V${y - d}" ${dash}/>`;
      const shapes = {
        cube: box(220, 200, 300, 300, 110),
        cuboid: box(140, 240, 420, 240, 110),
        cylinder: `<path d="M220 140v320a180 55 0 0 0 360 0V140" ${fill(PIC_COLORS[2])} ${st}/><ellipse cx="400" cy="140" rx="180" ry="55" ${fill(PIC_COLORS[2], 0.15)} ${st}/><path d="M220 460a180 55 0 0 1 360 0" ${dash}/>`,
        cone: `<path d="M400 70L220 470a180 55 0 0 0 360 0Z" ${fill(PIC_COLORS[3])} ${st}/><path d="M220 470a180 55 0 0 1 360 0" ${dash}/>`,
        sphere: `<circle cx="400" cy="300" r="220" ${fill(PIC_COLORS[4])} ${st}/><path d="M180 300a220 65 0 0 0 440 0" fill="none" ${st}/><path d="M180 300a220 65 0 0 1 440 0" ${dash}/>`,
        pyramid: `<polygon points="400,70 180,440 470,520" ${fill(PIC_COLORS[1], 0.25)} ${st}/><polygon points="400,70 470,520 640,400" ${fill(PIC_COLORS[1], 0.4)} ${st}/><path d="M180 440L350 330L640 400M400 70L350 330" ${dash}/>`,
        'triangular prism': `<polygon points="160,460 300,200 440,460" ${fill(PIC_COLORS[5], 0.3)} ${st}/><polygon points="300,200 600,140 740,400 440,460" ${fill(PIC_COLORS[5], 0.18)} ${st}/><path d="M160 460L460 400L740 400M460 400L600 140" ${dash}/>`,
      };
      return shapes[o.shape] || shapes.cube;
    },
  },
  {
    id: 'dice',
    group: 'Maths',
    name: 'Dice',
    opts: [{ k: 'n', label: 'Dots', type: 'number', value: 5, min: 1, max: 6 }],
    draw(o) {
      const n = picClamp(o.n, 1, 6, 5);
      const at = {
        1: [[0, 0]],
        2: [
          [-1, -1],
          [1, 1],
        ],
        3: [
          [-1, -1],
          [0, 0],
          [1, 1],
        ],
        4: [
          [-1, -1],
          [1, -1],
          [-1, 1],
          [1, 1],
        ],
        5: [
          [-1, -1],
          [1, -1],
          [0, 0],
          [-1, 1],
          [1, 1],
        ],
        6: [
          [-1, -1],
          [1, -1],
          [-1, 0],
          [1, 0],
          [-1, 1],
          [1, 1],
        ],
      }[n];
      return `<rect x="190" y="90" width="420" height="420" rx="60" fill="#fff" stroke="${PIC_INK}" stroke-width="10"/>${at.map(([x, y]) => `<circle cx="${400 + x * 120}" cy="${300 + y * 120}" r="38" fill="${PIC_INK}"/>`).join('')}`;
    },
  },
  {
    id: 'tally',
    group: 'Maths',
    name: 'Tally marks',
    opts: [{ k: 'n', label: 'Count', type: 'number', value: 13, min: 1, max: 40 }],
    draw(o) {
      const n = picClamp(o.n, 1, 40, 13);
      let s = '';
      const groups = Math.ceil(n / 5);
      const per = groups > 4 ? 2 : 1;
      const cols = Math.ceil(groups / per);
      for (let g = 0; g < groups; g += 1) {
        const gx = 80 + (g % cols) * (640 / cols);
        const gy = per === 1 ? 300 : 180 + Math.floor(g / cols) * 240;
        const count = Math.min(5, n - g * 5);
        for (let i = 0; i < Math.min(4, count); i += 1)
          s += `<line x1="${gx + i * 28}" y1="${gy - 80}" x2="${gx + i * 28}" y2="${gy + 80}" stroke="${PIC_INK}" stroke-width="8" stroke-linecap="round"/>`;
        if (count === 5)
          s += `<line x1="${gx - 20}" y1="${gy + 60}" x2="${gx + 104}" y2="${gy - 60}" stroke="${PIC_COLORS[1]}" stroke-width="8" stroke-linecap="round"/>`;
      }
      return s;
    },
  },
  {
    id: 'bars',
    group: 'Maths',
    name: 'Bar chart',
    opts: [
      { k: 'values', label: 'Values (3, 5, 2)', type: 'text', value: '3, 5, 2, 6' },
      { k: 'labels', label: 'Labels (A, B, C)', type: 'text', value: 'Mon, Tue, Wed, Thu' },
    ],
    draw(o) {
      const values = String(o.values)
        .split(/[,;\s]+/)
        .map(Number)
        .filter(v => Number.isFinite(v) && v >= 0)
        .slice(0, 10);
      if (!values.length) values.push(1);
      const labels = String(o.labels)
        .split(/[,;]/)
        .map(t => t.trim());
      const max = Math.max(...values, 1);
      const top = Math.ceil(max);
      const w = 620 / values.length;
      let s = `<line x1="120" y1="80" x2="120" y2="500" stroke="${PIC_INK}" stroke-width="4"/><line x1="120" y1="500" x2="760" y2="500" stroke="${PIC_INK}" stroke-width="4"/>`;
      const stepY = top <= 10 ? 1 : Math.ceil(top / 10);
      for (let v = 0; v <= top; v += stepY) {
        const y = 500 - (v / top) * 400;
        s += `<line x1="112" y1="${y}" x2="760" y2="${y}" stroke="#d8dce2" stroke-width="2"/>${picText(90, y, v, 20)}`;
      }
      values.forEach((v, i) => {
        const h = (v / top) * 400;
        s += `<rect x="${130 + i * w + w * 0.18}" y="${500 - h}" width="${w * 0.64}" height="${h}" rx="4" fill="${PIC_COLORS[i % 8]}"/>${labels[i] ? picText(130 + i * w + w / 2, 530, labels[i].slice(0, 12), 20) : ''}`;
      });
      return s;
    },
  },
  {
    id: 'base10',
    group: 'Maths',
    name: 'Base-ten blocks',
    opts: [{ k: 'n', label: 'Number', type: 'number', value: 243, min: 1, max: 999 }],
    draw(o) {
      const n = picClamp(o.n, 1, 999, 243);
      const h = Math.floor(n / 100);
      const t = Math.floor((n % 100) / 10);
      const u = n % 10;
      let s = '';
      let x = 40;
      const c = 14;
      for (let i = 0; i < h; i += 1) {
        for (let r = 0; r < 10; r += 1)
          for (let q = 0; q < 10; q += 1)
            s += `<rect x="${x + q * c}" y="${160 + r * c}" width="${c}" height="${c}" fill="${PIC_COLORS[0]}" fill-opacity=".35" stroke="${PIC_INK}" stroke-width="1.5"/>`;
        x += 10 * c + 18;
      }
      if (h) x += 14;
      for (let i = 0; i < t; i += 1) {
        for (let r = 0; r < 10; r += 1)
          s += `<rect x="${x}" y="${160 + r * c}" width="${c}" height="${c}" fill="${PIC_COLORS[2]}" fill-opacity=".4" stroke="${PIC_INK}" stroke-width="1.5"/>`;
        x += c + 10;
      }
      if (t) x += 14;
      for (let i = 0; i < u; i += 1)
        s += `<rect x="${x + (i % 3) * (c + 8)}" y="${160 + Math.floor(i / 3) * (c + 8)}" width="${c}" height="${c}" fill="${PIC_COLORS[3]}" fill-opacity=".6" stroke="${PIC_INK}" stroke-width="1.5"/>`;
      const width = x + (u ? 3 * (c + 8) : 0) - 40;
      const k = Math.min(2.6, 720 / Math.max(1, width)); // fill the picture whatever the number
      return `<g transform="translate(${(PIC_W - width * k) / 2} ${PIC_H / 2 - 230 * k}) scale(${k}) translate(-40 0)">${s}</g>`;
    },
  },
  {
    id: 'solar',
    group: 'Science',
    name: 'Solar system',
    opts: [{ k: 'letters', label: 'Letters instead of names', type: 'check', value: true }],
    draw(o) {
      const planets = [
        ['Mercury', 7, '#9a9a9a'],
        ['Venus', 12, '#e3b26b'],
        ['Earth', 13, '#3f7fd9'],
        ['Mars', 9, '#d0583a'],
        ['Jupiter', 34, '#d9a46f'],
        ['Saturn', 28, '#e8cf8f'],
        ['Uranus', 19, '#8fd3e0'],
        ['Neptune', 18, '#4062d6'],
      ];
      let s = '<rect width="800" height="600" fill="#0e1630"/><circle cx="-60" cy="300" r="170" fill="#ffc83d"/>';
      planets.forEach(([name, r, color], i) => {
        const x = 150 + i * 84;
        if (name === 'Saturn')
          s += `<ellipse cx="${x}" cy="300" rx="${r + 18}" ry="9" fill="none" stroke="#c7b07a" stroke-width="5"/>`;
        s += `<circle cx="${x}" cy="300" r="${r}" fill="${color}"/>`;
        s += o.letters
          ? `<circle cx="${x}" cy="390" r="22" fill="#fff"/>${picText(x, 391, 'ABCDEFGH'[i], 24, 'font-weight="700"')}`
          : picText(x, 380 + (i % 2) * 34, name, 19, 'fill="#fff"').replace(`fill="${PIC_INK}" `, '');
      });
      return s;
    },
  },
  {
    id: 'atom',
    group: 'Science',
    name: 'Atom (electron shells)',
    opts: [{ k: 'shells', label: 'Electrons per shell', type: 'text', value: '2, 8, 1' }],
    draw(o) {
      const shells = String(o.shells)
        .split(/[,;\s]+/)
        .map(Number)
        .filter(v => Number.isInteger(v) && v > 0 && v <= 32)
        .slice(0, 5);
      if (!shells.length) shells.push(2);
      let s = `<circle cx="400" cy="300" r="46" fill="${PIC_COLORS[1]}"/>`;
      shells.forEach((count, k) => {
        const r = 95 + k * 50;
        s += `<circle cx="400" cy="300" r="${r}" fill="none" stroke="${PIC_INK}" stroke-width="3"/>`;
        for (let i = 0; i < count; i += 1) {
          const a = (2 * Math.PI * i) / count - Math.PI / 2;
          s += `<circle cx="${400 + r * Math.cos(a)}" cy="${300 + r * Math.sin(a)}" r="11" fill="${PIC_COLORS[0]}"/>`;
        }
      });
      return s;
    },
  },
  {
    id: 'matter',
    group: 'Science',
    name: 'States of matter',
    opts: [
      {
        k: 'state',
        label: 'State',
        type: 'select',
        value: 'all three',
        choices: ['all three', 'solid', 'liquid', 'gas'],
      },
    ],
    draw(o) {
      const boxDraw = (x, kind) => {
        let s = `<rect x="${x}" y="150" width="220" height="300" fill="#fff" stroke="${PIC_INK}" stroke-width="6"/>`;
        if (kind === 'liquid')
          s += `<rect x="${x + 3}" y="270" width="214" height="177" fill="${PIC_COLORS[5]}" fill-opacity=".18"/>`;
        const dots =
          kind === 'solid'
            ? Array.from({ length: 25 }, (_, i) => [x + 42 + (i % 5) * 34, 290 + Math.floor(i / 5) * 34])
            : kind === 'liquid'
              ? [
                  [52, 300],
                  [92, 296],
                  [140, 305],
                  [182, 300],
                  [70, 338],
                  [118, 342],
                  [160, 335],
                  [48, 380],
                  [96, 384],
                  [142, 378],
                  [186, 386],
                  [72, 420],
                  [124, 424],
                  [170, 418],
                ].map(([a, b]) => [x + a, b])
              : [
                  [40, 190],
                  [150, 210],
                  [100, 280],
                  [190, 330],
                  [50, 360],
                  [130, 410],
                  [180, 250],
                ].map(([a, b]) => [x + a, b]);
        return (
          s +
          dots
            .map(
              ([a, b]) =>
                `<circle cx="${a}" cy="${b}" r="15" fill="${PIC_COLORS[0]}" stroke="${PIC_INK}" stroke-width="2"/>`
            )
            .join('')
        );
      };
      if (o.state === 'all three') return boxDraw(30, 'solid') + boxDraw(290, 'liquid') + boxDraw(550, 'gas');
      return boxDraw(290, o.state);
    },
  },
  {
    id: 'circuit',
    group: 'Science',
    name: 'Simple circuit',
    opts: [
      { k: 'closed', label: 'Switch closed', type: 'check', value: true },
      { k: 'letters', label: 'Letters', type: 'check', value: false },
    ],
    draw(o) {
      let s = `<path d="M150 150H650V450H150Z" fill="none" stroke="${PIC_INK}" stroke-width="7"/>`;
      s += `<rect x="290" y="128" width="80" height="44" fill="#fff"/><line x1="315" y1="120" x2="315" y2="180" stroke="${PIC_INK}" stroke-width="7"/><line x1="345" y1="135" x2="345" y2="165" stroke="${PIC_INK}" stroke-width="12"/>`;
      s += `<circle cx="650" cy="300" r="48" fill="${o.closed ? '#ffe27a' : '#fff'}" stroke="${PIC_INK}" stroke-width="7"/><path d="M616 266l68 68M684 266l-68 68" stroke="${PIC_INK}" stroke-width="6"/>`;
      s += `<rect x="330" y="430" width="140" height="40" fill="#fff"/><circle cx="340" cy="450" r="10" fill="${PIC_INK}"/><circle cx="460" cy="450" r="10" fill="${PIC_INK}"/>`;
      s += o.closed
        ? `<line x1="340" y1="450" x2="460" y2="450" stroke="${PIC_INK}" stroke-width="7"/>`
        : `<line x1="340" y1="450" x2="450" y2="392" stroke="${PIC_INK}" stroke-width="7" stroke-linecap="round"/>`;
      return (
        s +
        picLetters(
          [
            [330, 90],
            [740, 300],
            [400, 520],
          ],
          o.letters
        )
      );
    },
  },
  {
    id: 'magnet',
    group: 'Science',
    name: 'Bar magnet',
    opts: [{ k: 'poles', label: 'Show N and S', type: 'check', value: true }],
    draw(o) {
      return `<rect x="150" y="230" width="250" height="140" fill="${PIC_COLORS[1]}" stroke="${PIC_INK}" stroke-width="6"/><rect x="400" y="230" width="250" height="140" fill="${PIC_COLORS[0]}" stroke="${PIC_INK}" stroke-width="6"/>${o.poles ? picText(275, 302, 'N', 80, 'font-weight="700" fill="#fff"').replace(`fill="${PIC_INK}" `, '') + picText(525, 302, 'S', 80, 'font-weight="700" fill="#fff"').replace(`fill="${PIC_INK}" `, '') : ''}`;
    },
  },
  {
    id: 'thermometer',
    group: 'Science',
    name: 'Thermometer',
    opts: [{ k: 't', label: 'Temperature (°C)', type: 'number', value: 25, min: -30, max: 50 }],
    draw(o) {
      const t = picClamp(o.t, -30, 50, 25);
      const y = v => 470 - ((v + 30) / 80) * 380;
      let s = `<rect x="365" y="60" width="70" height="440" rx="35" fill="#fff" stroke="${PIC_INK}" stroke-width="6"/><circle cx="400" cy="510" r="56" fill="${PIC_COLORS[1]}" stroke="${PIC_INK}" stroke-width="6"/>`;
      s += `<rect x="385" y="${y(t)}" width="30" height="${510 - y(t)}" fill="${PIC_COLORS[1]}"/>`;
      for (let v = -30; v <= 50; v += 10)
        s += `<line x1="435" y1="${y(v)}" x2="470" y2="${y(v)}" stroke="${PIC_INK}" stroke-width="4"/>${picText(510, y(v), String(v).replace('-', '−'), 24)}`;
      for (let v = -25; v <= 45; v += 10)
        s += `<line x1="435" y1="${y(v)}" x2="455" y2="${y(v)}" stroke="${PIC_INK}" stroke-width="3"/>`;
      return s + picText(580, 60, '°C', 30, 'font-weight="700"');
    },
  },
  {
    id: 'water-cycle',
    group: 'Science',
    name: 'Water cycle',
    opts: [{ k: 'letters', label: 'Letters', type: 'check', value: true }],
    draw(o) {
      let s = `${arrowHead}<rect width="800" height="600" fill="#eaf4ff"/><path d="M0 470Q200 430 400 470T800 470V600H0Z" fill="${PIC_COLORS[0]}" fill-opacity=".7"/><path d="M480 470L640 250L800 420V470Z" fill="#7d9b6a"/>`;
      s += '<circle cx="110" cy="110" r="60" fill="#ffc83d"/>';
      s +=
        '<g fill="#fff" stroke="#9fb3c8" stroke-width="3"><ellipse cx="420" cy="120" rx="110" ry="50"/><ellipse cx="500" cy="100" rx="80" ry="45"/></g>';
      for (let i = 0; i < 6; i += 1)
        s += `<line x1="${560 + i * 22}" y1="170" x2="${548 + i * 22}" y2="210" stroke="${PIC_COLORS[0]}" stroke-width="5" stroke-linecap="round"/>`;
      s += `<path d="M230 440C210 330 250 230 320 170" fill="none" stroke="${PIC_INK}" stroke-width="5" stroke-dasharray="14 10" marker-end="url(#ah)"/>`;
      s += `<path d="M700 300C700 380 640 440 520 460" fill="none" stroke="${PIC_INK}" stroke-width="5" marker-end="url(#ah)"/>`;
      return (
        s +
        picLetters(
          [
            [200, 330],
            [420, 60],
            [640, 230],
            [620, 410],
          ],
          o.letters
        )
      );
    },
  },
  {
    id: 'plant',
    group: 'Science',
    name: 'Plant parts',
    opts: [{ k: 'letters', label: 'Letters', type: 'check', value: true }],
    draw(o) {
      let s = `<rect y="420" width="800" height="180" fill="#b88a5a"/><path d="M400 420V170" stroke="#3b8a3b" stroke-width="14"/>`;
      s +=
        '<path d="M400 330C330 290 280 300 250 330C300 360 350 360 400 330Z" fill="#4caf50"/><path d="M400 260C470 220 520 230 550 260C500 290 450 290 400 260Z" fill="#4caf50"/>';
      s +=
        regular(400, 130, 55, 8)
          .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="34" fill="#f06292"/>`)
          .join('') + '<circle cx="400" cy="130" r="34" fill="#ffca28"/>';
      s +=
        '<path d="M400 420C390 470 350 500 320 560M400 420C410 480 450 510 480 570M400 430V560M370 470C340 480 320 470 300 480M430 480C460 490 480 480 500 495" fill="none" stroke="#f3e5c8" stroke-width="7" stroke-linecap="round"/>';
      return (
        s +
        picLetters(
          [
            [500, 70],
            [600, 260],
            [470, 380],
            [560, 540],
          ],
          o.letters
        )
      );
    },
  },
  {
    id: 'food-chain',
    group: 'Science',
    name: 'Food chain',
    opts: [{ k: 'items', label: 'Steps (grass, rabbit, fox)', type: 'text', value: 'grass, rabbit, fox, eagle' }],
    draw(o) {
      const items = String(o.items)
        .split(/[,;]/)
        .map(t => t.trim())
        .filter(Boolean)
        .slice(0, 5);
      if (items.length < 2) items.push('?', '?');
      const w = 720 / items.length;
      let s = arrowHead;
      items.forEach((t, i) => {
        const x = 40 + i * w;
        s += `<rect x="${x + 6}" y="240" width="${w - 50}" height="120" rx="16" fill="${PIC_COLORS[(i + 2) % 8]}" fill-opacity=".2" stroke="${PIC_INK}" stroke-width="4"/>${picText(x + 6 + (w - 50) / 2, 300, t.slice(0, 14), items.length > 4 ? 20 : 26)}`;
        if (i < items.length - 1)
          s += `<line x1="${x + w - 40}" y1="300" x2="${x + w + 2}" y2="300" stroke="${PIC_INK}" stroke-width="5" marker-end="url(#ah)"/>`;
      });
      return s;
    },
  },
  {
    id: 'moon',
    group: 'Science',
    name: 'Moon phase',
    opts: [
      {
        k: 'phase',
        label: 'Phase',
        type: 'select',
        value: 'first quarter',
        choices: [
          'new moon',
          'waxing crescent',
          'first quarter',
          'waxing gibbous',
          'full moon',
          'waning gibbous',
          'last quarter',
          'waning crescent',
        ],
      },
    ],
    draw(o) {
      const phases = [
        'new moon',
        'waxing crescent',
        'first quarter',
        'waxing gibbous',
        'full moon',
        'waning gibbous',
        'last quarter',
        'waning crescent',
      ];
      const k = Math.max(0, phases.indexOf(o.phase));
      const r = 220;
      const cx = 400;
      const cy = 300;
      const lit = '#f4ecc2';
      const dark = '#2b2f3a';
      let s = `<rect width="800" height="600" fill="#0e1630"/><circle cx="${cx}" cy="${cy}" r="${r}" fill="${dark}"/>`;
      if (k === 4) return `${s}<circle cx="${cx}" cy="${cy}" r="${r}" fill="${lit}"/>`;
      if (k === 0) return s;
      const right = k < 4; // waxing: the right side is lit (northern hemisphere)
      const bulge = [0, 0.6, 0, -0.6, 0, -0.6, 0, 0.6][k] * r; // inner edge: positive = crescent, negative = gibbous
      const sweepOuter = right ? 1 : 0;
      s += `<path d="M${cx} ${cy - r}A${r} ${r} 0 0 ${sweepOuter} ${cx} ${cy + r}A${Math.abs(bulge) || 0.1} ${r} 0 0 ${bulge > 0 ? sweepOuter ^ 1 : sweepOuter} ${cx} ${cy - r}Z" fill="${lit}"/>`;
      return s;
    },
  },
  {
    id: 'compass',
    group: 'Geography',
    name: 'Compass rose',
    opts: [
      {
        k: 'labels',
        label: 'Labels',
        type: 'select',
        value: 'N, E, S, W',
        choices: ['N, E, S, W', 'only N', 'letters A–D', 'none'],
      },
    ],
    draw(o) {
      let s = `<circle cx="400" cy="300" r="250" fill="#fff" stroke="${PIC_INK}" stroke-width="4"/>`;
      s += `<polygon points="400,60 430,300 400,540 370,300" fill="${PIC_INK}"/><polygon points="160,300 400,270 640,300 400,330" fill="${PIC_INK}"/>`;
      s += `<polygon points="400,60 430,300 370,300" fill="${PIC_COLORS[1]}"/>`;
      s += [45, 135, 225, 315]
        .map(d => {
          const a = ((d - 90) * Math.PI) / 180;
          return `<line x1="400" y1="300" x2="${400 + 130 * Math.cos(a)}" y2="${300 + 130 * Math.sin(a)}" stroke="${PIC_INK}" stroke-width="3"/>`;
        })
        .join('');
      const spots = [
        [400, 30],
        [690, 300],
        [400, 575],
        [110, 300],
      ];
      const names = {
        'N, E, S, W': ['N', 'E', 'S', 'W'],
        'only N': ['N', '', '', ''],
        'letters A–D': ['A', 'B', 'C', 'D'],
        none: ['', '', '', ''],
      }[o.labels] || ['N', 'E', 'S', 'W'];
      spots.forEach(([x, y], i) => {
        if (names[i])
          s += o.labels === 'letters A–D' ? picTag(x, y, names[i]) : picText(x, y, names[i], 44, 'font-weight="700"');
      });
      return s;
    },
  },
  {
    id: 'weather',
    group: 'Geography',
    name: 'Weather',
    opts: [
      {
        k: 'kind',
        label: 'Weather',
        type: 'select',
        value: 'sunny',
        choices: ['sunny', 'cloudy', 'partly cloudy', 'rainy', 'snowy', 'stormy', 'windy'],
      },
    ],
    draw(o) {
      const sun = (x, y, r) =>
        `<circle cx="${x}" cy="${y}" r="${r}" fill="#ffc83d"/>${Array.from({ length: 8 }, (_, i) => {
          const a = (Math.PI * i) / 4;
          return `<line x1="${x + (r + 20) * Math.cos(a)}" y1="${y + (r + 20) * Math.sin(a)}" x2="${x + (r + 60) * Math.cos(a)}" y2="${y + (r + 60) * Math.sin(a)}" stroke="#ffb300" stroke-width="14" stroke-linecap="round"/>`;
        }).join('')}`;
      const snowflake = (x, y) =>
        [0, 60, 120]
          .map(d => {
            const a = (d * Math.PI) / 180;
            return `<line x1="${x - 20 * Math.cos(a)}" y1="${y - 20 * Math.sin(a)}" x2="${x + 20 * Math.cos(a)}" y2="${y + 20 * Math.sin(a)}" stroke="${PIC_COLORS[5]}" stroke-width="6" stroke-linecap="round"/>`;
          })
          .join('');
      const cloud = (x, y, k = 1, c = '#dfe6ee') =>
        `<g fill="${c}" stroke="#8a99aa" stroke-width="5"><ellipse cx="${x}" cy="${y}" rx="${170 * k}" ry="${80 * k}"/><circle cx="${x - 60 * k}" cy="${y - 50 * k}" r="${70 * k}"/><circle cx="${x + 50 * k}" cy="${y - 70 * k}" r="${90 * k}"/></g><ellipse cx="${x}" cy="${y + 10 * k}" rx="${165 * k}" ry="${70 * k}" fill="${c}"/>`;
      const drops = char =>
        Array.from({ length: 5 }, (_, i) =>
          char === 'rain'
            ? `<line x1="${280 + i * 60}" y1="400" x2="${262 + i * 60}" y2="470" stroke="${PIC_COLORS[0]}" stroke-width="10" stroke-linecap="round"/>`
            : snowflake(280 + i * 60, 440 + (i % 2) * 40)
        ).join('');
      const kinds = {
        sunny: sun(400, 300, 110),
        cloudy: cloud(400, 320, 1.2),
        'partly cloudy': sun(330, 230, 90) + cloud(450, 360, 1),
        rainy: cloud(400, 280) + drops('rain'),
        snowy: cloud(400, 280) + drops('snow'),
        stormy:
          cloud(400, 260, 1, '#9aa5b3') +
          '<polygon points="410,330 340,450 400,450 360,560 470,410 410,410 450,330" fill="#ffc83d" stroke="#b07d00" stroke-width="4"/>',
        windy: Array.from(
          { length: 3 },
          (_, i) =>
            `<path d="M140 ${200 + i * 100}H520a60 60 0 1 0-60-60" fill="none" stroke="#7d8da0" stroke-width="16" stroke-linecap="round"/>`
        ).join(''),
      };
      return kinds[o.kind] || kinds.sunny;
    },
  },
  {
    id: 'face',
    group: 'Everyday',
    name: 'Feelings',
    opts: [
      {
        k: 'kind',
        label: 'Feeling',
        type: 'select',
        value: 'happy',
        choices: ['happy', 'sad', 'angry', 'surprised', 'scared', 'tired'],
      },
    ],
    draw(o) {
      const k = o.kind;
      let s = `<circle cx="400" cy="300" r="230" fill="#ffd54f" stroke="${PIC_INK}" stroke-width="8"/>`;
      const eye = x =>
        k === 'tired'
          ? `<path d="M${x - 35} 250q35 20 70 0" fill="none" stroke="${PIC_INK}" stroke-width="10" stroke-linecap="round"/>`
          : `<circle cx="${x}" cy="250" r="${k === 'surprised' || k === 'scared' ? 30 : 22}" fill="${PIC_INK}"/>`;
      s += eye(320) + eye(480);
      if (k === 'angry')
        s += `<path d="M270 190l90 35M530 190l-90 35" stroke="${PIC_INK}" stroke-width="12" stroke-linecap="round"/>`;
      if (k === 'sad' || k === 'scared')
        s += `<path d="M280 200l70-20M520 200l-70-20" stroke="${PIC_INK}" stroke-width="10" stroke-linecap="round"/>`;
      const mouths = {
        happy: 'M290 360q110 110 220 0',
        sad: 'M300 430q100-80 200 0',
        angry: 'M310 420q90-40 180 0',
        tired: 'M340 400h120',
      };
      s +=
        k === 'surprised' || k === 'scared'
          ? `<ellipse cx="400" cy="400" rx="${k === 'scared' ? 70 : 50}" ry="${k === 'scared' ? 40 : 60}" fill="${PIC_INK}"/>`
          : `<path d="${mouths[k] || mouths.happy}" fill="none" stroke="${PIC_INK}" stroke-width="12" stroke-linecap="round"/>`;
      return s;
    },
  },
  {
    id: 'traffic',
    group: 'Everyday',
    name: 'Traffic light',
    opts: [{ k: 'on', label: 'Light', type: 'select', value: 'red', choices: ['red', 'yellow', 'green', 'none'] }],
    draw(o) {
      const lamp = (y, color, name) =>
        `<circle cx="400" cy="${y}" r="70" fill="${o.on === name ? color : '#4a4a4a'}" stroke="#111" stroke-width="5"/>`;
      return `<rect x="370" y="520" width="60" height="80" fill="#555"/><rect x="290" y="30" width="220" height="510" rx="40" fill="#222"/>${lamp(120, '#e53935', 'red')}${lamp(285, '#fdd835', 'yellow')}${lamp(450, '#43a047', 'green')}`;
    },
  },
  {
    id: 'arrow',
    group: 'Everyday',
    name: 'Direction arrow',
    opts: [
      {
        k: 'dir',
        label: 'Direction',
        type: 'select',
        value: 'to the right',
        choices: [
          'to the right',
          'to the left',
          'upward',
          'downward',
          'up and right',
          'down and left',
          'turn right',
          'turn left',
        ],
      },
    ],
    draw(o) {
      const turn = {
        'to the right': 0,
        'to the left': 180,
        upward: -90,
        downward: 90,
        'up and right': -45,
        'down and left': 135,
      }[o.dir];
      if (o.dir === 'turn right' || o.dir === 'turn left') {
        const m = o.dir === 'turn left' ? ' transform="translate(800 0) scale(-1 1)"' : '';
        return `<g${m}><path d="M300 520V320a80 80 0 0 1 80-80h170" fill="none" stroke="${PIC_COLORS[0]}" stroke-width="70" stroke-linejoin="round"/><polygon points="540,140 700,240 540,340" fill="${PIC_COLORS[0]}"/></g>`;
      }
      return `<g transform="rotate(${turn || 0} 400 300)"><rect x="140" y="260" width="360" height="80" fill="${PIC_COLORS[0]}"/><polygon points="480,150 680,300 480,450" fill="${PIC_COLORS[0]}"/></g>`;
    },
  },
];

/* ---------- Drawing to a PNG ---------- */
function pictureSVG(pic, values) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PIC_W} ${PIC_H}" width="${PIC_W}" height="${PIC_H}"><rect width="${PIC_W}" height="${PIC_H}" fill="#fff"/>${pic.draw(values)}</svg>`;
}
function pictureToPNG(svg) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = PIC_W;
      canvas.height = PIC_H;
      canvas.getContext('2d').drawImage(img, 0, 0, PIC_W, PIC_H);
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('Could not draw that picture.'));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}
const pictureDefaults = pic => Object.fromEntries((pic.opts || []).map(opt => [opt.k, opt.value]));

/* ---------- The library dialog ---------- */
function openPictureLibrary(onPick) {
  $('#picLibrary')?.remove();
  const box = document.createElement('div');
  box.id = 'picLibrary';
  box.className = 'print-dialog';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', 'Picture library');
  const groups = [...new Set(PICTURES.map(p => p.group))];
  const thumbs = groups
    .map(
      g =>
        `<h3>${escapeHTML(g)}</h3><div class="pic-grid">${PICTURES.filter(p => p.group === g)
          .map(
            p =>
              `<button type="button" class="pic-thumb" data-pic="${p.id}"><span class="pic-thumb-img" translate="no">${pictureSVG(p, pictureDefaults(p))}</span><span>${escapeHTML(p.name)}</span></button>`
          )
          .join('')}</div>`
    )
    .join('');
  box.innerHTML = `<div class="panel pic-card"><div class="pic-head"><h2>Picture library</h2><button class="icon-button" type="button" data-pic-close aria-label="Close">${ico('x')}</button></div><p class="muted small">Drawn on this device, free to use. Pick one, adjust it, then add it to the question.</p><div class="pic-body"><div class="pic-list">${thumbs}</div><div class="pic-edit" hidden></div></div></div>`;
  document.body.append(box);
  const edit = $('.pic-edit', box);
  let current = null;
  let values = {};
  const preview = () => {
    $('.pic-preview', edit).innerHTML = pictureSVG(current, values);
  };
  const show = id => {
    current = PICTURES.find(p => p.id === id);
    values = pictureDefaults(current);
    edit.hidden = false;
    $('.pic-list', box).hidden = true;
    edit.innerHTML = `<button class="small-button" type="button" data-pic-back>${ico('chev-left', 'ico-s')} All pictures</button><h3>${escapeHTML(current.name)}</h3><div class="pic-preview" translate="no"></div>
      <div class="pic-opts">${(current.opts || [])
        .map(opt => {
          if (opt.type === 'check')
            return `<label class="check"><input type="checkbox" data-opt="${opt.k}"${opt.value ? ' checked' : ''}> ${escapeHTML(opt.label)}</label>`;
          if (opt.type === 'select')
            return `<label class="field">${escapeHTML(opt.label)}<select data-opt="${opt.k}">${opt.choices.map(c => `<option value="${escapeHTML(c)}"${c === opt.value ? ' selected' : ''}>${escapeHTML(c)}</option>`).join('')}</select></label>`;
          return `<label class="field">${escapeHTML(opt.label)}<input data-opt="${opt.k}" type="${opt.type === 'number' ? 'number' : 'text'}" value="${escapeHTML(opt.value)}"${opt.min != null ? ` min="${opt.min}"` : ''}${opt.max != null ? ` max="${opt.max}"` : ''}${opt.step ? ` step="${opt.step}"` : ''} maxlength="80"></label>`;
        })
        .join('')}</div>
      <div class="actions"><button class="button button-primary" type="button" data-pic-use>Add to the question</button></div>`;
    preview();
    $('[data-pic-use]', edit).focus();
  };
  const close = () => {
    box.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = event => {
    if (event.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);
  box.addEventListener('input', event => {
    const input = event.target.closest('[data-opt]');
    if (!input || !current) return;
    values[input.dataset.opt] = input.type === 'checkbox' ? input.checked : input.value;
    preview();
  });
  box.addEventListener('click', async event => {
    if (event.target === box || event.target.closest('[data-pic-close]')) {
      close();
      return;
    }
    const thumb = event.target.closest('[data-pic]');
    if (thumb) {
      show(thumb.dataset.pic);
      return;
    }
    if (event.target.closest('[data-pic-back]')) {
      edit.hidden = true;
      $('.pic-list', box).hidden = false;
      return;
    }
    if (event.target.closest('[data-pic-use]') && current) {
      try {
        const data = await pictureToPNG(pictureSVG(current, values));
        close();
        onPick(data);
        toast('Picture added.', 'success');
      } catch (error) {
        toast(error.message, 'error');
      }
    }
  });
  $('[data-pic]', box)?.focus();
}
