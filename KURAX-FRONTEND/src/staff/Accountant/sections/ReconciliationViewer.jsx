import React, { useCallback, useEffect, useState } from "react";
import { useData } from "../../../customer/components/context/DataContext";
import API_URL from "../../../config/api";
import ReconciliationOverview from "./ReconciliationOverview";
import PaymentReconciliationSection from "./PaymentReconciliationSection";
import { kampalaDate } from "../utils/helpers";
import { getExpectedClosingBalances } from "../utils/reconciliationBalances";

export default function ReconciliationViewer({ userName = "Staff", dark = false, onlyReconciliation = false }) {
  const { todaySummary, dayClosed, refreshData, businessDate } = useData() || {};
  const [physical, setPhysical] = useState(null);
  const [credits, setCredits] = useState(null);
  const [pettyCash, setPettyCash] = useState(null);
  const [voidRequests, setVoidRequests] = useState(null);
  const [profitData, setProfitData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [summaryAvailable, setSummaryAvailable] = useState(false);
  const [physicalAvailable, setPhysicalAvailable] = useState(false);
  const activeBusinessDate = businessDate || kampalaDate();
  const [selectedMonthOverride, setSelectedMonthOverride] = useState(null);
  const selectedMonth = selectedMonthOverride || activeBusinessDate.slice(0, 7);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const results = await Promise.allSettled([
        fetch(`${API_URL}/api/accountant/today?t=${Date.now()}`).then(response => {
          if (!response.ok) throw new Error(`Daily summary request failed: ${response.status}`);
          return response.json();
        }),
        fetch(`${API_URL}/api/accountant/physical-count?t=${Date.now()}`).then(response => {
          if (!response.ok) throw new Error(`Physical count request failed: ${response.status}`);
          return response.json();
        }),
        fetch(`${API_URL}/api/cashier-ops/credits?t=${Date.now()}`).then(response => {
          if (!response.ok) throw new Error(`Credits request failed: ${response.status}`);
          return response.json();
        }),
        fetch(`${API_URL}/api/accountant/petty-cash?date=${activeBusinessDate}`).then(response => {
          if (!response.ok) throw new Error(`Petty cash request failed: ${response.status}`);
          return response.json();
        }),
        fetch(`${API_URL}/api/orders/void-requests`).then(response => {
          if (!response.ok) throw new Error(`Void requests failed: ${response.status}`);
          return response.json();
        }),
        fetch(`${API_URL}/api/summaries/monthly-profit?month=${selectedMonth}`).then(response => {
          if (!response.ok) throw new Error(`Monthly profit request failed: ${response.status}`);
          return response.json();
        }),
      ]);
      const [summaryResult, physicalResult, creditsResult, pettyResult, voidsResult, profitResult] = results;
      const failures = results.filter(result => result.status === "rejected");
      failures.forEach(result => console.error("Reconciliation viewer request failed:", result.reason));
      setError(failures.length > 0);

      if (summaryResult.status === "fulfilled") {
        setSummary(summaryResult.value);
        setSummaryAvailable(true);
      } else {
        setSummary(null);
        setSummaryAvailable(false);
      }
      if (physicalResult.status === "fulfilled") {
        setPhysical(physicalResult.value);
        setPhysicalAvailable(physicalResult.value?.has_count === true);
      } else {
        setPhysical(null);
        setPhysicalAvailable(false);
      }
      if (creditsResult.status === "fulfilled") {
        const rows = creditsResult.value;
        setCredits(rows.filter(credit => {
          const creditDate = credit.business_date
            ? String(credit.business_date).slice(0, 10)
            : credit.created_at
              ? kampalaDate(credit.created_at)
              : "";
          return creditDate.slice(0, 7) === activeBusinessDate.slice(0, 7);
        }));
      }
      if (pettyResult.status === "fulfilled") setPettyCash(pettyResult.value);
      if (voidsResult.status === "fulfilled") setVoidRequests(voidsResult.value);
      if (profitResult.status === "fulfilled") setProfitData(profitResult.value);
    } catch (requestError) {
      console.error("Reconciliation viewer load failed:", requestError);
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [activeBusinessDate, selectedMonth]);

  const [summary, setSummary] = useState(null);

  useEffect(() => {
    load();
    const interval = setInterval(load, 30000);
    return () => clearInterval(interval);
  }, [load]);

  const src = summary || todaySummary || {};
  const sys = {
    cash: Number(src.total_cash) || 0,
    card: Number(src.card_reconciliation_expected ?? src.total_card) || 0,
    mtn: Number(src.mtn_reconciliation_expected ?? src.total_mtn) || 0,
    airtel: Number(src.airtel_reconciliation_expected ?? src.total_airtel) || 0,
    gross: Number(src.total_gross) || 0,
    orders: Number(src.order_count) || 0,
    credit_settlements: Number(src.total_settled_credits ?? src.credit_settlements_today) || 0,
  };
  const physCash = Number(physical?.cash) || 0;
  const physMomoMTN = Number(physical?.mtn) || 0;
  const physMomoAirtel = Number(physical?.airtel) || 0;
  const physCard = Number(physical?.card) || 0;
  const pettyExpenses = Number(pettyCash?.total_out) || 0;
  const expectedClosingBalances = getExpectedClosingBalances({
    ...src,
    cash_on_counter: src.cash_on_counter ?? pettyCash?.cash_on_counter,
    cash_closing_balance: src.cash_closing_balance ?? pettyCash?.cash_closing_balance,
  }, {
    cash: sys.cash - pettyExpenses,
    card: sys.card,
    mtn: sys.mtn,
    airtel: sys.airtel,
  });
  const reconciliationSys = {
    ...sys,
    ...expectedClosingBalances,
  };
  const varCash = physCash - expectedClosingBalances.cash;
  const paymentTransfers = Array.isArray(summary?.payment_channel_transfers)
    ? summary.payment_channel_transfers
    : [];
  const hasSummary = summaryAvailable || (!summary && Boolean(todaySummary));

  if (onlyReconciliation) {
    return (
      <PaymentReconciliationSection
        sys={reconciliationSys}
        paymentTransfers={paymentTransfers}
        physCash={physCash}
        physMomoMTN={physMomoMTN}
        physMomoAirtel={physMomoAirtel}
        physCard={physCard}
        varCash={varCash}
        varMTN={physMomoMTN - reconciliationSys.mtn}
        varAirtel={physMomoAirtel - reconciliationSys.airtel}
        varCard={physCard - reconciliationSys.card}
        summaryAvailable={hasSummary}
        physicalAvailable={physicalAvailable}
        credits={credits}
        creditsAvailable={Array.isArray(credits)}
      />
    );
  }

  return (
    <ReconciliationOverview
      dayClosed={dayClosed}
      sys={reconciliationSys}
      paymentTransfers={paymentTransfers}
      physCash={physCash}
      physMomoMTN={physMomoMTN}
      physMomoAirtel={physMomoAirtel}
      physCard={physCard}
      pettyCashToday={pettyCash}
      varCash={varCash}
      varMTN={physMomoMTN - reconciliationSys.mtn}
      varAirtel={physMomoAirtel - reconciliationSys.airtel}
      varCard={physCard - reconciliationSys.card}
      varTotal={varCash + (physMomoMTN - reconciliationSys.mtn) + (physMomoAirtel - reconciliationSys.airtel) + (physCard - reconciliationSys.card)}
      hasPhysicalCount={physicalAvailable}
      creditsLedger={credits}
      creditsLoading={loading}
      voidRequests={voidRequests || []}
      voidRequestsLoading={loading}
      profitData={profitData}
      profitLoad={loading}
      selectedMonth={selectedMonth}
      setSelectedMonth={setSelectedMonthOverride}
      userName={userName}
      summaryAvailable={hasSummary}
      refreshDashboard={async () => { await load(); await refreshData?.(); }}
      setActiveSection={() => {}}
      handleDayClosure={() => {}}
      isFinalizing={false}
      error={error ? "Data source error." : null}
      dark={dark}
    />
  );
}
