async function getCashInventoryPurchases(db, date) {
  const result = await db.query(
    `SELECT COALESCE(SUM(pr.total_amount), 0) AS total
     FROM public.purchase_receipts pr
     JOIN LATERAL (
       SELECT je.id, je.status
       FROM public.journal_entries je
       WHERE je.source_transaction = 'PUR-' || pr.id::text
         AND je.reversal_of IS NULL
       ORDER BY je.id DESC
       LIMIT 1
     ) purchase_entry ON true
     WHERE pr.business_date = $1
       AND pr.purchase_type = 'INVENTORY'
       AND purchase_entry.status = 'Posted'
       AND EXISTS (
         SELECT 1
         FROM public.general_ledger purchase_line
         WHERE purchase_line.journal_entry_id = purchase_entry.id
           AND purchase_line.account_code = '1001'
           AND purchase_line.credit > 0
       )`,
    [date]
  );
  return Number(result.rows[0]?.total) || 0;
}

export async function getAvailablePaymentBalances(db, date) {
  const result = await db.query(
    `SELECT
       COALESCE(SUM(gl.debit - gl.credit) FILTER (
         WHERE gl.account_code = '1002' AND gl.entry_date < $1::date
       ), 0) AS bank_card_opening,
       COALESCE(SUM(gl.debit - gl.credit) FILTER (
         WHERE gl.account_code = '1002' AND gl.entry_date <= $1::date
       ), 0) AS bank_card_closing,
       COALESCE(SUM(gl.debit - gl.credit) FILTER (
         WHERE gl.account_code = '1006' AND gl.entry_date < $1::date
       ), 0) AS mtn_opening,
       COALESCE(SUM(gl.debit - gl.credit) FILTER (
         WHERE gl.account_code = '1006' AND gl.entry_date <= $1::date
       ), 0) AS mtn_closing,
       COALESCE(SUM(gl.debit - gl.credit) FILTER (
         WHERE gl.account_code = '1007' AND gl.entry_date < $1::date
       ), 0) AS airtel_opening,
       COALESCE(SUM(gl.debit - gl.credit) FILTER (
         WHERE gl.account_code = '1007' AND gl.entry_date <= $1::date
       ), 0) AS airtel_closing
     FROM public.general_ledger gl
     JOIN public.journal_entries je ON je.id = gl.journal_entry_id
     WHERE gl.account_code IN ('1002', '1006', '1007')
       AND gl.entry_date <= $1::date
       AND je.system_type = 'MAIN'
       AND je.status IN ('Posted', 'Reversed')`,
    [date]
  );
  return {
    bankCardOpeningBalance: Number(result.rows[0]?.bank_card_opening) || 0,
    bankCardAvailableBalance: Number(result.rows[0]?.bank_card_closing) || 0,
    mtnOpeningBalance: Number(result.rows[0]?.mtn_opening) || 0,
    mtnAvailableBalance: Number(result.rows[0]?.mtn_closing) || 0,
    airtelOpeningBalance: Number(result.rows[0]?.airtel_opening) || 0,
    airtelAvailableBalance: Number(result.rows[0]?.airtel_closing) || 0,
  };
}

