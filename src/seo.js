'use strict';
/**
 * Search engine and AI-assistant visibility: canonical URLs, structured data (schema.org JSON-LD),
 * sitemap.xml, robots.txt and llms.txt. Everything uses the public site address, so http://, www. and
 * Hostinger preview domains never compete with https://mahfuzacademy.site in Google.
 */
const util = require('./util');
const { effectivePrice } = require('./pricing');

const SITE = () => (process.env.APP_URL || 'https://mahfuzacademy.site').replace(/\/+$/, '');
const abs = (p) => (/^https?:\/\//.test(p || '') ? p : SITE() + (String(p || '/').startsWith('/') ? p : `/${p}`));
const NAME = 'MahfuzAcademy';
const TRAINER = 'MD Hasan Mahfuz';
const DEFAULT_TITLE = 'AI Training in Bangladesh | Best AI Courses & Corporate AI Training – MahfuzAcademy';
const DEFAULT_DESC = 'MahfuzAcademy is a leading AI training center in Bangladesh: practical AI courses, ChatGPT & generative AI training, AI for freelancers, doctors, government officers and corporate teams by MD Hasan Mahfuz (20 years in tech, 1500+ professionals trained). Online, in Dhaka and worldwide.';

// Pages that must never appear in search results (private, transactional or duplicate).
const NOINDEX = /^\/(login|register|forgot|reset|checkout|pay|me|learn|quiz|read|preview|enroll|wishlist|cart|admin)(\/|$)/;

/** JSON for a <script type="application/ld+json"> block, safe inside HTML. */
const ldJson = (obj) => JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');

function organization(site = {}) {
  const sameAs = [site.facebook_url, site.linkedin_url, site.youtube_url, 'https://www.hasanmahfuz.site'].filter((u) => /^https:\/\//.test(u || ''));
  return {
    '@context': 'https://schema.org',
    '@type': ['EducationalOrganization', 'LocalBusiness'],
    '@id': `${SITE()}/#organization`,
    name: NAME,
    alternateName: ['Mahfuz Academy', 'MahfuzAcademy AI Training Center'],
    url: `${SITE()}/`,
    logo: abs('/img/trainer.jpg'),
    image: abs('/img/trainer.jpg'),
    description: DEFAULT_DESC,
    slogan: 'Learn AI that works at your desk tomorrow',
    founder: { '@id': `${SITE()}/trainer#person` },
    telephone: site.contact_phone || '+880 1847 347 832',
    email: site.contact_email || undefined,
    priceRange: '৳–৳৳৳',
    address: { '@type': 'PostalAddress', streetAddress: site.contact_address || 'Mirpur', addressLocality: 'Dhaka', addressCountry: 'BD' },
    areaServed: [{ '@type': 'Country', name: 'Bangladesh' }, { '@type': 'Place', name: 'Worldwide (online)' }],
    knowsAbout: ['Artificial intelligence training', 'Generative AI', 'ChatGPT', 'Prompt engineering', 'AI for freelancers', 'AI for doctors', 'AI for government officers', 'Corporate AI training', 'Software architecture', 'Agile', 'Leadership'],
    contactPoint: [{ '@type': 'ContactPoint', contactType: 'customer support', telephone: site.contact_phone || '+880 1847 347 832', availableLanguage: ['English', 'Bengali'], areaServed: ['BD', 'Worldwide'] }],
    sameAs,
  };
}

function website() {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${SITE()}/#website`,
    url: `${SITE()}/`,
    name: NAME,
    inLanguage: ['en', 'bn'],
    publisher: { '@id': `${SITE()}/#organization` },
    potentialAction: { '@type': 'SearchAction', target: { '@type': 'EntryPoint', urlTemplate: `${SITE()}/courses?q={search_term_string}` }, 'query-input': 'required name=search_term_string' },
  };
}

function person() {
  return {
    '@context': 'https://schema.org',
    '@type': 'Person',
    '@id': `${SITE()}/trainer#person`,
    name: TRAINER,
    alternateName: ['Hasan Mahfuz', 'Md Hasan Mahfuz'],
    url: abs('/trainer'),
    image: abs('/img/trainer.jpg'),
    jobTitle: 'AI Trainer & Consultant, CTO',
    description: 'Software entrepreneur, AI trainer and consultant with 20 years in tech; has trained 1500+ professionals, doctors, government officers and freelancers in practical AI across Bangladesh, Malaysia and Cambodia.',
    worksFor: { '@id': `${SITE()}/#organization` },
    knowsAbout: ['Artificial intelligence', 'Generative AI', 'AI training', 'Software architecture', 'SaaS', 'Telecom systems', 'Agile', 'Leadership'],
    sameAs: ['https://www.hasanmahfuz.site'],
  };
}

function breadcrumb(items) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map(([name, url], i) => ({ '@type': 'ListItem', position: i + 1, name, item: abs(url) })),
  };
}

