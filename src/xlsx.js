'use strict';
/**
 * Minimal Excel (.xlsx) writer with no dependencies, covering what the course reports need:
 * text and numbers (including rich text), fonts, alignment, borders, merged cells, column widths,
 * row heights, page setup (paper, orientation, fit to width, margins), page breaks and PNG/JPEG logos.
 * The API mirrors the small part of ExcelJS the reports used, so the report code reads the same.
 */
const zlib = require('zlib');

const xml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // characters XML 1.0 does not allow
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');

const colName = (n) => { let s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
function parseRef(ref) {
  const m = /^([A-Z]+)(\d+)$/.exec(String(ref).toUpperCase());
  if (!m) throw new Error(`Bad cell reference: ${ref}`);
  let col = 0;
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { row: Number(m[2]), col };
}

// ---------- ZIP (deflate) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zip(files) {
  const local = []; const central = []; let offset = 0;
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const [name, content] of files) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const packed = zlib.deflateRawSync(data);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12); h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(packed.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(nameBuf.length, 26);
    local.push(h, nameBuf, packed);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(time, 12); c.writeUInt16LE(date, 14); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nameBuf.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += h.length + nameBuf.length + packed.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

/** Reads the files of a zip made by any tool (used by tests to check the output). */
function unzip(buf) {
  const files = {};
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('Not a zip file');
  let p = buf.readUInt32LE(e + 16);
  const count = buf.readUInt16LE(e + 10);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10); const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28); const extra = buf.readUInt16LE(p + 30); const comment = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const raw = buf.subarray(start, start + size);
    files[name] = method === 8 ? zlib.inflateRawSync(raw) : raw;
    p += 46 + nameLen + extra + comment;
  }
  return files;
}

// ---------- styles ----------
class Styles {
  constructor() {
    this.fonts = ['<font><sz val="11"/><name val="Calibri"/></font>'];
    this.borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
    this.xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
    this.fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
    this.index = new Map();
  }

  static fontXml(f = {}) {
    return `<font>${f.bold ? '<b/>' : ''}${f.italic ? '<i/>' : ''}${f.underline ? '<u/>' : ''}<sz val="${Number(f.size) || 11}"/>`
      + `<color rgb="${xml((f.color && f.color.argb) || 'FF000000')}"/><name val="${xml(f.name || 'Calibri')}"/></font>`;
  }

  add(list, x) { let i = list.indexOf(x); if (i < 0) { list.push(x); i = list.length - 1; } return i; }

