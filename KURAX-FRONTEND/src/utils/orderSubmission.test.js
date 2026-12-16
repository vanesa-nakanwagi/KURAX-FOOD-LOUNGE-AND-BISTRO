import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { clearOrderSubmissionKey, getOrderSubmissionKey } from "./orderSubmission.js";

const storage = new Map();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  },
});

const order = {
  staffRole: "WAITER",
  tableName: "TABLE 1",
  items: [{ id: 12, name: "Tea", quantity: 2 }],
  total: 4000,
};

beforeEach(() => storage.clear());

test("reuses a submission key when the same order is retried", () => {
  const firstKey = getOrderSubmissionKey(7, order);
  const retryKey = getOrderSubmissionKey(7, order);

  assert.equal(retryKey, firstKey);
});

test("uses a different key when the submitted order changes", () => {
  const firstKey = getOrderSubmissionKey(7, order);
  const changedKey = getOrderSubmissionKey(7, {
    ...order,
    items: [{ ...order.items[0], quantity: 3 }],
  });

  assert.notEqual(changedKey, firstKey);
});

test("only clears the matching pending submission key", () => {
  const key = getOrderSubmissionKey(7, order);

  clearOrderSubmissionKey(7, "another-key");
  assert.equal(getOrderSubmissionKey(7, order), key);

  clearOrderSubmissionKey(7, key);
  assert.notEqual(getOrderSubmissionKey(7, order), key);
});
