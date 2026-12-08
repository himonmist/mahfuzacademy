'use strict';
/**
 * Participant evaluation by training day: attendance, content progress, quiz scores and assignment submissions
 * for every active learner, a day score, and a leaderboard (one day or cumulative up to a day).
 * Everything is read in a handful of set-based queries, so a 44-day batch loads in one round of SQL.
 *
 * Day score (0-100): the average of the parts that day has, each worth the same:
 *   attendance  present 100, pending approval 50, absent 0      (only when the course takes attendance)
 *   content     required lessons done / required lessons
 *   quiz        best score of each quiz (0 if not attempted)
 *   assignment  50 for submitting + 50 x marks / max marks once graded
 */
const { all, one } = require('./db');
const util = require('./util');
const access = require('./access');
const { BANDS } = require('./evaluation');
const band = (score) => (score === null || score === undefined ? null : BANDS.find((b) => score >= b.min));

const WEIGHTS = { attendance: 1, content: 1, quiz: 1, assignment: 1 };

/** Loads one course's evaluation data. today: YYYY-MM-DD (days with a later release date count as upcoming). */
async function load(courseId, { today = util.today() } = {}) {
  const c = await one('SELECT id, title, total_classes FROM courses WHERE id = ?', courseId);
  if (!c) return null;
  const [learners, modules, items, quizzes, assignments, progress, attempts, subs, sessions, att] = await Promise.all([
    all(`SELECT e.user_id, u.name, u.email, u.phone FROM enrollments e JOIN users u ON u.id = e.user_id
          WHERE e.course_id = ? AND e.status = 'active' ORDER BY u.name, u.id`, courseId),
    all('SELECT id, title, day_no, release_at, is_open FROM modules WHERE course_id = ? AND day_no IS NOT NULL ORDER BY day_no, position, id', courseId),
    all('SELECT id, module_id FROM items WHERE course_id = ? AND published = 1 AND required = 1 AND module_id IS NOT NULL', courseId),
    all('SELECT id, module_id, title, pass_pct FROM quizzes WHERE course_id = ? AND published = 1 AND module_id IS NOT NULL ORDER BY position, id', courseId),
    all('SELECT id, module_id, title, max_marks, pass_marks FROM assignments WHERE course_id = ? AND published = 1 AND module_id IS NOT NULL ORDER BY position, id', courseId),
    all(`SELECT p.user_id, p.item_id FROM item_progress p JOIN items i ON i.id = p.item_id
          WHERE i.course_id = ? AND i.published = 1 AND i.required = 1`, courseId),
    all(`SELECT a.user_id, a.quiz_id, MAX(a.pct) AS best, MAX(a.passed) AS passed, COUNT(*) AS n FROM quiz_attempts a JOIN quizzes q ON q.id = a.quiz_id
          WHERE q.course_id = ? AND a.status <> 'voided' AND a.status <> 'in_progress' GROUP BY a.user_id, a.quiz_id`, courseId),
    all(`SELECT s.user_id, s.assignment_id, s.status, s.marks FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.course_id = ?`, courseId),
    all('SELECT id, class_no, held_on FROM class_sessions WHERE course_id = ?', courseId),
    all(`SELECT a.user_id, s.class_no, a.status FROM attendance a JOIN class_sessions s ON s.id = a.session_id WHERE s.course_id = ?`, courseId),
  ]);

  // ---- days: modules grouped by day number, plus attendance-only classes
  const dayMap = new Map();
  const dayOf = (n) => {
    if (!dayMap.has(n)) dayMap.set(n, { day: n, titles: [], moduleIds: [], date: '', open: false, items: [], quizzes: [], assignments: [], hasSession: false });
    return dayMap.get(n);
  };
  for (const m of modules) {
    const d = dayOf(Number(m.day_no));
    d.moduleIds.push(m.id);
    d.titles.push(String(m.title).replace(/^(class|day|session)\s*\d+\s*[:.\-–]\s*/i, '').trim());
    if (m.release_at && (!d.date || String(m.release_at) < d.date)) d.date = String(m.release_at).slice(0, 10);
    if (access.moduleOpen(m, today)) d.open = true;
  }
  const dayByModule = new Map();
  for (const d of dayMap.values()) d.moduleIds.forEach((id) => dayByModule.set(id, d));
  for (const i of items) { const d = dayByModule.get(i.module_id); if (d) d.items.push(i.id); }
  for (const q of quizzes) { const d = dayByModule.get(q.module_id); if (d) d.quizzes.push(q); }
  for (const a of assignments) { const d = dayByModule.get(a.module_id); if (d) d.assignments.push(a); }
  const takesAttendance = Number(c.total_classes) > 0 && sessions.length > 0;
  if (takesAttendance) {
    for (const s of sessions) {
      const d = dayOf(Number(s.class_no));
      d.hasSession = true;
      if (!d.date && s.held_on) d.date = String(s.held_on).slice(0, 10);
    }
  }
  const days = [...dayMap.values()].sort((a, b) => a.day - b.day);
  for (const d of days) {
    d.title = d.titles.filter(Boolean).join(' · ') || `Class ${d.day}`;
    // A day "has started" when its class is open, its date has passed, or attendance was taken.
    d.started = d.open || (d.date && d.date <= today);
  }

  // ---- learner activity lookups
  const done = new Set(progress.map((p) => `${p.user_id}:${p.item_id}`));
  const quizBest = new Map(attempts.map((a) => [`${a.user_id}:${a.quiz_id}`, { pct: Number(a.best) || 0, passed: Boolean(Number(a.passed)), attempts: Number(a.n) }]));
  const subBy = new Map(subs.map((s) => [`${s.user_id}:${s.assignment_id}`, s]));
  const attBy = new Map(att.map((a) => [`${a.user_id}:${a.class_no}`, a.status]));
  for (const a of att) { const d = dayMap.get(Number(a.class_no)); if (d && a.status === 'approved') d.started = true; }

  /** One learner on one day. */
  function cell(uid, d) {
    const parts = {};
    let attendance = null;
    if (takesAttendance && d.hasSession) {
      const st = attBy.get(`${uid}:${d.day}`);
      attendance = st === 'approved' ? 'present' : st === 'pending' ? 'pending' : st === 'rejected' ? 'rejected' : 'absent';
      parts.attendance = attendance === 'present' ? 100 : attendance === 'pending' ? 50 : 0;
    }
    const contentDone = d.items.filter((id) => done.has(`${uid}:${id}`)).length;
    if (d.items.length) parts.content = (contentDone / d.items.length) * 100;
    const quiz = d.quizzes.map((q) => ({ id: q.id, title: q.title, ...(quizBest.get(`${uid}:${q.id}`) || { pct: null, passed: false, attempts: 0 }) }));
    if (quiz.length) parts.quiz = quiz.reduce((t, q) => t + (q.pct || 0), 0) / quiz.length;
    const asg = d.assignments.map((a) => {
      const s = subBy.get(`${uid}:${a.id}`);
      const graded = s && s.status === 'graded' && s.marks !== null && s.marks !== undefined;
      return { id: a.id, title: a.title, max: Number(a.max_marks) || 0, status: s ? s.status : null, marks: graded ? Number(s.marks) : null, passed: access.passedSubmission(a, s) };
    });
    if (asg.length) parts.assignment = asg.reduce((t, a) => t + (a.status ? 50 + (a.marks !== null && a.max ? (50 * a.marks) / a.max : 0) : 0), 0) / asg.length;
    const keys = Object.keys(parts);
    const wsum = keys.reduce((t, k) => t + WEIGHTS[k], 0);
    const score = keys.length ? Math.round(keys.reduce((t, k) => t + parts[k] * WEIGHTS[k], 0) / wsum) : null;
    const contentOk = contentDone >= d.items.length;
    const quizOk = quiz.every((q) => q.attempts > 0);
    const asgOk = asg.every((a) => a.status);
    const any = contentDone > 0 || quiz.some((q) => q.attempts > 0) || asg.some((a) => a.status) || attendance === 'present' || attendance === 'pending';
    const status = keys.length === 0 ? 'none' : contentOk && quizOk && asgOk && (attendance === null || attendance === 'present') ? 'done' : any ? 'partial' : 'not_started';
    const missing = [];
    if (attendance && attendance !== 'present') missing.push(attendance === 'pending' ? 'attendance pending' : 'absent');
    if (!contentOk) missing.push(`${d.items.length - contentDone} lesson${d.items.length - contentDone === 1 ? '' : 's'}`);
    quiz.filter((q) => !q.attempts).forEach(() => missing.push('quiz'));
    asg.filter((a) => !a.status).forEach(() => missing.push('assignment'));
    return { attendance, content: { done: contentDone, total: d.items.length }, quiz, assignments: asg, score, status, missing, parts };
  }

  const rows = learners.map((l) => ({ ...l, days: new Map(days.map((d) => [d.day, cell(l.user_id, d)])) }));
  return { course: c, days, rows, takesAttendance, today };
}

