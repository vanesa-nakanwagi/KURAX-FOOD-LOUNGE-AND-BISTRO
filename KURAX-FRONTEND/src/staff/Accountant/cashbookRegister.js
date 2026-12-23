function accountSide(accountType) {
  const type = String(accountType || "").trim().toLowerCase();
  if (type === "cash") return "cash";
  if (type === "bank" || type === "bank account") return "bank";
  return null;
}

function amount(value) {
  const result = Number(value || 0);
  return Number.isFinite(result) ? result : 0;
}

function sumBySide(rows, valueForRow) {
  return rows.reduce((totals, row) => {
    const side = accountSide(row.account_type);
    if (side) totals[side] += amount(valueForRow(row));
    return totals;
  }, { bank: 0, cash: 0 });
}

function splitBalance(balance) {
  return {
    debit: {
      bank: Math.max(0, balance.bank),
      cash: Math.max(0, balance.cash),
    },
    credit: {
      bank: Math.max(0, -balance.bank),
      cash: Math.max(0, -balance.cash),
    },
  };
}

function splitClosingBalance(balance) {
  return {
    debit: {
      bank: Math.max(0, -balance.bank),
      cash: Math.max(0, -balance.cash),
    },
    credit: {
      bank: Math.max(0, balance.bank),
      cash: Math.max(0, balance.cash),
    },
  };
}

function entryNarration(entry) {
  return [entry.description, entry.reference ? `Ref: ${entry.reference}` : ""]
    .filter(Boolean)
    .join(" · ");
}

export function buildCashbookRegister(entries = [], balances = [], accounts = []) {
  const accountSides = new Map(
    accounts.map(account => [String(account.code), accountSide(account.account_type)])
  );
  const entryRows = entries.map(entry => {
    const side = accountSides.get(String(entry.account_code));
    const debit = amount(entry.debit);
    const credit = amount(entry.credit);
    return {
      ...entry,
      bank_amount: side === "bank" ? debit || credit : 0,
      cash_amount: side === "cash" ? debit || credit : 0,
    };
  });
  const debitEntries = entryRows.filter(entry => amount(entry.debit) > 0);
  const creditEntries = entryRows.filter(entry => amount(entry.credit) > 0);
  const opening = sumBySide(balances, balance => balance.opening_balance);
  const totalDebits = sumBySide(balances, balance => balance.total_debits);
  const totalCredits = sumBySide(balances, balance => balance.total_credits);
  const closing = sumBySide(balances, balance => balance.closing_balance);
  const openingSides = splitBalance(opening);
  const closingSides = splitClosingBalance(closing);
  const grandTotals = {
    debit: {
      bank: openingSides.debit.bank + totalDebits.bank + closingSides.debit.bank,
      cash: openingSides.debit.cash + totalDebits.cash + closingSides.debit.cash,
    },
    credit: {
      bank: openingSides.credit.bank + totalCredits.bank + closingSides.credit.bank,
      cash: openingSides.credit.cash + totalCredits.cash + closingSides.credit.cash,
    },
  };

  const rows = [
    { kind: "opening", debit: openingSides.debit, credit: openingSides.credit },
  ];
  const transactionRowCount = Math.max(1, debitEntries.length, creditEntries.length);
  for (let index = 0; index < transactionRowCount; index += 1) {
    rows.push({
      kind: "transaction",
      index,
      debit: debitEntries[index] || null,
      credit: creditEntries[index] || null,
    });
  }
  rows.push({ kind: "totals", debit: totalDebits, credit: totalCredits });
  rows.push({ kind: "closing", debit: closingSides.debit, credit: closingSides.credit });
  rows.push({ kind: "grand-total", debit: grandTotals.debit, credit: grandTotals.credit });

  return { rows, debitEntries, creditEntries, totalDebits, totalCredits, opening, closing, grandTotals };
}

export function buildCashbookReportRows(register, dailyOpeningBalances = [], startDate = "") {
  const sideCells = (date, narration, values) => [
    date || "",
    narration || "",
    values?.bank ?? "",
    values?.cash ?? "",
  ];
  const rows = [];
  const laterOpeningRows = dailyOpeningBalances
    .filter(balance => balance.date > startDate)
    .map(balance => [
      ...sideCells("", `Opening Balance · ${balance.date}`, { bank: balance.bank, cash: balance.cash }),
      ...sideCells("", "", null),
    ]);

  register.rows.forEach(row => {
    if (row.kind === "opening") {
      rows.push([
        ...sideCells("", "Opening Balance", row.debit),
        ...sideCells("", row.credit.bank || row.credit.cash ? "Opening Balance" : "", row.credit),
      ]);
      rows.push(...laterOpeningRows);
    } else if (row.kind === "transaction") {
      const debit = row.debit;
      const credit = row.credit;
      rows.push([
        ...sideCells(
          debit?.transaction_date?.slice(0, 10),
          debit ? entryNarration(debit) : register.debitEntries.length ? "" : "No debit entries found.",
          debit ? { bank: debit.bank_amount, cash: debit.cash_amount } : null,
        ),
        ...sideCells(
          credit?.transaction_date?.slice(0, 10),
          credit ? entryNarration(credit) : register.creditEntries.length ? "" : "No credit entries found.",
          credit ? { bank: credit.bank_amount, cash: credit.cash_amount } : null,
        ),
      ]);
    } else if (row.kind === "totals") {
      rows.push([
        ...sideCells("", "TOTAL", row.debit),
        ...sideCells("", "TOTAL", row.credit),
      ]);
    } else if (row.kind === "closing") {
      rows.push([
        ...sideCells("", "", row.debit),
        ...sideCells("", "CLOSING BALANCE", row.credit),
      ]);
    } else if (row.kind === "grand-total") {
      rows.push([
        ...sideCells("", "GRAND TOTAL", row.debit),
        ...sideCells("", "GRAND TOTAL", row.credit),
      ]);
    }
  });

  return rows;
}
