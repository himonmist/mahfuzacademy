'use strict';
/**
 * Proctored quiz attempts.
 *  - The attempt is bound to the browser session that started it (opening it elsewhere is refused and logged).
 *  - Question order, option order and (optionally) a random subset are drawn per attempt on the server.
 *  - Correct answers never reach the browser before submission. Answers are stored by displayed position and
 *    mapped back on the server.
 *  - The deadline is enforced on the server (30 s grace for network delay); late answers are ignored.
 *  - The browser reports integrity events (tab switch, leaving full screen, copy/paste, screenshot keys,
 *    devtools, second tab, ...). Each is logged; reaching the quiz's limit auto-submits the attempt.
 *  - Admins review every attempt with its event log and can void it.
 */
const express = require('express');
const { one, all, run, tx, logActivity } = require('../src/db');
const { rateLimit } = require('../src/auth');
const access = require('../src/access');
const qe = require('../src/quiz-engine');
const util = require('../src/util');

const router = express.Router();
const GRACE_MS = 30 * 1000;

function needUser(req, res) {
  if (res.locals.user) return true;
  if (/json/.test(req.get('accept') || '')) res.status(401).json({ error: 'login' });
  else res.redirect('/login');
  return false;
}

async function finalize(attempt, reason) {
  const quiz = await one('SELECT * FROM quizzes WHERE id = ?', attempt.quiz_id);
  const layout = JSON.parse(attempt.layout);
  const qs = await all('SELECT id, correct, correct_multi, points FROM quiz_questions WHERE quiz_id = ?', attempt.quiz_id);
  const g = qe.grade(layout, JSON.parse(attempt.answers || '{}'), new Map(qs.map((q) => [q.id, q])));
  const passed = g.pct >= quiz.pass_pct ? 1 : 0;
  const status = reason === 'submitted' ? 'submitted' : 'auto_submitted';
  const r = await run(`UPDATE quiz_attempts SET status = ?, submitted_at = now(), score = ?, total = ?, pct = ?, passed = ?, end_reason = ?
     WHERE id = ? AND status = 'in_progress'`, status, g.score, g.total, g.pct, passed, reason, attempt.id);
  if (r.changes) {
    await logActivity({ actorType: 'user', actorId: attempt.user_id, action: 'quiz_submit', detail: `${quiz.title}: ${g.score}/${g.total} (${g.pct}%) ${passed ? 'PASSED' : 'not passed'} [${reason}${attempt.violations ? `, ${attempt.violations} integrity events` : ''}]`, courseId: quiz.course_id });
    await access.syncCompletion(attempt.user_id, quiz.course_id);
  }
  return one('SELECT * FROM quiz_attempts WHERE id = ?', attempt.id);
}

/** Loads the caller's attempt by token, enforcing ownership, session binding and the deadline. */
async function loadAttempt(req, res) {
  const a = await one('SELECT * FROM quiz_attempts WHERE token = ?', String(req.params.token));
  if (!a || a.user_id !== res.locals.user.id) return { error: 404 };
  if (a.status === 'in_progress' && a.session_key !== req.session.sk) {
    await run('INSERT INTO quiz_violations (attempt_id, kind, detail) VALUES (?,?,?)', a.id, 'other_session', `ip ${req.ip}`);
    await run('UPDATE quiz_attempts SET violations = violations + 1 WHERE id = ?', a.id);
    return { error: 409, attempt: a };
  }
  if (a.status === 'in_progress' && Date.now() > new Date(a.deadline_at).getTime() + GRACE_MS) {
    return { attempt: await finalize(a, 'time_up'), expired: true };
  }
  return { attempt: a };
}

/** Ids of a quiz's multiple-select questions. */
async function multiIds(quizId) {
  return new Set((await all('SELECT id FROM quiz_questions WHERE quiz_id = ? AND correct_multi IS NOT NULL', quizId)).map((r) => r.id));
}

