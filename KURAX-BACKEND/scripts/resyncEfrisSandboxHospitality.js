import pool from '../db.js';
import { getEfrisMenuMappings } from '../helpers/efrisMenu.js';
import { createEfrisService } from '../services/efrisService.js';

const execute = process.argv.includes('--execute');
const efris = createEfrisService();

function mappingNeedsSync(menu, mappings) {
  return menu.efris_synced !== true
    || String(menu.efris_goods_code || '') !== mappings.efris_goods_code
    || String(menu.efris_commodity_category_code || menu.efris_goods_category_id || '') !== mappings.efris_commodity_category_code
    || String(menu.efris_measure_unit || menu.efris_unit_of_measure || '') !== mappings.efris_measure_unit
    || String(menu.efris_goods_type_code || '') !== mappings.efris_goods_type_code;
}

try {
  const result = await pool.query(
    `SELECT *
     FROM public.menus
     WHERE is_active IS TRUE
       AND (
         LOWER(TRIM(COALESCE(station, ''))) = 'barista'
         OR LOWER(TRIM(COALESCE(category, ''))) = 'barista'
         OR LOWER(TRIM(COALESCE(name, ''))) = 'sky blue drop'
       )
     ORDER BY id`,
  );
  const menus = result.rows;
  const targetMappings = menus.map((menu) => ({
    menu,
    mappings: getEfrisMenuMappings(menu),
  }));
  const skyBlueDrop = targetMappings.find(
    ({ menu }) => String(menu.name).trim().toLowerCase() === 'sky blue drop',
  );
  const otherBarista = targetMappings.find(({ menu }) => (
    Number(menu.id) !== Number(skyBlueDrop?.menu.id)
    && (
      String(menu.station || '').trim().toLowerCase() === 'barista'
      || String(menu.category || '').trim().toLowerCase() === 'barista'
    )
  ));

  if (!skyBlueDrop) throw new Error('Active SKY BLUE DROP menu item was not found.');
  if (!otherBarista) throw new Error('No other active Barista menu item is available for T109 testing.');
  for (const { menu, mappings } of [skyBlueDrop, otherBarista]) {
    if (mappings.efris_goods_type_code !== '102'
      || mappings.efris_commodity_category_code !== '90101501'
      || mappings.efris_measure_unit !== '102') {
      throw new Error(`${menu.name} did not resolve to the non-stock restaurant service mapping.`);
    }
  }

  const plan = {
    environment: 'EFRIS test sandbox',
    syncItems: targetMappings.map(({ menu, mappings }) => ({
      id: menu.id,
      name: menu.name,
      goodsCode: mappings.efris_goods_code,
      goodsTypeCode: mappings.efris_goods_type_code,
      commodityCategoryCode: mappings.efris_commodity_category_code,
    })),
    fiscalizeItems: [skyBlueDrop, otherBarista].map(({ menu }) => ({
      id: menu.id,
      name: menu.name,
    })),
    sendsT131: false,
  };

  if (!execute) {
    console.log(JSON.stringify({ ok: true, dryRun: true, plan }, null, 2));
  } else {
    if (!efris.isEnabled()) throw new Error('EFRIS is disabled; no sandbox requests were sent.');

    for (const { menu, mappings } of targetMappings) {
      if (!mappingNeedsSync(menu, mappings)) {
        console.log(JSON.stringify({
          step: 'T130',
          id: menu.id,
          name: menu.name,
          goodsCode: mappings.efris_goods_code,
          skipped: true,
        }));
        continue;
      }
      const sync = await efris.syncMenuItem({ ...menu, ...mappings, efris_synced: false });
      await pool.query(
        `UPDATE public.menus
         SET efris_goods_code = $1,
             efris_commodity_category_code = $2,
             efris_goods_category_id = $2,
             efris_measure_unit = $3,
             efris_unit_of_measure = $3,
             efris_tax_category = $4,
             efris_tax_category_code = $4,
             efris_tax_rate = $5,
             efris_goods_type_code = $6,
             efris_synced = TRUE,
             efris_synced_at = NOW(),
             updated_at = NOW()
         WHERE id = $7`,
        [
          mappings.efris_goods_code,
          mappings.efris_commodity_category_code,
          mappings.efris_measure_unit,
          mappings.efris_tax_category,
          mappings.efris_tax_rate,
          mappings.efris_goods_type_code,
          menu.id,
        ],
      );
      console.log(JSON.stringify({
        step: 'T130',
        id: menu.id,
        name: menu.name,
        goodsCode: sync.goodsCode,
        operationType: sync.operationType,
        goodsTypeCode: mappings.efris_goods_type_code,
      }));
    }

    const fiscalizations = [];
    for (const { menu, mappings } of [skyBlueDrop, otherBarista]) {
      const price = Number(menu.price);
      if (!Number.isFinite(price) || price <= 0) {
        throw new Error(`${menu.name} needs a positive menu price for T109 testing.`);
      }
      const fiscal = await efris.fiscalizeOrder({
        id: `SANDBOX-SERVICE-${menu.id}-${Date.now()}`,
        payment_method: 'Cash',
        items: [{
          ...menu,
          ...mappings,
          quantity: 1,
          price,
          total: price,
        }],
      });
      if (!fiscal.fdn) throw new Error(`T109 returned no FDN for ${menu.name}.`);
      fiscalizations.push({
        id: menu.id,
        name: menu.name,
        fdn: fiscal.fdn,
        verificationCode: fiscal.verificationCode,
        qrCode: fiscal.qrCode,
      });
    }
    console.log(JSON.stringify({ ok: true, plan, fiscalizations }, null, 2));
  }
} finally {
  await pool.end();
}
