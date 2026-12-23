import test from 'node:test';
import assert from 'node:assert/strict';

import { assertReversalDateNotBeforeEntryDate } from '../helpers/accounting.js';

test('journal reversal date cannot precede the original entry date', () => {
  assert.doesNotThrow(() => assertReversalDateNotBeforeEntryDate('2026-12-23', '2026-12-23'));
  assert.doesNotThrow(() => assertReversalDateNotBeforeEntryDate('2026-12-24', '2026-12-23'));
  assert.throws(
    () => assertReversalDateNotBeforeEntryDate('2026-12-22', '2026-12-23'),
    {
      statusCode: 400,
      message: 'The reversal date cannot be earlier than the original entry date (2026-12-23).',
    }
  );
});
