# Blog agents: how a post gets written, reviewed and published

Every 3 days a scheduled Claude session runs this pipeline. Run it by hand the same way.

1. **Writer** (`.claude/agents/blog-writer.md`) takes the first unchecked topic in `content/blog/TOPICS.md` and writes
   `content/blog/<publish_at>-<slug>.md` (front matter + Markdown) and a cover `public/img/blog/<slug>.jpg`
   (`scripts/blog-cover.py`). It leaves `review: pending`.
2. **Checker**: `node scripts/blog-check.js content/blog/<file>.md` enforces the SEO rules (keyword placement, lengths,
   unique slug and keyword, 1000-2200 words, 4+ headings, 3+ valid internal links, cover under 350 KB).
3. **Reviewer** (`.claude/agents/blog-reviewer.md`) checks facts, safety, usefulness, SEO and voice; fixes small things;
   sets `review: approved` or `review: changes`. Changes go back to the writer (at most 2 rounds; otherwise the post is skipped
   and the log says why).
4. **Publish**: tick the topic in TOPICS.md, add a row to `content/blog/LOG.md`, run the tests, commit, push to the deploy branch.
5. **Go live**: when the app starts after the deploy, `src/blog-queue.js` adds every approved article it has not added before.
   A post goes live at 09:00 Bangladesh time on its `publish_at` date (immediately if the date has passed). After that the post
   belongs to Admin → Blog: edits there are kept, and a post deleted there is not added again.
6. **Confirm**: fetch `https://mahfuzacademy.site/blog/<slug>`; when it answers 200, mark the log row `live`.

To stop the schedule, delete or pause the scheduled task "MahfuzAcademy blog post every 3 days" in Claude. To skip a topic,
tick it in TOPICS.md with a note. To pull a post before it goes live, set `review: pending` in its file and push.