export async function getPaymentChannelTransfers(db, date) {
  const result = await db.query(
    `    SELECT je.id AS journal_entry_id,
           COALESCE(original.reference, je.reference) AS reference,
            je.entry_date,
           je.description,
           (je.reversal_of IS NOT NULL) AS is_reversal,
            source_account.code AS source_account_code,
            source_account.name AS source_account_name,
            destination_account.code AS destination_account_code,
            destination_account.name AS destination_account_name,
            destination_line.debit AS amount
     FROM public.journal_entries je
     LEFT JOIN public.journal_entries original ON original.id = je.reversal_of
     JOIN public.general_ledger source_line
       ON source_line.journal_entry_id = je.id AND source_line.credit > 0
     JOIN public.general_ledger destination_line
       ON destination_line.journal_entry_id = je.id AND destination_line.debit > 0
     JOIN public.chart_of_accounts source_account ON source_account.code = source_line.account_code
     JOIN public.chart_of_accounts destination_account ON destination_account.code = destination_line.account_code
     WHERE (
         (je.reference LIKE 'TRA-%' AND je.reversal_of IS NULL)
         OR original.reference LIKE 'TRA-%'
       )
       AND je.entry_date = $1::date
       AND je.status IN ('Posted', 'Reversed')
       AND je.system_type = 'MAIN'
       AND source_account.code IN ('1001', '1002', '1004', '1006', '1007')
       AND destination_account.code IN ('1001', '1002', '1004', '1006', '1007')
       AND source_line.credit = destination_line.debit
     ORDER BY je.entry_date, je.business_time, je.id`,
    [date]
  );
  const channelByAccountCode = {
    1001: 'Cash',
    1002: 'Card',
    1004: 'Card',
    1006: 'MTN',
    1007: 'Airtel',
  };
  return result.rows.map((row) => ({
    id: Number(row.journal_entry_id),
    reference: row.reference,
    date: row.entry_date,
    description: row.is_reversal ? `Reversal: ${row.description}` : row.description,
    source_account: row.source_account_name,
    destination_account: row.destination_account_name,
    source_channel: channelByAccountCode[row.source_account_code],
    destination_channel: channelByAccountCode[row.destination_account_code],
    amount: Number(row.amount) || 0,
  }));
}

export function getPaymentChannelTransferAdjustments(transfers) {
  const adjustments = { card: 0, mtn: 0, airtel: 0 };
  const channelKeys = { Card: 'card', MTN: 'mtn', Airtel: 'airtel' };
  for (const transfer of transfers || []) {
    const amount = Number(transfer.amount) || 0;
    const source = channelKeys[transfer.source_channel];
    const destination = channelKeys[transfer.destination_channel];
    if (source) adjustments[source] -= amount;
    if (destination) adjustments[destination] += amount;
  }
  return adjustments;
}

export async function getCashAndBankBalance(db, date) {
  const result = await db.query(
    `SELECT
       COALESCE(SUM(gl.debit - gl.credit) FILTER (
         WHERE coa.category = 'Asset' AND LOWER(BTRIM(coa.account_type)) = 'cash'
       ), 0) AS cash_balance,
       COALESCE(SUM(gl.debit - gl.credit) FILTER (
         WHERE coa.category = 'Asset' AND LOWER(BTRIM(coa.account_type)) IN ('bank', 'bank account')
       ), 0) AS bank_balance,
       COALESCE(SUM(gl.debit - gl.credit) FILTER (
         WHERE coa.category = 'Asset' AND coa.code = '1006'
       ), 0) AS mtn_balance,
       COALESCE(SUM(gl.debit - gl.credit) FILTER (
         WHERE coa.category = 'Asset' AND coa.code = '1007'
       ), 0) AS airtel_balance,
       COALESCE(SUM(gl.debit - gl.credit) FILTER (
         WHERE coa.category = 'Asset' AND coa.code = '1101'
       ), 0) AS receivables_balance,
       COALESCE(SUM(gl.debit - gl.credit) FILTER (
         WHERE coa.category = 'Asset' AND coa.code = '1201'
       ), 0) AS inventory_balance,
       COALESCE(SUM(gl.debit - gl.credit) FILTER (
         WHERE coa.category = 'Asset'
           AND LOWER(BTRIM(COALESCE(coa.account_type, ''))) NOT LIKE '%fixed%'
           AND LOWER(BTRIM(COALESCE(coa.account_type, ''))) NOT LIKE '%non-current%'
           AND LOWER(BTRIM(COALESCE(coa.account_type, ''))) NOT LIKE '%noncurrent%'
           AND LOWER(BTRIM(COALESCE(coa.account_type, ''))) NOT LIKE '%long-term%'
           AND LOWER(BTRIM(COALESCE(coa.account_type, ''))) NOT LIKE '%long term%'
       ), 0) AS total_current_assets
     FROM public.chart_of_accounts coa
     LEFT JOIN public.general_ledger gl
       ON gl.account_code = coa.code
       AND gl.entry_date <= $1::date
       AND gl.account_code <> '4004'
       AND EXISTS (
         SELECT 1 FROM public.journal_entries main_entry
         WHERE main_entry.id = gl.journal_entry_id
           AND main_entry.system_type = 'MAIN'
           AND main_entry.status IN ('Posted', 'Reversed')
       )
     WHERE coa.category = 'Asset'`,
    [date]
  );
  const cash = Number(result.rows[0]?.cash_balance) || 0;
  const bank = Number(result.rows[0]?.bank_balance) || 0;
  const mtn = Number(result.rows[0]?.mtn_balance) || 0;
  const airtel = Number(result.rows[0]?.airtel_balance) || 0;
  const receivables = Number(result.rows[0]?.receivables_balance) || 0;
  const inventory = Number(result.rows[0]?.inventory_balance) || 0;
  const totalCurrentAssets = Number(result.rows[0]?.total_current_assets) || 0;
  const otherCurrentAssets = totalCurrentAssets - cash - bank - mtn - airtel - receivables - inventory;
  return {
    cash,
    bank,
    total: cash + bank,
    balanceSheetAssets: {
      cash,
      bank,
      mtn,
      airtel,
      receivables,
      inventory,
      otherCurrentAssets,
      totalCurrentAssets,
    },
  };
}

