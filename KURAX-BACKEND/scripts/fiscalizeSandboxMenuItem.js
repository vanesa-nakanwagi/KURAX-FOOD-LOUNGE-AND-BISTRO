import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pool from '../db.js';
import { getEfrisMenuMappings } from '../helpers/efrisMenu.js';
import { createEfrisService } from '../services/efrisService.js';

const backendDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
dotenv.config({ path: path.resolve(backendDirectory, '..', '.env') });
dotenv.config({ path: path.join(backendDirectory, '.env') });

function optionValue(name) {
  const prefix = `--${name}=`;
  const argument = process.argv.find((value) => value.startsWith(prefix));
  return argument ? argument.slice(prefix.length) : null;
}

function positiveNumber(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    throw new Error(`${label} must be a positive number.`);
  }
  return number;
}

const menuId = process.argv[2];
const quantity = positiveNumber(optionValue('quantity') || '100', 'Stock quantity');
const stockUnitPriceOption = optionValue('stock-unit-price');
const expectedName = optionValue('expected-name');
const execute = process.argv.includes('--execute');
const stockOnly = process.argv.includes('--stock-only');

if (!menuId || !/^\d+$/.test(menuId)) {
  throw new Error(
    'Usage: node scripts/fiscalizeSandboxMenuItem.js <menu-id> --stock-unit-price=<test-value> [--expected-name="MINUTE MAID"] [--quantity=100] [--stock-only] [--execute]',
  );
}
if (!stockUnitPriceOption) {
  throw new Error('Provide --stock-unit-price with the sandbox stock-in unit value.');
}
const stockUnitPrice = positiveNumber(stockUnitPriceOption, 'Stock unit price');

try {
  const result = await pool.query(
    `SELECT *
     FROM public.menus
     WHERE id = $1 AND is_active IS TRUE`,
    [menuId],
  );
  const menu = result.rows[0];
  if (!menu) throw new Error(`Active menu item ${menuId} was not found.`);
  if (expectedName && String(menu.name).trim().toLowerCase() !== expectedName.trim().toLowerCase()) {
    throw new Error(`Menu item ${menuId} is "${menu.name}", not "${expectedName}".`);
  }

  const mappings = getEfrisMenuMappings(menu);
  if (mappings.efris_goods_type_code !== '101') {
    throw new Error(
      `${menu.name} is mapped as EFRIS type ${mappings.efris_goods_type_code}; only stock-tracked goods (101) can use this test.`,
    );
  }
  const unitPrice = positiveNumber(menu.price, 'Menu sale price');
  const plan = {
    environment: 'EFRIS test sandbox',
    menuId: menu.id,
    name: menu.name,
    goodsCode: mappings.efris_goods_code,
    quantity,
    stockUnitPrice,
    salePrice: unitPrice,
    sendsT131: execute,
    willCreateTestInvoice: execute && !stockOnly,
  };

  if (!execute) {
    console.log(JSON.stringify({ ok: true, dryRun: true, plan }, null, 2));
  } else {
    const service = createEfrisService();
    if (!service.isEnabled()) {
      throw new Error('EFRIS is disabled; no sandbox requests were sent.');
    }

    await service.syncMenuItem({ ...menu, ...mappings, efris_synced: false });
    const stockIn = await service.stockInGoods({
      goodsCode: mappings.efris_goods_code,
      measureUnit: mappings.efris_measure_unit,
      goodsTypeCode: mappings.efris_goods_type_code,
      quantity,
      unitPrice: stockUnitPrice,
      remarks: `Sandbox opening-stock test for menu ${menu.id}`,
    });
    console.log(JSON.stringify({
      step: 'T131',
      stockedIn: stockIn.stockedIn,
      goodsCode: stockIn.goodsCode,
      quantity: stockIn.quantity,
    }));
    if (!stockOnly) {
      const fiscal = await service.fiscalizeOrder({
        id: `SANDBOX-MENU-${menu.id}-${Date.now()}`,
        payment_method: 'Cash',
        items: [{
          ...menu,
          ...mappings,
          quantity: 1,
          price: unitPrice,
          total: unitPrice,
        }],
      });
      if (!fiscal.fdn) {
        throw new Error('EFRIS T109 completed without returning an FDN.');
      }
      console.log(JSON.stringify({
        ok: true,
        plan,
        stockIn: { stockedIn: stockIn.stockedIn, quantity: stockIn.quantity },
        fiscalization: {
          fdn: fiscal.fdn,
          verificationCode: fiscal.verificationCode,
          qrCode: fiscal.qrCode,
        },
      }, null, 2));
    } else {
      console.log(JSON.stringify({
        ok: true,
        plan,
        stockIn: { stockedIn: stockIn.stockedIn, quantity: stockIn.quantity },
      }, null, 2));
    }
  }
} finally {
  await pool.end();
}