router.post('/quiz/:id/start', rateLimit({ max: 30 }), async (req, res) => {
  if (!needUser(req, res)) return;
  const quiz = await one('SELECT * FROM quizzes WHERE id = ? AND published = 1', Number(req.params.id));
  if (!quiz) return res.redirect('/me');
  const back = `/learn/${quiz.course_id}?item=q${quiz.id}`;
  const v = await access.courseAccess(res.locals, quiz.course_id);
  if (v.state !== 'active') { req.flash('error', v.state === 'view_only' ? 'This course is in view-only mode: quizzes are closed.' : 'Enroll in the course to take this quiz.'); return res.redirect(back); }
  if (quiz.module_id && !access.moduleOpen(await one('SELECT * FROM modules WHERE id = ?', quiz.module_id), util.today())) { req.flash('error', 'This quiz is not open yet.'); return res.redirect(back); }
  if (!Number(quiz.is_open)) { req.flash('error', 'This quiz is not open yet. Please wait until your trainer opens it, then refresh the page.'); return res.redirect(back); }
  if (req.body.agree !== 'on') { req.flash('error', 'Please accept the exam integrity rules to start.'); return res.redirect(back); }
  const uid = res.locals.user.id;
  const questions = (await all('SELECT id, options FROM quiz_questions WHERE quiz_id = ? ORDER BY position, id', quiz.id)).map((q) => ({ ...q, options: JSON.parse(q.options) }));
  if (!questions.length) { req.flash('error', 'This quiz has no questions yet.'); return res.redirect(back); }
  const result = await tx(async (t) => {
    await t.run('SELECT pg_advisory_xact_lock(?)', 9183000 + uid);
    const open = await t.one("SELECT * FROM quiz_attempts WHERE quiz_id = ? AND user_id = ? AND status = 'in_progress'", quiz.id, uid);
    if (open) return { resume: open };
    const used = (await t.one("SELECT COUNT(*) AS n FROM quiz_attempts WHERE quiz_id = ? AND user_id = ? AND status <> 'voided'", quiz.id, uid)).n;
    if (quiz.max_attempts > 0 && used >= quiz.max_attempts) return { error: `You have used all ${quiz.max_attempts} attempts for this quiz.` };
    const layout = qe.buildLayout(questions, { perAttempt: quiz.questions_per_attempt, shuffle: true });
    const token = util.randomToken(20);
    const deadline = new Date(Date.now() + Math.max(1, quiz.time_limit_min) * 60 * 1000);
    await t.run('INSERT INTO quiz_attempts (quiz_id, user_id, token, session_key, layout, deadline_at, ip, ua) VALUES (?,?,?,?,?,?,?,?)',
      quiz.id, uid, token, req.session.sk, JSON.stringify(layout), deadline.toISOString(), req.ip, util.str(req.get('user-agent'), 300));
    return { token };
  });
  if (result.error) { req.flash('error', result.error); return res.redirect(back); }
  if (result.resume) {
    if (result.resume.session_key !== req.session.sk) { req.flash('error', 'This quiz is already in progress in another browser or device.'); return res.redirect(back); }
    return res.redirect(`/quiz/attempt/${result.resume.token}`);
  }
  await logActivity({ actorType: 'user', actorId: uid, actorLabel: res.locals.user.email, action: 'quiz_start', detail: quiz.title, courseId: quiz.course_id, ip: req.ip });
  res.redirect(`/quiz/attempt/${result.token}`);
});

