import React from "react";
import { RefreshCw, RotateCcw, CheckCircle2, AlertTriangle, CreditCard } from "lucide-react";
import { fmt } from "../utils/helpers";

export default function EndOfShift({ 
  dayClosed,
  hasPhysicalCount,
  sys,
  physCash,
  physMomoMTN,
  physMomoAirtel,
  physCard,
  pettyCashToday = {},
  postedCashbookTransactions = [],
  cashbookAccountability = {},
  accountabilityError = "",
  varCash = 0,
  varTotal,
  isFinalizing,
  error,
  handleDayClosure,
  setActiveSection,
  isDark = false,
  cardBgClass = "bg-white border border-gray-200 shadow-sm",
  textClass = "text-gray-900",
  // ─── NEW CREDIT PROPS ─────────────────────────────────────────────────────
  creditSettledToday = 0,      // Accountant‑entered settled credits today
  creditOutstandingToday = 0,  // Accountant‑entered outstanding credits after today's payments
}) {
  const physicalTotal = physCash + physMomoMTN + physMomoAirtel + physCard;
  const systemCreditSettled = Number(sys.credit_settlements) || 0;
  const pettyCashEntries = Array.isArray(pettyCashToday.entries) ? pettyCashToday.entries : [];
  const cashbookTotals = cashbookAccountability;
  const accountTotals = Array.isArray(cashbookTotals.by_account) ? cashbookTotals.by_account : [];
  const money = (amount) => `UGX ${fmt(Number(amount) || 0)}`;

  return (
    <div className="max-w-3xl mx-auto space-y-10 animate-in fade-in slide-in-from-bottom-6 duration-700">
      <div className="text-center">
        <h2 className={`text-2xl font-medium text-yellow-900 uppercase tracking-tighter ${textClass}`}>
          Day Finalization
        </h2>
        <p className="text-zinc-600 text-[13px] font-medium mt-2 tracking-widest italic opacity-80">
          Compare system closing balances with physical counts
        </p>
      </div>

      {dayClosed && (
        <div className="rounded-2xl bg-emerald-50 border border-emerald-200 p-4 text-center">
          <div className="flex items-center justify-center gap-2">
            <CheckCircle2 size={18} className="text-emerald-600" />
            <p className="text-[10px] font-black text-emerald-700 uppercase tracking-wider">
              Day has been closed - All totals have been reset to zero
            </p>
          </div>
        </div>
      )}

      {!hasPhysicalCount && !dayClosed && (
        <div className="rounded-2xl bg-red-50 border border-red-200 p-4 text-center">
          <div className="flex items-center justify-center gap-2">
            <AlertTriangle size={18} className="text-red-600" />
            <p className="text-[10px] font-black text-red-700 uppercase tracking-wider">
              ⚠️ You must enter physical count before closing the day!
            </p>
          </div>
          <button 
            onClick={() => setActiveSection("PHYSICAL_COUNT")}
            className="mt-3 px-4 py-2 bg-yellow-500 text-black rounded-xl text-[9px] font-black hover:bg-yellow-600 transition-all"
          >
            Go to Physical Count
          </button>
        </div>
      )}

      <div className={`rounded-3xl p-10 shadow-lg relative overflow-hidden transition-all duration-300 ${cardBgClass}`}>
        <div className="absolute top-0 right-0 w-32 h-32 bg-yellow-500/10 blur-[60px] rounded-full"/>

        <h3 className="text-[10px] font-black uppercase text-gray-500 tracking-[0.25em] mb-8 text-center">
          Verification Summary
        </h3>

        <div className="space-y-6 mb-8">
          {/* System Gross */}
          <div className="flex justify-between items-center border-b border-gray-100 pb-5">
            <span className="text-gray-500 text-[11px] font-black uppercase tracking-wider">Today's Receipts</span>
            <span className={`text-2xl font-black ${textClass}`}>
              {dayClosed ? "UGX 0" : `UGX ${fmt(sys.gross)}`}
            </span>
          </div>
          
          {/* Physical Total (cash + momo + card) */}
          <div className="flex justify-between items-center border-b border-gray-100 pb-5">
            <span className="text-gray-500 text-[11px] font-black uppercase tracking-wider">Physical Total (Cash + Momo + Card)</span>
            <span className={`text-2xl font-black ${textClass}`}>
              {dayClosed ? "UGX 0" : `UGX ${fmt(physicalTotal)}`}
            </span>
          </div>
          
          {/* Closing Variance */}
          <div className="flex justify-between items-center border-b border-gray-100 pb-5">
            <span className="text-gray-500 text-[11px] font-black uppercase tracking-wider">Closing Variance</span>
            <div className="text-right">
              <span className={`text-2xl font-black ${dayClosed ? "text-emerald-600" : varTotal >= 0 ? "text-emerald-600" : "text-rose-600"}`}>
                {dayClosed ? "UGX 0" : `${varTotal >= 0 ? "+" : ""}UGX ${fmt(varTotal)}`}
              </span>
              <p className="text-[8px] font-black uppercase text-gray-400 mt-1">
                {dayClosed ? "Day Closed" : (varTotal === 0 ? "Balanced" : varTotal > 0 ? "Overage" : "Shortage")}
              </p>
            </div>
          </div>

          <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-5 space-y-4">
            <div>
              <p className="text-[10px] font-black uppercase text-gray-700 tracking-widest">
                Expense and transaction accountability
              </p>
              <p className="text-[9px] text-gray-500 mt-1">
                Only active posted Cashbook transactions are included. These details explain the ledger balance and are not deducted a second time.
              </p>
            </div>

            {accountabilityError && (
              <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[9px] font-bold text-red-700">
                {accountabilityError}
              </p>
            )}

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div className="rounded-xl bg-white p-3">
                <p className="text-[8px] font-black uppercase text-gray-400">Petty cash expenses</p>
                <p className="text-sm font-black text-gray-800">{dayClosed ? money(0) : money(pettyCashToday.total_out)}</p>
              </div>
              <div className="rounded-xl bg-white p-3">
                <p className="text-[8px] font-black uppercase text-gray-400">Cashbook receipts</p>
                <p className="text-sm font-black text-emerald-700">{dayClosed ? money(0) : money(cashbookTotals.total_receipts)}</p>
              </div>
              <div className="rounded-xl bg-white p-3">
                <p className="text-[8px] font-black uppercase text-gray-400">Cashbook payments</p>
                <p className="text-sm font-black text-rose-700">{dayClosed ? money(0) : money(cashbookTotals.total_payments)}</p>
              </div>
              <div className="rounded-xl bg-white p-3">
                <p className="text-[8px] font-black uppercase text-gray-400">Expected cash on hand</p>
                <p className="text-sm font-black text-gray-800">{dayClosed ? money(0) : money(sys.cash)}</p>
              </div>
            </div>

            {!dayClosed && (
              <>
                <div className="flex justify-between items-center border-t border-amber-200 pt-3">
                  <span className="text-[9px] font-black uppercase text-gray-600">Physical cash counted</span>
                  <span className="text-sm font-black text-gray-800">{money(physCash)}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-[9px] font-black uppercase text-gray-600">Cash variance</span>
                  <span className={`text-sm font-black ${varCash >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
                    {varCash >= 0 ? "+" : "-"}{money(Math.abs(varCash))}
                  </span>
                </div>

                {accountTotals.length > 0 && (
                  <div className="border-t border-amber-200 pt-3 space-y-2">
                    <p className="text-[8px] font-black uppercase tracking-wider text-gray-500">Posted Cashbook by account</p>
                    {accountTotals.map((account) => (
                      <div key={account.cash_account_code || account.cash_account_name} className="flex flex-wrap justify-between gap-x-4 text-[9px] text-gray-600">
                        <span className="font-bold">{account.cash_account_name} ({account.cash_account_type})</span>
                        <span>Received {money(account.receipts)} / Paid {money(account.payments)}</span>
                      </div>
                    ))}
                  </div>
                )}

                {(pettyCashEntries.length > 0 || postedCashbookTransactions.length > 0) && (
                  <div className="border-t border-amber-200 pt-3 space-y-2">
                    <p className="text-[8px] font-black uppercase tracking-wider text-gray-500">Today's recorded transactions</p>
                    {pettyCashEntries.map((entry) => (
                      <div key={`petty-${entry.id}`} className="flex justify-between gap-4 text-[9px] text-gray-600">
                        <span className="min-w-0 truncate">{entry.category || "Petty cash"}: {entry.description || "Expense"}</span>
                        <span className="shrink-0 font-bold">{money(entry.amount)}</span>
                      </div>
                    ))}
                    {postedCashbookTransactions.map((transaction) => (
                      <div key={`cashbook-${transaction.id}`} className="flex justify-between gap-4 text-[9px] text-gray-600">
                        <span className="min-w-0 truncate">
                          {transaction.transaction_type} - {transaction.category} ({transaction.cash_account_name || transaction.payment_method}): {transaction.description}
                        </span>
                        <span className="shrink-0 font-bold">{money(transaction.amount)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>

          {/* ─── CREDIT SECTION ───────────────────────────────────────────── */}
          <div className="bg-gray-50 rounded-2xl p-5 space-y-4 border border-gray-100">
            <div className="flex items-center gap-2">
              <CreditCard size={14} className="text-yellow-600" />
              <p className="text-[10px] font-black uppercase text-gray-600 tracking-widest">Credit Summary for Today</p>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-[8px] font-black uppercase text-gray-400">Settled Credits (Recorded)</p>
                <p className={`text-lg font-black ${textClass}`}>
                  {dayClosed ? "UGX 0" : `UGX ${fmt(creditSettledToday)}`}
                </p>
                <p className="text-[8px] text-gray-400 mt-1">Amount collected from credit customers today</p>
              </div>
              <div>
                <p className="text-[8px] font-black uppercase text-gray-400">Outstanding Credits (Remaining)</p>
                <p className={`text-lg font-black ${textClass}`}>
                  {dayClosed ? "UGX 0" : `UGX ${fmt(creditOutstandingToday)}`}
                </p>
                <p className="text-[8px] text-gray-400 mt-1">Credit balance still owed after today's settlements</p>
              </div>
            </div>
            <div className="pt-2 border-t border-gray-200">
              <div className="flex justify-between items-center">
                <span className="text-[8px] font-black uppercase text-gray-400">System Settled Credits (from sales)</span>
                <span className={`text-sm font-black ${textClass}`}>
                  {dayClosed ? "UGX 0" : `UGX ${fmt(systemCreditSettled)}`}
                </span>
              </div>
              <p className="text-[7px] text-gray-400 mt-1">
                {creditSettledToday !== systemCreditSettled && !dayClosed
                  ? "⚠️ Entered settled credits differ from system records – review credit settlements"
                  : "✓ Matches system records"}
              </p>
            </div>
          </div>
        </div>

        <div className="bg-gray-50 rounded-2xl p-5 mb-8 space-y-2.5 border border-gray-100">
          <p className="text-[11px] font-black uppercase text-gray-600 tracking-widest mb-3">This will</p>
          {[
            "Archive all today's orders across all staff",
            "Clear kitchen, barista & bar ticket boards",
            "Reset all gross / revenue totals to zero",
            "Reset all physical count entries to zero",
            "Reset variance analysis to zero",
            "Expire any pending void requests",
            "Save a permanent audit record of today's close",
            "Keep credit ledger intact (month‑long persistence)",
          ].map((item, i) => (
            <div key={i} className="flex items-center gap-2.5">
              <div className="w-4 h-4 rounded-full bg-yellow-100 border border-yellow-200 flex items-center justify-center shrink-0">
                <div className="w-1.5 h-1.5 rounded-full bg-yellow-500"/>
              </div>
              <p className="text-[11px] font-bold text-gray-600">{item}</p>
            </div>
          ))}
        </div>

        {error && (
          <div className="flex items-start gap-3 bg-red-50 border border-red-200 rounded-2xl p-4 mb-6">
            <AlertTriangle size={16} className="text-red-600 shrink-0 mt-0.5"/>
            <p className="text-[11px] font-bold text-red-700">{error}</p>
          </div>
        )}

        <button onClick={handleDayClosure} disabled={isFinalizing || !hasPhysicalCount || dayClosed}
          className={`w-full bg-gradient-to-r from-yellow-500 to-yellow-600 text-black font-black uppercase text-[12px] tracking-[0.15em]
            py-6 rounded-2xl transition-all duration-300 flex items-center justify-center gap-4 shadow-lg shadow-yellow-500/20
            ${(isFinalizing || !hasPhysicalCount || dayClosed) ? "opacity-50 cursor-not-allowed" : "hover:scale-[1.02] hover:shadow-xl"}`}>
          {isFinalizing
            ? <><RefreshCw size={18} className="animate-spin"/> Closing Accounts…</>
            : dayClosed 
              ? <><CheckCircle2 size={18}/> Day Already Closed</>
              : <><RotateCcw size={18}/> Close Accounts & Reset Dashboard</>}
        </button>
        
        {!hasPhysicalCount && !dayClosed && (
          <p className="text-center text-[9px] text-red-600 mt-3 font-bold">
            Physical count required before closing
          </p>
        )}
        
        {dayClosed && (
          <p className="text-center text-[9px] text-emerald-600 mt-3 font-bold">
            This day has been closed. All revenue and physical count totals have been archived.
          </p>
        )}
      </div>
    </div>
  );
}