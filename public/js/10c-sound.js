/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';
/* Optional sound effects: tiny Web Audio synth with 3 profiles (minimal, chiptune, lofi), zero audio files.
   Loaded only when Settings -> Sound effects is not Off (sqSound in 01-core.js). */
let sqAudio = null;
function sqCtx() {
  if (!sqAudio) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    sqAudio = new AC();
  }
  if (sqAudio.state === 'suspended') sqAudio.resume().catch(() => {});
  return sqAudio;
}
function sqTone(ctx, freq, start, dur, type = 'sine', vol = 0.12, slideTo = 0) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, start + dur);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.001, vol), start + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  osc.connect(gain).connect(ctx.destination);
  osc.start(start);
  osc.stop(start + dur + 0.02);
}
const SQ_PROFILES = {
  minimal: {
    tick: (c, t, v) => sqTone(c, 880, t, 0.05, 'sine', 0.06 * v),
    ok: (c, t, v) => {
      sqTone(c, 660, t, 0.09, 'triangle', 0.14 * v);
      sqTone(c, 990, t + 0.07, 0.14, 'triangle', 0.14 * v);
    },
    bad: (c, t, v) => sqTone(c, 190, t, 0.22, 'triangle', 0.11 * v, 110),
    streak: (c, t, v) =>
      [523, 659, 784, 1047].forEach((f, i) => sqTone(c, f, t + i * 0.055, 0.11, 'triangle', 0.13 * v)),
    powerup: (c, t, v) => sqTone(c, 440, t, 0.14, 'triangle', 0.1 * v, 1100),
    finish: (c, t, v) =>
      [523, 659, 784, 1047].forEach((f, i) => sqTone(c, f, t + i * 0.1, i === 3 ? 0.42 : 0.13, 'triangle', 0.14 * v)),
  },
  chiptune: {
    tick: (c, t, v) => sqTone(c, 1047, t, 0.045, 'square', 0.05 * v),
    ok: (c, t, v) => {
      sqTone(c, 587, t, 0.07, 'square', 0.08 * v);
      sqTone(c, 880, t + 0.06, 0.07, 'square', 0.08 * v);
      sqTone(c, 1175, t + 0.12, 0.13, 'square', 0.08 * v);
    },
    bad: (c, t, v) => {
      sqTone(c, 220, t, 0.1, 'sawtooth', 0.09 * v);
      sqTone(c, 155, t + 0.1, 0.2, 'sawtooth', 0.09 * v, 98);
    },
    streak: (c, t, v) =>
      [523, 659, 784, 1047, 1319].forEach((f, i) => sqTone(c, f, t + i * 0.045, 0.09, 'square', 0.08 * v)),
    powerup: (c, t, v) => sqTone(c, 330, t, 0.18, 'square', 0.08 * v, 1320),
    finish: (c, t, v) =>
      [523, 659, 784, 659, 784, 1047].forEach((f, i) =>
        sqTone(c, f, t + i * 0.09, i === 5 ? 0.45 : 0.1, 'square', 0.08 * v)
      ),
  },
  lofi: {
    tick: (c, t, v) => sqTone(c, 440, t, 0.06, 'sine', 0.045 * v),
    ok: (c, t, v) => {
      sqTone(c, 392, t, 0.16, 'sine', 0.13 * v);
      sqTone(c, 494, t + 0.07, 0.2, 'sine', 0.12 * v);
      sqTone(c, 587, t + 0.14, 0.24, 'sine', 0.11 * v);
    },
    bad: (c, t, v) => sqTone(c, 220, t, 0.26, 'sine', 0.1 * v, 165),
    streak: (c, t, v) => [392, 494, 587, 740].forEach((f, i) => sqTone(c, f, t + i * 0.07, 0.22, 'sine', 0.12 * v)),
    powerup: (c, t, v) => {
      sqTone(c, 330, t, 0.16, 'sine', 0.11 * v, 660);
      sqTone(c, 495, t + 0.05, 0.16, 'sine', 0.09 * v, 990);
    },
    finish: (c, t, v) =>
      [392, 494, 587, 740, 784].forEach((f, i) => sqTone(c, f, t + i * 0.12, i === 4 ? 0.55 : 0.2, 'sine', 0.12 * v)),
  },
};
function playSound(kind, profile = 'minimal', vol = 0.7) {
  const bank = SQ_PROFILES[profile] || SQ_PROFILES.minimal;
  const fn = bank[kind];
  const ctx = fn && sqCtx();
  if (ctx) fn(ctx, ctx.currentTime + 0.01, Math.max(0.1, Math.min(1, Number(vol) || 0.7)));
}
