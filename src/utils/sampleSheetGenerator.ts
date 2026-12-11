/**
 * Generates a realistic Arabic attendance sheet image on HTML5 Canvas
 * so users can immediately test the Gemini Vision OCR pipeline without
 * needing a physical sheet in front of their camera.
 */
export function generateSampleAttendanceSheetDataUrl(): string {
  const canvas = document.createElement('canvas');
  canvas.width = 1100;
  canvas.height = 1400;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Subtle desk backdrop
  ctx.fillStyle = '#e5e0d8';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Paper shadow & sheet
  ctx.fillStyle = 'rgba(15, 23, 42, 0.10)';
  ctx.fillRect(58, 52, 996, 1304);
  ctx.fillStyle = '#fdfcf9';
  ctx.fillRect(50, 44, 996, 1304);

  // Paper outer border
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 2;
  ctx.strokeRect(50, 44, 996, 1304);

  const today = new Date();
  const dateStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

  // Header title
  ctx.direction = 'rtl';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 34px "Cairo", Arial, sans-serif';
  ctx.fillText('استمارة تسجيل حضور الطلبة اليومي', 548, 118);

  ctx.fillStyle = '#475569';
  ctx.font = '20px "IBM Plex Sans Arabic", Arial, sans-serif';
  ctx.fillText('كلية علوم الحاسوب وتكنولوجيا المعلومات — قسم هندسة البرمجيات', 548, 158);

  // Metadata box
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(96, 190, 904, 112);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 22px "Cairo", Arial, sans-serif';
  ctx.fillText('المادة: هندسة البرمجيات المتقدمة', 976, 234);
  ctx.fillText('التدريسي: د. علي حسين جاسم', 976, 278);

  ctx.textAlign = 'left';
  ctx.font = '22px "Cairo", Arial, sans-serif';
  ctx.fillText(`التاريخ: ${dateStr}`, 120, 234);
  ctx.fillText('المرحلة: الثالثة — شعبة أ', 120, 278);

  // Table geometry (RTL: right-to-left columns)
  const tableX = 96;
  const tableY = 336;
  const tableW = 904;
  const headerH = 56;
  const rowH = 92;

  // Column widths from left to right: [Notes 210] [Signature 250] [Student Name 364] [Index 80]
  const colNotesW = 210;
  const colSigW = 250;
  const colNameW = 364;
  const colIdxW = 80;

  const xNotes = tableX;
  const xSig = xNotes + colNotesW;
  const xName = xSig + colSigW;
  const xIdx = xName + colNameW;

  // Table header fill
  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(tableX, tableY, tableW, headerH);

  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(tableX, tableY, tableW, headerH);

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 21px "Cairo", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('ت', xIdx + colIdxW / 2, tableY + 36);
  ctx.fillText('اسم الطالب الكامل', xName + colNameW / 2, tableY + 36);
  ctx.fillText('التوقيع', xSig + colSigW / 2, tableY + 36);
  ctx.fillText('ملاحظات', xNotes + colNotesW / 2, tableY + 36);

  const sampleRows = [
    { name: 'أحمد محمد علي الساعدي', signed: true, note: '' },
    { name: 'فاطمة حسن كريم الموسوي', signed: true, note: '' },
    { name: 'مصطفى كامل عبد الله', signed: false, note: 'غائب' },
    { name: 'نور الهدى صباح مهدي', signed: true, note: '' },
    { name: 'حسين علاء الدين رشيد', signed: true, note: '' },
    { name: 'زينب ستار جبار الشمري', signed: false, note: '' },
    { name: 'عمر فاروق عبد الرحمن', signed: true, note: '' },
    { name: 'مريم طارق نوري البصري', signed: true, note: 'متأخرة 10 د' },
  ];

  sampleRows.forEach((row, index) => {
    const y = tableY + headerH + index * rowH;
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(tableX, y, tableW, rowH);

    // Vertical dividers
    [xSig, xName, xIdx].forEach((vx) => {
      ctx.beginPath();
      ctx.moveTo(vx, tableY);
      ctx.lineTo(vx, y + rowH);
      ctx.stroke();
    });

    // Row index
    ctx.fillStyle = '#334155';
    ctx.font = '20px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(String(index + 1), xIdx + colIdxW / 2, y + 54);

    // Student name
    ctx.fillStyle = '#0f172a';
    ctx.font = '22px "IBM Plex Sans Arabic", Arial, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(row.name, xIdx - 18, y + 54);

    // Notes
    if (row.note) {
      ctx.fillStyle = row.signed ? '#334155' : '#991b1b';
      ctx.font = '18px "IBM Plex Sans Arabic", Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(row.note, xNotes + colNotesW / 2, y + 54);
    }

    // Realistic blue ink signature if signed
    if (row.signed) {
      ctx.save();
      ctx.strokeStyle = '#1d4ed8';
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const cx = xSig + colSigW / 2;
      const cy = y + rowH / 2 + 4;
      ctx.beginPath();
      const seed = (index + 1) * 19;
      ctx.moveTo(cx - 58, cy + ((seed % 7) - 3));
      ctx.bezierCurveTo(
        cx - 34,
        cy - 24 + (seed % 9),
        cx - 12,
        cy + 20 - (seed % 5),
        cx + 8,
        cy - 12
      );
      ctx.bezierCurveTo(
        cx + 24,
        cy - 28,
        cx + 32,
        cy + 18,
        cx + 56,
        cy - 6 + (seed % 7)
      );
      ctx.stroke();

      // Secondary flourish underline
      ctx.beginPath();
      ctx.moveTo(cx - 42, cy + 16);
      ctx.quadraticCurveTo(cx, cy + 8, cx + 44, cy + 14);
      ctx.stroke();
      ctx.restore();
    }
  });

  // Footer signature line
  const footerY = tableY + headerH + sampleRows.length * rowH + 64;
  ctx.fillStyle = '#334155';
  ctx.font = '20px "Cairo", Arial, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText('توقيع أستاذ المادة: د. علي حسين', 990, footerY);

  return canvas.toDataURL('image/png');
}