/** Ranks rows by score (ties share a rank: 1, 2, 2, 4). */
function rank(list, key = 'score') {
  const sorted = [...list].sort((a, b) => (b[key] ?? -1) - (a[key] ?? -1) || String(a.name).localeCompare(String(b.name)));
  let prev = null; let r = 0;
  sorted.forEach((x, i) => { if (x[key] !== prev) { r = i + 1; prev = x[key]; } x.rank = x[key] === null || x[key] === undefined ? null : r; });
  return sorted;
}

/** One day: every participant with that day's detail, ranked by day score. */
function dayReport(ev, dayNo) {
  const d = ev.days.find((x) => x.day === dayNo) || ev.days[0];
  if (!d) return null;
  const list = rank(ev.rows.map((r) => ({ user_id: r.user_id, name: r.name, email: r.email, phone: r.phone, ...r.days.get(d.day) })));
  const quizScores = list.flatMap((x) => x.quiz.filter((q) => q.attempts).map((q) => q.pct));
  return {
    day: d, list,
    counts: {
      total: list.length,
      done: list.filter((x) => x.status === 'done').length,
      partial: list.filter((x) => x.status === 'partial').length,
      notStarted: list.filter((x) => x.status === 'not_started').length,
      present: list.filter((x) => x.attendance === 'present').length,
      contentDone: list.filter((x) => x.content.total && x.content.done >= x.content.total).length,
      quizTaken: list.filter((x) => x.quiz.length && x.quiz.every((q) => q.attempts)).length,
      submitted: list.filter((x) => x.assignments.length && x.assignments.every((a) => a.status)).length,
      avgQuiz: quizScores.length ? Math.round(quizScores.reduce((t, v) => t + v, 0) / quizScores.length) : null,
      avgScore: list.some((x) => x.score !== null) ? Math.round(list.reduce((t, x) => t + (x.score || 0), 0) / list.length) : null,
    },
  };
}

