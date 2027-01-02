import { randomBytes } from 'node:crypto';
import pool from '../db.js';
import {
  createJournalEntry,
  getAccountByCode,
  isEligibleInternalTransferAccount,
  listAccounts,
  resolvePaymentDebitAccountCode,
  reverseJournalEntry,
} from './accounting.js';
import { enqueueCacheInvalidation } from './cacheOutbox.js';
import { lockAndGetPurchaseDayClosure } from './purchasePosting.js';

export const CASHBOOK_CATEGORIES = {
  Receipt: ['Customer Payment', 'Deposit Received', 'Other Income', 'Other Receipt'],
  Payment: ['Expense', 'Supplier Payment', 'Salaries', 'Utilities', 'Other Payment'],
};

const CASHBOOK_ACCOUNT_TYPES = new Set(['cash', 'bank', 'bank account', 'mobile money', 'clearing']);
const MONEY_LIMIT = 9999999999.99;

export function isCashbookCashAccount(account) {
  return Boolean(account)
    && account.category === 'Asset'
    && account.is_active !== false
    && account.is_postable !== false
    && CASHBOOK_ACCOUNT_TYPES.has(String(account.account_type || '').trim().toLowerCase());
}

export function isCashbookCashOrBankAccount(account) {
  return isCashbookCashAccount(account)
    && ['cash', 'bank', 'bank account'].includes(String(account.account_type || '').trim().toLowerCase());
}

function assertValidDate(value, label) {
  const date = String(value || '').trim();
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(parsed.getTime())
    || parsed.toISOString().slice(0, 10) !== date) {
    throw Object.assign(new Error(`Enter a valid ${label}.`), { statusCode: 400 });
  }
  return date;
}

export function normalizeCashbookDate(value) {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) {
      throw Object.assign(new Error('The cashbook transaction date is invalid.'), { statusCode: 400 });
    }
    return value.toISOString().slice(0, 10);
  }
  return assertValidDate(String(value || '').trim().slice(0, 10), 'transaction date');
}

export function validateCashbookCounterpart(category, transactionType, account) {
  const categoryName = String(category || '').toLowerCase();
  const accountCategory = String(account?.category || '');
  const accountType = String(account?.account_type || '').toLowerCase();
  const accountName = String(account?.name || '').toLowerCase();
  const cashLike = isEligibleInternalTransferAccount(account);

  if (!account || account.is_active === false || account.is_postable === false || cashLike) {
    throw Object.assign(new Error('Choose an active, postable non-cash Chart of Accounts entry.'), { statusCode: 400 });
  }

  if (transactionType === 'Receipt') {
    const valid = categoryName === 'customer payment'
      ? accountCategory === 'Asset' && /receivable/.test(accountType)
      : categoryName === 'deposit received'
        ? accountCategory === 'Liability'
        : categoryName === 'other income'
          ? accountCategory === 'Revenue'
          : ['Asset', 'Liability', 'Equity', 'Revenue'].includes(accountCategory);
    if (!valid) {
      throw Object.assign(new Error('The selected account does not match this receipt category.'), { statusCode: 400 });
    }
    return;
  }

  const valid = categoryName === 'expense'
    ? accountCategory === 'Expense'
    : categoryName === 'supplier payment'
      ? (accountCategory === 'Liability' && /payable/.test(accountType)) || accountCategory === 'Expense'
      : categoryName === 'salaries'
        ? accountCategory === 'Expense' && /salary|wage|staff/.test(`${accountType} ${accountName}`)
        : categoryName === 'utilities'
          ? accountCategory === 'Expense' && /utilit/.test(`${accountType} ${accountName}`)
          : ['Asset', 'Liability', 'Equity', 'Expense'].includes(accountCategory);
  if (!valid) {
    throw Object.assign(new Error('The selected account does not match this payment category.'), { statusCode: 400 });
  }
}

export function normalizeCashbookTransaction(input = {}) {
  const transactionType = String(input.transaction_type || '').trim();
  const category = String(input.category || '').trim();
  const amount = Number(input.amount);
  const accountCode = String(input.cash_account_code || '').trim();
  const counterpartAccountCode = String(input.counterpart_account_code || '').trim();
  const paymentMethod = String(input.payment_method || '').trim();
  const description = String(input.description || '').trim();
  const requestId = String(input.request_id || '').trim();
  const transactionDate = assertValidDate(input.transaction_date, 'transaction date');
  const externalReference = String(input.external_reference || '').trim();
  const purchaseReceiptId = input.purchase_receipt_id === undefined || input.purchase_receipt_id === null || String(input.purchase_receipt_id).trim() === ''
    ? null
    : Number(input.purchase_receipt_id);

  if (!CASHBOOK_CATEGORIES[transactionType]?.includes(category)) {
    throw Object.assign(new Error('Choose a valid cashbook transaction category.'), { statusCode: 400 });
  }
  if (!Number.isFinite(amount) || amount <= 0 || amount > MONEY_LIMIT) {
    throw Object.assign(new Error('Enter a positive transaction amount within the supported limit.'), { statusCode: 400 });
  }
  if (!/^[\w-]{8,100}$/.test(requestId)) {
    throw Object.assign(new Error('A valid transaction request ID is required.'), { statusCode: 400 });
  }
  if (!accountCode || !counterpartAccountCode || accountCode === counterpartAccountCode) {
    throw Object.assign(new Error('Select different cash and counterpart accounts.'), { statusCode: 400 });
  }
  if (!paymentMethod || paymentMethod.length > 40) {
    throw Object.assign(new Error('Choose a valid payment method.'), { statusCode: 400 });
  }
  if (!description || description.length > 500) {
    throw Object.assign(new Error('Enter a description of 1 to 500 characters.'), { statusCode: 400 });
  }
  if (externalReference.length > 100) {
    throw Object.assign(new Error('The external reference must be 100 characters or fewer.'), { statusCode: 400 });
  }
  if (purchaseReceiptId !== null
    && (!Number.isInteger(purchaseReceiptId) || purchaseReceiptId <= 0
      || transactionType !== 'Payment' || category !== 'Supplier Payment')) {
    throw Object.assign(new Error('Choose a valid purchase receipt for a supplier payment.'), { statusCode: 400 });
  }

  let methodAccountCode;
  try {
    methodAccountCode = resolvePaymentDebitAccountCode(paymentMethod);
  } catch {
    throw Object.assign(new Error('Choose a supported payment method.'), { statusCode: 400 });
  }
  if (methodAccountCode !== accountCode) {
    throw Object.assign(new Error('The payment method must match the selected cashbook account.'), { statusCode: 400 });
  }

  return {
    request_id: requestId,
    transaction_date: transactionDate,
    transaction_type: transactionType,
    category,
    description,
    cash_account_code: accountCode,
    counterpart_account_code: counterpartAccountCode,
    payment_method: paymentMethod,
    amount: Math.round(amount * 100) / 100,
    external_reference: externalReference || null,
    ...(purchaseReceiptId === null ? {} : { purchase_receipt_id: purchaseReceiptId }),
  };
}