/**
 * Generates a clean blank printable attendance sheet PDF/image
 */
export function downloadBlankAttendanceTemplate(): void {
  const canvas = document.createElement('canvas');
  canvas.width = 1240;
  canvas.height = 1754; // A4 ratio
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.direction = 'rtl';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 36px "Cairo", Arial, sans-serif';
  ctx.fillText('ورقة تسجيل حضور الطلبة', 620, 100);

  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 2;
  ctx.strokeRect(80, 140, 1080, 120);

  ctx.textAlign = 'right';
  ctx.font = '22px "Cairo", Arial, sans-serif';
  ctx.fillText('اسم المادة: ........................................', 1130, 190);
  ctx.fillText('اسم التدريسي: .....................................', 1130, 236);
  ctx.textAlign = 'left';
  ctx.fillText('التاريخ: ........ / ........ / 202....', 110, 190);
  ctx.fillText('القسم / المرحلة: ..........................', 110, 236);

  const tableX = 80;
  const tableY = 290;
  const tableW = 1080;
  const headerH = 58;
  const rowH = 74;

  const colNotesW = 240;
  const colSigW = 280;
  const colNameW = 480;
  const colIdxW = 80;

  const xNotes = tableX;
  const xSig = xNotes + colNotesW;
  const xName = xSig + colSigW;
  const xIdx = xName + colNameW;

  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(tableX, tableY, tableW, headerH);
  ctx.strokeStyle = '#0f172a';
  ctx.strokeRect(tableX, tableY, tableW, headerH);

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 22px "Cairo", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('ت', xIdx + colIdxW / 2, tableY + 38);
  ctx.fillText('اسم الطالب الكامل', xName + colNameW / 2, tableY + 38);
  ctx.fillText('التوقيع', xSig + colSigW / 2, tableY + 38);
  ctx.fillText('ملاحظات', xNotes + colNotesW / 2, tableY + 38);

  for (let i = 0; i < 18; i++) {
    const y = tableY + headerH + i * rowH;
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(tableX, y, tableW, rowH);
    [xSig, xName, xIdx].forEach((vx) => {
      ctx.beginPath();
      ctx.moveTo(vx, tableY);
      ctx.lineTo(vx, y + rowH);
      ctx.stroke();
    });
    ctx.fillStyle = '#64748b';
    ctx.font = '18px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(String(i + 1), xIdx + colIdxW / 2, y + 44);
  }

  const link = document.createElement('a');
  link.download = 'blank-attendance-sheet.png';
  link.href = canvas.toDataURL('image/png');
  link.click();
}
