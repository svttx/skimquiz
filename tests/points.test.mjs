import fs from 'node:fs';
import vm from 'node:vm';
const dir = new URL('../public/js/', import.meta.url).pathname;
const ctx = {
  console,
  localStorage: { getItem: () => null },
  $: () => null,
  $$: () => [],
  escapeHTML: s => String(s),
  document: {},
  window: {},
};
vm.createContext(ctx);
vm.runInContext(
  'const choiceList = (choice) => (Array.isArray(choice) ? choice : Number.isInteger(choice) ? [choice] : []);',
  ctx
);
for (const f of ['02-parser.js', '02d-kinds.js', '02c-game.js'])
  vm.runInContext(fs.readFileSync(dir + f, 'utf8'), ctx, { filename: f });
const t = (name, got, want) =>
  console.log(JSON.stringify(got) === JSON.stringify(want) ? 'PASS' : 'FAIL', name, JSON.stringify(got));
vm.runInContext(
  `
  var def = parseGame({});
  var neg = parseGame({ points_correct: 4, points_speed: 0, points_wrong: 1, points_blank: '0' });
  var part = parseGame({ points_correct: 10, points_speed: 0, partial_credit: true });
  var q3 = { options: ['a','b','c','d'], correctIndexes: [0,1,2], correctIndex: 0 };
  var R = {};
  R.default = scoreAnswer(def, newPlayState(def), { answered: true, ok: true, elapsed: 5000, duration: 10000 }).gained;
  R.defaultNoTimer = scoreAnswer(def, newPlayState(def), { answered: true, ok: true, elapsed: 0, duration: 0 }).gained;
  R.negRight = scoreAnswer(neg, newPlayState(neg), { answered: true, ok: true, elapsed: 1, duration: 10000 }).gained;
  R.negWrong = scoreAnswer(neg, newPlayState(neg), { answered: true, ok: false }).gained;
  R.negBlank = scoreAnswer(neg, newPlayState(neg), { answered: false, ok: false }).gained;
  R.floor = addPoints(0, -1);
  R.share2of3 = partialCredit(q3, [0,1]);
  R.share2of3plus1wrong = partialCredit(q3, [0,1,3]);
  R.partPts = scoreAnswer(part, newPlayState(part), { answered: true, ok: false, part: partialCredit(q3, [0,1]) }).gained;
  R.preset = pointsPreset(neg.pts);
  R.lines = gameLines(neg);
  R.rule = pointsRuleText(neg);
  R.plainKeepsPts = plainGame(neg).pts.wrong;
`,
  ctx
);
const R = ctx.R;
t('default 500 + half speed', R.default, 750);
t('default with no timer', R.defaultNoTimer, 500);
t('negative marking right ignores speed', R.negRight, 4);
t('negative marking wrong', R.negWrong, -1);
t('blank costs 0', R.negBlank, -0);
t('total never below 0', R.floor, 0);
t('partial 2 of 3', Math.round(R.share2of3 * 100), 67);
t('partial 2 right 1 wrong', Math.round(R.share2of3plus1wrong * 100), 33);
t('partial points of 10', R.partPts, 7);
t('preset detected', R.preset, 'negative');
t('frontmatter lines', R.lines, 'points_correct: 4\npoints_speed: 0\npoints_wrong: 1\n');
t('rule text', R.rule, '+4 right · −1 wrong');
t('hidden-answers mode keeps points', R.plainKeepsPts, 1);
