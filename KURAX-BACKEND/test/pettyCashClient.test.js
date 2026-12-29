import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPettyExpense,
  getAvailablePaymentBalances,
  getCounterCash,
  getPaymentChannelTransferAdjustments,
  getPaymentChannelTransfers,
  updatePettyExpense,
} from '../helpers/pettyCash.js';

function createTransactionClient(responses) {
  const queries = [];
  return {
    queries,
    async connect() {
      throw new Error('A transaction client must not connect itself again');
    },
    release() {},
    async query(sql) {
      queries.push(sql);
      const response = responses.shift();
      assert.ok(response, `Unexpected query: ${sql}`);
      return response;
    },
  };
}

test('createPettyExpense uses the provided transaction client without committing it', async () => {
  const client = createTransactionClient([
    { rows: [] },
    { rows: [{ total_cash: '100', day_closed: false }] },
    { rows: [{ total: '0' }] },
    { rows: [{ total: '15' }] },
    { rows: [{ id: 1, entry_date: '2026-03-01', amount: '10' }] },
  ]);

  const result = await createPettyExpense(client, {
    entry_date: '2026-03-01',
    amount: 10,
    category: 'General',
    description: 'Cash expense',
    logged_by: 'Cashier',
  });

  assert.equal(result.cashBefore, 85);
  assert.equal(result.cashAfter, 75);
  assert.equal(client.queries.some((sql) => /\b(BEGIN|COMMIT|ROLLBACK)\b/.test(sql)), false);
});

test('updatePettyExpense uses the provided transaction client without committing it', async () => {
  const client = createTransactionClient([
    { rows: [{ entry_date: '2026-03-01' }] },
    { rows: [] },
    { rows: [{ total_cash: '100', day_closed: false }] },
    { rows: [{ total: '20' }] },
    { rows: [{ total: '10' }] },
    { rows: [{ id: 1, amount: '30' }] },
  ]);

  const result = await updatePettyExpense(client, 1, {
    amount: 30,
    category: 'General',
    description: 'Updated cash expense',
    logged_by: 'Cashier',
  });

  assert.equal(result.cashBefore, 70);
  assert.equal(result.cashAfter, 40);
  assert.equal(client.queries.some((sql) => /\b(BEGIN|COMMIT|ROLLBACK)\b/.test(sql)), false);
});

test('getCounterCash subtracts cash-paid inventory receipts but not other payment methods or reversed receipts', async () => {
  const queries = [];
  const db = {
    async query(sql, values) {
      queries.push({ sql, values });
      if (queries.length === 1) {
        return { rows: [{ cash_sales: '100', petty_expenses: '10' }] };
      }
      if (queries.length === 2) return { rows: [{ total: '25' }] };
      return { rows: [{ balance: '0', entry_count: '0', daily_balance: '0', daily_entry_count: '0' }] };
    },
  };

  const result = await getCounterCash(db, '2026-03-01');

  assert.deepEqual(result, {
    cashSales: 100,
    pettyExpenses: 10,
    inventoryCashPurchases: 25,
    cashOnCounter: 65,
    cashOnCounterToday: 65,
    cashOpeningBalance: null,
    cashClosingBalance: null,
  });
  assert.deepEqual(queries[1].values, ['2026-03-01']);
  assert.match(queries[1].sql, /purchase_entry\.status = 'Posted'/);
  assert.match(queries[1].sql, /purchase_line\.account_code = '1001'/);
  assert.match(queries[1].sql, /pr\.purchase_type = 'INVENTORY'/);
  assert.deepEqual(queries[2].values, ['2026-03-01']);
  assert.match(queries[2].sql, /je\.status IN \('Posted', 'Reversed'\)/);
  assert.doesNotMatch(queries[2].sql, /je\.reversal_of IS NULL/);
  assert.match(queries[2].sql, /gl\.entry_date = \$1::date/);
});

test('getCounterCash uses active ledger balances and excludes reversed transaction pairs', async () => {
  const db = {
    async query(sql) {
      if (/daily_summary/.test(sql)) {
        return { rows: [{ cash_sales: '15000', petty_expenses: '0' }] };
      }
      if (/purchase_receipts/.test(sql)) return { rows: [{ total: '0' }] };
      return { rows: [{ opening_balance: '5000', balance: '10000', entry_count: '2', daily_balance: '5000', daily_entry_count: '2' }] };
    },
  };

  const result = await getCounterCash(db, '2026-12-22');

  assert.equal(result.cashOnCounter, 10000);
  assert.equal(result.cashOnCounterToday, 5000);
  assert.equal(result.cashOpeningBalance, 5000);
  assert.equal(result.cashClosingBalance, 10000);
});

