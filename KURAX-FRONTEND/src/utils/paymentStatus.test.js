import test from "node:test";
import assert from "node:assert/strict";
import {
  getOrderServiceState,
  getOrderBusinessDate,
  getOrderItemsWithPaymentState,
  getPaidOrderItems,
  getReadyOrderItemLines,
  getServiceTabItems,
  hasVoidedOrderItems,
  hasReadyForServiceItems,
  isPaymentMirrorOrder,
  isOrderPartiallyServed,
  isOrderItemVoided,
  isOrderOwnedByStaff,
  isItemReadyForService,
} from "./paymentStatus.js";

test("order business dates normalize PostgreSQL ISO timestamps to calendar dates", () => {
  assert.equal(getOrderBusinessDate({
    business_date: "2026-12-22T00:00:00.000Z",
    timestamp: "2026-12-23T08:34:11.307Z",
  }), "2026-12-22");
  assert.equal(getOrderBusinessDate({
    timestamp: "2026-12-23T00:30:00.000Z",
  }), "2026-12-23");
});

test("paid item history does not count source orders duplicated by cashier payment copies", () => {
  const paidItems = [
    { name: "Serving one", _rowPaid: true },
    { name: "Serving two", _rowPaid: true },
    { name: "Meal", _rowPaid: true },
  ];
  const orders = [
    { id: 10, items: paidItems },
    {
      id: 11,
      original_order_ids: "[10]",
      items: paidItems,
    },
  ];

  assert.equal(getPaidOrderItems(orders).length, 3);
});

test("payment mirror orders are excluded from floor transaction lists", () => {
  assert.equal(isPaymentMirrorOrder({ original_order_ids: [161] }), true);
  assert.equal(isPaymentMirrorOrder({ original_order_ids: "[161]" }), true);
  assert.equal(isPaymentMirrorOrder({ original_order_ids: [] }), false);
  assert.equal(isPaymentMirrorOrder({ original_order_ids: null }), false);
  assert.equal(isPaymentMirrorOrder({ original_order_ids: "invalid" }), false);
});

test("voided items are recognized across stored status and boolean encodings", () => {
  const items = [
    { name: "Status flag", status: "VOIDED" },
    { name: "Lowercase status", status: "voided" },
    { name: "Boolean flag", voidProcessed: true },
    { name: "Database true flag", voidProcessed: "t" },
    { name: "Active item" },
  ];

  assert.deepEqual(
    items.filter(isOrderItemVoided).map(item => item.name),
    ["Status flag", "Lowercase status", "Boolean flag", "Database true flag"],
  );
});

test("paid item history ignores unpaid items and preserves standalone paid items", () => {
  const orders = [
    {
      id: 20,
      items: [
        { name: "Paid item", paid_at: "2026-11-25T18:00:00Z" },
        { name: "Unpaid item", _rowPaid: false },
      ],
    },
  ];

  assert.deepEqual(
    getPaidOrderItems(orders).map(({ item }) => item.name),
    ["Paid item"],
  );
});

test("ready items remain available for service unless served, paid, voided, or not ready", () => {
  assert.equal(isItemReadyForService({ readyForService: true }), true);
  assert.equal(isItemReadyForService({ readyForService: true, served: true }), false);
  assert.equal(isItemReadyForService({ readyForService: true, _rowPaid: true }), false);
  assert.equal(isItemReadyForService({ readyForService: true, status: "VOIDED" }), false);
  assert.equal(isItemReadyForService({ readyForService: false }), false);
  assert.equal(
    hasReadyForServiceItems({ items: JSON.stringify([{ readyForService: true }]) }),
    true,
  );
});

test("served but unpaid items remain visible in Live and Served tabs", () => {
  const items = [
    { name: "Served meal", served: true, _orderId: 1, _orderItemIndex: 0 },
    { name: "Ready meal", readyForService: true, _orderId: 1, _orderItemIndex: 1 },
  ];

  assert.deepEqual(getOrderServiceState(items), {
    hasServedItems: true,
    isLive: true,
    isServed: true,
  });
  assert.deepEqual(
    getServiceTabItems(items, "Live").map(item => item.name),
    ["Served meal", "Ready meal"],
  );
  assert.deepEqual(getServiceTabItems(items, "Served").map(item => item.name), ["Served meal"]);
});

test("an order is partially served only when active items include both served and unserved items", () => {
  assert.equal(isOrderPartiallyServed([
    { name: "Served", served: true },
    { name: "Not served", readyForService: true },
  ]), true);
  assert.equal(isOrderPartiallyServed([
    { name: "Served one", served: true },
    { name: "Served two", served: true },
  ]), false);
  assert.equal(isOrderPartiallyServed([
    { name: "Not served one" },
    { name: "Not served two" },
  ]), false);
});

