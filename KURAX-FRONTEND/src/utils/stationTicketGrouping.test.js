import test from "node:test";
import assert from "node:assert/strict";
import { groupIncompleteStationTickets } from "./stationTicketGrouping.js";

test("groups incomplete tickets for the same table and preserves source IDs", () => {
  const grouped = groupIncompleteStationTickets([
    {
      id: 21,
      order_id: 170,
      table_name: "TEST 3",
      status: "Preparing",
      total: 12000,
      items: [{ name: "Soup", _orderItemIndex: 0 }],
    },
    {
      id: 22,
      order_id: 171,
      table_name: "test 3",
      status: "Pending",
      total: 8000,
      items: [{ name: "Pasta", _orderItemIndex: 2 }],
    },
  ]);

  assert.equal(grouped.length, 1);
  assert.deepEqual(grouped[0].orderIds, [170, 171]);
  assert.deepEqual(grouped[0].items.map((item) => item._sourceOrderId), [170, 171]);
  assert.deepEqual(grouped[0].items.map((item) => item._sourceTicketId), [21, 22]);
  assert.equal(grouped[0].total, 20000);
  assert.equal(grouped[0].status, "Pending");
});

test("does not group completed tickets with a new incomplete ticket for the same table", () => {
  const tickets = [
    { id: 31, order_id: 180, table_name: "TEST 3", status: "Ready", items: [{ name: "Soup" }] },
    { id: 32, order_id: 181, table_name: "TEST 3", status: "Pending", items: [{ name: "Tea" }] },
  ];

  const grouped = groupIncompleteStationTickets(tickets);

  assert.equal(grouped.length, 2);
  assert.equal(grouped[0], tickets[0]);
  assert.equal(grouped[1], tickets[1]);
});

test("keeps walk-in tickets and different tables separate", () => {
  const tickets = [
    { id: 1, order_id: 1, table_name: "Walk-in", status: "Pending" },
    { id: 2, order_id: 2, table_name: "A1", status: "Pending" },
    { id: 3, order_id: 3, table_name: "A2", status: "Pending" },
  ];

  assert.equal(groupIncompleteStationTickets(tickets).length, 3);
});
