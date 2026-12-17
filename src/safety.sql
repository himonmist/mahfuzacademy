-- Data-safety layer, run after schema.sql on every start (idempotent).
-- Statements are separated by lines that read exactly: -- ;;

-- 1. Copy every deleted row (also rows removed by ON DELETE CASCADE) into data_archive.
CREATE OR REPLACE FUNCTION ma_archive_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE j jsonb := to_jsonb(OLD) - 'password_hash' - 'reset_token';
BEGIN
  INSERT INTO data_archive (table_name, op, row_id, user_id, data)
  VALUES (TG_TABLE_NAME, TG_OP, COALESCE(j->>'id', j->>'item_id', j->>'product_id'), NULLIF(j->>'user_id', '')::int, j);
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$
-- ;;
-- 2. Keep the earlier version of a submission whenever its answer, file, marks or feedback change.
CREATE OR REPLACE FUNCTION ma_archive_submission_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.text_answer IS DISTINCT FROM NEW.text_answer OR OLD.file_id IS DISTINCT FROM NEW.file_id
     OR OLD.marks IS DISTINCT FROM NEW.marks OR OLD.feedback IS DISTINCT FROM NEW.feedback
     OR OLD.assignment_id IS DISTINCT FROM NEW.assignment_id THEN
    INSERT INTO data_archive (table_name, op, row_id, user_id, data)
    VALUES ('submissions', 'UPDATE', OLD.id::text, OLD.user_id, to_jsonb(OLD));
  END IF;
  RETURN NEW;
END $$
-- ;;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['quiz_attempts','quiz_violations','submissions','item_progress','attendance','certificates',
    'enrollments','reviews','library','orders','users','quizzes','quiz_questions','assignments','modules','items','class_sessions','courses']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS ma_archive_delete ON %I', t);
    EXECUTE format('CREATE TRIGGER ma_archive_delete AFTER DELETE ON %I FOR EACH ROW EXECUTE FUNCTION ma_archive_row()', t);
  END LOOP;
  DROP TRIGGER IF EXISTS ma_archive_update ON submissions;
  CREATE TRIGGER ma_archive_update BEFORE UPDATE ON submissions FOR EACH ROW EXECUTE FUNCTION ma_archive_submission_change();
END $$
-- ;;
-- 3. Learner quiz attempts and assignment submissions can no longer be removed by deleting their quiz or assignment:
--    the database refuses the delete (ON DELETE RESTRICT) instead of silently cascading.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.conname, c.conrelid::regclass::text AS tbl, a.attname AS col, c.confrelid::regclass::text AS ref
    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confdeltype <> 'r'
      AND ((c.conrelid = 'quiz_attempts'::regclass AND a.attname = 'quiz_id')
        OR (c.conrelid = 'submissions'::regclass AND a.attname = 'assignment_id'))
  LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', r.tbl, r.conname);
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES %I(id) ON DELETE RESTRICT', r.tbl, r.conname, r.col, r.ref);
  END LOOP;
END $$
