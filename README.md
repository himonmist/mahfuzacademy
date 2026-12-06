# MahfuzAcademy

Online, in-person and blended training platform for Bangladesh, built for MD Hasan Mahfuz's programs
(AI for professionals, doctors and government officers, software architecture & agile, freelancing).

**Stack:** Node.js 22 · Express 5 · EJS · PostgreSQL (Neon) · SSLCommerz · no front-end framework.

## Features

**Learners**
- Sign up with name + email (mobile optional), password reset by email
- Course catalogue with filters: online / in-person / blended, category, level, free / paid, search
- Free enrollment, or paid via SSLCommerz (card, bKash, Nagad, Rocket, net banking) or manual bKash/Nagad TrxID; coupons and sale prices
- Udemy-style course player: PDF (protected viewer), video upload, YouTube/Vimeo/Bunny embeds, Word documents, text lessons, links
- Materials are view-only: no download, streamed only into the player, name watermark, print blocked
- Day-by-day modules unlock when the trainer opens them or on a release date
- Assignments per module (text + PDF/Word/image upload), marked by the trainer with feedback
- Proctored quizzes per module and a final exam (see below)
- Progress tracker with an evaluation score (completion 50%, quizzes 30%, assignments 20%) and a recommended next plan
- After the access period ends the course becomes view-only (or locked, per course)
- QR-verifiable PDF certificates (on completion, final quiz, both, or attendance, per course), public verify page
- Per-course certificate design (Classic / Logo left / Colourful templates, colours, wording, signature) showing total hours, start and end date, total days or months, organizer name + logo and sponsor names + logos
- eBook & course material store with a protected online reader, personal library, wishlist, reviews, announcements

**Quiz integrity**
- Questions and options shuffled per learner; optional random subset from a question bank
- Correct answers never sent to the browser before submission
- Attempt bound to the browser session that started it; a second device/session is refused and logged
- Server-side timer (30s grace); time-up auto-submits saved answers
- Full-screen gate; tab switching, leaving full screen, copy/paste, right-click, screenshot keys, dev tools, split screen and second tabs are detected, the screen is blurred and the event logged
- Auto-submit after N integrity events (per quiz); limited attempts; admin proctoring log and "void attempt"
- Honest limit: no website can stop a photo taken with a second phone or AI on another device. Randomisation, short timers, watermarks and the review log are the mitigations.

**Admin** (`/admin`)
- Dashboard (revenue, enrollments, payments to verify, assignments to grade, flagged attempts)
- Courses: delivery mode, venue, schedule, dates, total hours, organizer + logo, up to 6 sponsors + logos, access days, seats, price, completion threshold %, certificate rule
- Modules/days: open/close, release dates, ordering; materials (upload/link), quizzes (bulk import), assignments
- Import a full curriculum from a Word (.docx) course guide: classes → modules, lesson notes, trainer-only guides, assignments and quizzes with answer keys (no dates; admin schedules)
- Grading queue, learner progress per course, CSV export, manual enrollment, extend access, issue/revoke certificates
- Orders (approve manual payments, refunds), coupons, eBooks, categories, users (block), reviews, site settings, activity log, email outbox

## Security
- CSP with per-request nonce, X-Frame-Options DENY, HSTS (with `COOKIE_SECURE=true`), nosniff, strict referrer policy
- CSRF tokens on every POST (rotated at login); SameSite=Lax, HttpOnly signed session cookie
- bcrypt passwords, login throttling, sessions revoked on password change or block
- Parameterised SQL everywhere; HTML output escaped; lesson/Word HTML sanitised with an allow-list
- Uploads checked by magic bytes (PDF, DOCX, MP4/WebM, images), stored in Postgres, served with `sandbox` CSP
- Payments are only trusted after SSLCommerz's server-side validation API (amount, currency, transaction, risk); fulfilment is idempotent
- Ownership checks on every order, attempt, submission, certificate and media request (covered by tests)

## Development

```bash
npm install
npm run dev        # http://localhost:3000, embedded Postgres (PGlite) in ./data, no setup needed
npm run seed       # demo courses, quizzes, eBooks
npm test           # unit + HTTP integration/security tests
```

Without `ADMIN_PASSWORD`, the first start prints a generated admin password. Without SSLCommerz keys,
a test payment page is used in development (never in production).

## Deploy

See [HOSTINGER.md](HOSTINGER.md). Tests must pass in GitHub Actions before code reaches the `production` branch.
