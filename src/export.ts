// Section 19: every report exports to Excel, PDF and CSV.
import type { Response } from 'express';
import { strToU8, zipSync } from 'fflate';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { root } from './config';

export type Column = { key: string; label: string; money?: boolean; wide?: boolean };
export type Table = { name: string; columns: Column[]; rows: Record<string, unknown>[] };
export type Report = { title: string; tables: Table[] };
export type Format = 'json' | 'csv' | 'xlsx' | 'pdf';

const text = (v: unknown) => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v));
const rupees = (v: unknown) => (typeof v === 'number' ? v / 100 : null);

// ---- CSV ----
const csvCell = (v: unknown, c: Column) => {
  let s = c.money && typeof v === 'number' ? (v / 100).toFixed(2) : text(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // a name like "=HYPERLINK(...)" must stay text in Excel
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (r: Report) => '\uFEFF' + r.tables.map((t) =>
  [r.tables.length > 1 ? csvCell(t.name, { key: '', label: '' }) : null, t.columns.map((c) => csvCell(c.label, c)).join(','),
    ...t.rows.map((row) => t.columns.map((c) => csvCell(row[c.key], c)).join(','))].filter((x) => x !== null).join('\r\n')).join('\r\n\r\n') + '\r\n';

// ---- Excel (.xlsx) ----
const xml = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const column = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : column(Math.floor(i / 26) - 1) + column(i % 26));
function sheet(t: Table) {
  const cell = (ref: string, v: unknown, c: Column, style = 0) => {
    if (c.money && typeof v === 'number') return `<c r="${ref}" s="1"><v>${v / 100}</v></c>`;
    if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
    return `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${xml(text(v))}</t></is></c>`;
  };
  const rows = [t.columns.map((c, i) => cell(`${column(i)}1`, c.label, { key: '', label: '' }, 2)).join(''),
    ...t.rows.map((r, n) => t.columns.map((c, i) => cell(`${column(i)}${n + 2}`, r[c.key], c)).join(''))];
  const widths = t.columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.wide ? 48 : 16}" customWidth="1"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths}</cols>
<sheetData>${rows.map((r, i) => `<row r="${i + 1}">${r}</row>`).join('')}</sheetData></worksheet>`;
}
export function toXlsx(r: Report) {
  const names: string[] = [];
  for (const t of r.tables) {
    let n = t.name.replace(/[[\]:*?/\\]/g, ' ').slice(0, 28) || 'Sheet';
    while (names.includes(n)) n = `${n.slice(0, 26)} 2`;
    names.push(n);
  }
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`),
    '_rels/.rels': strToU8(`${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(`${head}<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>${names.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${names.length + 1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`),
    'xl/styles.xml': strToU8(`${head}<styleSheet xmlns="${ns}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf xfId="0"/><xf xfId="0" numFmtId="4" applyNumberFormat="1"/><xf xfId="0" fontId="1" applyFont="1"/></cellXfs></styleSheet>`),
  };
  r.tables.forEach((t, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheet(t)); });
  return Buffer.from(zipSync(files));
}

// ---- PDF ----
const font = (name: string) => path.join(root, 'assets', 'fonts', name);
const DEVANAGARI = /([\u0900-\u097F\u200C\u200D]+(?:[ ][\u0900-\u097F\u200C\u200D]+)*)/;
export function toPdf(r: Report): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 32, bufferPages: true });
  doc.registerFont('r', font('NotoSans-Regular.ttf')).registerFont('b', font('NotoSans-Bold.ttf'))
    .registerFont('dr', font('NotoSansDevanagari-Regular.ttf')).registerFont('db', font('NotoSansDevanagari-Bold.ttf'));
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve) => { doc.on('data', (c) => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks))); });
  const write = (s: string, x: number, y: number, width: number, bold: boolean, align: 'left' | 'right') => {
    const parts = s.split(DEVANAGARI).filter(Boolean); // Latin and Devanagari need different fonts
    if (!parts.length) return;
    parts.forEach((p, i) => {
      doc.font(DEVANAGARI.test(p) ? (bold ? 'db' : 'dr') : bold ? 'b' : 'r');
      const opts = { width, align, continued: i < parts.length - 1 };
      if (i === 0) doc.text(p, x, y, opts); else doc.text(p, opts);
    });
  };
  const bottom = doc.page.height - 40;
  const usable = doc.page.width - 64;
  doc.font('b').fontSize(14).fillColor('#5B4595').text(`MMRC Café · ${r.title}`, 32, 32);
  doc.font('r').fontSize(8).fillColor('#555').text(`Generated ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`);
  let y = doc.y + 8;
  for (const t of r.tables) {
    const units = t.columns.reduce((a, c) => a + (c.wide ? 3 : 1), 0);
    const widths = t.columns.map((c) => ((c.wide ? 3 : 1) * usable) / units);
    const line = (values: string[], bold: boolean) => {
      doc.fontSize(7.5).font(bold ? 'b' : 'r');
      const h = Math.max(...values.map((v, i) => doc.heightOfString(v || ' ', { width: widths[i] - 4 }))) + 4;
      if (y + h > bottom) { doc.addPage(); y = 32; }
      let x = 32;
      doc.fillColor('#1F2430');
      values.forEach((v, i) => { write(v, x + 2, y + 2, widths[i] - 4, bold, t.columns[i].money && !bold ? 'right' : 'left'); x += widths[i]; });
      y += h;
      doc.moveTo(32, y).lineTo(32 + usable, y).lineWidth(0.3).strokeColor('#ccc').stroke();
    };
    if (y > bottom - 40) { doc.addPage(); y = 32; }
    doc.font('b').fontSize(10).fillColor('#1F2430').text(t.name, 32, y);
    y = doc.y + 2;
    line(t.columns.map((c) => c.label), true);
    for (const row of t.rows) line(t.columns.map((c) => (c.money && rupees(row[c.key]) !== null ? rupees(row[c.key])!.toFixed(2) : text(row[c.key]))), false);
    if (!t.rows.length) line(['Nothing in this period.', ...t.columns.slice(1).map(() => '')], false);
    y += 12;
  }
  doc.end();
  return done;
}

export async function exportReport(res: Response, format: Format, r: Report) {
  if (format === 'json') return void res.json(r);
  const name = r.title.replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-').slice(0, 80) || 'report';
  const body = format === 'csv' ? toCsv(r) : format === 'xlsx' ? toXlsx(r) : await toPdf(r);
  const type = { csv: 'text/csv; charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf' }[format];
  res.attachment(`${name}.${format}`).type(type).send(body);
}
