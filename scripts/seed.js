'use strict';
/**
 * Demo content for MahfuzAcademy, based on MD Hasan Mahfuz's programs (hasanmahfuz.site).
 * Safe to run more than once: it does nothing when courses already exist, unless run with --force
 * on an empty-ish database. Usage:  npm run seed
 */
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const db = require('../src/db');
const storage = require('../src/storage');
const util = require('../src/util');

const CATS = [
  ['AI for Professionals', '🤖', '#0E7C86'],
  ['AI for Doctors', '🩺', '#FF4FA3'],
  ['Govt & Leadership', '🏛️', '#1D5FAF'],
  ['Software Architecture & Agile', '🧩', '#7C3AED'],
  ['Pharma & Sales', '💊', '#E8732A'],
  ['Freelancing & Careers', '🚀', '#16a34a'],
];

/** A small, real PDF so demo materials and eBooks open in the protected viewer. */
async function makePdf(title, pages) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  pages.forEach((text, i) => {
    const p = doc.addPage([595, 842]);
    p.drawRectangle({ x: 0, y: 782, width: 595, height: 60, color: rgb(0.055, 0.486, 0.525) });
    p.drawText('MahfuzAcademy', { x: 40, y: 805, size: 16, font: bold, color: rgb(0.78, 0.94, 0.235) });
    p.drawText(title.slice(0, 60), { x: 40, y: 740, size: 20, font: bold, color: rgb(0.06, 0.125, 0.12) });
    let y = 700;
    for (const para of String(text).split('\n')) {
      const words = para.split(' ');
      let line = '';
      for (const w of words) {
        if ((line + ' ' + w).length > 85) { p.drawText(line, { x: 40, y, size: 12, font }); y -= 18; line = w; } else line = line ? line + ' ' + w : w;
      }
      if (line) { p.drawText(line, { x: 40, y, size: 12, font }); y -= 18; }
      y -= 8;
    }
    p.drawText(`Page ${i + 1} of ${pages.length}`, { x: 480, y: 30, size: 9, font, color: rgb(0.4, 0.4, 0.4) });
  });
  return Buffer.from(await doc.save());
}

async function pdfFile(title, pages) {
  const r = await storage.saveFile(await makePdf(title, pages), util.slugify(title) + '.pdf', { allowed: ['pdf'] });
  if (r.error) throw new Error(r.error);
  return r.id;
}

const Q = (question, options, correct, explanation) => ({ question, options, correct, explanation });

