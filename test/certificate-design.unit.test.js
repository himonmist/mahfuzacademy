'use strict';
/** Certificate design: duration / hours labels, design validation, facts row, PDF rendering with logos. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument, PDFName } = require('pdf-lib');
const c = require('../src/certificates');
const { png } = require('./helpers');

test('total days or months between start and end date', () => {
  assert.equal(c.durationLabel('2026-01-01', '2026-01-01'), '1 day');
  assert.equal(c.durationLabel('2026-01-01', '2026-01-10'), '10 days');
  assert.equal(c.durationLabel('2026-01-01', '2026-03-31'), '3 months (90 days)');
  assert.equal(c.durationLabel('2026-01-01', '2026-02-14'), '1.5 months (45 days)');
  assert.equal(c.durationLabel('2026-03-01', '2026-01-01'), '', 'end before start');
  assert.equal(c.durationLabel('', '2026-01-01'), '');
  assert.equal(c.hoursLabel(24), '24 hours');
  assert.equal(c.hoursLabel('7.5'), '7.5 hours');
  assert.equal(c.hoursLabel(1), '1 hour');
  assert.equal(c.hoursLabel(0), '');
  assert.equal(c.hoursLabel(null), '');
});

test('design input is validated; unknown values fall back to the defaults', () => {
  const d = c.normalizeDesign({ template: 'evil', accent: 'red; x', background: '#abcdef', heading: '  ', kind: 'COMPLETION', body: 'x'.repeat(500), show_hours: false });
  assert.equal(d.template, 'classic');
  assert.equal(d.accent, c.DEFAULT_DESIGN.accent);
  assert.equal(d.background, '#ABCDEF');
  assert.equal(d.heading, 'CERTIFICATE', 'empty heading uses the default');
  assert.equal(d.kind, 'COMPLETION');
  assert.equal(d.body.length, 120);
  assert.equal(d.show_hours, false);
  assert.equal(d.show_sponsors, true);
  assert.deepEqual(c.normalizeDesign('not json'), c.DEFAULT_DESIGN);
  const f = c.designFromForm({ template: 'logo_left', show_dates: 'on' });
  assert.equal(f.template, 'logo_left');
  assert.equal(f.show_dates, true);
  assert.equal(f.show_hours, false, 'unchecked boxes are off');
});

test('facts row: total hours, start date, end date, duration', () => {
  const s = { hours: 24, start: '2026-01-10', end: '2026-02-20' };
  const cells = c.certFacts(s, c.DEFAULT_DESIGN);
  assert.deepEqual(cells.map((x) => x.label), ['TOTAL HOURS', 'START DATE', 'END DATE', 'DURATION']);
  assert.equal(cells[0].value, '24 hours');
  assert.equal(cells[1].value, '10 Jan 2026');
  assert.equal(cells[2].value, '20 Feb 2026');
  assert.equal(cells[3].value, '1.5 months (42 days)');
  const some = c.certFacts(s, { ...c.DEFAULT_DESIGN, show_dates: false, show_hours: false });
  assert.deepEqual(some.map((x) => x.label), ['DURATION']);
});

async function imageCount(buf) {
  const doc = await PDFDocument.load(buf);
  let n = 0;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj.dict && obj.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')) n++;
  }
  return { n, pages: doc.getPageCount() };
}

test('every template renders the organizer logo, sponsor logos and signature', async () => {
  const s = {
    name: 'Rina Akter', course: 'AI for Procurement Management', mode: 'In-person', venue: 'Dhaka',
    start: '2026-01-10', end: '2026-03-10', hours: 36, issued: '2026-03-11',
    organizer: { name: 'Demo Organizer', logo: 1 },
    sponsors: [{ name: 'Sponsor One', logo: 2 }, { name: 'Sponsor Two', logo: 3 }, { name: 'Text Only Sponsor', logo: null }],
    instructor: 'MD Hasan Mahfuz', signer_title: 'Lead Trainer',
  };
  const images = { organizer: png(), sponsors: [png(30, 30, [200, 40, 40]), png(), null], signature: png(60, 20, [10, 10, 10]) };
  for (const template of Object.keys(c.TEMPLATES)) {
    const pdf = await c.renderCertificate(s, c.normalizeDesign({ template }), images, { uid: 'MA-2026-C1-00001', verifyUrl: 'https://mahfuzacademy.site/verify/MA-2026-C1-00001' });
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    const r = await imageCount(pdf);
    assert.equal(r.pages, 1);
    assert.equal(r.n, 5, `${template}: organizer + 2 sponsor logos + signature + QR`);
  }
  // sponsors hidden by the design: no sponsor logos
  const hidden = await imageCount(await c.renderCertificate(s, c.normalizeDesign({ show_sponsors: false, show_organizer: false }), images, {}));
  assert.equal(hidden.n, 1, 'only the signature remains');
});

test('six sponsors, long names, Bangla text and broken images never break rendering', async () => {
  const s = {
    name: 'মাহফুজ Very Long Participant Name That Goes On And On For A While', course: 'A '.repeat(80), mode: 'Online',
    start: '2026-01-01', end: '2026-12-31', hours: 300,
    organizer: { name: 'Organizer With A Rather Long Official Name Limited', logo: 9 },
    sponsors: Array.from({ length: 6 }, (_, i) => ({ name: `Sponsor number ${i + 1} with a long name`, logo: i })),
  };
  const images = { organizer: Buffer.from('not an image'), sponsors: Array.from({ length: 6 }, (_, i) => (i % 2 ? png() : Buffer.from('xx'))) };
  const pdf = await c.renderCertificate(s, c.DEFAULT_DESIGN, images, { revoked: true });
  assert.equal((await imageCount(pdf)).n, 3, 'three valid sponsor logos; broken ones fall back to names');
});