  id(cell) {
    if (!cell.font && !cell.border && !cell.alignment && !cell.fill) return 0;
    const fillId = cell.fill && cell.fill.argb ? this.add(this.fills, `<fill><patternFill patternType="solid"><fgColor rgb="${xml(cell.fill.argb)}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const fontId = cell.font ? this.add(this.fonts, Styles.fontXml(cell.font)) : 0;
    const side = (k) => { const s = cell.border && cell.border[k]; return s ? `<${k} style="${xml(s.style || 'thin')}"><color rgb="${xml((s.color && s.color.argb) || 'FF000000')}"/></${k}>` : `<${k}/>`; };
    const borderId = cell.border ? this.add(this.borders, `<border>${side('left')}${side('right')}${side('top')}${side('bottom')}<diagonal/></border>`) : 0;
    const a = cell.alignment;
    const align = a ? `<alignment${a.horizontal ? ` horizontal="${xml(a.horizontal)}"` : ''}${a.vertical ? ` vertical="${a.vertical === 'middle' ? 'center' : xml(a.vertical)}"` : ''}${a.wrapText ? ' wrapText="1"' : ''}/>` : '';
    const xf = `<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyFont="1" applyBorder="1"${fillId ? ' applyFill="1"' : ''}${align ? ' applyAlignment="1">' + align + '</xf>' : '/>'}`;
    return this.add(this.xfs, xf);
  }

  toXml() {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + `<fonts count="${this.fonts.length}">${this.fonts.join('')}</fonts>`
      + `<fills count="${this.fills.length}">${this.fills.join('')}</fills>`
      + `<borders count="${this.borders.length}">${this.borders.join('')}</borders>`
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + `<cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs>`
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  }
}

// ---------- worksheet ----------
class Cell {
  constructor(row, col) { this.row = row; this.col = col; this.value = null; }
}

class Row {
  constructor(n) { this.number = n; this.height = undefined; this.pageBreak = false; }
  addPageBreak() { this.pageBreak = true; }
}

class Worksheet {
  constructor(wb, name, opts = {}) {
    this.wb = wb;
    this.name = String(name).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31);
    this.pageSetup = opts.pageSetup || {};
    this.views = opts.views || [];
    this.properties = { defaultRowHeight: 15 };
    this.columns = [];
    this.cells = new Map();
    this.rows = new Map();
    this.merges = [];
    this.images = [];
  }

  getCell(a, b) {
    const { row, col } = b === undefined ? parseRef(a) : { row: a, col: b };
    const key = `${row}:${col}`;
    if (!this.cells.has(key)) this.cells.set(key, new Cell(row, col));
    return this.cells.get(key);
  }

  getRow(n) { if (!this.rows.has(n)) this.rows.set(n, new Row(n)); return this.rows.get(n); }

  mergeCells(range) { const [s, e] = String(range).split(':'); if (e && e !== s) this.merges.push(`${s}:${e}`); }

  /** tl: 0-based { col, row } (fractional, or whole with colOff/rowOff in EMU); ext: size in pixels. */
  addImage(imageId, { tl, ext }) { this.images.push({ imageId, tl, ext }); }

  /** A text box with a thin outline: { tl, ext, text, font: { name, size, bold, italic } }. */
  addTextBox(opts) { this.images.push({ shape: true, ...opts }); }

  getImages() { return this.images.filter((x) => !x.shape); }

  colWidth(i) { const c = this.columns[i]; return (c && c.width) || 8.43; }

  rowHeight(n) { const r = this.rows.get(n); return (r && r.height) || this.properties.defaultRowHeight; }

  toXml(styles, drawingRel) {
    const ps = this.pageSetup;
    const byRow = new Map();
    for (const c of this.cells.values()) { if (!byRow.has(c.row)) byRow.set(c.row, []); byRow.get(c.row).push(c); }
    const rowNums = [...new Set([...byRow.keys(), ...[...this.rows.values()].filter((r) => r.height).map((r) => r.number)])].sort((a, b) => a - b);
    const rowsXml = rowNums.map((n) => {
      const r = this.rows.get(n);
      const cells = (byRow.get(n) || []).sort((a, b) => a.col - b.col).map((c) => cellXml(c, styles)).join('');
      return `<row r="${n}"${r && r.height ? ` ht="${r.height}" customHeight="1"` : ''}>${cells}</row>`;
    }).join('');
    const breaks = [...this.rows.values()].filter((r) => r.pageBreak).map((r) => r.number).sort((a, b) => a - b);
    const m = ps.margins || {};
    const showGrid = !(this.views[0] && this.views[0].showGridLines === false);
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + `<sheetPr>${ps.fitToPage ? '<pageSetUpPr fitToPage="1"/>' : ''}</sheetPr>`
      + `<sheetViews><sheetView workbookViewId="0"${showGrid ? '' : ' showGridLines="0"'}/></sheetViews>`
      + `<sheetFormatPr defaultRowHeight="${this.properties.defaultRowHeight}" customHeight="1"/>`
      + (this.columns.length ? `<cols>${this.columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${(c && c.width) || 8.43}" customWidth="1"${c && c.hidden ? ' hidden="1"' : ''}/>`).join('')}</cols>` : '')
      + `<sheetData>${rowsXml}</sheetData>`
      + (this.merges.length ? `<mergeCells count="${this.merges.length}">${this.merges.map((r) => `<mergeCell ref="${r}"/>`).join('')}</mergeCells>` : '')
      + (ps.horizontalCentered || ps.verticalCentered ? `<printOptions${ps.horizontalCentered ? ' horizontalCentered="1"' : ''}${ps.verticalCentered ? ' verticalCentered="1"' : ''}/>` : '')
      + `<pageMargins left="${m.left ?? 0.7}" right="${m.right ?? 0.7}" top="${m.top ?? 0.75}" bottom="${m.bottom ?? 0.75}" header="${m.header ?? 0.3}" footer="${m.footer ?? 0.3}"/>`
      + `<pageSetup paperSize="${ps.paperSize || 9}"${ps.scale ? ` scale="${Math.max(10, Math.min(400, Math.round(ps.scale)))}"` : ''} orientation="${ps.orientation === 'landscape' ? 'landscape' : 'portrait'}"${ps.fitToPage ? ` fitToWidth="${ps.fitToWidth ?? 1}" fitToHeight="${ps.fitToHeight ?? 0}"` : ''}/>`
      + (breaks.length ? `<rowBreaks count="${breaks.length}" manualBreakCount="${breaks.length}">${breaks.map((n) => `<brk id="${n}" max="16383" man="1"/>`).join('')}</rowBreaks>` : '')
      + (drawingRel ? `<drawing r:id="${drawingRel}"/>` : '')
      + '</worksheet>';
  }

  drawingXml() {
    const EMU = 9525; // per pixel at 96 dpi
    let pic = 0;
    const anchors = this.images.map((img, i) => {
      const col = Math.floor(img.tl.col); const row = Math.floor(img.tl.row);
      const colPx = Math.floor(this.colWidth(col) * 7 + 5);
      const rowPt = this.rowHeight(row + 1);
      const colOff = img.tl.colOff !== undefined ? img.tl.colOff : Math.round((img.tl.col - col) * colPx * EMU);
      const rowOff = img.tl.rowOff !== undefined ? img.tl.rowOff : Math.round((img.tl.row - row) * rowPt * 12700);
      const cx = Math.round(img.ext.width * EMU); const cy = Math.round(img.ext.height * EMU);
      const from = `<xdr:from><xdr:col>${col}</xdr:col><xdr:colOff>${colOff}</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>${rowOff}</xdr:rowOff></xdr:from><xdr:ext cx="${cx}" cy="${cy}"/>`;
      const xfrm = `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`;
      if (img.shape) {
        const f = img.font || {};
        return `<xdr:oneCellAnchor>${from}<xdr:sp macro="" textlink=""><xdr:nvSpPr><xdr:cNvPr id="${i + 2}" name="Text ${i + 1}"/><xdr:cNvSpPr txBox="1"/></xdr:nvSpPr>`
          + `<xdr:spPr>${xfrm}<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></xdr:spPr>`
          + '<xdr:txBody><a:bodyPr wrap="square" lIns="91425" tIns="45700" rIns="91425" bIns="45700" anchor="ctr" anchorCtr="0"/><a:lstStyle/>'
          + `<a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" sz="${Math.round((Number(f.size) || 18) * 100)}" b="${f.bold ? 1 : 0}" i="${f.italic ? 1 : 0}"><a:solidFill><a:srgbClr val="000000"/></a:solidFill><a:latin typeface="${xml(f.name || 'Calibri')}"/></a:rPr><a:t>${xml(img.text)}</a:t></a:r></a:p></xdr:txBody></xdr:sp><xdr:clientData/></xdr:oneCellAnchor>`;
      }
      pic++;
      return `<xdr:oneCellAnchor>${from}<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 2}" name="Logo ${pic}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>`
        + `<xdr:blipFill><a:blip r:embed="rId${pic}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>`
        + `<xdr:spPr>${xfrm}</xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`;
    }).join('');
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + `${anchors}</xdr:wsDr>`;
  }
}

function runProps(f = {}) {
  return `<rPr>${f.bold ? '<b/>' : ''}${f.italic ? '<i/>' : ''}${f.underline ? '<u/>' : ''}<sz val="${Number(f.size) || 11}"/>`
    + `<color rgb="${xml((f.color && f.color.argb) || 'FF000000')}"/><rFont val="${xml(f.name || 'Calibri')}"/></rPr>`;
}

function cellXml(c, styles) {
  const ref = `${colName(c.col)}${c.row}`;
  const s = styles.id(c);
  const sAttr = s ? ` s="${s}"` : '';
  const v = c.value;
  if (v === null || v === undefined || v === '') return `<c r="${ref}"${sAttr}/>`;
  if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${sAttr}><v>${v}</v></c>`;
  if (v && Array.isArray(v.richText)) {
    const runs = v.richText.map((t) => `<r>${runProps(t.font || c.font)}<t xml:space="preserve">${xml(t.text)}</t></r>`).join('');
    return `<c r="${ref}"${sAttr} t="inlineStr"><is>${runs}</is></c>`;
  }
  return `<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
}

// ---------- workbook ----------
class Workbook {
  constructor() {
    this.worksheets = [];
    this.media = [];
    this.creator = '';
    this.created = new Date();
    this.xlsx = { writeBuffer: async () => this.toBuffer() };
  }

  addWorksheet(name, opts) { const ws = new Worksheet(this, name, opts); this.worksheets.push(ws); return ws; }

  addImage({ buffer, extension }) { this.media.push({ buffer, ext: extension === 'png' ? 'png' : 'jpeg' }); return this.media.length - 1; }

  toBuffer() {
    const styles = new Styles();
    const files = [];
    const ct = [];
    const sheetsXml = []; const wbRels = [];
    let drawingNo = 0;
    this.worksheets.forEach((ws, i) => {
      const n = i + 1;
      let drawingRel = null;
      if (ws.images.length) {
        drawingNo++;
        drawingRel = 'rId1';
        files.push([`xl/worksheets/_rels/sheet${n}.xml.rels`, rels([['rId1', 'drawing', `../drawings/drawing${drawingNo}.xml`]])]);
        files.push([`xl/drawings/drawing${drawingNo}.xml`, ws.drawingXml()]);
        files.push([`xl/drawings/_rels/drawing${drawingNo}.xml.rels`, rels(ws.getImages().map((img, k) => [`rId${k + 1}`, 'image', `../media/image${img.imageId + 1}.${this.media[img.imageId].ext}`]))]);
        ct.push(`<Override PartName="/xl/drawings/drawing${drawingNo}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
      }
      files.push([`xl/worksheets/sheet${n}.xml`, ws.toXml(styles, drawingRel)]);
      ct.push(`<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
      sheetsXml.push(`<sheet name="${xml(ws.name)}" sheetId="${n}" r:id="rId${n}"/>`);
      wbRels.push([`rId${n}`, 'worksheet', `worksheets/sheet${n}.xml`]);
    });
    this.media.forEach((m, i) => files.push([`xl/media/image${i + 1}.${m.ext}`, m.buffer]));
    wbRels.push([`rId${this.worksheets.length + 1}`, 'styles', 'styles.xml']);
    const iso = (this.created || new Date()).toISOString().replace(/\.\d+Z$/, 'Z');
    return zip([
      ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
        + '<Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>'
        + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
        + `${ct.join('')}</Types>`],
      ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>'],
      ['docProps/core.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
        + `<dc:creator>${xml(this.creator)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created></cp:coreProperties>`],
      ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        + `<bookViews><workbookView/></bookViews><sheets>${sheetsXml.join('')}</sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels', rels(wbRels)],
      ['xl/styles.xml', styles.toXml()],
      ...files,
    ]);
  }
}

const REL = { worksheet: 'worksheet', styles: 'styles', drawing: 'drawing', image: 'image' };
function rels(list) {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + list.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${REL[type]}" Target="${xml(target)}"/>`).join('')
    + '</Relationships>';
}

module.exports = { Workbook, zip, unzip, crc32, colName, parseRef };
