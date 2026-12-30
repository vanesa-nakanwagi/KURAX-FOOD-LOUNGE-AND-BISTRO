import React from "react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";

function formatAmount(value) {
  return `UGX ${Number(value || 0).toLocaleString()}`;
}

export default function MonthlyFinancialBreakdown({
  month,
  target,
  grossSales,
  collectedSales,
  outstandingBalance,
  voidedSales = 0,
  voidedCogs = 0,
  salesBreakdown = {},
  settlementBreakdown = {},
  complimentaryPaid = 0,
  complimentaryWaived = 0,
  creditSettlements,
  creditBalance,
  expenses,
  inventoryPurchases = 0,
  inventoryPurchaseBreakdown = {},
  cashBalance = 0,
  bankBalance = 0,
  balanceSheetAssets = {},
  remaining,
  percentage,
  isDark = false,
  periodMode = "month",
  selectedDate = "",
  onPeriodModeChange,
  onSelectedDateChange,
}) {
  const progress = Math.max(0, Math.min(Number(percentage) || 0, 100));
  const textClass = isDark ? "text-zinc-400" : "text-zinc-500";
  const periodLabel = periodMode === "day" ? "Daily" : "Monthly";
  const periodValue = periodMode === "day" ? selectedDate : month;
  const salesCollections = Number(collectedSales ?? grossSales) || 0;
  const paymentMethods = {
    cash: (Number(salesBreakdown.cash) || 0) + (Number(settlementBreakdown.cash) || 0),
    mtn: (Number(salesBreakdown.mtn) || 0) + (Number(settlementBreakdown.mtn) || 0),
    airtel: (Number(salesBreakdown.airtel) || 0) + (Number(settlementBreakdown.airtel) || 0),
    card: (Number(salesBreakdown.card) || 0) + (Number(settlementBreakdown.card) || 0),
  };
  const salesProgress = Math.min(Number(grossSales) || 0, Number(target) || 0);
  const targetData = [
    { name: "Gross Sales", value: salesProgress },
    { name: "Remaining", value: Math.max(Number(remaining) || 0, 0) },
  ];
  const collectionData = [
    { name: "Collected from sales", value: salesCollections },
    { name: "Credit Settlements", value: Number(creditSettlements) || 0 },
  ];
  const balanceValue = outstandingBalance ?? creditBalance;
  const hasOutstandingBalance = balanceValue !== undefined && balanceValue !== null;
  const normalizedOutstandingBalance = Number(balanceValue) || 0;
  const normalizedCashBalance = Number(cashBalance) || 0;
  const normalizedBankBalance = Number(bankBalance) || 0;
  const assetSnapshot = balanceSheetAssets || {};
  if (hasOutstandingBalance) {
    collectionData.push({ name: "Outstanding Balance", value: normalizedOutstandingBalance });
  }
  const assetBalances = {
    cash: Number(assetSnapshot.cash ?? normalizedCashBalance) || 0,
    bank: Number(assetSnapshot.bank ?? normalizedBankBalance) || 0,
    mtn: Number(assetSnapshot.mtn) || 0,
    airtel: Number(assetSnapshot.airtel) || 0,
    receivables: Number(assetSnapshot.receivables ?? normalizedOutstandingBalance) || 0,
    inventory: Number(assetSnapshot.inventory) || 0,
    other: Number(assetSnapshot.otherCurrentAssets) || 0,
  };
  const totalCurrentAssets = assetSnapshot.totalCurrentAssets == null
    ? Object.values(assetBalances).reduce((sum, value) => sum + value, 0)
    : Number(assetSnapshot.totalCurrentAssets) || 0;
  const assetData = [
    { name: "Counter Cash", value: Math.max(assetBalances.cash, 0) },
    { name: "Bank", value: Math.max(assetBalances.bank, 0) },
    { name: "MTN Mobile Money", value: Math.max(assetBalances.mtn, 0) },
    { name: "Airtel Money", value: Math.max(assetBalances.airtel, 0) },
    { name: "Accounts Receivable", value: Math.max(assetBalances.receivables, 0) },
    { name: "Inventory", value: Math.max(assetBalances.inventory, 0) },
    { name: "Other Current Assets", value: Math.max(assetBalances.other, 0) },
  ];
  const assetColors = ["#10b981", "#3b82f6", "#f59e0b", "#ef4444", "#8b5cf6", "#06b6d4", "#a1a1aa"];
  const purchaseMethods = {
    cash: Number(inventoryPurchaseBreakdown.cash) || 0,
    mtn: Number(inventoryPurchaseBreakdown.mtn) || 0,
    airtel: Number(inventoryPurchaseBreakdown.airtel) || 0,
    card: Number(inventoryPurchaseBreakdown.card) || 0,
    boughtOnCredit: Number(inventoryPurchaseBreakdown.boughtOnCredit) || 0,
  };
  const legendGroups = [
    { title: "Target", items: [["Target", target, "#eab308"]] },
    { title: "Target Progress", items: [["Gross Sales", grossSales, "#eab308"], ["Remaining", remaining, isDark ? "#52525b" : "#a1a1aa"]] },
    {
      title: hasOutstandingBalance ? "Collections & Outstanding Balance" : "Collections",
      items: [
        ["Collected from Sales", salesCollections, "#10b981"],
        ["Credit Settlements", creditSettlements, "#8b5cf6"],
        ...(hasOutstandingBalance ? [["Outstanding Balance", normalizedOutstandingBalance, "#f59e0b"]] : []),
      ],
    },
    {
      title: "Voided Sales & Cost",
      items: [
        ["Voided Value", voidedSales, "#ef4444"],
        ["Total Voided COGS", voidedCogs, "#71717a"],
      ],
    },
    {
      title: "Collections by Payment Method (Includes Credit Repayments)",
      items: [
        ["Cash", paymentMethods.cash, "#10b981"],
        ["MTN Mobile Money", paymentMethods.mtn, "#f59e0b"],
        ["Airtel Money", paymentMethods.airtel, "#ef4444"],
        ["Card", paymentMethods.card, "#3b82f6"],
      ],
    },
    {
      title: "Inventory Purchases by Method",
      items: [
        ["Cash", purchaseMethods.cash, "#10b981"],
        ["MTN Mobile Money", purchaseMethods.mtn, "#f59e0b"],
        ["Airtel Money", purchaseMethods.airtel, "#ef4444"],
        ["Card", purchaseMethods.card, "#3b82f6"],
        ["Bought on Credit", purchaseMethods.boughtOnCredit, "#8b5cf6"],
      ],
    },
    { title: "Complimentary Items", items: [["Paid during comp approval", complimentaryPaid, "#06b6d4"], ["Complimentary Waived", complimentaryWaived, "#f97316"]] },
    {
      title: "Current Assets (Balance Sheet)",
      items: [
        ["Total current assets", totalCurrentAssets, "#651b32"],
        ...assetData.map((item, index) => [item.name, item.value, assetColors[index]]),
      ],
    },
    {
      title: "Period Expenses & Purchases",
      items: [
        ["Expenses", expenses, "#f43f5e"],
        ["Inventory Purchases", inventoryPurchases, "#06b6d4"],
      ],
    },
  ];

  return (
    <section className={`h-full min-w-0 rounded-2xl border p-5 sm:p-6 ${isDark ? "border-white/5 bg-zinc-900/40 text-zinc-100 shadow-2xl" : "border-black/5 bg-white text-zinc-900 shadow-xl"}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className={`text-[11px] font-black uppercase tracking-widest ${textClass}`}>{periodLabel} Financial Breakdown</p>
          <p className="mt-1 text-base font-black">{periodValue}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onPeriodModeChange && (
            <div className={`flex rounded-lg border p-0.5 ${isDark ? "border-zinc-700" : "border-zinc-200"}`} role="group" aria-label="Financial breakdown period">
              {["month", "day"].map(mode => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onPeriodModeChange(mode)}
                  aria-pressed={periodMode === mode}
                  className={`rounded-md px-2 py-1 text-[9px] font-black uppercase tracking-wide ${
                    periodMode === mode
                      ? "bg-yellow-500 text-black"
                      : isDark ? "text-zinc-300 hover:bg-zinc-800" : "text-zinc-600 hover:bg-zinc-100"
                  }`}
                >
                  {mode === "month" ? "Month" : "Day"}
                </button>
              ))}
            </div>
          )}
          {periodMode === "day" && onSelectedDateChange && (
            <input
              type="date"
              value={selectedDate}
              onChange={event => {
                if (event.target.value) onSelectedDateChange(event.target.value);
              }}
              aria-label="Select financial report day"
              className={`rounded-lg border px-2 py-1 text-[10px] font-bold ${
                isDark ? "border-zinc-700 bg-zinc-900 text-zinc-100" : "border-zinc-200 bg-white text-zinc-800"
              }`}
            />
          )}
          <span className={`text-[10px] font-black uppercase tracking-wider ${textClass}`}>UGX</span>
        </div>
      </div>
      <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(190px,0.9fr)]">
        <div className="relative h-[300px] min-w-0" aria-label={`${periodLabel} target and cash breakdown for ${periodValue}`}>
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Tooltip
                formatter={value => formatAmount(value)}
                contentStyle={{
                  borderRadius: "8px",
                  border: isDark ? "1px solid #3f3f46" : "1px solid #e4e4e7",
                  backgroundColor: isDark ? "#18181b" : "#ffffff",
                  color: isDark ? "#ffffff" : "#18181b",
                  fontSize: "13px",
                }}
              />
              <Pie data={targetData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={104} outerRadius={127} startAngle={90} endAngle={-270} stroke="none" isAnimationActive={false}>
                <Cell fill="#eab308" />
                <Cell fill={isDark ? "#3f3f46" : "#e4e4e7"} />
              </Pie>
              <Pie data={collectionData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={77} outerRadius={99} startAngle={90} endAngle={-270} stroke="none" isAnimationActive={false}>
                <Cell fill="#10b981" />
                <Cell fill="#8b5cf6" />
                {hasOutstandingBalance && <Cell fill="#f59e0b" />}
              </Pie>
              <Pie data={assetData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={49} outerRadius={72} startAngle={90} endAngle={-270} stroke="none" isAnimationActive={false}>
                {assetData.map((item, index) => <Cell key={item.name} fill={assetColors[index]} />)}
              </Pie>
            </PieChart>
          </ResponsiveContainer>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
            <span className={`text-2xl font-black italic ${progress >= 75 ? "text-emerald-500" : progress >= 50 ? "text-yellow-500" : progress >= 25 ? "text-orange-500" : "text-red-500"}`}>{progress.toFixed(1)}%</span>
            <span className={`text-[10px] font-black uppercase tracking-widest ${textClass}`}>of target</span>
          </div>
        </div>
        <div className="space-y-3">
          {legendGroups.map(group => (
            <div key={group.title}>
              <p className={`mb-1 text-[10px] font-black uppercase tracking-widest ${textClass}`}>{group.title}</p>
              {group.items.map(([label, value, color]) => (
                <div key={label} className="flex items-center justify-between gap-2 py-0.5">
                  <span className={`flex min-w-0 items-center gap-2 text-[11px] font-bold ${isDark ? "text-zinc-300" : "text-zinc-700"}`}>
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
                    <span className="truncate">{label}</span>
                  </span>
                  <span className="shrink-0 text-[11px] font-black">{formatAmount(value)}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
