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

/** Validates an answer (displayed position) for question qid in this layout. */
function cleanAnswer(layout, qid, value) {
  const slot = layout.find((x) => x.q === Number(qid));
  if (!slot || !/^\d{1,2}$/.test(String(value))) return null;
  const v = Number(value);
  return v >= 0 && v < slot.o.length ? v : null;
}

/** Grades answers { qid: displayedPosition }. byId: Map(id -> { correct, points }). */
function grade(layout, answers, byId) {
  let score = 0;
  let total = 0;
  const details = layout.map((slot) => {
    const q = byId.get(slot.q);
    const pts = q ? Math.max(1, Number(q.points) || 1) : 0;
    total += pts;
    const shown = answers && answers[slot.q] !== undefined && answers[slot.q] !== null ? Number(answers[slot.q]) : null;
    const chosen = shown !== null && shown >= 0 && shown < slot.o.length ? slot.o[shown] : null;
    const ok = q !== undefined && chosen !== null && chosen === Number(q.correct);
    if (ok) score += pts;
    return { q: slot.q, chosen, correct: q ? Number(q.correct) : null, ok };
  });
  return { score, total, pct: total ? Math.round((score / total) * 100) : 0, details };
}

module.exports = { VIOLATIONS, violationKind, buildLayout, cleanAnswer, grade };
