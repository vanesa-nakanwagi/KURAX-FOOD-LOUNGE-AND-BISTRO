import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

export function downloadReportPdf({ filename, title, from, to, sections, periodText, companyName, footerLabel = 'Department Report', orientation = 'portrait', format = 'a4', margin = 40, brandAccent = false }) {
  const document = new jsPDF({ unit: 'pt', format, orientation });
  const pageWidth = document.internal.pageSize.getWidth();
  const pageHeight = document.internal.pageSize.getHeight();

  document.setTextColor(...(brandAccent ? [176, 128, 24] : [0, 0, 0]));
  document.setFont('helvetica', 'bold');
  document.setFontSize(16);
  document.text(title, margin, 46);
  document.setFont('helvetica', 'normal');
  document.setFontSize(10);
  document.setTextColor(0, 0, 0);
  if (companyName) document.text(companyName, margin, 64);
  const periodY = companyName ? 80 : 64;
  const periodLines = document.splitTextToSize(
    periodText || `Period: ${from} to ${to}`,
    pageWidth - (margin * 2),
  );
  document.text(periodLines, margin, periodY);
  document.setDrawColor(...(brandAccent ? [176, 128, 24] : [0, 0, 0]));
  document.setLineWidth(0.7);
  const headerLineY = periodY + ((periodLines.length - 1) * 12) + 12;
  document.line(margin, headerLineY, pageWidth - margin, headerLineY);

  let cursorY = headerLineY + 18;
  sections.forEach(section => {
    if (cursorY > pageHeight - 70) {
      document.addPage();
      cursorY = 48;
    }
    document.setFont('helvetica', 'bold');
    document.setFontSize(11);
    document.text(section.title, margin, cursorY);
    autoTable(document, {
      startY: cursorY + 8,
      margin: { left: margin, right: margin, bottom: 44 },
      head: [section.columns],
      body: section.rows.length ? section.rows : [['No data for this period', ...section.columns.slice(1).map(() => '')]],
      theme: 'grid',
      styles: { font: 'helvetica', fontSize: 9, textColor: 0, fillColor: 255, lineColor: 0, lineWidth: 0.35, overflow: 'linebreak', ...section.styles },
      headStyles: { fontStyle: 'bold', textColor: 0, fillColor: 230, lineColor: 0, ...section.headStyles },
      alternateRowStyles: { fillColor: 255 },
    });
    cursorY = document.lastAutoTable.finalY + 24;
  });

  for (let page = 1; page <= document.getNumberOfPages(); page += 1) {
    document.setPage(page);
    document.setFont('helvetica', 'normal');
    document.setFontSize(8);
    document.setTextColor(0, 0, 0);
    document.text(`Kurax ${footerLabel}  |  Page ${page} of ${document.getNumberOfPages()}`, margin, pageHeight - 22);
  }

  document.save(filename);
}