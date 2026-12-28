import { Download } from 'lucide-react';
import { downloadCreditSummaryCsv } from '../../utils/creditSummaryReport';

export default function CreditSummaryDownloadButton({ credits, staffName, period, periodValue }) {
  return (
    <button
      type="button"
      onClick={() => downloadCreditSummaryCsv(credits, { staffName, period, periodValue })}
      className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-md border border-white/20 bg-white/10 px-2 py-1.5 text-[9px] font-bold uppercase text-white hover:bg-white/20"
    >
      <Download size={12} />
      Download report
    </button>
  );
}
