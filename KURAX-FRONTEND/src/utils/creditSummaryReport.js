function csvCell(value) {
  const text = String(value ?? '');
  const safeText = /^[\s]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replaceAll('"', '""')}"`;
}

function dateValue(value) {
  return value ? String(value).slice(0, 10) : '';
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

export function buildCreditSummaryCsv(credits = [], { staffName = '', period = '', periodValue = '' } = {}) {
  const reportableCredits = Array.isArray(credits) ? credits : [];
  const summaryCredits = reportableCredits.filter(credit => (
    String(credit?.status || '').toLowerCase() !== 'rejected'
  ));
  const totalCreditAmount = reportableCredits.reduce(
    (total, credit) => total + Math.max(0, Number(credit?.amount) || 0),
    0
  );
  const totalPaid = summaryCredits.reduce((total, credit) => total + paidAmount(credit), 0);
  const totalOutstanding = summaryCredits.reduce((total, credit) => total + balanceAmount(credit), 0);
  const rows = [
    ['Credit summary report'],
    ['Staff', staffName],
    ['Period', period === 'month' ? 'Month' : 'Business date', periodValue],
    [],
    ['Summary', 'Amount'],
    ['Credit records', reportableCredits.length],
    ['Total credit amount', totalCreditAmount],
    ['Total paid', totalPaid],
    ['Outstanding balance', totalOutstanding],
    [],
    [
      'Credit ID', 'Client', 'Client phone', 'Order ID', 'Table', 'Credit date',
      'Credit amount', 'Payment date', 'Payment amount', 'Total paid to date',
      'Outstanding balance', 'Status', 'Payment method', 'Transaction reference',
      'Received by', 'Payment notes',
    ],
  ];

  reportableCredits.forEach(credit => {
    const totalPaidForCredit = paidAmount(credit);
    const settlements = Array.isArray(credit?.settlements) ? credit.settlements : [];
    const settlementTotal = settlements.reduce(
      (total, settlement) => total + Math.max(0, Number(settlement?.amount_paid) || 0),
      0
    );
    const paymentRows = settlements.map(settlement => ({
      date: dateValue(settlement?.business_date || settlement?.created_at),
      amount: Math.max(0, Number(settlement?.amount_paid) || 0),
      method: settlement?.method || '',
      reference: settlement?.transaction_id || '',
      receivedBy: settlement?.settled_by || '',
      notes: settlement?.notes || '',
    }));

    if (totalPaidForCredit > settlementTotal) {
      paymentRows.push({
        date: '',
        amount: totalPaidForCredit - settlementTotal,
        method: '',
        reference: '',
        receivedBy: '',
        notes: settlements.length
          ? 'Previously paid amount without a settlement detail record'
          : 'Payment detail unavailable; legacy paid total',
      });
    }
    if (!paymentRows.length) {
      paymentRows.push({
        date: '',
        amount: '',
        method: '',
        reference: '',
        receivedBy: '',
        notes: 'No payment details recorded',
      });
    }

    paymentRows.forEach(payment => rows.push([
      credit.id,
      credit.client_name || credit.customer_name || 'Unknown client',
      credit.client_phone || '',
      credit.order_id || '',
      credit.table_name || '',
      dateValue(credit.business_date || credit.created_at),
      Number(credit.amount) || 0,
      payment.date,
      payment.amount,
      totalPaidForCredit,
      balanceAmount(credit),
      credit.status || '',
      payment.method,
      payment.reference,
      payment.receivedBy,
      payment.notes,
    ]));
  });

  return rows.map(row => row.map(csvCell).join(',')).join('\r\n');
}

export function downloadCreditSummaryCsv(credits, options = {}) {
  const content = buildCreditSummaryCsv(credits, options);
  const periodValue = String(options.periodValue || 'all-dates').replace(/[^a-zA-Z0-9-]/g, '-');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  link.download = `credit-summary-${periodValue}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}
