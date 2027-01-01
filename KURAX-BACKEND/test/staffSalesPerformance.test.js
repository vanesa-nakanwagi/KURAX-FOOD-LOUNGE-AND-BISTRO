import test from 'node:test';
import assert from 'node:assert/strict';
import { getStaffPerformanceOrderSummary } from '../helpers/staffSalesPerformance.js';

test('staff sales exclude voided units from a partially voided item line', () => {
  const summary = getStaffPerformanceOrderSummary({
    status: 'served',
    items: [{
      name: 'Shisha',
      price: 25000,
      line_total: 50000,
      quantity: 2,
      unitStates: [{}, { voidProcessed: true }],
    }],
  });

  assert.deepEqual(summary, {
    orders_count: 1,
    items_count: 1,
    total_sales: 25000,
    payment_breakdown: { Pending: 1 },
  });
});

test('unit payment filters and breakdowns use each unit state', () => {
  const order = {
    status: 'mixed',
    items: [{
      name: 'Meal',
      price: 20000,
      line_total: 40000,
      quantity: 2,
      unitStates: [{ paid: true }, { creditRequested: true }],
    }],
  };

  assert.deepEqual(getStaffPerformanceOrderSummary(order), {
    orders_count: 1,
    items_count: 1,
    total_sales: 40000,
    payment_breakdown: { paid: 1, credit: 1 },
  });
  assert.deepEqual(getStaffPerformanceOrderSummary(order, 'paid'), {
    orders_count: 1,
    items_count: 1,
    total_sales: 20000,
    payment_breakdown: { paid: 1 },
  });
  assert.deepEqual(getStaffPerformanceOrderSummary(order, 'credit'), {
    orders_count: 1,
    items_count: 1,
    total_sales: 20000,
    payment_breakdown: { credit: 1 },
  });
});

test('ordinary item amounts and payment breakdown counts remain line-based', () => {
  const summary = getStaffPerformanceOrderSummary({
    status: 'paid',
    payment_method: 'Cash',
    items: [{ price: 10000, quantity: 2, line_total: 20000 }],
  });

  assert.deepEqual(summary, {
    orders_count: 1,
    items_count: 1,
    total_sales: 20000,
    payment_breakdown: { cash: 1 },
  });
});

test('orders with no matched sales still contribute to the order count', () => {
  const summary = getStaffPerformanceOrderSummary({
    status: 'pending',
    items: [{ price: 25000, quantity: 1 }],
  });

  assert.deepEqual(summary, {
    orders_count: 1,
    items_count: 0,
    total_sales: 0,
    payment_breakdown: {},
  });
  assert.equal(getStaffPerformanceOrderSummary({
    status: 'pending',
    items: [{ price: 25000, quantity: 1 }],
  }, 'paid').orders_count, 0);
});

test('staff sales reconcile discounted line amounts to the stored order total', () => {
  const summary = getStaffPerformanceOrderSummary({
    status: 'paid',
    total: 85000,
    items: [
      { price: 15000, quantity: 1, line_total: 15000 },
      { price: 80000, quantity: 1, line_total: 80000 },
    ],
  });

  assert.deepEqual(summary, {
    orders_count: 1,
    items_count: 2,
    total_sales: 85000,
    payment_breakdown: { paid: 2 },
  });
});

test('staff sales exclude complimentary waivers when the stored order total is still gross', () => {
  const summary = getStaffPerformanceOrderSummary({
    status: 'paid',
    total: 20000,
    items: [{
      name: 'Meal',
      price: 20000,
      line_total: 20000,
      quantity: 1,
      complimentary: true,
      complimentaryWaivedAmount: 5000,
      payableAmount: 15000,
      _rowPaid: true,
    }],
  });

  assert.equal(summary.total_sales, 15000);
});

test('staff sales exclude complimentary waivers distributed across item units', () => {
  const summary = getStaffPerformanceOrderSummary({
    status: 'paid',
    total: 40000,
    items: [{
      name: 'Meal',
      price: 20000,
      line_total: 40000,
      quantity: 2,
      complimentary: true,
      complimentaryWaivedAmount: 10000,
      payableAmount: 30000,
      unitStates: [{ paid: true }, { paid: true }],
    }],
  });

  assert.equal(summary.total_sales, 30000);
});

test('staff sales keep order discounts separate from complimentary waivers', () => {
  const summary = getStaffPerformanceOrderSummary({
    status: 'paid',
    total: 27000,
    items: [{
      name: 'Meal',
      price: 30000,
      line_total: 30000,
      quantity: 1,
      complimentary: true,
      complimentaryWaivedAmount: 10000,
      payableAmount: 20000,
      _rowPaid: true,
    }],
  });

  assert.equal(summary.total_sales, 17000);
});

test('staff performance uses the cashier-entered pour price instead of the stale system order total', () => {
  const summary = getStaffPerformanceOrderSummary({
    status: 'paid',
    payment_method: 'Cash',
    total: 5000,
    items: [{
      name: 'Measured pour',
      price: 5000,
      line_total: 5000,
      quantity: 1,
      unitStates: [{
        paid: true,
        paidAmount: 6000,
        cashierPricePerPour: 6000,
      }],
    }],
  });

  assert.deepEqual(summary, {
    orders_count: 1,
    items_count: 1,
    total_sales: 6000,
    payment_breakdown: { cash: 1 },
  });
});

test('staff performance excludes system-priced estimates for measured pours until cashier pricing', () => {
  const summary = getStaffPerformanceOrderSummary({
    status: 'served',
    total: 15000,
    items: [
      { name: 'Meal', price: 10000, line_total: 10000, quantity: 1 },
      {
        name: 'Measured pour',
        price: 5000,
        line_total: 5000,
        quantity: 1,
        serving_volume_ml: 50,
        drink_serving: { volume_ml: 50, unit_selling_price: 5000 },
      },
    ],
  });

  assert.equal(summary.total_sales, 10000);
});

test('staff performance includes configured shot and wine glass sales at their saved prices', () => {
  const summary = getStaffPerformanceOrderSummary({
    status: 'paid',
    payment_method: 'Cash',
    total: 25000,
    items: [
      {
        name: 'Spirit (Shot)',
        serving_type: 'shot',
        serving_volume_ml: 50,
        price: 10000,
        line_total: 10000,
        quantity: 1,
        _rowPaid: true,
      },
      {
        name: 'Wine (Wine Glass)',
        serving_type: 'wine_glass',
        serving_volume_ml: 150,
        price: 15000,
        line_total: 15000,
        quantity: 1,
        _rowPaid: true,
      },
    ],
  });

  assert.deepEqual(summary, {
    orders_count: 1,
    items_count: 2,
    total_sales: 25000,
    payment_breakdown: { cash: 2 },
  });
});