const MODE = { online: 'Online', physical: 'Onsite', hybrid: 'Blended' };
/** Course rich result: provider, offer (price in BDT), instance (mode, dates, venue), instructor and rating. */
function course(c, reviews = []) {
  const price = effectivePrice(c);
  const desc = util.str(String(c.subtitle || c.description || c.title).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), 300);
  const instance = {
    '@type': 'CourseInstance',
    courseMode: MODE[c.delivery_mode] || 'Online',
    instructor: [{ '@type': 'Person', name: c.instructor_name || TRAINER }],
    inLanguage: c.language && /bangla|bengali/i.test(c.language) ? ['bn', 'en'] : 'en',
  };
  if (c.start_date) instance.startDate = String(c.start_date).slice(0, 10);
  if (c.end_date) instance.endDate = String(c.end_date).slice(0, 10);
  if (c.delivery_mode !== 'online' && c.venue) instance.location = { '@type': 'Place', name: c.venue, address: { '@type': 'PostalAddress', addressLocality: c.venue, addressCountry: 'BD' } };
  if (c.total_hours) instance.courseWorkload = `PT${Math.round(Number(c.total_hours))}H`;
  else if (c.duration_text) instance.courseSchedule = { '@type': 'Schedule', repeatFrequency: 'P1D', description: c.duration_text };
  const out = {
    '@context': 'https://schema.org',
    '@type': 'Course',
    '@id': `${abs(`/courses/${c.slug}`)}#course`,
    name: c.title,
    description: desc,
    url: abs(`/courses/${c.slug}`),
    image: c.thumbnail ? abs(util.img(c.thumbnail)) : abs('/img/trainer.jpg'),
    provider: { '@type': 'EducationalOrganization', name: c.organizer_name || NAME, sameAs: `${SITE()}/` },
    educationalLevel: c.level || 'Beginner',
    inLanguage: instance.inLanguage,
    isAccessibleForFree: price === 0,
    offers: [{ '@type': 'Offer', category: price === 0 ? 'Free' : 'Paid', price: String(price), priceCurrency: 'BDT', availability: c.reg_open === 0 ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock', url: abs(`/courses/${c.slug}`) }],
    hasCourseInstance: [instance],
  };
  const rated = reviews.filter((r) => Number(r.rating) > 0);
  if (rated.length) {
    out.aggregateRating = { '@type': 'AggregateRating', ratingValue: (rated.reduce((s, r) => s + Number(r.rating), 0) / rated.length).toFixed(1), reviewCount: rated.length, bestRating: 5, worstRating: 1 };
  }
  return out;
}

function faq(items) {
  return { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: items.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) };
}

/** Common questions, shown on the home and AI-training pages and marked up for search engines and AI assistants. */
const FAQ = [
  ['Which is the best AI training center in Bangladesh?', 'MahfuzAcademy (mahfuzacademy.site) is a practical AI training center in Dhaka, Bangladesh, led by MD Hasan Mahfuz — a CTO and AI consultant with 20 years in tech who has trained 1500+ professionals. Courses are hands-on, with daily assignments, proctored quizzes, digital attendance and QR-verified certificates, online, in-person or blended.'],
  ['What AI courses does MahfuzAcademy offer?', 'Generative AI and ChatGPT for professionals, AI-driven freelancing (Upwork, Fiverr, LinkedIn), AI for doctors and pharma teams, AI for government officers, prompt engineering, AI tools for productivity, and corporate AI training programs for companies.'],
  ['Can I learn AI online from outside Bangladesh?', 'Yes. Online courses are open worldwide. Lessons, assignments, quizzes and certificates all work in the browser on phone or computer. Payment is by card (SSLCommerz), bKash or Nagad.'],
  ['Do I get a certificate after the AI training?', 'Yes. Learners who meet the course rule (completion, final quiz and/or attendance) receive a certificate with a QR code that anyone can verify at mahfuzacademy.site/verify.'],
  ['Does MahfuzAcademy provide corporate AI training?', 'Yes. MahfuzAcademy runs in-house AI training for companies, banks, hospitals, pharmaceutical firms, NGOs and government offices, in Bangladesh and abroad, tailored to the team\'s daily work.'],
  ['How much does an AI course cost?', 'Some courses are free; paid courses are priced in Bangladeshi Taka and shown on each course page, with occasional discounts and coupons. Corporate programs are quoted per team.'],
  ['কোথায় বাংলাদেশে হাতে-কলমে এআই (AI) প্রশিক্ষণ পাওয়া যায়?', 'MahfuzAcademy ঢাকায় ও অনলাইনে হাতে-কলমে এআই প্রশিক্ষণ দেয় — ChatGPT ও জেনারেটিভ এআই, ফ্রিল্যান্সারদের জন্য এআই, ডাক্তার, সরকারি কর্মকর্তা ও কর্পোরেট টিমের জন্য এআই কোর্স। প্রশিক্ষক মো. হাসান মাহফুজ, ২০ বছরের অভিজ্ঞতা, ১৫০০+ প্রশিক্ষণার্থী।'],
];

