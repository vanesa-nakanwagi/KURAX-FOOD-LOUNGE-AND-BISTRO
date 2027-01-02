import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:65432/menu_profitability_test';
process.env.JWT_SECRET = 'menu-profitability-route-test-secret';
const [{ default: pool }, { default: reportRoutes }, { createSessionToken }] = await Promise.all([
  import('../db.js'),
  import('../routes/reportRoutes.js'),
  import('../middleware/sessionTokens.js'),
]);

const accountant = { id: 91, name: 'Report Accountant', role: 'ACCOUNTANT', is_active: true };

async function withServer(app, callback) {
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  try {
    return await callback(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test('menu profitability uses source order items instead of payment-copy snapshots', async () => {
  const calls = [];
  const originalQuery = pool.query;
  pool.query = async (sql) => {
    calls.push(sql);
    if (sql.includes('SELECT id, name, role, is_active FROM public.staff')) {
      return { rows: [accountant] };
    }
    if (sql.includes('AS quantity_sold') && sql.includes('FROM public.orders o')) {
      return {
        rows: [{
          menu_name: 'Chicken Burger',
          category: 'Fast Foods',
          quantity_sold: '1',
          gross_sales: '25000',
          net_sales: '25000',
          discounts: '0',
          menu_discounts: '0',
          special_discounts: '0',
          is_recipe_based: false,
        }],
      };
    }
    return { rows: [] };
  };

  try {
    const app = express();
    app.use('/api/reports', reportRoutes);
    const token = createSessionToken({ ...accountant, scope: 'restaurant' });

    await withServer(app, async (url) => {
      const response = await fetch(`${url}/api/reports/menu-profitability?startDate=2026-12-01&endDate=2026-12-04`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json();

      assert.equal(response.status, 200);
      assert.equal(result.rows[0].menu_name, 'Chicken Burger');
      assert.equal(result.rows[0].quantity_sold, 1);
    });
  } finally {
    pool.query = originalQuery;
  }

  const salesQuery = calls.find(sql => sql.includes('AS quantity_sold') && sql.includes('FROM public.orders o'));
  const directCostQuery = calls.find(sql => sql.includes('WITH sold_lines AS'));
  for (const query of [salesQuery, directCostQuery]) {
    assert.ok(query);
    assert.match(query, /COALESCE\(jsonb_array_length\(o\.original_order_ids\), 0\) = 0/);
    assert.doesNotMatch(query, /mirror\.original_order_ids/);
    assert.match(query, /paidAmount/);
    assert.doesNotMatch(query, /original_order_ids::text LIKE/);
  }
  assert.match(salesQuery, /COALESCE\(o\.business_date/);
  assert.match(directCostQuery, /sold\.business_date/);
  assert.match(directCostQuery, /linked_inventory_item_id/);
  assert.match(directCostQuery, /menu_ref\.inventory_item_id/);
});

test('menu profitability gross sales include approved voids separately from discounts', async () => {
  const originalQuery = pool.query;
  pool.query = async (sql) => {
    if (sql.includes('SELECT id, name, role, is_active FROM public.staff')) {
      return { rows: [accountant] };
    }
    if (sql.includes('AS quantity_sold') && sql.includes('FROM public.orders o')) {
      return {
        rows: [
          {
            menu_name: 'Chicken Chips Combo',
            category: 'Food',
            quantity_sold: '1',
            gross_sales: '70000',
            net_sales: '45000',
            discounts: '25000',
            menu_discounts: '25000',
            special_discounts: '0',
            is_recipe_based: false,
          },
          {
            menu_name: 'Other item',
            category: 'Food',
            quantity_sold: '1',
            gross_sales: '225000',
            net_sales: '155000',
            discounts: '70000',
            menu_discounts: '0',
            special_discounts: '0',
            complimentary_waived: '70000',
            is_recipe_based: false,
          },
        ],
      };
    }
    if (sql.includes('FROM public.void_requests vr') && sql.includes('AS voided_sales')) {
      return { rows: [{ menu_name: 'Other item', category: 'Food', voided_sales: '45000' }] };
    }
    return { rows: [] };
  };

  try {
    const app = express();
    app.use('/api/reports', reportRoutes);
    const token = createSessionToken({ ...accountant, scope: 'restaurant' });

    await withServer(app, async (url) => {
      const response = await fetch(`${url}/api/reports/menu-profitability?startDate=2026-12-01&endDate=2026-12-31`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json();

      assert.equal(response.status, 200);
      assert.equal(result.summary.totalGrossSales, 340000);
      assert.equal(result.summary.totalApprovedVoids, 45000);
      assert.equal(result.summary.totalDiscounts, 25000);
      assert.equal(result.summary.totalComplimentaryWaived, 70000);
      assert.equal(result.summary.totalNetSales, 200000);
      assert.equal(result.rows.find((row) => row.menu_name === 'Other item').gross_sales, 270000);
      assert.equal(result.rows.find((row) => row.menu_name === 'Other item').voided_sales, 45000);
    });
  } finally {
    pool.query = originalQuery;
  }
});

test('menu profitability restores audited gross and reports a special discount only once', async () => {
  const queries = [];
  const originalQuery = pool.query;
  pool.query = async (sql) => {
    queries.push(sql);
    if (sql.includes('SELECT id, name, role, is_active FROM public.staff')) {
      return { rows: [accountant] };
    }
    if (sql.includes('AS quantity_sold') && sql.includes('FROM public.orders o')) {
      return {
        rows: [{
          menu_name: 'Chicken Burger',
          category: 'Fast Foods',
          quantity_sold: '1',
          gross_sales: '30000',
          net_sales: '20000',
          discounts: '10000',
          menu_discounts: '0',
          special_discounts: '10000',
          is_recipe_based: false,
        }],
      };
    }
    if (sql.includes('FROM public.special_bill_discount_audit audit')) {
      return {
        rows: [{
          order_id: 501,
          discount_amount: '10000',
          original_bill_amount: '40000',
          items: [{
            name: 'Chicken Burger',
            category: 'Fast Foods',
            station: 'kitchen',
            price: 15000,
            quantity: 2,
            payment_confirmed: true,
            specialBillDiscountAmount: 10000,
          }],
        }],
      };
    }
    return { rows: [] };
  };

  try {
    const app = express();
    app.use('/api/reports', reportRoutes);
    const token = createSessionToken({ ...accountant, scope: 'restaurant' });

    await withServer(app, async (url) => {
      const response = await fetch(`${url}/api/reports/menu-profitability?startDate=2026-12-01&endDate=2026-12-31`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json();

      assert.equal(response.status, 200);
      assert.equal(result.summary.totalGrossSales, 40000);
      assert.equal(result.summary.totalSpecialDiscounts, 10000);
      assert.equal(result.summary.totalDiscounts, 10000);
      assert.equal(result.summary.totalNetSales, 30000);
      assert.equal(result.rows[0].gross_sales, 40000);
      assert.equal(result.rows[0].net_sales, 30000);
    });
  } finally {
    pool.query = originalQuery;
  }

  const auditQuery = queries.find((sql) => sql.includes('FROM public.special_bill_discount_audit audit'));
  assert.ok(auditQuery);
  assert.match(auditQuery, /LOWER\(COALESCE\(cq\.status, ''\)\) = 'confirmed'/);
});

test('menu profitability defaults its end date to the active business date', async () => {
  const originalQuery = pool.query;
  pool.query = async (sql) => {
    if (sql.includes('SELECT id, name, role, is_active FROM public.staff')) {
      return { rows: [accountant] };
    }
    if (sql.includes('AS quantity_sold') && sql.includes('FROM public.orders o')) {
      return { rows: [] };
    }
    return { rows: [] };
  };

  try {
    const app = express();
    app.use((req, res, next) => {
      req.businessDate = '2026-12-21';
      next();
    });
    app.use('/api/reports', reportRoutes);
    const token = createSessionToken({ ...accountant, scope: 'restaurant' });

    await withServer(app, async (url) => {
      const response = await fetch(`${url}/api/reports/menu-profitability`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json();

      assert.equal(response.status, 200);
      assert.equal(result.endDate, '2026-12-21');
    });
  } finally {
    pool.query = originalQuery;
  }
});