// The flagship example course: day-by-day classes, a daily quiz and assignment, and a final exam.
const FREELANCER_DAYS = [
  {
    title: 'Freelancing mindset & choosing your niche', text: '<h2>Why AI changes freelancing</h2><p>Clients now expect faster delivery and higher quality. Freelancers who use AI well deliver in hours what used to take days. In this class you will pick a niche where your skills, market demand and AI leverage overlap.</p><ul><li>Skill × demand × AI leverage</li><li>Researching gigs on Upwork, Fiverr and LinkedIn</li><li>Writing your one-line positioning statement</li></ul>',
    quiz: [Q('What is the best way to choose a freelancing niche?', ['Pick whatever pays the most this week', 'Overlap your skills, market demand and where AI gives you leverage', 'Copy a famous freelancer', 'Offer every service'], 1, 'A focused niche where you have skill and real demand converts best.'),
      Q('Which statement is a strong positioning line?', ['I do everything', 'I help Bangladeshi SMEs launch AI-powered Facebook ad campaigns in 48 hours', 'Hire me please', 'Cheap and fast'], 1),
      Q('Where can you validate demand for a gig?', ['Only by asking friends', 'Marketplace search results, job posts and competitor reviews', 'Guessing', 'TV ads'], 1)],
    assignment: 'Write your niche and positioning statement, list 3 competitor profiles you studied and what you will do better.',
  },
  {
    title: 'Prompt engineering for client work', text: '<h2>The R-T-C-F prompt pattern</h2><p>Role, Task, Context, Format. A clear prompt gives clear output. We practise prompts for writing, research, design briefs and code.</p><ul><li>Few-shot examples</li><li>Iterating and critiquing outputs</li><li>Building a personal prompt library</li></ul>',
    quiz: [Q('In the R-T-C-F pattern, what does C stand for?', ['Code', 'Context', 'Client', 'Cost'], 1),
      Q('What is few-shot prompting?', ['Using very short prompts', 'Giving the model a few examples of the output you want', 'Asking many models at once', 'Prompting without context'], 1),
      Q('What should you do with an AI draft before sending it to a client?', ['Send it as is', 'Review, fact-check and edit it to your quality standard', 'Delete it', 'Translate it twice'], 1, 'You are accountable for every deliverable.')],
    assignment: 'Create 5 reusable prompts for your niche (with role, task, context and format) and show one before/after output.',
  },
  {
    title: 'Building a portfolio and profile that wins', text: '<h2>Portfolio first, proposals second</h2><p>Clients buy proof. Use AI to produce 3 sample projects in your niche, then write a profile that speaks to client outcomes.</p>',
    quiz: [Q('What do clients look for first on a profile?', ['Your hobbies', 'Proof of results relevant to their problem', 'A long biography', 'Your age'], 1),
      Q('How many strong portfolio samples should you start with?', ['0', 'About 3 focused samples', '50', 'Only one huge project'], 1),
      Q('Is it acceptable to present AI-generated work as fully hand-made when a client asks?', ['Yes', 'No — be transparent about your process', 'Only on weekends', 'If nobody checks'], 1)],
    assignment: 'Publish or mock up your profile headline, overview and 3 portfolio samples. Share the link or a PDF.',
  },
  {
    title: 'Proposals, pricing and client communication', text: '<h2>Proposals that get replies</h2><p>Personalise the first two lines, show you understood the problem, offer a small first step. Price by value, not by hour.</p>',
    quiz: [Q('What should the first two lines of a proposal do?', ['Introduce your family', "Show you understood the client's specific problem", 'List all your skills', 'Ask for payment'], 1),
      Q('Value-based pricing means…', ['Charging the lowest price', 'Pricing by the outcome and value to the client', 'Charging per word only', 'Free work'], 1),
      Q('A client asks for a big change outside the agreed scope. You should…', ['Do it silently for free', 'Agree a scope change and price in writing', 'Ignore the message', 'Cancel the contract'], 1)],
    assignment: 'Write a proposal for a real job post in your niche (paste the post) and explain your price.',
  },
  {
    title: 'AI tools for delivery: automate the boring parts', text: '<h2>Your AI delivery stack</h2><p>Writing assistants, image and video tools, spreadsheet automations, and no-code workflows. We build one end-to-end automated delivery.</p>',
    quiz: [Q('Which task is a good candidate for automation?', ['Repeated weekly report formatting', 'Building client trust', 'Choosing your niche', 'Negotiating price'], 0),
      Q('Before uploading client data to an AI tool you should…', ['Check the contract and remove confidential data', 'Upload everything', 'Post it publicly', 'Email it to friends'], 0, 'Data privacy is a professional duty.'),
      Q('No-code workflow tools mainly help you…', ['Connect apps and automate steps without programming', 'Design logos', 'Pay taxes', 'Write contracts'], 0)],
    assignment: 'Automate one repeated task in your workflow. Describe the before/after time and attach screenshots.',
  },
  {
    title: 'Getting paid, taxes and growing to an agency', text: '<h2>From freelancer to business</h2><p>Payoneer, bank transfers and local wallets; keeping records; NBR basics; hiring your first helper and building systems.</p>',
    quiz: [Q('Why keep records of every payment?', ['For taxes, disputes and planning', 'It is not needed', 'Only for fun', 'To show friends'], 0),
      Q('A good first step to scale is…', ['Document your process so others can help', 'Raise prices 10× overnight', 'Stop answering clients', 'Accept every job'], 0),
      Q('What protects you in a payment dispute?', ['Clear written scope, milestones and messages on the platform', 'Phone calls only', 'Nothing', 'Social media posts'], 0)],
    assignment: 'Draft your 90-day plan: target income, services, prices, weekly outreach and one system you will build.',
  },
];
const FREELANCER_FINAL = [
  Q('The R-T-C-F prompt pattern stands for…', ['Role, Task, Context, Format', 'Read, Type, Copy, Finish', 'Rate, Time, Cost, Fee', 'Run, Test, Check, Fix'], 0),
  Q('Which is the strongest proposal opening?', ["Hi, I'm new here", 'I read your post: you need 20 product descriptions in Bangla and English by Friday — here is a sample for your first product', 'Please hire me', 'I have 10 years experience in everything'], 1),
  Q('Value-based pricing is based on…', ['The hours spent only', 'The value of the outcome to the client', 'The cheapest competitor', 'A random number'], 1),
  Q('When should you be transparent about using AI?', ['Never', 'When the client asks or the contract requires it, and always about quality responsibility', 'Only when caught', 'Only on Fiverr'], 1),
  Q('Which item does NOT belong in a winning profile?', ['Client-focused headline', 'Relevant portfolio samples', 'Unverifiable fake reviews', 'Clear service packages'], 2),
  Q('What should you do before putting client data into an AI tool?', ['Check confidentiality and remove sensitive data', 'Nothing', 'Share it on social media', 'Ask a friend'], 0),
  Q('A scope change request should be handled by…', ['Agreeing the change and price in writing', 'Doing it free silently', 'Blocking the client', 'Ignoring it'], 0),
  Q('A good niche sits where…', ['Your skills, market demand and AI leverage overlap', 'Nobody is buying', 'Competition is zero and demand is zero', 'Your friends work'], 0),
  Q('Which is a sensible way to scale?', ['Document processes and delegate', 'Accept every job at any price', 'Stop delivering', 'Avoid all tools'], 0),
  Q('Few-shot prompting means…', ['Providing examples of the desired output', 'Using one word', 'Prompting quickly', 'Never iterating'], 0),
];

