/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';
/* Tiny QR code encoder: byte mode, error correction M, versions 1-10 (up to 213 bytes).
   window.sqQr(text) returns an SVG string, or '' if the text is too long. Loaded only when a host opens a room. */
(() => {
  // [EC codewords per block, [[blocks, data codewords per block], ...]] for versions 1..10 at level M
  const SPEC = [
    null,
    [10, [[1, 16]]],
    [16, [[1, 28]]],
    [26, [[1, 44]]],
    [18, [[2, 32]]],
    [24, [[2, 43]]],
    [16, [[4, 27]]],
    [18, [[4, 31]]],
    [
      22,
      [
        [2, 38],
        [2, 39],
      ],
    ],
    [
      22,
      [
        [3, 36],
        [2, 37],
      ],
    ],
    [
      26,
      [
        [4, 43],
        [1, 44],
      ],
    ],
  ];
  const ALIGN = [
    null,
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
  ];
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i += 1) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 256) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
  const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

  function rsRemainder(data, degree) {
    let gen = [1];
    for (let i = 0; i < degree; i += 1) {
      const next = new Array(gen.length + 1).fill(0);
      for (let j = 0; j < gen.length; j += 1) {
        next[j] ^= gen[j];
        next[j + 1] ^= mul(gen[j], EXP[i]);
      }
      gen = next;
    }
    const rem = new Array(degree).fill(0);
    for (const byte of data) {
      const factor = byte ^ rem.shift();
      rem.push(0);
      if (factor) for (let i = 0; i < degree; i += 1) rem[i] ^= mul(gen[i + 1], factor);
    }
    return rem;
  }

  const dataTotal = v => SPEC[v][1].reduce((sum, [count, len]) => sum + count * len, 0);

  function codewords(bytes, v) {
    const total = dataTotal(v) * 8;
    const bits = [];
    const put = (value, length) => {
      for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
    };
    put(4, 4);
    put(bytes.length, v < 10 ? 8 : 16);
    for (const byte of bytes) put(byte, 8);
    put(0, Math.min(4, total - bits.length));
    while (bits.length % 8) bits.push(0);
    for (let pad = 0xec; bits.length < total; pad ^= 0xfd) put(pad, 8);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    const blocks = [];
    let offset = 0;
    for (const [count, len] of SPEC[v][1]) {
      for (let i = 0; i < count; i += 1) {
        blocks.push(data.slice(offset, offset + len));
        offset += len;
      }
    }
    const ecs = blocks.map(block => rsRemainder(block, SPEC[v][0]));
    const out = [];
    const longest = Math.max(...blocks.map(block => block.length));
    for (let i = 0; i < longest; i += 1) for (const block of blocks) if (i < block.length) out.push(block[i]);
    for (let i = 0; i < SPEC[v][0]; i += 1) for (const ec of ecs) out.push(ec[i]);
    return out;
  }

  function build(text, forcedMask) {
    const bytes = new TextEncoder().encode(text);
    let v = 1;
    while (v <= 10 && bytes.length > dataTotal(v) - (v < 10 ? 2 : 3)) v += 1;
    if (v > 10) return null;
    const size = 17 + 4 * v;
    const mod = Array.from({ length: size }, () => new Uint8Array(size));
    const fn = Array.from({ length: size }, () => new Uint8Array(size));
    const setFn = (x, y, dark) => {
      mod[y][x] = dark ? 1 : 0;
      fn[y][x] = 1;
    };
    const inside = (x, y) => x >= 0 && y >= 0 && x < size && y < size;

    for (let i = 0; i < size; i += 1) {
      setFn(6, i, i % 2 === 0);
      setFn(i, 6, i % 2 === 0);
    }
    for (const [cx, cy] of [
      [3, 3],
      [size - 4, 3],
      [3, size - 4],
    ]) {
      for (let dy = -4; dy <= 4; dy += 1)
        for (let dx = -4; dx <= 4; dx += 1) {
          if (inside(cx + dx, cy + dy))
            setFn(
              cx + dx,
              cy + dy,
              Math.max(Math.abs(dx), Math.abs(dy)) !== 2 && Math.max(Math.abs(dx), Math.abs(dy)) !== 4
            );
        }
    }
    const centers = ALIGN[v];
    for (let i = 0; i < centers.length; i += 1)
      for (let j = 0; j < centers.length; j += 1) {
        if ((i === 0 && j === 0) || (i === 0 && j === centers.length - 1) || (i === centers.length - 1 && j === 0))
          continue;
        for (let dy = -2; dy <= 2; dy += 1)
          for (let dx = -2; dx <= 2; dx += 1)
            setFn(centers[i] + dx, centers[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    const formatBits = mask => {
      let rem = mask; // error correction level M has indicator 0
      for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      return ((mask << 10) | rem) ^ 0x5412;
    };
    const drawFormat = mask => {
      const bits = formatBits(mask);
      const bit = i => ((bits >>> i) & 1) !== 0;
      for (let i = 0; i <= 5; i += 1) setFn(8, i, bit(i));
      setFn(8, 7, bit(6));
      setFn(8, 8, bit(7));
      setFn(7, 8, bit(8));
      for (let i = 9; i < 15; i += 1) setFn(14 - i, 8, bit(i));
      for (let i = 0; i < 8; i += 1) setFn(size - 1 - i, 8, bit(i));
      for (let i = 8; i < 15; i += 1) setFn(8, size - 15 + i, bit(i));
      setFn(8, size - 8, true);
    };
    drawFormat(0);
    if (v >= 7) {
      let rem = v;
      for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const bits = (v << 12) | rem;
      for (let i = 0; i < 18; i += 1) {
        const dark = ((bits >>> i) & 1) !== 0;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFn(a, b, dark);
        setFn(b, a, dark);
      }
    }

    const data = codewords(bytes, v);
    let index = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert += 1)
        for (let j = 0; j < 2; j += 1) {
          const x = right - j;
          const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
          if (!fn[y][x] && index < data.length * 8) {
            mod[y][x] = (data[index >>> 3] >>> (7 - (index & 7))) & 1;
            index += 1;
          }
        }
    }

    const masks = [
      (x, y) => (x + y) % 2 === 0,
      (x, y) => y % 2 === 0,
      x => x % 3 === 0,
      (x, y) => (x + y) % 3 === 0,
      (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
      (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
      (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
      (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
    ];
    const applyMask = mask => {
      for (let y = 0; y < size; y += 1)
        for (let x = 0; x < size; x += 1) if (!fn[y][x] && masks[mask](x, y)) mod[y][x] ^= 1;
    };
    const penalty = () => {
      let score = 0;
      for (let pass = 0; pass < 2; pass += 1) {
        const at = (a, b) => (pass ? mod[b][a] : mod[a][b]);
        for (let a = 0; a < size; a += 1) {
          let run = 1;
          for (let b = 1; b <= size; b += 1) {
            if (b < size && at(a, b) === at(a, b - 1)) run += 1;
            else {
              if (run >= 5) score += run - 2;
              run = 1;
            }
          }
          for (let b = 0; b + 10 < size; b += 1) {
            const w = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(k => at(a, b + k));
            const s = w.join('');
            if (s === '10111010000' || s === '00001011101') score += 40;
          }
        }
      }
      for (let y = 0; y < size - 1; y += 1)
        for (let x = 0; x < size - 1; x += 1) {
          const c = mod[y][x];
          if (c === mod[y][x + 1] && c === mod[y + 1][x] && c === mod[y + 1][x + 1]) score += 3;
        }
      let dark = 0;
      for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) dark += mod[y][x];
      return score + Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
    };
    let best = 0;
    if (forcedMask === undefined) {
      let bestScore = Infinity;
      for (let m = 0; m < 8; m += 1) {
        applyMask(m);
        drawFormat(m);
        const score = penalty();
        if (score < bestScore) {
          bestScore = score;
          best = m;
        }
        applyMask(m);
      }
    } else best = forcedMask;
    applyMask(best);
    drawFormat(best);
    return mod;
  }

  function svg(text) {
    const mod = build(text);
    if (!mod) return '';
    const size = mod.length;
    const dim = size + 8;
    let path = '';
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size;) {
        if (!mod[y][x]) {
          x += 1;
          continue;
        }
        const start = x;
        while (x < size && mod[y][x]) x += 1;
        path += `M${start + 4} ${y + 4}h${x - start}v1h-${x - start}z`;
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges"><rect width="${dim}" height="${dim}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
  }
  svg.matrix = build;
  window.sqQr = svg;
})();
