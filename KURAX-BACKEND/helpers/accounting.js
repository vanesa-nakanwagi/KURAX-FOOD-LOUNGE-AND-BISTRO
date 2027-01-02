import crypto from 'node:crypto';
import pool from '../db.js';
import { toSearchPattern } from './pagination.js';
import { getOrderItemPayableAmount } from './complimentaryItems.js';
import { assertOpeningInventoryJournalCanReverse } from './openingInventory.js';
import { DEPARTMENTS, departmentOrderSalesSummary } from '../routes/departmentRoutes.js';
import {
  assertPurchaseAccountingPeriodOpen,
  lockAndGetPurchaseDayClosure,
  normalizePurchaseLateEntry,
} from './purchasePosting.js';
import {
  orderItemGrossAmountSql,
  orderItemMenuDiscountAmountSql,
  orderItemNetSalesAmountSql,
  orderItemSalesRecognizedSql,
} from './orderItemSalesAmounts.js';

export const DEFAULT_ACCOUNTS = [
  { code: '1001', name: 'Counter Cash', category: 'Asset', account_type: 'Cash', normal_balance: 'Debit', description: 'Cash on hand' },
  { code: '1002', name: 'Bank', category: 'Asset', account_type: 'Bank', normal_balance: 'Debit', description: 'Operating bank account' },
  { code: '1004', name: 'Card Settlement Clearing', category: 'Asset', account_type: 'Clearing', normal_balance: 'Debit', description: 'Card receipts awaiting settlement into the operating bank' },
  { code: '1005', name: 'Kurax Savings', category: 'Asset', account_type: 'Savings', normal_balance: 'Debit', description: 'Longer-term cash reserve account for Kurax savings and transfers' },
  { code: '1006', name: 'MTN Mobile Money', category: 'Asset', account_type: 'Mobile Money', normal_balance: 'Debit', description: 'MTN mobile money receipts and payments' },
  { code: '1007', name: 'Airtel Money', category: 'Asset', account_type: 'Mobile Money', normal_balance: 'Debit', description: 'Airtel Money receipts and payments' },
  { code: '1101', name: 'Accounts Receivable', category: 'Asset', account_type: 'Receivable', normal_balance: 'Debit', description: 'Customer credit balances' },
  { code: '1201', name: 'Inventory', category: 'Asset', account_type: 'Inventory', normal_balance: 'Debit', description: 'Stock on hand' },
  { code: '1501', name: 'Equipment', category: 'Asset', account_type: 'Fixed Asset', normal_balance: 'Debit', description: 'Equipment and machinery' },
  { code: '1601', name: 'Furniture', category: 'Asset', account_type: 'Fixed Asset', normal_balance: 'Debit', description: 'Furniture and fittings' },
  { code: '2001', name: 'Accounts Payable', category: 'Liability', account_type: 'Payable', normal_balance: 'Credit', description: 'Suppliers and expenses owed' },
  { code: '2101', name: 'Other Liabilities', category: 'Liability', account_type: 'Current Liability', normal_balance: 'Credit', description: 'Other obligations' },
  { code: '3001', name: "Owner's Capital", category: 'Equity', account_type: 'Capital', normal_balance: 'Credit', description: 'Owner capital introduced' },
  { code: '3002', name: 'Retained Earnings', category: 'Equity', account_type: 'Retained Earnings', normal_balance: 'Credit', description: 'Accumulated retained earnings' },
  { code: '3003', name: 'Current Period Profit/Loss', category: 'Equity', account_type: 'Current Period', normal_balance: 'Credit', description: 'Net profit/loss for the current period' },
  { code: '4001', name: 'Food Sales', category: 'Revenue', account_type: 'Sales', normal_balance: 'Credit', description: 'Food revenue' },
  { code: '4002', name: 'Bar Sales', category: 'Revenue', account_type: 'Sales', normal_balance: 'Credit', description: 'Bar revenue' },
  { code: '4003', name: 'Barista Sales', category: 'Revenue', account_type: 'Sales', normal_balance: 'Credit', description: 'Barista revenue' },
  { code: '4004', name: 'Shisha Sales', category: 'Revenue', account_type: 'Sales', normal_balance: 'Credit', description: 'Shisha revenue' },
  { code: '4005', name: 'Other Sales', category: 'Revenue', account_type: 'Sales', normal_balance: 'Credit', description: 'Other revenue streams' },
  { code: '4090', name: 'Sales Discounts', category: 'Revenue', account_type: 'Contra Revenue', normal_balance: 'Debit', description: 'Sales discounts recorded separately from gross revenue' },
  { code: '5001', name: 'Rent', category: 'Expense', account_type: 'Operating Expense', normal_balance: 'Debit', description: 'Property rent' },
  { code: '5002', name: 'Salaries / Wages', category: 'Expense', account_type: 'Operating Expense', normal_balance: 'Debit', description: 'Payroll and wages' },
  { code: '5003', name: 'Utilities', category: 'Expense', account_type: 'Operating Expense', normal_balance: 'Debit', description: 'Electricity, water, internet' },
  { code: '5004', name: 'Transport', category: 'Expense', account_type: 'Operating Expense', normal_balance: 'Debit', description: 'Travel and transport' },
  { code: '5005', name: 'Cleaning', category: 'Expense', account_type: 'Operating Expense', normal_balance: 'Debit', description: 'Cleaning and sanitation' },
  { code: '5006', name: 'Repairs and Maintenance', category: 'Expense', account_type: 'Operating Expense', normal_balance: 'Debit', description: 'Maintenance and repair' },
  { code: '5007', name: 'Marketing', category: 'Expense', account_type: 'Operating Expense', normal_balance: 'Debit', description: 'Advertising and promotions' },
  { code: '5008', name: 'Petty Expenses', category: 'Expense', account_type: 'Operating Expense', normal_balance: 'Debit', description: 'Small operational expenses' },
  { code: '5009', name: 'Other Operating Expenses', category: 'Expense', account_type: 'Operating Expense', normal_balance: 'Debit', description: 'Other operating expenses' },
  { code: '5010', name: 'Cost of Goods Sold', category: 'Expense', account_type: 'Cost of Goods Sold', normal_balance: 'Debit', description: 'Ingredient costs recognized when menu items are sold' },
  { code: '5011', name: 'Sundry', category: 'Expense', account_type: 'Operating Expense', normal_balance: 'Debit', description: 'Cashier petty cash expenses' },
];

const CARD_PAYMENT_METHODS = new Set(['card', 'bankcard', 'creditcard', 'debitcard', 'visa', 'mastercard', 'pos']);

export function accountingEntryTypeSql() {
  return `CASE
    WHEN EXISTS (
      SELECT 1 FROM public.general_ledger cogs_line
      WHERE cogs_line.journal_entry_id = je.id AND cogs_line.account_code = '5010'
    ) THEN 'cogs'
    WHEN EXISTS (
      SELECT 1
      FROM public.general_ledger sales_line
      JOIN public.chart_of_accounts sales_account ON sales_account.code = sales_line.account_code
      WHERE sales_line.journal_entry_id = je.id AND sales_account.category = 'Revenue'
    ) THEN 'sales'
    ELSE 'other'
  END`;
}

export function resolveRevenueAccountCode(department = '') {
  const normalized = String(department || '').trim().toLowerCase();
  const accountByDepartment = {
    kitchen: '4001',
    food: '4001',
    bar: '4002',
    barman: '4002',
    barista: '4003',
    other: '4005',
  };
  const accountCode = accountByDepartment[normalized];
  if (!accountCode) throw new Error(`Unsupported sales department: ${department || '(missing)'}`);
  return accountCode;
}

export function resolveIncomeStatementRevenueCode(station = '', category = '') {
  const normalizedStation = String(station || '').trim().toLowerCase();
  const normalizedCategory = String(category || '').trim().toLowerCase();

  if (normalizedStation === 'other' || /(^|\s)(other|miscellaneous)(\s|$)/.test(normalizedCategory)) return '4005';
  if (normalizedStation === 'barista' || /barista|coffee|tea/.test(normalizedCategory)) return '4003';
  if (['bar', 'barman'].includes(normalizedStation) || /barman|bar|cocktail|drink|beer/.test(normalizedCategory)) return '4002';
  return '4001';
}

export function buildSalesRevenueBreakdown(items = [], amount) {
  const total = safeMoney(amount);
  const totals = new Map();
  for (const item of items) {
    if (!item || item.voidProcessed === true || item.status === 'VOIDED') continue;
    const station = String(item.station || 'kitchen').trim().toLowerCase();
    const department = ['kitchen', 'food', 'bar', 'barman', 'barista', 'other'].includes(station)
      ? station
      : 'other';
    const accountCode = resolveRevenueAccountCode(department);
    const itemAmount = getOrderItemPayableAmount(item);
    if (itemAmount > 0) totals.set(accountCode, (totals.get(accountCode) || 0) + itemAmount);
  }

  const sourceTotal = [...totals.values()].reduce((sum, value) => sum + value, 0);
  if (sourceTotal <= 0 || total <= 0) return [{ accountCode: '4001', amount: total }];
  const entries = [...totals.entries()];
  let allocated = 0;
  return entries.map(([accountCode, value], index) => {
    const allocatedAmount = index === entries.length - 1
      ? Math.round((total - allocated) * 100) / 100
      : Math.round((total * value / sourceTotal) * 100) / 100;
    allocated += allocatedAmount;
    return { accountCode, amount: allocatedAmount };
  }).filter((line) => line.amount > 0);
}

export function aggregateIncomeStatementRevenue(rows = []) {
  return rows.reduce((totals, row) => {
    const code = resolveIncomeStatementRevenueCode(row.station, row.category);
    totals[code] = (totals[code] || 0) + safeMoney(row.amount);
    return totals;
  }, {});
}

export function resolvePaymentDebitAccountCode(paymentMethod = 'Cash', settlementStatus = 'Pending') {
  const method = String(paymentMethod || 'Cash').trim().toLowerCase().replace(/[\s_-]+/g, '');

  if (CARD_PAYMENT_METHODS.has(method)) return '1002';

  const accountByMethod = {
    cash: '1001',
    mtn: '1006',
    airtel: '1007',
    momomtn: '1006',
    momomtnmobilemoney: '1006',
    mtnmobilemoney: '1006',
    momoairtel: '1007',
    momoairtelmoney: '1007',
    airtelmoney: '1007',
    bank: '1002',
    banktransfer: '1002',
    credit: '1101',
    receivable: '1101',
  };
  const accountCode = accountByMethod[method];
  if (!accountCode) throw new Error(`Unsupported payment method: ${paymentMethod}`);
  return accountCode;
}

export function safeMoney(value) {
  const asNumber = Number(value || 0);
  return Number.isFinite(asNumber) ? asNumber : 0;
}

function normalizeTransactionAmount(amount) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0 || value > 9999999999.99) {
    throw new Error('Enter a valid transaction amount.');
  }
  return Math.round(value * 100) / 100;
}

