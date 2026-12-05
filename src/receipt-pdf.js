'use strict';
const { MONTHS } = require('./util');
// Receipt PDF (round 3). IBM Plex Sans (full TTF, has ₹) from assets/fonts; logo from public/img.
const path = require('path');
const PDFDocument = require('pdfkit');
const { inWords } = require('./billing');

const fs = require('fs');
// Source layout (src/..), bundled function layout (files next to the function), or the working directory.
const ROOT = [path.join(__dirname, '..'), __dirname, process.cwd()].find(d => fs.existsSync(path.join(d, 'assets', 'fonts', 'IBMPlexSans_400Regular.ttf'))) || path.join(__dirname, '..');
const FONT = path.join(ROOT, 'assets', 'fonts', 'IBMPlexSans_400Regular.ttf');
const FONT_B = path.join(ROOT, 'assets', 'fonts', 'IBMPlexSans_600SemiBold.ttf');
const LOGO = path.join(ROOT, 'public', 'img', 'logo-green.png');
const GREEN = '#2E6A1C'; const BRAND = '#6ABD45'; const MUTED = '#5B6862'; const INK = '#1F2A25';
const dateText = d => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const rs = n => '₹' + Number(n || 0).toLocaleString('en-IN');
const STAGE = { Advance: 'Advance payment', Final: 'Final payment', Extra: 'Extra class charge' };

/**
 * r: { receipt_no, date, amount, gst_percent, gst_amount, gst_mode, method, reference, stage, student_name, student_code,
 *      parent_name, phone, course, class_mode, total_classes, course_fee, paid_total, via }
 * b: business details. Returns a Buffer.
 */
function receiptPdf(r, b) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Receipt ${r.receipt_no}`, Author: b.legal_name } });
    const chunks = []; doc.on('data', c => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject);
    doc.registerFont('r', FONT); doc.registerFont('b', FONT_B);
    const W = doc.page.width - 100; const L = 50;

    // Header
    try { doc.image(LOGO, L, 46, { width: 46 }); } catch { /* logo optional */ }
    doc.font('b').fontSize(14).fillColor(INK).text(b.legal_name, L + 58, 50, { width: W - 58 - 190 });
    doc.font('r').fontSize(8.5).fillColor(MUTED).text(b.address, L + 58, doc.y + 2, { width: W - 58 - 190 });
    if (b.gst_registered && b.gstin) doc.text(`GSTIN: ${b.gstin}`, L + 58, doc.y + 2);
    const title = r.gst_mode ? 'TAX INVOICE / RECEIPT' : 'RECEIPT';
    const hdrY = doc.y;
    doc.font('b').fontSize(r.gst_mode ? 12.5 : 16).fillColor(INK).text(title, L + W - 180, 50, { width: 180, align: 'right' });
    doc.font('r').fontSize(9.5).fillColor(MUTED).text(`No. ${r.receipt_no}`, L + W - 180, 72, { width: 180, align: 'right' }).text(dateText(r.date), { width: 180, align: 'right' });
    doc.y = Math.max(doc.y, hdrY);
    const lineY = Math.max(doc.y, 118) + 10;
    doc.moveTo(L, lineY).lineTo(L + W, lineY).lineWidth(3).strokeColor(BRAND).stroke();

    // Details
    let y = lineY + 18;
    const row = (k, v, bold = false) => {
      doc.font('r').fontSize(10).fillColor(MUTED).text(k, L, y, { width: 140 });
      doc.font(bold ? 'b' : 'r').fillColor(INK).text(v, L + 150, y, { width: W - 150 });
      y = Math.max(doc.y, y + 14) + 5;
    };
    row('Received from', `${r.parent_name || r.student_name}${r.phone ? ` (${r.phone})` : ''}`, true);
    row('Student', `${r.student_name}${r.student_code ? ' · ' + r.student_code : ''}`);
    row('Course', `${r.course} · ${r.class_mode}${r.total_classes ? ` · ${r.total_classes} classes` : ''}`);
    row('For', r.stage === 'Extra' ? STAGE.Extra : r.inst_of > 1 ? `Instalment ${r.inst_no} of ${r.inst_of}` : r.stage === 'Advance' && r.inst_of === 1 ? 'Course fee' : STAGE[r.stage] || r.stage);
    row('Paid by', [r.method, r.via ? r.via.toUpperCase() : null].filter(Boolean).join(' · ') + (r.reference ? ` · ${r.reference}` : ''));
    if (r.gst_mode && b.sac) row('SAC', b.sac);

    // Amounts
    y += 8;
    const total = r.gst_mode === 'exclusive' ? r.amount + (r.gst_amount || 0) : r.amount;
    const boxH = r.gst_mode ? 104 : 64;
    doc.roundedRect(L, y, W, boxH, 8).fillColor('#F3F8F0').fill();
    let by = y + 12;
    const amt = (k, v, big = false) => {
      doc.font(big ? 'b' : 'r').fontSize(big ? 12 : 10).fillColor(big ? INK : MUTED).text(k, L + 14, by, { width: W - 180 });
      doc.font(big ? 'b' : 'r').fontSize(big ? 18 : 10.5).fillColor(INK).text(v, L + W - 174, by - (big ? 4 : 0), { width: 160, align: 'right' });
      by += big ? 26 : 18;
    };
    if (r.gst_mode) {
      const taxable = r.gst_mode === 'inclusive' ? r.amount - (r.gst_amount || 0) : r.amount;
      amt('Course fee (taxable value)', rs(taxable));
      amt(`GST @ ${Number(r.gst_percent)}%`, rs(r.gst_amount || 0));
    }
    amt('Amount received', rs(total), true);
    doc.font('r').fontSize(9).fillColor(MUTED).text(inWords(total), L + 14, by - 4, { width: W - 28 });
    y += boxH + 16;
    if (r.course_fee) {
      doc.font('r').fontSize(10).fillColor(MUTED).text('Course fee', L, y, { width: 140 });
      doc.fillColor(INK).text(`${rs(r.course_fee)} · paid ${rs(r.paid_total)} · balance ${rs(Math.max(r.course_fee - r.paid_total, 0))}`, L + 150, y, { width: W - 150 });
      y = doc.y + 18;
    }

    // Footer
    y = Math.max(y + 10, 470);
    doc.save().rotate(-6, { origin: [L + 45, y + 14] });
    doc.roundedRect(L, y, 90, 28, 6).lineWidth(2).strokeColor(GREEN).stroke();
    doc.font('b').fontSize(13).fillColor(GREEN).text('PAID', L, y + 6, { width: 90, align: 'center', characterSpacing: 1.5 });
    doc.restore();
    doc.font('r').fontSize(8.5).fillColor(MUTED)
      .text([b.website && b.website.replace(/^https?:\/\/(www\.)?|\/$/g, ''), b.phone, b.email].filter(Boolean).join(' · '), L + 120, y, { width: W - 120, align: 'right' })
      .text('This is a computer-generated receipt; no signature is needed.', L + 120, doc.y + 2, { width: W - 120, align: 'right' });
    doc.end();
  });
}

module.exports = { receiptPdf };
