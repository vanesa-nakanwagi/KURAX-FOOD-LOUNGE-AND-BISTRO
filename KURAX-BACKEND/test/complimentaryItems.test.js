import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyComplimentaryTerms,
  getOrderItemOriginalAmount,
  getOrderItemMaxComplimentaryWaiver,
  getOrderItemPaidAmount,
  getOrderItemPayableAmount,
  getOrderItemUnitPayableAmount,
  getOrderItemWaivedAmount,
  getOrderPayableTotal,
  isManualMeasuredPour,
  markOrderItemPaidAfterComplimentaryConfirmation,
} from '../helpers/complimentaryItems.js';

test('fully complimentary line preserves its selling price and derives zero payable', () => {
  const item = applyComplimentaryTerms(
    { name: 'Tea', price: 2500, quantity: 2 },
    { complimentary: true, waivedAmount: 5000, actorId: 7, actorName: 'Manager', reason: 'Guest courtesy' }
  );

  assert.equal(item.price, 2500);
  assert.equal(item.originalLineAmount, 5000);
  assert.equal(item.complimentaryWaivedAmount, 5000);
  assert.equal(getOrderItemPayableAmount(item), 0);
  assert.equal(getOrderItemPaidAmount(item), 0);
  assert.equal(item.complimentaryByName, 'Manager');
});

test('partial waiver records payable and preserves actual paid amount', () => {
  const item = applyComplimentaryTerms(
    { name: 'Meal', price: 10000, quantity: 1, paidAmount: 3000 },
    { complimentary: true, waivedAmount: 2500, actorId: 4, actorName: 'Waiter' }
  );

  assert.equal(getOrderItemOriginalAmount(item), 10000);
  assert.equal(getOrderItemWaivedAmount(item), 2500);
  assert.equal(getOrderItemPayableAmount(item), 7500);
  assert.equal(getOrderItemPaidAmount(item), 3000);
});

test('maximum complimentary waiver is limited to the unpaid balance', () => {
  const item = { name: 'Meal', price: 15000, quantity: 1, paidAmount: 10000 };

  assert.equal(getOrderItemMaxComplimentaryWaiver(item), 5000);
});

test('partially waived item adds only its payable amount to daily gross revenue', () => {
  const item = applyComplimentaryTerms(
    { name: 'Meal', price: 30000, quantity: 1 },
    { complimentary: true, waivedAmount: 10000, actorId: 4, actorName: 'Manager' }
  );

  assert.equal(getOrderItemOriginalAmount(item), 30000);
  assert.equal(getOrderPayableTotal([item]), 20000);
});

test('a UGX 50000 waiver on a UGX 150000 item preserves gross and leaves UGX 100000 payable', () => {
  const item = applyComplimentaryTerms(
    { name: 'Dinner', price: 150000, quantity: 1 },
    { complimentary: true, waivedAmount: 50000, actorId: 4, actorName: 'Cashier' }
  );

  assert.equal(getOrderItemOriginalAmount(item), 150000);
  assert.equal(getOrderItemPayableAmount(item), 100000);
});

test('complimentary confirmation marks the remaining balance paid and records its tender', () => {
  const item = applyComplimentaryTerms(
    { name: 'Meal', price: 100000, quantity: 1 },
    { complimentary: true, waivedAmount: 40000, actorId: 4, actorName: 'Cashier' }
  );
  const confirmed = markOrderItemPaidAfterComplimentaryConfirmation(item, {
    amount: 60000,
    paymentMethod: 'Cash',
    transactionId: null,
    paidAt: '2026-11-29T14:00:00.000Z',
  });

  assert.equal(confirmed._rowPaid, true);
  assert.equal(getOrderItemPaidAmount(confirmed), 60000);
  assert.equal(confirmed.payment_method, 'Cash');
  assert.equal(confirmed.paid_at, '2026-11-29T14:00:00.000Z');
});

test('fully waived complimentary confirmation is settled without recording a payment', () => {
  const item = applyComplimentaryTerms(
    { name: 'Tea', price: 5000, quantity: 1 },
    { complimentary: true, waivedAmount: 5000, actorId: 4, actorName: 'Cashier' }
  );
  const confirmed = markOrderItemPaidAfterComplimentaryConfirmation(item, {
    amount: 0,
    paymentMethod: '',
    transactionId: 'stale',
    paidAt: '2026-11-29T14:00:00.000Z',
  });

  assert.equal(confirmed._rowPaid, true);
  assert.equal(confirmed.payment_method, 'Complimentary');
  assert.equal(confirmed.transaction_id, null);
  assert.equal(getOrderItemPaidAmount(confirmed), 0);
});

test('zero-payment complimentary confirmation preserves the tender for a previously paid balance', () => {
  const item = applyComplimentaryTerms(
    {
      name: 'Meal',
      price: 15000,
      quantity: 1,
      paidAmount: 10000,
      partial_payment_method: 'Cash',
    },
    { complimentary: true, waivedAmount: 5000, actorId: 4, actorName: 'Manager' }
  );
  const confirmed = markOrderItemPaidAfterComplimentaryConfirmation(item, {
    amount: 0,
    paymentMethod: '',
    transactionId: null,
    paidAt: '2026-11-29T14:00:00.000Z',
  });

  assert.equal(confirmed.payment_method, 'Cash');
  assert.equal(getOrderItemPaidAmount(confirmed), 10000);
  assert.equal(getOrderItemPayableAmount(confirmed), 10000);
  assert.equal(confirmed.complimentaryPaidAmount, 0);
});

