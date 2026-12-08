'use strict';
/** Course reports: TD-10 Training Calendar (with synopsis) and TD-11 Lesson Plans as Excel, filled from the course. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { unzip } = require('../src/xlsx');
const { start, stop, Client, adminLogin, png } = require('./helpers');
const db = require('../src/db');
const reports = require('../src/reports');

let admin; let cid;
test.before(async () => {
  await start();
  admin = new Client();
  await adminLogin(admin);
  const logo = (c) => ({ buffer: png(120, 40, c), filename: 'l.png', type: 'image/png' });
  const r = await admin.postMultipart('/admin/courses', { title: 'SICIP-BACCO Program (Phase-1) AI-Driven Freelancers', delivery_mode: 'physical', venue: 'Kaizen IT Ltd', status: 'draft', total_classes: '44', organizer_name: 'SICIP', sponsor_name_0: 'BACCO' },
    { organizer_logo: logo([20, 40, 120]), sponsor_logo_0: logo([230, 120, 30]) });
  cid = Number(r.location.split('/').pop());
  for (let d = 1; d <= 44; d++) {
    const date = new Date(Date.UTC(2027, 0, 3 + d)).toISOString().slice(0, 10);
    const mid = await db.insert('INSERT INTO modules (course_id, title, description, day_no, position, release_at) VALUES (?, ?, ?, ?, ?, ?)', cid, `Class ${d}: Topic number ${d}`, d <= 11 ? 'Module 1: Freelancing foundations · Week 1 · 5 hours' : 'Module 2: AI tools for delivery · 5 hours', d, d, date);
    await db.run("INSERT INTO items (course_id, module_id, title, kind, body, position) VALUES (?, ?, 'Lesson', 'text', ?, 1)", cid, mid, `<h3>Overview</h3><p>x</p><h3>Outcome A${d}</h3><p>y</p><h3>Outcome B${d}</h3>`);
    await db.run("INSERT INTO items (course_id, module_id, title, kind, body, position, published) VALUES (?, ?, 'Trainer guide', 'text', ?, 2, 0)", cid, mid,
      `<h3>Session flow (9:00 AM - 2:00 PM)</h3><table><tr><td>Start</td><td>Min</td><td>Activity</td></tr><tr><td>9:00 AM</td><td>15'</td><td>Welcome and icebreaker ${d}</td></tr><tr><td>9:15 AM</td><td>60'</td><td>Hands-on: build a gig with ChatGPT</td></tr><tr><td>10:15 AM</td><td>30'</td><td>Class quiz</td></tr></table>`);
  }
});
test.after(() => stop());

async function open(kind, q = '') {
  const r = await admin.req('GET', `/admin/courses/${cid}/reports/${kind}.xlsx${q}`);
  assert.equal(r.status, 200, kind);
  assert.match(r.headers.get('content-type'), /spreadsheetml/);
  assert.match(r.headers.get('content-disposition'), /attachment; filename=".*\.xlsx"/);
  return readXlsx(Buffer.isBuffer(r.text) ? r.text : Buffer.from(await r.raw.arrayBuffer()));
}
/** Sheet names, cell text and picture count from an .xlsx, read with the zip reader. */
function readXlsx(buf) {
  const files = unzip(buf);
  const wbXml = files['xl/workbook.xml'].toString();
  const names = [...wbXml.matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]);
  const worksheets = names.map((name, i) => {
    const x = files[`xl/worksheets/sheet${i + 1}.xml`].toString();
    const text = [...x.matchAll(/<is>([\s\S]*?)<\/is>/g)].map((m) => [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')).map((t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    const drawing = files[`xl/drawings/drawing${i + 1}.xml`];
    return { name, text, x, images: drawing ? (drawing.toString().match(/<xdr:pic>/g) || []).length : 0 };
  });
  return { worksheets, files };
}
const textOf = (ws) => ws.text.join(' | ');

test('report data comes from the course: modules, dates, outcomes, venue, logos', async () => {
  const d = await reports.data(cid);
  assert.equal(d.days.length, 44);
  assert.equal(d.s.program_title, 'SICIP-BACCO Program (Phase-1)');
  assert.equal(d.s.course_name, 'AI-Driven Freelancers Course');
  assert.equal(d.days[0].module_id, 'M-01');
  assert.equal(d.days[0].module_name, 'Freelancing foundations');
  assert.equal(d.days[20].module_id, 'M-02');
  assert.equal(d.days[0].date, '2027-01-04');
  assert.equal(d.days[0].outcomes, 'Outcome A1; Outcome B1');
  assert.equal(d.days[5].location, 'Kaizen IT Ltd');
  assert.equal(d.start, '2027-01-04');
  assert.equal(d.end, '2027-02-16');
  assert.equal(d.days[0].time, '9:00 AM - 2:00 PM');
  assert.deepEqual(d.days[0].flow.map((x) => [x.text, x.min]), [['Welcome and icebreaker 1', 15], ['Hands-on: build a gig with ChatGPT', 60], ['Class quiz', 30]]);
  assert.deepEqual(reports.lessonSteps(d.days[0]).map((x) => x.method), ['Discussion', 'Hands-on practice', 'Quiz']);
  assert.deepEqual(d.days[0].objectives, ['Outcome A1', 'Outcome B1']);
  assert.equal(d.days[0].competence, 'Freelancing foundations');
});

test('reports page renders and saved details flow into both Excel files', async () => {
  let page = await admin.get(`/admin/courses/${cid}/reports`);
  assert.equal(page.status, 200);
  assert.match(page.text, /Training Calendar/);
  assert.match(page.text, /Day-44/);
  const course = await admin.get(`/admin/courses/${cid}`);
  assert.match(course.text, /\/reports">📊 Reports/);
  const r = await admin.post(`/admin/courses/${cid}/reports`, {
    ti_name: 'Kaizen IT Ltd', batch_id: 'AIF-C2B1', batch_code: 'C2B1', lead_trainer: 'MD Hasan Mahfuz', associate_trainer: 'Rahim Uddin', batch_time: '10:00 AM - 3:00 PM',
    concept_classes: '20', practical_classes: '24', fa_count: '3', fa1_date: '2027-01-15', final_date: '2027-02-17', holidays: 'Shaheed Day | 1\nIndependence Day | 1',
    key_notes: 'Attendance 80% required.', d3_module_name: 'Custom module three', d3_outcomes: 'Write a proposal',
  });
  assert.equal(r.status, 302);

  const cal = await open('calendar');
  assert.deepEqual(cal.worksheets.map((w) => w.name), ['Training Calendar'], 'calendar and synopsis share one sheet, like the official TD-10');
  const ct = textOf(cal.worksheets[0]);
  for (const s of ['SICIP-BACCO Program (Phase-1)', 'TD-10', 'Training Calendar for AI-Driven Freelancers Course', 'TI Name:', 'Kaizen IT Ltd', 'Batch ID :', 'AIF-C2B1', 'Lead Trainer:', 'MD Hasan Mahfuz', 'Associate Trainer:', 'Rahim Uddin',
    'Batch Start Date:', '4 Jan 2027', 'Competency As Per Competency Standard (CS)', 'Module-ID', 'Teaching tools(aid)', 'Day-1', 'Day-12', 'Day-13', 'Day-44', 'Page-1', 'Page-2', 'Page-3', 'Custom module three', 'Write a proposal', 'Key Notes:', 'Key Note:', 'Attendance 80% required.',
    'Synopsys of Training Calendar for Batch of AI-Driven Freelancers Course (C2B1)', 'Total Class: 44', 'Concept Class: 20', 'Practical Class: 24', 'Formative Assessment: 03', 'Class Start (Orientation) Date:', 'Formative Assessment (FA)-1  Date:', '15 Jan 2027',
    'Class End Date:', '16 Feb 2027', '17 Feb 2027', 'Shaheed Day', 'Independence Day', 'Prepared By', 'Checked By', 'Reviewed By', 'Forwarded By', 'Approved By', 'Chief Coordinator', 'SICIP-BACCO Program PIU', 'Center-In-Charge'])
    assert.ok(ct.includes(s), `TD-10 has "${s}"`);
  assert.ok(ct.indexOf('Day-44') < ct.indexOf('Synopsys'), 'synopsis follows the calendar pages');
  const x = cal.worksheets[0].x;
  assert.match(x, /<rowBreaks count="3"/, 'page breaks after Page-1, Page-2 and Page-3');
  assert.match(x, /paperSize="9" scale="\d+" orientation="landscape"/);
  assert.equal(cal.worksheets[0].images, 8, 'SICIP and BACCO logos on every page');
  assert.equal((cal.files['xl/drawings/drawing1.xml'].toString().match(/txBox="1"/g) || []).length, 3, 'boxed program title above pages 2, 3 and the synopsis');
  assert.match(cal.files['xl/styles.xml'].toString(), /Times New Roman/);

  const lp = await open('lesson-plan');
  assert.equal(lp.worksheets.length, 44, 'one lesson plan per class');
  assert.equal(lp.worksheets[0].name, 'Day-1');
  const lt = textOf(lp.worksheets[2]);
  for (const s of ['TD-11', 'Lesson Plan', 'Course Name:', 'AI-Driven Freelancers Course', 'Module:', 'M-01: Custom module three', 'Competence:', 'Lesson:', 'Day-3: Topic number 3', 'Duration:', '5 Hours', 'Date/Time:', '6 Jan 2027', '9:00 AM - 2:00 PM',
    'Lesson Objectives:', '1. Write a proposal', 'Lesson Development', 'S.L No', 'Key Teaching points', 'Teaching Methods', 'Training Aids/ Materials', 'Welcome and icebreaker 3', '15 min', 'Hands-on: build a gig with ChatGPT', '60 min', 'Hands-on practice', 'Laptop, internet, AI tools', 'Quiz'])
    assert.ok(lt.includes(s), `TD-11 has "${s}"`);
  assert.match(lp.worksheets[2].x, /hidden="1"/, 'hidden column as in the template');
  assert.match(lp.worksheets[2].x, /<c r="A23"[^>]*><v>14<\/v>/, '14 numbered teaching-point rows, as in the template');
  const one = await open('lesson-plan', '?day=7');
  assert.deepEqual(one.worksheets.map((w) => w.name), ['Day-7']);
  assert.equal((await admin.req('GET', `/admin/courses/${cid}/reports/synopsis.xlsx`)).status, 404, 'synopsis is part of TD-10 now');
  page = await admin.get(`/admin/courses/${cid}/reports`);
  assert.match(page.text, /value="Custom module three"/);
});

test('only admins can download reports', async () => {
  const r = await new Client().req('GET', `/admin/courses/${cid}/reports/calendar.xlsx`);
  assert.notEqual(r.status, 200);
});
