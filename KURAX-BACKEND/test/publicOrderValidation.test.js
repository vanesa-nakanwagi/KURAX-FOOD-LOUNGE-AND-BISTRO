import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPublicOrderItems,
  calculatePublicOrderTotal,
  groupPublicOrderItemsByStation,
  markPublicOrderItemsPaid,
  normalizePublicCustomer,
} from '../helpers/publicOrderValidation.js';

const customer = {
  firstName: '  Amina ',
  lastName: 'N.',
  email: 'AMINA@example.com',
  mobileMoneyNumber: '+256 700 123 456',
  paymentProvider: 'mtn',
  deliveryType: 'Home',
  city: 'Kampala',
  locationDesc: 'Acacia Avenue',
};

test('public checkout normalizes contact and payment details', () => {
  assert.deepEqual(normalizePublicCustomer(customer), {
    customerName: 'Amina N.',
    customerEmail: 'amina@example.com',
    mobileMoneyNumber: '+256 700 123 456',
    paymentProvider: 'MTN',
    deliveryType: 'Home',
    city: 'Kampala',
    locationDesc: 'Acacia Avenue',
  });
});

test('menu items and combos share the same catalog-priced order flow', async () => {
  const catalog = {
    'menu:1': { id: 1, name: 'Chicken Wrap', price: '12000', category: 'Food', station: 'Kitchen' },
    'combo:7': { id: 7, name: 'Lunch Combo', price: '25000', category: 'Combos', station: 'Kitchen' },
  };
  const items = await buildPublicOrderItems([
    { id: 1, type: 'menu', quantity: 2, price: 1 },
    { id: 'combo-7', combo_id: 7, type: 'combo', quantity: 1, price: 1 },
  ], async (type, id) => catalog[`${type}:${id}`] || null);

  assert.deepEqual(items.map(({ type, name, price, quantity }) => ({ type, name, price, quantity })), [
    { type: 'menu', name: 'Chicken Wrap', price: 12000, quantity: 2 },
    { type: 'combo', name: 'Lunch Combo', price: 25000, quantity: 1 },
  ]);
  assert.equal(calculatePublicOrderTotal(items), 49000);
});

test('public combo checkout snapshots bundle savings as an item discount', async () => {
  const [combo] = await buildPublicOrderItems(
    [{ id: 'combo-7', combo_id: 7, type: 'combo', quantity: 1, price: 70000 }],
    async () => ({
      id: 7,
      name: 'Lunch Combo',
      price: 45000,
      regular_total: 70000,
      category: 'Combos',
      station: 'Kitchen',
    })
  );

  assert.equal(combo.price, 45000);
  assert.equal(combo.originalLineAmount, 70000);
  assert.equal(combo.payableAmount, 45000);
  assert.equal(combo.menuDiscountAmount, 25000);
  assert.equal(calculatePublicOrderTotal([combo]), 45000);
});

test('pastry website orders are always routed to the kitchen', async () => {
  const [pastry] = await buildPublicOrderItems(
    [{ id: 8, quantity: 1 }],
    async () => ({
      id: 8,
      name: 'Chocolate Croissant',
      price: 8000,
      category: 'Pastries',
      station: 'Barman',
    }),
    { neededBy: '2099-12-24T15:00:00.000Z' }
  );
  const paidPastry = markPublicOrderItemsPaid([pastry], 'Momo-MTN')[0];
  const groupedOrders = groupPublicOrderItemsByStation([paidPastry]);

  assert.equal(pastry.station, 'Kitchen');
  assert.equal(groupedOrders.kitchen[0].name, 'Chocolate Croissant');
  assert.equal(groupedOrders.barman.length, 0);
  assert.equal(pastry.needed_by, '2099-12-24T15:00:00.000Z');
});

test('pastry checkout requires a future needed-by date and time', async () => {
  const findPastry = async () => ({
    id: 8,
    name: 'Chocolate Croissant',
    price: 8000,
    category: 'Pastries',
    station: 'Kitchen',
  });
  await assert.rejects(
    buildPublicOrderItems([{ id: 8, quantity: 1 }], findPastry),
    /Choose a needed-by date and time/
  );
  await assert.rejects(
    buildPublicOrderItems([{ id: 8, quantity: 1 }], findPastry, { neededBy: '2000-01-01T00:00:00.000Z' }),
    /must be in the future/
  );
});