export async function getMonthlyCashAndBankBalances(db, month) {
  const result = await db.query(
    `WITH cash_bank_accounts AS (
      SELECT code, LOWER(BTRIM(account_type)) AS account_type
       FROM public.chart_of_accounts
       WHERE is_active = true
         AND LOWER(BTRIM(account_type)) IN ('cash', 'bank', 'bank account')
     ),
     opening_balance AS (
      SELECT
        COALESCE(SUM(gl.debit - gl.credit) FILTER (WHERE coa.account_type = 'cash'), 0) AS cash_balance,
        COALESCE(SUM(gl.debit - gl.credit) FILTER (WHERE coa.account_type IN ('bank', 'bank account')), 0) AS bank_balance
       FROM public.general_ledger gl
       JOIN public.journal_entries je ON je.id = gl.journal_entry_id
       JOIN cash_bank_accounts coa ON coa.code = gl.account_code
       WHERE gl.entry_date < ($1 || '-01')::date
         AND je.system_type = 'MAIN'
         AND je.status IN ('Posted', 'Reversed')
     ),
     daily_movements AS (
       SELECT
         gl.entry_date::date AS movement_date,
         COALESCE(SUM(gl.debit - gl.credit) FILTER (WHERE coa.account_type = 'cash'), 0) AS cash_change,
         COALESCE(SUM(gl.debit - gl.credit) FILTER (WHERE coa.account_type IN ('bank', 'bank account')), 0) AS bank_change
       FROM public.general_ledger gl
       JOIN public.journal_entries je ON je.id = gl.journal_entry_id
       JOIN cash_bank_accounts coa ON coa.code = gl.account_code
       WHERE gl.entry_date >= ($1 || '-01')::date
         AND gl.entry_date < (($1 || '-01')::date + INTERVAL '1 month')
         AND je.system_type = 'MAIN'
         AND je.status IN ('Posted', 'Reversed')
       GROUP BY gl.entry_date::date
     ),
     calendar AS (
       SELECT generate_series(
         ($1 || '-01')::date,
         (($1 || '-01')::date + INTERVAL '1 month' - INTERVAL '1 day')::date,
         INTERVAL '1 day'
       )::date AS balance_date
     )
     SELECT EXTRACT(DAY FROM calendar.balance_date)::int AS day,
       opening_balance.cash_balance
         + SUM(COALESCE(daily_movements.cash_change, 0)) OVER (ORDER BY calendar.balance_date)
         AS cash_balance,
       opening_balance.bank_balance
         + SUM(COALESCE(daily_movements.bank_change, 0)) OVER (ORDER BY calendar.balance_date)
         AS bank_balance
     FROM calendar
     CROSS JOIN opening_balance
     LEFT JOIN daily_movements ON daily_movements.movement_date = calendar.balance_date
     ORDER BY calendar.balance_date`,
    [month]
  );
  return result.rows;
}

