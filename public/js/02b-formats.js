/*! SkimQuiz | Copyright (C) 2026 svttx (https://github.com/svttx) | AGPL-3.0-only with an attribution term: keep the credit. See LICENSE and NOTICE. */
'use strict';

/* Other content formats. Every format is one .md file; the frontmatter key `type:` picks it
   (quiz is the default, so older files keep working):
     type: lesson      ## heading = one slide; lines under it are text, "- " bullets, one image, "> Notes:" (host only)
     type: passage     reading text first, then ## questions written exactly like a quiz
     type: flashcards  ## heading = front of a card; the lines under it = the back
   parseMarkdownQuiz (02-parser.js) calls the functions below, so every caller gets `type` on what it parses. */

const LESSON_MAX_SLIDES = 60;
const LESSON_SLIDE_CHARS = 2000; // keeps one sealed slide well under the hub's 12,000-character frame limit
const CARDS_MAX = 200;
const TICKETS_MAX = 200;
const PASSAGE_MAX_CHARS = 20000;

function contentType(value) {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase();
  const type = raw === 'flashcard' ? 'flashcards' : raw === 'ticket' ? 'tickets' : raw || 'quiz';
  if (!CONTENT_TYPES[type])
    throw new Error(`Unknown type "${raw.slice(0, 20)}". Use quiz, lesson, passage, flashcards or tickets.`);
  return type;
}

// What a parsed file counts: slides, cards, tickets or questions.
const contentCount = content =>
  content?.type === 'lesson'
    ? content.slides.length
    : content?.type === 'flashcards'
      ? content.cards.length
      : content?.type === 'tickets'
        ? content.tickets.length
        : content?.questions?.length || 0;
