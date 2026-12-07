'use strict';
/**
 * Support chatbot: answers common questions (courses, fees, enrolment, payment, certificates, schedule,
 * attendance, login, eBooks, contact) in English or Bangla keywords, using live course data.
 * Anything it cannot answer is handed to WhatsApp or the contact form. No external AI service is used.
 */
const util = require('./util');

const INTENTS = [
  { id: 'greeting', words: ['hi', 'hello', 'hey', 'salam', 'assalamu', 'assalamualaikum', 'good morning', 'good evening', 'হ্যালো', 'সালাম', 'আসসালামু'] },
  { id: 'thanks', words: ['thank', 'thanks', 'ধন্যবাদ'] },
  { id: 'free', words: ['free', 'ফ্রি', 'বিনামূল্যে'] },
  { id: 'price', words: ['price', 'fee', 'fees', 'cost', 'how much', 'taka', 'tk', 'discount', 'coupon', 'টাকা', 'ফি', 'দাম', 'খরচ'] },
  { id: 'enroll', words: ['enroll', 'enrol', 'admission', 'admit', 'register', 'registration', 'join', 'sign up', 'signup', 'ভর্তি', 'রেজিস্ট্রেশন', 'নিবন্ধন'] },
  { id: 'payment', words: ['payment', 'pay', 'bkash', 'nagad', 'card', 'sslcommerz', 'trxid', 'transaction', 'বিকাশ', 'নগদ', 'পেমেন্ট'] },
  { id: 'certificate', words: ['certificate', 'certification', 'verify', 'qr', 'সার্টিফিকেট', 'সনদ'] },
  { id: 'schedule', words: ['schedule', 'start', 'when', 'date', 'time', 'duration', 'how long', 'batch', 'class time', 'venue', 'where', 'location', 'online', 'offline', 'physical', 'in-person', 'blended', 'কবে', 'সময়', 'কোথায়', 'অনলাইন'] },
  { id: 'attendance', words: ['attendance', 'present', 'code', 'check in', 'check-in', 'হাজিরা', 'উপস্থিতি'] },
  { id: 'login', words: ['password', 'login', 'log in', 'forgot', 'reset', 'account', 'cannot access', "can't access", 'পাসওয়ার্ড', 'লগইন'] },
  { id: 'materials', words: ['download', 'pdf', 'material', 'slides', 'video', 'recording', 'offline access', 'ম্যাটেরিয়াল'] },
  { id: 'quiz', words: ['quiz', 'exam', 'test', 'assignment', 'marks', 'pass mark', 'পরীক্ষা', 'কুইজ'] },
  { id: 'ebook', words: ['ebook', 'e-book', 'book', 'store', 'বই'] },
  { id: 'corporate', words: ['corporate', 'company', 'organization', 'organisation', 'office', 'team training', 'in-house', 'government', 'প্রতিষ্ঠান'] },
  { id: 'trainer', words: ['trainer', 'instructor', 'teacher', 'mahfuz', 'hasan', 'প্রশিক্ষক'] },
  { id: 'contact', words: ['contact', 'phone', 'call', 'number', 'whatsapp', 'email', 'human', 'agent', 'talk', 'support', 'help', 'যোগাযোগ', 'ফোন', 'নম্বর'] },
  { id: 'courses', words: ['course', 'courses', 'training', 'program', 'programme', 'bootcamp', 'learn', 'class', 'কোর্স', 'প্রশিক্ষণ', 'ট্রেনিং'] },
];
const STOP = new Set(['the', 'a', 'an', 'is', 'are', 'what', 'which', 'how', 'do', 'does', 'i', 'you', 'for', 'of', 'to', 'in', 'on', 'and', 'or', 'me', 'my', 'about', 'your', 'can', 'there', 'any', 'course', 'courses', 'training', 'program', 'price', 'fee', 'when', 'start', 'much', 'tell', 'please', 'want', 'need', 'info', 'details', 'ai']);