export function buildCashbookJournalLines(transaction, cashAccount, counterpartAccount) {
  const amount = Number(transaction.amount);
  if (transaction.transaction_type === 'Receipt') {
    return [
      { accountCode: cashAccount.code, accountName: cashAccount.name, debit: amount, credit: 0 },
      { accountCode: counterpartAccount.code, accountName: counterpartAccount.name, debit: 0, credit: amount },
    ];
  }
  return [
    { accountCode: counterpartAccount.code, accountName: counterpartAccount.name, debit: amount, credit: 0 },
    { accountCode: cashAccount.code, accountName: cashAccount.name, debit: 0, credit: amount },
  ];
}

function todayInKampala() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: process.env.KURAX_BUSINESS_TIME_ZONE || 'Africa/Kampala',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

async function validateAccounts(transaction, { cashbookOnly = false } = {}) {
  const [cashAccount, counterpartAccount] = await Promise.all([
    getAccountByCode(transaction.cash_account_code),
    getAccountByCode(transaction.counterpart_account_code),
  ]);
  if (cashbookOnly ? !isCashbookCashOrBankAccount(cashAccount) : !isCashbookCashAccount(cashAccount)) {
    const message = cashbookOnly
      ? 'Choose an active cash or bank account.'
      : 'Choose an active cash, bank, mobile money, or clearing account.';
    throw Object.assign(new Error(message), { statusCode: 400 });
  }
  validateCashbookCounterpart(transaction.category, transaction.transaction_type, counterpartAccount);
  return { cashAccount, counterpartAccount };
}

function isSupplierPayableAccount(account) {
  return account?.code === '2001'
    && account.category === 'Liability'
    && /payable/i.test(String(account.account_type || ''));
}

async function applyPurchaseReceiptPayment(queryable, transaction) {
  if (!transaction.purchase_receipt_id) return null;
  const receiptResult = await queryable.query(
    `SELECT pr.id, pr.total_amount, pr.amount_paid, pr.payment_method,
            pr.receipt_number, supplier.name AS supplier_name
     FROM public.purchase_receipts pr
     LEFT JOIN public.suppliers supplier ON supplier.id = pr.supplier_id
     LEFT JOIN LATERAL (
       SELECT je.id, je.status
       FROM public.journal_entries je
       WHERE je.reversal_of IS NULL
         AND (
           (pr.purchase_type = 'ACCOUNTING' AND je.source_transaction = 'ACCOUNTANT-PUR-' || pr.id::text)
           OR (pr.purchase_type = 'INVENTORY' AND je.source_transaction = 'PUR-' || pr.id::text)
         )
       ORDER BY je.id DESC
       LIMIT 1
     ) purchase_entry ON true
     WHERE pr.id = $1 AND pr.total_amount > 0
       AND purchase_entry.status IS DISTINCT FROM 'Reversed'
       AND (
         LOWER(COALESCE(pr.payment_method, '')) LIKE '%credit%'
         OR LOWER(COALESCE(pr.payment_method, '')) LIKE '%payable%'
         OR LOWER(COALESCE(pr.payment_method, '')) LIKE '%supplier%'
       )
       AND EXISTS (
         SELECT 1 FROM public.general_ledger purchase_line
         WHERE purchase_line.journal_entry_id = purchase_entry.id
           AND purchase_line.account_code = '2001'
           AND purchase_line.credit > 0
       )
     FOR UPDATE OF pr`,
    [transaction.purchase_receipt_id]
  );
  const receipt = receiptResult.rows[0];
  if (!receipt) {
    throw Object.assign(new Error('The selected supplier invoice is not an open purchase receipt.'), { statusCode: 400 });
  }
  const outstanding = Number(receipt.total_amount) - Number(receipt.amount_paid || 0);
  if (transaction.amount > outstanding + 0.001) {
    throw Object.assign(new Error(`Payment exceeds the invoice balance of UGX ${Math.max(0, outstanding).toLocaleString()}.`), { statusCode: 400 });
  }
  await queryable.query(
    `UPDATE public.purchase_receipts
     SET amount_paid = amount_paid + $2
     WHERE id = $1`,
    [receipt.id, transaction.amount]
  );
  return {
    id: receipt.id,
    reference: `INV-PUR-${receipt.id}`,
    supplier_name: receipt.supplier_name,
    amount: transaction.amount,
  };
}

