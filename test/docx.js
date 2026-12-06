'use strict';
/** Builds a minimal real .docx (Word heading styles, bold runs, tables) for import tests. */
const JSZip = require('jszip');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const run = (text, bold) => `<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
const para = (text, { style, bold } = {}) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${run(text, bold)}</w:p>`;
const table = (rows) => `<w:tbl><w:tblPr/>${rows.map((r) => `<w:tr>${r.map((c) => `<w:tc>${(Array.isArray(c) ? c : [c]).map((x) => (typeof x === 'string' ? para(x) : para(x.text, x))).join('')}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;

/** blocks: ['h1'|'h2'|'h3'|'p'|'b', text] or ['table', rows] */
async function makeDocx(blocks) {
  const body = blocks.map(([k, v]) => {
    if (k === 'table') return table(v);
    if (/^h[1-3]$/.test(k)) return para(v, { style: `Heading${k[1]}` });
    return para(v, { bold: k === 'b' });
  }).join('');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  zip.file('word/styles.xml', `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${[1, 2, 3].map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/></w:style>`).join('')}</w:styles>`);
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** A course guide with `n` classes in the same layout as the SICIP-BACCO guide. */
function guideBlocks(n, { prefix = 'Topic' } = {}) {
  const blocks = [['h1', 'Contents'], ['p', 'Table of contents'], ['h1', 'Part A - Program Design'], ['h2', 'A1. Program at a glance'], ['p', 'Forty-four practical classes.'], ['h1', 'Part B - Class-by-Class Course Material']];
  for (let i = 1; i <= n; i++) {
    blocks.push(
      ['h2', `Class ${i}: ${prefix} ${i}`],
      ['p', `Module 1 - Skills | Week 1 | 5 hours`],
      ['h3', 'Learning objectives'], ['p', `Understand ${prefix.toLowerCase()} ${i}`],
      ['h3', 'Session flow (9:00 AM - 2:00 PM)'], ['table', [['Start', 'Min', 'Activity'], ['9:00 AM', "15'", 'Secret trainer icebreaker']]],
      ['h3', 'Key concepts 1 - Basics'], ['p', `Concept text for class ${i}`],
      ['h3', 'Assignment'], ['table', [[[{ text: 'Submit before the next class', bold: true }, `Write a one-page plan for class ${i}.`]]]],
      ['b', 'Differentiation for mixed backgrounds: pair strong and new learners.'],
      ['h3', `Class ${i} quiz (2 MCQs)`],
      ['b', '1. Which is correct?'], ['p', 'A. Wrong'], ['p', 'B. Right'], ['p', 'C. Wrong too'], ['p', 'D. Also wrong'],
      ['b', '2. Pick the first option'], ['p', 'A. First'], ['p', 'B. Second'], ['p', 'C. Third'], ['p', 'D. Fourth'],
      ['table', [['Q', 'Answer', 'Why'], ['1', 'B', 'Because B is right.'], ['2', 'A', 'It is the first.']]],
    );
  }
  blocks.push(['h1', 'Sources'], ['p', 'CBLM modules']);
  return blocks;
}

module.exports = { makeDocx, guideBlocks };
