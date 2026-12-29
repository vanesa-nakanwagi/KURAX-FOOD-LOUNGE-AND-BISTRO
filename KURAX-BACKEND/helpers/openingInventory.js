const OPENING_INVENTORY_STATIONS = new Set(['KITCHEN', 'BAR', 'BARISTA']);
const MAX_AMOUNT = 9999999999.99;
const MAX_QUANTITY = 999999999.999;

function validDate(value) {
  const date = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function positiveDecimal(value, maxScale) {
  const text = String(value ?? '').trim();
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(text) || (text.split('.')[1] || '').length > maxScale) return false;
  return Number.isFinite(Number(text)) && Number(text) > 0;
}

export function normalizeOpeningInventoryInput(input = {}) {
  const businessDate = String(input.business_date || '').trim();
  const equityAccountCode = String(input.equity_account_code || '').trim();
  const notes = String(input.notes || '').trim();
  const sourceItems = input.items;

  if (!validDate(businessDate)) {
    throw Object.assign(new Error('Enter a valid opening inventory date.'), { statusCode: 400 });
  }
  if (!equityAccountCode) {
    throw Object.assign(new Error('Choose an opening balance equity account.'), { statusCode: 400 });
  }
  if (notes.length < 3 || notes.length > 500) {
    throw Object.assign(new Error('Enter an opening inventory note of 3 to 500 characters.'), { statusCode: 400 });
  }
  if (!Array.isArray(sourceItems) || sourceItems.length === 0) {
    throw Object.assign(new Error('Add at least one opening inventory item.'), { statusCode: 400 });
  }

  const seenItemIds = new Set();
  let totalValue = 0;
  const items = sourceItems.map((row) => {
    const itemId = Number(row?.item_id);
    const quantity = String(row?.quantity ?? '').trim();
    const unitCost = String(row?.unit_cost ?? '').trim();
    const station = String(row?.station || '').trim().toUpperCase();
    const locationId = Number(row?.location_id);

    if (!Number.isInteger(itemId) || itemId < 1) {
      throw Object.assign(new Error('Choose a valid inventory item.'), { statusCode: 400 });
    }
    if (seenItemIds.has(itemId)) {
      throw Object.assign(new Error('An inventory item can only appear once in an opening batch.'), { statusCode: 400 });
    }
    if (!positiveDecimal(quantity, 3) || Number(quantity) > MAX_QUANTITY) {
      throw Object.assign(new Error('Enter a positive quantity with no more than three decimal places.'), { statusCode: 400 });
    }
    if (!positiveDecimal(unitCost, 2) || Number(unitCost) > MAX_AMOUNT) {
      throw Object.assign(new Error('Enter a positive unit cost with no more than two decimal places.'), { statusCode: 400 });
    }
    if (!OPENING_INVENTORY_STATIONS.has(station)) {
      throw Object.assign(new Error('Opening inventory supports Kitchen, Bar, and Barista items only.'), { statusCode: 400 });
    }
    if (!Number.isInteger(locationId) || locationId < 1) {
      throw Object.assign(new Error('Choose a valid storage location for every item.'), { statusCode: 400 });
    }

    seenItemIds.add(itemId);
    const numericQuantity = Number(quantity);
    const numericUnitCost = Number(unitCost);
    const lineValue = Math.round((numericQuantity * numericUnitCost + Number.EPSILON) * 100) / 100;
    totalValue = Math.round((totalValue + lineValue + Number.EPSILON) * 100) / 100;
    if (lineValue <= 0 || totalValue > MAX_AMOUNT) {
      throw Object.assign(new Error('The opening inventory value is outside the supported amount.'), { statusCode: 400 });
    }

    return {
      item_id: itemId,
      quantity: numericQuantity,
      unit_cost: numericUnitCost,
      station,
      location_id: locationId,
      line_value: lineValue,
    };
  });

  return {
    business_date: businessDate,
    equity_account_code: equityAccountCode,
    notes,
    total_value: totalValue,
    items,
  };
}

export function applyOpeningInventoryLineToStock(item, line) {
  const currentQuantity = Number(item?.current_quantity || 0);
  const currentValue = Number(item?.inventory_value || 0);
  const expectedQuantity = Number(line?.expected_quantity || 0);
  const expectedValue = Number(line?.expected_inventory_value || 0);
  if (Math.abs(currentQuantity - expectedQuantity) > 0.0001
    || Math.abs(currentValue - expectedValue) > 0.01) {
    throw Object.assign(
      new Error(`Stock for ${item?.item_name || 'this item'} changed after the opening inventory was recorded. Reconcile it before posting.`),
      { statusCode: 409 }
    );
  }
  if (Math.abs(currentQuantity) > 0.0001 || Math.abs(currentValue) > 0.01) {
    throw Object.assign(
      new Error(`${item?.item_name || 'This item'} already has recorded stock. Opening inventory will not overwrite or duplicate it.`),
      { statusCode: 409 }
    );
  }

  return {
    current_quantity: Number(line.quantity),
    inventory_value: Number(line.total_value),
    unit_cost: Number(line.unit_cost),
  };
}

export function assertOpeningInventoryCanPost(batch) {
  if (batch?.journal_entry_id || batch?.posted_at) {
    throw Object.assign(new Error('This opening inventory batch has already been posted.'), { statusCode: 409 });
  }
  if (!['Posting', 'Pending Approval', 'Approved'].includes(batch?.status)) {
    throw Object.assign(new Error('This opening inventory batch is not available for posting.'), { statusCode: 409 });
  }
}

export function assertOpeningInventoryItemsNotPosted(rows = []) {
  if (rows.length) {
    throw Object.assign(
      new Error('At least one item already has a posted opening inventory balance.'),
      { statusCode: 409 }
    );
  }
}

export function assertOpeningInventoryJournalCanReverse(journalEntry) {
  if (String(journalEntry?.source_transaction || '').startsWith('OPENING-INVENTORY:')) {
    throw Object.assign(
      new Error('Opening inventory journals are immutable. Use an audited inventory correction instead.'),
      { statusCode: 409 }
    );
  }
}

export function buildOpeningInventoryJournalLines(totalValue, equityAccount) {
  const amount = Math.round((Number(totalValue) + Number.EPSILON) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) {
    throw Object.assign(new Error('The opening inventory total must be a positive supported amount.'), { statusCode: 400 });
  }
  if (!equityAccount?.code || !equityAccount?.name) {
    throw Object.assign(new Error('Choose an active opening balance equity account.'), { statusCode: 400 });
  }
  return [
    { accountCode: '1201', accountName: 'Inventory', debit: amount, credit: 0 },
    { accountCode: equityAccount.code, accountName: equityAccount.name, debit: 0, credit: amount },
  ];
}