export async function allocateCashbookSupplierReceipt(transactionId, purchaseReceiptId, actor) {
  const receiptId = Number(purchaseReceiptId);
  if (!Number.isInteger(receiptId) || receiptId <= 0) {
    throw Object.assign(new Error('Choose a valid purchase receipt.'), { statusCode: 400 });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const transactionResult = await client.query(
      'SELECT * FROM public.cashbook_transactions WHERE id = $1 FOR UPDATE',
      [transactionId]
    );
    const transaction = transactionResult.rows[0];
    if (!transaction) throw Object.assign(new Error('Cashbook transaction not found.'), { statusCode: 404 });
    if (transaction.status !== 'Posted' || transaction.transaction_type !== 'Payment'
      || transaction.category !== 'Supplier Payment') {
      throw Object.assign(new Error('Only posted supplier payments can be allocated to an invoice.'), { statusCode: 409 });
    }
    if (transaction.purchase_receipt_id) {
      if (Number(transaction.purchase_receipt_id) === receiptId) {
        await client.query('COMMIT');
        return { transaction, duplicate: true };
      }
      throw Object.assign(new Error('This supplier payment is already allocated to an invoice.'), { statusCode: 409 });
    }
    const account = await getAccountByCode(transaction.counterpart_account_code);
    if (!isSupplierPayableAccount(account)) {
      throw Object.assign(new Error('This payment was not posted to Accounts Payable.'), { statusCode: 409 });
    }
    const allocation = await applyPurchaseReceiptPayment(client, {
      ...transaction,
      purchase_receipt_id: receiptId,
      amount: Number(transaction.amount),
    });
    const updatedResult = await client.query(
      `UPDATE public.cashbook_transactions SET purchase_receipt_id = $2, updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [transactionId, receiptId]
    );
    await writeAudit(client, 'cashbook_transaction', transactionId, 'supplier_invoice_allocated', actor, {
      reference: transaction.reference_number,
      purchase_receipt_id: receiptId,
      purchase_reference: allocation.reference,
      amount: Number(transaction.amount),
    });
    await enqueueCacheInvalidation({
      queryable: client,
      groups: ['accounting-reports', 'historical-summary', 'daily-summary', 'accountant-today', 'monthly-profit'],
      payload: { source: 'cashbook-supplier-allocation', transactionId },
      eventKey: `cashbook-supplier-allocation:${transactionId}:${receiptId}`,
    });
    await client.query('COMMIT');
    return { transaction: updatedResult.rows[0], allocation, duplicate: false };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function postCashbookTransaction(queryable, transaction, cashAccount, counterpartAccount, actor) {
  const journal = await createJournalEntry({
    reference: transaction.reference_number,
    entryDate: normalizeCashbookDate(transaction.transaction_date),
    description: `${transaction.category}: ${transaction.description}`,
    sourceTransaction: `cashbook:${transaction.id}`,
    postedBy: actor.name,
    lines: buildCashbookJournalLines(transaction, cashAccount, counterpartAccount),
    queryable,
  });
  const result = await queryable.query(
    `UPDATE public.cashbook_transactions
     SET status = 'Posted', journal_entry_id = $2, updated_at = NOW()
     WHERE id = $1 RETURNING *`,
    [transaction.id, journal.id]
  );
  return { transaction: result.rows[0], journal };
}

async function writeAudit(queryable, entityType, entityId, action, actor, details) {
  await queryable.query(
    `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
     VALUES ($1, $2, $3, $4, $5)`,
    [entityType, entityId, action, actor.name, JSON.stringify(details)]
  );
}

function accountTypeFilter(alias = 'coa') {
  return `LOWER(COALESCE(${alias}.account_type, '')) IN ('cash', 'bank', 'bank account')`;
}

export function buildDailyCashbookOpeningBalances(balances, movements, startDate, endDate) {
  const movementsByDate = new Map();
  for (const movement of movements) {
    const date = String(movement.transaction_date).slice(0, 10);
    if (!movementsByDate.has(date)) movementsByDate.set(date, []);
    movementsByDate.get(date).push(movement);
  }
  const runningBalances = new Map(
    balances.map((balance) => [String(balance.code), Number(balance.opening_balance) || 0])
  );
  const dailyOpeningBalances = [];
  const firstDay = new Date(`${startDate}T00:00:00.000Z`);
  const lastDay = new Date(`${endDate}T00:00:00.000Z`);
  for (let day = firstDay; day <= lastDay; day.setUTCDate(day.getUTCDate() + 1)) {
    const date = day.toISOString().slice(0, 10);
    const opening = { date, bank: 0, cash: 0 };
    for (const account of balances) {
      const type = String(account.account_type || '').trim().toLowerCase();
      const side = type === 'cash' ? 'cash' : ['bank', 'bank account'].includes(type) ? 'bank' : null;
      if (side) opening[side] += runningBalances.get(String(account.code)) || 0;
    }
    dailyOpeningBalances.push(opening);
    for (const movement of movementsByDate.get(date) || []) {
      const code = String(movement.account_code);
      runningBalances.set(code, (runningBalances.get(code) || 0) + Number(movement.net_change || 0));
    }
  }
  return dailyOpeningBalances;
}

export function buildCashbookInventoryPurchaseNarration({ itemNames, supplierName } = {}) {
  const names = String(itemNames || '').trim();
  if (!names) return '';
  const supplier = String(supplierName || '').trim();
  return `Inventory purchase${supplier ? ` from ${supplier}` : ''}: ${names}`;
}

export async function getCashbookData({ startDate, endDate, accountCode = '', search = '', page = 1, limit = 50 }) {
  const accounts = await listAccounts();
  const cashAccounts = accounts.filter(isCashbookCashOrBankAccount);
  if (accountCode && !cashAccounts.some((account) => account.code === accountCode)) {
    throw Object.assign(new Error('The selected account is not an active cash or bank account.'), { statusCode: 400 });
  }
  const normalizedSearch = String(search || '').trim().slice(0, 120);
  const searchPattern = normalizedSearch
    ? `%${normalizedSearch.replace(/[!%_]/g, (character) => `!${character}`)}%`
    : null;
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
  const offset = (safePage - 1) * safeLimit;
  const accountFilter = accountCode || null;

  const balancesResult = await pool.query(
    `SELECT coa.code, coa.name, coa.account_type,
       COALESCE(SUM(CASE
         WHEN je.system_type = 'MAIN' AND je.status = 'Posted' AND je.reversal_of IS NULL
           AND gl.entry_date < $1::date THEN gl.debit - gl.credit
         ELSE 0
       END), 0) AS opening_balance,
       COALESCE(SUM(CASE
         WHEN je.system_type = 'MAIN' AND je.status = 'Posted' AND je.reversal_of IS NULL
           AND gl.entry_date BETWEEN $1::date AND $2::date THEN gl.debit
         ELSE 0
       END), 0) AS total_debits,
       COALESCE(SUM(CASE
         WHEN je.system_type = 'MAIN' AND je.status = 'Posted' AND je.reversal_of IS NULL
           AND gl.entry_date BETWEEN $1::date AND $2::date THEN gl.credit
         ELSE 0
       END), 0) AS total_credits
     FROM public.chart_of_accounts coa
     LEFT JOIN public.general_ledger gl ON gl.account_code = coa.code
     LEFT JOIN public.journal_entries je ON je.id = gl.journal_entry_id
     WHERE coa.is_active = true
       AND ${accountTypeFilter()}
       AND ($3::text IS NULL OR coa.code = $3)
     GROUP BY coa.code, coa.name, coa.account_type
     ORDER BY coa.code`,
    [startDate, endDate, accountFilter]
  );
  const balances = balancesResult.rows.map((row) => {
    const openingBalance = Number(row.opening_balance || 0);
    const totalDebits = Number(row.total_debits || 0);
    const totalCredits = Number(row.total_credits || 0);
    return {
      ...row,
      opening_balance: openingBalance,
      total_debits: totalDebits,
      total_credits: totalCredits,
      closing_balance: openingBalance + totalDebits - totalCredits,
    };
  });
  const dailyMovementsResult = await pool.query(
    `SELECT gl.entry_date::text AS transaction_date,
            gl.account_code,
            SUM(gl.debit - gl.credit) AS net_change
     FROM public.general_ledger gl
     JOIN public.journal_entries je ON je.id = gl.journal_entry_id
     JOIN public.chart_of_accounts coa ON coa.code = gl.account_code
     WHERE coa.is_active = true
       AND ${accountTypeFilter()}
       AND ($3::text IS NULL OR coa.code = $3)
       AND je.system_type = 'MAIN'
       AND je.status = 'Posted'
       AND je.reversal_of IS NULL
       AND gl.entry_date BETWEEN $1::date AND $2::date
     GROUP BY gl.entry_date, gl.account_code
     ORDER BY gl.entry_date, gl.account_code`,
    [startDate, endDate, accountFilter]
  );
  const dailyOpeningBalances = buildDailyCashbookOpeningBalances(
    balances,
    dailyMovementsResult.rows,
    startDate,
    endDate
  );
  const summary = balances.reduce((totals, balance) => ({
    opening_balance: totals.opening_balance + balance.opening_balance,
    total_received: totals.total_received + balance.total_debits,
    total_paid: totals.total_paid + balance.total_credits,
    closing_balance: totals.closing_balance + balance.closing_balance,
  }), {
    opening_balance: 0,
    total_received: 0,
    total_paid: 0,
    closing_balance: 0,
  });

  const rowCtes = `WITH cash_accounts AS (
      SELECT code, name, account_type FROM public.chart_of_accounts coa
      WHERE coa.is_active = true AND ${accountTypeFilter()}
        AND ($3::text IS NULL OR coa.code = $3)
    ),
    opening_balances AS (
      SELECT gl.account_code, SUM(gl.debit - gl.credit) AS balance
      FROM public.general_ledger gl
      JOIN public.journal_entries je ON je.id = gl.journal_entry_id
      JOIN cash_accounts ca ON ca.code = gl.account_code
      WHERE je.system_type = 'MAIN'
        AND je.status = 'Posted'
        AND je.reversal_of IS NULL
        AND gl.entry_date < $1::date
      GROUP BY gl.account_code
    ),
    posted_rows AS (
      SELECT
        'ledger-' || gl.id::text AS row_id,
        gl.id AS sort_id,
        je.id AS journal_entry_id,
        je.reference,
        gl.entry_date::text AS transaction_date,
        gl.business_time::text AS business_time,
        je.posted_at,
        COALESCE(cb.transaction_type, CASE WHEN gl.debit > 0 THEN 'Receipt' ELSE 'Payment' END) AS transaction_type,
        COALESCE(cb.category,
          CASE
            WHEN je.source_transaction ILIKE 'cashier_queue:%' OR je.source_transaction ILIKE 'sale:%' THEN 'POS Sales'
            WHEN je.source_transaction ILIKE 'credit_settlement:%' THEN 'Customer Payment'
            WHEN je.source_transaction ILIKE 'cashier_expense:%' OR je.source_transaction ILIKE 'backdated_expense:%' THEN 'Expense'
            WHEN je.source_transaction ILIKE 'cashbook:%' THEN 'Cashbook Transaction'
            ELSE 'Journal Entry'
          END
        ) AS category,
        gl.description,
        inventory_purchase.item_names AS purchase_item_names,
        inventory_purchase.supplier_name AS purchase_supplier_name,
        gl.account_code,
        gl.account_name,
        cb.counterpart_account_code,
        cb.purchase_receipt_id,
        CASE WHEN cb.purchase_receipt_id IS NOT NULL
          THEN 'INV-PUR-' || cb.purchase_receipt_id::text ELSE NULL END AS purchase_reference,
        COALESCE(cb.payment_method, cq.method,
          CASE gl.account_code
            WHEN '1001' THEN 'Cash'
            WHEN '1002' THEN 'Bank / Card'
            WHEN '1006' THEN 'MTN Mobile Money'
            WHEN '1007' THEN 'Airtel Money'
            WHEN '1003' THEN 'Mobile Money'
            ELSE 'Other'
          END
        ) AS payment_method,
        COALESCE(cb.external_reference, '') AS external_reference,
        gl.debit::numeric AS debit,
        gl.credit::numeric AS credit,
        COALESCE(cb.status, je.status) AS status,
        cb.id AS cashbook_id,
        cb.request_id,
        cb.created_by_staff_id,
        cb.created_by,
        true AS is_posted,
        false AS hide_from_cashbook
      FROM public.general_ledger gl
      JOIN public.journal_entries je ON je.id = gl.journal_entry_id
      JOIN cash_accounts ca ON ca.code = gl.account_code
      LEFT JOIN public.cashbook_transactions cb ON cb.journal_entry_id = je.id
        OR (cb.journal_entry_id IS NULL AND je.source_transaction = 'cashbook:' || cb.id::text)
      LEFT JOIN public.cashier_queue cq
        ON cq.id = CASE
          WHEN je.source_transaction ~ '^cashier_queue:[0-9]+$'
            THEN split_part(je.source_transaction, ':', 2)::integer
          ELSE NULL
        END
      LEFT JOIN LATERAL (
        SELECT
          supplier.name AS supplier_name,
          STRING_AGG(DISTINCT item.item_name, ', ' ORDER BY item.item_name) AS item_names
        FROM public.purchase_receipts purchase
        LEFT JOIN public.suppliers supplier ON supplier.id = purchase.supplier_id
        LEFT JOIN public.purchase_receipt_items purchase_item ON purchase_item.purchase_id = purchase.id
        LEFT JOIN public.inventory_items item ON item.id = purchase_item.item_id
        WHERE purchase.id = CASE
          WHEN je.source_transaction ~ '^PUR-[0-9]+$'
            THEN split_part(je.source_transaction, '-', 2)::integer
          ELSE NULL
        END
          AND purchase.purchase_type = 'INVENTORY'
        GROUP BY supplier.name
      ) inventory_purchase ON true
      WHERE je.system_type = 'MAIN'
        AND je.status = 'Posted'
        AND je.reversal_of IS NULL
        AND gl.entry_date BETWEEN $1::date AND $2::date
    ),
    pending_rows AS (
      SELECT
        'cashbook-' || cb.id::text AS row_id,
        cb.id AS sort_id,
        NULL::integer AS journal_entry_id,
        cb.reference_number AS reference,
        cb.transaction_date::text AS transaction_date,
        NULL::text AS business_time,
        cb.created_at AS posted_at,
        cb.transaction_type,
        cb.category,
        cb.description,
        NULL::text AS purchase_item_names,
        NULL::text AS purchase_supplier_name,
        cb.cash_account_code AS account_code,
        coa.name AS account_name,
        cb.counterpart_account_code,
        NULL::integer AS purchase_receipt_id,
        NULL::text AS purchase_reference,
        cb.payment_method,
        COALESCE(cb.external_reference, '') AS external_reference,
        CASE WHEN cb.transaction_type = 'Receipt' THEN cb.amount ELSE 0 END::numeric AS debit,
        CASE WHEN cb.transaction_type = 'Payment' THEN cb.amount ELSE 0 END::numeric AS credit,
        cb.status,
        cb.id AS cashbook_id,
        cb.request_id,
        cb.created_by_staff_id,
        cb.created_by,
        false AS is_posted,
        false AS hide_from_cashbook
      FROM public.cashbook_transactions cb
      JOIN cash_accounts coa ON coa.code = cb.cash_account_code
      WHERE cb.journal_entry_id IS NULL
        AND cb.status IN ('Pending Approval', 'Rejected')
        AND cb.transaction_date BETWEEN $1::date AND $2::date
    ),
    all_rows AS (
      SELECT * FROM posted_rows
      UNION ALL
      SELECT * FROM pending_rows
    ),
    balanced_rows AS (
      SELECT rows.*,
        COALESCE(opening.balance, 0) + SUM(
          CASE WHEN rows.is_posted THEN rows.debit - rows.credit ELSE 0 END
        ) OVER (
          PARTITION BY rows.account_code
          ORDER BY rows.transaction_date, rows.business_time NULLS LAST, rows.posted_at NULLS FIRST, rows.sort_id
          ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        ) AS running_balance
      FROM all_rows rows
      LEFT JOIN opening_balances opening ON opening.account_code = rows.account_code
    ),
    filtered_rows AS (
      SELECT * FROM balanced_rows
      WHERE NOT hide_from_cashbook
        AND ($4::text IS NULL
          OR reference ILIKE $4 ESCAPE '!'
          OR description ILIKE $4 ESCAPE '!'
          OR purchase_item_names ILIKE $4 ESCAPE '!'
          OR category ILIKE $4 ESCAPE '!'
          OR account_name ILIKE $4 ESCAPE '!'
          OR payment_method ILIKE $4 ESCAPE '!'
          OR external_reference ILIKE $4 ESCAPE '!')
    )`;
  const countResult = await pool.query(
    `${rowCtes} SELECT COUNT(*) AS total_records FROM filtered_rows`,
    [startDate, endDate, accountFilter, searchPattern]
  );
  const entriesResult = await pool.query(
    `${rowCtes}
     SELECT * FROM filtered_rows
     ORDER BY transaction_date DESC, business_time DESC NULLS LAST, posted_at DESC, sort_id DESC
     LIMIT $5 OFFSET $6`,
    [startDate, endDate, accountFilter, searchPattern, safeLimit, offset]
  );
  const supplierPayablesResult = await pool.query(
    `SELECT pr.id, 'INV-PUR-' || pr.id::text AS reference,
            COALESCE(s.name, 'Unknown supplier') AS supplier_name,
            pr.total_amount, pr.amount_paid,
            GREATEST(pr.total_amount - pr.amount_paid, 0) AS outstanding_balance,
            pr.business_date
     FROM public.purchase_receipts pr
     LEFT JOIN public.suppliers s ON s.id = pr.supplier_id
     LEFT JOIN LATERAL (
       SELECT je.id, je.status
       FROM public.journal_entries je
       WHERE je.reversal_of IS NULL
         AND (
           (pr.purchase_type = 'ACCOUNTING' AND je.source_transaction = 'ACCOUNTANT-PUR-' || pr.id::text)
           OR (pr.purchase_type = 'INVENTORY' AND je.source_transaction = 'PUR-' || pr.id::text)
         )
       ORDER BY je.id DESC
       LIMIT 1
     ) purchase_entry ON true
     WHERE pr.total_amount > pr.amount_paid
       AND purchase_entry.status IS DISTINCT FROM 'Reversed'
       AND (
         LOWER(COALESCE(pr.payment_method, '')) LIKE '%credit%'
         OR LOWER(COALESCE(pr.payment_method, '')) LIKE '%payable%'
         OR LOWER(COALESCE(pr.payment_method, '')) LIKE '%supplier%'
       )
       AND EXISTS (
         SELECT 1 FROM public.general_ledger purchase_line
         WHERE purchase_line.journal_entry_id = purchase_entry.id
           AND purchase_line.account_code = '2001'
           AND purchase_line.credit > 0
       )
     ORDER BY pr.business_date, pr.id`
  );
  const entries = entriesResult.rows.map(({
    purchase_item_names: itemNames,
    purchase_supplier_name: supplierName,
    ...entry
  }) => ({
    ...entry,
    description: buildCashbookInventoryPurchaseNarration({ itemNames, supplierName }) || entry.description,
  }));

  return {
    accounts: cashAccounts,
    counterpart_accounts: accounts.filter((account) => !isEligibleInternalTransferAccount(account)),
    categories: CASHBOOK_CATEGORIES,
    entries,
    balances,
    daily_opening_balances: dailyOpeningBalances,
    supplier_payables: supplierPayablesResult.rows,
    summary: {
      ...summary,
    },
    pagination: {
      totalRecords: Number(countResult.rows[0]?.total_records || 0),
      currentPage: safePage,
      totalPages: Math.ceil(Number(countResult.rows[0]?.total_records || 0) / safeLimit),
      pageSize: safeLimit,
    },
  };
}

export async function createCashbookTransaction(
  input,
  actor,
  queryable = null,
  { cashbookOnly = false, approvedClosedDay = false } = {}
) {
  const transaction = normalizeCashbookTransaction(input);
  if (transaction.transaction_date > todayInKampala()) {
    throw Object.assign(new Error('A transaction cannot be dated in the future.'), { statusCode: 400 });
  }
  const { cashAccount, counterpartAccount } = await validateAccounts(transaction, { cashbookOnly });
  if (transaction.purchase_receipt_id && !isSupplierPayableAccount(counterpartAccount)) {
    throw Object.assign(new Error('Allocate purchase receipts only to an Accounts Payable payment.'), { statusCode: 400 });
  }
  if (transaction.category === 'Supplier Payment' && isSupplierPayableAccount(counterpartAccount)
    && !transaction.purchase_receipt_id) {
    throw Object.assign(new Error('Select the supplier invoice being paid.'), { statusCode: 400 });
  }
  const ownsTransaction = !queryable;
  const client = queryable || await pool.connect();
  try {
    if (ownsTransaction) await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`cashbook-request:${transaction.request_id}`]);
    const existing = await client.query(
      'SELECT * FROM public.cashbook_transactions WHERE request_id = $1 FOR UPDATE',
      [transaction.request_id]
    );
    if (existing.rows.length) {
      const current = existing.rows[0];
      const samePayload = normalizeCashbookDate(current.transaction_date) === transaction.transaction_date
        && current.transaction_type === transaction.transaction_type
        && current.category === transaction.category
        && current.description === transaction.description
        && current.cash_account_code === transaction.cash_account_code
        && current.counterpart_account_code === transaction.counterpart_account_code
        && current.payment_method === transaction.payment_method
        && Number(current.amount) === transaction.amount
        && (current.external_reference || null) === transaction.external_reference
        && Number(current.purchase_receipt_id || 0) === Number(transaction.purchase_receipt_id || 0);
      if (!samePayload) {
        throw Object.assign(new Error('This request ID was already used for a different transaction.'), { statusCode: 409 });
      }
      if (ownsTransaction) await client.query('COMMIT');
      return { transaction: current, duplicate: true };
    }

    const closure = await lockAndGetPurchaseDayClosure(client, transaction.transaction_date);
    if (closure.is_closed === true && !approvedClosedDay) {
      throw Object.assign(
        new Error('Cashbook transactions cannot be posted into a closed accounting day without an approved late-entry purchase adjustment.'),
        { statusCode: 409 }
      );
    }

    const period = await client.query(
      `SELECT period_name, status FROM public.accounting_periods
       WHERE $1::date BETWEEN start_date AND end_date
       ORDER BY start_date DESC LIMIT 1 FOR SHARE`,
      [transaction.transaction_date]
    );
    if (!period.rows.length || period.rows[0].status !== 'Open') {
      throw Object.assign(new Error('The transaction date must be in an open accounting period before it can be posted.'), { statusCode: 409 });
    }

    const reference = `CB-${Date.now()}-${randomBytes(3).toString('hex').toUpperCase()}`;
    const result = await client.query(
      `INSERT INTO public.cashbook_transactions (
         request_id, reference_number, external_reference, transaction_date, transaction_type,
         category, description, cash_account_code, counterpart_account_code, payment_method,
         amount, purchase_receipt_id, status, created_by_staff_id, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'Posted', $13, $14)
       RETURNING *`,
      [
        transaction.request_id, reference, transaction.external_reference, transaction.transaction_date,
        transaction.transaction_type, transaction.category, transaction.description,
        transaction.cash_account_code, transaction.counterpart_account_code, transaction.payment_method,
        transaction.amount, transaction.purchase_receipt_id || null, actor.id, actor.name,
      ]
    );
    const created = result.rows[0];
    if (transaction.purchase_receipt_id) await applyPurchaseReceiptPayment(client, transaction);
    const posted = await postCashbookTransaction(client, created, cashAccount, counterpartAccount, actor);
    await writeAudit(client, 'cashbook_transaction', created.id, 'created', actor, {
      reference,
      transaction_type: created.transaction_type,
      transaction_date: transaction.transaction_date,
      category: created.category,
      amount: transaction.amount,
      cash_account_code: created.cash_account_code,
      counterpart_account_code: created.counterpart_account_code,
      status: 'Posted',
      purchase_receipt_id: transaction.purchase_receipt_id || null,
      journal_reference: posted.journal.reference,
      journal_entry_id: posted.journal.id,
    });
    await enqueueCacheInvalidation({
      queryable: client,
      groups: ['accounting-reports', 'historical-summary', 'daily-summary', 'accountant-today', 'monthly-profit'],
      payload: { source: 'cashbook-create', transactionId: created.id },
      eventKey: `cashbook-create:${created.id}`,
    });
    if (ownsTransaction) await client.query('COMMIT');
    return { ...posted, duplicate: false };
  } catch (error) {
    if (ownsTransaction) await client.query('ROLLBACK');
    throw error;
  } finally {
    if (ownsTransaction) client.release();
  }
}

export async function updateCashbookTransaction(transactionId, input, actor, { cashbookOnly = false } = {}) {
  const transaction = normalizeCashbookTransaction(input);
  if (transaction.transaction_date > todayInKampala()) {
    throw Object.assign(new Error('A transaction cannot be dated in the future.'), { statusCode: 400 });
  }
  const { cashAccount, counterpartAccount } = await validateAccounts(transaction, { cashbookOnly });
  if (transaction.purchase_receipt_id && !isSupplierPayableAccount(counterpartAccount)) {
    throw Object.assign(new Error('Allocate purchase receipts only to an Accounts Payable payment.'), { statusCode: 400 });
  }
  if (transaction.category === 'Supplier Payment' && isSupplierPayableAccount(counterpartAccount)
    && !transaction.purchase_receipt_id) {
    throw Object.assign(new Error('Select the supplier invoice being paid.'), { statusCode: 400 });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const currentResult = await client.query(
      'SELECT * FROM public.cashbook_transactions WHERE id = $1 FOR UPDATE',
      [transactionId]
    );
    const current = currentResult.rows[0];
    if (!current) throw Object.assign(new Error('Cashbook transaction not found.'), { statusCode: 404 });
    if (current.status !== 'Pending Approval') {
      throw Object.assign(new Error('Only unposted legacy transactions can be edited.'), { statusCode: 409 });
    }
    if (Number(current.created_by_staff_id) !== Number(actor.id) && !['MANAGER', 'DIRECTOR'].includes(actor.role)) {
      throw Object.assign(new Error('Only the creator or an accounting manager can edit this transaction.'), { statusCode: 403 });
    }
    const closure = await lockAndGetPurchaseDayClosure(client, transaction.transaction_date);
    if (closure.is_closed === true) {
      throw Object.assign(new Error('Cashbook transactions cannot be moved into a closed accounting day.'), { statusCode: 409 });
    }
    const period = await client.query(
      `SELECT period_name, status FROM public.accounting_periods
       WHERE $1::date BETWEEN start_date AND end_date
       ORDER BY start_date DESC LIMIT 1 FOR SHARE`,
      [transaction.transaction_date]
    );
    if (!period.rows.length || period.rows[0].status !== 'Open') {
      throw Object.assign(new Error('The transaction date must be in an open accounting period before it can be posted.'), { statusCode: 409 });
    }
    const updatedResult = await client.query(
      `UPDATE public.cashbook_transactions
       SET external_reference = $2, transaction_date = $3, transaction_type = $4, category = $5,
           description = $6, cash_account_code = $7, counterpart_account_code = $8,
           payment_method = $9, amount = $10, purchase_receipt_id = $11, updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [
        transactionId, transaction.external_reference, transaction.transaction_date,
        transaction.transaction_type, transaction.category, transaction.description,
        transaction.cash_account_code, transaction.counterpart_account_code,
        transaction.payment_method, transaction.amount,
        transaction.purchase_receipt_id || null,
      ]
    );
    const updated = updatedResult.rows[0];
    if (transaction.purchase_receipt_id) await applyPurchaseReceiptPayment(client, transaction);
    const posted = await postCashbookTransaction(client, updated, cashAccount, counterpartAccount, actor);
    await writeAudit(client, 'cashbook_transaction', transactionId, 'edited_and_posted', actor, {
      reference: current.reference_number,
      before: {
        transaction_date: current.transaction_date,
        transaction_type: current.transaction_type,
        category: current.category,
        description: current.description,
        cash_account_code: current.cash_account_code,
        counterpart_account_code: current.counterpart_account_code,
        payment_method: current.payment_method,
        amount: Number(current.amount),
        purchase_receipt_id: current.purchase_receipt_id || null,
      },
      after: transaction,
      journal_reference: posted.journal.reference,
      journal_entry_id: posted.journal.id,
    });
    await enqueueCacheInvalidation({
      queryable: client,
      groups: ['accounting-reports', 'historical-summary', 'daily-summary', 'accountant-today', 'monthly-profit'],
      payload: { source: 'cashbook-update', transactionId },
      eventKey: `cashbook-update:${transactionId}`,
    });
    await client.query('COMMIT');
    return posted.transaction;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function reverseCashbookTransaction(transactionId, reversalDate, reason, actor, queryable = null) {
  const ownsTransaction = !queryable;
  const client = queryable || await pool.connect();
  try {
    if (ownsTransaction) await client.query('BEGIN');
    const result = await client.query(
      'SELECT * FROM public.cashbook_transactions WHERE id = $1 FOR UPDATE',
      [transactionId]
    );
    const transaction = result.rows[0];
    if (!transaction) throw Object.assign(new Error('Cashbook transaction not found.'), { statusCode: 404 });
    if (!['Posted', 'Approved'].includes(transaction.status) || !transaction.journal_entry_id) {
      throw Object.assign(new Error('Only posted cashbook transactions can be reversed.'), { statusCode: 409 });
    }
    if (transaction.purchase_receipt_id) {
      const receiptResult = await client.query(
        'SELECT id, amount_paid FROM public.purchase_receipts WHERE id = $1 FOR UPDATE',
        [transaction.purchase_receipt_id]
      );
      const receipt = receiptResult.rows[0];
      if (!receipt || Number(receipt.amount_paid || 0) < Number(transaction.amount)) {
        throw Object.assign(new Error('The linked supplier invoice payment no longer matches its recorded paid amount; reconcile it before reversing.'), { statusCode: 409 });
      }
      await client.query(
        `UPDATE public.purchase_receipts SET amount_paid = amount_paid - $2 WHERE id = $1`,
        [receipt.id, transaction.amount]
      );
    }
    const reversal = await reverseJournalEntry({
      journalEntryId: transaction.journal_entry_id,
      reversalDate,
      reason,
      actor: actor.name,
      queryable: client,
    });
    const updatedResult = await client.query(
      `UPDATE public.cashbook_transactions
       SET status = 'Reversed', reversed_by_staff_id = $2, reversed_by = $3,
           reversed_at = NOW(), updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [transaction.id, actor.id, actor.name]
    );
    await writeAudit(client, 'cashbook_transaction', transaction.id, 'reversed', actor, {
      reference: transaction.reference_number,
      reversal_reference: reversal.reversal.reference,
      reversal_date: reversal.effectiveDate,
      reason: String(reason || '').trim(),
    });
    await enqueueCacheInvalidation({
      queryable: client,
      groups: ['accounting-reports', 'historical-summary', 'daily-summary', 'accountant-today', 'monthly-profit'],
      payload: { source: 'cashbook-reverse', transactionId },
      eventKey: `cashbook-reverse:${transactionId}:${reversal.reversal.id}`,
    });
    if (ownsTransaction) await client.query('COMMIT');
    return { transaction: updatedResult.rows[0], ...reversal };
  } catch (error) {
    if (ownsTransaction) await client.query('ROLLBACK');
    throw error;
  } finally {
    if (ownsTransaction) client.release();
  }
}

export async function getCashbookReconciliations(reconciliationDate) {
  const accounts = (await listAccounts()).filter(isCashbookCashOrBankAccount);
  const result = await pool.query(
    `SELECT coa.code, coa.name, coa.account_type,
       COALESCE(balance.expected_balance, 0) AS expected_balance,
       reconciliation.counted_balance,
       reconciliation.discrepancy,
       reconciliation.note,
       reconciliation.reconciled_by,
       reconciliation.updated_at
     FROM public.chart_of_accounts coa
     LEFT JOIN LATERAL (
       SELECT SUM(gl.debit - gl.credit) AS expected_balance
       FROM public.general_ledger gl
       JOIN public.journal_entries je ON je.id = gl.journal_entry_id
       WHERE gl.account_code = coa.code
         AND gl.entry_date <= $1::date
         AND je.system_type = 'MAIN'
         AND je.status IN ('Posted', 'Reversed')
     ) balance ON true
     LEFT JOIN public.cashbook_reconciliations reconciliation
       ON reconciliation.account_code = coa.code AND reconciliation.reconciliation_date = $1::date
     WHERE coa.is_active = true AND ${accountTypeFilter()}
     ORDER BY coa.code`,
    [reconciliationDate]
  );
  return { accounts, reconciliations: result.rows };
}

export async function saveCashbookReconciliation(input, actor) {
  const date = assertValidDate(input.reconciliation_date, 'reconciliation date');
  if (date > todayInKampala()) {
    throw Object.assign(new Error('A reconciliation date cannot be in the future.'), { statusCode: 400 });
  }
  const accountCode = String(input.account_code || '').trim();
  const countedBalance = Number(input.counted_balance);
  const note = String(input.note || '').trim().slice(0, 1000);
  if (!Number.isFinite(countedBalance) || countedBalance < 0 || countedBalance > MONEY_LIMIT) {
    throw Object.assign(new Error('Enter a valid counted balance.'), { statusCode: 400 });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const accountResult = await client.query(
      `SELECT * FROM public.chart_of_accounts
       WHERE code = $1 AND is_active = true FOR SHARE`,
      [accountCode]
    );
    const account = accountResult.rows[0];
    if (!isCashbookCashOrBankAccount(account)) {
      throw Object.assign(new Error('Choose an active cash or bank account to reconcile.'), { statusCode: 400 });
    }
    const expectedResult = await client.query(
      `SELECT COALESCE(SUM(gl.debit - gl.credit), 0) AS expected_balance
       FROM public.general_ledger gl
       JOIN public.journal_entries je ON je.id = gl.journal_entry_id
       WHERE gl.account_code = $1 AND gl.entry_date <= $2::date
         AND je.system_type = 'MAIN' AND je.status IN ('Posted', 'Reversed')`,
      [accountCode, date]
    );
    const expectedBalance = Number(expectedResult.rows[0].expected_balance || 0);
    const discrepancy = Math.round((countedBalance - expectedBalance) * 100) / 100;
    const existing = await client.query(
      `SELECT id FROM public.cashbook_reconciliations
       WHERE reconciliation_date = $1::date AND account_code = $2 FOR UPDATE`,
      [date, accountCode]
    );
    let reconciliation;
    let action;
    if (existing.rows.length) {
      const updated = await client.query(
        `UPDATE public.cashbook_reconciliations
         SET expected_balance = $3, counted_balance = $4, discrepancy = $5,
             note = $6, reconciled_by_staff_id = $7, reconciled_by = $8, updated_at = NOW()
         WHERE id = $1 AND account_code = $2 RETURNING *`,
        [existing.rows[0].id, accountCode, expectedBalance, countedBalance, discrepancy, note || null, actor.id, actor.name]
      );
      reconciliation = updated.rows[0];
      action = 'updated';
    } else {
      const inserted = await client.query(
        `INSERT INTO public.cashbook_reconciliations (
           reconciliation_date, account_code, expected_balance, counted_balance, discrepancy,
           note, reconciled_by_staff_id, reconciled_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [date, accountCode, expectedBalance, countedBalance, discrepancy, note || null, actor.id, actor.name]
      );
      reconciliation = inserted.rows[0];
      action = 'reconciled';
    }
    await writeAudit(client, 'cashbook_reconciliation', reconciliation.id, action, actor, {
      reconciliation_date: date,
      account_code: accountCode,
      expected_balance: expectedBalance,
      counted_balance: countedBalance,
      discrepancy,
      note: note || null,
    });
    await enqueueCacheInvalidation({
      queryable: client,
      groups: ['accounting-reports', 'historical-summary', 'daily-summary', 'accountant-today'],
      payload: { source: 'cashbook-reconciliation', reconciliationId: reconciliation.id },
      eventKey: `cashbook-reconciliation:${reconciliation.id}`,
    });
    await client.query('COMMIT');
    return reconciliation;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function getCashbookAuditTrail({ page = 1, limit = 50, search = '' } = {}) {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
  const offset = (safePage - 1) * safeLimit;
  const normalizedSearch = String(search || '').trim().slice(0, 120);
  const pattern = normalizedSearch
    ? `%${normalizedSearch.replace(/[!%_]/g, (character) => `!${character}`)}%`
    : null;
  const conditions = `(
      (entity_type = 'cashbook_transaction' AND EXISTS (
        SELECT 1
        FROM public.cashbook_transactions cb
        JOIN public.chart_of_accounts coa ON coa.code = cb.cash_account_code
        WHERE cb.id = accounting_audit_log.entity_id
          AND coa.is_active = true
          AND ${accountTypeFilter('coa')}
      ))
      OR (entity_type = 'cashbook_reconciliation' AND details->>'account_code' IN (
        SELECT code
        FROM public.chart_of_accounts coa
        WHERE coa.is_active = true AND ${accountTypeFilter('coa')}
      ))
    )
    AND ($1::text IS NULL OR actor ILIKE $1 ESCAPE '!' OR action ILIKE $1 ESCAPE '!' OR details::text ILIKE $1 ESCAPE '!')`;
  const [count, rows] = await Promise.all([
    pool.query(`SELECT COUNT(*) AS total_records FROM public.accounting_audit_log WHERE ${conditions}`, [pattern]),
    pool.query(
      `SELECT id, entity_type, entity_id, action, actor, details, created_at
       FROM public.accounting_audit_log WHERE ${conditions}
       ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
      [pattern, safeLimit, offset]
    ),
  ]);
  const totalRecords = Number(count.rows[0]?.total_records || 0);
  return {
    entries: rows.rows,
    pagination: {
      totalRecords,
      currentPage: safePage,
      totalPages: Math.ceil(totalRecords / safeLimit),
      pageSize: safeLimit,
    },
  };
}

export function getCashbookActorCapabilities(actor, creatorId = null) {
  const role = String(actor?.role || '').toUpperCase();
  const canReverse = ['MANAGER', 'DIRECTOR'].includes(role);
  const canEdit = ['ACCOUNTANT', 'MANAGER', 'DIRECTOR'].includes(role);
  return {
    actor_id: actor?.id,
    actor_role: role,
    can_post_cashbook: role === 'ACCOUNTANT',
    can_create: ['ACCOUNTANT', 'MANAGER', 'DIRECTOR'].includes(role),
    can_reverse: canReverse,
    can_reconcile: ['ACCOUNTANT', 'MANAGER', 'DIRECTOR'].includes(role),
    can_edit: canEdit && (creatorId == null || Number(creatorId) === Number(actor?.id) || canReverse),
  };
}