const INTENT_WORDS = new Set(INTENTS.flatMap((it) => it.words).filter((w) => !/\s/.test(w)));
for (const w of ['with', 'from', 'get', 'have', 'join', 'next', 'batch', 'new', 'this', 'that', 'will', 'should', 'would', 'could', 'like', 'know', 'want', 'kindly', 'sir', 'apu', 'bhai']) STOP.add(w);
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s'-]/gu, ' ').replace(/\s+/g, ' ').trim();
function detect(text) {
  const t = ` ${norm(text)} `;
  const tokens = t.trim().split(' ');
  // English: whole words (plural allowed). Bangla: word start, so suffixes such as কোর্সের still match but ফি does not match inside সার্টিফিকেট.
  const has = (w) => (/^[a-z' -]+$/.test(w) ? t.includes(` ${w} `) || t.includes(` ${w}s `) : w.includes(' ') ? t.includes(w) : tokens.some((x) => x.startsWith(w)));
  const hits = [];
  for (const it of INTENTS) {
    const n = it.words.filter(has).length;
    if (n) hits.push({ id: it.id, n });
  }
  return hits.sort((a, b) => b.n - a.n).map((h) => h.id);
}

const modeLabel = (m) => ({ online: 'Online', physical: 'In-person', hybrid: 'Blended' }[m] || 'Online');
function courseLine(c) {
  const price = Number(c.price) === 0 ? 'Free' : util.money(c.sale_price != null && Number(c.sale_price) < Number(c.price) ? c.sale_price : c.price);
  const bits = [modeLabel(c.delivery_mode), price];
  if (c.start_date) bits.push(`starts ${util.fmtDate(c.start_date)}`);
  return { text: `${c.title} — ${bits.join(' · ')}`, url: `/courses/${c.slug}` };
}

/** Published courses whose title / subtitle mention the meaningful words of the question. */
async function findCourses(text, limit = 3) {
  const { all } = require('./db');
  const words = norm(text).split(' ').filter((w) => w.length > 2 && !STOP.has(w) && !INTENT_WORDS.has(w)).slice(0, 6);
  const rows = await all("SELECT id, title, slug, subtitle, price, sale_price, delivery_mode, start_date, venue, schedule_text, duration_text FROM courses WHERE status = 'published' ORDER BY featured DESC, id DESC LIMIT 200");
  if (!words.length) return [];
  return rows.map((c) => {
    const hay = norm(`${c.title} ${c.subtitle || ''}`);
    return { c, score: words.filter((w) => hay.includes(w)).length };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.c);
}

async function topCourses(limit = 5, where = '') {
  const { all } = require('./db');
  return all(`SELECT id, title, slug, price, sale_price, delivery_mode, start_date, venue, schedule_text, duration_text FROM courses WHERE status = 'published'${where} ORDER BY featured DESC, id DESC LIMIT ${Number(limit)}`);
}

const SUGGEST = ['Courses & fees', 'How do I enroll?', 'Payment by bKash', 'Certificate', 'Talk to a person'];

/**
 * Returns { text, links: [{text, url}], suggestions: [string], handoff: bool, answered: bool }.
 * `site` holds the site settings (contact phone, email, bKash / Nagad numbers).
 */
async function answer(question, site = {}) {
  const q = String(question || '').slice(0, 500);
  const intents = detect(q);
  const matched = await findCourses(q);
  const wa = util.waLink(site.whatsapp_number || site.contact_phone, `Hi MahfuzAcademy, ${q}`);
  const contactLinks = [...(wa ? [{ text: '💬 WhatsApp us', url: wa }] : []), { text: '✉️ Send an enquiry', url: '/contact' }];
  const phone = site.contact_phone || '+880 1847 347 832';
  const out = (text, links = [], extra = {}) => ({ text, links, suggestions: SUGGEST, handoff: false, answered: true, ...extra });
  const top = intents[0];

  // A specific course named: its details answer fee / schedule / general questions about it.
  if (matched.length && (!top || ['price', 'courses', 'schedule', 'enroll'].includes(top))) {
    const c = matched[0];
    const line = courseLine(c);
    const facts = [line.text];
    if (c.venue && c.delivery_mode !== 'online') facts.push(`Venue: ${c.venue}`);
    if (c.schedule_text) facts.push(`Schedule: ${c.schedule_text}`);
    if (c.duration_text) facts.push(`Duration: ${c.duration_text}`);
    const more = matched.slice(1).map(courseLine);
    return out(`${facts.join('\n')}\n\nOpen the course page to see the full curriculum and enroll.${more.length ? '\nYou may also like:' : ''}`,
      [{ text: `📘 ${c.title}`, url: line.url }, ...more.map((m) => ({ text: m.text, url: m.url })), ...contactLinks.slice(0, 1)]);
  }

  switch (top) {
    case 'greeting':
      return out('Hello! 👋 I am the MahfuzAcademy assistant. Ask me about courses, fees, enrolment, payment or certificates — or tap a topic below.');
    case 'thanks':
      return out('You are welcome! Anything else I can help with?');
    case 'free': {
      const list = await topCourses(5, ' AND price = 0');
      return list.length
        ? out(`Free courses right now:\n${list.map((c) => `• ${courseLine(c).text}`).join('\n')}`, list.map((c) => ({ text: c.title, url: `/courses/${c.slug}` })))
        : out('There are no free courses open right now. Create a free account to hear about the next one.', [{ text: 'Browse all courses', url: '/courses' }, { text: 'Create free account', url: '/register' }]);
    }
    case 'price':
    case 'courses':
    case 'schedule': {
      const list = await topCourses(5);
      if (!list.length) return out('New courses are being prepared. Leave your details and we will let you know.', contactLinks);
      const lead = top === 'price' ? 'Course fees (current offers applied):' : top === 'schedule' ? 'Upcoming and open courses:' : 'Popular courses:';
      return out(`${lead}\n${list.map((c) => `• ${courseLine(c).text}`).join('\n')}\n\nTell me a course name for its schedule, venue and details.`,
        [...list.slice(0, 3).map((c) => ({ text: c.title, url: `/courses/${c.slug}` })), { text: 'See all courses', url: '/courses' }]);
    }
    case 'enroll':
      return out('Enrolling takes a minute:\n1. Create a free account (name and email).\n2. Open the course and tap "Enroll now".\n3. Free courses open immediately; for paid courses pay by card / mobile banking (SSLCommerz) or bKash / Nagad.\nYour course then appears under "My learning".',
        [{ text: 'Create free account', url: '/register' }, { text: 'Browse courses', url: '/courses' }]);
    case 'payment':
      return out(`You can pay online by card, internet banking or mobile wallets through SSLCommerz, or by bKash / Nagad Send Money${site.bkash_number ? ` to ${site.bkash_number}` : ''}. For bKash / Nagad, enter the Transaction ID (TrxID) at checkout; access opens after we verify it, usually within a few hours.`,
        [{ text: 'Browse courses', url: '/courses' }, ...contactLinks.slice(0, 1)]);
    case 'certificate':
      return out('You receive a QR-verified certificate when you meet the course rule (completion, final quiz and/or attendance). Download it from "My certificates". Anyone can check one on the Verify page with its certificate ID.',
        [{ text: 'Verify a certificate', url: '/verify' }, { text: 'My certificates', url: '/me/certificates' }]);
    case 'attendance':
      return out('For in-person classes the trainer shares a 6-letter code during class. Open the course → "Attendance", type the code, and the trainer approves it. Your attendance % shows in the progress tracker.',
        [{ text: 'My learning', url: '/me' }]);
    case 'login':
      return out('Forgot your password? Use "Forgot password" on the login page and we email you a reset link (check spam too). Still stuck? Message us and we will help.',
        [{ text: 'Reset password', url: '/forgot' }, ...contactLinks]);
    case 'materials':
      return out('Course materials (PDFs, slides, videos) open inside the platform in a secure, view-only reader on phone or computer. They cannot be downloaded or printed, and each page carries the MahfuzAcademy watermark.',
        [{ text: 'My learning', url: '/me' }]);
    case 'quiz':
      return out('Each class can have a quiz and an assignment. Quizzes are timed and run in full screen; the pass mark and attempts are shown before you start. Assignments are graded by the trainer with feedback.',
        [{ text: 'My learning', url: '/me' }]);
    case 'ebook':
      return out('eBooks and course materials are in the store. After purchase they open in your library in the view-only reader.', [{ text: 'Open the store', url: '/store' }]);
    case 'corporate':
      return out(`We run in-house and corporate training on AI, software and leadership for companies, government offices and hospitals. Tell us your team size and goals and we will propose a program.`, contactLinks);
    case 'trainer':
      return out('Courses are led by MD Hasan Mahfuz — software architect and AI trainer who has trained government officers, doctors, freelancers and corporate teams across Bangladesh.', [{ text: 'About the trainer', url: '/trainer' }]);
    case 'contact':
      return out(`📞 ${phone}${site.contact_email ? `\n✉️ ${site.contact_email}` : ''}\nMessage us on WhatsApp for a quick reply, or send an enquiry and we will email you back.`, contactLinks, { handoff: true });
    default:
      return out("Sorry, I don't have an answer for that yet. Our team can help directly:", contactLinks, { handoff: true, answered: false });
  }
}

module.exports = { answer, detect, findCourses, SUGGEST };