export async function getCounterCash(db, date) {
  const result = await db.query(
    `SELECT
       COALESCE(
         (SELECT CASE WHEN ds.day_closed THEN COALESCE(dc.cash, ds.total_cash, 0) ELSE ds.total_cash END
          FROM daily_summary ds
          LEFT JOIN day_closings dc ON dc.closing_date = ds.summary_date
          WHERE ds.summary_date = $1),
         (SELECT cash FROM day_closings WHERE closing_date = $1),
         0
       ) AS cash_sales,
       COALESCE((SELECT SUM(amount) FROM petty_cash WHERE entry_date = $1 AND direction = 'OUT'), 0) AS petty_expenses`,
    [date]
  );
  const cashSales = Number(result.rows[0].cash_sales) || 0;
  const pettyExpenses = Number(result.rows[0].petty_expenses) || 0;
  const inventoryCashPurchases = await getCashInventoryPurchases(db, date);
  const cashLedgerResult = await db.query(
    `SELECT
       COALESCE(SUM(gl.debit - gl.credit) FILTER (
         WHERE gl.entry_date < $1::date
       ), 0) AS opening_balance,
       COALESCE(SUM(gl.debit - gl.credit), 0) AS balance,
       COUNT(*) AS entry_count,
       COALESCE(SUM(gl.debit - gl.credit) FILTER (
         WHERE gl.entry_date = $1::date
       ), 0) AS daily_balance,
       COUNT(*) FILTER (WHERE gl.entry_date = $1::date) AS daily_entry_count
     FROM public.general_ledger gl
     JOIN public.journal_entries je ON je.id = gl.journal_entry_id
     WHERE gl.account_code = '1001'
       AND gl.entry_date <= $1::date
       AND je.system_type = 'MAIN'
       AND je.status IN ('Posted', 'Reversed')`,
    [date]
  );
  const hasCashLedgerEntries = Number(cashLedgerResult.rows[0]?.entry_count) > 0;
  const hasDailyCashLedgerEntries = Number(cashLedgerResult.rows[0]?.daily_entry_count) > 0;
  return {
    cashSales,
    pettyExpenses,
    inventoryCashPurchases,
    cashOnCounter: hasCashLedgerEntries
      ? Number(cashLedgerResult.rows[0].balance) || 0
      : cashSales - pettyExpenses - inventoryCashPurchases,
    cashOnCounterToday: hasDailyCashLedgerEntries
      ? Number(cashLedgerResult.rows[0].daily_balance) || 0
      : cashSales - pettyExpenses - inventoryCashPurchases,
    cashOpeningBalance: hasCashLedgerEntries
      ? Number(cashLedgerResult.rows[0].opening_balance) || 0
      : null,
    cashClosingBalance: hasCashLedgerEntries
      ? Number(cashLedgerResult.rows[0].balance) || 0
      : null,
  };
}