test("a paid order status does not hide an unpaid sibling when item-level payment exists", () => {
  const items = getOrderItemsWithPaymentState({
    status: "Paid",
    is_paid: true,
    items: [
      { name: "Paid item", _rowPaid: true, paidAmount: 12000 },
      { name: "Unpaid served item", served: true },
    ],
  });

  assert.equal(items[0]._rowPaid, true);
  assert.equal(items[1]._rowPaid, false);
  assert.deepEqual(getOrderServiceState(items), {
    hasServedItems: true,
    isLive: true,
    isServed: true,
  });
  assert.deepEqual(
    getServiceTabItems(items, "Served").map(item => item.name),
    ["Unpaid served item"],
  );
});

test("legacy paid orders without item payment details remain treated as paid", () => {
  const items = getOrderItemsWithPaymentState({
    status: "Paid",
    items: [{ name: "Legacy paid item" }],
  });

  assert.equal(items[0]._rowPaid, true);
});

test("a fully served table with unpaid items remains visible in Live", () => {
  const items = [
    { name: "Sent item", served: true, paymentRequested: true },
    { name: "Unsent item", served: true },
  ];

  assert.deepEqual(getOrderServiceState(items), {
    hasServedItems: true,
    isLive: true,
    isServed: true,
  });
  assert.deepEqual(
    getServiceTabItems(items, "Live").map(item => item.name),
    ["Sent item", "Unsent item"],
  );
});

test("paid-only tables stay out of service tabs", () => {
  const items = [{ name: "Paid meal", _rowPaid: true }];

  assert.deepEqual(getOrderServiceState(items), {
    hasServedItems: false,
    isLive: false,
    isServed: false,
  });
  assert.deepEqual(getServiceTabItems(items, "Served"), []);
});

test("processed voids are recognized and excluded from service tabs", () => {
  const items = [
    { name: "Voided meal", status: "VOIDED" },
    { name: "Active meal" },
  ];

  assert.equal(hasVoidedOrderItems(items), true);
  assert.deepEqual(getServiceTabItems(items, "Live").map(item => item.name), ["Active meal"]);
  assert.deepEqual(getServiceTabItems(items, "Served"), []);
});

test("outstanding credit items leave service tabs while unpaid non-credit siblings remain visible", () => {
  const items = [
    { name: "Credit meal", creditRequested: true, served: true },
    { name: "Unpaid meal", served: true },
    { name: "Paid meal", _rowPaid: true, served: true },
  ];

  assert.deepEqual(
    getServiceTabItems(items, "Live").map(item => item.name),
    ["Unpaid meal"],
  );
  assert.deepEqual(
    getServiceTabItems(items, "Served").map(item => item.name),
    ["Unpaid meal"],
  );
});

test("rejected credit requests return to service tabs", () => {
  const items = [{ name: "Rejected credit", creditRequested: true, creditRejected: true }];

  assert.deepEqual(getServiceTabItems(items, "Live"), items);
});

test("bulk serving returns unique eligible ready order lines", () => {
  const items = [
    { name: "Meal", readyForService: true, _orderId: 1, _orderItemIndex: 0, _unitIndex: 0 },
    { name: "Meal", readyForService: true, _orderId: 1, _orderItemIndex: 0, _unitIndex: 1 },
    { name: "Drink", readyForService: true, _orderId: 1, _orderItemIndex: 1, paymentRequested: true },
    { name: "Credit", readyForService: true, _orderId: 1, _orderItemIndex: 2, creditRequested: true },
    { name: "Served", readyForService: true, served: true, _orderId: 1, _orderItemIndex: 3 },
    { name: "Void", readyForService: true, voidRequested: true, _orderId: 1, _orderItemIndex: 4 },
    { name: "Comp", readyForService: true, complimentaryRequestPending: true, _orderId: 1, _orderItemIndex: 5 },
  ];

  assert.deepEqual(
    getReadyOrderItemLines(items).map(item => item._orderItemIndex),
    [0],
  );
});

test("order ownership uses staff ID first and name only for legacy orders without an ID", () => {
  const ownedOrder = { staff_id: 7, staff_name: "Waiter A", items: [{ readyForService: true }] };

  assert.equal(isOrderOwnedByStaff(ownedOrder, 7, "Waiter A"), true);
  assert.equal(isOrderOwnedByStaff(ownedOrder, 8, "Waiter A"), false);
  assert.equal(isOrderOwnedByStaff({ staff_name: " Waiter A " }, 8, "waiter a"), true);
});
