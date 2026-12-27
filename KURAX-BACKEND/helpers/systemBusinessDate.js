import pool from '../db.js';
import {
  getBusinessDateMode,
  getLiveBusinessDate,
  getNextBusinessDate,
  isValidBusinessDate,
} from './businessDateFormat.js';

export { getLiveBusinessDate, isValidBusinessDate };

export async function getSystemBusinessContext(queryable = pool) {
  const result = await queryable.query(
    `SELECT system_context.business_date::text AS business_date,
            system_context.is_manual_override, system_context.updated_by, system_context.updated_at,
            (
              SELECT summary_date::text
              FROM public.daily_summary
              WHERE COALESCE(day_closed, false) = false
                AND summary_date < system_context.business_date
              ORDER BY summary_date DESC
              LIMIT 1
            ) AS prior_open_business_date
     FROM public.system_business_context system_context
     WHERE id = 1`
  );
  const liveDate = getLiveBusinessDate();
  const initialDate = result.rows[0]?.business_date || null;
  let context = result.rows[0] || {};
  let businessDate = initialDate || liveDate;

  if (!initialDate) {
    const activeDateResult = await queryable.query(
      `SELECT summary_date::text AS business_date
       FROM public.daily_summary
       WHERE COALESCE(day_closed, false) = false
         AND summary_date <= $1::date
       ORDER BY summary_date DESC
       LIMIT 1`,
      [liveDate]
    );
    businessDate = activeDateResult.rows[0]?.business_date || liveDate;
    if (!activeDateResult.rows[0]) {
      const liveClosure = await queryable.query(
        `SELECT COALESCE(day_closed, false) AS day_closed
         FROM public.daily_summary
         WHERE summary_date = $1`,
        [liveDate]
      );
      if (liveClosure.rows[0]?.day_closed) {
        businessDate = getNextBusinessDate(liveDate);
      }
    }
    await queryable.query(
      `INSERT INTO public.system_business_context
         (id, business_date, is_manual_override, updated_by, updated_at)
       VALUES (1, $1, false, 'System', NOW())
       ON CONFLICT (id) DO NOTHING`,
      [businessDate]
    );
    await queryable.query(
      `UPDATE public.system_business_context
       SET business_date = $1, is_manual_override = false, updated_by = 'System', updated_at = NOW()
       WHERE id = 1 AND business_date IS NULL`,
      [businessDate]
    );
    const initialized = await queryable.query(
      `SELECT business_date::text AS business_date, is_manual_override, updated_by, updated_at
       FROM public.system_business_context
       WHERE id = 1`
    );
    context = initialized.rows[0] || context;
    businessDate = context.business_date || businessDate;
  }

  if (initialDate && !context.is_manual_override && businessDate === liveDate) {
    const priorOpenDate = context.prior_open_business_date;
    if (priorOpenDate) {
      const correctedContext = await queryable.query(
        `UPDATE public.system_business_context
         SET business_date = $1, updated_by = 'System', updated_at = NOW()
         WHERE id = 1 AND business_date = $2 AND is_manual_override = false
         RETURNING business_date::text AS business_date, is_manual_override, updated_by, updated_at`,
        [priorOpenDate, businessDate]
      );
      if (correctedContext.rows[0]) {
        context = correctedContext.rows[0];
        businessDate = context.business_date;
      }
    }
  }

  return {
    businessDate,
    liveDate,
    mode: getBusinessDateMode(businessDate, liveDate, context.is_manual_override),
    updatedBy: context.updated_by || null,
    updatedAt: context.updated_at || null,
  };
}

export async function setSystemBusinessDate(date, updatedBy) {
  const liveDate = getLiveBusinessDate();
  if (date !== null && (!isValidBusinessDate(date) || date > liveDate)) {
    const error = new Error('Choose a valid business date that is not in the future.');
    error.statusCode = 400;
    throw error;
  }

  let storedDate = date || liveDate;
  if (storedDate === liveDate) {
    const closure = await pool.query(
      `SELECT COALESCE(day_closed, false) AS day_closed
       FROM public.daily_summary
       WHERE summary_date = $1`,
      [liveDate]
    );
    if (closure.rows[0]?.day_closed) {
      if (date === null) {
        storedDate = getNextBusinessDate(liveDate);
      } else {
        const error = new Error(`Business date ${liveDate} is already closed.`);
        error.statusCode = 409;
        throw error;
      }
    }
  }
  await pool.query(
    `UPDATE public.system_business_context
     SET business_date = $1, is_manual_override = $2, updated_by = $3, updated_at = NOW()
     WHERE id = 1`,
    [storedDate, Boolean(date && date < liveDate), updatedBy]
  );
  return getSystemBusinessContext();
}