export async function createPettyExpense(db, entry) {
  const ownsClient = typeof db.connect === 'function' && typeof db.release !== 'function';
  const client = ownsClient ? await db.connect() : db;
  try {
    if (ownsClient) await client.query('BEGIN');
    await client.query(
      `INSERT INTO daily_summary (summary_date, total_cash)
       VALUES ($1, 0) ON CONFLICT (summary_date) DO NOTHING`,
      [entry.entry_date]
    );
    const summary = await client.query(
      `SELECT total_cash, day_closed FROM daily_summary WHERE summary_date = $1 FOR UPDATE`,
      [entry.entry_date]
    );
    if (summary.rows[0].day_closed) {
      const error = new Error('Cannot record an expense for a closed day');
      error.status = 400;
      throw error;
    }
    const expenses = await client.query(
      `SELECT COALESCE(SUM(amount), 0) AS total
       FROM petty_cash WHERE entry_date = $1 AND direction = 'OUT'`,
      [entry.entry_date]
    );
    const inventoryCashPurchases = await getCashInventoryPurchases(client, entry.entry_date);
    const cashBefore = (Number(summary.rows[0].total_cash) || 0)
      - (Number(expenses.rows[0].total) || 0)
      - inventoryCashPurchases;
    if (entry.amount > cashBefore) {
      const error = new Error('Petty expense exceeds the available counter cash');
      error.status = 400;
      throw error;
    }
    const result = await client.query(
      `INSERT INTO petty_cash (
         entry_date, amount, direction, category, description, logged_by, logged_by_staff_id
       ) VALUES ($1, $2, 'OUT', $3, $4, $5, $6) RETURNING *`,
      [
        entry.entry_date,
        entry.amount,
        entry.category,
        entry.description,
        entry.logged_by,
        entry.logged_by_staff_id || null,
      ]
    );
    if (ownsClient) await client.query('COMMIT');
    return { entry: result.rows[0], cashBefore, cashAfter: cashBefore - entry.amount };
  } catch (error) {
    if (ownsClient) await client.query('ROLLBACK');
    throw error;
  } finally {
    if (ownsClient) client.release();
  }
}

export async function updatePettyExpense(db, id, entry) {
  const ownsClient = typeof db.connect === 'function' && typeof db.release !== 'function';
  const client = ownsClient ? await db.connect() : db;
  try {
    if (ownsClient) await client.query('BEGIN');
    const existing = await client.query(
      `SELECT entry_date FROM petty_cash WHERE id = $1 FOR UPDATE`,
      [id]
    );
    if (!existing.rows.length) {
      const error = new Error('Petty cash entry not found');
      error.status = 404;
      throw error;
    }
    const date = existing.rows[0].entry_date;
    await client.query(
      `INSERT INTO daily_summary (summary_date, total_cash)
       VALUES ($1, 0) ON CONFLICT (summary_date) DO NOTHING`,
      [date]
    );
    const summary = await client.query(
      `SELECT total_cash, day_closed FROM daily_summary WHERE summary_date = $1 FOR UPDATE`,
      [date]
    );
    if (summary.rows[0].day_closed) {
      const error = new Error('Cannot edit an expense for a closed day');
      error.status = 400;
      throw error;
    }
    const expenses = await client.query(
      `SELECT COALESCE(SUM(amount), 0) AS total
       FROM petty_cash WHERE entry_date = $1 AND direction = 'OUT' AND id <> $2`,
      [date, id]
    );
    const inventoryCashPurchases = await getCashInventoryPurchases(client, date);
    const cashBefore = (Number(summary.rows[0].total_cash) || 0)
      - (Number(expenses.rows[0].total) || 0)
      - inventoryCashPurchases;
    if (entry.amount > cashBefore) {
      const error = new Error('Petty expense exceeds the available counter cash');
      error.status = 400;
      throw error;
    }
    const result = await client.query(
      `UPDATE petty_cash
       SET amount = $1, direction = 'OUT', category = $2, description = $3, logged_by = $4
       WHERE id = $5 RETURNING *`,
      [entry.amount, entry.category, entry.description, entry.logged_by, id]
    );
    if (ownsClient) await client.query('COMMIT');
    return { entry: result.rows[0], cashBefore, cashAfter: cashBefore - entry.amount };
  } catch (error) {
    if (ownsClient) await client.query('ROLLBACK');
    throw error;
  } finally {
    if (ownsClient) client.release();
  }
}