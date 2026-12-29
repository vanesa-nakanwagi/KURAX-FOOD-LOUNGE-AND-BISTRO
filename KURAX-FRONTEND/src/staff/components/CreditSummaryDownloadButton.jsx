import { FileText } from 'lucide-react';
import { buildCreditSummarySections } from '../../utils/creditSummaryReport';
import { downloadReportPdf } from '../reportExport';

export default function CreditSummaryDownloadButton({ credits, staffName, period, periodValue }) {
  function downloadPdf() {
    const periodLabel = period === 'month' ? 'Month' : 'Business date';
    const periodSlug = String(periodValue || 'all-dates').replace(/[^a-zA-Z0-9-]/g, '-');
    downloadReportPdf({
      filename: `credit-summary-${periodSlug}.pdf`,
      title: 'Credit summary report',
      periodText: `${periodLabel}: ${periodValue || 'All dates'} · Staff: ${staffName || 'Staff'}`,
      companyName: 'Kurax Food Lounge & Bistro',
      footerLabel: 'Credit Summary',
      format: 'a5',
      margin: 24,
      sections: buildCreditSummarySections(credits),
    });
  }

  return (
    <button
      type="button"
      onClick={downloadPdf}
      className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-md border border-white/20 bg-white/10 px-2 py-1.5 text-[9px] font-bold uppercase text-white hover:bg-white/20"
    >
      <FileText size={12} />
      Download PDF
    </button>
  );
}
