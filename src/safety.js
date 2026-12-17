'use strict';
/**
 * Data safety: restore rows from the recycle bin (data_archive, filled by triggers in safety.sql)
 * and export a full learner-data backup.
 */

// table -> its foreign keys: [column, parent table, nullable (set to NULL when the parent is gone for good)]
const TABLES = {
  courses: [],
  modules: [['course_id', 'courses', false]],
  items: [['course_id', 'courses', false], ['module_id', 'modules', true], ['file_id', 'files', true]],
  quizzes: [['course_id', 'courses', false], ['module_id', 'modules', true]],
  quiz_questions: [['quiz_id', 'quizzes', false]],
  assignments: [['course_id', 'courses', false], ['module_id', 'modules', true]],
  class_sessions: [['course_id', 'courses', false]],
  quiz_attempts: [['quiz_id', 'quizzes', false], ['user_id', 'users', false]],
  quiz_violations: [['attempt_id', 'quiz_attempts', false]],
  submissions: [['assignment_id', 'assignments', false], ['user_id', 'users', false], ['file_id', 'files', true]],
  item_progress: [['item_id', 'items', false], ['user_id', 'users', false]],
  attendance: [['session_id', 'class_sessions', false], ['user_id', 'users', false]],
  certificates: [['course_id', 'courses', false], ['user_id', 'users', false]],
  enrollments: [['course_id', 'courses', false], ['user_id', 'users', false], ['order_id', 'orders', true]],
};
// rows that belong to a restored parent and come back with it
const CHILDREN = { quizzes: [['quiz_questions', 'quiz_id']], quiz_attempts: [['quiz_violations', 'attempt_id']] };
const LEARNER_TABLES = ['quiz_attempts', 'submissions', 'item_progress', 'attendance', 'certificates', 'enrollments'];

const keyOf = (table, data) => (table === 'item_progress' ? null : data.id);

async function exists(t, table, id) {
  return !!(await t.one(`SELECT 1 AS x FROM ${table} WHERE id = ?`, id));
}

/** Makes sure parent row `id` of `table` is live, restoring it from the bin if needed. Returns true when it is. */
async function ensure(t, table, id, out, depth) {
  if (id == null) return true;
  if (await exists(t, table, id)) return true;
  if (!TABLES[table] || depth > 6) return false;
  const a = await t.one('SELECT * FROM data_archive WHERE table_name = ? AND op = ? AND row_id = ? ORDER BY id DESC LIMIT 1', table, 'DELETE', String(id));
  if (!a) return false;
  const r = await restoreArchived(t, a, out, depth + 1);
  return r === 'restored';
}

/** Puts one archived (deleted) row back. Returns 'restored', 'exists' (a live row already has that key) or 'missing_parent'. */
async function restoreArchived(t, a, out = { restored: 0, skipped: 0 }, depth = 0) {
  const table = a.table_name;
  if (!TABLES[table] || a.op !== 'DELETE') return 'unsupported';
  const data = typeof a.data === 'string' ? JSON.parse(a.data) : { ...a.data };
  for (const [col, parent, nullable] of TABLES[table]) {
    if (data[col] == null) continue;
    if (await ensure(t, parent, data[col], out, depth)) continue;
    if (nullable) data[col] = null;
    else { out.skipped++; return 'missing_parent'; }
  }
  const r = await t.run(`INSERT INTO ${table} SELECT * FROM jsonb_populate_record(NULL::${table}, ?::jsonb) ON CONFLICT DO NOTHING`, JSON.stringify(data));
  await t.run('UPDATE data_archive SET restored_at = now() WHERE id = ?', a.id);
  if (!r.changes) { out.skipped++; return 'exists'; }
  out.restored++;
  for (const [child, col] of CHILDREN[table] || []) {
    const rows = await t.all(`SELECT * FROM data_archive WHERE table_name = ? AND op = 'DELETE' AND restored_at IS NULL AND data->>'${col}' = ? ORDER BY id`, child, String(keyOf(table, data)));
    for (const c of rows) await restoreArchived(t, c, out, depth + 1);
  }
  return 'restored';
}

/** Restores the given archive ids in one transaction. */
async function restore(ids) {
  const { tx } = require('./db');
  const out = { restored: 0, skipped: 0 };
  await tx(async (t) => {
    for (const id of ids) {
      const a = await t.one('SELECT * FROM data_archive WHERE id = ? AND restored_at IS NULL', id);
      if (a) await restoreArchived(t, a, out);
    }
  });
  return out;
}