router.get('/quiz/attempt/:token', async (req, res) => {
  if (!needUser(req, res)) return;
  const r = await loadAttempt(req, res);
  if (r.error === 404) return res.status(404).render('error', { title: 'Not found', message: 'This quiz attempt does not exist.' });
  if (r.error === 409) return res.status(409).render('error', { title: 'Quiz open elsewhere', message: 'This attempt was started in another browser or device. For exam integrity it can only continue there. This event was recorded.' });
  const a = r.attempt;
  if (a.status !== 'in_progress') return res.redirect(`/quiz/result/${a.id}`);
  const quiz = await one('SELECT * FROM quizzes WHERE id = ?', a.quiz_id);
  const course = await one('SELECT id, title FROM courses WHERE id = ?', quiz.course_id);
  const layout = JSON.parse(a.layout);
  const byId = new Map((await all('SELECT id, question, options, correct_multi FROM quiz_questions WHERE quiz_id = ?', quiz.id)).map((q) => [q.id, q]));
  // Only the question text and options in this attempt's order: no ids of correct answers, no explanations.
  // A multiple-select question only says that it has several answers, not how many.
  const questions = layout.map((slot) => { const q = byId.get(slot.q); const opts = JSON.parse(q.options); return { id: q.id, text: q.question, options: slot.o.map((i) => opts[i]), multi: Boolean(qe.multiOf(q)) }; });
  res.set('Cache-Control', 'no-store');
  res.render('learn/quiz-attempt', { title: `${quiz.title} · Exam`, quiz, course, a, questions, answers: JSON.parse(a.answers || '{}'), remainingMs: Math.max(0, new Date(a.deadline_at).getTime() - Date.now()), watermark: util.watermark(res.locals.user) });
});

router.post('/quiz/attempt/:token/answer', async (req, res) => {
  if (!needUser(req, res)) return;
  const r = await loadAttempt(req, res);
  if (r.error) return res.status(r.error).json({ error: r.error === 409 ? 'other_session' : 'not_found' });
  const a = r.attempt;
  if (a.status !== 'in_progress') return res.status(409).json({ error: 'closed', redirect: `/quiz/result/${a.id}` });
  const layout = JSON.parse(a.layout);
  const multi = await multiIds(a.quiz_id);
  const val = qe.cleanAnswer(layout, req.body.q, req.body.a, multi.has(Number(req.body.q)));
  if (val === null) return res.status(400).json({ error: 'invalid' });
  // jsonb-free atomic merge: re-read inside a transaction
  await tx(async (t) => {
    const cur = await t.one("SELECT answers FROM quiz_attempts WHERE id = ? AND status = 'in_progress' FOR UPDATE", a.id);
    if (!cur) return;
    const ans = JSON.parse(cur.answers || '{}');
    ans[Number(req.body.q)] = val;
    await t.run('UPDATE quiz_attempts SET answers = ? WHERE id = ?', JSON.stringify(ans), a.id);
  });
  res.json({ ok: true });
});

router.post('/quiz/attempt/:token/violation', async (req, res) => {
  if (!needUser(req, res)) return;
  const r = await loadAttempt(req, res);
  if (r.error) return res.status(r.error).json({ error: r.error === 409 ? 'other_session' : 'not_found' });
  const a = r.attempt;
  if (a.status !== 'in_progress') return res.json({ terminated: true, redirect: `/quiz/result/${a.id}` });
  const kind = qe.violationKind(String(req.body.kind || ''));
  if (!kind) return res.status(400).json({ error: 'invalid' });
  // Throttle duplicates (e.g. blur + visibilitychange fired together) to one per 2 seconds.
  const recent = await one("SELECT 1 AS x FROM quiz_violations WHERE attempt_id = ? AND created_at > now() - interval '2 seconds'", a.id);
  if (!recent) {
    await run('INSERT INTO quiz_violations (attempt_id, kind, detail) VALUES (?,?,?)', a.id, kind, util.str(req.body.detail, 200));
    await run('UPDATE quiz_attempts SET violations = violations + 1 WHERE id = ?', a.id);
  }
  const fresh = await one('SELECT * FROM quiz_attempts WHERE id = ?', a.id);
  const quiz = await one('SELECT max_violations FROM quizzes WHERE id = ?', a.quiz_id);
  if (quiz.max_violations > 0 && fresh.violations >= quiz.max_violations) {
    await finalize(fresh, 'integrity_violations');
    return res.json({ terminated: true, redirect: `/quiz/result/${a.id}`, violations: fresh.violations });
  }
  res.json({ ok: true, violations: fresh.violations, max: quiz.max_violations, warning: qe.VIOLATIONS[kind] });
});

