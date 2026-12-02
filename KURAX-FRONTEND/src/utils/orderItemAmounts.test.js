import test from "node:test";
import assert from "node:assert/strict";
import {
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

test("measured pours use cashier prices only and keep unpriced units at zero", () => {
  const item = {
    price: 5000,
    line_total: 5000,
    quantity: 2,
    serving_volume_ml: 50,
    drink_serving: { volume_ml: 50, unit_selling_price: 5000 },
    unitStates: [{ cashierPricePerPour: 8000 }, {}],
  };

  assert.equal(getOrderItemUnitPrice(item), 4000);
  assert.equal(getOrderItemPayableAmount(item), 8000);
});

test("legacy system estimates are ignored for measured pours without cashier pricing", () => {
  const item = {
    price: 5000,
    line_total: 5000,
    quantity: 1,
    serving_volume_ml: 50,
    drink_serving: { volume_ml: 50, unit_selling_price: 5000 },
  };

  assert.equal(getOrderItemUnitPrice(item), 0);
  assert.equal(getOrderItemPayableAmount(item), 0);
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
