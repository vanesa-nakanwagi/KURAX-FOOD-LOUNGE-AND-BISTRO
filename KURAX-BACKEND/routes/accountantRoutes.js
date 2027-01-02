import express from 'express';
import { createHash, randomUUID } from 'node:crypto';
import pool from '../db.js';
import { readSessionToken } from '../middleware/sessionTokens.js';
import logActivity, { registerSSEClient, removeSSEClient } from '../utils/logsActivity.js';
import {
  createPettyExpense,
  getAvailablePaymentBalances,
  getCounterCash,
  getPaymentChannelTransfers,
  getPaymentChannelTransferAdjustments,
} from '../helpers/pettyCash.js';
import { getPageWindow, parsePagination, toSearchPattern } from '../helpers/pagination.js';
import {

  isCashbookCashAccount,
  createCashbookTransaction,
  allocateCashbookSupplierReceipt,
  getCashbookActorCapabilities,
  getCashbookAuditTrail,
  getCashbookData,
  getCashbookReconciliations,
  reverseCashbookTransaction,
  saveCashbookReconciliation,
  updateCashbookTransaction,
} from '../helpers/cashbook.js';

import {
  ACCOUNTANT_PURCHASE_PAYMENT_METHODS,
  accountantPurchasePaymentStatus,
  buildAccountantPurchaseJournalLines,
  normalizeAccountantPurchaseInput,
} from '../helpers/accountantPurchases.js';
import {
  assertPurchaseAccountingPeriodOpen,
  lockAndGetPurchaseDayClosure,
  normalizePurchaseLateEntry,
  recordPurchaseLateEntryAudit,
} from '../helpers/purchasePosting.js';
import {
  accountingEntryTypeSql,
  createJournalEntry,
  createExpenseJournalEntry,
  createSalesJournalEntry,
  createAccountTransactionJournalEntry,
  ensureAccountingDataModel,
  getAuditTrail,
  getBalanceSheet,
  getCashFlowStatement,
  getGeneralLedger,
  getIncomeStatement,
  getJournalEntries,
  getAccountByCode,
  getTrialBalance,
  isEligibleInternalTransferAccount,
  listAccounts,
  listPostableAccounts,
  postBackdatedExpense,
  resolveRevenueAccountCode,
  reverseJournalEntry,
  syncConfirmedCashierSales,
} from '../helpers/accounting.js';
import {
  authorizationContext,
  buildCacheKey,
  cacheGet,
  cacheSet,
  cacheSuccessfulResponse,
  getOrLoad,
  invalidateCacheGroups,
} from '../utils/cache.js';
import { enqueueCacheInvalidation } from '../helpers/cacheOutbox.js';
import { getDailyFinancials } from '../helpers/monthlyFinancials.js';

const router = express.Router();
const ACCOUNTING_ENTRY_TYPES = new Set(['all', 'sales', 'cogs', 'other']);

function parseAccountingEntryType(value) {
  const entryType = String(value || 'all').trim().toLowerCase();
  return ACCOUNTING_ENTRY_TYPES.has(entryType) ? entryType : null;
}

async function authenticateCashbookActor(req, res, next) {
  const token = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7).trim()
    : '';
  if (!token) return res.status(401).json({ error: 'Sign in to access the cashbook.' });

  let session;
  try {
    session = readSessionToken(token);
  } catch {
    return res.status(401).json({ error: 'Session expired. Sign in again.' });
  }
  if (session.scope !== 'restaurant' || !session.id) {
    return res.status(401).json({ error: 'A valid staff session is required.' });
  }

  try {
    const result = await pool.query(
      'SELECT id, name, role, is_active FROM public.staff WHERE id = $1',
      [session.id]
    );
    const actor = result.rows[0];
    if (!actor || actor.is_active === false || actor.role !== session.role) {
      return res.status(401).json({ error: 'Staff account is inactive or has changed.' });
    }
    const canReadCashbook = actor.role === 'CASHIER' && req.method === 'GET';
    if (!['ACCOUNTANT', 'MANAGER', 'DIRECTOR'].includes(actor.role) && !canReadCashbook) {
      return res.status(403).json({
        error: actor.role === 'CASHIER'
          ? 'Cashier cashbook access is read-only.'
          : 'Accounting Centre access is required.',
      });
    }
    req.cashbookActor = {
      id: Number(actor.id),
      name: String(actor.name || actor.role),
      role: actor.role,
    };
    return next();
  } catch (error) {
    console.error('Cashbook staff authentication failed:', error.message);
    return res.status(500).json({ error: 'Could not verify accounting access.' });
  }
}

router.use('/accounting/cashbook', authenticateCashbookActor);

ensureAccountingDataModel()
  .then(() => syncConfirmedCashierSales())
  .then((posted) => {
    if (posted) console.log(`Accounting reconciliation posted ${posted} missing confirmed sale(s).`);
  })
  .catch((error) => {
    console.error('Accounting schema or sales reconciliation error:', error.message);
  });

// ─── HELPER: Kampala date (YYYY-MM-DD) ──────────────────────────────────────
function kampalaDate(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: process.env.KURAX_BUSINESS_TIME_ZONE || 'Africa/Kampala',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
}

// ─── 0. TEST ROUTE ──────────────────────────────────────────────────────────
router.get('/test', (req, res) => {
  console.log('🔵 TEST endpoint called');
  res.json({ 
    status: 'ok', 
    message: 'Accountant routes are working!',
    timestamp: new Date().toISOString()
  });
});

