import assert from 'node:assert/strict';
import test from 'node:test';
import { getSystemBusinessContext } from '../helpers/systemBusinessDate.js';
import { getLiveBusinessDate } from '../helpers/businessDateFormat.js';

test('persists the active unclosed date so later requests do not roll forward', async () => {
  const statements = [];
  let contextReadCount = 0;
  const queryable = {
    async query(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM public.system_business_context')) {
        contextReadCount += 1;
        return contextReadCount === 1
          ? { rows: [] }
          : { rows: [{
            business_date: '2026-12-26',
            is_manual_override: false,
            prior_open_business_date: null,
          }] };
      }
      if (sql.includes('FROM public.daily_summary')) {
        return { rows: [{ business_date: '2026-12-26' }] };
      }
      if (sql.includes('INSERT INTO public.system_business_context')) return { rows: [] };
      if (sql.includes('UPDATE public.system_business_context')) return { rows: [] };
      throw new Error(`Unexpected business-date query: ${sql}`);
    },
  };

  const context = await getSystemBusinessContext(queryable);
  const subsequentContext = await getSystemBusinessContext(queryable);

  assert.equal(context.businessDate, '2026-12-26');
  assert.equal(subsequentContext.businessDate, '2026-12-26');
  const insert = statements.find(({ sql }) => sql.includes('INSERT INTO public.system_business_context'));
  assert.ok(insert);
  assert.deepEqual(insert.params, ['2026-12-26']);
});

test('restores a prior unclosed day if the live date advanced without closure', async () => {
  const liveDate = getLiveBusinessDate();
  const previousDate = '2026-12-26';
  const statements = [];
  const queryable = {
    async query(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM public.system_business_context')) {
        return { rows: [{
          business_date: liveDate,
          is_manual_override: false,
          prior_open_business_date: previousDate,
        }] };
      }
      if (sql.includes('UPDATE public.system_business_context')) {
        return {
          rows: [{
            business_date: previousDate,
            is_manual_override: false,
            prior_open_business_date: null,
          }],
        };
      }
      throw new Error(`Unexpected business-date query: ${sql}`);
    },
  };

  const context = await getSystemBusinessContext(queryable);

  assert.equal(context.businessDate, previousDate);
  const correction = statements.find(({ sql }) => sql.includes('UPDATE public.system_business_context'));
  assert.deepEqual(correction.params, [previousDate, liveDate]);
});