const COURSES = [
  {
    cat: 'Freelancing & Careers', title: 'AI-Driven Freelancing Bootcamp', subtitle: 'Earn online with AI: niche, portfolio, proposals, delivery and payments — in 6 practical classes',
    level: 'Beginner', mode: 'online', price: 2500, sale: 1500, featured: 1, thumbnail: 'AI Training Program in Malaysia.jpeg', duration: '6 classes · 2 months access', access: 60,
    schedule: 'New class every 2 days · self-paced within the batch', cert: 'both', completion: 100, flagship: true,
    outcomes: 'Choose a profitable niche\nWrite prompts that produce client-ready work\nBuild a portfolio and profile that wins jobs\nWrite proposals and price by value\nAutomate delivery with AI tools\nGet paid safely and plan your growth',
    requirements: 'A laptop or smartphone with internet\nBasic English reading\nA free ChatGPT, Claude or Gemini account',
    audience: 'Students and fresh graduates\nJob holders who want side income\nAnyone starting on Upwork, Fiverr or LinkedIn',
    description: 'A hands-on bootcamp where every class has a short lesson, a practical assignment checked by the trainer and a proctored quiz. Finish all classes and pass the final exam to earn a QR-verified certificate.',
  },
  {
    cat: 'Govt & Leadership', title: 'AI for Procurement Management', subtitle: 'Practical generative AI for public procurement officers — e-GP, evaluation, contract management',
    level: 'Intermediate', mode: 'physical', price: 6000, featured: 1, thumbnail: 'ADB-Govt Officer Training-01.jpeg', duration: '3 days in-person', venue: 'NAPD, Nilkhet, Dhaka', schedule: '9:30 am – 4:30 pm', cert: 'attendance', completion: 80, classes: 3, attendMin: 100,
    outcomes: 'Draft procurement documents with AI safely\nSummarise and compare bids\nBuild checklists for evaluation committees\nUnderstand risks, bias and data security', audience: 'Government procurement officers\nProject directors and PMU staff',
    description: 'The program delivered for 30+ batches at the National Academy for Planning and Development, now open for registration. Course handouts and practice files are available online after each session.',
  },
  {
    cat: 'AI for Doctors', title: 'SmartDoc AI: Practical AI for Physicians', subtitle: 'Literature review, clinical documentation, patient education and research with AI — responsibly',
    level: 'All levels', mode: 'hybrid', price: 5000, sale: 3500, featured: 1, thumbnail: 'DMC-001.jpeg', duration: '4 weeks · 2 in-person workshops', venue: 'Dhaka Medical College / online', schedule: 'Fridays 10 am – 1 pm', cert: 'final_quiz', completion: 90, classes: 4, attendMin: 75,
    outcomes: 'Use AI for faster literature reviews\nCreate patient education material in Bangla\nAccelerate research writing ethically\nKnow the limits and risks of AI in medicine', audience: 'Doctors, residents and medical students',
    description: 'Built from HaematoMind AI, OptiMind AI, EndoNext AI and SmartDoc AI workshops delivered with Bangladesh medical societies.',
  },
  {
    cat: 'Software Architecture & Agile', title: 'Software Architecture & Agile (B-TopSE)', subtitle: 'JICA-certified curriculum: architecture styles, quality attributes, Scrum in practice',
    level: 'Advanced', mode: 'hybrid', price: 12000, featured: 0, thumbnail: 'Training Session for Software Architecture Course for Jica Project .jpg', duration: '8 weeks', venue: 'BASIS, Dhaka', schedule: 'Saturdays 3–6 pm', cert: 'both', completion: 100, classes: 8, attendMin: 75,
    outcomes: 'Design with quality attributes in mind\nDocument architecture with views and ADRs\nRun Scrum events effectively\nEvaluate architectures with ATAM', audience: 'Software engineers and tech leads',
    description: 'Based on the JICA B-TopSE program delivered with BCC and BASIS, taught by a JICA-certified trainer.',
  },
  {
    cat: 'Pharma & Sales', title: 'PHARMA AI EDGE for Sales Teams', subtitle: 'AI for medical representatives and managers: detailing, territory planning and reporting',
    level: 'Beginner', mode: 'online', price: 0, featured: 1, thumbnail: 'Renata_Sales_AI Training_01.jpeg', duration: '5 lessons · 30 days access', access: 30, cert: 'completion', completion: 100,
    outcomes: 'Prepare product detailing notes with AI\nPlan territories and doctor calls\nWrite daily reports in minutes', audience: 'Medical promotion officers\nSales managers in pharma',
    description: 'A free introduction based on workshops with Opsonin, Renata and Popular Pharma.',
  },
  {
    cat: 'AI for Professionals', title: 'Practical AI for NGO Professionals', subtitle: 'Proposal writing, reporting, M&E and communication with AI tools',
    level: 'Beginner', mode: 'online', price: 1500, featured: 0, thumbnail: 'blast-001.jpeg', duration: '4 classes', access: 45, cert: 'completion', completion: 100,
    outcomes: 'Write donor proposals faster\nSummarise field reports\nCreate social media content in Bangla', audience: 'NGO and development sector staff',
    description: 'Adapted from the program delivered for BLAST and partner organisations.',
  },
];

