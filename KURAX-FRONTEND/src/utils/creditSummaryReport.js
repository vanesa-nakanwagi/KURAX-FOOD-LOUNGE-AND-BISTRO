function dateValue(value) {
  return value ? String(value).slice(0, 10) : '-';
}

function paidAmount(credit) {
  const amountPaid = Number(credit?.amount_paid);
  if (Number.isFinite(amountPaid)) return Math.max(0, amountPaid);
  return credit?.status === 'FullySettled' ? Math.max(0, Number(credit?.amount) || 0) : 0;
}

function balanceAmount(credit) {
  const balance = Number(credit?.balance);
  return Math.max(0, Number.isFinite(balance)
    ? balance
    : (Number(credit?.amount) || 0) - paidAmount(credit));
}

function formatMoney(value) {
  return `UGX ${Math.max(0, Number(value) || 0).toLocaleString('en-UG')}`;
}

function creditRows(credits) {
  return credits.map(credit => {
    const clientName = credit.client_name || credit.customer_name || 'Unknown client';
    const client = [clientName, credit.client_phone].filter(Boolean).join('\n');
    const orderAndTable = [
      credit.order_id ? `Order #${credit.order_id}` : '',
      credit.table_name || '',
    ].filter(Boolean).join('\n') || '-';

    return [
      credit.id == null ? '-' : `#${credit.id}`,
      client,
      orderAndTable,
      dateValue(credit.business_date || credit.created_at),
      formatMoney(credit.amount),
      formatMoney(paidAmount(credit)),
      `${formatMoney(balanceAmount(credit))}\n${credit.status || ''}`.trim(),
    ];
  });
}

function paymentRows(credits) {
  return credits.flatMap(credit => {
    const settlements = Array.isArray(credit?.settlements) ? credit.settlements : [];
    const settlementTotal = settlements.reduce(
      (total, settlement) => total + Math.max(0, Number(settlement?.amount_paid) || 0),
      0,
    );
    const rows = settlements.map(settlement => [
      credit.id == null ? '-' : `#${credit.id}`,
      dateValue(settlement?.business_date || settlement?.created_at),
      formatMoney(settlement?.amount_paid),
      settlement?.method || '-',
      settlement?.settled_by || '-',
      [settlement?.transaction_id, settlement?.notes].filter(Boolean).join('\n') || '-',
    ]);
    const unitemizedPaidAmount = paidAmount(credit) - settlementTotal;

    if (unitemizedPaidAmount > 0) {
      rows.push([
        credit.id == null ? '-' : `#${credit.id}`,
        '-',
        formatMoney(unitemizedPaidAmount),
        '-',
        '-',
        settlements.length
          ? 'Previously paid amount without a settlement detail record'
          : 'Payment detail unavailable; legacy paid total',
      ]);
    }

    if (rows.length === 0) {
      rows.push([credit.id == null ? '-' : `#${credit.id}`, '-', '-', '-', '-', 'No payment details recorded']);
    }

    return rows;
  });
}

export function buildCreditSummarySections(credits = []) {
  const reportableCredits = Array.isArray(credits) ? credits : [];
  const summaryCredits = reportableCredits.filter(credit => (
    String(credit?.status || '').toLowerCase() !== 'rejected'
  ));
  const totalCreditAmount = reportableCredits.reduce(
    (total, credit) => total + Math.max(0, Number(credit?.amount) || 0),
    0,
  );
  const totalPaid = summaryCredits.reduce((total, credit) => total + paidAmount(credit), 0);
  const totalOutstanding = summaryCredits.reduce((total, credit) => total + balanceAmount(credit), 0);

  return [
    {
      title: 'Summary',
      columns: ['Metric', 'Value'],
      rows: [
        ['Credit records', reportableCredits.length],
        ['Total credit amount', formatMoney(totalCreditAmount)],
        ['Total paid (excluding rejected credits)', formatMoney(totalPaid)],
        ['Outstanding (excluding rejected credits)', formatMoney(totalOutstanding)],
      ],
      styles: { fontSize: 10 },
    },
    {
      title: 'Credit balances',
      columns: ['Credit', 'Client / phone', 'Order / table', 'Date', 'Credit amount', 'Paid', 'Balance / status'],
      rows: creditRows(reportableCredits),
      styles: { fontSize: 8, cellPadding: 3 },
    },
    {
      title: 'Payment details',
      columns: ['Credit', 'Payment date', 'Amount', 'Method', 'Received by', 'Reference / notes'],
      rows: paymentRows(reportableCredits),
      styles: { fontSize: 8, cellPadding: 3 },
    },
  ];
}