/** Leaderboard from Day 1 up to dayNo (only days that have started count). */
function leaderboard(ev, uptoDay) {
  const days = ev.days.filter((d) => d.day <= uptoDay && d.started);
  const list = ev.rows.map((r) => {
    const cells = days.map((d) => r.days.get(d.day)).filter((x) => x.score !== null);
    const att = cells.filter((x) => x.attendance !== null);
    const content = cells.reduce((t, x) => ({ done: t.done + x.content.done, total: t.total + x.content.total }), { done: 0, total: 0 });
    const quizzes = cells.flatMap((x) => x.quiz);
    const asg = cells.flatMap((x) => x.assignments);
    const graded = asg.filter((a) => a.marks !== null && a.max);
    const avg = (arr) => (arr.length ? Math.round(arr.reduce((t, v) => t + v, 0) / arr.length) : null);
    return {
      user_id: r.user_id, name: r.name, email: r.email, phone: r.phone,
      attendancePct: att.length ? Math.round((att.filter((x) => x.attendance === 'present').length / att.length) * 100) : null,
      present: att.filter((x) => x.attendance === 'present').length, attendanceDays: att.length,
      contentPct: content.total ? Math.round((content.done / content.total) * 100) : null,
      quizAvg: quizzes.length ? avg(quizzes.map((q) => q.pct || 0)) : null,
      quizTaken: quizzes.filter((q) => q.attempts).length, quizTotal: quizzes.length,
      submitted: asg.filter((a) => a.status).length, asgTotal: asg.length,
      marksPct: graded.length ? Math.round((graded.reduce((t, a) => t + a.marks, 0) / graded.reduce((t, a) => t + a.max, 0)) * 100) : null,
      daysDone: cells.filter((x) => x.status === 'done').length,
      score: avg(cells.map((x) => x.score)),
    };
  });
  return { days, list: rank(list) };
}