export async function ensureAccountingDataModel() {
  const statements = [
    `CREATE TABLE IF NOT EXISTS public.chart_of_accounts (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('Asset', 'Liability', 'Equity', 'Revenue', 'Expense')),
      account_type TEXT NOT NULL,
      normal_balance TEXT NOT NULL CHECK (normal_balance IN ('Debit', 'Credit')),
      is_active BOOLEAN DEFAULT true,
      parent_code TEXT,
      description TEXT,
      created_by TEXT DEFAULT 'System',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.accounting_periods (
      id SERIAL PRIMARY KEY,
      period_name TEXT NOT NULL UNIQUE,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Closed')),
      created_by TEXT DEFAULT 'System',
      closed_by TEXT,
      closed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.journal_entries (
      id SERIAL PRIMARY KEY,
      reference TEXT NOT NULL UNIQUE,
      entry_date DATE NOT NULL,
      description TEXT NOT NULL,
      source_transaction TEXT,
      posted_by TEXT NOT NULL DEFAULT 'System',
      approved_by TEXT,
      approved_at TIMESTAMPTZ,
      reversal_of INTEGER REFERENCES public.journal_entries(id),
      reversal_reason TEXT,
      system_type TEXT NOT NULL DEFAULT 'MAIN' CHECK (system_type IN ('MAIN', 'SHISHA')),
      business_time TIME,
      posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      status TEXT NOT NULL DEFAULT 'Posted' CHECK (status IN ('Draft', 'Posted', 'Reversed', 'Voided')),
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.general_ledger (
      id SERIAL PRIMARY KEY,
      journal_entry_id INTEGER NOT NULL REFERENCES public.journal_entries(id) ON DELETE CASCADE,
      account_code TEXT NOT NULL,
      account_name TEXT NOT NULL,
      debit NUMERIC(12,2) DEFAULT 0,
      credit NUMERIC(12,2) DEFAULT 0,
      entry_date DATE NOT NULL,
      business_time TIME,
      description TEXT,
      source_transaction TEXT,
      posted_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.accounting_audit_log (
      id SERIAL PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id INTEGER,
      action TEXT NOT NULL,
      actor TEXT,
      details JSONB DEFAULT '{}',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `ALTER TABLE public.purchase_receipts
       ADD COLUMN IF NOT EXISTS transaction_date DATE,
       ADD COLUMN IF NOT EXISTS recorded_at TIMESTAMPTZ,
       ADD COLUMN IF NOT EXISTS late_entry BOOLEAN NOT NULL DEFAULT false,
       ADD COLUMN IF NOT EXISTS late_entry_reason TEXT,
       ADD COLUMN IF NOT EXISTS late_entry_approved_by_staff_id INTEGER REFERENCES public.staff(id) ON DELETE SET NULL,
       ADD COLUMN IF NOT EXISTS late_entry_approved_by TEXT,
       ADD COLUMN IF NOT EXISTS late_entry_approved_at TIMESTAMPTZ;`,
    `UPDATE public.purchase_receipts
       SET transaction_date = COALESCE(transaction_date, business_date),
           recorded_at = COALESCE(recorded_at, created_at, NOW()),
           late_entry = late_entry OR (
             COALESCE(transaction_date, business_date)
               < (COALESCE(recorded_at, created_at, NOW()) AT TIME ZONE 'Africa/Kampala')::date
           )
       WHERE transaction_date IS NULL OR recorded_at IS NULL
          OR late_entry = false;`,
    `ALTER TABLE public.purchase_receipts
       ALTER COLUMN transaction_date SET NOT NULL,
       ALTER COLUMN recorded_at SET DEFAULT NOW(),
       ALTER COLUMN recorded_at SET NOT NULL;`,
    `CREATE TABLE IF NOT EXISTS public.purchase_late_entry_audit (
       id BIGSERIAL PRIMARY KEY,
       purchase_receipt_id INTEGER NOT NULL UNIQUE
         REFERENCES public.purchase_receipts(id) ON DELETE RESTRICT,
       purchase_type TEXT NOT NULL,
       transaction_date DATE NOT NULL,
       recorded_by_staff_id INTEGER,
       recorded_by TEXT NOT NULL,
       reason TEXT,
       approval_required BOOLEAN NOT NULL DEFAULT false,
       approved_by_staff_id INTEGER,
       approved_by TEXT,
       approved_at TIMESTAMPTZ,
       closing_snapshot_id INTEGER,
       closing_snapshot JSONB,
       journal_reference TEXT NOT NULL,
       details JSONB NOT NULL DEFAULT '{}',
       created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
     );`,
    `CREATE OR REPLACE FUNCTION public.prevent_purchase_late_entry_audit_mutation()
     RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN
       RAISE EXCEPTION 'Purchase late-entry audit records are immutable.';
     END;
     $$;`,
    `DO $$
     BEGIN
       IF NOT EXISTS (
         SELECT 1 FROM pg_trigger
         WHERE tgname = 'purchase_late_entry_audit_immutable'
           AND tgrelid = 'public.purchase_late_entry_audit'::regclass
       ) THEN
         CREATE TRIGGER purchase_late_entry_audit_immutable
         BEFORE UPDATE OR DELETE ON public.purchase_late_entry_audit
         FOR EACH ROW EXECUTE FUNCTION public.prevent_purchase_late_entry_audit_mutation();
       END IF;
     END $$;`,
    `CREATE TABLE IF NOT EXISTS public.cashbook_transactions (
      id SERIAL PRIMARY KEY,
      request_id TEXT NOT NULL UNIQUE,
      reference_number TEXT NOT NULL UNIQUE,
      external_reference TEXT,
      transaction_date DATE NOT NULL,
      transaction_type TEXT NOT NULL CHECK (transaction_type IN ('Receipt', 'Payment')),
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      cash_account_code TEXT NOT NULL REFERENCES public.chart_of_accounts(code),
      counterpart_account_code TEXT NOT NULL REFERENCES public.chart_of_accounts(code),
      payment_method TEXT NOT NULL,
      amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
      status TEXT NOT NULL DEFAULT 'Posted'
        CHECK (status IN ('Pending Approval', 'Approved', 'Posted', 'Rejected', 'Reversed')),
      journal_entry_id INTEGER UNIQUE REFERENCES public.journal_entries(id),
      created_by_staff_id INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      approved_by_staff_id INTEGER,
      approved_by TEXT,
      approved_at TIMESTAMPTZ,
      review_note TEXT,
      reversed_by_staff_id INTEGER,
      reversed_by TEXT,
      reversed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS cashbook_transactions_date_status_idx
      ON public.cashbook_transactions (transaction_date DESC, status);`,
    `CREATE TABLE IF NOT EXISTS public.cashbook_reconciliations (
      id SERIAL PRIMARY KEY,
      reconciliation_date DATE NOT NULL,
      account_code TEXT NOT NULL REFERENCES public.chart_of_accounts(code),
      expected_balance NUMERIC(12,2) NOT NULL,
      counted_balance NUMERIC(12,2) NOT NULL CHECK (counted_balance >= 0),
      discrepancy NUMERIC(12,2) NOT NULL,
      note TEXT,
      reconciled_by_staff_id INTEGER NOT NULL,
      reconciled_by TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (reconciliation_date, account_code)
    );`,
    `CREATE TABLE IF NOT EXISTS public.accounts_receivable (
      id SERIAL PRIMARY KEY,
      reference TEXT NOT NULL,
      customer_name TEXT,
      amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      amount_paid NUMERIC(12,2) NOT NULL DEFAULT 0,
      outstanding_balance NUMERIC(12,2) NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Outstanding' CHECK (status IN ('Outstanding', 'Partially Paid', 'Fully Settled')),
      payment_method TEXT,
      settlement_date DATE,
      business_date DATE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `ALTER TABLE public.accounts_receivable ADD COLUMN IF NOT EXISTS business_date DATE;`,
    `CREATE TABLE IF NOT EXISTS public.accounts_payable (
      id SERIAL PRIMARY KEY,
      reference TEXT NOT NULL,
      supplier_name TEXT,
      amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      amount_paid NUMERIC(12,2) NOT NULL DEFAULT 0,
      outstanding_balance NUMERIC(12,2) NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Unpaid' CHECK (status IN ('Unpaid', 'Partially Paid', 'Fully Paid')),
      due_date DATE,
      payment_method TEXT,
      paid_at TIMESTAMPTZ,
      business_date DATE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `ALTER TABLE public.accounts_payable ADD COLUMN IF NOT EXISTS business_date DATE;`
  ];

  for (const statement of statements) {
    await pool.query(statement);
  }

  await pool.query(
    `ALTER TABLE public.cashbook_transactions
     ADD COLUMN IF NOT EXISTS purchase_receipt_id INTEGER
     REFERENCES public.purchase_receipts(id) ON DELETE RESTRICT`
  );
  await pool.query(`ALTER TABLE public.cashbook_transactions ALTER COLUMN status SET DEFAULT 'Posted'`);
  await pool.query(
    `ALTER TABLE public.cashbook_transactions
     DROP CONSTRAINT IF EXISTS cashbook_transactions_status_check,
     ADD CONSTRAINT cashbook_transactions_status_check
     CHECK (status IN ('Pending Approval', 'Approved', 'Posted', 'Rejected', 'Reversed'))`
  );
  await pool.query(`ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS reversal_of INTEGER REFERENCES public.journal_entries(id)`);
  await pool.query(`ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS reversal_reason TEXT`);
  await pool.query(`ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS system_type TEXT NOT NULL DEFAULT 'MAIN'`);
  await pool.query(`ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS business_time TIME`);
  await pool.query(
    `UPDATE public.journal_entries je
     SET system_type = 'SHISHA'
     WHERE je.system_type <> 'SHISHA'
       AND (
         je.source_transaction ILIKE 'shisha%'
         OR EXISTS (
           SELECT 1 FROM public.general_ledger gl
           WHERE gl.journal_entry_id = je.id AND gl.account_code = '4004'
         )
       )`
  );
  await pool.query(`ALTER TABLE public.journal_entries DROP CONSTRAINT IF EXISTS journal_entries_system_type_check`);
  await pool.query(`ALTER TABLE public.journal_entries ADD CONSTRAINT journal_entries_system_type_check CHECK (system_type IN ('MAIN', 'SHISHA'))`);
  await pool.query(`ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS posted_at TIMESTAMPTZ`);
  await pool.query(`UPDATE public.journal_entries SET posted_at = created_at WHERE posted_at IS NULL`);
  await pool.query(`ALTER TABLE public.journal_entries ALTER COLUMN posted_at SET DEFAULT NOW()`);
  await pool.query(`ALTER TABLE public.journal_entries ALTER COLUMN posted_at SET NOT NULL`);
  await pool.query(`ALTER TABLE public.general_ledger ADD COLUMN IF NOT EXISTS business_time TIME`);
  await pool.query(
    `UPDATE public.journal_entries
     SET business_time = (posted_at AT TIME ZONE 'Africa/Kampala')::time
     WHERE business_time IS NULL AND posted_at IS NOT NULL`
  );
  await pool.query(
    `UPDATE public.general_ledger gl
     SET business_time = je.business_time
     FROM public.journal_entries je
     WHERE gl.journal_entry_id = je.id
       AND gl.business_time IS NULL
       AND je.business_time IS NOT NULL`
  );
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS journal_entries_reversal_of_unique ON public.journal_entries (reversal_of) WHERE reversal_of IS NOT NULL`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS journal_entries_cashbook_source_unique ON public.journal_entries (source_transaction) WHERE source_transaction LIKE 'cashbook:%'`);

  for (const account of DEFAULT_ACCOUNTS) {
    await pool.query(
      `INSERT INTO public.chart_of_accounts (
         code, name, category, account_type, normal_balance, is_active, description, created_by
       ) VALUES ($1, $2, $3, $4, $5, true, $6, 'System')
       ON CONFLICT (code) DO UPDATE SET
         name = EXCLUDED.name,
         category = EXCLUDED.category,
         account_type = EXCLUDED.account_type,
         normal_balance = EXCLUDED.normal_balance,
         description = EXCLUDED.description,
         updated_at = NOW()`,
      [account.code, account.name, account.category, account.account_type, account.normal_balance, account.description]
    );
  }

  await pool.query(`UPDATE public.chart_of_accounts SET is_active = false, updated_at = NOW() WHERE code = '4004'`);

  const currentMonth = new Date();
  const monthStart = new Date(currentMonth.getFullYear(), currentMonth.getMonth(), 1);
  const monthEnd = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 0);
  const periodName = monthStart.toISOString().slice(0, 7);
  await pool.query(
    `INSERT INTO public.accounting_periods (period_name, start_date, end_date, status, created_by)
     VALUES ($1, $2, $3, 'Open', 'System')
     ON CONFLICT (period_name) DO NOTHING`,
    [periodName, monthStart.toISOString().slice(0, 10), monthEnd.toISOString().slice(0, 10)]
  );
}

export function isEligibleInternalTransferAccount(account = null) {
  if (!account) return false;
  const category = String(account.category || '').trim();
  const accountType = String(account.account_type || '').trim().toLowerCase();
  const eligibleTypes = new Set(['cash', 'bank', 'bank account', 'mobile money', 'clearing', 'savings']);
  return category === 'Asset'
    && account.is_active !== false
    && account.is_postable !== false
    && eligibleTypes.has(accountType);
}

export function resolveSavingsAccount(accounts = DEFAULT_ACCOUNTS, explicitCode = process.env.KURAX_SAVINGS_ACCOUNT_CODE || null) {
  const candidates = Array.isArray(accounts) && accounts.length ? accounts : DEFAULT_ACCOUNTS;
  const configuredCode = String(explicitCode || process.env.KURAX_SAVINGS_ACCOUNT_CODE || '').trim();

  if (configuredCode) {
    const match = candidates.find((account) => String(account.code || '').trim() === configuredCode && account.is_active !== false);
    if (match) return match;
  }

  const directMatches = [
    '1005',
    'Kurax Savings',
    'Savings',
    'Savings Account',
    'Operating Savings'
  ];

  for (const candidate of directMatches) {
    const match = candidates.find((account) => {
      if (account.is_active === false) return false;
      const codeMatches = String(account.code || '').trim() === String(candidate).trim();
      const label = String(account.name || account.account_name || '').trim().toLowerCase();
      return codeMatches || label.includes(String(candidate).trim().toLowerCase());
    });
    if (match) return match;
  }

  return candidates.find((account) => {
    const label = String(account.name || account.account_name || '').trim().toLowerCase();
    return account.category === 'Asset' && /kurax.*savings|savings/.test(label) && account.is_active !== false;
  }) || null;
}

export function resolveAccountTransferTargets({ sourceName, destinationName, sourceAccountCode, destinationAccountCode, accounts = DEFAULT_ACCOUNTS }) {
  const normalize = (value) => String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  const candidates = Array.isArray(accounts) && accounts.length ? accounts : DEFAULT_ACCOUNTS;
  const matchAccount = (needle, exactCode = null) => {
    if (!needle && !exactCode) return null;
    const normalizedNeedle = normalize(needle || exactCode);
    return candidates.find((account) => {
      const matchesCode = exactCode && String(account.code || '').trim() === String(exactCode).trim();
      const accountName = normalize(account.name || account.account_name || '');
      const normalizedAlias = accountName.replace(/\baccount\b/g, '').trim();
      const normalizedSearchAlias = normalizedNeedle.replace(/\baccount\b/g, '').trim();
      const matchesName = normalizedNeedle && (
        accountName.includes(normalizedNeedle)
        || normalizedNeedle.includes(accountName)
        || normalizedAlias === normalizedSearchAlias
        || accountName.includes(normalizedSearchAlias)
        || normalizedSearchAlias.includes(accountName)
      );
      return matchesCode || matchesName;
    }) || null;
  };

  let sourceAccount = matchAccount(sourceName, sourceAccountCode);
  let destinationAccount = matchAccount(destinationName, destinationAccountCode);

  if (!sourceAccount && sourceAccountCode) {
    sourceAccount = candidates.find((account) => String(account.code || '').trim() === String(sourceAccountCode).trim()) || null;
  }
  if (!destinationAccount && destinationAccountCode) {
    destinationAccount = candidates.find((account) => String(account.code || '').trim() === String(destinationAccountCode).trim()) || null;
  }

  if (!sourceAccount && sourceName) {
    throw Object.assign(new Error(`Source account ${sourceName} was not found in the chart of accounts.`), { statusCode: 400 });
  }
  if (!destinationAccount && destinationName) {
    throw Object.assign(new Error(`Destination account ${destinationName} was not found in the chart of accounts.`), { statusCode: 400 });
  }

  if (!sourceAccount || !destinationAccount) {
    throw Object.assign(new Error('Both source and destination accounts are required for an internal transfer.'), { statusCode: 400 });
  }
  if (String(sourceAccount.code) === String(destinationAccount.code)) {
    throw Object.assign(new Error('Source and destination accounts must be different.'), { statusCode: 400 });
  }
  if (!isEligibleInternalTransferAccount(sourceAccount)) {
    throw Object.assign(new Error(`Source account ${sourceAccount.name} is not eligible for internal transfers.`), { statusCode: 400 });
  }
  if (!isEligibleInternalTransferAccount(destinationAccount)) {
    throw Object.assign(new Error(`Destination account ${destinationAccount.name} is not eligible for internal transfers.`), { statusCode: 400 });
  }

  return { source: sourceAccount, destination: destinationAccount };
}

export function buildAccountTransferJournalLines({ amount, sourceAccount, destinationAccount, description = 'Cash deposit' }) {
  const sanitizedAmount = Number(amount);
  if (!Number.isFinite(sanitizedAmount) || sanitizedAmount <= 0 || sanitizedAmount > 9999999999.99) {
    throw Object.assign(new Error('Enter a valid transfer amount.'), { statusCode: 400 });
  }
  if (!sourceAccount || !destinationAccount) {
    throw Object.assign(new Error('Both source and destination accounts are required for an internal transfer.'), { statusCode: 400 });
  }
  if (String(sourceAccount.code || sourceAccount.account_code) === String(destinationAccount.code || destinationAccount.account_code)) {
    throw Object.assign(new Error('Source and destination accounts must be different.'), { statusCode: 400 });
  }

  const normalizedAmount = Math.round(sanitizedAmount * 100) / 100;
  const finalDescription = String(description || '').trim() || 'Cash deposit';

  return [
    { accountCode: String(destinationAccount.code || destinationAccount.account_code), accountName: destinationAccount.name || destinationAccount.account_name || 'Destination Account', debit: normalizedAmount, description: finalDescription },
    { accountCode: String(sourceAccount.code || sourceAccount.account_code), accountName: sourceAccount.name || sourceAccount.account_name || 'Source Account', credit: normalizedAmount, description: finalDescription },
  ];
}

export function buildInventoryValueAdjustmentJournalLines(amount) {
  const adjustment = Number(amount);
  if (!Number.isFinite(adjustment)) {
    throw new Error('Inventory value adjustment must be a valid amount.');
  }

  const value = Number(Math.abs(adjustment).toFixed(2));
  if (value === 0) return [];

  const inventoryDebit = adjustment > 0;
  return [
    {
      accountCode: '1201',
      accountName: 'Inventory',
      debit: inventoryDebit ? value : 0,
      credit: inventoryDebit ? 0 : value,
    },
    {
      accountCode: '5010',
      accountName: 'Cost of Goods Sold',
      debit: inventoryDebit ? 0 : value,
      credit: inventoryDebit ? value : 0,
    },
  ];
}

export function buildInventoryPurchaseValueAdjustmentJournalLines(amount, paymentMethod) {
  const adjustment = Number(amount);
  if (!Number.isFinite(adjustment)) {
    throw new Error('Inventory purchase value adjustment must be a valid amount.');
  }
  const paymentAccountCode = resolvePaymentDebitAccountCode(paymentMethod);
  const paymentAccounts = {
    '1001': 'Counter Cash',
    '1002': 'Bank',
    '1006': 'MTN Mobile Money',
    '1007': 'Airtel Money',
  };
  const paymentAccountName = paymentAccounts[paymentAccountCode];
  if (!paymentAccountName) {
    throw new Error('Inventory purchase value adjustments require Cash, Bank/Card, MTN, or Airtel.');
  }

  const value = Number(Math.abs(adjustment).toFixed(2));
  if (value === 0) return [];
  const inventoryDebit = adjustment > 0;
  return [
    {
      accountCode: '1201',
      accountName: 'Inventory',
      debit: inventoryDebit ? value : 0,
      credit: inventoryDebit ? 0 : value,
    },
    {
      accountCode: paymentAccountCode,
      accountName: paymentAccountName,
      debit: inventoryDebit ? 0 : value,
      credit: inventoryDebit ? value : 0,
    },
  ];
}

export function buildOpeningInventoryCorrectionJournalLines(amount, equityAccount) {
  const adjustment = Number(amount);
  if (!Number.isFinite(adjustment)) {
    throw new Error('Opening inventory correction must be a valid amount.');
  }
  if (!equityAccount?.code || !equityAccount?.name) {
    throw new Error('An opening balance equity account is required.');
  }

  const value = Number(Math.abs(adjustment).toFixed(2));
  if (value === 0) return [];

  const inventoryDebit = adjustment > 0;
  return [
    {
      accountCode: '1201',
      accountName: 'Inventory',
      debit: inventoryDebit ? value : 0,
      credit: inventoryDebit ? 0 : value,
    },
    {
      accountCode: String(equityAccount.code),
      accountName: equityAccount.name,
      debit: inventoryDebit ? 0 : value,
      credit: inventoryDebit ? value : 0,
    },
  ];
}

export function getAccountTransactionOptions(accounts = []) {
  const postableAccounts = (Array.isArray(accounts) ? accounts : []).filter((account) =>
    account.is_active !== false && account.is_postable !== false);
  const moneyAccounts = postableAccounts.filter(isEligibleInternalTransferAccount);
  const deposit = [];
  const withdrawal = [];

  for (const account of postableAccounts) {
    const code = String(account.code || account.account_code || '');
    const type = String(account.account_type || '').toLowerCase();
    if (account.category === 'Equity' && /capital/.test(type)) {
      deposit.push({ value: `OWNER_CAPITAL:${code}`, label: account.name, counterpartAccountCode: code });
    }
    if (account.category === 'Liability' && /loan/.test(type)) {
      deposit.push({ value: `LOAN_PROCEEDS:${code}`, label: account.name, counterpartAccountCode: code });
    }
    if (account.category === 'Revenue' && /other income/.test(type)) {
      deposit.push({ value: `OTHER_INCOME:${code}`, label: account.name, counterpartAccountCode: code });
    }
    if (account.category === 'Asset' && /receivable/.test(type)) {
      deposit.push({ value: `RECEIVABLE_COLLECTION:${code}`, label: account.name, counterpartAccountCode: code, requiresReference: true });
    }
    if (account.category === 'Liability' && /payable/.test(type)) {
      withdrawal.push({ value: `SUPPLIER_SETTLEMENT:${code}`, label: account.name, counterpartAccountCode: code, requiresReference: true });
    }
    if (account.category === 'Expense') {
      withdrawal.push({ value: `EXPENSE_PAYMENT:${code}`, label: account.name, counterpartAccountCode: code });
    }
  }

  return { moneyAccounts, deposit, withdrawal };
}

export function buildAccountTransactionJournalLines({
  transactionType,
  amount,
  account,
  counterpartAccount,
  classification,
  sourceAccount,
  destinationAccount,
  description,
}) {
  const type = String(transactionType || '').trim().toLowerCase();
  const normalizedAmount = normalizeTransactionAmount(amount);
  const finalDescription = String(description || '').trim() || 'Account transaction';

  if (type === 'transfer') {
    return buildAccountTransferJournalLines({ amount: normalizedAmount, sourceAccount, destinationAccount, description: finalDescription });
  }
  if (!['deposit', 'withdrawal'].includes(type)) {
    throw new Error('Transaction type must be Deposit, Withdrawal, or Transfer.');
  }
  if (!isEligibleInternalTransferAccount(account)) {
    throw new Error('The selected account must be an active cash, bank, mobile money, clearing, or savings account.');
  }
  if (!classification) throw new Error('Select a transaction classification.');
  if (!counterpartAccount || String(classification).split(':')[1] !== String(counterpartAccount.code || counterpartAccount.account_code)) {
    throw new Error('The classification does not match the selected counterpart account.');
  }

  const classificationType = String(classification).split(':')[0];
  const allowed = type === 'deposit'
    ? new Set(['OWNER_CAPITAL', 'LOAN_PROCEEDS', 'OTHER_INCOME', 'RECEIVABLE_COLLECTION'])
    : new Set(['EXPENSE_PAYMENT', 'SUPPLIER_SETTLEMENT']);
  if (!allowed.has(classificationType)) throw new Error('Select a valid transaction classification.');

  const cashLine = {
    accountCode: String(account.code || account.account_code),
    accountName: account.name || account.account_name || 'Cash Account',
    debit: type === 'deposit' ? normalizedAmount : 0,
    credit: type === 'withdrawal' ? normalizedAmount : 0,
    description: finalDescription,
  };
  const counterpartLine = {
    accountCode: String(counterpartAccount.code || counterpartAccount.account_code),
    accountName: counterpartAccount.name || counterpartAccount.account_name || 'Counterpart Account',
    debit: type === 'withdrawal' ? normalizedAmount : 0,
    credit: type === 'deposit' ? normalizedAmount : 0,
    description: finalDescription,
  };

  return type === 'deposit' ? [cashLine, counterpartLine] : [counterpartLine, cashLine];
}

export function buildSavingsDepositJournalLines({ amount, sourceAccount, destinationAccount = resolveSavingsAccount(), description = 'Deposit into savings' }) {
  const savingsAccount = destinationAccount || resolveSavingsAccount();
  if (!savingsAccount) {
    throw new Error('A valid Kurax Savings account is required for this deposit.');
  }
  if (!sourceAccount) {
    throw new Error('A valid source or classification account is required for a savings deposit.');
  }
  if (String(sourceAccount.code || sourceAccount.account_code) === String(savingsAccount.code || savingsAccount.account_code)) {
    throw new Error('The source and destination accounts must be different for a savings deposit.');
  }

  const normalized = Number(amount);
  if (!Number.isFinite(normalized) || normalized <= 0) {
    throw new Error('Enter a valid savings deposit amount.');
  }

  return [
    { accountCode: String(savingsAccount.code || savingsAccount.account_code), accountName: savingsAccount.name || savingsAccount.account_name || 'Kurax Savings', debit: Math.round(normalized * 100) / 100, description: String(description || '').trim() || 'Deposit into savings' },
    { accountCode: String(sourceAccount.code || sourceAccount.account_code), accountName: sourceAccount.name || sourceAccount.account_name || 'Source Account', credit: Math.round(normalized * 100) / 100, description: String(description || '').trim() || 'Deposit into savings' },
  ];
}

export function buildSavingsWithdrawalJournalLines({ amount, sourceAccount = resolveSavingsAccount(), destinationAccount, description = 'Withdrawal from savings' }) {
  const savingsAccount = sourceAccount || resolveSavingsAccount();
  if (!savingsAccount) {
    throw new Error('A valid Kurax Savings account is required for this withdrawal.');
  }
  if (!destinationAccount) {
    throw new Error('A valid destination account is required for a savings withdrawal.');
  }
  if (String(sourceAccount?.code || sourceAccount?.account_code || savingsAccount.code) === String(destinationAccount.code || destinationAccount.account_code)) {
    throw new Error('The source and destination accounts must be different for a savings withdrawal.');
  }

  const normalized = Number(amount);
  if (!Number.isFinite(normalized) || normalized <= 0) {
    throw new Error('Enter a valid savings withdrawal amount.');
  }

  return [
    { accountCode: String(destinationAccount.code || destinationAccount.account_code), accountName: destinationAccount.name || destinationAccount.account_name || 'Destination Account', debit: Math.round(normalized * 100) / 100, description: String(description || '').trim() || 'Withdrawal from savings' },
    { accountCode: String(savingsAccount.code || savingsAccount.account_code), accountName: savingsAccount.name || savingsAccount.account_name || 'Kurax Savings', credit: Math.round(normalized * 100) / 100, description: String(description || '').trim() || 'Withdrawal from savings' },
  ];
}

export async function getAccountByCode(code) {
  const result = await pool.query(
    `SELECT * FROM public.chart_of_accounts WHERE code = $1 AND is_active = true LIMIT 1`,
    [String(code)]
  );
  return result.rows[0] || null;
}

export async function listAccounts({ includeInactive = false } = {}) {
  const result = await pool.query(
    `SELECT * FROM public.chart_of_accounts ${includeInactive ? '' : 'WHERE is_active = true'} ORDER BY code ASC`
  );
  return result.rows;
}

export async function listPostableAccounts(queryable = pool) {
  const result = await queryable.query(
    `SELECT * FROM public.chart_of_accounts WHERE is_active = true ORDER BY code ASC`
  );
  return result.rows.filter((account) => account.is_postable !== false);
}

export async function createJournalEntry({
  entryDate,
  businessTime,
  description,
  sourceTransaction,
  postedBy = 'System',
  postedByStaffId = null,
  lines,
  reference,
  systemType = 'MAIN',
  queryable = pool,
}) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error('A journal entry requires at least one accounting line.');
  }

  const normalized = lines.map((line) => ({
    accountCode: String(line.accountCode || line.account_code || '').trim(),
    accountName: line.accountName || line.account_name || 'Account',
    debit: safeMoney(line.debit),
    credit: safeMoney(line.credit),
  }));

  const totalDebit = normalized.reduce((sum, line) => sum + line.debit, 0);
  const totalCredit = normalized.reduce((sum, line) => sum + line.credit, 0);

  if (Math.abs(totalDebit - totalCredit) > 0.01) {
    throw new Error(`Journal entry is imbalanced: debit ${totalDebit} vs credit ${totalCredit}`);
  }

  const finalReference = reference || `JE-${Date.now()}`;
  const finalDate = entryDate || new Date().toISOString().slice(0, 10);
  const finalBusinessTime = businessTime || new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Kampala',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(new Date());

  const result = await queryable.query(
    `INSERT INTO public.journal_entries (reference, entry_date, business_time, description, source_transaction, posted_by, posted_by_staff_id, status, system_type)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'Posted', $8)
     RETURNING *`,
    [finalReference, finalDate, finalBusinessTime, description || 'Accounting entry', sourceTransaction || 'Manual Entry', postedBy || 'System', postedByStaffId || null, systemType === 'SHISHA' ? 'SHISHA' : 'MAIN']
  );

  const journal = result.rows[0];

  for (const line of normalized) {
    if (!line.accountCode) {
      throw new Error('Every ledger line needs an account code.');
    }

    const account = await getAccountByCode(line.accountCode);
    if (!account) {
      throw new Error(`Account code ${line.accountCode} does not exist in the chart of accounts.`);
    }

    await queryable.query(
      `INSERT INTO public.general_ledger (
         journal_entry_id,
         account_code,
         account_name,
         debit,
         credit,
         entry_date,
         business_time,
         description,
         source_transaction,
         posted_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        journal.id,
        account.code,
        account.name,
        line.debit,
        line.credit,
        finalDate,
        finalBusinessTime,
        description || 'Accounting entry',
        sourceTransaction || 'Manual Entry',
        postedBy || 'System',
      ]
    );
  }

  await queryable.query(
    `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
     VALUES ('journal_entry', $1, 'posted', $2, $3)`,
    [journal.id, postedBy || 'System', JSON.stringify({ reference: finalReference, description: description || 'Accounting entry', totalDebit, totalCredit })]
  );

  return journal;
}

