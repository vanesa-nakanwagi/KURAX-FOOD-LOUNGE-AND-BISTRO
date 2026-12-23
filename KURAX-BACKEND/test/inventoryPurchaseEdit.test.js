import test from 'node:test';
import assert from 'node:assert/strict';

import { getInventoryPurchaseEditBlocker } from '../helpers/inventoryPurchaseEdit.js';

const editablePurchase = {
  isActive: true,
  availableQuantity: 5,
  receiptQuantity: 3,
  amountPaid: 0,
  updatedTotal: 20,
  supplierChanged: false,
  updatedPaymentMethod: 'Cash',
};

test('allows an edit when the complete receipt quantity remains available', () => {
  assert.equal(getInventoryPurchaseEditBlocker(editablePurchase), null);
});

test('allows editing an in-stock item line on a multi-item receipt', () => {
  assert.equal(getInventoryPurchaseEditBlocker({ ...editablePurchase, lineCount: 2 }), null);
});

test('blocks unsafe stock and inactive-item edits', () => {
  assert.match(
    getInventoryPurchaseEditBlocker({ ...editablePurchase, isActive: false }),
    /inactive/
  );
  assert.match(
    getInventoryPurchaseEditBlocker({ ...editablePurchase, availableQuantity: 2 }),
    /not available in stock/
  );
});

test('preserves supplier payments by blocking a lower total or changed supplier/payment type', () => {
  assert.match(
    getInventoryPurchaseEditBlocker({ ...editablePurchase, amountPaid: 15, updatedTotal: 14 }),
    /cannot be lower/
  );
  assert.match(
    getInventoryPurchaseEditBlocker({ ...editablePurchase, amountPaid: 5, supplierChanged: true, updatedPaymentMethod: 'Supplier Credit' }),
    /cannot change supplier/
  );
  assert.match(
    getInventoryPurchaseEditBlocker({ ...editablePurchase, amountPaid: 5, updatedPaymentMethod: 'Cash' }),
    /cannot change supplier/
  );
});
