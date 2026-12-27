'use strict';
/**
 * Quiz attempt engine (pure functions).
 * Each attempt gets its own layout: question order and the order of each question's options are shuffled,
 * and an optional random subset is drawn from the question bank. The browser only ever sees displayed
 * positions; correct answers stay on the server until the attempt is submitted.
 */
const { shuffle } = require('./util');

const VIOLATIONS = {
  tab_hidden: 'Switched tab / minimised the window',
  window_blur: 'Left the quiz window',
  fullscreen_exit: 'Exited full screen',
  copy: 'Tried to copy',
  paste: 'Tried to paste',
  context_menu: 'Opened the context menu',
  print_screen: 'Pressed Print Screen / screenshot shortcut',
  shortcut: 'Used a blocked keyboard shortcut',
  devtools: 'Developer tools detected',
  multi_tab: 'Opened the quiz in another tab',
  resize: 'Split screen / window resized',
  other_session: 'Opened from another browser or device',
};
const violationKind = (k) => (Object.prototype.hasOwnProperty.call(VIOLATIONS, k) ? k : null);

/** Returns [{ q: questionId, o: [originalOptionIndex at each displayed position] }]. */
function buildLayout(questions, { perAttempt = null, shuffle: mix = true, rnd = Math.random } = {}) {
  let list = mix ? shuffle(questions, rnd) : questions.slice();
  if (perAttempt && perAttempt > 0 && perAttempt < list.length) list = list.slice(0, perAttempt);
  return list.map((q) => {
    const idx = [...Array(q.options.length).keys()];
    return { q: q.id, o: mix ? shuffle(idx, rnd) : idx };
  });
}

/** The correct options of a question: an array for multiple-select questions, else null. */
function multiOf(q) {
  if (!q || !q.correct_multi) return null;
  try { const v = JSON.parse(q.correct_multi); return Array.isArray(v) && v.length ? v.map(Number) : null; } catch { return null; }
}

/**
 * Validates an answer (displayed positions) for question qid in this layout.
 * Single: one position. Multiple (multi = true): an array, or a "0,2" string; returns a sorted array of positions.
 */
function cleanAnswer(layout, qid, value, multi = false) {
  const slot = layout.find((x) => x.q === Number(qid));
  if (!slot) return null;
  if (multi) {
    const list = Array.isArray(value) ? value : String(value === undefined || value === null ? '' : value).split(',').filter((s) => s !== '');
    if (list.length > slot.o.length || !list.every((x) => /^\d{1,2}$/.test(String(x)))) return null;
    const v = [...new Set(list.map(Number))].sort((x, y) => x - y);
    return v.every((x) => x >= 0 && x < slot.o.length) ? v : null;
  }
  if (!/^\d{1,2}$/.test(String(value))) return null;
  const v = Number(value);
  return v >= 0 && v < slot.o.length ? v : null;
}

/**
 * Grades answers { qid: displayedPosition | [displayedPositions] }. byId: Map(id -> { correct, correct_multi, points }).
 * A multiple-select question scores only when exactly the correct options are chosen.
 */
function grade(layout, answers, byId) {
  let score = 0;
  let total = 0;
  const details = layout.map((slot) => {
    const q = byId.get(slot.q);
    const pts = q ? Math.max(1, Number(q.points) || 1) : 0;
    total += pts;
    const raw = answers ? answers[slot.q] : undefined;
    const multi = multiOf(q);
    if (multi) {
      const shown = Array.isArray(raw) ? raw.map(Number).filter((x) => x >= 0 && x < slot.o.length) : [];
      const chosen = shown.map((x) => slot.o[x]).sort((x, y) => x - y);
      const want = [...multi].sort((x, y) => x - y);
      const ok = chosen.length === want.length && chosen.every((x, i) => x === want[i]);
      if (ok) score += pts;
      return { q: slot.q, chosen, correct: want, ok, multi: true };
    }
    const shown = raw !== undefined && raw !== null && !Array.isArray(raw) ? Number(raw) : null;
    const chosen = shown !== null && shown >= 0 && shown < slot.o.length ? slot.o[shown] : null;
    const ok = q !== undefined && chosen !== null && chosen === Number(q.correct);
    if (ok) score += pts;
    return { q: slot.q, chosen, correct: q ? Number(q.correct) : null, ok };
  });
  return { score, total, pct: total ? Math.round((score / total) * 100) : 0, details };
}

module.exports = { VIOLATIONS, violationKind, buildLayout, cleanAnswer, grade, multiOf };
