import test from "node:test";
import assert from "node:assert/strict";
import {
  expandOrderItemUnits,
  getOrderItemOutstandingAmount,
  getOrderItemPayableAmount,
  getOrderItemUnitPrice,
} from "./orderItemAmounts.js";

test("bar ticket item price prefers the selected serving over the bottle price", () => {
  const item = {
    price: 600000,
    unit_price: 600000,
    drink_serving: {
      unit_selling_price: 25000,
    },
  };

  assert.equal(getOrderItemUnitPrice(item), 25000);
});

test("drink serving totals use the selected serving price instead of the bottle amount", () => {
  const item = {
    price: 25000,
    quantity: 2,
    originalLineAmount: 600000,
    originalUnitPrice: 600000,
    drink_serving: {
      name: "Single Glass",
    },
  };

  assert.equal(getOrderItemPayableAmount(item), 50000);
});

test("measured pours use the configured price unless a cashier overrides a unit", () => {
  const item = {
    price: 5000,
    line_total: 5000,
    quantity: 2,
    serving_volume_ml: 50,
    drink_serving: { volume_ml: 50, unit_selling_price: 5000 },
    unitStates: [{ cashierPricePerPour: 8000 }, {}],
  };

  assert.equal(getOrderItemUnitPrice(item), 6500);
  assert.equal(getOrderItemPayableAmount(item), 13000);
});

test("measured pours fall back to their menu price when the serving snapshot is zero", () => {
  const item = {
    price: 90000,
    line_total: 0,
    originalLineAmount: 0,
    payableAmount: 0,
    quantity: 1,
    serving_volume_ml: 50,
    drink_serving: { volume_ml: 50, unit_selling_price: 0 },
  };

  assert.equal(getOrderItemUnitPrice(item), 90000);
  assert.equal(getOrderItemPayableAmount(item), 90000);
});

test("bill total includes the configured price of a measured pour", () => {
  const items = [
    { name: "Mushroom Soup", price: 15000, quantity: 1 },
    { name: "Daiquiri", price: 30000, quantity: 1 },
    {
      name: "Martini",
      price: 90000,
      originalLineAmount: 0,
      payableAmount: 0,
      quantity: 1,
      serving_volume_ml: 50,
      drink_serving: { volume_ml: 50, unit_selling_price: 0 },
    },
  ];

  const total = items.reduce((sum, item) => sum + getOrderItemPayableAmount(item), 0);
  assert.equal(total, 135000);
});

test("configured wine glasses keep their saved price despite having a serving volume", () => {
  const item = {
    serving_type: "wine_glass",
    serving_volume_ml: 150,
    price: 10000,
    quantity: 2,
    originalLineAmount: 20000,
    drink_serving: { volume_ml: 150, unit_selling_price: 0 },
  };

  assert.equal(getOrderItemUnitPrice(item), 10000);
  assert.equal(getOrderItemPayableAmount(item), 20000);
});

test("rejected partial credit leaves only the unpaid balance outstanding", () => {
  const item = {
    price: 15000,
    quantity: 1,
    originalLineAmount: 15000,
    paidAmount: 10000,
    partial_amount_paid: 10000,
    creditRequested: true,
    creditRejected: true,
  };

  assert.equal(getOrderItemPayableAmount(item), 15000);
  assert.equal(getOrderItemOutstandingAmount(item), 5000);
});

test("expanding a partially paid rejected-credit line preserves its paid amount", () => {
  const [item] = expandOrderItemUnits({
    name: "Meal",
    price: 15000,
    quantity: 1,
    originalLineAmount: 15000,
    paidAmount: 10000,
    partial_amount_paid: 10000,
    creditRequested: true,
    creditRejected: true,
  });

  assert.equal(item.creditRequested, false);
  assert.equal(item.paidAmount, 10000);
  assert.equal(getOrderItemOutstandingAmount(item), 5000);
});

test("outstanding amount handles paid and partially paid units independently", () => {
  const item = {
    price: 15000,
    quantity: 2,
    unitStates: [
      { paid: true, paidAmount: 15000 },
      { paid: false, paidAmount: 10000 },
    ],
  };

  assert.equal(getOrderItemOutstandingAmount(item), 5000);
});