/** Recycle-bin listing with a readable description of each learner record. */
async function list({ table = '', days = 90, restored = false, limit = 500 } = {}) {
  const { all } = require('./db');
  const tables = table && LEARNER_TABLES.includes(table) ? [table] : LEARNER_TABLES;
  const rows = await all(`SELECT a.*, u.name AS user_name, u.email AS user_email FROM data_archive a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.table_name IN (${tables.map(() => '?').join(',')}) AND a.archived_at > now() - make_interval(days => ?) ${restored ? '' : 'AND a.restored_at IS NULL'}
    ORDER BY a.id DESC LIMIT ?`, ...tables, Number(days) || 90, limit);
  // titles of quizzes / assignments / materials / classes, live or in the bin
  const want = { quizzes: new Set(), assignments: new Set(), items: new Set(), class_sessions: new Set(), courses: new Set() };
  const ref = { quiz_attempts: ['quiz_id', 'quizzes'], submissions: ['assignment_id', 'assignments'], item_progress: ['item_id', 'items'], attendance: ['session_id', 'class_sessions'], certificates: ['course_id', 'courses'], enrollments: ['course_id', 'courses'] };
  for (const r of rows) { const [col, tb] = ref[r.table_name]; if (r.data[col] != null) want[tb].add(String(r.data[col])); }
  const names = {};
  for (const [tb, set] of Object.entries(want)) {
    names[tb] = new Map();
    if (!set.size) continue;
    const ids = [...set];
    const live = await all(`SELECT id::text AS id, title FROM ${tb} WHERE id::text IN (${ids.map(() => '?').join(',')})`, ...ids);
    live.forEach((x) => names[tb].set(x.id, x.title));
    const gone = await all(`SELECT row_id AS id, data->>'title' AS title FROM data_archive WHERE table_name = ? AND row_id IN (${ids.map(() => '?').join(',')})`, tb, ...ids);
    gone.forEach((x) => { if (!names[tb].has(x.id)) names[tb].set(x.id, `${x.title} (deleted)`); });
  }
  return rows.map((r) => {
    const d = r.data;
    const [col, tb] = ref[r.table_name];
    const what = names[tb].get(String(d[col])) || `${tb} #${d[col]}`;
    let detail = '';
    if (r.table_name === 'quiz_attempts') detail = d.status === 'in_progress' ? 'in progress' : `${d.score ?? '-'}/${d.total ?? '-'} (${d.pct ?? '-'}%) ${d.passed ? 'passed' : 'not passed'}`;
    if (r.table_name === 'submissions') detail = `${d.status}${d.marks != null ? `, ${d.marks} marks` : ''}${d.text_answer ? `: ${String(d.text_answer).slice(0, 120)}` : ''}${d.file_id ? ' [file]' : ''}`;
    if (r.table_name === 'attendance' || r.table_name === 'enrollments' || r.table_name === 'certificates') detail = d.status || '';
    return { ...r, what, detail, when: d.submitted_at || d.completed_at || d.issued_at || d.enrolled_at || d.started_at || null };
  });
}

/** Every table that holds learner data or the course structure it belongs to (no password hashes, no file bytes). */
const EXPORT = {
  users: 'SELECT id, name, email, phone, created_at FROM users ORDER BY id',
  courses: 'SELECT id, title, slug, created_at FROM courses ORDER BY id',
  modules: 'SELECT id, course_id, title, day_no, position FROM modules ORDER BY id',
  items: 'SELECT id, course_id, module_id, title, kind, position FROM items ORDER BY id',
  quizzes: 'SELECT * FROM quizzes ORDER BY id',
  quiz_questions: 'SELECT * FROM quiz_questions ORDER BY id',
  assignments: 'SELECT * FROM assignments ORDER BY id',
  class_sessions: 'SELECT * FROM class_sessions ORDER BY id',
  enrollments: 'SELECT * FROM enrollments ORDER BY id',
  quiz_attempts: 'SELECT * FROM quiz_attempts ORDER BY id',
  submissions: 'SELECT * FROM submissions ORDER BY id',
  item_progress: 'SELECT * FROM item_progress ORDER BY user_id, item_id',
  attendance: 'SELECT * FROM attendance ORDER BY id',
  certificates: 'SELECT * FROM certificates ORDER BY id',
  files: "SELECT id, name, mime, kind, size_bytes, sha256, scope, owner_user_id, created_at FROM files WHERE scope = 'submission' ORDER BY id",
  data_archive: 'SELECT * FROM data_archive ORDER BY id',
  activities: 'SELECT * FROM activities ORDER BY id',
};

/** Writes a JSON backup to `res` table by table (keeps memory low). */
async function exportJson(write) {
  const { all } = require('./db');
  write(`{"exported_at":${JSON.stringify(new Date().toISOString())},"tables":{`);
  let first = true;
  for (const [name, sql] of Object.entries(EXPORT)) {
    const rows = await all(sql);
    write(`${first ? '' : ','}${JSON.stringify(name)}:${JSON.stringify(rows)}`);
    first = false;
  }
  write('}}');
}

/** Counts used by the dashboard of the backup page. */
async function stats() {
  const { one } = require('./db');
  return one(`SELECT (SELECT COUNT(*) FROM quiz_attempts) AS attempts, (SELECT COUNT(*) FROM submissions) AS submissions,
    (SELECT COUNT(*) FROM item_progress) AS progress, (SELECT COUNT(*) FROM attendance) AS attendance,
    (SELECT COUNT(*) FROM data_archive WHERE restored_at IS NULL AND op = 'DELETE' AND table_name IN ('quiz_attempts','submissions','item_progress','attendance','certificates','enrollments')) AS in_bin,
    (SELECT COUNT(*) FROM data_archive WHERE op = 'UPDATE') AS versions,
    (SELECT value FROM settings WHERE key = 'last_backup_export') AS last_export`);
}

module.exports = { restore, restoreArchived, list, exportJson, stats, LEARNER_TABLES, TABLES };