export async function postBackdatedExpense({
  amount,
  category,
  description,
  paymentAccountCode = '1001',
  transactionDate,
  businessTime = null,
  reason,
  actor = 'Accountant',
  actorRole = 'ACCOUNTANT',
  actorStaffId = null,
  lateEntryApproved = false,
}) {
  const numericAmount = Math.round(Number(amount) * 100) / 100;
  const normalizedReason = String(reason || '').trim();
  const normalizedCategory = String(category || '').trim();
  const normalizedDescription = String(description || '').trim();
  const normalizedActor = String(actor || 'Accountant').trim().slice(0, 120) || 'Accountant';
  const date = String(transactionDate || '').trim();
  const parsedDate = new Date(`${date}T00:00:00.000Z`);

  if (!Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 9999999999.99) {
    throw Object.assign(new Error('Enter a valid expense amount.'), { statusCode: 400 });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(parsedDate.getTime())
    || parsedDate.toISOString().slice(0, 10) !== date) {
    throw Object.assign(new Error('Enter a valid transaction date.'), { statusCode: 400 });
  }
  const now = new Date();
  const kampalaParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Kampala', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const today = `${kampalaParts.find((part) => part.type === 'year').value}-${kampalaParts.find((part) => part.type === 'month').value}-${kampalaParts.find((part) => part.type === 'day').value}`;
  if (date > today) {
    throw Object.assign(new Error('A transaction cannot be posted to a future business date.'), { statusCode: 400 });
  }
  if (!normalizedCategory || !normalizedDescription || !normalizedReason) {
    throw Object.assign(new Error('Category, description, and posting reason are required.'), { statusCode: 400 });
  }
  if (normalizedReason.length > 1000) {
    throw Object.assign(new Error('The posting reason must be 1000 characters or fewer.'), { statusCode: 400 });
  }
  if (businessTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(businessTime)) {
    throw Object.assign(new Error('Enter a valid business time.'), { statusCode: 400 });
  }

  const expenseCode = resolveExpenseAccountCode(normalizedCategory);
  const paymentCode = String(paymentAccountCode || '1001').trim();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const closure = await lockAndGetPurchaseDayClosure(client, date);
    const lateEntry = normalizePurchaseLateEntry({
      transactionDate: date,
      today,
      dayClosed: closure.is_closed === true,
      reason: normalizedReason,
      actor: { id: actorStaffId, name: normalizedActor, role: actorRole },
      approved: lateEntryApproved,
    });
    await assertPurchaseAccountingPeriodOpen(client, date);

    const accountResult = await client.query(
      `SELECT code, name FROM public.chart_of_accounts
       WHERE code = ANY($1::text[]) AND is_active = true`,
      [[expenseCode, paymentCode]]
    );
    const accounts = new Map(accountResult.rows.map((account) => [account.code, account]));
    const expenseAccount = accounts.get(expenseCode);
    const paymentAccount = accounts.get(paymentCode);
    if (!expenseAccount || !paymentAccount) {
      throw Object.assign(new Error('Select active expense and payment accounts from the chart of accounts.'), { statusCode: 400 });
    }

    const reference = `BEXP-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    const sourceTransaction = `backdated_expense:${reference}`;
    const journalDescription = `${normalizedCategory}: ${normalizedDescription}`;
    const journalResult = await client.query(
      `INSERT INTO public.journal_entries (
         reference, entry_date, business_time, description, source_transaction, posted_by, status
       ) VALUES ($1, $2, $3, $4, $5, $6, 'Posted') RETURNING *`,
      [reference, date, businessTime || null, journalDescription, sourceTransaction, normalizedActor]
    );
    const journal = journalResult.rows[0];

    for (const [account, debit, credit] of [
      [expenseAccount, numericAmount, 0],
      [paymentAccount, 0, numericAmount],
    ]) {
      await client.query(
        `INSERT INTO public.general_ledger (
           journal_entry_id, account_code, account_name, debit, credit,
           entry_date, business_time, description, source_transaction, posted_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [journal.id, account.code, account.name, debit, credit, date, businessTime || null,
          journalDescription, sourceTransaction, normalizedActor]
      );
    }

    const action = date < today ? 'backdated_expense_posted' : 'expense_posted';
    const auditDetails = JSON.stringify({
      reference,
      transaction_date: date,
      business_time: businessTime || null,
      posted_at: journal.posted_at,
      posted_by: normalizedActor,
      transaction_type: date < today ? 'Backdated Expense' : 'Expense',
      amount: numericAmount,
      category: normalizedCategory,
      payment_account: paymentCode,
      description: normalizedDescription,
      reason: normalizedReason,
      late_entry: lateEntry.late_entry,
      approved_by: lateEntry.approved_by,
      closing_snapshot_id: closure.closing_snapshot?.id || null,
      closing_snapshot: closure.closing_snapshot,
      status: 'Posted',
    });
    await client.query(
      `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
       VALUES ('journal_entry', $1, $2, $3, $4)`,
      [journal.id, action, normalizedActor, auditDetails]
    );

    await client.query('COMMIT');
    return { journal, amount: numericAmount, category: normalizedCategory, account_code: expenseCode };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export function assertReversalDateNotBeforeEntryDate(reversalDate, originalEntryDate) {
  const entryDate = originalEntryDate instanceof Date
    ? originalEntryDate.toISOString().slice(0, 10)
    : String(originalEntryDate || '').trim().slice(0, 10);
  if (reversalDate < entryDate) {
    throw Object.assign(
      new Error(`The reversal date cannot be earlier than the original entry date (${entryDate}).`),
      { statusCode: 400 }
    );
  }
}