test('complimentary paid amount counts only new payment collected during approval', () => {
  const item = applyComplimentaryTerms(
    { name: 'Meal', price: 15000, quantity: 1, paidAmount: 10000 },
    { complimentary: true, waivedAmount: 3000, actorId: 4, actorName: 'Manager' }
  );
  const confirmed = markOrderItemPaidAfterComplimentaryConfirmation(item, {
    amount: 2000,
    paymentMethod: 'Cash',
    transactionId: null,
    paidAt: '2026-11-29T14:00:00.000Z',
  });

  assert.equal(getOrderItemPaidAmount(confirmed), 12000);
  assert.equal(confirmed.complimentaryPaidAmount, 2000);
});

test('complimentary confirmation settles unpaid units and preserves the payment reference', () => {
  const item = applyComplimentaryTerms(
    {
      name: 'Meal',
      price: 100000,
      quantity: 2,
      unitStates: [
        { paid: true, paidAmount: 80000 },
        { paid: false, paidAmount: 0 },
      ],
    },
    { complimentary: true, waivedAmount: 40000, actorId: 4, actorName: 'Cashier' }
  );
  const confirmed = markOrderItemPaidAfterComplimentaryConfirmation(item, {
    amount: 80000,
    paymentMethod: 'Momo-MTN',
    transactionId: '1234',
    paidAt: '2026-11-29T14:00:00.000Z',
  });

  assert.equal(confirmed._rowPaid, true);
  assert.equal(getOrderItemPaidAmount(confirmed), 160000);
  assert.equal(confirmed.unitStates[1].transactionId, '1234');
  assert.equal(confirmed.unitStates[1].paymentRequested, false);
});

test('drink serving price overrides stale bottle-level order amounts', () => {
  const serving = {
    price: 150000,
    originalUnitPrice: 150000,
    originalLineAmount: 150000,
    payableAmount: 150000,
    quantity: 1,
    drink_serving: { unit_selling_price: 5000 },
  };

  assert.equal(getOrderItemOriginalAmount(serving), 5000);
  assert.equal(getOrderItemPayableAmount(serving), 5000);
  assert.equal(getOrderPayableTotal([serving]), 5000);
});

test('measured pour uses its saved menu price when its serving snapshot is zero', () => {
  const serving = {
    name: 'Martini',
    quantity: 1,
    price: 90000,
    originalLineAmount: 0,
    payableAmount: 0,
    serving_volume_ml: 50,
    drink_serving: { volume_ml: 50, unit_selling_price: 0 },
  };

  assert.equal(isManualMeasuredPour(serving), false);
  assert.equal(getOrderItemOriginalAmount(serving), 90000);
  assert.equal(getOrderItemPayableAmount(serving), 90000);
});

test('configured serving units keep their saved prices instead of requiring cashier pour prices', () => {
  const serving = {
    serving_type: 'wine_glass',
    serving_volume_ml: 150,
    price: 10000,
    originalLineAmount: 20000,
    payableAmount: 20000,
    quantity: 2,
    drink_serving: { volume_ml: 150, unit_selling_price: 0 },
    unitStates: [{}, {}],
  };

  assert.equal(getOrderItemOriginalAmount(serving), 20000);
  assert.equal(getOrderItemPayableAmount(serving), 20000);
  assert.equal(getOrderItemUnitPayableAmount(serving, 0), 10000);
  assert.equal(getOrderItemUnitPayableAmount(serving, 1), 10000);
});

test('stored payable amount is honored for promotional and special bill discounts', () => {
  const promoItem = {
    name: 'Meal',
    price: 9000,
    quantity: 1,
    originalLineAmount: 10000,
    payableAmount: 9000,
    menuDiscountAmount: 1000,
    pricingSnapshot: true,
  };
  const discountedItem = {
    ...promoItem,
    price: 8000,
    payableAmount: 8000,
    line_total: 8000,
    specialBillDiscountAmount: 1000,
  };

  assert.equal(getOrderItemPayableAmount(promoItem), 9000);
  assert.equal(getOrderItemPayableAmount(discountedItem), 8000);
  assert.equal(getOrderPayableTotal([promoItem, discountedItem]), 17000);
});

test('order total excludes waived and voided lines without affecting ordinary lines', () => {
  const complimentary = applyComplimentaryTerms(
    { name: 'Juice', price: 6000, quantity: 1 },
    { complimentary: true, waivedAmount: 4000, actorId: 2, actorName: 'Supervisor' }
  );

  assert.equal(getOrderPayableTotal([
    complimentary,
    { name: 'Lunch', price: 12000, quantity: 1 },
    { name: 'Voided', price: 9000, quantity: 1, status: 'VOIDED' },
  ]), 14000);
});

test('complimentary amounts outside the original line value are rejected', () => {
  assert.throws(() => applyComplimentaryTerms(
    { name: 'Tea', price: 2500, quantity: 1 },
    { complimentary: true, waivedAmount: 2501, actorId: 1, actorName: 'Staff' }
  ), /between zero and the original item total/);
});
