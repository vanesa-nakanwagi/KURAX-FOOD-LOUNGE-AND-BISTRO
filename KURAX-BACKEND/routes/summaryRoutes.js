import { randomBytes } from 'node:crypto';
import express      from 'express';
import pool         from '../db.js';
import logActivity  from '../utils/logsActivity.js';
import PDFDocument  from 'pdfkit';
import {
  createPettyExpense,
  getAvailablePaymentBalances,
  getCounterCash,
  updatePettyExpense,
} from '../helpers/pettyCash.js';
import {
  getDailyFinancials,
  getMonthlyFinancials,
} from '../helpers/monthlyFinancials.js';
import {
  createExpenseJournalEntry,
  createReceivableSettlementJournalEntry,
  getIncomeStatement,
  reverseJournalEntry,
} from '../helpers/accounting.js';
import { authorizationContext, buildCacheKey, getOrLoad, invalidateCacheGroups } from '../utils/cache.js';
import { enqueueCacheInvalidation } from '../helpers/cacheOutbox.js';
import requireCashier from '../middleware/cashierAuth.js';
import { isMomoTransactionIdLastFour } from '../helpers/cashierPayments.js';

const router = express.Router();

// ── Kampala date helper ───────────────────────────────────────────────────────
function kampalaDate(d = new Date()) {
  const kampala = new Date(d.toLocaleString('en-US', { timeZone: 'Africa/Nairobi' }));
  const year  = kampala.getFullYear();
  const month = String(kampala.getMonth() + 1).padStart(2, '0');
  const day   = String(kampala.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}


async function reversePettyCashJournalEntries(client, entryId, actor, actorStaffId, reversalDate, reason) {
  const result = await client.query(
    `SELECT id
     FROM public.journal_entries
     WHERE status = 'Posted'
       AND (
         source_transaction = $1
         OR (
           split_part(source_transaction, ':', 1) = 'cashier_petty_cash'
           AND split_part(source_transaction, ':', 2) = $2
         )
       )
     ORDER BY id DESC
     FOR UPDATE`,
    [`petty_cash:${entryId}`, String(entryId)]
  );

  const reversals = [];
  for (const journal of result.rows) {
    const reversed = await reverseJournalEntry({
      journalEntryId: journal.id,
      reversalDate,
      reason,
      actor,
      actorStaffId,
      queryable: client,
    });
    reversals.push(reversed.reversal);
  }
  return reversals;
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. TODAY'S SUMMARY
// ─────────────────────────────────────────────────────────────────────────────
router.get('/today', async (req, res) => {
  try {
    const today = req.businessDate || kampalaDate();

    let result = await pool.query(
      `SELECT * FROM daily_summary WHERE summary_date = $1`,
      [today]
    );

    let row = result.rows[0];

    if (!row) {
      const insertResult = await pool.query(
        `INSERT INTO daily_summary
           (summary_date, total_gross, total_cash, total_card,
            total_mtn, total_airtel, total_credit, total_mixed,
            total_settled_credits, order_count)
         VALUES ($1, 0, 0, 0, 0, 0, 0, 0, 0, 0)
         ON CONFLICT (summary_date) DO NOTHING
         RETURNING *`,
        [today]
      );
      row = insertResult.rows[0] || {};
    }

    const [paymentBalances, counterBalances, financials, incomeStatement] = await Promise.all([
      getAvailablePaymentBalances(pool, today),
      getCounterCash(pool, today),
      getDailyFinancials(pool, today),
      getIncomeStatement(today, today),
    ]);
    const settled = financials.creditSettlements;

    res.json({
      summary_date:   today,
      total_gross: financials.collectedSales,
      gross_sales: incomeStatement.grossSales,
      net_sales: financials.netSales,
      net_sales_before_complimentary: financials.grossSales - financials.totalDiscounts,
      net_sales_after_complimentary: financials.netSales,
      total_discounts: financials.totalDiscounts,
      complimentary_waived: financials.complimentaryWaived,
      total_voided_amount: incomeStatement.voidedSales,
      outstanding_sales_today: Math.max(0, financials.payableSales - financials.collectedSales),
      sales_receipts: financials.collectedSales,
      total_cash: financials.salesBreakdown.cash,
      total_card: financials.salesBreakdown.card,
      total_mtn: financials.salesBreakdown.mtn,
      total_airtel: financials.salesBreakdown.airtel,
      credit_settlements_breakdown: financials.settlementBreakdown,
      bank_card_available_balance: paymentBalances.bankCardAvailableBalance,
      bank_card_opening_balance: paymentBalances.bankCardOpeningBalance,
      bank_card_closing_balance: paymentBalances.bankCardAvailableBalance,
      mtn_available_balance: paymentBalances.mtnAvailableBalance,
      mtn_opening_balance: paymentBalances.mtnOpeningBalance,
      mtn_closing_balance: paymentBalances.mtnAvailableBalance,
      airtel_available_balance: paymentBalances.airtelAvailableBalance,
      airtel_opening_balance: paymentBalances.airtelOpeningBalance,
      airtel_closing_balance: paymentBalances.airtelAvailableBalance,
      cash_opening_balance: counterBalances.cashOpeningBalance,
      cash_closing_balance: counterBalances.cashClosingBalance,
      total_credit:   Number(row.total_credit  || 0),
      total_mixed:    Number(row.total_mixed   || 0),
      order_count: financials.orderCount,
      total_settled_credits:          settled,
      credit_settlements_today:       settled,
      pending_credit_requests_amount: Number(row.total_credit || 0),
    });
  } catch (err) {
    console.error('Today summary error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. PENDING CREDITS TOTAL
// ─────────────────────────────────────────────────────────────────────────────
router.get('/pending-credits-total', async (req, res) => {
  try {
    const today = req.businessDate || kampalaDate();

    const result = await pool.query(`
      SELECT
        COALESCE(SUM(total), 0) AS total_pending,
        COUNT(*)                AS pending_count
      FROM orders
      WHERE UPPER(payment_method) = 'CREDIT'
        AND LOWER(status) NOT IN ('paid', 'closed')
        AND COALESCE(business_date, DATE(COALESCE(timestamp, created_at) AT TIME ZONE 'Africa/Nairobi')) = $1
    `, [today]);

    res.json({
      total_pending: Number(result.rows[0].total_pending),
      pending_count: Number(result.rows[0].pending_count),
      message: 'Credit requests pending approval (NOT included in gross revenue)',
    });
  } catch (err) {
    console.error('Pending credits error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. RANGE
// ─────────────────────────────────────────────────────────────────────────────
router.get('/range', async (req, res) => {
  const { from, to } = req.query;
  if (!from || !to) return res.status(400).json({ error: 'Dates required' });
  try {
    const result = await pool.query(
      `SELECT * FROM daily_summary
       WHERE summary_date BETWEEN $1 AND $2
       ORDER BY summary_date DESC`,
      [from, to]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. PETTY CASH
// ─────────────────────────────────────────────────────────────────────────────
router.get('/petty-cash', requireCashier, async (req, res) => {
  const date = req.query.date || req.businessDate || kampalaDate();
  try {
    res.set('Cache-Control', 'no-store');
    const result = await pool.query(
      `SELECT * FROM petty_cash WHERE entry_date = $1 AND direction = 'OUT' ORDER BY created_at DESC`,
      [date]
    );
    const total_out = result.rows.reduce((sum, row) => sum + Number(row.amount), 0);
    const [counterBalances, paymentBalances] = await Promise.all([
      getCounterCash(pool, date),
      getAvailablePaymentBalances(pool, date),
    ]);
    res.json({
      date,
      total_out,
      cash_on_counter: counterBalances.cashClosingBalance,
      cash_on_counter_today: counterBalances.cashOnCounterToday,
      cash_opening_balance: counterBalances.cashOpeningBalance,
      cash_closing_balance: counterBalances.cashClosingBalance,
      bank_card_opening_balance: paymentBalances.bankCardOpeningBalance,
      bank_card_closing_balance: paymentBalances.bankCardAvailableBalance,
      mtn_opening_balance: paymentBalances.mtnOpeningBalance,
      bank_card_available_balance: paymentBalances.bankCardAvailableBalance,
      mtn_closing_balance: paymentBalances.mtnAvailableBalance,
      mtn_available_balance: paymentBalances.mtnAvailableBalance,
      airtel_opening_balance: paymentBalances.airtelOpeningBalance,
      airtel_closing_balance: paymentBalances.airtelAvailableBalance,
      airtel_available_balance: paymentBalances.airtelAvailableBalance,
      entries: result.rows,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/petty-cash/range', async (req, res) => {
  const { from, to } = req.query;
  if (!from || !to) return res.status(400).json({ error: 'from and to dates are required' });
  try {
    const result = await pool.query(
      `SELECT * FROM petty_cash
       WHERE entry_date BETWEEN $1 AND $2 AND direction = 'OUT'
       ORDER BY created_at DESC`,
      [from, to]
    );
    const total_out = result.rows.reduce((sum, row) => sum + Number(row.amount), 0);
    res.json({ from, to, total_out, entries: result.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/petty-cash', requireCashier, async (req, res) => {
  const { amount, direction, description, entry_date, category } = req.body;
  const expenseAmount = Number(amount);
  if (!Number.isFinite(expenseAmount) || expenseAmount <= 0 || !description?.trim()) {
    return res.status(400).json({ error: 'A positive amount and description are required' });
  }
  if (direction && direction !== 'OUT') {
    return res.status(400).json({ error: 'Petty cash entries must be expenses' });
  }
  try {
    const client = await pool.connect();
    let saved;
    try {
      await client.query('BEGIN');
      saved = await createPettyExpense(client, {
      entry_date: req.businessDate || entry_date || kampalaDate(),
      amount: expenseAmount,
      category: category || 'General',
      description: description.trim(),
      logged_by: req.cashier.name,
      logged_by_staff_id: req.cashier.id,
      });
      await createExpenseJournalEntry({
        amount: expenseAmount,
        category: 'Sundry',
        description: `${saved.entry.category}: ${saved.entry.description}`,
        paymentAccountCode: '1001',
        sourceTransaction: `cashier_petty_cash:${saved.entry.id}`,
        postedBy: req.cashier.name,
        postedByStaffId: req.cashier.id,
        entryDate: saved.entry.entry_date,
        queryable: client,
      });
      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['petty-cash', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary'],
        payload: { source: 'cashier-petty-cash-create', entryId: saved.entry.id },
        eventKey: `cashier-petty-cash-create:${saved.entry.id}`,
      });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    await logActivity(pool, {
      type: 'PETTY',
      actor: req.cashier.name,
      role: 'CASHIER',
      message: `Petty expense: UGX ${expenseAmount.toLocaleString()} (${description.trim()})`,
      meta: { petty_cash_id: saved.entry.id, staff_id: req.cashier.id },
    });

    res.status(201).json({ ...saved.entry, cash_before: saved.cashBefore, cash_after: saved.cashAfter });
  } catch (err) {
    res.status(err.statusCode || err.status || 500).json({ error: err.message });
  }
});

router.delete('/petty-cash/:id', requireCashier, async (req, res) => {
  try {
    const client = await pool.connect();
    let result;
    try {
      await client.query('BEGIN');
      const existing = await client.query(
        `SELECT id, entry_date
         FROM petty_cash
         WHERE id = $1 AND direction = 'OUT'
         FOR UPDATE`,
        [req.params.id]
      );
      if (!existing.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Petty cash entry not found' });
      }
      await reversePettyCashJournalEntries(
        client,
        req.params.id,
        req.cashier.name,
        req.cashier.id,
        req.businessDate || existing.rows[0].entry_date || kampalaDate(),
        'Cashier petty cash entry deleted.'
      );
      result = await client.query(
      `DELETE FROM petty_cash WHERE id = $1 AND direction = 'OUT' RETURNING *`,
      [req.params.id]
      );
      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['petty-cash', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary'],
        payload: { source: 'cashier-petty-cash-delete', entryId: req.params.id },
        eventKey: `cashier-petty-cash-delete:${req.params.id}`,
      });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    await logActivity(pool, {
      type: 'PETTY',
      actor: req.cashier.name,
      role: 'CASHIER',
      message: `Petty expense deleted: UGX ${Number(result.rows[0].amount).toLocaleString()}`,
      meta: { petty_cash_id: req.params.id, staff_id: req.cashier.id },
    });
    res.json({ success: true, entry: result.rows[0] });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.put('/petty-cash/:id', requireCashier, async (req, res) => {
  const { id } = req.params;
  const { amount, direction, category, description } = req.body;
  const expenseAmount = Number(amount);
  if (!Number.isFinite(expenseAmount) || expenseAmount <= 0 || !description?.trim()) {
    return res.status(400).json({ error: 'A positive amount and description are required' });
  }
  if (direction && direction !== 'OUT') {
    return res.status(400).json({ error: 'Petty cash entries must be expenses' });
  }
  try {
    const client = await pool.connect();
    let saved;
    try {
      await client.query('BEGIN');
      saved = await updatePettyExpense(client, id, {
      amount: expenseAmount,
      category: category || 'General',
      description: description.trim(),
      logged_by: req.cashier.name,
      });
      await reversePettyCashJournalEntries(
        client,
        id,
        req.cashier.name,
        req.cashier.id,
        req.businessDate || kampalaDate(),
        'Cashier petty cash entry updated; replacing the prior posting.'
      );
      const journal = await createExpenseJournalEntry({
        amount: expenseAmount,
        category: 'Sundry',
        description: `${saved.entry.category}: ${saved.entry.description}`,
        paymentAccountCode: '1001',
        sourceTransaction: `cashier_petty_cash:${id}:revision:${Date.now()}:${randomBytes(3).toString('hex')}`,
        postedBy: req.cashier.name,
        postedByStaffId: req.cashier.id,
        entryDate: saved.entry.entry_date,
        queryable: client,
      });
      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['petty-cash', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary'],
        payload: { source: 'cashier-petty-cash-update', entryId: id, journalId: journal.id },
        eventKey: `cashier-petty-cash-update:${id}:${journal.id}`,
      });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    await logActivity(pool, {
      type: 'PETTY',
      actor: req.cashier.name,
      role: 'CASHIER',
      message: `Petty expense updated: UGX ${expenseAmount.toLocaleString()} (${description.trim()})`,
      meta: { petty_cash_id: id, staff_id: req.cashier.id },
    });
    res.json({ ...saved.entry, cash_before: saved.cashBefore, cash_after: saved.cashAfter });
  } catch (err) {
    console.error('Petty cash update error:', err.message);
    res.status(err.statusCode || err.status || 500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. MONTHLY FIXED EXPENSES
// ─────────────────────────────────────────────────────────────────────────────
router.get('/monthly-expenses', async (req, res) => {
  const month = req.query.month || (req.businessDate || kampalaDate()).substring(0, 7);
  try {
    const result = await pool.query(
      `SELECT * FROM monthly_expenses WHERE month = $1 ORDER BY category ASC`,
      [month]
    );
    res.json({ month, total: result.rows.reduce((s, r) => s + Number(r.amount), 0), fixed_items: result.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/monthly-expenses', async (req, res) => {
  const { month, category, amount, description, entered_by } = req.body;
  const paymentMethod = String(req.body.payment_method || 'Cash').trim();
  const paymentAccounts = {
    Cash: '1001',
    'Momo-MTN': '1006',
    'Momo-Airtel': '1007',
    Card: '1002',
  };
  if (!Object.hasOwn(paymentAccounts, paymentMethod)) {
    return res.status(400).json({ error: 'Choose a valid payment source.' });
  }
  try {
    const client = await pool.connect();
    const numericAmount = Number(amount);
    let result;
    let journal;
    try {
      await client.query('BEGIN');
      result = await client.query(
      `INSERT INTO monthly_expenses (month, category, amount, description, entered_by, payment_method, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (month, category)
       DO UPDATE SET amount = $3, description = $4, entered_by = $5, payment_method = $6, updated_at = NOW()
       RETURNING *`,
      [month, category, numericAmount, description, entered_by, paymentMethod]
      );
      journal = await createExpenseJournalEntry({
      amount: numericAmount,
      category: category || 'General',
      description: description || `Expense - ${category || 'General'}`,
      paymentAccountCode: paymentAccounts[paymentMethod],
      sourceTransaction: `monthly_expense:${month}`,
      postedBy: entered_by || 'Accountant',
      entryDate: month ? `${month}-01` : req.businessDate || kampalaDate(),
      queryable: client,
      });
      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['monthly-profit', 'accounting-reports', 'historical-summary', 'daily-summary', 'accountant-today'],
        payload: { source: 'monthly-expense', expenseId: result.rows[0].id },
        eventKey: `monthly-expense:${month}:${category}`,
      });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    res.status(201).json({ ...result.rows[0], journal_entry: journal.reference });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/monthly-expenses/:id', async (req, res) => {
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM monthly_expenses WHERE id = $1`, [req.params.id]);
      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['monthly-profit', 'accounting-reports', 'historical-summary', 'daily-summary', 'accountant-today'],
        payload: { source: 'monthly-expense-delete', expenseId: req.params.id },
        eventKey: `monthly-expense-delete:${req.params.id}`,
      });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. SETTLE CREDIT
// ─────────────────────────────────────────────────────────────────────────────
router.patch('/credits/:id/settle', requireCashier, async (req, res) => {
  const { id } = req.params;
  const { amount_paid, method, transaction_id, settlement_status = 'Pending' } = req.body;
  const transactionId = String(transaction_id || '').trim();
  const settledBy = req.cashier.name;

  if (String(method || '').startsWith('Momo-') && !isMomoTransactionIdLastFour(transactionId)) {
    return res.status(400).json({ error: 'Enter the last 4 digits of the mobile money transaction ID.' });
  }
  const paidAmt = Number(amount_paid);
  if (!Number.isFinite(paidAmt) || paidAmt <= 0) {
    return res.status(400).json({ error: 'Valid amount_paid is required' });
  }
  if (!method) {
    return res.status(400).json({ error: 'Payment method is required' });
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const creditRes = await client.query(
      `SELECT * FROM credits WHERE id = $1 FOR UPDATE`,
      [id]
    );
    if (!creditRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Credit not found' });
    }

    const credit           = creditRes.rows[0];
    const currentAmountPaid = Number(credit.amount_paid || 0);
    const totalAmount       = Number(credit.amount      || 0);
    if (!['Approved', 'PartiallySettled'].includes(credit.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Cannot settle a credit with status: ${credit.status}` });
    }
    if (paidAmt > totalAmount - currentAmountPaid) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Settlement amount exceeds the outstanding credit balance' });
    }
    const newAmountPaid     = currentAmountPaid + paidAmt;
    const remainingBalance  = totalAmount - newAmountPaid;

    let newStatus = credit.status;
    if (remainingBalance <= 0) {
      newStatus = 'FullySettled';
    } else if (newAmountPaid > 0) {
      newStatus = 'PartiallySettled';
    }

    await client.query(
      `UPDATE credits
       SET amount_paid   = $1,
           balance       = $2,
           status        = $3,
           settle_method = $4,
           settle_txn    = $5,
           settled_by    = $6,
           paid_at       = CASE
                             WHEN $3 IN ('FullySettled','PartiallySettled')
                             THEN COALESCE(paid_at, NOW())
                             ELSE paid_at
                           END,
           updated_at    = NOW()
       WHERE id = $7`,
      [newAmountPaid, remainingBalance, newStatus, method, transactionId || null, settledBy, id]
    );

    const settlementRes = await client.query(
      `INSERT INTO credit_settlements (credit_id, amount_paid, method, transaction_id, settled_by, settled_by_staff_id, business_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [id, paidAmt, method, transactionId || null, settledBy, req.cashier.id, req.businessDate || kampalaDate()]
    );

    await createReceivableSettlementJournalEntry({
      amount: paidAmt,
      paymentMethod: method,
      settlementStatus: settlement_status,
      sourceTransaction: `credit_settlement:${settlementRes.rows[0].id}`,
      postedBy: settledBy,
      postedByStaffId: req.cashier.id,
      entryDate: req.businessDate || kampalaDate(),
      queryable: client,
    });

    const today = req.businessDate || kampalaDate();
    await client.query(`
      INSERT INTO daily_summary
        (summary_date, total_settled_credits, updated_at)
      VALUES ($1, $2, NOW())
      ON CONFLICT (summary_date) DO UPDATE SET
        total_settled_credits = daily_summary.total_settled_credits + $2,
        updated_at = NOW()
    `, [today, paidAmt]);

    await enqueueCacheInvalidation({
      queryable: client,
      groups: ['daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary', 'credits', 'cashier-queue'],
      payload: { source: 'credit-settlement', creditId: id, businessDate: today },
      eventKey: `credit-settlement:${settlementRes.rows[0].id}`,
    });
    await client.query('COMMIT');
    await invalidateCacheGroups([
      'daily-summary',
      'accountant-today',
      'monthly-profit',
      'accounting-reports',
      'historical-summary',
      'credits',
      'cashier-queue',
    ]);

    await logActivity(pool, {
      type:    'CREDIT_SETTLEMENT',
      actor:   settledBy,
      role:    'CASHIER',
      message: `Credit settlement: UGX ${Number(amount_paid).toLocaleString()} via ${method} for ${credit.client_name}`,
    });

    res.json({
      success: true,
      credit: {
        id:          credit.id,
        amount:      totalAmount,
        amount_paid: newAmountPaid,
        balance:     remainingBalance,
        status:      newStatus,
      },
      message: remainingBalance <= 0
        ? 'Credit fully settled!'
        : `Payment recorded. Remaining balance: UGX ${remainingBalance.toLocaleString()}`,
    });

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Credit settlement error:', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. MONTHLY PROFIT (FIXED – case‑insensitive, no aggressive exclusion)
// ─────────────────────────────────────────────────────────────────────────────
router.get('/monthly-profit', async (req, res) => {
  const month = req.query.month || (req.businessDate || kampalaDate()).substring(0, 7);
  console.log(`🔵 Monthly profit requested for: ${month}`);

  try {
    const key = buildCacheKey({
      resource: 'summaries-monthly-profit-v2',
      businessDate: req.businessDate || kampalaDate(),
      authorization: authorizationContext(req),
      filters: { month },
    });
    const response = await getOrLoad({
      key,
      ttlSeconds: 300,
      groups: ['monthly-profit', 'daily-summary', 'accounting-reports'],
      load: async () => {
        const [financials, targetResult] = await Promise.all([
          getMonthlyFinancials(pool, month),
          pool.query(
            `SELECT revenue_goal FROM business_targets WHERE month_key = $1`,
            [month]
          ),
        ]);
        const target = Number(targetResult.rows[0]?.revenue_goal) || 7000000;
        const percentage = target > 0
          ? Math.min(Number(((financials.grossSales / target) * 100).toFixed(2)), 100)
          : 0;
        const remaining = Math.max(target - financials.grossSales, 0);
        const marginPct = financials.totalCollected > 0
          ? ((financials.currentCash / financials.totalCollected) * 100).toFixed(1)
          : '0';
        return {
          month,
          target,
          percentage,
          remaining,
          ...financials,
          sales: {
            from_paid_orders:          financials.grossSales,
            from_credit_settlements:   financials.creditSettlements,
            total_gross:               financials.grossSales,
            total_collected:           financials.totalCollected,
            cash:                      financials.salesBreakdown.cash,
            card:                      financials.salesBreakdown.card,
            mobile_money:              financials.salesBreakdown.mtn + financials.salesBreakdown.airtel,
            order_count:               financials.orderCount,
            settlement_count:          financials.settlementCount,
          },
          costs: {
            petty_out:   financials.pettyOut,
            fixed_total: financials.fixedTotal,
            fixed_items: financials.fixedItems,
            total:       financials.expenses,
          },
          net_profit:  financials.currentCash,
          margin_pct:  marginPct,
        };
      },
    });
    res.json(response);
  } catch (err) {
    console.error('Monthly profit error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. STAFF MONTHLY INCOME
// ─────────────────────────────────────────────────────────────────────────────
router.get('/staff-monthly-income', async (req, res) => {
  const { staffId, staffName, month } = req.query;

  if (!staffId && !staffName) {
    return res.status(400).json({ error: 'Either staffId or staffName is required' });
  }

  const targetMonth = month || (req.businessDate || kampalaDate()).substring(0, 7);

  try {
    let queueTotal = 0, creditTotal = 0;
    let queueBreakdown  = { cash: 0, card: 0, mtn: 0, airtel: 0, transaction_count: 0 };
    let creditBreakdown = { cash: 0, card: 0, mtn: 0, airtel: 0, settlement_count: 0 };
    let staffDetails = null;

    if (staffId) {
      const staffInfo = await pool.query(
        `SELECT name, role, daily_order_target, monthly_income_target FROM staff WHERE id = $1`,
        [staffId]
      );
      if (staffInfo.rows.length) staffDetails = staffInfo.rows[0];
      const staffMemberName = staffDetails?.name || '';

      const queuePayments = await pool.query(`
        SELECT
          COALESCE(SUM(cq.amount), 0) AS total,
          COUNT(*) AS transaction_count,
          COALESCE(SUM(CASE WHEN LOWER(COALESCE(cq.method, '')) = 'cash' THEN cq.amount ELSE 0 END), 0) AS cash_amount,
          COALESCE(SUM(CASE WHEN LOWER(COALESCE(cq.method, '')) IN ('card', 'visa', 'pos') THEN cq.amount ELSE 0 END), 0) AS card_amount,
          COALESCE(SUM(CASE WHEN LOWER(COALESCE(cq.method, '')) IN ('mtn', 'momo-mtn', 'momo') THEN cq.amount ELSE 0 END), 0) AS mtn_amount,
          COALESCE(SUM(CASE WHEN LOWER(COALESCE(cq.method, '')) IN ('airtel', 'momo-airtel') THEN cq.amount ELSE 0 END), 0) AS airtel_amount
        FROM cashier_queue cq
        WHERE cq.status = 'Confirmed'
          AND (
            cq.staff_id = $1
            OR (
              $3 <> ''
              AND UPPER(TRIM(COALESCE(cq.requested_by, ''))) = UPPER(TRIM($3))
            )
          )
          AND TO_CHAR(COALESCE(cq.business_date, (COALESCE(cq.confirmed_at, cq.created_at) AT TIME ZONE 'Africa/Nairobi')::date)::timestamp, 'YYYY-MM') = $2
      `, [staffId, targetMonth, staffMemberName]);

      const partialCreditPayments = await pool.query(`
        SELECT
          COALESCE(SUM((tender.value->>'amount')::numeric), 0) AS total,
          COUNT(DISTINCT cq.id) AS transaction_count,
          COALESCE(SUM((tender.value->>'amount')::numeric) FILTER (
            WHERE LOWER(TRIM(COALESCE(tender.value->>'method', ''))) = 'cash'
          ), 0) AS cash_amount,
          COALESCE(SUM((tender.value->>'amount')::numeric) FILTER (
            WHERE LOWER(TRIM(COALESCE(tender.value->>'method', ''))) IN ('card', 'visa', 'pos')
          ), 0) AS card_amount,
          COALESCE(SUM((tender.value->>'amount')::numeric) FILTER (
            WHERE LOWER(TRIM(COALESCE(tender.value->>'method', ''))) IN ('mtn', 'momo-mtn', 'momo')
          ), 0) AS mtn_amount,
          COALESCE(SUM((tender.value->>'amount')::numeric) FILTER (
            WHERE LOWER(TRIM(COALESCE(tender.value->>'method', ''))) IN ('airtel', 'momo-airtel')
          ), 0) AS airtel_amount
        FROM cashier_queue cq
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE
            WHEN jsonb_typeof(cq.payment_details) = 'array' THEN cq.payment_details
            ELSE '[]'::jsonb
          END
        ) AS tender(value)
        WHERE cq.method = 'Credit'
          AND cq.status IN ('PendingManagerApproval', 'Approved', 'Rejected')
          AND LOWER(TRIM(COALESCE(tender.value->>'method', ''))) <> 'credit'
          AND (
            cq.staff_id = $1
            OR (
              $3 <> ''
              AND UPPER(TRIM(COALESCE(cq.requested_by, ''))) = UPPER(TRIM($3))
            )
          )
          AND TO_CHAR(COALESCE(cq.business_date, (COALESCE(cq.confirmed_at, cq.created_at) AT TIME ZONE 'Africa/Nairobi')::date)::timestamp, 'YYYY-MM') = $2
      `, [staffId, targetMonth, staffMemberName]);

      queueTotal = Number(queuePayments.rows[0].total)
        + Number(partialCreditPayments.rows[0].total);
      queueBreakdown = {
        cash: Number(queuePayments.rows[0].cash_amount)
          + Number(partialCreditPayments.rows[0].cash_amount),
        card: Number(queuePayments.rows[0].card_amount)
          + Number(partialCreditPayments.rows[0].card_amount),
        mtn: Number(queuePayments.rows[0].mtn_amount)
          + Number(partialCreditPayments.rows[0].mtn_amount),
        airtel: Number(queuePayments.rows[0].airtel_amount)
          + Number(partialCreditPayments.rows[0].airtel_amount),
        transaction_count: Number(queuePayments.rows[0].transaction_count)
          + Number(partialCreditPayments.rows[0].transaction_count),
      };

      const creditSettlements = await pool.query(`
        SELECT
          COALESCE(SUM(cs.amount_paid), 0) AS total,
          COUNT(cs.id) AS settlement_count,
          COALESCE(SUM(CASE WHEN LOWER(cs.method) = 'cash' THEN cs.amount_paid ELSE 0 END), 0) AS cash_amount,
          COALESCE(SUM(CASE WHEN LOWER(cs.method) IN ('card', 'visa', 'pos') THEN cs.amount_paid ELSE 0 END), 0) AS card_amount,
          COALESCE(SUM(CASE WHEN LOWER(cs.method) IN ('mtn', 'momo', 'momo-mtn') THEN cs.amount_paid ELSE 0 END), 0) AS mtn_amount,
          COALESCE(SUM(CASE WHEN LOWER(cs.method) IN ('airtel', 'momo-airtel') THEN cs.amount_paid ELSE 0 END), 0) AS airtel_amount
        FROM credit_settlements cs
        JOIN credits c ON c.id = cs.credit_id
        LEFT JOIN cashier_queue cq ON cq.id = c.cashier_queue_id
        WHERE (
          (
            c.cashier_queue_id IS NOT NULL
            AND (
              cq.staff_id = $3
              OR (
                $4 <> ''
                AND UPPER(TRIM(COALESCE(cq.requested_by, ''))) = UPPER(TRIM($4))
              )
            )
          )
          OR (
            c.cashier_queue_id IS NULL
            AND UPPER(TRIM(COALESCE(c.waiter_name, c.requested_by, ''))) = UPPER(TRIM($1))
          )
        )
          AND TO_CHAR(COALESCE(cs.business_date, (cs.created_at AT TIME ZONE 'Africa/Nairobi')::date)::timestamp, 'YYYY-MM') = $2
      `, [staffMemberName, targetMonth, staffId, staffMemberName]);

      creditTotal     = Number(creditSettlements.rows[0].total);
      creditBreakdown = {
        cash:             Number(creditSettlements.rows[0].cash_amount),
        card:             Number(creditSettlements.rows[0].card_amount),
        mtn:              Number(creditSettlements.rows[0].mtn_amount),
        airtel:           Number(creditSettlements.rows[0].airtel_amount),
        settlement_count: Number(creditSettlements.rows[0].settlement_count),
      };

    } else if (staffName) {
      const queuePayments = await pool.query(`
        SELECT
          COALESCE(SUM(cq.amount), 0) AS total,
          COUNT(*) AS transaction_count,
          COALESCE(SUM(CASE WHEN LOWER(COALESCE(cq.method, '')) = 'cash' THEN cq.amount ELSE 0 END), 0) AS cash_amount,
          COALESCE(SUM(CASE WHEN LOWER(COALESCE(cq.method, '')) IN ('card', 'visa', 'pos') THEN cq.amount ELSE 0 END), 0) AS card_amount,
          COALESCE(SUM(CASE WHEN LOWER(COALESCE(cq.method, '')) IN ('mtn', 'momo-mtn', 'momo') THEN cq.amount ELSE 0 END), 0) AS mtn_amount,
          COALESCE(SUM(CASE WHEN LOWER(COALESCE(cq.method, '')) IN ('airtel', 'momo-airtel') THEN cq.amount ELSE 0 END), 0) AS airtel_amount
        FROM cashier_queue cq
        LEFT JOIN staff s ON s.id = cq.staff_id
        WHERE cq.status = 'Confirmed'
          AND (
            UPPER(COALESCE(s.name, '')) = UPPER($1)
            OR UPPER(COALESCE(cq.requested_by, '')) = UPPER($1)
          )
          AND TO_CHAR(COALESCE(cq.business_date, (COALESCE(cq.confirmed_at, cq.created_at) AT TIME ZONE 'Africa/Nairobi')::date)::timestamp, 'YYYY-MM') = $2
      `, [staffName, targetMonth]);

      queueTotal     = Number(queuePayments.rows[0].total);
      queueBreakdown = {
        cash:              Number(queuePayments.rows[0].cash_amount),
        card:              Number(queuePayments.rows[0].card_amount),
        mtn:               Number(queuePayments.rows[0].mtn_amount),
        airtel:            Number(queuePayments.rows[0].airtel_amount),
        transaction_count: Number(queuePayments.rows[0].transaction_count),
      };

      const creditSettlements = await pool.query(`
        SELECT
          COALESCE(SUM(cs.amount_paid), 0) AS total,
          COUNT(cs.id) AS settlement_count,
          COALESCE(SUM(CASE WHEN LOWER(cs.method) = 'cash' THEN cs.amount_paid ELSE 0 END), 0) AS cash_amount,
          COALESCE(SUM(CASE WHEN LOWER(cs.method) IN ('card', 'visa', 'pos') THEN cs.amount_paid ELSE 0 END), 0) AS card_amount,
          COALESCE(SUM(CASE WHEN LOWER(cs.method) IN ('mtn', 'momo', 'momo-mtn') THEN cs.amount_paid ELSE 0 END), 0) AS mtn_amount,
          COALESCE(SUM(CASE WHEN LOWER(cs.method) IN ('airtel', 'momo-airtel') THEN cs.amount_paid ELSE 0 END), 0) AS airtel_amount
        FROM credit_settlements cs
        JOIN credits c ON c.id = cs.credit_id
        LEFT JOIN cashier_queue cq ON cq.id = c.cashier_queue_id
        LEFT JOIN staff queue_staff ON queue_staff.id = cq.staff_id
        WHERE (
          (
            c.cashier_queue_id IS NOT NULL
            AND (
              UPPER(TRIM(COALESCE(cq.requested_by, ''))) = UPPER(TRIM($1))
              OR UPPER(TRIM(COALESCE(queue_staff.name, ''))) = UPPER(TRIM($1))
            )
          )
          OR (
            c.cashier_queue_id IS NULL
            AND UPPER(TRIM(COALESCE(c.waiter_name, c.requested_by, ''))) = UPPER(TRIM($1))
          )
        )
          AND TO_CHAR(COALESCE(cs.business_date, (cs.created_at AT TIME ZONE 'Africa/Nairobi')::date)::timestamp, 'YYYY-MM') = $2
      `, [staffName, targetMonth]);

      creditTotal     = Number(creditSettlements.rows[0].total);
      creditBreakdown = {
        cash:             Number(creditSettlements.rows[0].cash_amount),
        card:             Number(creditSettlements.rows[0].card_amount),
        mtn:              Number(creditSettlements.rows[0].mtn_amount),
        airtel:           Number(creditSettlements.rows[0].airtel_amount),
        settlement_count: Number(creditSettlements.rows[0].settlement_count),
      };
    }

    const monthlyIncome = queueTotal + creditTotal;

    res.json({
      staff_id:    staffId || null,
      staff_name:  staffName || (staffDetails?.name || null),
      role:        staffDetails?.role || null,
      month:       targetMonth,
      monthly_income: monthlyIncome,
      daily_target:   staffDetails?.daily_order_target || null,
      monthly_target: staffDetails?.monthly_income_target || null,
      progress_percentage: staffDetails?.monthly_income_target
        ? Math.min(Math.round((monthlyIncome / staffDetails.monthly_income_target) * 100), 100)
        : null,
      breakdown: {
        from_cashier_queue: {
          amount:            queueTotal,
          transaction_count: queueBreakdown.transaction_count,
          details: { cash: queueBreakdown.cash, card: queueBreakdown.card, mtn: queueBreakdown.mtn, airtel: queueBreakdown.airtel },
        },
        from_credit_settlements: {
          amount:           creditTotal,
          settlement_count: creditBreakdown.settlement_count,
          details: { cash: creditBreakdown.cash, card: creditBreakdown.card, mtn: creditBreakdown.mtn, airtel: creditBreakdown.airtel },
        },
      },
    });
  } catch (err) {
    console.error('Staff monthly income error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 9. ALL STAFF MONTHLY INCOME
// ─────────────────────────────────────────────────────────────────────────────
router.get('/all-staff-monthly-income', async (req, res) => {
  const { month } = req.query;
  const targetMonth = month || (req.businessDate || kampalaDate()).substring(0, 7);

  try {
    const staffList = await pool.query(`
      SELECT id, name, role, daily_order_target, monthly_income_target
      FROM staff
      WHERE role IN ('WAITER', 'CASHIER', 'MANAGER', 'SUPERVISOR')
      ORDER BY name
    `);

    const staffPerformance = [];

    for (const staff of staffList.rows) {
      const queuePayments = await pool.query(`
        SELECT COALESCE(SUM(amount), 0) AS total
        FROM cashier_queue
        WHERE status = 'Confirmed'
          AND staff_id = $1
          AND TO_CHAR(COALESCE(business_date, (confirmed_at AT TIME ZONE 'Africa/Nairobi')::date)::timestamp, 'YYYY-MM') = $2
      `, [staff.id, targetMonth]);

      const creditSettlements = await pool.query(`
        SELECT COALESCE(SUM(cs.amount_paid), 0) AS total
        FROM credits c
        JOIN credit_settlements cs ON cs.credit_id = c.id
        LEFT JOIN cashier_queue cq ON c.cashier_queue_id = cq.id
        WHERE c.status IN ('FullySettled', 'PartiallySettled')
          AND TO_CHAR(COALESCE(cs.business_date, (cs.created_at AT TIME ZONE 'Africa/Nairobi')::date)::timestamp, 'YYYY-MM') = $2
          AND (
            (c.cashier_queue_id IS NOT NULL AND cq.staff_id = $1)
            OR
            (c.cashier_queue_id IS NULL     AND c.waiter_name ILIKE $3)
          )
      `, [staff.id, targetMonth, `%${staff.name}%`]);

      const queueTotal  = Number(queuePayments.rows[0].total);
      const creditTotal = Number(creditSettlements.rows[0].total);
      const monthlyIncome = queueTotal + creditTotal;

      staffPerformance.push({
        id:                staff.id,
        name:              staff.name,
        role:              staff.role,
        monthly_income:    monthlyIncome,
        monthly_target:    staff.monthly_income_target,
        progress_percentage: staff.monthly_income_target
          ? Math.min(Math.round((monthlyIncome / staff.monthly_income_target) * 100), 100)
          : null,
        breakdown: { from_queue: queueTotal, from_credits: creditTotal },
      });
    }

    staffPerformance.sort((a, b) => b.monthly_income - a.monthly_income);

    res.json({
      month:                targetMonth,
      total_staff:          staffPerformance.length,
      total_company_income: staffPerformance.reduce((sum, s) => sum + s.monthly_income, 0),
      staff_performance:    staffPerformance,
    });
  } catch (err) {
    console.error('All staff monthly income error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 10. EXPORT PDF REPORT – FULLY FIXED (no event listener, safe footer)
// ─────────────────────────────────────────────────────────────────────────────
router.get('/export-pdf', async (req, res) => {
  const { month } = req.query;
  if (!month) return res.status(400).send('Month is required');

  try {
    const financials = await getMonthlyFinancials(pool, month);

    const creditsLedger = await pool.query(`
      SELECT id, table_name, client_name, client_phone,
             amount, amount_paid, balance, status,
             created_at, approved_by, settled_by, settle_method, pay_by
      FROM credits
      WHERE TO_CHAR(COALESCE(business_date, (created_at AT TIME ZONE 'Africa/Nairobi')::date)::timestamp, 'YYYY-MM') = $1
      ORDER BY created_at DESC
    `, [month]);

    const sales = financials.salesBreakdown;
    const credits = financials.settlementBreakdown;
    const margin = financials.totalCollected > 0
      ? ((financials.currentCash / financials.totalCollected) * 100).toFixed(1)
      : '0';

    const doc = new PDFDocument({ margin: 50 });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=Kurax_Report_${month}.pdf`);
    doc.pipe(res);

    // Simple footer function (no event listener – call at the end of each page)
    const addFooter = () => {
      doc.fillColor('#999999').fontSize(8).font('Helvetica').text(
        `Generated on ${new Date().toLocaleString()} · Kurax Bistro Financial System`,
        50, doc.page.height - 40,
        { align: 'center' }
      );
    };

    // Cover
    doc.fillColor('#EAB308').fontSize(24).font('Helvetica-Bold').text('KURAX BISTRO', { align: 'center' });
    doc.fillColor('#444444').fontSize(12).font('Helvetica').text('Monthly Financial Oversight Report', { align: 'center' }).moveDown();
    doc.text(`Report Period: ${month}`, { align: 'center' }).moveDown(2);
    addFooter();

    // Executive Summary page
    doc.addPage();
    addFooter();

    doc.rect(50, 50, 500, 200).fill('#f9f9f9').stroke('#eeeeee');
    doc.fillColor('#000000').fontSize(14).font('Helvetica-Bold').text('Executive Summary', 70, 65);

    doc.fontSize(10).font('Helvetica-Bold').text('Gross Sales:', 70, 95);
    doc.fillColor('#EAB308').font('Helvetica-Bold').text(`UGX ${financials.grossSales.toLocaleString()}`, 280, 95);
    doc.fillColor('#000000').font('Helvetica')
      .text(`Credit Settlements: UGX ${financials.creditSettlements.toLocaleString()}`, 70, 115)
      .text('Breakdown of Gross Sales:', 70, 145)
      .text(`  • Cash: UGX ${sales.cash.toLocaleString()}`, 80, 165)
      .text(`  • Card: UGX ${sales.card.toLocaleString()}`, 80, 180)
      .text(`  • MTN Mobile Money: UGX ${sales.mtn.toLocaleString()}`, 80, 195)
      .text(`  • Airtel Money: UGX ${sales.airtel.toLocaleString()}`, 80, 210);

    if (financials.creditSettlements > 0) {
      doc.text('Credit Settlements Breakdown:', 70, 240);
      let cy = 255;
      if (credits.cash > 0) { doc.text(`  • Cash: UGX ${credits.cash.toLocaleString()}`, 80, cy); cy += 15; }
      if (credits.card > 0) { doc.text(`  • Card: UGX ${credits.card.toLocaleString()}`, 80, cy); cy += 15; }
      if (credits.mtn > 0) { doc.text(`  • MTN: UGX ${credits.mtn.toLocaleString()}`, 80, cy); cy += 15; }
      if (credits.airtel > 0) { doc.text(`  • Airtel: UGX ${credits.airtel.toLocaleString()}`, 80, cy); }
    }

    const newY = Math.max(50 + 200 + 20, doc.y + 20);
    doc.rect(50, newY, 500, 120).fill('#f9f9f9').stroke('#eeeeee');
    doc.fillColor('#000000').fontSize(12).font('Helvetica-Bold').text('Monthly Cash Summary', 70, newY + 15);
    doc.fontSize(10).font('Helvetica-Bold').text('Total Expenses:', 70, newY + 45);
    doc.fillColor('#DC2626').text(`UGX ${financials.expenses.toLocaleString()}`, 280, newY + 45);
    doc.fillColor('#000000').font('Helvetica')
      .text(`  • Petty Cash: UGX ${financials.pettyOut.toLocaleString()}`, 80, newY + 65)
      .text(`  • Fixed Expenses: UGX ${financials.fixedTotal.toLocaleString()}`, 80, newY + 80);
    doc.font('Helvetica-Bold').text('Current Cash:', 70, newY + 110);
    doc.fillColor(financials.currentCash >= 0 ? '#10B981' : '#DC2626')
      .font('Helvetica-Bold').text(`UGX ${financials.currentCash.toLocaleString()}`, 280, newY + 110);
    if (financials.currentCash >= 0) {
      doc.fillColor('#10B981').text(`Cash after expenses: ${margin}% of collected funds`, 70, newY + 135);
    } else {
      doc.fillColor('#DC2626').text(`Cash deficit: ${Math.abs(margin)}% of collected funds`, 70, newY + 135);
    }

    // Credit Ledger page (if any)
    if (creditsLedger.rows.length > 0) {
      doc.addPage();
      addFooter();
      doc.fillColor('#000000').fontSize(14).font('Helvetica-Bold').text('Credit Ledger', { align: 'center' });
      doc.fontSize(9).font('Helvetica').text(`All credits recorded in ${month}`, { align: 'center' }).moveDown(1);

      const startY = doc.y;
      const colX = { table: 50, client: 120, amount: 220, paid: 290, balance: 360, status: 430, date: 500 };
      doc.font('Helvetica-Bold').fontSize(8);
      Object.entries(colX).forEach(([k, x]) =>
        doc.text(k.charAt(0).toUpperCase() + k.slice(1), x, startY)
      );
      doc.moveDown(0.5);
      doc.strokeColor('#cccccc').lineWidth(0.5).moveTo(50, doc.y).lineTo(550, doc.y).stroke();

      doc.font('Helvetica').fontSize(8);
      let y = doc.y + 5;
      for (const c of creditsLedger.rows) {
        if (y > 750) { doc.addPage(); addFooter(); y = 50; }
        doc.text(c.table_name  || '—',                              colX.table,   y);
        doc.text(c.client_name || '—',                              colX.client,  y);
        doc.text(`UGX ${Number(c.amount).toLocaleString()}`,        colX.amount,  y);
        doc.text(`UGX ${Number(c.amount_paid).toLocaleString()}`,   colX.paid,    y);
        doc.text(`UGX ${Number(c.balance).toLocaleString()}`,       colX.balance, y);
        doc.text(c.status || 'Unknown',                             colX.status,  y);
        doc.text(c.created_at ? new Date(c.created_at).toLocaleDateString('en-GB') : '', colX.date, y);
        y += 18;
      }
    }

    doc.end();
  } catch (err) {
    console.error('PDF export error:', err);
    res.status(500).send('Error generating report');
  }
});

export default router;