export async function reverseJournalEntry({ journalEntryId, reversalDate, reason, actor, actorStaffId = null, queryable = null }) {
  const normalizedReason = String(reason || '').trim();
  if (!normalizedReason) {
    throw Object.assign(new Error('A reason is required to reverse a journal entry.'), { statusCode: 400 });
  }
  if (normalizedReason.length > 1000) {
    throw Object.assign(new Error('The reversal reason must be 1000 characters or fewer.'), { statusCode: 400 });
  }

  const requestedDate = String(reversalDate || new Date().toISOString().slice(0, 10)).trim();
  const parsedDate = new Date(`${requestedDate}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(requestedDate)
    || !Number.isFinite(parsedDate.getTime())
    || parsedDate.toISOString().slice(0, 10) !== requestedDate) {
    throw Object.assign(new Error('A valid reversal date is required.'), { statusCode: 400 });
  }

  const ownsClient = !queryable;
  const client = queryable || await pool.connect();
  try {
    if (ownsClient) await client.query('BEGIN');

    const originalResult = await client.query(
      `SELECT * FROM public.journal_entries WHERE id = $1 FOR UPDATE`,
      [journalEntryId]
    );
    const original = originalResult.rows[0];
    if (!original) {
      throw Object.assign(new Error('Journal entry not found.'), { statusCode: 404 });
    }
    assertOpeningInventoryJournalCanReverse(original);
    assertReversalDateNotBeforeEntryDate(requestedDate, original.entry_date);
    if (original.status !== 'Posted' || original.reversal_of) {
      throw Object.assign(new Error('Only unreversed posted journal entries can be reversed.'), { statusCode: 409 });
    }

    const existingReversal = await client.query(
      `SELECT id FROM public.journal_entries WHERE reversal_of = $1 LIMIT 1`,
      [original.id]
    );
    if (existingReversal.rows.length) {
      throw Object.assign(new Error('This journal entry has already been reversed.'), { statusCode: 409 });
    }

    const linesResult = await client.query(
      `SELECT account_code, account_name, debit, credit
       FROM public.general_ledger WHERE journal_entry_id = $1 ORDER BY id FOR SHARE`,
      [original.id]
    );
    if (!linesResult.rows.length) {
      throw Object.assign(new Error('The original journal has no ledger lines and cannot be reversed.'), { statusCode: 409 });
    }

    let periodResult = await client.query(
      `SELECT start_date::text AS start_date
       FROM public.accounting_periods
       WHERE status = 'Open' AND $1::date BETWEEN start_date AND end_date
       ORDER BY start_date DESC LIMIT 1 FOR SHARE`,
      [requestedDate]
    );
    let effectiveDate = requestedDate;
    if (!periodResult.rows.length) {
      periodResult = await client.query(
        `SELECT start_date::text AS start_date
         FROM public.accounting_periods
         WHERE status = 'Open' AND start_date > $1::date
         ORDER BY start_date ASC LIMIT 1 FOR SHARE`,
        [requestedDate]
      );
      if (!periodResult.rows.length) {
        throw Object.assign(new Error('No open accounting period is available on or after the requested reversal date.'), { statusCode: 409 });
      }
      effectiveDate = periodResult.rows[0].start_date;
    }

    const finalActor = String(actor || 'Accountant').trim().slice(0, 120) || 'Accountant';
    const reference = `REV-${original.id}-${Date.now()}`;
    const description = `Reversal of ${original.reference}: ${normalizedReason}`;
    const reversalResult = await client.query(
      `INSERT INTO public.journal_entries (
         reference, entry_date, description, source_transaction, posted_by, posted_by_staff_id,
         reversal_of, reversal_reason, status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'Posted') RETURNING *`,
        [reference, effectiveDate, description, `Reversal of ${original.reference}`, finalActor, actorStaffId, original.id, normalizedReason]
    );
    const reversal = reversalResult.rows[0];

    for (const line of linesResult.rows) {
      await client.query(
        `INSERT INTO public.general_ledger (
           journal_entry_id, account_code, account_name, debit, credit,
           entry_date, description, source_transaction, posted_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [reversal.id, line.account_code, line.account_name, line.credit, line.debit,
          effectiveDate, description, `Reversal of ${original.reference}`, finalActor]
      );
    }

    const updatedOriginalResult = await client.query(
      `UPDATE public.journal_entries SET status = 'Reversed' WHERE id = $1 AND status = 'Posted' RETURNING *`,
      [original.id]
    );
    if (!updatedOriginalResult.rows.length) {
      throw Object.assign(new Error('The original journal entry is no longer posted.'), { statusCode: 409 });
    }
    const auditDetails = JSON.stringify({
      reversal_id: reversal.id,
      reversal_reference: reference,
      reversal_date: effectiveDate,
      reason: normalizedReason,
    });
    await client.query(
      `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
       VALUES ('journal_entry', $1, 'reversed', $2, $3)`,
      [original.id, finalActor, auditDetails]
    );
    await client.query(
      `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
       VALUES ('journal_entry', $1, 'posted_reversal', $2, $3)`,
      [reversal.id, finalActor, JSON.stringify({ original_id: original.id, original_reference: original.reference, reversal_date: effectiveDate, reason: normalizedReason })]
    );

    if (ownsClient) await client.query('COMMIT');
    return { original: updatedOriginalResult.rows[0], reversal, effectiveDate };
  } catch (error) {
    if (ownsClient) await client.query('ROLLBACK');
    throw error;
  } finally {
    if (ownsClient) client.release();
  }
}

export async function getRemainingCashierQueueDiscount(queryable, queueId) {
  const normalizedQueueId = Number(queueId);
  if (!Number.isInteger(normalizedQueueId) || normalizedQueueId <= 0) {
    throw new Error('A valid cashier queue ID is required to reconcile its discount.');
  }
  const result = await queryable.query(
    `SELECT GREATEST(
       COALESCE((
         SELECT SUM(audit.discount_amount)
         FROM public.special_bill_discount_audit audit
         WHERE audit.queue_id = $1
       ), 0)
       - COALESCE((
         SELECT SUM(gl.debit - gl.credit)
         FROM public.journal_entries je
         JOIN public.general_ledger gl ON gl.journal_entry_id = je.id
         WHERE gl.account_code = '4090'
           AND je.system_type = 'MAIN'
           AND je.status IN ('Posted', 'Reversed')
           AND (
             je.source_transaction = 'cashier_queue:' || $1::text
             OR je.source_transaction LIKE 'cashier_queue:' || $1::text || ':payment:%'
             OR je.source_transaction = 'credit_queue:' || $1::text
             OR EXISTS (
               SELECT 1 FROM public.credits credit
               WHERE credit.cashier_queue_id = $1
                 AND je.source_transaction = 'credit:' || credit.id::text
             )
           )
       ), 0),
       0
     ) AS discount_amount`,
    [normalizedQueueId]
  );
  return Math.max(0, safeMoney(result.rows[0]?.discount_amount));
}

export function resolveExpenseAccountCode(category = '') {
  const normalized = String(category || '').trim().toLowerCase();

  if (normalized.includes('furniture') || normalized.includes('fitting')) return '1601';
  if (normalized.includes('rent')) return '5001';
  if (normalized.includes('salary') || normalized.includes('wage') || normalized.includes('staff')) return '5002';
  if (normalized.includes('utility')) return '5003';
  if (normalized.includes('transport')) return '5004';
  if (normalized.includes('clean')) return '5005';
  if (normalized.includes('repair') || normalized.includes('maint')) return '5006';
  if (normalized.includes('market')) return '5007';
  if (normalized.includes('sundry')) return '5011';
  if (normalized.includes('petty') || normalized.includes('general')) return '5008';
  if (normalized.includes('stock') || normalized.includes('supply') || normalized.includes('inventory')) return '5009';
  if (normalized.includes('other')) return '5009';

  return '5008';
}