test('getCounterCash does not fall back to gross sales when all ledger entries are reversed', async () => {
  const db = {
    async query(sql) {
      if (/daily_summary/.test(sql)) {
        return { rows: [{ cash_sales: '15000', petty_expenses: '0' }] };
      }
      if (/purchase_receipts/.test(sql)) return { rows: [{ total: '0' }] };
      return { rows: [{ opening_balance: '0', balance: '0', entry_count: '1', daily_balance: '0', daily_entry_count: '1' }] };
    },
  };

  const result = await getCounterCash(db, '2026-12-22');

  assert.equal(result.cashOnCounter, 0);
  assert.equal(result.cashOnCounterToday, 0);
  assert.equal(result.cashOpeningBalance, 0);
  assert.equal(result.cashClosingBalance, 0);
});

test('getCounterCash keeps prior-day cash as an opening balance, not new-day counter cash', async () => {
  const db = {
    async query(sql) {
      if (/daily_summary/.test(sql)) {
        return { rows: [{ cash_sales: '0', petty_expenses: '0' }] };
      }
      if (/purchase_receipts/.test(sql)) return { rows: [{ total: '0' }] };
      return { rows: [{ opening_balance: '5000', balance: '5000', entry_count: '1', daily_balance: '0', daily_entry_count: '0' }] };
    },
  };

  const result = await getCounterCash(db, '2026-12-23');

  assert.equal(result.cashOnCounter, 5000);
  assert.equal(result.cashOnCounterToday, 0);
  assert.equal(result.cashOpeningBalance, 5000);
  assert.equal(result.cashClosingBalance, 5000);
});

test('available payment balances use posted bank, MTN, and Airtel ledger activity through the requested date', async () => {
  const queries = [];
  const db = {
    async query(sql, values) {
      queries.push({ sql, values });
      return { rows: [{
        bank_card_opening: '100000',
        bank_card_closing: '125000',
        mtn_opening: '50000',
        mtn_closing: '75000',
        airtel_opening: '20000',
        airtel_closing: '25000',
      }] };
    },
  };

  const result = await getAvailablePaymentBalances(db, '2026-03-01');

  assert.deepEqual(result, {
    bankCardOpeningBalance: 100000,
    bankCardAvailableBalance: 125000,
    mtnOpeningBalance: 50000,
    mtnAvailableBalance: 75000,
    airtelOpeningBalance: 20000,
    airtelAvailableBalance: 25000,
  });
  assert.deepEqual(queries[0].values, ['2026-03-01']);
  assert.match(queries[0].sql, /SUM\(gl\.debit - gl\.credit\)/);
  assert.match(queries[0].sql, /je\.status IN \('Posted', 'Reversed'\)/);
  assert.doesNotMatch(queries[0].sql, /je\.reversal_of IS NULL/);
  assert.match(queries[0].sql, /je\.system_type = 'MAIN'/);
  assert.match(queries[0].sql, /gl\.account_code = '1002'/);
  assert.match(queries[0].sql, /gl\.entry_date <= \$1::date/);
});

test('payment channel transfers show source and destination accounts and exclude reversed entries', async () => {
  const queries = [];
  const db = {
    async query(sql, values) {
      queries.push({ sql, values });
      return {
        rows: [{
          journal_entry_id: '42',
          reference: 'TRA-123',
          entry_date: '2026-03-01',
          description: 'Transfer of cash',
          source_account_code: '1001',
          source_account_name: 'Counter Cash',
          destination_account_code: '1002',
          destination_account_name: 'Bank',
          amount: '5000',
        }],
      };
    },
  };

  const result = await getPaymentChannelTransfers(db, '2026-03-01');

  assert.deepEqual(result, [{
    id: 42,
    reference: 'TRA-123',
    date: '2026-03-01',
    description: 'Transfer of cash',
    source_account: 'Counter Cash',
    destination_account: 'Bank',
    source_channel: 'Cash',
    destination_channel: 'Card',
    amount: 5000,
  }]);
  assert.deepEqual(queries[0].values, ['2026-03-01']);
  assert.match(queries[0].sql, /je\.reference LIKE 'TRA-%'/);
  assert.match(queries[0].sql, /je\.status IN \('Posted', 'Reversed'\)/);
  assert.match(queries[0].sql, /je\.reversal_of IS NULL/);
  assert.match(queries[0].sql, /source_account\.code IN/);
  assert.match(queries[0].sql, /destination_account\.code IN/);
});

test('payment transfer adjustments move funds between channels without changing cash twice', () => {
  const adjustments = getPaymentChannelTransferAdjustments([
    { source_channel: 'Cash', destination_channel: 'Card', amount: 5000 },
    { source_channel: 'MTN', destination_channel: 'Airtel', amount: 1200 },
    { source_channel: 'Card', destination_channel: 'MTN', amount: 200 },
  ]);

  assert.deepEqual(adjustments, {
    card: 4800,
    mtn: -1000,
    airtel: 1200,
  });
});
