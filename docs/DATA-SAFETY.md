# Learner data safety: root cause, recovery and backup plan

## 1. What happened (root cause)

Learner quiz attempts and assignment submissions were stored correctly when learners submitted them. They were removed later as a side effect of admin actions on course content.

In the database, every quiz attempt was linked to its quiz, and every submission to its assignment, with `ON DELETE CASCADE`. When a quiz or an assignment was deleted, Postgres silently deleted every learner's attempt or submission for it. Nothing was logged for the learner rows.

Three admin actions deleted quizzes and assignments:

| Admin action | What it did to learner work |
|---|---|
| **Import curriculum** with "Replace existing classes" | Deleted each existing class with its quiz and assignment, then created new ones. Every attempt and submission in the old class was lost. |
| **Remove duplicates** (after the same guide was imported 3 times) | Kept the copy of each class with the most activity and deleted the other copies. Learners who had used a different copy lost their work. |
| **Delete** a class (module), quiz, assignment or course | Deleted everything learners had submitted in it. |

The activity log (`activities` table) records when each admin action ran (`curriculum_import`, `curriculum_dedupe`, `module_delete`, `course_delete`) and when each learner submitted (`quiz_submit`, `assignment_submit`). Compare the two to see which action removed which learner's work.

## 2. What is now in place (so this cannot happen again)

1. **The database refuses the delete.** Quiz attempts and submissions now use `ON DELETE RESTRICT`. A quiz or assignment that any learner has used cannot be deleted by any code path, including a manual SQL delete. Existing databases are switched over automatically on start (`src/safety.sql`).
2. **The app explains it.** Deleting a class, quiz, assignment or course that has learner work is refused, and the message tells the admin to unpublish or archive it instead.
3. **Re-import is safe.** "Replace existing classes" skips any class in which learners have submitted work, and reports how many it kept.
4. **Remove duplicates is safe.** A duplicate copy that holds learner attempts or submissions is never deleted. Completed-material progress on a dropped copy is moved to the copy that stays.
5. **Recycle bin for everything.** Database triggers copy every deleted row into `data_archive`, including rows removed by a cascade. This covers quiz attempts, submissions, progress, attendance, certificates, enrollments, users, and course content (quizzes, questions, assignments, classes, materials). The admin page **Recycle bin & backups** lists the deleted learner records and restores them with one click. If a quiz or class is also gone, it is restored first.
6. **Submission history.** When a learner resubmits, or an assignment is re-marked, the earlier version (answer, file, marks, feedback) is kept in `data_archive`. Old uploaded files are no longer deleted on resubmit.
7. **Backups outside the database:**
   - **Admin download:** *Recycle bin & backups → Download learner data backup* gives one JSON file with all learner data. Download it weekly, and before any import or clean-up, and keep it in Google Drive.
   - **Nightly encrypted dump:** `.github/workflows/db-backup.yml` takes a `pg_dump` every night at 03:07 Dhaka time, encrypts it, and keeps it for 90 days. It needs two repository secrets: `DATABASE_URL` and `BACKUP_PASSPHRASE`. GitHub runs scheduled workflows only from the repository's default branch, so this file must be on that branch.
   - **Neon point-in-time restore:** the free plan keeps only 6 hours of history. The Launch plan keeps 7 days and Scale keeps 30 days. Upgrading turns "lost" into "restore to 5 minutes before" for a whole week.

## 3. How to recover data that is already lost

Work through these in order and stop as soon as the data is back.

1. **Neon time travel (losses less than 6 hours old on the free plan).** In the Neon console, go to *Branches → Create branch*. Choose "from a point in time" just before the deletion, then read or copy the missing rows from that branch. The original database is not changed.
2. **Recycle bin (anything deleted after this release).** Open *Admin → Recycle bin & backups*, filter by type and date, tick the records, and click *Restore selected*.
3. **Nightly backup or JSON download.** Download the artifact from *GitHub → Actions → Database backup*, then decrypt and restore it into a new Neon branch, never into production:
   ```bash
   gpg --decrypt mahfuzacademy-YYYY-MM-DD-HHMM.dump.gpg > db.dump
   ```
   ```bash
   pg_restore --no-owner --dbname "$NEW_BRANCH_URL" db.dump
   ```
   Then copy the missing rows across.
4. **Losses from before this release.**
   - **Activity log:** each `quiz_submit` entry holds the learner, the quiz title, the score (`3/5 (60%) PASSED`) and the time. Each `assignment_submit` entry holds the learner, the assignment and the time. From these, rebuild the evaluation report, or re-create attempt rows with the logged score.
   - **Uploaded files:** files that learners attached to submissions were not deleted. They are in `files` with `scope = 'submission'`, and the learner id is in `owner_user_id`. Files no longer linked to any submission are the attachments of lost submissions. They can be re-linked to the new assignment for the same class.
   - **Ask affected learners** to resubmit the assignments that are not covered above. The activity log shows exactly who submitted what.

## 4. Admin routine

- Before importing a guide or removing duplicates, download the learner data backup.
- To retire a quiz, assignment or class, **unpublish** or close it. Do not delete it.
- Once a week, check *Recycle bin & backups* and the latest *Database backup* run in GitHub Actions.

## 5. Staying inside Neon's free plan (5 GB network transfer a month)

On the free plan, a project that uses up its 5 GB of monthly network transfer has its database **suspended until the next billing period**. The whole site stops working, though no data is deleted. Every byte the app reads from Neon counts.

- **Uploaded files are cached on the web server.** PDFs, submissions and logos live in the database (`file_chunks`, most of its 37 MB). The app now reads each file from Neon once, keeps a copy in `data/file-cache/` on the server, and serves every later view from there. Before this change, every PDF page view re-sent the file from Neon in 512 KB pieces. That was almost all of the 4.1 GB used in December. Set `FILE_CACHE_DIR` to move the cache, or `off` to disable it.
- **Logos are cached by browsers** for a week. Their content never changes under the same id.
- **The nightly backup skips uploaded file contents.** The full backup, including files, runs once a week, on Sunday UTC (Monday 03:07 Dhaka), or whenever you run the workflow by hand.
- **Check usage** in the Neon console under *Project → Usage*. Neon emails at 80% and 100%.
- **If it fills up anyway:** upgrade to the Launch plan. It has no monthly minimum, includes 500 GB of transfer, and charges for compute by usage. Alternatively, move file storage to Cloudflare R2, which has 10 GB free and no egress fees.

## 6. If the site shows "Internal Server Error"

Open https://mahfuzacademy.site/healthz. It shows `"ok":true` when the database is reachable. Otherwise it shows `database_url`, the type of address the app was given, and `error`, the kind of failure.

- **`"database_url":"mysql"` or `"missing"`:** Hostinger can set `DATABASE_URL` itself when a MySQL database is linked to the site. Add a variable named **`NEON_DATABASE_URL`** with the Neon string that starts with `postgresql://`. The app always prefers that name and ignores a MySQL `DATABASE_URL`. Redeploy afterwards.
- **A Neon error code with `"database_url":"postgresql"`:** Neon is down or paused, for example at the monthly transfer limit. Check the Neon console.

## 7. File cache and Neon transfer

Uploaded files are cached on the Hostinger server's disk in `~/.mahfuzacademy/file-cache`, in the server user's home folder. This is outside the app folder, so a redeploy does not empty it. Until January 2027 the cache sat inside the app folder, and every deploy wiped it, so each deploy pulled every file from Neon again. `/healthz` shows `file_cache.where` and the number of cached files. To choose another folder, set `FILE_CACHE_DIR`; to turn the cache off, set it to `off`.
