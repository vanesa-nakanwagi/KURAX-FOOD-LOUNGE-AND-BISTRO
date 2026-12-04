import crypto from 'node:crypto';
import pool from '../db.js';
import { invalidateCacheGroups } from '../utils/cache.js';
import { isRedisReady } from '../config/redis.js';

export async function ensureCacheOutboxSchema(db = pool) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS public.cache_invalidation_outbox (
      id BIGSERIAL PRIMARY KEY,
      event_key TEXT NOT NULL UNIQUE,
      cache_groups TEXT[] NOT NULL,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      lease_owner TEXT,
      lease_until TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      processed_at TIMESTAMPTZ,
      next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.query(`
    CREATE INDEX IF NOT EXISTS idx_cache_outbox_pending
    ON public.cache_invalidation_outbox (status, next_retry_at, id)
  `);
  await db.query(`
    CREATE INDEX IF NOT EXISTS idx_cache_outbox_completed_retention
    ON public.cache_invalidation_outbox (processed_at)
    WHERE status = 'completed'
  `);
  await db.query(`
    CREATE OR REPLACE FUNCTION public.enqueue_cache_invalidation_trigger()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    DECLARE
      record_id TEXT;
      group_name TEXT;
      groups TEXT[] := '{}';
      data JSONB;
    BEGIN
      IF TG_OP = 'DELETE' THEN
        data := to_jsonb(OLD);
      ELSE
        data := to_jsonb(NEW);
      END IF;
      record_id := COALESCE(data->>'id', data->>'record_id', '-');
      FOREACH group_name IN ARRAY TG_ARGV
      LOOP
        groups := array_append(groups, group_name);
      END LOOP;
      INSERT INTO public.cache_invalidation_outbox
        (event_key, cache_groups, payload)
      VALUES (
        'tx-' || txid_current()::text || ':' || TG_TABLE_NAME || ':' || TG_OP || ':' || record_id,
        groups,
        jsonb_build_object(
          'source', 'database-trigger',
          'table', TG_TABLE_NAME,
          'operation', TG_OP,
          'recordId', record_id
        )
      )
      ON CONFLICT (event_key) DO NOTHING;
      RETURN COALESCE(NEW, OLD);
    END;
    $$;
  `);

  const triggerMappings = [
    ['menus', ['menus', 'public-menus', 'menu-list', 'inventory-dashboard']],
    ['orders', ['orders', 'cashier-queue', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary']],
    ['cashier_queue', ['cashier-queue', 'orders', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary']],
    ['credits', ['credits', 'cashier-queue', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary']],
    ['credit_settlements', ['credits', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary']],
    ['daily_summary', ['daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary']],
    ['daily_summaries', ['daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary']],
    ['petty_cash', ['petty-cash', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary']],
    ['petty_cash_transactions', ['petty-cash', 'daily-summary', 'accountant-today', 'monthly-profit', 'accounting-reports', 'historical-summary']],
    ['monthly_expenses', ['monthly-profit', 'accounting-reports', 'historical-summary', 'daily-summary', 'accountant-today']],
    ['cashbook_transactions', ['accounting-reports', 'historical-summary', 'daily-summary', 'accountant-today', 'monthly-profit']],
    ['cashbook_reconciliations', ['accounting-reports', 'historical-summary', 'daily-summary', 'accountant-today']],
    ['journal_entries', ['accounting-reports', 'historical-summary', 'daily-summary', 'accountant-today', 'monthly-profit']],
    ['general_ledger', ['accounting-reports', 'historical-summary', 'daily-summary', 'accountant-today', 'monthly-profit']],
    ['inventory_items', ['inventory-dashboard', 'inventory-stock', 'inventory-reports', 'menu-list', 'menus']],
    ['inventory_transactions', ['inventory-dashboard', 'inventory-stock', 'inventory-reports', 'accounting-reports', 'historical-summary', 'monthly-profit']],
    ['inventory_adjustments', ['inventory-dashboard', 'inventory-stock', 'inventory-reports', 'accounting-reports', 'historical-summary', 'monthly-profit']],
    ['inventory_recipes', ['inventory-costing', 'inventory-reports', 'menu-list', 'menus']],
    ['recipe_ingredients', ['inventory-costing', 'inventory-reports', 'menu-list', 'menus']],
    ['inventory_waste', ['inventory-dashboard', 'inventory-stock', 'inventory-reports', 'accounting-reports', 'historical-summary', 'monthly-profit']],
    ['inventory_transfers', ['inventory-dashboard', 'inventory-stock', 'inventory-reports']],
    ['inventory_transfer_items', ['inventory-dashboard', 'inventory-stock', 'inventory-reports']],
    ['stock_counts', ['inventory-dashboard', 'inventory-stock', 'inventory-reports']],
    ['purchase_receipts', ['inventory-dashboard', 'inventory-stock', 'inventory-reports', 'accounting-reports', 'historical-summary']],
    ['purchases', ['inventory-dashboard', 'inventory-stock', 'inventory-reports', 'accounting-reports', 'historical-summary']],
    ['day_closings', ['day-status', 'daily-summary', 'accountant-today', 'cashier-queue', 'orders', 'credits', 'monthly-profit', 'accounting-reports', 'historical-summary']],
  ];

  for (const [tableName, groups] of triggerMappings) {
    const argumentsSql = groups.map((group) => `'${group.replaceAll("'", "''")}'`).join(', ');
    await db.query(`
      DO $$
      BEGIN
        IF to_regclass('public.${tableName}') IS NOT NULL THEN
          DROP TRIGGER IF EXISTS cache_invalidation_after_mutation ON public.${tableName};
          CREATE TRIGGER cache_invalidation_after_mutation
          AFTER INSERT OR UPDATE OR DELETE ON public.${tableName}
          FOR EACH ROW EXECUTE FUNCTION public.enqueue_cache_invalidation_trigger(${argumentsSql});
        END IF;
      END;
      $$;
    `).catch((error) => {
      console.error(`[cache-outbox] trigger setup failed table=${tableName}: ${error.message}`);
    });
  }
}

export async function enqueueCacheInvalidation({
  queryable,
  groups,
  payload = {},
  eventKey,
}) {
  const normalizedGroups = [...new Set((groups || []).filter(Boolean).map(String))];
  if (!normalizedGroups.length) return null;
  const key = eventKey || crypto.randomUUID();
  await queryable.query(
    `INSERT INTO public.cache_invalidation_outbox
       (event_key, cache_groups, payload)
     VALUES ($1, $2::text[], $3::jsonb)
     ON CONFLICT (event_key) DO NOTHING`,
    [key, normalizedGroups, JSON.stringify(payload)]
  );
  return key;
}

function retryDelayMs(attempts) {
  return Math.min(1000 * 2 ** Math.min(attempts, 6), 300000);
}

// Claims a batch in its own short transaction. The connection is returned to the
// pool before any further work, so the worker never holds two connections.
async function claimCacheOutboxEvents(workerId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const claimed = await client.query(
      `WITH candidate AS (
         SELECT id
         FROM public.cache_invalidation_outbox
         WHERE status IN ('pending', 'failed', 'processing')
           AND next_retry_at <= NOW()
           AND (lease_until IS NULL OR lease_until <= NOW())
         ORDER BY created_at, id
         LIMIT 10
         FOR UPDATE SKIP LOCKED
       )
       UPDATE public.cache_invalidation_outbox event
       SET status = 'processing',
           lease_owner = $1,
           lease_until = NOW() + INTERVAL '30 seconds',
           attempts = attempts + 1
       FROM candidate
       WHERE event.id = candidate.id
       RETURNING event.id, event.event_key, event.cache_groups, event.attempts`,
      [workerId]
    );
    await client.query('COMMIT');
    return claimed.rows;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function processCacheOutboxOnce() {
  const workerId = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    const events = await claimCacheOutboxEvents(workerId);

    let processed = 0;
    for (const event of events) {
      try {
        if (!isRedisReady()) {
          throw new Error('Redis unavailable');
        }
        const invalidated = await invalidateCacheGroups(event.cache_groups);
        if (!invalidated) {
          throw new Error('Redis cache invalidation failed');
        }
        await pool.query(
          `UPDATE public.cache_invalidation_outbox
           SET status = 'completed',
               processed_at = NOW(),
               lease_owner = NULL,
               lease_until = NULL,
               last_error = NULL
           WHERE id = $1 AND status = 'processing'`,
          [event.id]
        );
        processed += 1;
        console.log(`[cache-outbox] processed event=${event.event_key} groups=${event.cache_groups.join(',')}`);
      } catch (error) {
        const delay = retryDelayMs(event.attempts);
        await pool.query(
          `UPDATE public.cache_invalidation_outbox
           SET status = 'failed',
               last_error = $2,
               lease_owner = NULL,
               lease_until = NULL,
               next_retry_at = NOW() + ($3::integer * INTERVAL '1 millisecond')
           WHERE id = $1 AND status = 'processing'`,
          [event.id, error.message, delay]
        );
        console.error(`[cache-outbox] retry failed event=${event.event_key} attempt=${event.attempts} retryMs=${delay}: ${error.message}`);
      }
    }
    await pool.query(
      `DELETE FROM public.cache_invalidation_outbox
       WHERE status = 'completed'
         AND processed_at < NOW() - INTERVAL '90 days'`
    ).catch((error) => {
      console.warn(`[cache-outbox] retention cleanup failed: ${error.message}`);
    });
    return processed;
  } catch (error) {
    console.error(`[cache-outbox] worker failed: ${error.message}`);
    throw error;
  }
}

let outboxTimer = null;
let outboxRunning = false;

export function startCacheOutboxWorker(intervalMs = 2000) {
  if (outboxTimer) return outboxTimer;
  const run = () => {
    // Skip this tick if the previous run has not finished.
    if (outboxRunning) return;
    outboxRunning = true;
    processCacheOutboxOnce()
      .catch((error) => console.error(`[cache-outbox] polling failed: ${error.message}`))
      .finally(() => {
        outboxRunning = false;
      });
  };
  run();
  outboxTimer = setInterval(run, intervalMs);
  outboxTimer.unref();
  return outboxTimer;
}

export function stopCacheOutboxWorker() {
  if (!outboxTimer) return;
  clearInterval(outboxTimer);
  outboxTimer = null;
}
