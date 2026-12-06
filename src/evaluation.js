'use strict';
/** Learner evaluation and "what next" recommendations for the progress tracker. */

const BANDS = [
  { min: 85, name: 'Excellent', emoji: '🏆', color: '#16a34a' },
  { min: 70, name: 'Good', emoji: '🚀', color: '#0E7C86' },
  { min: 50, name: 'Fair', emoji: '🌱', color: '#E8732A' },
  { min: 0, name: 'Needs attention', emoji: '⚠️', color: '#e11d48' },
];

/** Weighted score: completion 50%, quizzes 30%, assignments 20%, attendance 20% (missing parts are left out and weights renormalised). */
function evaluate({ pct, quizAvg = null, assignAvg = null, attendancePct = null }) {
  const parts = [[Number(pct) || 0, 0.5]];
  if (quizAvg !== null && quizAvg !== undefined) parts.push([Number(quizAvg), 0.3]);
  if (assignAvg !== null && assignAvg !== undefined) parts.push([Number(assignAvg), 0.2]);
  if (attendancePct !== null && attendancePct !== undefined) parts.push([Number(attendancePct), 0.2]);
  const w = parts.reduce((a, [, x]) => a + x, 0);
  const score = Math.round(parts.reduce((a, [v, x]) => a + v * x, 0) / w);
  const band = BANDS.find((b) => score >= b.min);
  return { score, band: band.name, emoji: band.emoji, color: band.color };
}

function recommend({ nextItem, failedQuizzes = [], pendingAssignments = [], nextCourses = [], pct = 0 }) {
  const out = [];
  if (nextItem) out.push({ kind: 'continue', icon: '▶️', title: `Continue with “${nextItem.title}”`, text: 'Pick up where you left off. Short daily sessions build the habit.', href: nextItem.href });
  for (const a of pendingAssignments.slice(0, 3)) out.push({ kind: 'assignment', icon: '📝', title: `Submit “${a.title}”`, text: a.due ? `Due ${a.due}.` : 'Submit it to get marks and feedback.', href: a.href });
  for (const q of failedQuizzes.slice(0, 3)) out.push({ kind: 'retake', icon: '🔁', title: `Revise and retake “${q.title}”`, text: `Your best is ${q.pct}%. Re-watch the module's lessons first, then try again.`, href: q.href });
  if (pct >= 100 && !failedQuizzes.length && !pendingAssignments.length) out.push({ kind: 'done', icon: '🎉', title: 'Course complete!', text: 'Download your certificate and share it on LinkedIn.', href: '/me/certificates' });
  for (const c of nextCourses.slice(0, 2)) out.push({ kind: 'next_course', icon: '🧭', title: `Next step: ${c.title}`, text: 'Recommended for you based on this course.', href: c.href });
  return out;
}

module.exports = { BANDS, evaluate, recommend };