function contentUnit(content, count = contentCount(content)) {
  const unit = (CONTENT_TYPES[content?.type] || CONTENT_TYPES.quiz).unit;
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

// The type named in the frontmatter of raw text, or 'quiz' when there is none or it is not valid (never throws).
function rawContentType(source) {
  try {
    return contentType(parseFrontmatter(String(source || '').replace(/^\uFEFF/, '')).metadata.type);
  } catch {
    return 'quiz';
  }
}

function splitSections(body) {
  const headings = [...body.matchAll(/^##\s+(.+?)\s*$/gm)];
  return headings.map((heading, index) => {
    const start = heading.index + heading[0].length;
    const end = index + 1 < headings.length ? headings[index + 1].index : body.length;
    return { title: cleanText(heading[1]), lines: body.slice(start, end).trim().split(/\r?\n/) };
  });
}

function parseLesson(metadata, body) {
  const sections = splitSections(body);
  if (!sections.length) throw new Error('No slides found. Add a slide heading using ## Slide title.');
  if (sections.length > LESSON_MAX_SLIDES) throw new Error(`A lesson can contain up to ${LESSON_MAX_SLIDES} slides.`);
  const slides = sections.map((section, index) => {
    const number = index + 1;
    const blocks = [];
    const notes = [];
    let image = null;
    for (const line of section.lines) {
      const imageLine = line.match(/^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/);
      if (imageLine) {
        if (image) throw new Error(`Slide ${number} can have only one image.`);
        image = parseImageRef(imageLine[1], imageLine[2], number);
        continue;
      }
      const note = line.match(/^\s*>\s*Notes?:\s*(.*)$/i);
      if (note) {
        if (note[1].trim()) notes.push(cleanText(note[1]));
        continue;
      }
      const bullet = line.match(/^\s*[-*]\s+(.+?)\s*$/);
      if (bullet) {
        blocks.push({ k: 'li', text: cleanText(bullet[1]) });
        continue;
      }
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('<!--'))
        blocks.push({ k: 'p', text: cleanText(trimmed.replace(/^>\s*/, '')) });
    }
    if (!section.title) throw new Error(`Slide ${number} has no title.`);
    if (section.title.length > 150) throw new Error(`Slide ${number}: the title is longer than 150 characters.`);
    const shown = blocks.filter(block => block.text);
    if (shown.reduce((sum, block) => sum + block.text.length, 0) > LESSON_SLIDE_CHARS)
      throw new Error(
        `Slide ${number} is too long (up to ${LESSON_SLIDE_CHARS.toLocaleString()} characters). Split it into two slides.`
      );
    return { title: section.title, blocks: shown, image, notes: notes.join(' ').slice(0, 1000) };
  });
  return {
    type: 'lesson',
    title: String(metadata.title || 'Untitled lesson')
      .trim()
      .slice(0, 100),
    description: String(metadata.description || '')
      .trim()
      .slice(0, 220),
    slides,
  };
}

function parseFlashcards(metadata, body) {
  const sections = splitSections(body);
  if (!sections.length)
    throw new Error('No cards found. Add a card using ## Front of the card, then the back on the lines below.');
  if (sections.length > CARDS_MAX) throw new Error(`A flashcard set can contain up to ${CARDS_MAX} cards.`);
  const cards = sections.map((section, index) => {
    const number = index + 1;
    const back = [];
    let image = null;
    for (const line of section.lines) {
      const imageLine = line.match(/^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/);
      if (imageLine) {
        if (image) throw new Error(`Card ${number} can have only one image.`);
        image = parseImageRef(imageLine[1], imageLine[2], number);
        continue;
      }
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('<!--')) back.push(cleanText(trimmed.replace(/^([-*]|>)\s+/, '')));
    }
    if (!section.title) throw new Error(`Card ${number} has no front text.`);
    if (section.title.length > 300) throw new Error(`Card ${number}: the front is longer than 300 characters.`);
    if (!back.length)
      throw new Error(
        `Card ${number} needs a back: write the answer on the lines under "## ${section.title.slice(0, 40)}".`
      );
    const text = back.join('\n');
    if (text.length > 1000) throw new Error(`Card ${number}: the back is longer than 1,000 characters.`);
    return { front: section.title, back: text, image };
  });
  return {
    type: 'flashcards',
    title: String(metadata.title || 'Untitled flashcards')
      .trim()
      .slice(0, 100),
    description: String(metadata.description || '')
      .trim()
      .slice(0, 220),
    shuffleCards: String(metadata.shuffle_cards || 'false').toLowerCase() === 'true',
    cards,
  };
}

// The reading text of a passage: everything between the frontmatter and the first ## question, as paragraphs.
function parsePassageText(body, firstQuestionAt) {
  const paragraphs = [];
  let current = [];
  const flush = () => {
    if (current.length) paragraphs.push(current.join(' '));
    current = [];
  };
  for (const line of body.slice(0, firstQuestionAt).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) flush();
    else if (!/^#\s/.test(trimmed) && !trimmed.startsWith('<!--'))
      current.push(cleanText(trimmed.replace(/^>\s*/, '')));
  }
  flush();
  const text = paragraphs.filter(Boolean);
  if (!text.length) throw new Error('A passage needs some reading text before the first ## question.');
  if (text.join('').length > PASSAGE_MAX_CHARS)
    throw new Error(
      `The passage is longer than ${PASSAGE_MAX_CHARS.toLocaleString()} characters. Split it into two passages.`
    );
  return text;
}

// Exam tickets: each ## heading is one ticket; "- " bullets are short memory anchors (hints), and text lines are the full answer.
function parseTickets(metadata, body) {
  const sections = splitSections(body);
  if (!sections.length) throw new Error('No exam tickets found. Start each ticket with a ## heading.');
  if (sections.length > TICKETS_MAX) throw new Error(`A deck can contain up to ${TICKETS_MAX} exam tickets.`);
  const tickets = sections.map((section, index) => {
    const number = index + 1;
    const anchors = [];
    const answerLines = [];
    let image = null;
    for (const line of section.lines) {
      const imageLine = line.match(/^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/);
      if (imageLine) {
        if (image) throw new Error(`Ticket ${number} can have only one image.`);
        image = parseImageRef(imageLine[1], imageLine[2], number);
        continue;
      }
      const bullet = line.match(/^\s*[-*]\s+(.+)$/);
      if (bullet) {
        anchors.push(cleanText(bullet[1]));
        continue;
      }
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('<!--')) answerLines.push(cleanText(trimmed.replace(/^>\s+/, '')));
    }
    if (!section.title) throw new Error(`Ticket ${number} has no question heading.`);
    if (section.title.length > 300) throw new Error(`Ticket ${number}: the heading is longer than 300 characters.`);
    const answer = answerLines.join('\n') || anchors.join('\n');
    if (!answer) throw new Error(`Ticket ${number} needs an answer under "## ${section.title.slice(0, 40)}".`);
    if (answer.length > 3000) throw new Error(`Ticket ${number}: the answer is longer than 3,000 characters.`);
    return { title: section.title, anchors, answer, image };
  });
  const rawMode = String(metadata.study_mode || '')
    .trim()
    .toLowerCase();
  const studyMode = rawMode === 'write' || rawMode === 'cloze' || rawMode === 'classic' ? rawMode : '';
  const rawSched = String(metadata.scheduler || '')
    .trim()
    .toLowerCase();
  const scheduler = rawSched === 'fsrs' || rawSched === 'simple' ? rawSched : '';
  const rawDays = Number.parseInt(metadata.exam_days ?? '', 10);
  const examDays = Number.isFinite(rawDays) && rawDays >= 0 ? Math.min(365, rawDays) : null;
  return {
    type: 'tickets',
    title: String(metadata.title || 'Untitled exam tickets')
      .trim()
      .slice(0, 100),
    description: String(metadata.description || '')
      .trim()
      .slice(0, 220),
    studyMode,
    scheduler,
    examDays,
    tickets,
  };
}