// ─── 1. SIMPLE ORDER SUMMARY (used by older endpoints) ───────────────────────
router.get('/summary', async (req, res) => {
  const date = req.query.date || kampalaDate();
  console.log(`🔵 /summary endpoint called for date: ${date}`);
  try {
    const result = await pool.query(
      `SELECT
         COUNT(*)                                             AS total_orders,
         COALESCE(SUM(total), 0)                             AS total_revenue,
         COUNT(CASE WHEN is_archived = false THEN 1 END)     AS active_tables
       FROM orders
       WHERE COALESCE(business_date, (timestamp AT TIME ZONE 'Africa/Nairobi')::date) = $1::date`,
      [date]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('Overview Summary Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── 2. TODAY'S STAT-CARD SUMMARY ───────────────────────────────────────────
router.get('/today', async (req, res) => {
  const businessDate = String(req.query.date || kampalaDate());
  const parsedBusinessDate = new Date(`${businessDate}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)
    || !Number.isFinite(parsedBusinessDate.getTime())
    || parsedBusinessDate.toISOString().slice(0, 10) !== businessDate) {
    return res.status(400).json({ error: 'A valid business date is required.' });
  }
  const isActiveBusinessDate = businessDate === req.businessDate
    && req.businessDateMode !== 'HISTORICAL';
  console.log(`🔵 /today endpoint called for date: ${businessDate}`);
  
  try {
    const key = buildCacheKey({
      resource: 'accountant-today',
      businessDate,
      authorization: authorizationContext(req),
      filters: { date: businessDate },
    });
    const response = await getOrLoad({
      key,
      ttlSeconds: 5,
      groups: ['daily-summary', 'accountant-today', 'cashier-queue'],
      load: async () => {
        if (isActiveBusinessDate) {
          await pool.query(
            `INSERT INTO daily_summary
              (summary_date, total_gross, total_cash, total_card, total_mtn, total_airtel,
               total_credit, total_mixed, order_count, total_settled_credits, day_closed, created_at, updated_at)
             VALUES ($1, 0, 0, 0, 0, 0, 0, 0, 0, 0, false, NOW(), NOW())
             ON CONFLICT (summary_date) DO NOTHING`,
            [businessDate]
          );
        }

        const summaryRes = await pool.query(
          `SELECT
             COALESCE(day_closed, false) AS day_closed
           FROM daily_summary
           WHERE summary_date = $1`,
          [businessDate]
        );

        const daily = summaryRes.rows[0] || {};
        const [
          financials,
          { cashOnCounter, cashOnCounterToday, cashOpeningBalance, cashClosingBalance },
          paymentBalances,
          paymentTransfers,
        ] = await Promise.all([
          getDailyFinancials(pool, businessDate),
          getCounterCash(pool, businessDate),
          getAvailablePaymentBalances(pool, businessDate),
          getPaymentChannelTransfers(pool, businessDate),
        ]);
        const transferAdjustments = getPaymentChannelTransferAdjustments(paymentTransfers);
        return {
          summary_date: businessDate,
          total_gross: financials.collectedSales,
          gross_sales: financials.grossSales,
          net_sales: financials.netSales,
          sales_receipts: financials.collectedSales,
          total_cash: financials.salesBreakdown.cash,
          cash_on_counter: cashOnCounter,
          cash_on_counter_today: cashOnCounterToday,
          cash_opening_balance: cashOpeningBalance,
          cash_closing_balance: cashClosingBalance,
          total_card: financials.salesBreakdown.card,
          total_mtn: financials.salesBreakdown.mtn,
          total_airtel: financials.salesBreakdown.airtel,
          credit_settlements_breakdown: financials.settlementBreakdown,
          bank_card_available_balance: paymentBalances.bankCardAvailableBalance,
          mtn_available_balance: paymentBalances.mtnAvailableBalance,
          airtel_available_balance: paymentBalances.airtelAvailableBalance,
          card_reconciliation_expected: financials.salesBreakdown.card + transferAdjustments.card,
          mtn_reconciliation_expected: financials.salesBreakdown.mtn + transferAdjustments.mtn,
          airtel_reconciliation_expected: financials.salesBreakdown.airtel + transferAdjustments.airtel,
          payment_channel_transfers: paymentTransfers,
          order_count: financials.orderCount,
          total_settled_credits: financials.creditSettlements,
          credit_settlements_today: financials.creditSettlements,
          day_closed: Boolean(daily.day_closed),
        };
      },
    });
    
    res.json(response);
  } catch (err) {
    console.error(' Today Summary Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});


router.post('/ensure-today', async (req, res) => {
  const today = req.businessDate || kampalaDate();
  try {
    const result = await pool.query(
      `INSERT INTO daily_summary 
        (summary_date, total_gross, total_cash, total_card, total_mtn, total_airtel, 
         total_credit, total_mixed, order_count, total_settled_credits, day_closed, created_at, updated_at)
       VALUES ($1, 0, 0, 0, 0, 0, 0, 0, 0, 0, false, NOW(), NOW())
       ON CONFLICT (summary_date) DO NOTHING
       RETURNING *`,
      [today]
    );
    res.json({ success: true, created: result.rows.length > 0 });
  } catch (err) {
    console.error('❌ Ensure today summary error:', err.message);
    res.status(500).json({ error: err.message });
  }
});


router.get('/credit-summary-monthly', async (req, res) => {
  const { month } = req.query;
  const targetMonth = month || req.businessDate.slice(0, 7);
  console.log(`🔵 /credit-summary-monthly called for month: ${targetMonth}`);

  try {
    const creditsRes = await pool.query(
      `SELECT
         c.*,
         COALESCE(cs.total_settled, 0) AS amount_paid
       FROM credits c
       LEFT JOIN (
         SELECT credit_id, SUM(amount_paid) AS total_settled
         FROM credit_settlements
         GROUP BY credit_id
       ) cs ON cs.credit_id = c.id
       WHERE DATE_TRUNC('month', COALESCE(c.business_date, (c.created_at AT TIME ZONE 'Africa/Nairobi')::date)::timestamp)
           = DATE_TRUNC('month', ($1 || '-01')::date)
       ORDER BY c.created_at DESC`,
      [targetMonth]
    );

    const credits = creditsRes.rows;
    let totalSettled = 0, totalOutstanding = 0, totalRejected = 0;

    credits.forEach(credit => {
      const status  = String(credit.status || '').toLowerCase();
      const amount  = Number(credit.amount     || 0);
      const paid    = Number(credit.amount_paid || 0);

      if (status === 'fullysettled') {
        totalSettled += paid || amount;
      } else if (status === 'partiallysettled') {
        totalSettled     += paid;
        totalOutstanding += amount - paid;
      } else if (['approved', 'pendingcashier', 'pendingmanagerapproval'].includes(status)) {
        totalOutstanding += amount;
      } else if (status === 'rejected') {
        totalRejected += amount;
      }
    });

    res.json({
      month:             targetMonth,
      total_credits:     credits.length,
      total_settled:     totalSettled,
      total_outstanding: totalOutstanding,
      total_expected:    totalSettled + totalOutstanding,
      total_rejected:    totalRejected,
      credits,
    });
  } catch (err) {
    console.error(' Monthly Credit Summary Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});


router.get('/logs', async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 30, 100);
  try {
    const result = await pool.query(
      `SELECT * FROM activity_logs ORDER BY created_at DESC LIMIT $1`,
      [limit]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(' Overview Logs Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/stream', (req, res) => {
  console.log('SSE stream connection established');
  res.setHeader('Content-Type',      'text/event-stream');
  res.setHeader('Cache-Control',     'no-cache');
  res.setHeader('Connection',        'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  res.write(`data: ${JSON.stringify({ type: 'CONNECTED', message: 'Live feed connected' })}\n\n`);

  registerSSEClient(res);

  const heartbeat = setInterval(() => {
    try { res.write(': heartbeat\n\n'); }
    catch { clearInterval(heartbeat); }
  }, 25_000);

  req.on('close', () => {
    console.log(' SSE stream closed');
    clearInterval(heartbeat);
    removeSSEClient(res);
  });
});

// ─── 6. WEEKLY REVENUE — for RevenueChart ────────────────────────────────────
router.get('/weekly-revenue', async (req, res) => {
  console.log('/weekly-revenue called');
  try {
    const result = await pool.query(`
      WITH day_series AS (
        SELECT $1::date - n AS day
        FROM generate_series(0, 6) AS gs(n)
      ),
      sales AS (
        SELECT
          COALESCE(cashier_queue.business_date, (confirmed_at AT TIME ZONE 'Africa/Nairobi')::date) AS day,
          COALESCE(SUM(amount), 0) AS gross,
          COALESCE(SUM(CASE WHEN method = 'Cash'                      THEN amount ELSE 0 END), 0) AS cash,
          COALESCE(SUM(CASE WHEN method = 'Card'                      THEN amount ELSE 0 END), 0) AS card,
          COALESCE(SUM(CASE WHEN method IN ('Momo-MTN','Momo-Airtel') THEN amount ELSE 0 END), 0) AS momo
        FROM cashier_queue
        WHERE status = 'Confirmed'
          AND method != 'Credit'
          AND confirmed_at IS NOT NULL
          AND COALESCE(cashier_queue.business_date, (confirmed_at AT TIME ZONE 'Africa/Nairobi')::date)
              BETWEEN $1::date - 6 AND $1::date
        GROUP BY 1
      ),
      settled AS (
        SELECT
          COALESCE(cs.business_date, (cs.created_at AT TIME ZONE 'Africa/Nairobi')::date) AS day,
          COALESCE(SUM(cs.amount_paid), 0) AS credit_settled
        FROM credit_settlements cs
        WHERE COALESCE(cs.business_date, (cs.created_at AT TIME ZONE 'Africa/Nairobi')::date)
              BETWEEN $1::date - 6 AND $1::date
        GROUP BY 1
      ),
      expenses AS (
        SELECT
          entry_date AS day,
          COALESCE(SUM(CASE WHEN direction = 'OUT' THEN amount ELSE 0 END), 0) AS petty
        FROM petty_cash
        WHERE entry_date BETWEEN $1::date - 6 AND $1::date
        GROUP BY 1
      )
      SELECT
        ds.day,
        TO_CHAR(ds.day, 'Dy')                                                   AS date,
        COALESCE(s.gross, 0) + COALESCE(st.credit_settled, 0)                  AS gross,
        COALESCE(s.cash,  0)                                                    AS cash,
        COALESCE(s.card,  0)                                                    AS card,
        COALESCE(s.momo,  0)                                                    AS momo,
        COALESCE(st.credit_settled, 0)                                          AS credit_settled,
        COALESCE(e.petty, 0)                                                    AS petty,
        (COALESCE(s.gross, 0) + COALESCE(st.credit_settled, 0))
          - COALESCE(e.petty, 0)                                                AS profit
      FROM day_series ds
      LEFT JOIN sales    s  ON s.day  = ds.day
      LEFT JOIN settled  st ON st.day = ds.day
      LEFT JOIN expenses e  ON e.day  = ds.day
      ORDER BY ds.day ASC
    `, [req.businessDate || kampalaDate()]);
    res.json(result.rows);
  } catch (err) {
    console.error(' Weekly Revenue Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── 7. SHIFT LIQUIDATIONS ────────────────────────────────────────────────────
router.get('/shifts', async (req, res) => {
  const date = req.query.date || kampalaDate();
  try {
    const result = await pool.query(
      `SELECT
         id, staff_id, staff_name, role,
         total_orders,
         total_cash, total_mtn, total_airtel, total_card, gross_total,
         shift_date,
         created_at AS clock_out
       FROM staff_shifts
       WHERE shift_date = $1
       ORDER BY created_at ASC`,
      [date]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(' Overview Shifts Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});


router.get('/petty-cash', async (req, res) => {
  const today = req.businessDate || kampalaDate();
  console.log(`/petty-cash GET called for ${today}`);
  try {
    const result = await pool.query(
      `SELECT *
       FROM petty_cash
      WHERE entry_date = $1 AND direction = 'OUT'
       ORDER BY created_at DESC`,
      [today]
    );

    const entries   = result.rows;
    const total_out = entries.reduce((sum, entry) => sum + Number(entry.amount), 0);
    const {
      cashOnCounter,
      cashOnCounterToday,
      cashOpeningBalance,
      cashClosingBalance,
    } = await getCounterCash(pool, today);

    res.json({
      total_out,
      cash_on_counter: cashOnCounter,
      cash_on_counter_today: cashOnCounterToday,
      cash_opening_balance: cashOpeningBalance,
      cash_closing_balance: cashClosingBalance,
      entries,
    });
  } catch (err) {
    console.error('Petty Cash GET Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});


router.post('/petty-cash', async (req, res) => {
  const { amount, direction, category, description, logged_by } = req.body;
  const expenseAmount = Number(amount);
  if (!Number.isFinite(expenseAmount) || expenseAmount <= 0 || !description?.trim()) {
    return res.status(400).json({ error: 'A positive amount and description are required' });
  }
  if (direction && direction !== 'OUT') {
    return res.status(400).json({ error: 'Petty cash entries must be expenses' });
  }

  const today = req.businessDate || kampalaDate();
  try {
    const client = await pool.connect();
    let saved;
    let journal;
    try {
      await client.query('BEGIN');
      saved = await createPettyExpense(client, {
      amount: expenseAmount,
      category: category || 'General',
      description: description.trim(),
      logged_by: logged_by || 'Director',
      entry_date: today,
      });
      journal = await createExpenseJournalEntry({
      amount: expenseAmount,
      category: category || 'Petty Expenses',
      description: description.trim(),
      paymentAccountCode: '1001',
      sourceTransaction: `petty_cash:${saved.entry.id}`,
      postedBy: logged_by || 'Director',
      entryDate: today,
      queryable: client,
      });
      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['petty-cash', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary'],
        payload: { source: 'accountant-petty-cash-create', entryId: saved.entry.id },
        eventKey: `accountant-petty-cash-create:${saved.entry.id}`,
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
      actor: logged_by || 'Director',
      role: 'ACCOUNTANT',
      message: `Petty expense: UGX ${expenseAmount.toLocaleString()} (${description.trim()})`,
      meta: { journal_entry: journal.reference, cash_after: saved.cashAfter },
    });
    res.status(201).json({ ...saved.entry, cash_before: saved.cashBefore, cash_after: saved.cashAfter, journal_entry: journal.reference });
  } catch (err) {
    console.error(' Petty Cash POST Error:', err.message);
    res.status(err.status || 500).json({ error: err.message });
  }
});


router.delete('/petty-cash/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const client = await pool.connect();
    let result;
    try {
      await client.query('BEGIN');
      result = await client.query(
      "DELETE FROM petty_cash WHERE id = $1 AND direction = 'OUT' RETURNING amount",
      [id]
      );
      if (!result.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Petty expense not found' });
      }
      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['petty-cash', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary'],
        payload: { source: 'accountant-petty-cash-delete', entryId: id },
        eventKey: `accountant-petty-cash-delete:${id}`,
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
      actor: 'Accountant',
      role: 'ACCOUNTANT',
      message: `Petty expense deleted: UGX ${Number(result.rows[0].amount).toLocaleString()}`,
    });
    res.json({ success: true });
  } catch (err) {
    console.error('Petty Cash DELETE Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── 11. DIRECTOR DAILY SUMMARY  ──────────────────────────
router.get('/director/daily-summary', async (req, res) => {
  const today = req.businessDate || kampalaDate();
  try {
    const dailyRes = await pool.query(
      `SELECT
         COALESCE(total_gross,  0) AS total_gross,
         COALESCE(total_cash,   0) AS total_cash,
         COALESCE(total_card,   0) AS total_card,
         COALESCE(total_mtn,    0) AS total_mtn,
         COALESCE(total_airtel, 0) AS total_airtel,
         COALESCE(order_count,  0) AS order_count,
         COALESCE(total_settled_credits, 0) AS total_settled_credits
       FROM daily_summary
       WHERE summary_date = $1`,
      [today]
    );

    const settleRes = await pool.query(
      `SELECT COALESCE(SUM(cs.amount_paid), 0) AS total_settled
       FROM credit_settlements cs
       WHERE COALESCE(
         cs.business_date,
         (cs.created_at AT TIME ZONE 'Africa/Kampala')::date
       ) = $1::date`,
      [today]
    );

    const monthlyRes = await pool.query(
      `SELECT
         c.*,
         COALESCE(cs.total_paid, 0) AS amount_paid_total
       FROM credits c
       LEFT JOIN (
         SELECT credit_id, SUM(amount_paid) AS total_paid
         FROM credit_settlements
         GROUP BY credit_id
       ) cs ON cs.credit_id = c.id
       WHERE DATE_TRUNC('month', COALESCE(c.business_date, (c.created_at AT TIME ZONE 'Africa/Nairobi')::date)::timestamp)
           = DATE_TRUNC('month', ($1 || '-01')::date)
       ORDER BY c.created_at DESC`,
      [today.slice(0, 7)]
    );

    let totalSettledMonthly = 0, totalOutstandingMonthly = 0;
    monthlyRes.rows.forEach(credit => {
      const status = String(credit.status || '').toLowerCase();
      const amount = Number(credit.amount           || 0);
      const paid   = Number(credit.amount_paid_total || credit.amount_paid || 0);

      if (status === 'fullysettled') {
        totalSettledMonthly += paid || amount;
      } else if (status === 'partiallysettled') {
        totalSettledMonthly     += paid;
        totalOutstandingMonthly += amount - paid;
      } else if (['approved', 'pendingcashier', 'pendingmanagerapproval'].includes(status)) {
        totalOutstandingMonthly += amount;
      }
    });

    res.json({
      daily: {
        gross:                    Number(dailyRes.rows[0]?.total_gross || 0),
        cash:                     Number(dailyRes.rows[0]?.total_cash || 0),
        card:                     Number(dailyRes.rows[0]?.total_card || 0),
        mtn:                      Number(dailyRes.rows[0]?.total_mtn || 0),
        airtel:                   Number(dailyRes.rows[0]?.total_airtel || 0),
        orders:                   Number(dailyRes.rows[0]?.order_count || 0),
        total_settled_credits:    Number(dailyRes.rows[0]?.total_settled_credits || 0),
        credit_settlements_today: Number(settleRes.rows[0]?.total_settled || 0),
      },
      monthly_credits: {
        total_settled:     totalSettledMonthly,
        total_outstanding: totalOutstandingMonthly,
        total_expected:    totalSettledMonthly + totalOutstandingMonthly,
        total_records:     monthlyRes.rows.length,
      },
    });
  } catch (err) {
    console.error('Director Daily Summary Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── 12. PHYSICAL COUNT – GET latest unsaved entry ─────────────────
router.get('/physical-count', async (req, res) => {
  console.log(' GET /physical-count called');
  try {
    const countDate = req.businessDate || req.query.date || kampalaDate();
    const result = await pool.query(
      `SELECT cash,
             COALESCE(momo_mtn, 0) AS mtn,
             COALESCE(momo_airtel, 0) AS airtel,
             card, notes,
             credit_settled_today, credit_outstanding_today
       FROM physical_counts
       WHERE count_date = $1
       ORDER BY CASE WHEN
         COALESCE(cash, 0) <> 0 OR
         COALESCE(momo_mtn, 0) <> 0 OR
         COALESCE(momo_airtel, 0) <> 0 OR
         COALESCE(card, 0) <> 0 OR
         COALESCE(credit_settled_today, 0) <> 0 OR
         COALESCE(credit_outstanding_today, 0) <> 0
         THEN 0 ELSE 1 END,
         created_at DESC
       LIMIT 1`,
      [countDate]
    );
    if (result.rows.length === 0) {
      return res.json({
        has_count: false,
        cash: 0,
        mtn: 0,
        airtel: 0,
        card: 0,
        notes: '',
        creditSettledToday: 0,
        creditOutstandingToday: 0
      });
    }
    const row = result.rows[0];
    res.json({
      has_count: true,
      cash: Number(row.cash) || 0,
      mtn: Number(row.mtn) || 0,
      airtel: Number(row.airtel) || 0,
      card: Number(row.card) || 0,
      notes: row.notes || '',
      creditSettledToday: Number(row.credit_settled_today) || 0,
      creditOutstandingToday: Number(row.credit_outstanding_today) || 0
    });
  } catch (err) {
    console.error(' GET /physical-count error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── 13. PHYSICAL COUNT  ──────────────────────────────────
router.post('/physical-count', async (req, res) => {
  const {
    cash, mtn, airtel, card, notes,
    creditSettledToday, creditOutstandingToday
  } = req.body;
  const countDate = req.businessDate || kampalaDate();

  console.log(` POST /physical-count – cash: ${cash}, settled: ${creditSettledToday}`);

  if (cash === undefined || mtn === undefined || airtel === undefined || card === undefined) {
    return res.status(400).json({ error: 'Missing required numeric fields' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`physical-count:${countDate}`]);
    const values = [
      countDate,
      Number(cash),
      Number(mtn),
      Number(airtel),
      Number(card),
      notes || '',
      Number(creditSettledToday || 0),
      Number(creditOutstandingToday || 0)
    ];
    const updated = await client.query(
      `UPDATE physical_counts
       SET cash = $2,
           momo_mtn = $3,
           momo_airtel = $4,
           card = $5,
           notes = $6,
           credit_settled_today = $7,
           credit_outstanding_today = $8,
           saved = true,
           created_at = NOW()
       WHERE count_date = $1
       RETURNING id`,
      values
    );
    const saved = updated.rows[0] || (await client.query(
      `INSERT INTO physical_counts
         (count_date, cash, momo_mtn, momo_airtel, card, notes,
          credit_settled_today, credit_outstanding_today, saved, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, NOW())
       RETURNING id`,
      values
    )).rows[0];
    await client.query('COMMIT');

    console.log(`Physical count saved with id ${saved.id}`);
    res.json({ success: true, id: saved.id });
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error(' POST /physical-count error:', err.message);
    res.status(500).json({ error: err.message });
  } finally {
    if (client) client.release();
  }
});


// ─── 14. ACCOUNTANT PURCHASES ────────────────────────────────────────────────
router.get('/purchases/options', authenticateCashbookActor, async (req, res) => {
  try {
    const accounts = await listAccounts();
    const categoryAccounts = accounts.filter((account) => (
      account.is_postable !== false
      && (account.category === 'Expense'
        || (account.category === 'Asset'
          && account.code !== '1201'
          && !isCashbookCashAccount(account)))
    ));
    const payableAccount = await getAccountByCode('2001');
    if (!payableAccount || payableAccount.is_postable === false || payableAccount.category !== 'Liability'
      || !/payable/i.test(String(payableAccount.account_type || ''))) {
      throw new Error('Chart of Accounts code 2001 must be an active Accounts Payable account.');
    }
    res.json({
      category_accounts: categoryAccounts.map(({ code, name, category }) => ({ code, name, category })),
      payment_methods: ACCOUNTANT_PURCHASE_PAYMENT_METHODS,
      payable_account: { code: payableAccount.code, name: payableAccount.name },
    });
  } catch (error) {
    sendCashbookError(res, error, 'Could not load purchase options.');
  }
});

router.post('/purchases', authenticateCashbookActor, async (req, res) => {
  if (!getCashbookActorCapabilities(req.cashbookActor).can_create) {
    return res.status(403).json({ error: 'You do not have permission to record purchases.' });
  }

  let purchase;
  try {
    purchase = normalizeAccountantPurchaseInput(req.body || {});
    if (purchase.purchase_date > kampalaDate()) {
      return res.status(400).json({ error: 'A purchase cannot be dated in the future.' });
    }
    const [categoryAccount, payableAccount] = await Promise.all([
      getAccountByCode(purchase.accounting_category_code),
      getAccountByCode('2001'),
    ]);
    const validCategoryAccount = categoryAccount
      && categoryAccount.is_postable !== false
      && (categoryAccount.category === 'Expense'
        || (categoryAccount.category === 'Asset'
          && categoryAccount.code !== '1201'
          && !isCashbookCashAccount(categoryAccount)));
    if (!validCategoryAccount) {
      return res.status(400).json({ error: 'Choose an active expense or non-cash asset purchase category.' });
    }
    if (!payableAccount || payableAccount.is_postable === false || payableAccount.category !== 'Liability'
      || !/payable/i.test(String(payableAccount.account_type || ''))) {
      throw new Error('Chart of Accounts code 2001 must be an active Accounts Payable account.');
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`accountant-purchase:${purchase.request_key}`]);
      const existing = await client.query(
        `SELECT id, total_amount, amount_paid, business_date, transaction_date,
                recorded_at, late_entry, receipt_number, supplier_id
         FROM public.purchase_receipts
         WHERE request_key = $1
         FOR UPDATE`,
        [purchase.request_key]
      );
      if (existing.rows.length) {
        const stored = await client.query(
          'SELECT request_payload_hash FROM public.purchase_receipts WHERE id = $1',
          [existing.rows[0].id]
        );
        if (stored.rows[0]?.request_payload_hash !== purchase.request_payload_hash) {
          throw Object.assign(new Error('This purchase request ID was already used for different purchase details.'), { statusCode: 409 });
        }
        await client.query('COMMIT');
        return res.status(200).json({
          success: true,
          duplicate: true,
          purchase: {
            id: existing.rows[0].id,
            total_amount: Number(existing.rows[0].total_amount),
            amount_paid: Number(existing.rows[0].amount_paid),
            outstanding_balance: Math.max(0, Number(existing.rows[0].total_amount) - Number(existing.rows[0].amount_paid)),
            status: accountantPurchasePaymentStatus(existing.rows[0].total_amount, existing.rows[0].amount_paid),
            transaction_date: String(existing.rows[0].transaction_date || existing.rows[0].business_date).slice(0, 10),
            recorded_at: existing.rows[0].recorded_at,
            late_entry: existing.rows[0].late_entry === true,
          },
        });
      }

      const closure = await lockAndGetPurchaseDayClosure(client, purchase.transaction_date);
      const lateEntry = normalizePurchaseLateEntry({
        transactionDate: purchase.transaction_date,
        today: kampalaDate(),
        dayClosed: closure.is_closed === true,
        reason: purchase.late_entry_reason,
        actor: req.cashbookActor,
        approved: purchase.late_entry_approved,
      });
      await assertPurchaseAccountingPeriodOpen(client, purchase.transaction_date);

      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `supplier-name:${purchase.supplier.toLowerCase()}`,
      ]);
      let supplierResult = await client.query(
        'SELECT id FROM public.suppliers WHERE LOWER(name) = LOWER($1) ORDER BY id LIMIT 1',
        [purchase.supplier]
      );
      if (!supplierResult.rows.length) {
        supplierResult = await client.query(
          `INSERT INTO public.suppliers (name) VALUES ($1)
           ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
           RETURNING id`,
          [purchase.supplier]
        );
      }

      const inserted = await client.query(
        `INSERT INTO public.purchase_receipts (
           supplier_id, receipt_number, payment_method, total_amount, amount_paid,
           business_date, transaction_date, late_entry, late_entry_reason,
           late_entry_approved_by_staff_id, late_entry_approved_by, late_entry_approved_at,
           notes, description, accounting_category_code, purchase_type,
           request_key, request_payload_hash, created_by, created_by_staff_id
         ) VALUES ($1, $2, 'Supplier Payable', $3, 0, $4, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'ACCOUNTING', $13, $14, $15, $16)
         RETURNING id, total_amount, amount_paid, business_date, transaction_date,
                   recorded_at, late_entry, receipt_number`,
        [
          supplierResult.rows[0].id,
          purchase.invoice_number,
          purchase.total_amount_cents / 100,
          purchase.transaction_date,
          lateEntry.late_entry,
          lateEntry.late_entry_reason,
          lateEntry.approved_by_staff_id,
          lateEntry.approved_by,
          lateEntry.approved_at,
          purchase.notes,
          purchase.description,
          purchase.accounting_category_code,
          purchase.request_key,
          purchase.request_payload_hash,
          req.cashbookActor.name,
          req.cashbookActor.id,
        ]
      );
      const receipt = inserted.rows[0];
      await createJournalEntry({
        entryDate: purchase.purchase_date,
        description: `Purchase from ${purchase.supplier}: ${purchase.description}`,
        sourceTransaction: `ACCOUNTANT-PUR-${receipt.id}`,
        postedBy: req.cashbookActor.name,
        postedByStaffId: req.cashbookActor.id,
        reference: `INV-PUR-${receipt.id}`,
        lines: buildAccountantPurchaseJournalLines(
          purchase.total_amount_cents / 100,
          categoryAccount,
          payableAccount
        ),
        queryable: client,
      });

      for (let index = 0; index < purchase.payments.length; index += 1) {
        const payment = purchase.payments[index];
        const paymentRequestId = `PUR-${createHash('sha256')
          .update(`${purchase.request_key}:${index}`)
          .digest('hex')
          .slice(0, 40)}`;
        await createCashbookTransaction({
          request_id: paymentRequestId,
          transaction_date: purchase.purchase_date,
          transaction_type: 'Payment',
          category: 'Supplier Payment',
          description: `Purchase payment: ${purchase.description}`,
          cash_account_code: payment.cash_account_code,
          counterpart_account_code: '2001',
          payment_method: payment.payment_method,
          amount: payment.amount_cents / 100,
          external_reference: payment.external_reference,
          purchase_receipt_id: receipt.id,
        }, req.cashbookActor, client, { approvedClosedDay: lateEntry.approval_required });
      }

      await recordPurchaseLateEntryAudit(client, {
        purchaseId: receipt.id,
        purchaseType: 'ACCOUNTING',
        transactionDate: purchase.transaction_date,
        totalAmount: purchase.total_amount_cents / 100,
        paymentMethod: purchase.payments.map((payment) => payment.payment_method).join(', ') || 'Supplier Payable',
        metadata: lateEntry,
        actor: req.cashbookActor,
        closingSnapshot: closure.closing_snapshot,
        journalReference: `INV-PUR-${receipt.id}`,
        recordedAt: receipt.recorded_at,
      });

      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['accounting-reports', 'historical-summary', 'daily-summary', 'accountant-today', 'monthly-profit'],
        payload: { source: 'accountant-purchase-create', purchaseId: receipt.id },
        eventKey: `accountant-purchase-create:${receipt.id}`,
      });
      await client.query('COMMIT');
      const amountPaid = purchase.amount_paid_cents / 100;
      res.status(201).json({
        success: true,
        duplicate: false,
        purchase: {
          id: receipt.id,
          total_amount: Number(receipt.total_amount),
          amount_paid: amountPaid,
          outstanding_balance: purchase.outstanding_cents / 100,
          status: accountantPurchasePaymentStatus(receipt.total_amount, amountPaid),
          transaction_date: purchase.transaction_date,
          recorded_at: receipt.recorded_at,
          late_entry: lateEntry.late_entry,
        },
      });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    sendCashbookError(res, error, 'Could not record the purchase.');
  }
});

router.put('/purchases/:id', authenticateCashbookActor, async (req, res) => {
  if (!getCashbookActorCapabilities(req.cashbookActor).can_create) {
    return res.status(403).json({ error: 'You do not have permission to edit purchases.' });
  }
  const purchaseId = Number(req.params.id);
  if (!Number.isSafeInteger(purchaseId) || purchaseId <= 0) {
    return res.status(400).json({ error: 'Choose a valid purchase record.' });
  }

  let purchase;
  try {
    purchase = normalizeAccountantPurchaseInput({ ...req.body, payments: [] });
    if (purchase.purchase_date > kampalaDate()) {
      return res.status(400).json({ error: 'A purchase cannot be dated in the future.' });
    }
    const [categoryAccount, payableAccount] = await Promise.all([
      getAccountByCode(purchase.accounting_category_code),
      getAccountByCode('2001'),
    ]);
    const validCategoryAccount = categoryAccount
      && categoryAccount.is_postable !== false
      && (categoryAccount.category === 'Expense'
        || (categoryAccount.category === 'Asset'
          && categoryAccount.code !== '1201'
          && !isCashbookCashAccount(categoryAccount)));
    if (!validCategoryAccount) {
      return res.status(400).json({ error: 'Choose an active expense or non-cash asset purchase category.' });
    }
    if (!payableAccount || payableAccount.is_postable === false || payableAccount.category !== 'Liability'
      || !/payable/i.test(String(payableAccount.account_type || ''))) {
      throw new Error('Chart of Accounts code 2001 must be an active Accounts Payable account.');
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const currentResult = await client.query(
        `SELECT pr.*, s.name AS supplier_name
         FROM public.purchase_receipts pr
         LEFT JOIN public.suppliers s ON s.id = pr.supplier_id
         WHERE pr.id = $1 AND pr.purchase_type = 'ACCOUNTING'
         FOR UPDATE OF pr`,
        [purchaseId]
      );
      const current = currentResult.rows[0];
      if (!current) {
        throw Object.assign(new Error('Accountant purchase record not found.'), { statusCode: 404 });
      }
      const closure = await lockAndGetPurchaseDayClosure(client, purchase.transaction_date);
      const lateEntry = normalizePurchaseLateEntry({
        transactionDate: purchase.transaction_date,
        today: kampalaDate(),
        dayClosed: closure.is_closed === true,
        reason: purchase.late_entry_reason,
        actor: req.cashbookActor,
        approved: purchase.late_entry_approved,
      });
      await assertPurchaseAccountingPeriodOpen(client, purchase.transaction_date);
      if (purchase.total_amount_cents < Math.round(Number(current.amount_paid || 0) * 100)) {
        throw Object.assign(new Error('The purchase total cannot be lower than the amount already paid.'), { statusCode: 409 });
      }

      const journalResult = await client.query(
        `SELECT id FROM public.journal_entries
         WHERE source_transaction = $1 AND status = 'Posted' AND reversal_of IS NULL
         ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [`ACCOUNTANT-PUR-${purchaseId}`]
      );
      const originalJournal = journalResult.rows[0];
      if (!originalJournal) {
        throw Object.assign(new Error('The purchase has no active posted journal entry and cannot be edited.'), { statusCode: 409 });
      }

      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `supplier-name:${purchase.supplier.toLowerCase()}`,
      ]);
      let supplierResult = await client.query(
        'SELECT id FROM public.suppliers WHERE LOWER(name) = LOWER($1) ORDER BY id LIMIT 1',
        [purchase.supplier]
      );
      if (!supplierResult.rows.length) {
        supplierResult = await client.query(
          `INSERT INTO public.suppliers (name) VALUES ($1)
           ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
           RETURNING id`,
          [purchase.supplier]
        );
      }

      const actor = req.cashbookActor;
      const reversalDate = kampalaDate();
      const reason = `Accountant purchase edited (${purchase.request_key}).`;
      const reversal = await reverseJournalEntry({
        journalEntryId: originalJournal.id,
        reversalDate,
        reason,
        actor: actor.name,
        actorStaffId: actor.id,
        queryable: client,
      });

      await client.query(
        `UPDATE public.purchase_receipts
         SET supplier_id = $2, receipt_number = $3, total_amount = $4,
             business_date = $5, transaction_date = $5,
             late_entry = $6, late_entry_reason = $7,
             late_entry_approved_by_staff_id = $8,
             late_entry_approved_by = $9, late_entry_approved_at = $10,
             notes = $11, description = $12, accounting_category_code = $13
         WHERE id = $1`,
        [
          purchaseId,
          supplierResult.rows[0].id,
          purchase.invoice_number,
          purchase.total_amount_cents / 100,
          purchase.purchase_date,
          lateEntry.late_entry,
          lateEntry.late_entry_reason,
          lateEntry.approved_by_staff_id,
          lateEntry.approved_by,
          lateEntry.approved_at,
          purchase.notes,
          purchase.description,
          purchase.accounting_category_code,
        ]
      );
      const replacementJournal = await createJournalEntry({
        entryDate: purchase.transaction_date,
        description: `Purchase from ${purchase.supplier}: ${purchase.description}`,
        sourceTransaction: `ACCOUNTANT-PUR-${purchaseId}`,
        postedBy: actor.name,
        postedByStaffId: actor.id,
        reference: `INV-PUR-${purchaseId}-EDIT-${randomUUID()}`,
        lines: buildAccountantPurchaseJournalLines(
          purchase.total_amount_cents / 100,
          categoryAccount,
          payableAccount
        ),
        queryable: client,
      });
      await client.query(
        `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
         VALUES ('accountant_purchase', $1, 'edited', $2, $3)`,
        [purchaseId, actor.name, JSON.stringify({
          before: {
            supplier: current.supplier_name,
            receipt_number: current.receipt_number,
            total_amount: Number(current.total_amount),
            business_date: current.business_date,
            description: current.description,
            accounting_category_code: current.accounting_category_code,
          },
          after: {
            supplier: purchase.supplier,
            receipt_number: purchase.invoice_number,
            total_amount: purchase.total_amount_cents / 100,
            business_date: purchase.purchase_date,
            description: purchase.description,
            accounting_category_code: purchase.accounting_category_code,
          },
          amount_paid_preserved: Number(current.amount_paid || 0),
          reversal_reference: reversal.reversal.reference,
          replacement_reference: replacementJournal.reference,
        })]
      );
      await enqueueCacheInvalidation({
        queryable: client,
        groups: ['accounting-reports', 'historical-summary', 'daily-summary', 'accountant-today', 'monthly-profit'],
        payload: { source: 'accountant-purchase-edit', purchaseId },
        eventKey: `accountant-purchase-edit:${purchaseId}:${replacementJournal.id}`,
      });
      await client.query('COMMIT');
      const amountPaid = Number(current.amount_paid || 0);
      res.json({
        success: true,
        purchase: {
          id: purchaseId,
          total_amount: purchase.total_amount_cents / 100,
          amount_paid: amountPaid,
          outstanding_balance: Math.max(0, purchase.total_amount_cents / 100 - amountPaid),
          status: accountantPurchasePaymentStatus(purchase.total_amount_cents / 100, amountPaid),
        },
      });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    sendCashbookError(res, error, 'Could not edit the purchase.');
  }
});

router.delete('/purchases/:id', authenticateCashbookActor, async (req, res) => {
  if (!getCashbookActorCapabilities(req.cashbookActor).can_create) {
    return res.status(403).json({ error: 'You do not have permission to delete purchases.' });
  }
  const purchaseId = Number(req.params.id);
  const reason = String(req.body?.reason || '').trim();
  if (!Number.isSafeInteger(purchaseId) || purchaseId <= 0) {
    return res.status(400).json({ error: 'Choose a valid purchase record.' });
  }
  if (!reason || reason.length > 1000) {
    return res.status(400).json({ error: 'A deletion reason of 1000 characters or fewer is required.' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const currentResult = await client.query(
      `SELECT pr.*, s.name AS supplier_name
       FROM public.purchase_receipts pr
       LEFT JOIN public.suppliers s ON s.id = pr.supplier_id
       WHERE pr.id = $1 AND pr.purchase_type = 'ACCOUNTING'
       FOR UPDATE OF pr`,
      [purchaseId]
    );
    const current = currentResult.rows[0];
    if (!current) {
      throw Object.assign(new Error('Accountant purchase record not found.'), { statusCode: 404 });
    }
    const unhandledPayments = await client.query(
      `SELECT id FROM public.cashbook_transactions
       WHERE purchase_receipt_id = $1
         AND status NOT IN ('Posted', 'Approved', 'Reversed', 'Rejected')
       FOR UPDATE`,
      [purchaseId]
    );
    if (unhandledPayments.rows.length) {
      throw Object.assign(new Error('This purchase has a payment awaiting processing. Resolve it before deleting the purchase.'), { statusCode: 409 });
    }
    const journalResult = await client.query(
      `SELECT id FROM public.journal_entries
       WHERE source_transaction = $1 AND status = 'Posted' AND reversal_of IS NULL
       ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [`ACCOUNTANT-PUR-${purchaseId}`]
    );
    const originalJournal = journalResult.rows[0];
    if (!originalJournal) {
      throw Object.assign(new Error('The purchase has no active posted journal entry and cannot be deleted.'), { statusCode: 409 });
    }

    const actor = req.cashbookActor;
    const reversalDate = kampalaDate();
    const paymentResult = await client.query(
      `SELECT id FROM public.cashbook_transactions
       WHERE purchase_receipt_id = $1 AND status IN ('Posted', 'Approved')
       ORDER BY id FOR UPDATE`,
      [purchaseId]
    );
    const paymentReversals = [];
    for (const payment of paymentResult.rows) {
      const paymentReversal = await reverseCashbookTransaction(
        payment.id,
        reversalDate,
        `Purchase voided: ${reason}`,
        actor,
        client
      );
      paymentReversals.push({
        transaction_id: payment.id,
        reversal_reference: paymentReversal.reversal.reference,
      });
    }
    const purchaseReversal = await reverseJournalEntry({
      journalEntryId: originalJournal.id,
      reversalDate,
      reason: `Accountant purchase voided: ${reason}`,
      actor: actor.name,
      actorStaffId: actor.id,
      queryable: client,
    });
    await client.query(
      `UPDATE public.purchase_receipts
       SET purchase_type = 'ACCOUNTING_VOIDED', amount_paid = 0
       WHERE id = $1`,
      [purchaseId]
    );
    await client.query(
      `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
       VALUES ('accountant_purchase', $1, 'voided', $2, $3)`,
      [purchaseId, actor.name, JSON.stringify({
        supplier: current.supplier_name,
        total_amount: Number(current.total_amount),
        reason,
        reversal_reference: purchaseReversal.reversal.reference,
        payment_reversals: paymentReversals,
      })]
    );
    await enqueueCacheInvalidation({
      queryable: client,
      groups: ['accounting-reports', 'historical-summary', 'daily-summary', 'accountant-today', 'monthly-profit'],
      payload: { source: 'accountant-purchase-void', purchaseId },
      eventKey: `accountant-purchase-void:${purchaseId}:${purchaseReversal.reversal.id}`,
    });
    await client.query('COMMIT');
    res.json({ success: true, id: purchaseId });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendCashbookError(res, error, 'Could not delete the purchase.');
  } finally {
    if (client) client.release();
  }
});

router.get('/purchases', authenticateCashbookActor, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const start = req.query.start ? String(req.query.start) : null;
  const end = req.query.end ? String(req.query.end) : null;
  if ((start && !isValidAccountingDate(start)) || (end && !isValidAccountingDate(end)) || (start && end && start > end)) {
    return res.status(400).json({ error: 'Choose a valid purchase date range.' });
  }
  if (Boolean(start) !== Boolean(end)) {
    return res.status(400).json({ error: 'Provide both start and end dates.' });
  }

  try {
    const params = [start, end];
    const [accountingPurchases, legacyPurchases] = await Promise.all([
      pool.query(
        `SELECT pr.id, pr.business_date::text AS purchase_date,
                COALESCE(pr.transaction_date, pr.business_date)::text AS transaction_date,
                pr.recorded_at, pr.late_entry, pr.late_entry_reason,
                pr.late_entry_approved_by_staff_id, pr.late_entry_approved_by,
                pr.late_entry_approved_at, s.name AS supplier,
                pr.description, pr.accounting_category_code, coa.name AS category_name,
                pr.total_amount, pr.amount_paid,
                GREATEST(pr.total_amount - pr.amount_paid, 0) AS outstanding_balance,
                CASE WHEN pr.total_amount - pr.amount_paid <= 0 THEN 'Paid'
                     WHEN pr.amount_paid > 0 THEN 'Partially Paid' ELSE 'Unpaid' END AS status,
                pr.receipt_number AS invoice_number, pr.notes, pr.created_by,
                pr.created_by_staff_id, 'ACCOUNTING' AS source,
                COALESCE(payment_history.payments, '[]'::json) AS payments
         FROM public.purchase_receipts pr
         LEFT JOIN public.suppliers s ON s.id = pr.supplier_id
         LEFT JOIN public.chart_of_accounts coa ON coa.code = pr.accounting_category_code
         LEFT JOIN LATERAL (
           SELECT json_agg(
             json_build_object(
               'id', payment.id,
               'reference', payment.reference_number,
               'external_reference', payment.external_reference,
               'transaction_date', payment.transaction_date,
               'amount', payment.amount,
               'payment_method', payment.payment_method,
               'status', payment.status,
               'created_by', payment.created_by,
               'created_by_staff_id', payment.created_by_staff_id,
               'remaining_balance_after', GREATEST(pr.total_amount - payment.paid_after, 0)
             ) ORDER BY payment.transaction_date, payment.id
           ) AS payments
           FROM (
             SELECT cb.id, cb.reference_number, cb.external_reference, cb.transaction_date,
                    cb.amount, cb.payment_method, cb.status, cb.created_by, cb.created_by_staff_id,
                    SUM(CASE WHEN cb.status IN ('Posted', 'Approved') THEN cb.amount ELSE 0 END)
                      OVER (ORDER BY cb.transaction_date, cb.id) AS paid_after
             FROM public.cashbook_transactions cb
             WHERE cb.purchase_receipt_id = pr.id
           ) payment
         ) payment_history ON true
         WHERE pr.purchase_type = 'ACCOUNTING'
           AND ($1::date IS NULL OR pr.business_date BETWEEN $1::date AND $2::date)
         ORDER BY pr.business_date DESC, pr.id DESC`,
        params
      ),
      pool.query(
        `SELECT id, purchase_date::text AS purchase_date,
                purchase_date::text AS transaction_date,
                created_at AS recorded_at, false AS late_entry, NULL::text AS late_entry_reason,
                NULL::integer AS late_entry_approved_by_staff_id,
                NULL::text AS late_entry_approved_by, NULL::timestamptz AS late_entry_approved_at,
                supplier, NULL::text AS description,
                NULL::text AS accounting_category_code, NULL::text AS category_name,
                total_amount, NULL::numeric AS amount_paid, NULL::numeric AS outstanding_balance,
                'Legacy (payment status unavailable)' AS status, invoice_number, notes, created_by,
                NULL::integer AS created_by_staff_id, 'LEGACY' AS source, '[]'::json AS payments
         FROM public.purchases
         WHERE ($1::date IS NULL OR purchase_date BETWEEN $1::date AND $2::date)
         ORDER BY purchase_date DESC, id DESC`,
        params
      ),
    ]);
    res.json([...accountingPurchases.rows, ...legacyPurchases.rows]
      .sort((left, right) => right.purchase_date.localeCompare(left.purchase_date) || right.id - left.id));
  } catch (error) {
    sendCashbookError(res, error, 'Could not load purchase records.');
  }
});


router.post('/inventory-snapshots', async (req, res) => {
  const { snapshot_date, total_value, notes } = req.body;
  if (!snapshot_date || total_value === undefined) {
    return res.status(400).json({ error: 'snapshot_date and total_value are required' });
  }
  const user = req.user?.name || 'Accountant';
  try {
    await pool.query(
      `INSERT INTO inventory_snapshots (snapshot_date, total_value, notes, created_by)
       VALUES ($1, $2, $3, $4)`,
      [req.businessDate || snapshot_date, total_value, notes || null, user]
    );
    res.status(201).json({ success: true });
  } catch (err) {
    console.error(' POST /inventory-snapshots error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

 
router.get('/inventory-snapshots', async (req, res) => {
  const { date, latest } = req.query;
  try {
    if (latest === 'true') {
      const result = await pool.query(
        `SELECT * FROM inventory_snapshots ORDER BY snapshot_date DESC LIMIT 1`
      );
      return res.json(result.rows[0] || null);
    }
    if (date) {
      const result = await pool.query(
        `SELECT * FROM inventory_snapshots WHERE snapshot_date = $1 ORDER BY snapshot_date DESC`,
        [date]
      );
      return res.json(result.rows[0] || null);
    }
    const result = await pool.query(`SELECT * FROM inventory_snapshots ORDER BY snapshot_date DESC`);
    res.json(result.rows);
  } catch (err) {
    console.error('GET /inventory-snapshots error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── 18. REPORT: INCOME STATEMENT ───────────────────────────────────────────
router.post('/reports/income-statement', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  const { startDate, endDate, startTime, endTime } = req.body;
  if (!startDate || !endDate) {
    return res.status(400).json({ error: 'startDate and endDate are required' });
  }
  try {
    const report = await getIncomeStatement(startDate, endDate, startTime || null, endTime || null);
    res.json(report);
  } catch (err) {
    console.error(' POST /reports/income-statement error:', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// ─── 19. REPORT: BALANCE SHEET ───────────────────────────────────────────────
router.post('/reports/balance-sheet', async (req, res) => {
  const { asOfDate, startTime, endTime } = req.body;
  if (!asOfDate) {
    return res.status(400).json({ error: 'asOfDate is required' });
  }
  try {
    const report = await getBalanceSheet(asOfDate, startTime || null, endTime || null);
    res.json(report);
  } catch (err) {
    console.error('POST /reports/balance-sheet error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── 20. ACCOUNTING FOUNDATION ROUTES ───────────────────────────────────────
function isValidAccountingDate(value) {
  const date = String(value || '');
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(date)
    && Number.isFinite(parsed.getTime())
    && parsed.toISOString().slice(0, 10) === date;
}

function cashbookDateRange(query) {
  const endDate = String(query.endDate || kampalaDate());
  const startDate = String(query.startDate || `${endDate.slice(0, 7)}-01`);
  if (!isValidAccountingDate(startDate) || !isValidAccountingDate(endDate) || startDate > endDate) {
    throw Object.assign(new Error('Choose a valid cashbook date range.'), { statusCode: 400 });
  }
  return { startDate, endDate };
}

function sendCashbookError(res, error, fallback) {
  if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
  console.error(`${fallback}:`, error.message);
  return res.status(500).json({ error: fallback });
}

function cashbookTransactionId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

router.get('/accounting/cashbook', async (req, res) => {
  try {
    const { startDate, endDate } = cashbookDateRange(req.query);
    await syncConfirmedCashierSales({ startDate, endDate });
    const result = await getCashbookData({
      startDate,
      endDate,
      accountCode: req.query.accountCode || '',
      search: req.query.search || '',
      page: req.query.page,
      limit: req.query.limit,
    });
    res.json({
      ...result,
      capabilities: getCashbookActorCapabilities(req.cashbookActor),
    });
  } catch (error) {
    sendCashbookError(res, error, 'Could not load the cashbook.');
  }
});

router.post('/accounting/cashbook', async (req, res) => {
  if (!getCashbookActorCapabilities(req.cashbookActor).can_post_cashbook) {
    return res.status(403).json({ error: 'You do not have permission to create cashbook transactions.' });
  }
  try {
    const result = await createCashbookTransaction(
      req.body || {},
      req.cashbookActor,
      null,
      { cashbookOnly: true }
    );
    res.status(result.duplicate ? 200 : 201).json(result);
  } catch (error) {
    sendCashbookError(res, error, 'Could not create the cashbook transaction.');
  }
});

router.get('/accounting/transfers/options', authenticateCashbookActor, async (req, res) => {
  if (!getCashbookActorCapabilities(req.cashbookActor).can_create) {
    return res.status(403).json({ error: 'You do not have permission to transfer funds between accounts.' });
  }
  try {
    const accounts = (await listAccounts()).filter(isEligibleInternalTransferAccount);
    res.json({ accounts });
  } catch (error) {
    sendCashbookError(res, error, 'Could not load eligible transfer accounts.');
  }
});

router.post('/accounting/transfers', authenticateCashbookActor, async (req, res) => {
  if (!getCashbookActorCapabilities(req.cashbookActor).can_create) {
    return res.status(403).json({ error: 'You do not have permission to transfer funds between accounts.' });
  }
  try {
    const result = await createAccountTransactionJournalEntry({
      requestId: req.body?.request_id,
      transactionType: 'Transfer',
      amount: req.body?.amount,
      sourceAccountCode: req.body?.source_account_code,
      destinationAccountCode: req.body?.destination_account_code,
      transactionDate: req.body?.transaction_date,
      description: req.body?.description,
      referenceNumber: req.body?.reference_number,
      postedBy: req.cashbookActor.name,
    });
    await invalidateCacheGroups(['daily-summary', 'accountant-today', 'accounting-reports', 'historical-summary']);
    res.status(result.duplicate ? 200 : 201).json(result);
  } catch (error) {
    sendCashbookError(res, error, 'Could not post the account transfer.');
  }
});

router.post('/accounting/cashbook/:id/allocate-supplier-invoice', async (req, res) => {
  if (!getCashbookActorCapabilities(req.cashbookActor).can_create) {
    return res.status(403).json({ error: 'You do not have permission to allocate supplier payments.' });
  }
  const id = cashbookTransactionId(req.params.id);
  if (!id) return res.status(400).json({ error: 'A valid cashbook transaction is required.' });
  try {
    const result = await allocateCashbookSupplierReceipt(
      id,
      req.body?.purchase_receipt_id,
      req.cashbookActor
    );
    res.json(result);
  } catch (error) {
    sendCashbookError(res, error, 'Could not allocate the supplier payment.');
  }
});

router.put('/accounting/cashbook/:id', async (req, res) => {
  const id = cashbookTransactionId(req.params.id);
  if (!id) return res.status(400).json({ error: 'A valid cashbook transaction is required.' });
  try {
    const transaction = await updateCashbookTransaction(
      id,
      req.body || {},
      req.cashbookActor,
      { cashbookOnly: true }
    );
    res.json({ transaction });
  } catch (error) {
    sendCashbookError(res, error, 'Could not update the cashbook transaction.');
  }
});

router.post('/accounting/cashbook/:id/reverse', async (req, res) => {
  if (!getCashbookActorCapabilities(req.cashbookActor).can_reverse) {
    return res.status(403).json({ error: 'Only a manager or director can reverse cashbook transactions.' });
  }
  const id = cashbookTransactionId(req.params.id);
  if (!id) return res.status(400).json({ error: 'A valid cashbook transaction is required.' });
  try {
    const result = await reverseCashbookTransaction(
      id,
      req.body?.reversal_date,
      req.body?.reason,
      req.cashbookActor
    );
    res.json(result);
  } catch (error) {
    sendCashbookError(res, error, 'Could not reverse the cashbook transaction.');
  }
});

router.get('/accounting/cashbook/reconciliations', async (req, res) => {
  const date = String(req.query.date || kampalaDate());
  if (!isValidAccountingDate(date)) {
    return res.status(400).json({ error: 'Choose a valid reconciliation date.' });
  }
  try {
    const result = await getCashbookReconciliations(date);
    res.json({
      ...result,
      capabilities: getCashbookActorCapabilities(req.cashbookActor),
    });
  } catch (error) {
    sendCashbookError(res, error, 'Could not load daily reconciliations.');
  }
});

router.post('/accounting/cashbook/reconciliations', async (req, res) => {
  if (!getCashbookActorCapabilities(req.cashbookActor).can_reconcile) {
    return res.status(403).json({ error: 'You do not have permission to reconcile cashbook accounts.' });
  }
  try {
    const reconciliation = await saveCashbookReconciliation(req.body || {}, req.cashbookActor);
    res.status(201).json({ reconciliation });
  } catch (error) {
    sendCashbookError(res, error, 'Could not save the daily reconciliation.');
  }
});

router.get('/accounting/cashbook/audit-trail', async (req, res) => {
  try {
    res.json(await getCashbookAuditTrail({
      page: req.query.page,
      limit: req.query.limit,
      search: req.query.search,
    }));
  } catch (error) {
    sendCashbookError(res, error, 'Could not load the cashbook audit trail.');
  }
});

router.get('/accounting/overview', async (req, res) => {
  try {
    const today = req.businessDate || kampalaDate();
    const [trial, income, cashFlow, accounts] = await Promise.all([
      getTrialBalance(today, today),
      getIncomeStatement('2000-01-01', today),
      getCashFlowStatement('2000-01-01', today),
      listAccounts(),
    ]);

    const accountMap = Object.fromEntries(accounts.map((account) => [account.code, account]));
    const cashAccount = accountMap['1001'];
    const profitAvailable = income.profitCalculationStatus === 'CALCULATED';
    const revenueTotal = income.totalRevenue;
    const expenseTotal = profitAvailable ? income.totalExpenses : null;

    res.json({
      accounts: accounts.length,
      cash_account: cashAccount,
      total_revenue: revenueTotal,
      total_expenses: expenseTotal,
      net_profit: profitAvailable ? income.netProfit : null,
      profit_calculation_status: income.profitCalculationStatus,
      trial_balance: trial,
      cash_flow: cashFlow,
    });
  } catch (err) {
    console.error('Accounting overview error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/accounting/chart-of-accounts', async (req, res) => {
  try {
    const accounts = await listAccounts({
      includeInactive: String(req.query.includeInactive || '').toLowerCase() === 'true',
    });
    res.json({ accounts });
  } catch (err) {
    console.error('Chart of accounts error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.post('/accounting/chart-of-accounts', async (req, res) => {
  const { code, name, category, account_type, normal_balance, description, created_by } = req.body;
  if (!code || !name || !category) {
    return res.status(400).json({ error: 'code, name, and category are required' });
  }

  try {
    const result = await pool.query(
      `INSERT INTO chart_of_accounts (code, name, category, account_type, normal_balance, description, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (code) DO UPDATE SET
         name = EXCLUDED.name,
         category = EXCLUDED.category,
         account_type = COALESCE(EXCLUDED.account_type, chart_of_accounts.account_type),
         normal_balance = COALESCE(EXCLUDED.normal_balance, chart_of_accounts.normal_balance),
         description = EXCLUDED.description,
         updated_at = NOW()
       RETURNING *`,
      [
        String(code),
        String(name),
        String(category),
        account_type || 'General',
        normal_balance || 'Debit',
        description || '',
        created_by || 'Accountant',
      ]
    );
    res.status(201).json({ account: result.rows[0] });
  } catch (err) {
    console.error('Create account error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/accounting/general-ledger', async (req, res) => {
  const { startDate, endDate, startTime, endTime } = req.query;
  const entryType = parseAccountingEntryType(req.query.entryType);
  if (!entryType) return res.status(400).json({ error: 'Select a valid accounting entry type.' });
  let pagination;
  try {
    pagination = parsePagination(req.query);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  try {
    await syncConfirmedCashierSales({ startDate, endDate });
    const params = [];
    const conditions = [`je.system_type = 'MAIN'`, `gl.account_code <> '4004'`];
    if (startDate && endDate) {
      params.push(startDate, endDate, startTime || null, endTime || null);
      conditions.push(`gl.entry_date BETWEEN $1 AND $2 AND ($3::time IS NULL OR gl.business_time >= $3::time) AND ($4::time IS NULL OR gl.business_time <= $4::time)`);
    }
    if (entryType !== 'all') {
      params.push(entryType);
      conditions.push(`(${accountingEntryTypeSql()}) = $${params.length}`);
    }
    if (pagination?.search) {
      params.push(toSearchPattern(pagination.search));
      conditions.push(`(gl.account_name ILIKE $${params.length} ESCAPE '!' OR gl.account_code ILIKE $${params.length} ESCAPE '!' OR gl.description ILIKE $${params.length} ESCAPE '!' OR gl.source_transaction ILIKE $${params.length} ESCAPE '!')`);
    }
    const whereClause = conditions.join(' AND ');
    let pageWindow;
    if (pagination) {
      const count = await pool.query(
        `SELECT COUNT(*) AS total_records FROM public.general_ledger gl JOIN public.journal_entries je ON je.id = gl.journal_entry_id WHERE ${whereClause}`,
        params
      );
      pageWindow = getPageWindow(Number(count.rows[0]?.total_records || 0), pagination);
    }
    const entries = await getGeneralLedger(
      startDate || null,
      endDate || null,
      startTime || null,
      endTime || null,
      pagination
        ? { ...pagination, entryType, limit: pageWindow.pageSize, offset: pageWindow.offset }
        : { entryType }
    );
    res.json({
      entries,
      ...(pageWindow ? { pagination: {
        totalRecords: pageWindow.totalRecords,
        currentPage: pageWindow.currentPage,
        totalPages: pageWindow.totalPages,
        pageSize: pageWindow.pageSize,
      } } : {}),
    });
  } catch (err) {
    console.error('General ledger error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── 21. ACCOUNTING JOURNAL ENTRIES ─────────────────────────────────────────

router.get('/accounting/journal-entries', async (req, res) => {
  const { startDate, endDate, startTime, endTime, limit } = req.query;
  const accountCode = String(req.query.accountCode || '').trim();
  const entryType = parseAccountingEntryType(req.query.entryType);
  if (!entryType) return res.status(400).json({ error: 'Select a valid accounting entry type.' });
  let pagination;
  try {
    pagination = parsePagination(req.query);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  try {
    await syncConfirmedCashierSales({ startDate, endDate });
    let journal;
    let pageWindow;
    if (pagination) {
      const params = [];
      const conditions = [`je.system_type = 'MAIN'`];
      if (startDate && endDate) {
        params.push(startDate, endDate, startTime || null, endTime || null);
        conditions.push(`je.entry_date BETWEEN $1 AND $2 AND ($3::time IS NULL OR je.business_time >= $3::time) AND ($4::time IS NULL OR je.business_time <= $4::time)`);
      }
      if (accountCode) {
        params.push(accountCode);
        conditions.push(`EXISTS (
          SELECT 1
          FROM public.general_ledger search_gl
          WHERE search_gl.journal_entry_id = je.id
            AND search_gl.account_code = $${params.length}
        )`);
      }
      if (pagination.search) {
        params.push(toSearchPattern(pagination.search));
        conditions.push(`(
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
        )`);
      }
      if (entryType !== 'all') {
        params.push(entryType);
        conditions.push(`(${accountingEntryTypeSql()}) = $${params.length}`);
      }
      const count = await pool.query(`SELECT COUNT(*) AS total_records FROM public.journal_entries je WHERE ${conditions.join(' AND ')}`, params);
      pageWindow = getPageWindow(Number(count.rows[0]?.total_records || 0), pagination);
      journal = await getJournalEntries({
        startDate: startDate || null,
        endDate: endDate || null,
        startTime: startTime || null,
        endTime: endTime || null,
        accountCode,
        search: pagination.search,
        entryType,
        sortBy: pagination.sortBy || 'entry_date',
        sortOrder: pagination.sortOrder,
        limit: pageWindow.pageSize,
        offset: pageWindow.offset,
      });
    } else {
      journal = await getJournalEntries({ startDate: startDate || null, endDate: endDate || null, startTime: startTime || null, endTime: endTime || null, entryType, limit: limit ? Number(limit) : null });
    }
    res.json({
      entries: journal,
      ...(pageWindow ? { pagination: {
        totalRecords: pageWindow.totalRecords,
        currentPage: pageWindow.currentPage,
        totalPages: pageWindow.totalPages,
        pageSize: pageWindow.pageSize,
      } } : {}),
    });
  } catch (err) {
    console.error('Journal entry fetch error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/accounting/historical-summary', async (req, res) => {
  const { startDate, endDate, startTime, endTime } = req.query;
  const validDate = (value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };
  const validTime = (value) => !value || /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  if (!validDate(startDate) || !validDate(endDate) || startDate > endDate
    || !validTime(startTime) || !validTime(endTime) || (startTime && endTime && startTime > endTime)) {
    return res.status(400).json({ error: 'A valid startDate and endDate range is required.' });
  }

  try {
    const key = buildCacheKey({
      resource: 'accountant-historical-summary-business-date-v2',
      businessDate: endDate,
      authorization: authorizationContext(req),
      filters: { startDate, endDate, startTime: startTime || null, endTime: endTime || null },
    });
    const cached = await cacheGet(key);
    if (cached !== null) {
      return res.json(cached);
    }

    const [dailyResult, expenseResult, pettyResult, journalEntries, cashFlow, ordersResult, creditsResult, settlementsResult, ticketsResult, shishaResult] = await Promise.all([
      pool.query(
        `SELECT COUNT(*) AS business_days,
                COALESCE(SUM(total_gross), 0) AS total_gross,
                COALESCE(SUM(total_cash), 0) AS total_cash,
                COALESCE(SUM(total_card), 0) AS total_card,
                COALESCE(SUM(total_mtn), 0) AS total_mtn,
                COALESCE(SUM(total_airtel), 0) AS total_airtel,
                COALESCE(SUM(total_credit), 0) AS total_credit,
                COALESCE(SUM(total_settled_credits), 0) AS credit_settlements,
                COALESCE(SUM(order_count), 0) AS order_count
         FROM public.daily_summary WHERE summary_date BETWEEN $1 AND $2`,
        [startDate, endDate]
      ),
      pool.query(
        `SELECT gl.account_code, gl.account_name,
                COALESCE(SUM(gl.debit - gl.credit), 0) AS amount
         FROM public.general_ledger gl
         JOIN public.journal_entries je ON je.id = gl.journal_entry_id AND je.system_type = 'MAIN'
         JOIN public.chart_of_accounts coa ON coa.code = gl.account_code
         WHERE coa.category = 'Expense' AND gl.entry_date BETWEEN $1 AND $2
           AND je.status IN ('Posted', 'Reversed')
           AND ($3::time IS NULL OR gl.business_time >= $3::time)
           AND ($4::time IS NULL OR gl.business_time <= $4::time)
         GROUP BY gl.account_code, gl.account_name ORDER BY gl.account_code`,
        [startDate, endDate, startTime || null, endTime || null]
      ),
      pool.query(
        `SELECT COALESCE(SUM(amount), 0) AS total_out
         FROM public.petty_cash
         WHERE direction = 'OUT' AND entry_date BETWEEN $1 AND $2
           AND ($3::time IS NULL OR (created_at AT TIME ZONE 'Africa/Kampala')::time >= $3::time)
           AND ($4::time IS NULL OR (created_at AT TIME ZONE 'Africa/Kampala')::time <= $4::time)`,
        [startDate, endDate, startTime || null, endTime || null]
      ),
      getJournalEntries({ startDate, endDate, startTime, endTime, limit: 500 }),
      getCashFlowStatement(startDate, endDate, startTime || null, endTime || null),
      pool.query(
        `SELECT o.id, o.table_name, o.staff_name, o.items, o.total, o.status,
                o.payment_method, o.payment_confirmed,
                COALESCE(o.timestamp, o.created_at) AS transaction_at
         FROM public.orders o
         WHERE COALESCE(o.business_date, (COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Kampala')::date)
             BETWEEN $1::date AND $2::date
           AND ($3::time IS NULL OR (COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Kampala')::time >= $3::time)
           AND ($4::time IS NULL OR (COALESCE(o.timestamp, o.created_at) AT TIME ZONE 'Africa/Kampala')::time <= $4::time)
         ORDER BY transaction_at DESC LIMIT 500`,
        [startDate, endDate, startTime || null, endTime || null]
      ),
      pool.query(
        `SELECT id, client_name, amount, amount_paid, status, created_at, paid_at, pay_by
         FROM public.credits
         WHERE COALESCE(business_date, (created_at AT TIME ZONE 'Africa/Kampala')::date) BETWEEN $1::date AND $2::date
           AND ($3::time IS NULL OR (created_at AT TIME ZONE 'Africa/Kampala')::time >= $3::time)
           AND ($4::time IS NULL OR (created_at AT TIME ZONE 'Africa/Kampala')::time <= $4::time)
         ORDER BY created_at DESC LIMIT 500`,
        [startDate, endDate, startTime || null, endTime || null]
      ),
      pool.query(
        `SELECT cs.id, cs.credit_id, cs.amount_paid, cs.method, cs.created_at, c.client_name
         FROM public.credit_settlements cs
         JOIN public.credits c ON c.id = cs.credit_id
         WHERE COALESCE(cs.business_date, (cs.created_at AT TIME ZONE 'Africa/Kampala')::date) BETWEEN $1::date AND $2::date
           AND ($3::time IS NULL OR (cs.created_at AT TIME ZONE 'Africa/Kampala')::time >= $3::time)
           AND ($4::time IS NULL OR (cs.created_at AT TIME ZONE 'Africa/Kampala')::time <= $4::time)
         ORDER BY cs.created_at DESC LIMIT 500`,
        [startDate, endDate, startTime || null, endTime || null]
      ),
      pool.query(
        `SELECT 'Kitchen' AS station, t.id, t.order_id, t.table_name, t.staff_name, t.total, t.status, t.created_at
         FROM public.kitchen_tickets t
         JOIN public.orders o ON o.id=t.order_id
         WHERE t.ticket_date BETWEEN $1 AND $2
           AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
           AND ($3::time IS NULL OR (t.created_at AT TIME ZONE 'Africa/Kampala')::time >= $3::time)
           AND ($4::time IS NULL OR (t.created_at AT TIME ZONE 'Africa/Kampala')::time <= $4::time)
         UNION ALL
         SELECT 'Bar' AS station, t.id, t.order_id, t.table_name, t.staff_name, t.total, t.status, t.created_at
         FROM public.barman_tickets t
         JOIN public.orders o ON o.id=t.order_id
         WHERE t.ticket_date BETWEEN $1 AND $2
           AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
           AND ($3::time IS NULL OR (t.created_at AT TIME ZONE 'Africa/Kampala')::time >= $3::time)
           AND ($4::time IS NULL OR (t.created_at AT TIME ZONE 'Africa/Kampala')::time <= $4::time)
         UNION ALL
         SELECT 'Barista' AS station, t.id, t.order_id, t.table_name, t.staff_name, t.total, t.status, t.created_at
         FROM public.barista_tickets t
         JOIN public.orders o ON o.id=t.order_id
         WHERE t.ticket_date BETWEEN $1 AND $2
           AND COALESCE(jsonb_array_length(o.original_order_ids), 0) = 0
           AND ($3::time IS NULL OR (t.created_at AT TIME ZONE 'Africa/Kampala')::time >= $3::time)
           AND ($4::time IS NULL OR (t.created_at AT TIME ZONE 'Africa/Kampala')::time <= $4::time)
         ORDER BY created_at DESC LIMIT 500`,
        [startDate, endDate, startTime || null, endTime || null]
      ),
      pool.query(
        `SELECT id, total_amount, amount_paid, outstanding_amount, order_status, created_at,
                shisha_waiter_id, assigned_chef_id
         FROM public.shisha_orders
         WHERE business_date BETWEEN $1::date AND $2::date
           AND ($3::time IS NULL OR (created_at AT TIME ZONE 'Africa/Kampala')::time >= $3::time)
           AND ($4::time IS NULL OR (created_at AT TIME ZONE 'Africa/Kampala')::time <= $4::time)
         ORDER BY created_at DESC LIMIT 500`,
        [startDate, endDate, startTime || null, endTime || null]
      ),
    ]);
    const shishaPaymentsResult = await pool.query(
      `SELECT p.id, p.order_id, p.payment_method, p.amount, p.transaction_id, p.notes,
              p.confirmed_by_name, p.confirmed_at, r.client_name, r.client_phone,
              w.name AS waiter_name
       FROM public.shisha_payments p
       JOIN public.shisha_orders o ON o.id=p.order_id
       JOIN public.shisha_staff w ON w.id=o.shisha_waiter_id
       LEFT JOIN public.shisha_payment_requests r ON r.id=p.payment_request_id
       WHERE p.business_date BETWEEN $1::date AND $2::date
         AND ($3::time IS NULL OR (p.confirmed_at AT TIME ZONE 'Africa/Kampala')::time >= $3::time)
         AND ($4::time IS NULL OR (p.confirmed_at AT TIME ZONE 'Africa/Kampala')::time <= $4::time)
       ORDER BY p.confirmed_at DESC LIMIT 500`,
      [startDate, endDate, startTime || null, endTime || null]
    );

    const daily = dailyResult.rows[0] || {};
    const response = {
      startDate,
      endDate,
      startTime: startTime || null,
      endTime: endTime || null,
      business_days: Number(daily.business_days || 0),
      sales: {
        total_gross: Number(daily.total_gross || 0),
        cash: Number(daily.total_cash || 0),
        card: Number(daily.total_card || 0),
        mtn: Number(daily.total_mtn || 0),
        airtel: Number(daily.total_airtel || 0),
        credit: Number(daily.total_credit || 0),
        credit_settlements: Number(daily.credit_settlements || 0),
        order_count: Number(daily.order_count || 0),
      },
      expenses: expenseResult.rows.map((row) => ({ ...row, amount: Number(row.amount || 0) })),
      petty_cash_out: Number(pettyResult.rows[0]?.total_out || 0),
      cash_flow: cashFlow,
      journal_entries: journalEntries,
      orders: ordersResult.rows,
      credits: creditsResult.rows,
      credit_settlements: settlementsResult.rows,
      station_tickets: ticketsResult.rows,
      shisha_orders: shishaResult.rows,
      shisha_payments: shishaPaymentsResult.rows,
    };
    await cacheSet(
      key,
      response,
      900,
      ['accounting-reports', 'historical-summary', 'daily-summary', 'credits']
    );
    res.json(response);
  } catch (err) {
    console.error('Historical accounting summary error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.post('/accounting/journal-entries/:id/reverse', async (req, res) => {
  const journalEntryId = Number(req.params.id);
  const { reversalDate, reason, actor } = req.body || {};
  if (!Number.isInteger(journalEntryId) || journalEntryId < 1) {
    return res.status(400).json({ error: 'A valid journal entry ID is required.' });
  }

  try {
    const result = await reverseJournalEntry({
      journalEntryId,
      reversalDate,
      reason,
      actor: req.user?.name || actor || 'Accountant',
    });
    res.status(201).json({ success: true, ...result });
  } catch (err) {
    console.error('Journal reversal error:', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.post('/accounting/backdated-expenses', async (req, res) => {
  const {
    amount,
    category,
    description,
    paymentAccountCode,
    transactionDate,
    businessTime,
    reason,
    postedBy,
    late_entry_approved: lateEntryApproved,
  } = req.body || {};
  try {
    const result = await postBackdatedExpense({
      amount,
      category,
      description,
      paymentAccountCode,
      transactionDate,
      businessTime,
      reason,
      actor: req.user?.name || postedBy || 'Accountant',
      actorRole: req.user?.role,
      actorStaffId: req.user?.id,
      lateEntryApproved,
    });
    res.status(201).json({ success: true, ...result });
  } catch (err) {
    console.error('Backdated expense posting error:', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.get('/accounting/trial-balance', cacheSuccessfulResponse({
  resource: 'accounting-trial-balance',
  ttlSeconds: 900,
  groups: ['accounting-reports', 'historical-summary'],
}), async (req, res) => {
  const { startDate, endDate, startTime, endTime } = req.query;
  if (!startDate || !endDate) {
    return res.status(400).json({ error: 'startDate and endDate are required' });
  }

  try {
    const trialBalance = await getTrialBalance(startDate, endDate, startTime || null, endTime || null);
    const totalDebits = trialBalance.reduce((sum, row) => sum + row.total_debit, 0);
    const totalCredits = trialBalance.reduce((sum, row) => sum + row.total_credit, 0);
    res.json({ startDate, endDate, trial_balance: trialBalance, total_debits: totalDebits, total_credits: totalCredits, imbalance: totalDebits - totalCredits });
  } catch (err) {
    console.error('Trial balance error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/accounting/income-statement', cacheSuccessfulResponse({
  resource: 'accounting-income-statement',
  ttlSeconds: 900,
  groups: ['accounting-reports', 'historical-summary'],
}), async (req, res) => {
  const { startDate, endDate, startTime, endTime } = req.query;
  if (!startDate || !endDate) {
    return res.status(400).json({ error: 'startDate and endDate are required' });
  }
  try {
    const report = await getIncomeStatement(startDate, endDate, startTime || null, endTime || null);
    res.json(report);
  } catch (err) {
    console.error('Income statement error:', err.message);
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

router.get('/accounting/balance-sheet', cacheSuccessfulResponse({
  resource: 'accounting-balance-sheet',
  ttlSeconds: 900,
  groups: ['accounting-reports', 'historical-summary'],
}), async (req, res) => {
  const { asOfDate, startTime, endTime } = req.query;
  if (!asOfDate) {
    return res.status(400).json({ error: 'asOfDate is required' });
  }
  try {
    const report = await getBalanceSheet(asOfDate, startTime || null, endTime || null);
    res.json(report);
  } catch (err) {
    console.error('Balance sheet error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/accounting/cash-flow', cacheSuccessfulResponse({
  resource: 'accounting-cash-flow',
  ttlSeconds: 900,
  groups: ['accounting-reports', 'historical-summary'],
}), async (req, res) => {
  const { startDate, endDate, startTime, endTime } = req.query;
  if (!startDate || !endDate) {
    return res.status(400).json({ error: 'startDate and endDate are required' });
  }
  try {
    const report = await getCashFlowStatement(startDate, endDate, startTime || null, endTime || null);
    res.json(report);
  } catch (err) {
    console.error('Cash flow statement error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.get('/accounting/accounts-receivable', async (req, res) => {
  const { startDate, endDate } = req.query;
  try {
    const params = [];
    const dateFilter = startDate && endDate
      ? ` WHERE COALESCE(c.business_date, (c.created_at AT TIME ZONE 'Africa/Kampala')::date)
          BETWEEN $1::date AND $2::date`
      : '';
    const creditDateFilter = startDate && endDate
      ? ` AND COALESCE(c.business_date, (c.created_at AT TIME ZONE 'Africa/Kampala')::date)
          BETWEEN $1::date AND $2::date`
      : '';
    if (startDate && endDate) params.push(startDate, endDate);
    const rows = await pool.query(
      `SELECT
         c.reference,
         c.customer_name,
         c.amount,
         COALESCE(c.amount_paid, 0) AS amount_paid,
         GREATEST(COALESCE(c.outstanding_balance, c.amount - COALESCE(c.amount_paid, 0)), 0) AS outstanding_balance,
         c.status,
         NULL::text AS due_date,
         c.created_at
       FROM public.accounts_receivable c ${dateFilter}
       UNION ALL
       SELECT COALESCE(c.cashier_queue_id::text, 'CREDIT-' || c.id::text) AS reference,
         c.client_name AS customer_name, c.amount, COALESCE(c.amount_paid, 0) AS amount_paid,
         GREATEST(c.amount - COALESCE(c.amount_paid, 0), 0) AS outstanding_balance,
         CASE WHEN c.amount - COALESCE(c.amount_paid, 0) <= 0 THEN 'Fully Settled'
              WHEN COALESCE(c.amount_paid, 0) > 0 THEN 'Partially Paid' ELSE 'Outstanding' END AS status,
         c.pay_by::text AS due_date, c.created_at
       FROM public.credits c
       WHERE c.status IN ('Approved', 'PartiallySettled', 'FullySettled')
       ${creditDateFilter}
      ORDER BY created_at DESC`,
      params
    );
    res.json({ entries: rows.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/accounting/accounts-payable', async (req, res) => {
  const { startDate, endDate } = req.query;
  try {
    const params = [];
    const dateFilter = startDate && endDate
      ? `WHERE COALESCE(c.business_date, (c.created_at AT TIME ZONE 'Africa/Kampala')::date)
          BETWEEN $1::date AND $2::date`
      : '';
    const purchaseDateFilter = startDate && endDate ? `AND pr.business_date BETWEEN $1 AND $2` : '';
    if (startDate && endDate) params.push(startDate, endDate);
    const rows = await pool.query(
      `SELECT c.reference, c.supplier_name, c.amount, c.amount_paid, c.outstanding_balance,
              c.status, c.due_date, c.payment_method, c.created_at, c.updated_at
       FROM public.accounts_payable c ${dateFilter}
       UNION ALL
      SELECT 'INV-PUR-' || pr.id::text AS reference, s.name AS supplier_name,
        pr.total_amount AS amount, COALESCE(pr.amount_paid, 0) AS amount_paid,
        GREATEST(pr.total_amount - COALESCE(pr.amount_paid, 0), 0) AS outstanding_balance,
        CASE WHEN pr.total_amount - COALESCE(pr.amount_paid, 0) <= 0 THEN 'Fully Paid'
             WHEN COALESCE(pr.amount_paid, 0) > 0 THEN 'Partially Paid' ELSE 'Unpaid' END AS status,
        NULL::date AS due_date, pr.payment_method,
              pr.created_at, pr.created_at AS updated_at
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
       WHERE pr.total_amount > 0
         AND purchase_entry.status IS DISTINCT FROM 'Reversed'
         AND (
           LOWER(COALESCE(pr.payment_method, '')) LIKE '%credit%'
           OR LOWER(COALESCE(pr.payment_method, '')) LIKE '%payable%'
           OR LOWER(COALESCE(pr.payment_method, '')) LIKE '%supplier%'
         )
         AND NOT EXISTS (
           SELECT 1 FROM public.accounts_payable existing
           WHERE existing.reference = 'INV-PUR-' || pr.id::text
         )
         ${purchaseDateFilter}
       ORDER BY created_at DESC`,
      params
    );
    res.json({ entries: rows.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/accounting/periods', async (req, res) => {
  try {
    const rows = await pool.query(`SELECT * FROM accounting_periods ORDER BY start_date DESC`);
    res.json({ periods: rows.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/accounting/periods', async (req, res) => {
  const { period_name, start_date, end_date, status = 'Open', created_by = 'Accountant' } = req.body;
  if (!period_name || !start_date || !end_date) {
    return res.status(400).json({ error: 'period_name, start_date, and end_date are required' });
  }
  if (!['Open', 'Closed'].includes(status)) {
    return res.status(400).json({ error: "Period status must be 'Open' or 'Closed'." });
  }
  try {
    const existing = await pool.query(
      `SELECT id, status FROM accounting_periods WHERE period_name = $1 LIMIT 1`,
      [period_name]
    );
    if (existing.rows[0]?.status === 'Closed') {
      return res.status(409).json({ error: 'Closed accounting periods cannot be edited or reopened through this endpoint. A controlled, authorized reopening process is required.' });
    }

    const result = await pool.query(
      `INSERT INTO accounting_periods (period_name, start_date, end_date, status, created_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (period_name) DO UPDATE SET
         start_date = EXCLUDED.start_date,
         end_date = EXCLUDED.end_date,
         status = EXCLUDED.status,
         created_by = EXCLUDED.created_by
       RETURNING *`,
      [period_name, start_date, end_date, status, created_by]
    );
    await pool.query(
      `INSERT INTO public.accounting_audit_log (entity_type, entity_id, action, actor, details)
       VALUES ('accounting_period', $1, $2, $3, $4)`,
      [result.rows[0].id, existing.rows.length ? 'period_updated' : 'period_created', created_by || 'Accountant', JSON.stringify({ period_name, start_date, end_date, status })]
    );
    res.status(201).json({ period: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/accounting/audit-trail', async (req, res) => {
  let pagination;
  try {
    pagination = parsePagination(req.query);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  try {
    const result = pagination
      ? await getAuditTrail({
        limit: pagination.pageSize,
        offset: (pagination.page - 1) * pagination.pageSize,
        search: pagination.search,
        startDate: req.query.startDate,
        endDate: req.query.endDate,
      })
      : await getAuditTrail();
    const pageWindow = pagination ? getPageWindow(result.totalRecords, pagination) : null;
    if (pageWindow && pageWindow.offset !== (pagination.page - 1) * pagination.pageSize) {
      const corrected = await getAuditTrail({ limit: pageWindow.pageSize, offset: pageWindow.offset, search: pagination.search });
      return res.json({ entries: corrected.entries, pagination: {
        totalRecords: pageWindow.totalRecords,
        currentPage: pageWindow.currentPage,
        totalPages: pageWindow.totalPages,
        pageSize: pageWindow.pageSize,
      } });
    }
    res.json({
      entries: pagination ? result.entries : result,
      ...(pageWindow ? { pagination: {
        totalRecords: pageWindow.totalRecords,
        currentPage: pageWindow.currentPage,
        totalPages: pageWindow.totalPages,
        pageSize: pageWindow.pageSize,
      } } : {}),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/accounting/sales', async (req, res) => {
  const { amount, discountAmount = 0, department, station, paymentMethod = 'Cash', settlementStatus = 'Pending', description, sourceTransaction, postedBy, entryDate } = req.body;
  if (!amount || Number(amount) <= 0) {
    return res.status(400).json({ error: 'Valid sale amount is required' });
  }
  let revenueAccountCode;
  try {
    revenueAccountCode = resolveRevenueAccountCode(department || station);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  try {
    const entry = await createSalesJournalEntry({
      amount,
      discountAmount,
      paymentMethod,
      settlementStatus,
      revenueAccountCode,
      description,
      sourceTransaction,
      postedBy,
      entryDate,
    });
    res.status(201).json({ success: true, entry });
  } catch (err) {
    console.error('Accounting sale sync error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

export default router;