/** Excel: Day N detail, leaderboard up to Day N, and an all-days matrix of day scores. */
async function workbook(ev, dayNo) {
  const { Workbook } = require('./xlsx');
  const wb = new Workbook();
  wb.creator = 'MahfuzAcademy';
  const B = { style: 'thin', color: { argb: 'FFB8C2CC' } };
  const BOX = { top: B, left: B, bottom: B, right: B };
  const font = (o = {}) => ({ name: 'Calibri', size: 11, ...o });
  const table = (ws, startRow, head, rows, widths) => {
    ws.columns = widths.map((width) => ({ width }));
    head.forEach((h, i) => { const c = ws.getCell(startRow, i + 1); c.value = h; c.font = font({ bold: true, color: { argb: 'FFFFFFFF' } }); c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; c.border = BOX; c.fill = { argb: 'FF0E7C86' }; });
    ws.getRow(startRow).height = 30;
    rows.forEach((r, k) => r.forEach((v, i) => { const c = ws.getCell(startRow + 1 + k, i + 1); c.value = v === null || v === undefined ? '' : v; c.font = font(); c.alignment = { horizontal: i <= 1 ? 'left' : 'center', vertical: 'middle', wrapText: true }; c.border = BOX; }));
  };
  const title = (ws, text, sub) => {
    const a = ws.getCell('A1'); a.value = text; a.font = font({ bold: true, size: 14 });
    const b = ws.getCell('A2'); b.value = sub; b.font = font({ size: 10, color: { argb: 'FF555555' } });
    ws.getRow(1).height = 22;
  };
  const opts = (fit) => ({ pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 }, ...fit } });
  const label = { done: 'Done', partial: 'In progress', not_started: 'Not started', none: '-' };

  const dr = dayReport(ev, dayNo);
  if (dr) {
    const ws = wb.addWorksheet(`Day ${dr.day.day}`, opts());
    title(ws, `${ev.course.title} · Day ${dr.day.day}: ${dr.day.title}`, `${dr.day.date ? util.fmtDate(dr.day.date) + ' · ' : ''}${dr.counts.done} done, ${dr.counts.partial} in progress, ${dr.counts.notStarted} not started of ${dr.counts.total} participants`);
    table(ws, 4, ['Rank', 'Participant', 'Phone', 'Attendance', 'Content done', 'Quiz best %', 'Quiz attempts', 'Assignment', 'Marks', 'Day score', 'Status', 'Still to do'],
      dr.list.map((x) => [x.rank, x.name, x.phone || x.email, x.attendance || '-', x.content.total ? `${x.content.done}/${x.content.total}` : '-',
        x.quiz.length ? x.quiz.map((q) => (q.attempts ? `${q.pct}%` : 'not taken')).join(', ') : '-', x.quiz.length ? x.quiz.map((q) => q.attempts).join(', ') : '-',
        x.assignments.length ? x.assignments.map((a) => a.status || 'not submitted').join(', ') : '-',
        x.assignments.length ? x.assignments.map((a) => (a.marks !== null ? `${a.marks}/${a.max}` : '-')).join(', ') : '-',
        x.score, label[x.status], x.missing.join(', ') || '-']),
      [7, 26, 16, 12, 12, 13, 10, 15, 9, 10, 13, 30]);
  }
  const lb = leaderboard(ev, dayNo);
  {
    const ws = wb.addWorksheet('Leaderboard', opts());
    title(ws, `${ev.course.title} · Leaderboard (Day 1 to Day ${dayNo})`, `${lb.days.length} days counted. Score = average day score (attendance, content, quiz, assignment).`);
    table(ws, 4, ['Rank', 'Participant', 'Phone', 'Attendance %', 'Content %', 'Quiz avg %', 'Quizzes taken', 'Assignments submitted', 'Marks %', 'Days fully done', 'Score'],
      lb.list.map((x) => [x.rank, x.name, x.phone || x.email, x.attendancePct, x.contentPct, x.quizAvg, `${x.quizTaken}/${x.quizTotal}`, `${x.submitted}/${x.asgTotal}`, x.marksPct, `${x.daysDone}/${lb.days.length}`, x.score]),
      [7, 26, 16, 12, 11, 11, 12, 13, 10, 12, 9]);
  }
  {
    const ws = wb.addWorksheet('All days', opts());
    title(ws, `${ev.course.title} · Day scores, Day 1 to Day ${ev.days.length ? ev.days[ev.days.length - 1].day : 0}`, 'Each cell is the day score (0-100); "-" means the day has nothing to score yet.');
    table(ws, 4, ['Participant', 'Phone', ...ev.days.map((d) => `D${d.day}`)],
      ev.rows.map((r) => [r.name, r.phone || r.email, ...ev.days.map((d) => { const x = r.days.get(d.day); return x.score === null ? '-' : x.score; })]),
      [26, 16, ...ev.days.map(() => 5)]);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

module.exports = { load, dayReport, leaderboard, rank, band, workbook, WEIGHTS };
