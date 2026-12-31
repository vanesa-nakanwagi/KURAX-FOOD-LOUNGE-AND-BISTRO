export function findCashierClosingSummary(rows, businessDate) {
  if (!Array.isArray(rows)) return null;
  return rows.find(
    (row) => String(row?.closing_date || "").slice(0, 10) === businessDate
  ) || null;
}

export function getCashierClosingCardValues(summary) {
  const cashRevenue = Number(summary?.cash) || 0;
  const cardRevenue = Number(summary?.card) || 0;
  const mtnRevenue = Number(summary?.mtn) || 0;
  const airtelRevenue = Number(summary?.airtel) || 0;
  return {
    cashOnCounter: Number(summary?.cash_on_counter) || 0,
    cashRevenue,
    cardRevenue,
    mtnRevenue,
    airtelRevenue,
    grossRevenue: cashRevenue + cardRevenue + mtnRevenue + airtelRevenue,
  };
}

export function getCashierBalanceCardValues({
  dayClosed,
  cashMovement,
  cardOpening,
  cardClosing,
  mtnOpening,
  mtnClosing,
  airtelOpening,
  airtelClosing,
}) {
  if (dayClosed) {
    return { cash: 0, card: 0, mtn: 0, airtel: 0 };
  }
  return {
    cash: Number(cashMovement) || 0,
    card: (Number(cardClosing) || 0) - (Number(cardOpening) || 0),
    mtn: (Number(mtnClosing) || 0) - (Number(mtnOpening) || 0),
    airtel: (Number(airtelClosing) || 0) - (Number(airtelOpening) || 0),
  };
}