const PRODUCTS = [
  { title: 'The Prompt Playbook for Bangladeshi Professionals', kind: 'ebook', price: 350, sale: 250, pages: 3, cover: 'Gen-AI_leadership-01.jpeg', description: '120+ ready-to-use prompts for office work, government, healthcare and freelancing, with Bangla examples.' },
  { title: 'AI Freelancing Starter Kit', kind: 'material', price: 200, pages: 2, cover: 'Team Picture.jpeg', course: 'AI-Driven Freelancing Bootcamp', description: 'Proposal templates, pricing calculator guide and a 90-day planner used in the bootcamp.' },
  { title: 'Generative AI & Leadership — Executive Brief', kind: 'ebook', price: 0, pages: 2, cover: 'ISACA-01.jpeg', description: 'A free brief on AI strategy, governance and risk for leaders.' },
];

async function seed({ force = false, log = console.log } = {}) {
  await db.ready();
  const { one, insert, run } = db;
  if (!force && (await one('SELECT COUNT(*) AS n FROM courses')).n > 0) { log('Courses already exist; nothing to do.'); return { skipped: true }; }
  const today = util.today();
  const catId = {};
  for (const [i, [name, icon, color]] of CATS.entries()) {
    await run('INSERT INTO categories (name, slug, icon, color, position) VALUES (?,?,?,?,?) ON CONFLICT (slug) DO NOTHING', name, util.slugify(name), icon, color, i);
    catId[name] = (await one('SELECT id FROM categories WHERE slug = ?', util.slugify(name))).id;
  }
  const courseIds = {};
  for (const c of COURSES) {
    const slug = util.slugify(c.title);
    if (await one('SELECT 1 AS x FROM courses WHERE slug = ?', slug)) continue;
    const start = c.mode === 'online' && !c.flagship ? null : util.addDays(today, c.flagship ? -2 : 14);
    const id = await insert(`INSERT INTO courses (title, slug, subtitle, description, outcomes, requirements, audience, category_id, level, delivery_mode, venue, schedule_text,
      start_date, end_date, duration_text, access_days, price, sale_price, thumbnail, status, featured, completion_pct, cert_rule, reg_open)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'published',?,?,?,1)`,
    c.title, slug, c.subtitle, c.description, c.outcomes || null, c.requirements || null, c.audience || null, catId[c.cat], c.level, c.mode, c.venue || null, c.schedule || null,
    start, start && c.access ? util.addDays(start, c.access) : start ? util.addDays(start, 30) : null, c.duration, c.access || null, c.price, c.sale ?? null, c.thumbnail, c.featured, c.completion, c.cert);
    courseIds[c.title] = id;
    if (c.classes) {
      await run('UPDATE courses SET total_classes = ?, attendance_min_pct = ? WHERE id = ?', c.classes, c.attendMin || 0, id);
      await require('../src/attendance').syncSessions(id, c.classes);
    }

    if (c.flagship) {
      const intro = await insert('INSERT INTO items (course_id, module_id, title, kind, body, duration_min, is_preview, required, position) VALUES (?,?,?,?,?,?,1,0,0)',
        id, null, 'Welcome & how this bootcamp works', 'text', '<h2>Welcome!</h2><p>Each class opens on schedule. Read the lesson, study the PDF, submit the assignment and pass the class quiz. The final exam is proctored: full screen, no tab switching, no copying.</p>', 5);
      void intro;
      for (const [i, d] of FREELANCER_DAYS.entries()) {
        const release = util.addDays(today, i * 2 - 2);
        const mid = await insert('INSERT INTO modules (course_id, title, description, day_no, release_at, is_open, position) VALUES (?,?,?,?,?,1,?)', id, d.title, null, i + 1, release, i + 1);
        await insert('INSERT INTO items (course_id, module_id, title, kind, body, duration_min, is_preview, required, position) VALUES (?,?,?,?,?,?,?,1,?)', id, mid, `Lesson: ${d.title}`, 'text', d.text, 15, i === 0 ? 1 : 0, i * 10 + 1);
        const fid = await pdfFile(`Class ${i + 1}: ${d.title}`, [d.text.replace(/<[^>]+>/g, '\n').replace(/\n+/g, '\n').trim(), 'Practice: complete the assignment for this class and take the class quiz.']);
        await insert('INSERT INTO items (course_id, module_id, title, kind, file_id, duration_min, required, position) VALUES (?,?,?,?,?,?,1,?)', id, mid, `Class ${i + 1} handout (PDF)`, 'pdf', fid, 10, i * 10 + 2);
        if (i === 1) await insert('INSERT INTO items (course_id, module_id, title, kind, url, duration_min, required, position) VALUES (?,?,?,?,?,?,0,?)', id, mid, 'Optional video: prompt engineering explained', 'embed', 'https://www.youtube.com/watch?v=_ZvnD73m40o', 18, i * 10 + 3);
        await insert('INSERT INTO assignments (course_id, module_id, title, instructions, max_marks, pass_marks, due_at, required, position) VALUES (?,?,?,?,10,5,?,?,?)',
          id, mid, `Class ${i + 1} assignment`, d.assignment, util.addDays(release, 5), i < 5 ? 1 : 0, i);
        const qid = await insert(`INSERT INTO quizzes (course_id, module_id, title, is_final, required, time_limit_min, pass_pct, max_attempts, max_violations, show_answers, position)
          VALUES (?,?,?,0,1,5,60,3,3,'after_submit',?)`, id, mid, `Class ${i + 1} quiz`, i);
        for (const [k, q] of d.quiz.entries()) await insert('INSERT INTO quiz_questions (quiz_id, question, options, correct, explanation, position) VALUES (?,?,?,?,?,?)', qid, q.question, JSON.stringify(q.options), q.correct, q.explanation || null, k);
      }
      const fq = await insert(`INSERT INTO quizzes (course_id, module_id, title, description, is_final, required, time_limit_min, pass_pct, max_attempts, questions_per_attempt, max_violations, show_answers, position)
        VALUES (?,NULL,'Final exam','10 random questions from the bank, 15 minutes, proctored.',1,1,15,70,2,8,3,'after_final_attempt',99)`, id);
      for (const [k, q] of FREELANCER_FINAL.entries()) await insert('INSERT INTO quiz_questions (quiz_id, question, options, correct, explanation, position) VALUES (?,?,?,?,?,?)', fq, q.question, JSON.stringify(q.options), q.correct, q.explanation || null, k);
    } else {
      const n = 3;
      for (let i = 0; i < n; i++) {
        const mid = await insert('INSERT INTO modules (course_id, title, day_no, release_at, is_open, position) VALUES (?,?,?,?,?,?)', id, ['Foundations', 'Hands-on practice', 'Applying it at work'][i], i + 1, start ? util.addDays(start, i * 7) : null, start ? 1 : 1, i + 1);
        await insert('INSERT INTO items (course_id, module_id, title, kind, body, duration_min, is_preview, required, position) VALUES (?,?,?,?,?,?,?,1,?)', id, mid, `${['Foundations', 'Hands-on practice', 'Applying it at work'][i]} — lesson`, 'text',
          `<h2>${c.title}</h2><p>${c.description}</p><p>This lesson covers part ${i + 1} of the program. Your trainer adds slides, recordings and handouts here after each session.</p>`, 20, i === 0 ? 1 : 0, i);
        const qid = await insert("INSERT INTO quizzes (course_id, module_id, title, required, time_limit_min, pass_pct, max_attempts, max_violations, position) VALUES (?,?,?,0,5,60,3,3,?)", id, mid, `Module ${i + 1} check`, i);
        await insert('INSERT INTO quiz_questions (quiz_id, question, options, correct, position) VALUES (?,?,?,?,0)', qid, 'Who is responsible for checking AI-generated output before it is used?', JSON.stringify(['The AI tool', 'You, the professional using it', 'Nobody', 'The internet provider']), 1);
        await insert('INSERT INTO quiz_questions (quiz_id, question, options, correct, position) VALUES (?,?,?,?,1)', qid, 'Which data should never be pasted into a public AI tool?', JSON.stringify(['Public news', 'Confidential personal or official data', 'A recipe', 'A poem']), 1);
      }
    }
  }
  for (const p of PRODUCTS) {
    const slug = util.slugify(p.title);
    if (await one('SELECT 1 AS x FROM products WHERE slug = ?', slug)) continue;
    const pages = Array.from({ length: p.pages }, (_, i) => (i === 0 ? p.description : `Chapter ${i + 1}. Sample content for “${p.title}”. The full edition is uploaded by the admin.`));
    const fid = await pdfFile(p.title, pages);
    await insert('INSERT INTO products (title, slug, kind, description, cover, price, sale_price, file_id, course_id, pages, status) VALUES (?,?,?,?,?,?,?,?,?,?,\'published\')',
      p.title, slug, p.kind, p.description, util.img(p.cover), p.price, p.sale ?? null, fid, p.course ? courseIds[p.course] || null : null, p.pages);
  }
  await run("INSERT INTO coupons (code, pct_off, applies_to) VALUES ('WELCOME20', 20, 'all') ON CONFLICT (code) DO NOTHING");
  const settings = { bkash_number: '01716510858', nagad_number: '01716510858', payment_note: 'Send money to the number above, then enter the transaction ID (TrxID) and your sending number. Access opens after we verify the payment (usually within a few hours).', contact_email: 'hasan.mahfuz@linkvisionsoft.com', contact_phone: '+880 1847 347 832', whatsapp_number: '01847347832', contact_address: 'Mirpur, Dhaka, Bangladesh', cert_signer_title: 'Lead Trainer, MahfuzAcademy' };
  for (const [k, v] of Object.entries(settings)) await run('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT (key) DO NOTHING', k, v);
  log(`Seeded ${Object.keys(courseIds).length} courses, ${PRODUCTS.length} products.`);
  return { courseIds };
}

module.exports = { seed, makePdf };

if (require.main === module) {
  require('../src/env');
  seed({ force: process.argv.includes('--force') }).then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
}