router.post('/quiz/attempt/:token/submit', async (req, res) => {
  if (!needUser(req, res)) return;
  const r = await loadAttempt(req, res);
  if (r.error === 404) return res.status(404).render('error', { title: 'Not found', message: 'This quiz attempt does not exist.' });
  if (r.error === 409) return res.status(409).render('error', { title: 'Quiz open elsewhere', message: 'This attempt belongs to another browser session.' });
  let a = r.attempt;
  if (a.status === 'in_progress') {
    // Final answers sent with the form (anything not yet auto-saved), validated against the layout.
    const layout = JSON.parse(a.layout);
    const ans = JSON.parse(a.answers || '{}');
    const multi = await multiIds(a.quiz_id);
    for (const slot of layout) {
      const isMulti = multi.has(slot.q);
      const sent = req.body[`q${slot.q}`];
      // A multiple-select question the form sent nothing for keeps its auto-saved answer.
      if (isMulti && sent === undefined) continue;
      const v = qe.cleanAnswer(layout, slot.q, sent, isMulti);
      if (v !== null) ans[slot.q] = v;
    }
    await run("UPDATE quiz_attempts SET answers = ? WHERE id = ? AND status = 'in_progress'", JSON.stringify(ans), a.id);
    a = await finalize({ ...a, answers: JSON.stringify(ans) }, 'submitted');
  }
  res.redirect(`/quiz/result/${a.id}`);
});

router.get('/quiz/result/:id', async (req, res, next) => {
  if (!needUser(req, res)) return;
  let a = await one('SELECT * FROM quiz_attempts WHERE id = ? AND user_id = ?', Number(req.params.id), res.locals.user.id);
  if (!a) return next();
  if (a.status === 'in_progress') {
    if (Date.now() > new Date(a.deadline_at).getTime() + GRACE_MS) a = await finalize(a, 'time_up');
    else return res.redirect(`/quiz/attempt/${a.token}`);
  }
  const quiz = await one('SELECT * FROM quizzes WHERE id = ?', a.quiz_id);
  const course = await one('SELECT id, title FROM courses WHERE id = ?', quiz.course_id);
  const used = (await one("SELECT COUNT(*) AS n FROM quiz_attempts WHERE quiz_id = ? AND user_id = ? AND status <> 'voided'", quiz.id, a.user_id)).n;
  const reveal = quiz.show_answers === 'after_submit' || (quiz.show_answers === 'after_pass' && a.passed) || (quiz.show_answers === 'after_final_attempt' && used >= quiz.max_attempts);
  let review = null;
  if (reveal && a.status !== 'voided') {
    const layout = JSON.parse(a.layout);
    const qs = await all('SELECT * FROM quiz_questions WHERE quiz_id = ?', quiz.id);
    const g = qe.grade(layout, JSON.parse(a.answers || '{}'), new Map(qs.map((q) => [q.id, q])));
    const byId = new Map(qs.map((q) => [q.id, q]));
    review = g.details.map((d) => {
      const q = byId.get(d.q);
      const has = (v, k) => (Array.isArray(v) ? v.includes(k) : v === k);
      return { text: q.question, options: JSON.parse(q.options), multi: Boolean(d.multi), isChosen: (k) => has(d.chosen, k), isCorrect: (k) => has(d.correct, k), ok: d.ok, explanation: q.explanation };
    });
  }
  const events = await all('SELECT kind, created_at FROM quiz_violations WHERE attempt_id = ? ORDER BY id', a.id);
  const cert = await one('SELECT uid FROM certificates WHERE course_id = ? AND user_id = ?', course.id, a.user_id);
  res.render('learn/quiz-result', { title: `Result · ${quiz.title}`, a, quiz, course, review, events, attemptsLeft: quiz.max_attempts > 0 ? Math.max(0, quiz.max_attempts - used) : null, cert, VIOLATIONS: qe.VIOLATIONS });
});

module.exports = router;