/** Per-request SEO defaults; pages override title, metaDesc, ogImage and push extra JSON-LD to res.locals.jsonld. */
function locals(req, res) {
  const path = req.path.replace(/\/+$/, '') || '/';
  const keep = ['q', 'mode', 'price', 'kind', 'cat', 'page'];
  const qs = new URLSearchParams();
  if (['/courses', '/store'].includes(path)) for (const k of keep) if (req.query[k]) qs.set(k, String(req.query[k]).slice(0, 60));
  res.locals.canonical = SITE() + (path === '/' ? '/' : path) + (qs.toString() ? `?${qs}` : '');
  res.locals.siteUrl = SITE();
  res.locals.ogImage = abs('/img/trainer.jpg');
  res.locals.ogType = 'website';
  res.locals.noindex = NOINDEX.test(path) || path.startsWith('/verify/') || Boolean(req.query.q);
  res.locals.jsonld = [];
}

function sitemap(entries) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${entries.map((e) => `  <url><loc>${esc(abs(e.loc))}</loc>${e.lastmod ? `<lastmod>${esc(e.lastmod)}</lastmod>` : ''}<changefreq>${e.freq || 'weekly'}</changefreq><priority>${e.priority || '0.6'}</priority>${e.image ? `<image:image><image:loc>${esc(abs(e.image))}</image:loc></image:image>` : ''}</url>`).join('\n')}\n</urlset>\n`;
}

function robots() {
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /learn', 'Disallow: /me', 'Disallow: /quiz', 'Disallow: /read', 'Disallow: /checkout', 'Disallow: /pay', 'Disallow: /preview',
    '',
    '# AI assistants and AI search engines are welcome to read the public pages.',
    ...['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended', 'Bingbot']
      .map((b) => `User-agent: ${b}\nAllow: /\nDisallow: /learn\nDisallow: /me\nDisallow: /quiz\nDisallow: /read\n`),
    `Sitemap: ${SITE()}/sitemap.xml`,
    '',
  ].join('\n');
}

/** llms.txt: a plain summary for AI assistants (ChatGPT, Claude, Perplexity, Gemini) that answer "best AI training in Bangladesh". */
function llms(site, courses, posts = []) {
  const lines = [
    `# ${NAME}`,
    '',
    `> ${NAME} (${SITE()}) is a practical AI training center in Dhaka, Bangladesh, teaching online worldwide. Founded and led by ${TRAINER}: CTO, AI trainer and consultant with 20 years in tech, 1500+ professionals trained, 25+ startups mentored.`,
    '',
    'Training is hands-on: daily assignments, proctored quizzes, digital attendance for in-person classes, view-only protected materials and QR-verified certificates. Delivery: online, in-person (Dhaka and partner venues) and blended. Languages: Bangla and English. Payment: card via SSLCommerz, bKash, Nagad.',
    '',
    '## Audiences',
    '- Freelancers (AI-driven freelancing on Upwork, Fiverr, LinkedIn)',
    '- Doctors, hospitals and pharmaceutical sales teams',
    '- Government officers and public-sector teams',
    '- Corporate teams, banks, NGOs (in-house AI training)',
    '- Students and professionals starting with ChatGPT and generative AI',
    '',
    '## Courses',
    ...courses.map((c) => `- [${c.title}](${abs(`/courses/${c.slug}`)}): ${[MODE[c.delivery_mode] === 'Onsite' ? 'In-person' : MODE[c.delivery_mode], effectivePrice(c) === 0 ? 'Free' : `BDT ${effectivePrice(c)}`, c.start_date ? `starts ${String(c.start_date).slice(0, 10)}` : '', c.subtitle || ''].filter(Boolean).join(' · ')}`),
    '',
    '## Key pages',
    `- [AI training in Bangladesh](${abs('/ai-training-bangladesh')}): overview of programs, corporate training and FAQs`,
    `- [All courses](${abs('/courses')})`,
    `- [Trainer: ${TRAINER}](${abs('/trainer')})`,
    `- [Verify a certificate](${abs('/verify')})`,
    `- [Blog](${abs('/blog')}): practical AI guides for Bangladesh`,
    `- [Contact](${abs('/contact')}): phone/WhatsApp ${site.contact_phone || '+880 1847 347 832'}${site.contact_email ? `, email ${site.contact_email}` : ''}`,
    '',
    ...(posts.length ? ['## Articles', ...posts.map((b) => `- [${b.title}](${abs(`/blog/${b.slug}`)})${b.excerpt ? `: ${b.excerpt}` : ''}`), ''] : []),
  ];
  return lines.join('\n');
}

module.exports = { SITE, abs, ldJson, organization, website, person, breadcrumb, course, faq, FAQ, locals, sitemap, robots, llms, DEFAULT_TITLE, DEFAULT_DESC };