test('public menu checkout applies the active promotion to the server-priced order snapshot', async () => {
  const [item] = await buildPublicOrderItems(
    [{ id: 1, quantity: 2, price: 25000 }],
    async () => ({
      id: 1,
      name: 'Chicken Wrap',
      price: 25000,
      category: 'Food',
      station: 'Kitchen',
      promotion_enabled: true,
      promotion_discount_type: 'percentage',
      promotion_discount_value: 10,
      promotion_starts_at: '2000-01-01T00:00:00.000Z',
      promotion_ends_at: '2099-12-31T23:59:59.999Z',
    })
  );

  assert.equal(item.price, 22500);
  assert.equal(item.originalUnitPrice, 25000);
  assert.equal(item.originalLineAmount, 50000);
  assert.equal(item.menuDiscountAmount, 5000);
  assert.equal(item.payableAmount, 45000);
  assert.equal(calculatePublicOrderTotal([item]), 45000);
});

test('public checkout rejects unavailable items and invalid quantities', async () => {
  await assert.rejects(
    buildPublicOrderItems([{ id: 99, quantity: 1 }], async () => null),
    /no longer available/
  );
  await assert.rejects(
    buildPublicOrderItems([{ id: 1, quantity: 1.5 }], async () => ({ id: 1, name: 'Dish', price: 1000 })),
    /whole numbers/
  );
});

test('public checkout rejects invalid contact and payment information', () => {
  assert.throws(
    () => normalizePublicCustomer({ ...customer, paymentProvider: 'Cash' }),
    /Select MTN or Airtel/
  );
  assert.throws(
    () => normalizePublicCustomer({ ...customer, mobileMoneyNumber: 'abc' }),
    /valid mobile money number/
  );
});

test('public checkout requires an exact customer location', () => {
  assert.throws(
    () => normalizePublicCustomer({ ...customer, locationDesc: '' }),
    /exact delivery location is required/
  );
  assert.throws(
    () => normalizePublicCustomer({ ...customer, locationDesc: '   ' }),
    /exact delivery location is required/
  );
  assert.throws(
    () => normalizePublicCustomer({ ...customer, locationDesc: 'x'.repeat(501) }),
    /maximum 500 characters/
  );
});

test('confirmed public order items are marked paid for sales and inventory reports', () => {
  const paidAt = new Date('2026-10-18T09:00:00.000Z');
  assert.deepEqual(markPublicOrderItemsPaid([
    { name: 'Chicken Wrap', quantity: 2, price: 12000 },
  ], 'Momo-MTN', paidAt), [
    {
      name: 'Chicken Wrap',
      quantity: 2,
      price: 12000,
      _rowPaid: true,
      payment_confirmed: true,
      payment_method: 'Momo-MTN',
      paid_at: '2026-10-18T09:00:00.000Z',
    },
  ]);
});

test('website order items are grouped into kitchen, bar and barista tickets', () => {
  const grouped = groupPublicOrderItemsByStation([
    { name: 'Wrap', station: 'Kitchen', price: 12000 },
    { name: 'Juice', station: 'Bar', price: 5000 },
    { name: 'Coffee', station: 'Barista', price: 6000, instructions: 'No sugar' },
  ]);

  assert.deepEqual(grouped.kitchen.map(item => item.name), ['Wrap']);
  assert.deepEqual(grouped.barman.map(({ name, station }) => ({ name, station })), [
    { name: 'Juice', station: 'Barman' },
  ]);
  assert.deepEqual(grouped.barista[0], {
    name: 'Coffee',
    station: 'Barista',
    price: 6000,
    instructions: 'No sugar',
    note: 'No sugar',
  });
});

test('website orders with unsupported station routing fail explicitly', () => {
  assert.throws(
    () => groupPublicOrderItemsByStation([{ name: 'Shisha', station: 'Shisha' }]),
    /cannot currently be sent to the shisha station/
  );
});
