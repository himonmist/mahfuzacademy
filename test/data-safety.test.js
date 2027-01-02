'use strict';
/** Learner quiz attempts and assignment submissions must never be lost by admin clean-up, re-imports or deletes. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { start, stop, Client, register, adminLogin } = require('./helpers');
const { makeDocx, guideBlocks } = require('./docx');
const importer = require('../src/curriculum-import');
const safety = require('../src/safety');
const db = require('../src/db');

let admin;
test.before(async () => {
  await start();
  admin = new Client();
  await adminLogin(admin);
});
test.after(() => stop());

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
async function newCourse(title) {
  const r = await admin.post('/admin/courses', { title, delivery_mode: 'physical', status: 'published', cert_rule: 'completion' });
  return Number(r.location.split('/').pop());
}
const upload = async (cid, buffer, fields = {}) => admin.postMultipart(`/admin/courses/${cid}/import`, fields, { file: { buffer, filename: 'guide.docx', type: DOCX } });
let n = 0;
async function learner() {
  const email = `safe-${Date.now()}-${n++}@test.local`;
  await register(new Client(), { email });
  return (await db.one('SELECT id FROM users WHERE email = ?', email)).id;
}
const attempt = (quizId, uid, pct = 80) => db.insert(`INSERT INTO quiz_attempts (quiz_id, user_id, token, session_key, layout, status, deadline_at, submitted_at, score, total, pct, passed)
  VALUES (?,?,?,?,'[]','submitted', now(), now(), 4, 5, ?, 1)`, quizId, uid, `t${Date.now()}${n++}`, 'sk', pct);
const submit = (aid, uid, text = 'my answer') => db.insert("INSERT INTO submissions (assignment_id, user_id, text_answer, status) VALUES (?,?,?, 'submitted')", aid, uid, text);
async function classWithWork(title) {
  const cid = await newCourse(title);
  await upload(cid, await makeDocx(guideBlocks(2)));
  const m = await db.one('SELECT id FROM modules WHERE course_id = ? AND day_no = 1', cid);
  const q = await db.one('SELECT id FROM quizzes WHERE module_id = ?', m.id);
  const a = await db.one('SELECT id FROM assignments WHERE module_id = ?', m.id);
  const uid = await learner();
  await attempt(q.id, uid);
  await submit(a.id, uid);
  return { cid, m, q, a, uid };
}
const count = async (sql, ...p) => (await db.one(sql, ...p)).n;

test('the database refuses to delete a quiz or assignment that has learner work (no silent cascade)', async () => {
  const { q, a } = await classWithWork('Restrict Course');
  await assert.rejects(db.run('DELETE FROM quizzes WHERE id = ?', q.id), /foreign key|violates/);
  await assert.rejects(db.run('DELETE FROM assignments WHERE id = ?', a.id), /foreign key|violates/);
  assert.equal(await count('SELECT COUNT(*) AS n FROM quiz_attempts WHERE quiz_id = ?', q.id), 1);
});

test('re-importing a guide in "replace" mode keeps classes that learners already worked in', async () => {
  const { cid, m, uid } = await classWithWork('Replace Course');
  const r = await upload(cid, await makeDocx(guideBlocks(2, { prefix: 'Updated' })), { mode: 'replace' });
  assert.match((await admin.follow(r)).text, /1 replaced.*not replaced because learners already submitted/s);
  assert.ok(await db.one('SELECT id FROM modules WHERE id = ?', m.id), 'class 1 kept');
  assert.equal(await count('SELECT COUNT(*) AS n FROM quiz_attempts WHERE user_id = ?', uid), 1);
  assert.equal(await count('SELECT COUNT(*) AS n FROM submissions WHERE user_id = ?', uid), 1);
});

test('deleting a module, quiz, assignment or course with learner work is refused with a clear message', async () => {
  const { cid, m, q, a, uid } = await classWithWork('Guard Course');
  let r = await admin.post(`/admin/modules/${m.id}/delete`);
  assert.match((await admin.follow(r)).text, /not deleted/);
  r = await admin.post(`/admin/quizzes/${q.id}/delete`);
  assert.match((await admin.follow(r)).text, /cannot be deleted/);
  r = await admin.post(`/admin/assignments/${a.id}/delete`);
  assert.match((await admin.follow(r)).text, /cannot be deleted/);
  await db.run("UPDATE enrollments SET status = 'expired' WHERE course_id = ?", cid);
  r = await admin.post(`/admin/courses/${cid}/delete`);
  assert.match((await admin.follow(r)).text, /cannot be deleted/);
  assert.equal(await count('SELECT COUNT(*) AS n FROM quiz_attempts WHERE user_id = ?', uid), 1);
  assert.equal(await count('SELECT COUNT(*) AS n FROM submissions WHERE user_id = ?', uid), 1);
});

test('"Remove duplicates" never drops a copy holding learner work, and moves completed materials to the kept copy', async () => {
  const cid = await newCourse('Dup Safety Course');
  const parsed = importer.parseCurriculumHtml((await require('mammoth').convertToHtml({ buffer: await makeDocx(guideBlocks(2)) })).value);
  await importer.importCurriculum(cid, parsed);
  for (let i = 0; i < 2; i++) {
    const tmp = await newCourse(`Dup tmp ${i}`);
    await importer.importCurriculum(tmp, parsed);
    for (const tbl of ['modules', 'items', 'quizzes', 'assignments']) await db.run(`UPDATE ${tbl} SET course_id = ? WHERE course_id = ?`, cid, tmp);
  }
  const copies = await db.all('SELECT id FROM modules WHERE course_id = ? AND day_no = 1 ORDER BY id', cid);
  const uid = await learner();
  // learner A did the quiz in copy 2, learner B did the assignment in copy 3 and read the lesson in copy 1
  const q2 = await db.one('SELECT id FROM quizzes WHERE module_id = ?', copies[1].id);
  await attempt(q2.id, uid);
  await attempt(q2.id, await learner());
  const a3 = await db.one('SELECT id FROM assignments WHERE module_id = ?', copies[2].id);
  const ub = await learner();
  await submit(a3.id, ub);
  const lesson1 = await db.one("SELECT id FROM items WHERE module_id = ? AND title LIKE '%lesson notes'", copies[0].id);
  await db.run('INSERT INTO item_progress (user_id, item_id) VALUES (?,?)', ub, lesson1.id);
  // class 2: three copies, progress only in the last one, which therefore stays
  const c2 = await db.all('SELECT id FROM modules WHERE course_id = ? AND day_no = 2 ORDER BY id', cid);
  const l2 = await db.one("SELECT id FROM items WHERE module_id = ? AND title LIKE '%lesson notes'", c2[0].id);
  await db.run('INSERT INTO item_progress (user_id, item_id) VALUES (?,?)', ub, l2.id);

  const r = await importer.removeDuplicates(cid);
  assert.equal(r.kept, 1, 'one extra copy kept because it holds learner work');
  const left = await db.all('SELECT id FROM modules WHERE course_id = ? AND day_no = 1 ORDER BY id', cid);
  assert.deepEqual(left.map((m) => m.id).sort(), [copies[1].id, copies[2].id].sort());
  assert.equal(await count('SELECT COUNT(*) AS n FROM quiz_attempts WHERE quiz_id = ?', q2.id), 2);
  assert.equal(await count('SELECT COUNT(*) AS n FROM submissions WHERE assignment_id = ?', a3.id), 1);
  // lesson progress of the dropped copy 1 now counts on the kept copy
  const kept = await db.one("SELECT id FROM items WHERE module_id = ? AND title LIKE '%lesson notes'", copies[1].id);
  assert.ok(await db.one('SELECT 1 AS x FROM item_progress WHERE user_id = ? AND item_id = ?', ub, kept.id));
  assert.equal(await count('SELECT COUNT(*) AS n FROM modules WHERE course_id = ? AND day_no = 2', cid), 1);
  assert.ok(await db.one('SELECT 1 AS x FROM item_progress WHERE user_id = ? AND item_id = ?', ub, l2.id), 'class 2 copy with progress kept');
});

test('every deleted learner record lands in the recycle bin and can be restored, with its quiz if that is gone too', async () => {
  const cid = await newCourse('Bin Course');
  await upload(cid, await makeDocx(guideBlocks(1)));
  const q = await db.one('SELECT id FROM quizzes WHERE course_id = ?', cid);
  const uid = await learner();
  const at = await attempt(q.id, uid, 90);
  await db.run("INSERT INTO quiz_violations (attempt_id, kind) VALUES (?, 'blur')", at);
  // what used to happen: attempt deleted, then the quiz
  await db.run('DELETE FROM quiz_attempts WHERE id = ?', at);
  await db.run('DELETE FROM quizzes WHERE id = ?', q.id);
  assert.equal(await count("SELECT COUNT(*) AS n FROM data_archive WHERE table_name = 'quiz_attempts' AND row_id = ?", String(at)), 1);
  assert.equal(await count("SELECT COUNT(*) AS n FROM data_archive WHERE table_name = 'quiz_questions' AND data->>'quiz_id' = ?", String(q.id)), 2, 'questions archived by cascade');

  const page = await admin.get('/admin/recycle-bin?table=quiz_attempts');
  assert.equal(page.status, 200);
  assert.match(page.text, /Class 1 quiz \(deleted\)/);
  assert.match(page.text, /90%/);
  const arch = await db.one("SELECT id FROM data_archive WHERE table_name = 'quiz_attempts' AND row_id = ?", String(at));
  const r = await admin.post('/admin/recycle-bin/restore', { ids: String(arch.id) });
  assert.match((await admin.follow(r)).text, /Restored 5 records/);
  const back = await db.one('SELECT * FROM quiz_attempts WHERE id = ?', at);
  assert.equal(back.pct, 90);
  assert.ok(await db.one('SELECT id FROM quizzes WHERE id = ?', q.id), 'quiz restored');
  assert.equal(await count('SELECT COUNT(*) AS n FROM quiz_questions WHERE quiz_id = ?', q.id), 2);
  assert.equal(await count('SELECT COUNT(*) AS n FROM quiz_violations WHERE attempt_id = ?', at), 1);
  // restoring twice does nothing
  const again = await safety.restore([arch.id]);
  assert.equal(again.restored, 0);
});

test('a resubmission keeps the earlier answer and file', async () => {
  const { a, uid } = await classWithWork('Versions Course');
  const s = await db.one('SELECT * FROM submissions WHERE assignment_id = ? AND user_id = ?', a.id, uid);
  await db.run("UPDATE submissions SET marks = 7, status = 'graded' WHERE id = ?", s.id);
  await db.run("UPDATE submissions SET text_answer = 'second try', marks = NULL, status = 'submitted' WHERE id = ?", s.id);
  const versions = await db.all("SELECT data FROM data_archive WHERE table_name = 'submissions' AND op = 'UPDATE' AND row_id = ? ORDER BY id", String(s.id));
  assert.equal(versions.length, 2);
  assert.equal(versions[0].data.text_answer, 'my answer');
  assert.equal(versions[1].data.marks, 7);
});

test('learner-data backup download contains attempts and submissions but no password hashes', async () => {
  await classWithWork('Backup Course');
  const r = await admin.get('/admin/backup/learner-data.json');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition') || '', /attachment/);
  const j = JSON.parse(r.text);
  assert.ok(j.tables.quiz_attempts.length >= 1);
  assert.ok(j.tables.submissions.length >= 1);
  assert.ok(j.tables.users.length >= 1);
  assert.doesNotMatch(r.text, /password_hash|\$2[aby]\$/);
});

test('an existing database with CASCADE foreign keys is switched to RESTRICT on start', async () => {
  await db.run('ALTER TABLE submissions DROP CONSTRAINT submissions_assignment_id_fkey');
  await db.run('ALTER TABLE submissions ADD CONSTRAINT submissions_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES assignments(id) ON DELETE CASCADE');
  const sql = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'safety.sql'), 'utf8');
  for (const stmt of sql.split(/^-- ;;$/m).map((s) => s.trim()).filter((s) => s.replace(/^--.*$/gm, '').trim())) await db.run(stmt);
  const c = await db.one("SELECT confdeltype FROM pg_constraint WHERE conname = 'submissions_assignment_id_fkey'");
  assert.equal(c.confdeltype, 'r');
});

test('stored files are read from the database once, then served from the local disk cache', async () => {
  const storage = require('../src/storage');
  const buf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(700 * 1024, 7)]);
  const { id } = await storage.saveFile(buf, 'cache-test.pdf', { allowed: ['pdf'] });
  const f = await storage.fileMeta(id);
  // remove the copy written on upload: the first read must come from the database and refill the cache
  for (const x of require('node:fs').readdirSync(storage.CACHE_DIR)) if (x.startsWith(`${id}-`)) require('node:fs').rmSync(require('node:path').join(storage.CACHE_DIR, x));
  const realAll = db.all;
  let chunkReads = 0;
  db.all = (sql, ...p) => { if (/file_chunks/.test(sql)) chunkReads++; return realAll(sql, ...p); };
  try {
    const a = await storage.readFile(id);
    const b = await storage.readFile(id);
    assert.ok(a.equals(buf) && b.equals(buf));
    assert.equal(chunkReads, 1, 'second read served from disk');
  } finally {
    db.all = realAll;
  }
  // a range request is served from disk with the right bytes
  const chunks = [];
  const res = new (require('node:stream').Writable)({ write(c, e, cb) { chunks.push(c); cb(); } });
  Object.assign(res, { headers: {}, statusCode: 200, set(h) { Object.assign(this.headers, h); return this; }, status(c) { this.statusCode = c; return this; } });
  await storage.streamFile(f, { method: 'GET', get: (h) => (h === 'range' ? 'bytes=600000-600009' : '') }, res);
  assert.equal(res.statusCode, 206);
  assert.ok(Buffer.concat(chunks).equals(buf.subarray(600000, 600010)));
  await storage.deleteFile(id);
  assert.ok(!require('node:fs').readdirSync(storage.CACHE_DIR).some((x) => x.startsWith(`${id}-`)), 'cache removed with the file');
});

test('database setting: NEON_DATABASE_URL wins, a mysql:// DATABASE_URL from the hosting panel is never used', () => {
  const keys = ['NEON_DATABASE_URL', 'PG_DATABASE_URL', 'DATABASE_URL'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    assert.deepEqual(db.databaseUrl(), { url: null, from: null, invalid: null });
    process.env.DATABASE_URL = 'mysql://u:p@localhost/db';
    assert.equal(db.databaseUrl().invalid, 'mysql');
    assert.equal(db.databaseUrl().url, null);
    process.env.NEON_DATABASE_URL = 'postgresql://u:p@ep-x.neon.tech/neondb?sslmode=require';
    assert.deepEqual(db.databaseUrl(), { url: process.env.NEON_DATABASE_URL, from: 'NEON_DATABASE_URL' });
    delete process.env.NEON_DATABASE_URL;
    process.env.DATABASE_URL = 'postgres://u:p@host/db';
    assert.equal(db.databaseUrl().from, 'DATABASE_URL');
  } finally {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});

test('file cache: by default it lives outside the app folder, so a redeploy does not empty it', () => {
  const path = require('node:path');
  const os = require('node:os');
  const storage = require('../src/storage');
  const saved = process.env.FILE_CACHE_DIR;
  try {
    delete process.env.FILE_CACHE_DIR;
    const dir = storage.pickCacheDir();
    const appRoot = path.resolve(__dirname, '..');
    assert.ok(!dir.startsWith(appRoot + path.sep), 'default cache is outside the app folder');
    assert.equal(dir, path.join(os.homedir(), '.mahfuzacademy', 'file-cache'));
    process.env.FILE_CACHE_DIR = 'off';
    assert.equal(storage.pickCacheDir(), null);
  } finally {
    if (saved === undefined) delete process.env.FILE_CACHE_DIR; else process.env.FILE_CACHE_DIR = saved;
  }
});