export async function createAccountTransactionJournalEntry({
  requestId,
  amount,
  sourceAccountCode,
  destinationAccountCode,
  transactionDate,
  businessTime = null,
  description = 'Cash deposit',
  referenceNumber = null,
  postedBy = 'Accountant',
  transactionType = 'Transfer',
  sourceAccountName = null,
  destinationAccountName = null,
}) {
  const normalizedType = String(transactionType || 'Transfer').trim() || 'Transfer';
  const supportedTypes = new Set(['transfer', 'deposit', 'withdrawal']);
  if (!supportedTypes.has(normalizedType.toLowerCase())) {
    throw Object.assign(new Error('This accounting module supports Transfer, Deposit, and Withdrawal transactions only.'), { statusCode: 400 });
  }
  const requestKey = String(requestId || '').trim();
  if (!/^[\w-]{8,100}$/.test(requestKey)) {
    throw Object.assign(new Error('A valid transaction request ID is required.'), { statusCode: 400 });
  }

  const date = String(transactionDate || '').trim();
  const parsedDate = new Date(`${date}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(parsedDate.getTime())
    || parsedDate.toISOString().slice(0, 10) !== date) {
    throw Object.assign(new Error('Enter a valid transaction date.'), { statusCode: 400 });
  }

  const now = new Date();
  const kampalaParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Kampala', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const today = `${kampalaParts.find((part) => part.type === 'year').value}-${kampalaParts.find((part) => part.type === 'month').value}-${kampalaParts.find((part) => part.type === 'day').value}`;
  if (date > today) {
    throw Object.assign(new Error('A transaction cannot be posted to a future business date.'), { statusCode: 400 });
  }

  const accounts = await listAccounts();
  const targetAccounts = resolveAccountTransferTargets({
    sourceName: sourceAccountName || sourceAccountCode,
    destinationName: destinationAccountName || destinationAccountCode,
    sourceAccountCode,
    destinationAccountCode,
    accounts,
  });
  const journalLines = buildAccountTransferJournalLines({
    amount,
    sourceAccount: targetAccounts.source,
    destinationAccount: targetAccounts.destination,
    description,
  });
  const normalizedAmount = Math.round(Number(amount) * 100) / 100;
  const finalDescription = String(description || '').trim() || 'Cash deposit';
  const finalReferenceNumber = referenceNumber && String(referenceNumber).trim()
    ? String(referenceNumber).trim()
    : null;
  if (finalDescription.length > 500) {
    throw Object.assign(new Error('Enter a description of 500 characters or fewer.'), { statusCode: 400 });
  }
  if (finalReferenceNumber && finalReferenceNumber.length > 100) {
    throw Object.assign(new Error('The reference number must be 100 characters or fewer.'), { statusCode: 400 });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`account_transaction:${requestKey}`]);

    const periodResult = await client.query(
      `SELECT period_name, status FROM public.accounting_periods
       WHERE $1::date BETWEEN start_date AND end_date
       ORDER BY start_date DESC LIMIT 1 FOR SHARE`,
      [date]
    );
    if (!periodResult.rows.length) {
      throw Object.assign(new Error('No accounting period is configured for this transaction date. Create or open the appropriate period before posting.'), { statusCode: 409 });
    }
    if (periodResult.rows[0].status !== 'Open') {
      throw Object.assign(new Error(`${periodResult.rows[0].period_name} is a closed accounting period. Authorization or controlled reopening is required to post this transaction.`), { statusCode: 409 });
    }

    const dedupKey = `account_transaction:${crypto.createHash('sha256').update(requestKey).digest('hex').slice(0, 24)}`;

    const existingResult = await client.query(
      `SELECT * FROM public.journal_entries WHERE source_transaction = $1 LIMIT 1 FOR UPDATE`,
      [dedupKey]
    );
    if (existingResult.rows.length) {
      const auditResult = await client.query(
        `SELECT details FROM public.accounting_audit_log
         WHERE entity_type = 'journal_entry' AND entity_id = $1
           AND action = 'account_transaction_posted'
         ORDER BY id DESC LIMIT 1`,
        [existingResult.rows[0].id]
      );
      let existingDetails = auditResult.rows[0]?.details;
      if (typeof existingDetails === 'string') existingDetails = JSON.parse(existingDetails);
      const samePayload = existingDetails
        && String(existingDetails.request_id || '') === requestKey
        && String(existingDetails.transaction_type || '').toLowerCase() === normalizedType.toLowerCase()
        && String(existingDetails.source_account || '') === String(targetAccounts.source.code)
        && String(existingDetails.destination_account || '') === String(targetAccounts.destination.code)
        && String(existingDetails.transaction_date || '').slice(0, 10) === date
        && Number(existingDetails.amount) === normalizedAmount
        && String(existingDetails.description || '') === finalDescription
        && (existingDetails.reference_number || null) === finalReferenceNumber;
      if (!samePayload) {
        throw Object.assign(new Error('This request ID was already used for a different transaction.'), { statusCode: 409 });
      }
      await client.query('COMMIT');
      return { journal: existingResult.rows[0], duplicate: true, preview: journalLines, source_transaction: dedupKey };
    }

    const reference = `${normalizedType.toUpperCase().slice(0, 3)}-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
    const journalResult = await client.query(
      `INSERT INTO public.journal_entries (
         reference, entry_date, business_time, description, source_transaction, posted_by, status, system_type
       ) VALUES ($1, $2, $3, $4, $5, $6, 'Posted', 'MAIN') RETURNING *`,
      [reference, date, businessTime || null, finalDescription, dedupKey, String(postedBy || 'Accountant').slice(0, 120) || 'Accountant']
    );
    const journal = journalResult.rows[0];

    for (const line of journalLines) {
      const account = await getAccountByCode(line.accountCode);
      if (!account) {
        throw Object.assign(new Error(`Account code ${line.accountCode} is not active in the chart of accounts.`), { statusCode: 400 });
      }
      await client.query(
        `INSERT INTO public.general_ledger (
           journal_entry_id, account_code, account_name, debit, credit,
           entry_date, business_time, description, source_transaction, posted_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [journal.id, account.code, account.name, line.debit || 0, line.credit || 0, date, businessTime || null, finalDescription, dedupKey, String(postedBy || 'Accountant').slice(0, 120) || 'Accountant']
      );
    }

    await client.query(
      `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
       VALUES ('journal_entry', $1, 'account_transaction_posted', $2, $3)`,
      [journal.id, String(postedBy || 'Accountant').slice(0, 120) || 'Accountant', JSON.stringify({
        transaction_type: normalizedType,
        request_id: requestKey,
        source_account: targetAccounts.source.code,
        destination_account: targetAccounts.destination.code,
        transaction_date: date,
        amount: normalizedAmount,
        reference_number: finalReferenceNumber,
        description: finalDescription,
        source_transaction: dedupKey,
      })]
    );

    await client.query('COMMIT');
    return { journal, duplicate: false, preview: journalLines, source_transaction: dedupKey };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function createInternalTransferJournalEntry({
  requestId,
  amount,
  sourceAccountCode,
  destinationAccountCode,
  transactionDate,
  businessTime = null,
  description = 'Cash deposit',
  referenceNumber = null,
  postedBy = 'Accountant',
  transactionType = 'Transfer',
  sourceAccountName = null,
  destinationAccountName = null,
}) {
  return createAccountTransactionJournalEntry({
    requestId,
    amount,
    sourceAccountCode,
    destinationAccountCode,
    transactionDate,
    businessTime,
    description,
    referenceNumber,
    postedBy,
    transactionType,
    sourceAccountName,
    destinationAccountName,
  });
}

export async function createExpenseJournalEntry({
  amount,
  category,
  description,
  paymentAccountCode = '1001',
  sourceTransaction,
  postedBy = 'Accountant',
  postedByStaffId = null,
  entryDate,
  queryable,
}) {
  const numericAmount = safeMoney(amount);
  const expenseCode = resolveExpenseAccountCode(category);
  const cashAccount = await getAccountByCode(paymentAccountCode);
  const expenseAccount = await getAccountByCode(expenseCode);

  if (!cashAccount) {
    throw new Error(`Payment account ${paymentAccountCode} is not defined in the chart of accounts.`);
  }

  if (!expenseAccount) {
    throw new Error(`Expense account ${expenseCode} is not defined in the chart of accounts.`);
  }

  const journal = await createJournalEntry({
    entryDate,
    description: description || `Expense - ${category || 'General'}`,
    sourceTransaction: sourceTransaction || `expense:${category || 'general'}`,
    postedBy,
    postedByStaffId,
    lines: [
      { accountCode: expenseCode, accountName: expenseAccount.name, debit: numericAmount },
      { accountCode: paymentAccountCode, accountName: cashAccount.name, credit: numericAmount },
    ],
    queryable,
  });

  return journal;
}

export function buildSalesJournalLineAmounts({
  amount,
  discountAmount = 0,
  paymentAccountCode,
  revenueAccountCode = '4001',
  revenueBreakdown,
}) {
  const numericAmount = safeMoney(amount);
  const numericDiscount = safeMoney(discountAmount);
  if (numericAmount <= 0) throw new Error('Sales amount must be greater than zero.');
  if (numericDiscount < 0) throw new Error('Sales discount cannot be negative.');
  const normalizedBreakdown = Array.isArray(revenueBreakdown) && revenueBreakdown.length
    ? revenueBreakdown.map((line) => ({
        accountCode: String(line.accountCode || '').trim(),
        amount: safeMoney(line.amount),
      }))
    : [{ accountCode: revenueAccountCode, amount: numericAmount }];
  const breakdownTotal = normalizedBreakdown.reduce((sum, line) => sum + line.amount, 0);
  if (normalizedBreakdown.some((line) => !line.accountCode || line.amount <= 0)
    || Math.abs(breakdownTotal - numericAmount) > 0.01) {
    throw new Error('Sales revenue breakdown must contain positive amounts equal to the sale total.');
  }

  const lines = [{ accountCode: paymentAccountCode, debit: numericAmount }];
  if (numericDiscount > 0) {
    lines.push({ accountCode: '4090', debit: numericDiscount });
  }
  let allocatedDiscount = 0;
  normalizedBreakdown.forEach((line, index) => {
    const discountForLine = index === normalizedBreakdown.length - 1
      ? Math.round((numericDiscount - allocatedDiscount) * 100) / 100
      : Math.round((numericDiscount * line.amount / numericAmount) * 100) / 100;
    allocatedDiscount += discountForLine;
    lines.push({
      accountCode: line.accountCode,
      credit: Math.round((line.amount + discountForLine) * 100) / 100,
    });
  });
  return lines;
}

export async function createSalesJournalEntry({
  amount,
  discountAmount = 0,
  paymentMethod = 'Cash',
  settlementStatus = 'Pending',
  businessTime,
  revenueAccountCode = '4001',
  revenueBreakdown,
  description,
  sourceTransaction,
  postedBy = 'System',
  postedByStaffId = null,
  entryDate,
  queryable,
}) {
  const numericAmount = safeMoney(amount);
  const numericDiscount = safeMoney(discountAmount);
  const debitAccountCode = resolvePaymentDebitAccountCode(paymentMethod, settlementStatus);
  const journalAmountLines = buildSalesJournalLineAmounts({
    amount: numericAmount,
    discountAmount: numericDiscount,
    paymentAccountCode: debitAccountCode,
    revenueAccountCode,
    revenueBreakdown,
  });

  const createEntry = async (client) => {
    const source = sourceTransaction || `sale:${(paymentMethod || 'Cash').toLowerCase()}:${crypto.randomUUID()}`;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`accounting-sale:${source}`]);
    const existing = await client.query(
      `SELECT * FROM public.journal_entries
       WHERE source_transaction = $1 AND system_type = 'MAIN' AND status <> 'Voided'
       ORDER BY id LIMIT 1`,
      [source]
    );
    if (existing.rows[0]) return existing.rows[0];

    const lines = [];
    for (const amountLine of journalAmountLines) {
      const account = await getAccountByCode(amountLine.accountCode);
      if (!account) {
        const accountType = amountLine.accountCode === '4090' ? 'Sales discount' : 'Sales';
        throw new Error(`${accountType} account ${amountLine.accountCode} is not defined in the chart of accounts.`);
      }
      lines.push({ ...amountLine, accountName: account.name });
    }
    return createJournalEntry({
      entryDate: entryDate || new Intl.DateTimeFormat('en-CA', {
        timeZone: process.env.KURAX_BUSINESS_TIME_ZONE || 'Africa/Kampala',
      }).format(new Date()),
      businessTime,
      description: description || `Sales - ${paymentMethod || 'Cash'}`,
      sourceTransaction: source,
      postedBy,
      postedByStaffId,
      lines,
      queryable: client,
    });
  };

  if (queryable) return createEntry(queryable);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const journal = await createEntry(client);
    await client.query('COMMIT');
    return journal;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function createReceivableSettlementJournalEntry({
  amount,
  paymentMethod = 'Cash',
  settlementStatus = 'Pending',
  sourceTransaction,
  postedBy = 'System',
  postedByStaffId = null,
  entryDate,
  queryable = pool,
}) {
  const numericAmount = safeMoney(amount);
  if (numericAmount <= 0) throw new Error('Credit settlement amount must be greater than zero.');
  const accountCode = resolvePaymentDebitAccountCode(paymentMethod, settlementStatus);
  const debitAccount = await getAccountByCode(accountCode);
  const receivableAccount = await getAccountByCode('1101');

  if (!debitAccount || !receivableAccount) {
    throw new Error('Counter cash and accounts receivable accounts must exist to post a settlement.');
  }

  return createJournalEntry({
    entryDate: entryDate || new Intl.DateTimeFormat('en-CA', {
      timeZone: process.env.KURAX_BUSINESS_TIME_ZONE || 'Africa/Kampala',
    }).format(new Date()),
    description: `Credit settlement via ${paymentMethod}`,
    sourceTransaction: sourceTransaction || `credit_settlement:${paymentMethod.toLowerCase()}:${crypto.randomUUID()}`,
    postedBy,
    postedByStaffId,
    lines: [
      { accountCode: accountCode, accountName: debitAccount.name, debit: numericAmount },
      { accountCode: '1101', accountName: receivableAccount.name, credit: numericAmount },
    ],
    queryable,
  });
}

export async function syncConfirmedCashierSales({ startDate, endDate, limit = 500 } = {}) {
  const params = [];
  let dateFilter = '';
  if (startDate && endDate) {
    params.push(startDate, endDate);
    dateFilter = `AND (cq.confirmed_at AT TIME ZONE 'Africa/Kampala')::date BETWEEN $1::date AND $2::date`;
  }
  params.push(Math.max(1, Math.min(Number(limit) || 500, 2000)));
  const result = await pool.query(
    `SELECT cq.id, cq.amount, cq.method, cq.table_name, cq.order_ids, cq.item, cq.is_item,
            COALESCE((
              SELECT SUM(audit.discount_amount)
              FROM public.special_bill_discount_audit audit
              WHERE audit.queue_id = cq.id
            ), 0) AS discount_amount,
            cq.confirmed_by, cq.confirmed_at
     FROM public.cashier_queue cq
     WHERE cq.status = 'Confirmed'
       AND cq.amount > 0
       AND LOWER(COALESCE(cq.method, '')) <> 'credit'
       AND cq.public_order_ref IS NULL
       ${dateFilter}
       AND NOT EXISTS (
         SELECT 1 FROM public.journal_entries je
         WHERE je.system_type = 'MAIN' AND je.status <> 'Voided'
           AND (
             je.source_transaction = 'cashier_queue:' || cq.id::text
             OR (
               LOWER(COALESCE(cq.method, '')) = 'split'
               AND je.source_transaction LIKE 'cashier_queue:' || cq.id::text || ':payment:%'
             )
           )
       )
     ORDER BY cq.confirmed_at, cq.id
     LIMIT $${params.length}`,
    params
  );

  let posted = 0;
  for (const sale of result.rows) {
    let saleItems = [];
    if (sale.is_item && sale.item) {
      saleItems = [sale.item];
    } else if (Array.isArray(sale.order_ids) && sale.order_ids.length) {
      const orders = await pool.query(
        'SELECT items FROM public.orders WHERE id = ANY($1::int[])',
        [sale.order_ids]
      );
      saleItems = orders.rows.flatMap((order) => {
        if (Array.isArray(order.items)) return order.items;
        if (typeof order.items === 'string') {
          try {
            const parsed = JSON.parse(order.items);
            return Array.isArray(parsed) ? parsed : [];
          } catch {
            return [];
          }
        }
        return [];
      });
    }
    await createSalesJournalEntry({
      amount: sale.amount,
      discountAmount: sale.discount_amount,
      paymentMethod: sale.method,
      revenueBreakdown: buildSalesRevenueBreakdown(saleItems, sale.amount),
      description: `Cashier sale · ${sale.table_name || 'WALK-IN'}`,
      sourceTransaction: `cashier_queue:${sale.id}`,
      postedBy: sale.confirmed_by || 'System',
      entryDate: sale.confirmed_at
        ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kampala' }).format(new Date(sale.confirmed_at))
        : undefined,
    });
    posted += 1;
  }
  return posted;
}

export async function getTrialBalance(startDate, endDate, startTime = null, endTime = null) {
  const result = await pool.query(
    `SELECT
       gl.account_code,
       gl.account_name,
       COALESCE(SUM(gl.debit), 0) AS total_debit,
       COALESCE(SUM(gl.credit), 0) AS total_credit
     FROM public.general_ledger gl
       JOIN public.journal_entries je ON je.id = gl.journal_entry_id AND je.system_type = 'MAIN'
     WHERE gl.entry_date BETWEEN $1 AND $2
         AND gl.account_code <> '4004'
       AND je.status IN ('Posted', 'Reversed')
       AND ($3::time IS NULL OR gl.business_time >= $3::time)
       AND ($4::time IS NULL OR gl.business_time <= $4::time)
     GROUP BY gl.account_code, gl.account_name
     ORDER BY gl.account_code ASC`,
    [startDate, endDate, startTime, endTime]
  );

  return result.rows.map((row) => ({
    account_code: row.account_code,
    account_name: row.account_name,
    total_debit: Number(row.total_debit || 0),
    total_credit: Number(row.total_credit || 0),
    balance: Number(row.total_debit || 0) - Number(row.total_credit || 0),
  }));
}

export function calculateIncomeStatementTotals({
  salesByCode = {},
  voidsByCode = {},
  recordedDiscounts = 0,
  complimentaryWaived = 0,
  inventoryOpening = 0,
  openingInventoryAdditions = 0,
  inventoryPurchases = 0,
  inventoryClosing = 0,
  cogsLedgerAmount = 0,
  inventoryEditAdjustments = 0,
  operatingExpenses = 0,
  inventoryDataAvailable = true,
}) {
  const revenueCodes = ['4001', '4002', '4003', '4005'];
  const revenue = Object.fromEntries(revenueCodes.map((code) => {
    const sales = salesByCode[code] || {};
    const voids = voidsByCode[code] || {};
    return [code, Number(sales.gross || 0) + Number(voids.gross || 0)];
  }));
  const grossSales = Object.values(revenue).reduce((sum, amount) => sum + amount, 0);
  const totalSalesAdjustments = revenueCodes.reduce((sum, code) => {
    const sales = salesByCode[code] || {};
    const voids = voidsByCode[code] || {};
    return sum
      + Math.max(0, Number(sales.gross || 0) - Number(sales.net || 0))
      + Math.max(0, Number(voids.gross || 0) - Number(voids.net || 0));
  }, 0);
  const complimentaryWaivedAmount = Math.max(0, Number(complimentaryWaived) || 0);
  const totalDiscounts = Math.max(
    0,
    totalSalesAdjustments - complimentaryWaivedAmount,
    Number(recordedDiscounts) || 0
  );
  const voidedSales = revenueCodes.reduce((sum, code) => sum + Number(voidsByCode[code]?.net || 0), 0);
  const netSales = grossSales - totalDiscounts - complimentaryWaivedAmount - voidedSales;
  const openingInventoryValue = Number(inventoryOpening || 0)
    + Number(openingInventoryAdditions || 0);
  const formulaCostOfGoodsSold = openingInventoryValue
    + Number(inventoryPurchases || 0)
    - Number(inventoryClosing || 0);
  const ledgerCogs = Number(cogsLedgerAmount || 0);
  const adjustedLedgerCogs = ledgerCogs + Number(inventoryEditAdjustments || 0);
  const costIsSupported = Math.abs(grossSales) <= 0.005 || inventoryDataAvailable;
  const costOfGoodsSold = costIsSupported ? formulaCostOfGoodsSold : null;
  const totalOperatingExpenses = Number(operatingExpenses || 0);
  const grossProfit = costIsSupported ? netSales - formulaCostOfGoodsSold : null;
  const totalExpenses = costIsSupported ? formulaCostOfGoodsSold + totalOperatingExpenses : null;
  const cogsReconciliationVariance = costIsSupported ? formulaCostOfGoodsSold - adjustedLedgerCogs : null;
  const profitCalculationStatus = !costIsSupported
    ? 'INCOMPLETE_INVENTORY_COST_DATA'
    : (formulaCostOfGoodsSold < -0.005 || Math.abs(cogsReconciliationVariance) >= 0.01)
      ? 'REVIEW_REQUIRED'
      : 'CALCULATED';
  return {
    revenue,
    grossSales,
    totalDiscounts,
    complimentaryWaived: complimentaryWaivedAmount,
    voidedSales,
    netSales,
    costOfGoodsSold,
    openingInventoryAdditions: Number(openingInventoryAdditions || 0),
    cogsLedgerAmount: ledgerCogs,
    inventoryEditAdjustments: Number(inventoryEditAdjustments || 0),
    adjustedCogsLedgerAmount: adjustedLedgerCogs,
    cogsReconciliationVariance,
    grossProfit,
    grossProfitMargin: netSales > 0 && grossProfit != null ? (grossProfit / netSales) * 100 : null,
    totalOperatingExpenses,
    totalExpenses,
    netProfit: costIsSupported ? netSales - totalExpenses : null,
    netProfitMargin: netSales > 0 && costIsSupported ? ((netSales - totalExpenses) / netSales) * 100 : null,
    profitCalculationStatus,
  };
}

function assertIncomeStatementRange(startDate, endDate, startTime, endTime) {
  const isDate = (value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };
  const isTime = (value) => value == null || /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(String(value));
  if (!isDate(startDate) || !isDate(endDate) || startDate > endDate) {
    throw Object.assign(new Error('Enter a valid reporting date range.'), { statusCode: 400 });
  }
  if (!isTime(startTime) || !isTime(endTime)) {
    throw Object.assign(new Error('Enter a valid reporting time range.'), { statusCode: 400 });
  }
}

function getAuditedSpecialDiscountsByRevenueCode(rows = []) {
  const auditedByCode = {};
  const grossRestorationsByCode = {};
  for (const row of rows) {
    const discountAmount = Math.max(0, safeMoney(row.discount_amount));
    let items = row.items;
    if (typeof items === 'string') items = JSON.parse(items || '[]');
    if (!Array.isArray(items)) continue;

    const eligibleItems = items.filter((item) => item
      && item.voidProcessed !== true
      && String(item.status || '').toUpperCase() !== 'VOIDED'
      && !/shisha/i.test(`${item.station || ''} ${item.category || ''}`));
    if (eligibleItems.length === 0) continue;
    const weightsByCode = new Map();
    const grossWeightsByCode = new Map();
    let observedBillAmount = 0;
    for (const item of eligibleItems) {
      const code = resolveIncomeStatementRevenueCode(item.station, item.category);
      const quantity = Math.max(0, safeMoney(item.quantity) || 1);
      const itemDiscount = Math.max(0, safeMoney(item.specialBillDiscountAmount));
      const originalLineAmount = Number(item.originalLineAmount);
      const originalUnitPrice = Number(item.originalUnitPrice ?? item.original_unit_price);
      const unitPrice = Number(item.price ?? item.unit_price);
      const grossWeight = Number.isFinite(originalLineAmount) && originalLineAmount > 0
        ? originalLineAmount
        : (Number.isFinite(originalUnitPrice) && originalUnitPrice > 0
          ? originalUnitPrice * quantity
          : Math.max(0, unitPrice) * quantity);
      observedBillAmount += grossWeight;
      const weight = itemDiscount || grossWeight || 1;
      weightsByCode.set(code, (weightsByCode.get(code) || 0) + (weight || 1));
      grossWeightsByCode.set(code, (grossWeightsByCode.get(code) || 0) + (grossWeight || 1));
    }
    const allocate = (amount, weights, destination) => {
      if (amount <= 0) return;
      const entries = [...weights.entries()];
      const weightTotal = entries.reduce((sum, [, weight]) => sum + weight, 0);
      let remaining = amount;
      entries.forEach(([code, weight], index) => {
        const allocation = index === entries.length - 1
          ? remaining
          : Math.round((amount * weight / weightTotal) * 100) / 100;
        destination[code] = (destination[code] || 0) + allocation;
        remaining = Math.round((remaining - allocation) * 100) / 100;
      });
    };
    allocate(discountAmount, weightsByCode, auditedByCode);
    const missingGross = Math.max(0, safeMoney(row.original_bill_amount) - observedBillAmount);
    allocate(missingGross, grossWeightsByCode, grossRestorationsByCode);
  }
  return { discountsByCode: auditedByCode, grossRestorationsByCode };
}

function openingInventoryCorrectionSql(ledgerAlias) {
  const sourceTransaction = `${ledgerAlias}.source_transaction`;
  const itemId = `substring(${sourceTransaction} from '^INV-EDIT-([0-9]+)-')::integer`;
  return `(
    ${sourceTransaction} LIKE 'OPENING-INVENTORY-CORRECTION:%'
    OR (
      ${sourceTransaction} ~ '^INV-EDIT-[0-9]+-[0-9]+$'
      AND EXISTS (
        SELECT 1 FROM public.opening_inventory_lines opening_line
        WHERE opening_line.item_id = ${itemId} AND opening_line.posted_at IS NOT NULL
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.inventory_transactions edit_activity
        WHERE edit_activity.item_id = ${itemId}
          AND edit_activity.transaction_type <> 'OPENING_STOCK'
          AND COALESCE(edit_activity.notes, '') <> 'Accountant inventory edit'
      )
    )
  )`;
}

export async function getIncomeStatement(startDate, endDate, startTime = null, endTime = null) {
  assertIncomeStatementRange(startDate, endDate, startTime, endTime);
  const recognizedItem = orderItemSalesRecognizedSql('item');
  const grossSalesAmount = orderItemGrossAmountSql('item');
  const netSalesAmount = orderItemNetSalesAmountSql('item');
  const voidGrossSalesAmount = orderItemGrossAmountSql('selected_item.item');
  const [accountResult, specialDiscountAudit, salesResult, refundsResult, kitchenSales, barSales, baristaSales, inventoryBalances, inventoryPurchases] = await Promise.all([
    pool.query(
      `SELECT coa.code, coa.name, coa.category,
              COALESCE(SUM(gl.credit), 0) AS credit_total,
              COALESCE(SUM(gl.debit), 0) AS debit_total
       FROM public.chart_of_accounts coa
       LEFT JOIN public.general_ledger gl
         ON gl.account_code = coa.code AND gl.entry_date BETWEEN $1::date AND $2::date
          AND EXISTS (
            SELECT 1 FROM public.journal_entries je
            WHERE je.id = gl.journal_entry_id
              AND je.system_type = 'MAIN'
              AND je.status IN ('Posted', 'Reversed')
          )
          AND NOT ${openingInventoryCorrectionSql('gl')}
          AND ($3::time IS NULL OR gl.business_time >= $3::time)
          AND ($4::time IS NULL OR gl.business_time <= $4::time)
       WHERE coa.category IN ('Revenue', 'Expense') AND coa.is_active = true
       GROUP BY coa.code, coa.name, coa.category
       ORDER BY coa.code ASC`,
      [startDate, endDate, startTime, endTime]
    ),
    pool.query(
      `SELECT audit.order_id, SUM(audit.discount_amount) AS discount_amount,
              MAX(audit.original_bill_amount) AS original_bill_amount, o.items
       FROM public.special_bill_discount_audit audit
       JOIN public.cashier_queue cq
         ON cq.id = audit.queue_id AND LOWER(COALESCE(cq.status, '')) = 'confirmed'
       JOIN public.orders o ON o.id = audit.order_id
       WHERE COALESCE(
         cq.business_date,
         (COALESCE(cq.confirmed_at, cq.created_at, audit.applied_at) AT TIME ZONE 'Africa/Kampala')::date
       ) BETWEEN $1::date AND $2::date
         AND ($3::time IS NULL OR (COALESCE(cq.confirmed_at, cq.created_at) AT TIME ZONE 'Africa/Kampala')::time >= $3::time)
         AND ($4::time IS NULL OR (COALESCE(cq.confirmed_at, cq.created_at) AT TIME ZONE 'Africa/Kampala')::time <= $4::time)
       GROUP BY audit.order_id, o.items`,
      [startDate, endDate, startTime, endTime]
    ),
    pool.query(
      `SELECT item->>'station' AS station,
              item->>'category' AS category,
              CASE WHEN COALESCE(item->>'voidProcessed', 'false') = 'true'
                        OR UPPER(COALESCE(item->>'status', '')) = 'VOIDED'
                THEN 0 ELSE ${netSalesAmount} END AS amount,
              CASE WHEN COALESCE(item->>'voidProcessed', 'false') = 'true'
                        OR UPPER(COALESCE(item->>'status', '')) = 'VOIDED'
                THEN 0 ELSE ${grossSalesAmount} END AS gross_amount,
              CASE WHEN COALESCE(item->>'voidProcessed', 'false') = 'true'
                        OR UPPER(COALESCE(item->>'status', '')) = 'VOIDED'
                THEN 0 ELSE ${orderItemMenuDiscountAmountSql('item')} END AS menu_discount_amount,
              CASE WHEN COALESCE(item->>'voidProcessed', 'false') = 'true'
                        OR UPPER(COALESCE(item->>'status', '')) = 'VOIDED'
                THEN 0 ELSE COALESCE(NULLIF(item->>'specialBillDiscountAmount', '')::numeric, 0) END AS special_discount_amount,
              CASE WHEN COALESCE(item->>'voidProcessed', 'false') = 'true'
                        OR UPPER(COALESCE(item->>'status', '')) = 'VOIDED'
                THEN 0 ELSE GREATEST(COALESCE(NULLIF(item->>'complimentaryWaivedAmount', '')::numeric, 0), 0)
              END AS complimentary_waived_amount
       FROM public.orders o
       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(o.items, '[]'::jsonb)) AS order_items(item)
       LEFT JOIN LATERAL (
         SELECT c.id, c.approved_at, c.created_at
         FROM public.credits c
         LEFT JOIN public.cashier_queue cq ON cq.id = c.cashier_queue_id
         WHERE c.order_id = o.id AND c.status IN ('Approved', 'PartiallySettled', 'FullySettled')
           AND (LOWER(BTRIM(COALESCE(cq.item->>'name', ''))) = LOWER(BTRIM(COALESCE(item->>'name', '')))
             OR LOWER(BTRIM(COALESCE(c.label, ''))) = LOWER(BTRIM(COALESCE(item->>'name', ''))))
         ORDER BY c.approved_at DESC NULLS LAST, c.created_at DESC
         LIMIT 1
       ) approved_credit ON true
       WHERE UPPER(COALESCE(item->>'station', '')) NOT LIKE '%SHISHA%'
         AND UPPER(COALESCE(item->>'category', '')) NOT LIKE '%SHISHA%'
         AND LOWER(COALESCE(o.status, '')) NOT IN ('cancelled', 'voided')
         AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
         AND NOT EXISTS (
           SELECT 1 FROM public.orders payment_copy
           WHERE payment_copy.original_order_ids @> jsonb_build_array(o.id)
         )
         AND (
           (approved_credit.id IS NOT NULL
             AND COALESCE(approved_credit.approved_at, approved_credit.created_at) IS NOT NULL
             AND (COALESCE(approved_credit.approved_at, approved_credit.created_at) AT TIME ZONE 'Africa/Kampala')::date BETWEEN $1::date AND $2::date
             AND ($3::time IS NULL OR (COALESCE(approved_credit.approved_at, approved_credit.created_at) AT TIME ZONE 'Africa/Kampala')::time >= $3::time)
             AND ($4::time IS NULL OR (COALESCE(approved_credit.approved_at, approved_credit.created_at) AT TIME ZONE 'Africa/Kampala')::time <= $4::time))
           OR (approved_credit.id IS NULL
             AND (${recognizedItem} OR (o.public_order_ref IS NOT NULL AND o.payment_confirmed = true
               AND COALESCE(item->>'creditRequested', 'false') <> 'true'
               AND COALESCE(item->>'creditApproved', 'false') <> 'true'
               AND UPPER(COALESCE(item->>'payment_method', '')) NOT LIKE '%CREDIT%'))
             AND UPPER(COALESCE(item->>'payment_method', '')) NOT LIKE '%CREDIT%'
             AND COALESCE(o.business_date, (COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Kampala')::date) BETWEEN $1::date AND $2::date
             AND ($3::time IS NULL OR (COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Kampala')::time >= $3::time)
             AND ($4::time IS NULL OR (COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Kampala')::time <= $4::time))
         )
       ORDER BY o.id`,
      [startDate, endDate, startTime, endTime]
    ),
    pool.query(
      `SELECT selected_item.item->>'station' AS station, selected_item.item->>'category' AS category,
              COALESCE(vr.original_price,
                ${voidGrossSalesAmount} / GREATEST(COALESCE(NULLIF(selected_item.item->>'quantity', '')::numeric, 1), 1)
              ) * COALESCE(vr.original_quantity, 1) AS gross_amount,
              COALESCE(vr.original_price,
                ${voidGrossSalesAmount} / GREATEST(COALESCE(NULLIF(selected_item.item->>'quantity', '')::numeric, 1), 1)
              ) * COALESCE(vr.original_quantity, 1) AS amount
       FROM public.void_requests vr
       JOIN public.orders o ON o.id = vr.order_id
       CROSS JOIN LATERAL (
         SELECT order_items.item
         FROM jsonb_array_elements(COALESCE(o.items, '[]'::jsonb))
           WITH ORDINALITY AS order_items(item, item_index)
         WHERE order_items.item->>'voidRequestId' = vr.id::text
           OR EXISTS (
             SELECT 1
             FROM jsonb_array_elements(CASE
               WHEN jsonb_typeof(order_items.item->'unitStates') = 'array' THEN order_items.item->'unitStates'
               ELSE '[]'::jsonb
             END) AS unit_state(value)
             WHERE unit_state.value->>'voidRequestId' = vr.id::text
           )
           OR (
             LOWER(BTRIM(COALESCE(order_items.item->>'name', ''))) = LOWER(BTRIM(vr.item_name))
             OR LOWER(BTRIM(COALESCE(order_items.item->>'name', ''))) = LOWER(BTRIM(regexp_replace(vr.item_name, ' · Unit [0-9]+$', '')))
           )
         ORDER BY CASE
           WHEN order_items.item->>'voidRequestId' = vr.id::text THEN 0
           WHEN EXISTS (
             SELECT 1
             FROM jsonb_array_elements(CASE
               WHEN jsonb_typeof(order_items.item->'unitStates') = 'array' THEN order_items.item->'unitStates'
               ELSE '[]'::jsonb
             END) AS unit_state(value)
             WHERE unit_state.value->>'voidRequestId' = vr.id::text
           ) THEN 0
           ELSE 1
         END, order_items.item_index
         LIMIT 1
       ) voided_item
       CROSS JOIN LATERAL (SELECT voided_item.item AS item) selected_item
       WHERE UPPER(COALESCE(vr.status, '')) = 'APPROVED'
         AND UPPER(COALESCE(selected_item.item->>'station', '')) NOT LIKE '%SHISHA%'
         AND UPPER(COALESCE(selected_item.item->>'category', '')) NOT LIKE '%SHISHA%'
         AND LOWER(COALESCE(o.status, '')) NOT IN ('cancelled', 'voided')
         AND COALESCE(o.business_date, (COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Kampala')::date) BETWEEN $1::date AND $2::date
         AND ($3::time IS NULL OR (COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Kampala')::time >= $3::time)
         AND ($4::time IS NULL OR (COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Kampala')::time <= $4::time)`,
      [startDate, endDate, startTime, endTime]
    ),
    departmentOrderSalesSummary(DEPARTMENTS.kitchen, startDate, endDate),
    departmentOrderSalesSummary(DEPARTMENTS.bar, startDate, endDate),
    departmentOrderSalesSummary(DEPARTMENTS.barista, startDate, endDate),
    pool.query(
      `SELECT
         COALESCE(SUM(CASE WHEN gl.entry_date < $1::date
             OR (gl.entry_date = $1::date AND $3::time IS NOT NULL AND gl.business_time < $3::time)
           THEN gl.debit - gl.credit ELSE 0 END), 0) AS opening_inventory,
         COALESCE(SUM(CASE WHEN gl.entry_date < $2::date
             OR (gl.entry_date = $2::date AND ($4::time IS NULL OR gl.business_time <= $4::time))
           THEN gl.debit - gl.credit ELSE 0 END), 0) AS closing_inventory,
         COALESCE(SUM(CASE WHEN (
             gl.source_transaction LIKE 'OPENING-INVENTORY:%'
             OR ${openingInventoryCorrectionSql('gl')}
           )
             AND (gl.entry_date > $1::date
               OR (gl.entry_date = $1::date AND ($3::time IS NULL OR gl.business_time >= $3::time)))
             AND (gl.entry_date < $2::date
               OR (gl.entry_date = $2::date AND ($4::time IS NULL OR gl.business_time <= $4::time)))
           THEN gl.debit - gl.credit ELSE 0 END), 0) AS opening_inventory_additions,
         COUNT(*) AS inventory_ledger_entries
       FROM public.general_ledger gl
       JOIN public.journal_entries je ON je.id = gl.journal_entry_id
       WHERE gl.account_code = '1201'
         AND je.system_type = 'MAIN' AND je.status IN ('Posted', 'Reversed')
         AND (gl.entry_date < $2::date OR (gl.entry_date = $2::date AND ($4::time IS NULL OR gl.business_time <= $4::time)))`,
      [startDate, endDate, startTime, endTime]
    ),
    pool.query(
      `SELECT
         COALESCE(SUM(gl.debit - gl.credit), 0) AS amount,
         COALESCE(SUM(gl.debit - gl.credit) FILTER (
           WHERE (
             entry.source_transaction LIKE 'INV-EDIT-%'
             OR original.source_transaction LIKE 'INV-EDIT-%'
           )
             AND EXISTS (
               SELECT 1 FROM public.general_ledger adjustment_cogs
               WHERE adjustment_cogs.journal_entry_id = entry.id
                 AND adjustment_cogs.account_code = '5010'
             )
         ), 0) AS inventory_edit_adjustments
       FROM public.journal_entries entry
       LEFT JOIN public.journal_entries original ON original.id = entry.reversal_of
       JOIN public.general_ledger gl ON gl.journal_entry_id = entry.id
       WHERE entry.system_type = 'MAIN' AND entry.status IN ('Posted', 'Reversed')
         AND gl.account_code = '1201'
         AND NOT ${openingInventoryCorrectionSql('gl')}
         AND (
           entry.source_transaction ~ '^PUR-[0-9]+$'
           OR original.source_transaction ~ '^PUR-[0-9]+$'
           OR entry.source_transaction LIKE 'INV-EDIT-%'
           OR original.source_transaction LIKE 'INV-EDIT-%'
         )
         AND gl.entry_date BETWEEN $1::date AND $2::date
         AND ($3::time IS NULL OR gl.business_time >= $3::time)
         AND ($4::time IS NULL OR gl.business_time <= $4::time)`,
      [startDate, endDate, startTime, endTime]
    ),
  ]);

  const getSummary = (summary) => ({
    gross: Number(summary.total_sales || 0),
    net: Number(summary.payable_amount || 0),
    discountAmount: Number(summary.discount_amount || 0),
    complimentaryWaived: Number(summary.complimentary_waived_amount || 0),
    specialBillDiscounts: Number(summary.special_bill_discount_amount || 0),
  });
  const salesByCode = {
    '4001': getSummary(kitchenSales),
    '4002': getSummary(barSales),
    '4003': getSummary(baristaSales),
    '4005': { gross: 0, net: 0, discountAmount: 0, specialBillDiscounts: 0 },
  };
  let complimentaryWaived = salesByCode['4001'].complimentaryWaived
    + salesByCode['4002'].complimentaryWaived
    + salesByCode['4003'].complimentaryWaived;
  const otherSalesRows = salesResult.rows.filter((row) =>
    resolveIncomeStatementRevenueCode(row.station, row.category) === '4005'
  );
  for (const row of otherSalesRows) {
    salesByCode['4005'].gross += Number(row.gross_amount ?? row.amount ?? 0);
    salesByCode['4005'].net += Number(row.amount || 0);
    salesByCode['4005'].discountAmount += Number(row.menu_discount_amount || 0)
      + Number(row.special_discount_amount || 0);
    salesByCode['4005'].specialBillDiscounts += Number(row.special_discount_amount || 0);
    complimentaryWaived += Number(row.complimentary_waived_amount || 0);
  }
  const auditedSpecialDiscounts = getAuditedSpecialDiscountsByRevenueCode(specialDiscountAudit.rows);
  for (const code of ['4001', '4002', '4003', '4005']) {
    const itemSpecialDiscount = Number(salesByCode[code].specialBillDiscounts || 0);
    const auditedSpecialDiscount = Number(auditedSpecialDiscounts.discountsByCode[code] || 0);
    salesByCode[code].discountAmount += Math.max(0, auditedSpecialDiscount - itemSpecialDiscount);
    salesByCode[code].specialBillDiscounts = Math.max(itemSpecialDiscount, auditedSpecialDiscount);
    const grossRestoration = Number(auditedSpecialDiscounts.grossRestorationsByCode[code] || 0);
    salesByCode[code].gross += grossRestoration;
    salesByCode[code].net += grossRestoration;
  }
  const voidsByCode = {};
  for (const row of refundsResult.rows) {
    const code = resolveIncomeStatementRevenueCode(row.station, row.category);
    const current = voidsByCode[code] || { gross: 0, net: 0 };
    current.gross += Number(row.gross_amount || 0);
    current.net += Number(row.amount || 0);
    voidsByCode[code] = current;
  }
  const revenueAccountRows = new Map(
    accountResult.rows.filter((row) => row.category === 'Revenue').map((row) => [row.code, row])
  );
  const expenseAccounts = accountResult.rows.filter((row) => row.category === 'Expense');
  const cogsAccount = expenseAccounts.find((row) => row.code === '5010');
  const operatingAccounts = expenseAccounts.filter((row) => row.code !== '5010');
  const operatingExpenses = operatingAccounts.reduce(
    (sum, row) => sum + Number(row.debit_total || 0) - Number(row.credit_total || 0),
    0
  );
  const inventoryOpening = Number(inventoryBalances.rows[0]?.opening_inventory || 0);
  const openingInventoryAdditions = Number(inventoryBalances.rows[0]?.opening_inventory_additions || 0);
  const inventoryClosing = Number(inventoryBalances.rows[0]?.closing_inventory || 0);
  const purchases = Number(inventoryPurchases.rows[0]?.amount || 0);
  const inventoryEditAdjustments = Number(inventoryPurchases.rows[0]?.inventory_edit_adjustments || 0);
  const inventoryLedgerEntries = Number(inventoryBalances.rows[0]?.inventory_ledger_entries || 0);
  const cogsLedgerAmount = Number(cogsAccount?.debit_total || 0) - Number(cogsAccount?.credit_total || 0);
  const totals = calculateIncomeStatementTotals({
    salesByCode,
    voidsByCode,
    recordedDiscounts: Object.values(salesByCode)
      .reduce((sum, sales) => sum + Math.max(0, Number(sales.discountAmount || 0)), 0),
    complimentaryWaived,
    inventoryOpening,
    openingInventoryAdditions,
    inventoryPurchases: purchases,
    inventoryClosing,
    cogsLedgerAmount,
    inventoryEditAdjustments,
    operatingExpenses,
    inventoryDataAvailable: inventoryLedgerEntries > 0,
  });
  const menuDiscounts = Object.values(salesByCode)
    .reduce((sum, sales) => sum + Math.max(
      0,
      Number(sales.discountAmount || 0) - Number(sales.specialBillDiscounts || 0)
    ), 0);
  const specialBillDiscounts = Object.values(salesByCode)
    .reduce((sum, sales) => sum + Number(sales.specialBillDiscounts || 0), 0);
  const cogsReconciliationStatus = totals.profitCalculationStatus === 'INCOMPLETE_INVENTORY_COST_DATA'
    ? 'INVENTORY_COST_DATA_MISSING'
    : totals.profitCalculationStatus === 'REVIEW_REQUIRED'
      ? 'REVIEW_REQUIRED'
      : 'RECONCILED';
  const inventoryCostCoverageNote = totals.profitCalculationStatus === 'INCOMPLETE_INVENTORY_COST_DATA'
    ? `${inventoryLedgerEntries === 0
      ? 'No posted Inventory (account 1201) ledger entries were found through this period.'
      : 'Posted inventory records do not establish a COGS amount for the sales in this period.'} Gross profit and net profit are unavailable until costs are supported by inventory records.`
    : totals.profitCalculationStatus === 'REVIEW_REQUIRED'
      ? 'The inventory roll-forward does not reconcile to posted COGS or produces a negative COGS value. Review inventory adjustments and consumption before relying on profit.'
      : 'Inventory cost is valued from posted account 1201 entries.';

  return {
    startDate,
    endDate,
    generatedAt: new Date().toISOString(),
    ...totals,
    menuDiscounts,
    specialBillDiscounts,
    totalRefunds: totals.voidedSales,
    netSales: totals.netSales,
    totalRevenue: totals.netSales,
    revenue: [
      ['4001', 'Food Sales'],
      ['4002', 'Bar Sales'],
      ['4003', 'Barista Sales'],
      ['4005', 'Other Sales'],
    ].map(([code, defaultName]) => ({
      account_code: code,
      account_name: revenueAccountRows.get(code)?.name || defaultName,
      amount: totals.revenue[code] || 0,
    })),
    expenses: operatingAccounts.map((row) => ({
      account_code: row.code,
      account_name: row.name,
      amount: Number(row.debit_total || 0) - Number(row.credit_total || 0),
    })),
    inventoryRollForward: {
      openingInventory: inventoryOpening,
      openingInventoryAdditions,
      inventoryPurchases: purchases,
      closingInventory: inventoryClosing,
      postedLedgerEntriesThroughPeriod: inventoryLedgerEntries,
      formula: 'Opening Inventory + Opening Inventory Added During Period + Inventory Purchases - Closing Inventory',
    },
    inventoryCostCoverageNote,
    cogsReconciliationStatus,
  };
}

export async function getBalanceSheet(asOfDate, startTime = null, endTime = null) {
  const [year, month, day] = String(asOfDate).split('-').map(Number);
  const priorYear = year - 1;
  const priorMonthLastDay = new Date(Date.UTC(priorYear, month, 0)).getUTCDate();
  const priorAsOfDate = `${priorYear}-${String(month).padStart(2, '0')}-${String(Math.min(day, priorMonthLastDay)).padStart(2, '0')}`;
  const result = await pool.query(
    `SELECT
       coa.code,
       coa.name,
       coa.category,
       coa.account_type,
      COALESCE(SUM(CASE WHEN (gl.entry_date < $1 OR (gl.entry_date = $1 AND ($3::time IS NULL OR gl.business_time >= $3::time) AND ($4::time IS NULL OR gl.business_time <= $4::time))) AND gl.debit > 0 THEN gl.debit ELSE 0 END), 0) AS current_debit,
      COALESCE(SUM(CASE WHEN (gl.entry_date < $1 OR (gl.entry_date = $1 AND ($3::time IS NULL OR gl.business_time >= $3::time) AND ($4::time IS NULL OR gl.business_time <= $4::time))) AND gl.credit > 0 THEN gl.credit ELSE 0 END), 0) AS current_credit,
      COALESCE(SUM(CASE WHEN (gl.entry_date < $2 OR (gl.entry_date = $2 AND ($3::time IS NULL OR gl.business_time >= $3::time) AND ($4::time IS NULL OR gl.business_time <= $4::time))) AND gl.debit > 0 THEN gl.debit ELSE 0 END), 0) AS prior_debit,
      COALESCE(SUM(CASE WHEN (gl.entry_date < $2 OR (gl.entry_date = $2 AND ($3::time IS NULL OR gl.business_time >= $3::time) AND ($4::time IS NULL OR gl.business_time <= $4::time))) AND gl.credit > 0 THEN gl.credit ELSE 0 END), 0) AS prior_credit
     FROM public.chart_of_accounts coa
     LEFT JOIN public.general_ledger gl
       ON gl.account_code = coa.code AND gl.entry_date <= $1
         AND EXISTS (
           SELECT 1 FROM public.journal_entries je
           WHERE je.id = gl.journal_entry_id
             AND je.system_type = 'MAIN'
             AND je.status IN ('Posted', 'Reversed')
         )
     WHERE coa.category IN ('Asset', 'Liability', 'Equity', 'Revenue', 'Expense')
     GROUP BY coa.code, coa.name, coa.category, coa.account_type
     ORDER BY coa.code`,
    [asOfDate, priorAsOfDate, startTime, endTime]
  );

  const accountRows = result.rows.map((row) => {
    const currentDebit = Number(row.current_debit || 0);
    const currentCredit = Number(row.current_credit || 0);
    const priorDebit = Number(row.prior_debit || 0);
    const priorCredit = Number(row.prior_credit || 0);
    const isAsset = row.category === 'Asset';
    const normalizedType = String(row.account_type || '').toLowerCase();
    const isNonCurrent = normalizedType.includes('fixed') || normalizedType.includes('non-current') || normalizedType.includes('noncurrent') || normalizedType.includes('long-term') || normalizedType.includes('long term');
    return {
      account_code: row.code,
      account_name: row.name,
      group: isNonCurrent ? 'non_current' : 'current',
      balance: isAsset ? currentDebit - currentCredit : currentCredit - currentDebit,
      prior_balance: isAsset ? priorDebit - priorCredit : priorCredit - priorDebit,
    };
  });
  const accounts = Object.fromEntries(
    ['Asset', 'Liability', 'Equity'].map((category) => [
      category,
      accountRows.filter((account, index) => result.rows[index].category === category && (Math.abs(account.balance) > 0.005 || Math.abs(account.prior_balance) > 0.005)),
    ])
  );
  const profitAndLossRows = result.rows.filter((row) =>
    row.category === 'Revenue' || row.category === 'Expense'
  );
  const unclosedEarnings = (debitField, creditField) => profitAndLossRows.reduce((total, row) => {
    const debit = Number(row[debitField] || 0);
    const credit = Number(row[creditField] || 0);
    return total + credit - debit;
  }, 0);
  const currentUnclosedEarnings = unclosedEarnings('current_debit', 'current_credit');
  const priorUnclosedEarnings = unclosedEarnings('prior_debit', 'prior_credit');
  const equityAccounts = [...accounts.Equity];
  if (Math.abs(currentUnclosedEarnings) > 0.005 || Math.abs(priorUnclosedEarnings) > 0.005) {
    equityAccounts.push({
      account_code: 'UNCL',
      account_name: 'Unclosed net income',
      group: 'current',
      balance: currentUnclosedEarnings,
      prior_balance: priorUnclosedEarnings,
    });
  }
  const sumBalance = (rows, property) => rows.reduce((sum, account) => sum + account[property], 0);
  const currentAssets = accounts.Asset.filter((account) => account.group === 'current');
  const nonCurrentAssets = accounts.Asset.filter((account) => account.group === 'non_current');
  const currentLiabilities = accounts.Liability.filter((account) => account.group === 'current');
  const nonCurrentLiabilities = accounts.Liability.filter((account) => account.group === 'non_current');
  const assets = sumBalance(accounts.Asset, 'balance');
  const priorAssets = sumBalance(accounts.Asset, 'prior_balance');
  const liabilities = sumBalance(accounts.Liability, 'balance');
  const priorLiabilities = sumBalance(accounts.Liability, 'prior_balance');
  const equity = sumBalance(equityAccounts, 'balance');
  const priorEquity = sumBalance(equityAccounts, 'prior_balance');

  return {
    asOfDate,
    priorAsOfDate,
    assets: {
      current_accounts: currentAssets,
      non_current_accounts: nonCurrentAssets,
      total_current_assets: sumBalance(currentAssets, 'balance'),
      prior_year_total_current_assets: sumBalance(currentAssets, 'prior_balance'),
      total_non_current_assets: sumBalance(nonCurrentAssets, 'balance'),
      prior_year_total_non_current_assets: sumBalance(nonCurrentAssets, 'prior_balance'),
      total_assets: assets,
      prior_year_total_assets: priorAssets,
    },
    liabilities: {
      current_accounts: currentLiabilities,
      non_current_accounts: nonCurrentLiabilities,
      total_current_liabilities: sumBalance(currentLiabilities, 'balance'),
      prior_year_total_current_liabilities: sumBalance(currentLiabilities, 'prior_balance'),
      total_non_current_liabilities: sumBalance(nonCurrentLiabilities, 'balance'),
      prior_year_total_non_current_liabilities: sumBalance(nonCurrentLiabilities, 'prior_balance'),
      total_liabilities: liabilities,
      prior_year_total_liabilities: priorLiabilities,
    },
    equity: {
      accounts: equityAccounts,
      total_equity: equity,
      prior_year_total_equity: priorEquity,
    },
    total_liabilities_and_equity: liabilities + equity,
    prior_year_total_liabilities_and_equity: priorLiabilities + priorEquity,
    difference: assets - (liabilities + equity),
    prior_year_difference: priorAssets - (priorLiabilities + priorEquity),
  };
}

export function calculateCashFlowTotals({
  periodCashDebits = 0,
  periodCashCredits = 0,
  openingCashDebits = 0,
  openingCashCredits = 0,
}) {
  const cashIn = Number(periodCashDebits || 0);
  const cashOut = Number(periodCashCredits || 0);
  const openingCash = Number(openingCashDebits || 0) - Number(openingCashCredits || 0);
  const netChangeInCash = cashIn - cashOut;
  return {
    cashIn,
    cashOut,
    openingCash,
    netChangeInCash,
    closingCash: openingCash + netChangeInCash,
  };
}

export async function getCashFlowStatement(startDate, endDate, startTime = null, endTime = null) {
  const result = await pool.query(
    `SELECT
       SUM(CASE WHEN gl.account_code = '1001' AND gl.debit > 0 THEN gl.debit ELSE 0 END) AS period_cash_debits,
       SUM(CASE WHEN gl.account_code = '1001' AND gl.credit > 0 THEN gl.credit ELSE 0 END) AS period_cash_credits
     FROM public.general_ledger gl
     JOIN public.journal_entries je ON je.id = gl.journal_entry_id AND je.system_type = 'MAIN'
     WHERE gl.entry_date BETWEEN $1 AND $2
       AND gl.account_code <> '4004'
       AND je.status IN ('Posted', 'Reversed')
       AND ($3::time IS NULL OR gl.business_time >= $3::time)
       AND ($4::time IS NULL OR gl.business_time <= $4::time)`,
    [startDate, endDate, startTime, endTime]
  );

  const openingResult = await pool.query(
    `SELECT
       COALESCE(SUM(CASE WHEN gl.account_code = '1001' AND gl.debit > 0 THEN gl.debit ELSE 0 END), 0) AS opening_cash_debits,
       COALESCE(SUM(CASE WHEN gl.account_code = '1001' AND gl.credit > 0 THEN gl.credit ELSE 0 END), 0) AS opening_cash_credits
     FROM public.general_ledger gl
     JOIN public.journal_entries je ON je.id = gl.journal_entry_id AND je.system_type = 'MAIN'
     WHERE je.status IN ('Posted', 'Reversed')
       AND gl.account_code <> '4004'
       AND (
         gl.entry_date < $1
         OR (
           gl.entry_date = $1
           AND $2::time IS NOT NULL
           AND (gl.business_time < $2::time OR gl.business_time IS NULL)
         )
       )`,
    [startDate, startTime]
  );
  const totals = calculateCashFlowTotals({
    periodCashDebits: result.rows[0]?.period_cash_debits,
    periodCashCredits: result.rows[0]?.period_cash_credits,
    openingCashDebits: openingResult.rows[0]?.opening_cash_debits,
    openingCashCredits: openingResult.rows[0]?.opening_cash_credits,
  });

  return {
    startDate,
    endDate,
    operating_activities: {
      cash_received_from_customers: totals.cashIn,
      cash_paid_for_expenses: totals.cashOut,
    },
    investing_activities: { purchase_of_equipment: 0, other_investments: 0 },
    financing_activities: { owner_capital: 0, owner_withdrawals: 0, loans: 0 },
    net_change_in_cash: totals.netChangeInCash,
    opening_cash: totals.openingCash,
    closing_cash: totals.closingCash,
  };
}

export async function getJournalEntries({ startDate, endDate, startTime, endTime, accountCode, limit, offset = 0, search, entryType = 'all', sortBy = 'entry_date', sortOrder = 'desc' } = {}) {
  const entryTypeSql = accountingEntryTypeSql();
  let query = `SELECT je.*,
                      ${entryTypeSql} AS entry_type,
                      original.reference AS reversal_of_reference,
                      (SELECT reversal.reference FROM public.journal_entries reversal WHERE reversal.reversal_of = je.id LIMIT 1) AS reversed_by_reference,
                      COALESCE(json_agg(gl ORDER BY gl.id) FILTER (WHERE gl.id IS NOT NULL), '[]'::json) AS lines
               FROM public.journal_entries je
               LEFT JOIN public.journal_entries original ON original.id = je.reversal_of
               LEFT JOIN public.general_ledger gl ON gl.journal_entry_id = je.id`;
  const params = [];
  query += ` WHERE je.system_type = 'MAIN'`;

  if (startDate && endDate) {
    query += ` AND je.entry_date BETWEEN $1 AND $2
                 AND ($3::time IS NULL OR je.business_time >= $3::time)
                 AND ($4::time IS NULL OR je.business_time <= $4::time)`;
    params.push(startDate, endDate, startTime || null, endTime || null);
  }

  if (accountCode) {
    params.push(accountCode);
    query += ` AND EXISTS (
      SELECT 1
      FROM public.general_ledger search_gl
      WHERE search_gl.journal_entry_id = je.id
        AND search_gl.account_code = $${params.length}
    )`;
  }

  if (search) {
    params.push(toSearchPattern(search));
    query += ` AND (
      je.reference ILIKE $${params.length} ESCAPE '!'
      OR je.description ILIKE $${params.length} ESCAPE '!'
      OR je.source_transaction ILIKE $${params.length} ESCAPE '!'
      OR je.posted_by ILIKE $${params.length} ESCAPE '!'
      OR je.reversal_reason ILIKE $${params.length} ESCAPE '!'
      OR EXISTS (
        SELECT 1
        FROM public.general_ledger search_gl
        WHERE search_gl.journal_entry_id = je.id
          AND (
            search_gl.account_code ILIKE $${params.length} ESCAPE '!'
            OR search_gl.account_name ILIKE $${params.length} ESCAPE '!'
          )
      )
    )`;
  }

  if (entryType !== 'all') {
    params.push(entryType);
    query += ` AND (${entryTypeSql}) = $${params.length}`;
  }

  query += ` GROUP BY je.id, original.reference`;

  const sortColumns = { entry_date: 'je.entry_date', posted_at: 'je.posted_at', reference: 'je.reference' };
  const orderColumn = sortColumns[sortBy] || 'je.entry_date';
  const direction = sortOrder === 'asc' ? 'ASC' : 'DESC';

  if (limit) {
    query += ` ORDER BY ${orderColumn} ${direction}, je.id ${direction} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    params.push(limit, offset);
  } else {
    query += ` ORDER BY ${orderColumn} ${direction}, je.id ${direction}`;
  }

  const result = await pool.query(query, params);
  return result.rows;
}

export async function getGeneralLedger(startDate, endDate, startTime = null, endTime = null, options = {}) {
  const entryTypeSql = accountingEntryTypeSql();
  let query = `SELECT gl.*, je.reference AS journal_reference, ${entryTypeSql} AS entry_type
               FROM public.general_ledger gl
               JOIN public.journal_entries je ON je.id = gl.journal_entry_id
               WHERE je.system_type = 'MAIN' AND gl.account_code <> '4004'`;
  const params = [];

  if (startDate && endDate) {
    query += ` AND gl.entry_date BETWEEN $1 AND $2
           AND ($3::time IS NULL OR gl.business_time >= $3::time)
           AND ($4::time IS NULL OR gl.business_time <= $4::time)`;
    params.push(startDate, endDate, startTime, endTime);
  }

  if (options.search) {
    params.push(toSearchPattern(options.search));
    query += ` AND (gl.account_name ILIKE $${params.length} ESCAPE '!' OR gl.account_code ILIKE $${params.length} ESCAPE '!' OR gl.description ILIKE $${params.length} ESCAPE '!' OR gl.source_transaction ILIKE $${params.length} ESCAPE '!')`;
  }

  if (options.entryType && options.entryType !== 'all') {
    params.push(options.entryType);
    query += ` AND (${entryTypeSql}) = $${params.length}`;
  }

  const sortColumns = { entry_date: 'gl.entry_date', created_at: 'gl.created_at', account_code: 'gl.account_code', debit: 'gl.debit', credit: 'gl.credit' };
  const orderColumn = sortColumns[options.sortBy] || 'gl.entry_date';
  const direction = options.sortOrder === 'asc' ? 'ASC' : 'DESC';
  query += ` ORDER BY ${orderColumn} ${direction}, gl.id ${direction}`;
  if (options.limit) {
    query += ` LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    params.push(options.limit, options.offset || 0);
  }

  const result = await pool.query(query, params);
  return result.rows;
}

export async function getAuditTrail({ limit, offset = 0, search, startDate, endDate } = {}) {
  const auditEntries = `WITH audit_entries AS (
       SELECT entity_type, entity_id, action, actor, details, created_at
       FROM public.accounting_audit_log
       UNION ALL
       SELECT 'inventory_adjustment' AS entity_type,
              ia.id AS entity_id,
              LOWER(ia.adjustment_type) AS action,
              ia.created_by AS actor,
              jsonb_build_object(
                'item_id', ia.item_id,
                'item_name', ii.item_name,
                'adjustment_type', ia.adjustment_type,
                'quantity', ia.quantity,
                'reason', ia.reason,
                'business_date', ia.business_date,
                'location_id', ia.location_id
              ) AS details,
              ia.created_at
       FROM public.inventory_adjustments ia
       LEFT JOIN public.inventory_items ii ON ii.id = ia.item_id
       WHERE NOT EXISTS (
         SELECT 1
         FROM public.accounting_audit_log audit
         WHERE audit.entity_type = 'inventory_adjustment'
           AND audit.entity_id = ia.id
       )
     ),
     dated_audit_entries AS (
       SELECT audit_entries.*,
              CASE
                WHEN entity_type = 'journal_entry' THEN COALESCE(
                  (SELECT entry_date::date FROM public.journal_entries WHERE id = entity_id),
                  (created_at AT TIME ZONE 'Africa/Kampala')::date
                )
                WHEN details->>'business_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
                  THEN LEFT(details->>'business_date', 10)::date
                ELSE (created_at AT TIME ZONE 'Africa/Kampala')::date
              END AS audit_date
       FROM audit_entries
     )`;
  const conditions = [];
  const searchParams = [];
  if (search) {
    searchParams.push(toSearchPattern(search));
    conditions.push(`(entity_type ILIKE $${searchParams.length} ESCAPE '!' OR entity_id::text ILIKE $${searchParams.length} ESCAPE '!' OR action ILIKE $${searchParams.length} ESCAPE '!' OR actor ILIKE $${searchParams.length} ESCAPE '!' OR details::text ILIKE $${searchParams.length} ESCAPE '!')`);
  }
  if (startDate && endDate) {
    searchParams.push(startDate, endDate);
    conditions.push(`audit_date BETWEEN $${searchParams.length - 1}::date AND $${searchParams.length}::date`);
  }
  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const pageParams = [...searchParams];
  const queryLimit = limit || 100;
  pageParams.push(queryLimit, offset);
  const pageClause = `LIMIT $${pageParams.length - 1} OFFSET $${pageParams.length}`;

  const result = await pool.query(
    `${auditEntries}
     SELECT entity_type, entity_id, action, actor, details, created_at
     FROM dated_audit_entries ${whereClause}
     ORDER BY created_at DESC, entity_type ASC, entity_id DESC ${pageClause}`,
    pageParams
  );
  if (!limit) return result.rows;

  const countResult = await pool.query(
    `${auditEntries} SELECT COUNT(*) AS total_records FROM dated_audit_entries ${whereClause}`,
    searchParams
  );
  return { entries: result.rows, totalRecords: Number(countResult.rows[0]?.total_records || 0) };
}
