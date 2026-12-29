import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyOpeningInventoryLineToStock,
  assertOpeningInventoryCanPost,
  assertOpeningInventoryJournalCanReverse,
  assertOpeningInventoryItemsNotPosted,
  buildOpeningInventoryJournalLines,
  normalizeOpeningInventoryInput,
} from '../helpers/openingInventory.js';

test('opening inventory totals are calculated from positive, unique Kitchen, Bar, and Barista lines', () => {
  const batch = normalizeOpeningInventoryInput({
    business_date: '2026-12-28',
    equity_account_code: '3001',
    notes: 'Handover count',
    items: [
      { item_id: 1, quantity: '10.500', unit_cost: '1200.00', station: 'KITCHEN', location_id: 1 },
      { item_id: 2, quantity: '2', unit_cost: '5000', station: 'BAR', location_id: 2 },
    ],
  });

  assert.equal(batch.total_value, 22600);
  assert.equal(batch.items[0].line_value, 12600);
  assert.equal(batch.items[1].line_value, 10000);
});

test('opening inventory validation rejects duplicates and the separate Shisha station', () => {
  const base = {
    business_date: '2026-12-28',
    equity_account_code: '3001',
    notes: 'Handover count',
  };
  const line = { item_id: 1, quantity: 1, unit_cost: 100, station: 'KITCHEN', location_id: 1 };

  assert.throws(() => normalizeOpeningInventoryInput({ ...base, items: [line, line] }), /only appear once/);
  assert.throws(() => normalizeOpeningInventoryInput({
    ...base,
    items: [{ ...line, station: 'SHISHA' }],
  }), /Kitchen, Bar, and Barista/);
});

test('posting initializes inventory quantity and valuation without overwriting existing stock', () => {
  const item = { item_name: 'Rice', current_quantity: '0', inventory_value: '0' };
  const line = {
    quantity: '10.5',
    unit_cost: '1200',
    total_value: '12600',
    expected_quantity: '0',
    expected_inventory_value: '0',
  };

  assert.deepEqual(applyOpeningInventoryLineToStock(item, line), {
    current_quantity: 10.5,
    inventory_value: 12600,
    unit_cost: 1200,
  });
  assert.throws(() => applyOpeningInventoryLineToStock({
    ...item,
    current_quantity: '1',
  }, line), /changed after the opening inventory was recorded/);
});

test('opening inventory journal debits inventory and credits the selected equity account equally', () => {
  const lines = buildOpeningInventoryJournalLines(22600, { code: '3001', name: "Owner's Capital" });
  const debits = lines.reduce((sum, line) => sum + line.debit, 0);
  const credits = lines.reduce((sum, line) => sum + line.credit, 0);

  assert.deepEqual(lines.map(({ accountCode }) => accountCode), ['1201', '3001']);
  assert.equal(debits, 22600);
  assert.equal(credits, 22600);
});

test('opening inventory can post directly and cannot be posted twice or after rejection', () => {
  assert.doesNotThrow(() => assertOpeningInventoryCanPost({ status: 'Posting' }));
  assert.doesNotThrow(() => assertOpeningInventoryCanPost({ status: 'Pending Approval' }));
  assert.doesNotThrow(() => assertOpeningInventoryCanPost({ status: 'Approved' }));
  assert.throws(() => assertOpeningInventoryCanPost({ status: 'Rejected' }), /not available for posting/);
  assert.throws(() => assertOpeningInventoryCanPost({
    status: 'Posted',
    journal_entry_id: 44,
    posted_at: '2026-12-29T00:00:00Z',
  }), /already been posted/);
  assert.throws(() => assertOpeningInventoryItemsNotPosted([{ item_id: 1 }]), /already has a posted/);
  assert.doesNotThrow(() => assertOpeningInventoryItemsNotPosted([]));
});

test('opening inventory journals cannot be reversed without an inventory correction', () => {
  assert.throws(
    () => assertOpeningInventoryJournalCanReverse({ source_transaction: 'OPENING-INVENTORY:14' }),
    /immutable/
  );
  assert.doesNotThrow(() => assertOpeningInventoryJournalCanReverse({ source_transaction: 'PUR-14' }));
});