// One-line starters used when the static samples in /content cannot be fetched (offline).
const FORMAT_STARTERS = {
  lesson:
    '---\ntype: lesson\ntitle: My lesson\ndescription: Slides the host moves through live.\n---\n\n## First slide\nOne idea per slide.\n- A short point\n- Another point\n> Notes: Only the host sees this line.\n\n## Second slide\nAdd more slides with ## headings.\n',
  passage:
    '---\ntype: passage\ntitle: My reading passage\ndescription: Read first, then answer.\n---\n\nWrite the reading text here. Leave a blank line between paragraphs.\n\nThe questions start at the first ## heading.\n\n## What is this passage about?\n- [x] The right answer\n- [ ] A wrong answer\n- [ ] Another wrong answer\n> Explanation: Say why the answer is right.\n',
  flashcards:
    '---\ntype: flashcards\ntitle: My flashcards\ndescription: Flip, then rate yourself.\nshuffle_cards: false\n---\n\n## Front of the first card\nBack of the first card\n\n## Front of the second card\nBack of the second card\n',
  tickets:
    '---\ntype: tickets\ntitle: My exam tickets\ndescription: Memorize in 5-ticket sprints with memory anchors.\n---\n\n## Ticket 1: Main concept to explain\n- First memory anchor (keyword hint)\n- Second memory anchor\nWrite the full exam answer here. Bullet lines above appear first as hints.\n\n## Ticket 2: Second exam question\n- Key term A vs Key term B\nFull answer for Ticket 2.\n',
  'uni-ticket':
    '---\ntype: tickets\ntitle: Exam Ticket Practice\ndescription: Write-your-answer exam defense with offline smart key-point grading, step-order check & FSRS.\nstudy_mode: write\nscheduler: fsrs\nexam_days: 7\n---\n\n## Ticket 1: What is the order of digging soil (earthworks)?\n- Site clearing and layout marking\n- Topsoil removal\n- Main excavation with excavator\n- Bottom leveling and compaction\n- Slope shoring and drainage\nFirst clear the site and mark the layout. Next remove the topsoil layer. Then perform the main excavation using an excavator. After that level and compact the pit bottom, and finish with slope shoring and drainage.\n\n## Ticket 2: Explain the difference between HTTP and HTTPS\n- TLS / SSL encryption layer\n- Port 80 vs Port 443\n- Certificates verify server identity\nHTTP sends requests and responses in plain text over port 80. HTTPS wraps HTTP inside TLS encryption on port 443, using digital certificates so browsers can verify the server identity.\n',
};
const FORMAT_SAMPLES = {
  lesson: '/content/lesson-photosynthesis.md',
  passage: '/content/passage-water-cycle.md',
  flashcards: '/content/flashcards-spanish-basics.md',
  tickets: '/content/tickets-uni-exam.md',
};

/* The samples are static .md files that Cloudflare serves straight from its asset store (the Worker does not run for them),
   fetched only when picked and never part of the offline shell. Offline, the small starter above is used instead. */
async function loadFormatSample(kind) {
  try {
    const response = await fetch(FORMAT_SAMPLES[kind], { headers: { Accept: 'text/markdown' } });
    const text = response.ok ? await response.text() : '';
    if (text.length > 100 && /^\s*---[\s\S]*?type\s*:/m.test(text.slice(0, 400))) return text;
  } catch {
    /* offline */
  }
  return FORMAT_STARTERS[kind];
}
