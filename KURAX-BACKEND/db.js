// db.js
import pg from 'pg';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { Pool } = pg;
const backendDirectory = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(backendDirectory, '..', '.env');
const backendEnvPath = path.join(backendDirectory, '.env');
dotenv.config({ path: rootEnvPath });
dotenv.config({ path: backendEnvPath });
dotenv.config();

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error('DATABASE_URL is not configured.');
}

const pool = new Pool({ connectionString });

export async function ensureDatabaseSchema() {
  const statements = [
    `CREATE TABLE IF NOT EXISTS public.staff (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE,
      phone TEXT,
      role TEXT NOT NULL DEFAULT 'WAITER',
      password_hash TEXT,
      pin TEXT,
      pin_salt TEXT,
      pin_hash TEXT,
      is_active BOOLEAN DEFAULT true,
      is_permitted BOOLEAN DEFAULT false,
      is_requesting BOOLEAN NOT NULL DEFAULT false,
      daily_order_target INTEGER DEFAULT 0,
      monthly_income_target NUMERIC DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `ALTER TABLE IF EXISTS public.staff ADD COLUMN IF NOT EXISTS pin TEXT;`,
    `ALTER TABLE IF EXISTS public.staff ADD COLUMN IF NOT EXISTS pin_salt TEXT;`,
    `ALTER TABLE IF EXISTS public.staff ADD COLUMN IF NOT EXISTS pin_hash TEXT;`,
    `ALTER TABLE IF EXISTS public.staff ADD COLUMN IF NOT EXISTS is_permitted BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.staff ADD COLUMN IF NOT EXISTS is_requesting BOOLEAN NOT NULL DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.staff ADD COLUMN IF NOT EXISTS daily_order_target INTEGER DEFAULT 0;`,
    `ALTER TABLE IF EXISTS public.staff ADD COLUMN IF NOT EXISTS monthly_income_target NUMERIC DEFAULT 0;`,
    `ALTER TABLE IF EXISTS public.tables
       ADD COLUMN IF NOT EXISTS assigned_staff_id INTEGER REFERENCES public.staff(id) ON DELETE SET NULL,
       ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ;`,
    `CREATE TABLE IF NOT EXISTS public.orders (
      id SERIAL PRIMARY KEY,
      table_name TEXT,
      staff_name TEXT,
      staff_id INTEGER REFERENCES public.staff(id) ON DELETE SET NULL,
      staff_role TEXT,
      items JSONB DEFAULT '[]'::jsonb,
      total NUMERIC DEFAULT 0,
      status TEXT DEFAULT 'Pending',
      payment_method TEXT DEFAULT 'Cash',
      is_paid BOOLEAN DEFAULT false,
      payment_confirmed BOOLEAN DEFAULT false,
      paid_at TIMESTAMPTZ,
      transaction_id TEXT,
      public_order_ref TEXT,
      client_submission_key TEXT,
      client_name TEXT,
      client_phone TEXT,
      order_type TEXT DEFAULT 'Dine-in',
      delivery_address TEXT,
      delivery_note TEXT,
      sent_to_cashier BOOLEAN DEFAULT false,
      shift_cleared BOOLEAN DEFAULT false,
      day_cleared BOOLEAN DEFAULT false,
      void_reason TEXT,
      timestamp TIMESTAMPTZ DEFAULT NOW(),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS payment_confirmed BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS credit_approved BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS original_order_ids JSONB DEFAULT '[]'::jsonb;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS transaction_id TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS public_order_ref TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS client_submission_key TEXT;`,
    `CREATE UNIQUE INDEX IF NOT EXISTS orders_client_submission_key_unique
       ON public.orders (client_submission_key)
       WHERE client_submission_key IS NOT NULL;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS sent_to_cashier BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS is_archived BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS date TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS business_date DATE;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS rider_id INTEGER;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS rider_name TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS rider_phone TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS delivery_status TEXT DEFAULT 'Pending';`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS order_type TEXT DEFAULT 'Dine-in';`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS client_name TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS client_phone TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS delivery_address TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS delivery_note TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS is_permitted BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS shift_cleared BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS day_cleared BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS staff_role TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS void_reason TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS payment_method TEXT DEFAULT 'Cash';`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS is_paid BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS efris_fdn TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS efris_verification_code TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS efris_qr_code TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS efris_business_tin TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS efris_business_address TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS efris_tax_details JSONB;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS efris_status TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS efris_error TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS efris_synced_at TIMESTAMPTZ;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS efris_payment_group_id UUID;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS efris_fiscal_items JSONB;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS efris_payment_lines JSONB;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS special_bill_discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0;`,
    `CREATE TABLE IF NOT EXISTS public.void_requests (
      id SERIAL PRIMARY KEY,
      order_id INTEGER REFERENCES public.orders(id) ON DELETE CASCADE,
      item_name TEXT NOT NULL,
      reason TEXT,
      table_name TEXT,
      waiter_name TEXT,
      requested_by TEXT,
      status TEXT DEFAULT 'Pending',
      approved_by TEXT,
      rejected_by TEXT,
      resolved_by TEXT,
      resolved_at TIMESTAMPTZ,
      original_price NUMERIC(12,2),
      original_quantity NUMERIC(12,3),
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `ALTER TABLE IF EXISTS public.void_requests
       ADD COLUMN IF NOT EXISTS original_price NUMERIC(12,2),
       ADD COLUMN IF NOT EXISTS original_quantity NUMERIC(12,3);`,
    `CREATE TABLE IF NOT EXISTS public.notification_devices (
      id SERIAL PRIMARY KEY,
      user_scope TEXT NOT NULL CHECK (user_scope IN ('restaurant', 'shisha')),
      user_id INTEGER NOT NULL,
      firebase_installation_id TEXT,
      installation_id TEXT,
      fcm_token TEXT NOT NULL,
      platform TEXT NOT NULL CHECK (platform IN ('web', 'android', 'ios')),
      browser TEXT DEFAULT 'unknown',
      user_agent TEXT,
      is_pwa BOOLEAN NOT NULL DEFAULT false,
      permission_status TEXT NOT NULL DEFAULT 'default' CHECK (permission_status IN ('default', 'granted', 'denied')),
      notifications_enabled BOOLEAN NOT NULL DEFAULT true,
      is_active BOOLEAN NOT NULL DEFAULT true,
      active BOOLEAN NOT NULL DEFAULT true,
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `ALTER TABLE IF EXISTS public.notification_devices ADD COLUMN IF NOT EXISTS firebase_installation_id TEXT;`,
    `ALTER TABLE IF EXISTS public.notification_devices ADD COLUMN IF NOT EXISTS installation_id TEXT;`,
    `ALTER TABLE IF EXISTS public.notification_devices ADD COLUMN IF NOT EXISTS browser TEXT DEFAULT 'unknown';`,
    `ALTER TABLE IF EXISTS public.notification_devices ADD COLUMN IF NOT EXISTS user_agent TEXT;`,
    `ALTER TABLE IF EXISTS public.notification_devices ADD COLUMN IF NOT EXISTS is_pwa BOOLEAN NOT NULL DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.notification_devices ADD COLUMN IF NOT EXISTS permission_status TEXT NOT NULL DEFAULT 'default';`,
    `ALTER TABLE IF EXISTS public.notification_devices ADD COLUMN IF NOT EXISTS notifications_enabled BOOLEAN NOT NULL DEFAULT true;`,
    `ALTER TABLE IF EXISTS public.notification_devices ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true;`,
    `ALTER TABLE IF EXISTS public.notification_devices ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ DEFAULT NOW();`,
    `ALTER TABLE IF EXISTS public.notification_devices ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();`,
    `UPDATE public.notification_devices SET installation_id = firebase_installation_id WHERE installation_id IS NULL AND firebase_installation_id IS NOT NULL;`,
    `UPDATE public.notification_devices SET active = true WHERE active IS NULL;`,
    `UPDATE public.notification_devices SET is_active = active WHERE is_active IS NULL;`,
    `UPDATE public.notification_devices SET notifications_enabled = true WHERE notifications_enabled IS NULL;`,
    `UPDATE public.notification_devices SET permission_status = 'default' WHERE permission_status IS NULL;`,
    `DO $$ DECLARE constraint_record RECORD; BEGIN
      FOR constraint_record IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.notification_devices'::regclass
          AND contype = 'u'
          AND pg_get_constraintdef(oid) IN ('UNIQUE (firebase_installation_id)', 'UNIQUE (installation_id)')
      LOOP
        EXECUTE format('ALTER TABLE public.notification_devices DROP CONSTRAINT %I', constraint_record.conname);
      END LOOP;
    END $$;`,
    `DROP INDEX IF EXISTS public.notification_devices_installation_id_unique;`,
    `CREATE UNIQUE INDEX IF NOT EXISTS notification_devices_user_installation_unique
      ON public.notification_devices (user_scope, user_id, installation_id)
      WHERE installation_id IS NOT NULL;`,
    `CREATE INDEX IF NOT EXISTS notification_devices_user_scope_user_active_idx
      ON public.notification_devices (user_scope, user_id) WHERE active = true OR is_active = true;`,

    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS payment_confirmed BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS credit_approved BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS original_order_ids JSONB DEFAULT '[]'::jsonb;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS transaction_id TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS public_order_ref TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS sent_to_cashier BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS is_archived BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS date TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS business_date DATE;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS rider_id INTEGER;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS rider_name TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS rider_phone TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS delivery_status TEXT DEFAULT 'Pending';`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS order_type TEXT DEFAULT 'Dine-in';`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS client_name TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS client_phone TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS delivery_address TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS delivery_note TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS is_permitted BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS shift_cleared BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS day_cleared BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS staff_role TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS void_reason TEXT;`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS payment_method TEXT DEFAULT 'Cash';`,
    `ALTER TABLE IF EXISTS public.orders ADD COLUMN IF NOT EXISTS is_paid BOOLEAN DEFAULT false;`,

    `ALTER TABLE IF EXISTS public.daily_summary ADD COLUMN IF NOT EXISTS total_settled_credits NUMERIC DEFAULT 0;`,
    `ALTER TABLE IF EXISTS public.daily_summary ADD COLUMN IF NOT EXISTS day_closed BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.daily_summary ADD COLUMN IF NOT EXISTS closed_by TEXT;`,
    `ALTER TABLE IF EXISTS public.daily_summary ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;`,
    `ALTER TABLE IF EXISTS public.daily_summary ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();`,

    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS shift_cleared BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS order_type TEXT DEFAULT 'dine-in';`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS rider_name TEXT;`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS rider_id INTEGER;`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS business_date DATE;`,

    `ALTER TABLE IF EXISTS public.staff_shifts ADD COLUMN IF NOT EXISTS petty_cash_spent NUMERIC DEFAULT 0;`,
    `ALTER TABLE IF EXISTS public.staff_shifts ADD COLUMN IF NOT EXISTS credit_approved_amt NUMERIC DEFAULT 0;`,
    `ALTER TABLE IF EXISTS public.staff_shifts ADD COLUMN IF NOT EXISTS credit_approved INTEGER DEFAULT 0;`,
    `ALTER TABLE IF EXISTS public.staff_shifts ADD COLUMN IF NOT EXISTS credit_rejected INTEGER DEFAULT 0;`,

    `CREATE TABLE IF NOT EXISTS public.menus (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      price NUMERIC(12,2) NOT NULL DEFAULT 0,
      category TEXT,
      station TEXT,
      image_url TEXT,
      is_available BOOLEAN DEFAULT true,
      published BOOLEAN DEFAULT false,
      customer_visible BOOLEAN DEFAULT false,
      website_published BOOLEAN NOT NULL DEFAULT false,
      website_extra_fee NUMERIC(12,2) NOT NULL DEFAULT 0,
      is_active BOOLEAN DEFAULT true,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `ALTER TABLE IF EXISTS public.menus
       ADD COLUMN IF NOT EXISTS efris_goods_category_id TEXT,
       ADD COLUMN IF NOT EXISTS efris_goods_category_name TEXT,
       ADD COLUMN IF NOT EXISTS efris_unit_of_measure TEXT,
       ADD COLUMN IF NOT EXISTS efris_tax_category_code TEXT,
       ADD COLUMN IF NOT EXISTS efris_tax_rate NUMERIC(6,4);`,
    `ALTER TABLE IF EXISTS public.menus
       ADD COLUMN IF NOT EXISTS efris_goods_code TEXT,
       ADD COLUMN IF NOT EXISTS efris_commodity_category_code TEXT,
       ADD COLUMN IF NOT EXISTS efris_measure_unit TEXT,
       ADD COLUMN IF NOT EXISTS efris_tax_category TEXT,
       ADD COLUMN IF NOT EXISTS efris_goods_type_code TEXT NOT NULL DEFAULT '101',
       ADD COLUMN IF NOT EXISTS efris_synced BOOLEAN NOT NULL DEFAULT false,
       ADD COLUMN IF NOT EXISTS efris_synced_at TIMESTAMPTZ;`,
    `UPDATE public.menus
       SET efris_commodity_category_code = COALESCE(NULLIF(BTRIM(efris_commodity_category_code), ''), NULLIF(BTRIM(efris_goods_category_id), '')),
           efris_measure_unit = COALESCE(NULLIF(BTRIM(efris_measure_unit), ''), NULLIF(BTRIM(efris_unit_of_measure), '')),
           efris_tax_category = COALESCE(NULLIF(BTRIM(efris_tax_category), ''), NULLIF(BTRIM(efris_tax_category_code), ''))
       WHERE efris_commodity_category_code IS NULL
          OR efris_measure_unit IS NULL
          OR efris_tax_category IS NULL;`,
    `CREATE UNIQUE INDEX IF NOT EXISTS menus_efris_goods_code_unique
       ON public.menus (efris_goods_code)
       WHERE efris_goods_code IS NOT NULL AND BTRIM(efris_goods_code) <> '';`,
    `ALTER TABLE IF EXISTS public.menus ADD COLUMN IF NOT EXISTS description TEXT;`,
    `ALTER TABLE IF EXISTS public.menus ADD COLUMN IF NOT EXISTS image_url TEXT;`,
    `ALTER TABLE IF EXISTS public.menus ADD COLUMN IF NOT EXISTS is_available BOOLEAN DEFAULT true;`,
    `ALTER TABLE IF EXISTS public.menus ADD COLUMN IF NOT EXISTS customer_visible BOOLEAN DEFAULT false;`,
    `ALTER TABLE IF EXISTS public.menus ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;`,
    `ALTER TABLE IF EXISTS public.menus
       ADD COLUMN IF NOT EXISTS promotion_enabled BOOLEAN NOT NULL DEFAULT false,
       ADD COLUMN IF NOT EXISTS promotion_discount_type TEXT NOT NULL DEFAULT 'percentage',
       ADD COLUMN IF NOT EXISTS promotion_discount_value NUMERIC(12,2) NOT NULL DEFAULT 0,
       ADD COLUMN IF NOT EXISTS promotion_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
       ADD COLUMN IF NOT EXISTS promotion_starts_at TIMESTAMPTZ,
       ADD COLUMN IF NOT EXISTS promotion_ends_at TIMESTAMPTZ;`,
    `UPDATE public.menus
       SET promotion_enabled = true,
           promotion_discount_type = 'percentage',
           promotion_discount_value = promotion_discount_percent
       WHERE promotion_enabled = false
         AND promotion_discount_value = 0
         AND promotion_discount_percent > 0;`,
    `CREATE TABLE IF NOT EXISTS public.special_discount_settings (
       id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
       max_discount_type TEXT NOT NULL DEFAULT 'percentage',
       max_discount_value NUMERIC(12,2) NOT NULL DEFAULT 0,
       max_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
       updated_by INTEGER REFERENCES public.staff(id) ON DELETE SET NULL,
       updated_by_name TEXT,
       updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
     );`,
    `ALTER TABLE IF EXISTS public.special_discount_settings
       ADD COLUMN IF NOT EXISTS max_discount_type TEXT NOT NULL DEFAULT 'percentage',
       ADD COLUMN IF NOT EXISTS max_discount_value NUMERIC(12,2) NOT NULL DEFAULT 0,
       ADD COLUMN IF NOT EXISTS max_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
       ADD COLUMN IF NOT EXISTS updated_by INTEGER REFERENCES public.staff(id) ON DELETE SET NULL,
       ADD COLUMN IF NOT EXISTS updated_by_name TEXT,
       ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`,
    `UPDATE public.special_discount_settings
       SET max_discount_value = max_discount_percent
       WHERE max_discount_type = 'percentage'
         AND max_discount_value = 0
         AND max_discount_percent > 0;`,
    `INSERT INTO public.special_discount_settings
       (id, max_discount_type, max_discount_value, max_discount_percent)
     VALUES (1, 'percentage', 0, 0)
     ON CONFLICT (id) DO NOTHING;`,
    `CREATE TABLE IF NOT EXISTS public.combos (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      price NUMERIC(12,2) NOT NULL DEFAULT 0,
      category TEXT NOT NULL DEFAULT 'Fast Foods',
      station TEXT NOT NULL DEFAULT 'Kitchen',
      image_url TEXT,
      is_available BOOLEAN NOT NULL DEFAULT true,
      published BOOLEAN NOT NULL DEFAULT false,
      customer_visible BOOLEAN NOT NULL DEFAULT true,
      website_published BOOLEAN NOT NULL DEFAULT false,
      website_extra_fee NUMERIC(12,2) NOT NULL DEFAULT 0,
      regular_total NUMERIC(12,2) NOT NULL DEFAULT 0,
      discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      discount_percentage NUMERIC(12,2) NOT NULL DEFAULT 0,
      total_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
      gross_profit NUMERIC(12,2) NOT NULL DEFAULT 0,
      margin_percentage NUMERIC(12,2) NOT NULL DEFAULT 0,
      efris_goods_code TEXT,
      efris_commodity_category_code TEXT,
      efris_measure_unit TEXT,
      efris_tax_category TEXT,
      efris_tax_rate NUMERIC(6,4),
      efris_goods_type_code TEXT NOT NULL DEFAULT '102',
      efris_synced BOOLEAN NOT NULL DEFAULT false,
      efris_synced_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `ALTER TABLE IF EXISTS public.combos
       ADD COLUMN IF NOT EXISTS efris_goods_code TEXT,
       ADD COLUMN IF NOT EXISTS efris_commodity_category_code TEXT,
       ADD COLUMN IF NOT EXISTS efris_measure_unit TEXT,
       ADD COLUMN IF NOT EXISTS efris_tax_category TEXT,
       ADD COLUMN IF NOT EXISTS efris_tax_rate NUMERIC(6,4),
       ADD COLUMN IF NOT EXISTS efris_goods_type_code TEXT NOT NULL DEFAULT '102',
       ADD COLUMN IF NOT EXISTS efris_synced BOOLEAN NOT NULL DEFAULT false,
       ADD COLUMN IF NOT EXISTS efris_synced_at TIMESTAMPTZ;`,
    `CREATE UNIQUE INDEX IF NOT EXISTS combos_efris_goods_code_unique
       ON public.combos (efris_goods_code)
       WHERE efris_goods_code IS NOT NULL AND BTRIM(efris_goods_code) <> '';`,
    `CREATE TABLE IF NOT EXISTS public.combo_items (
      id SERIAL PRIMARY KEY,
      combo_id INTEGER NOT NULL REFERENCES public.combos(id) ON DELETE CASCADE,
      menu_item_id INTEGER NOT NULL REFERENCES public.menus(id) ON DELETE RESTRICT,
      quantity NUMERIC(12,2) NOT NULL CHECK (quantity > 0),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (combo_id, menu_item_id)
    );`,
    `CREATE TABLE IF NOT EXISTS public.daily_summary (
      id SERIAL PRIMARY KEY,
      summary_date DATE NOT NULL UNIQUE,
      total_gross NUMERIC DEFAULT 0,
      total_cash NUMERIC DEFAULT 0,
      total_card NUMERIC DEFAULT 0,
      total_mtn NUMERIC DEFAULT 0,
      total_airtel NUMERIC DEFAULT 0,
      total_credit NUMERIC DEFAULT 0,
      total_mixed NUMERIC DEFAULT 0,
      total_settled_credits NUMERIC DEFAULT 0,
      order_count INTEGER DEFAULT 0,
      day_closed BOOLEAN DEFAULT false,
      closed_by TEXT,
      closed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS public.daily_summaries (
      id SERIAL PRIMARY KEY,
      summary_date DATE NOT NULL UNIQUE,
      total_gross NUMERIC DEFAULT 0,
      total_cash NUMERIC DEFAULT 0,
      total_card NUMERIC DEFAULT 0,
      total_mtn NUMERIC DEFAULT 0,
      total_airtel NUMERIC DEFAULT 0,
      total_credit NUMERIC DEFAULT 0,
      total_mixed NUMERIC DEFAULT 0,
      total_settled_credits NUMERIC DEFAULT 0,
      order_count INTEGER DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
        WHERE i.indrelid = 'public.daily_summary'::regclass
          AND i.indisunique AND i.indisvalid AND i.indpred IS NULL
          AND i.indnkeyatts = 1 AND a.attname = 'summary_date'
      ) THEN
        CREATE UNIQUE INDEX daily_summary_summary_date_uidx ON public.daily_summary (summary_date);
      END IF;
    END $$;`,
    `DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_index i
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
        WHERE i.indrelid = 'public.daily_summaries'::regclass
          AND i.indisunique AND i.indisvalid AND i.indpred IS NULL
          AND i.indnkeyatts = 1 AND a.attname = 'summary_date'
      ) THEN
        CREATE UNIQUE INDEX daily_summaries_summary_date_uidx ON public.daily_summaries (summary_date);
      END IF;
    END $$;`,

    `CREATE TABLE IF NOT EXISTS public.cashier_queue (
      id SERIAL PRIMARY KEY,
      order_ids JSONB,
      table_name TEXT,
      label TEXT,
      amount NUMERIC DEFAULT 0,
      method TEXT DEFAULT 'Cash',
      settlement_status TEXT NOT NULL DEFAULT 'Pending',
      status TEXT DEFAULT 'Pending',
      requested_by TEXT,
      staff_id INTEGER,
      confirmed_by TEXT,
      confirmed_by_staff_id INTEGER,
      confirmed_at TIMESTAMPTZ,
      rejected_at TIMESTAMPTZ,
      reject_reason TEXT,
      transaction_id TEXT,
      is_item BOOLEAN DEFAULT false,
      item JSONB,
      credit_name TEXT,
      credit_phone TEXT,
      credit_pay_by TEXT,
      payment_details JSONB,
      order_type TEXT DEFAULT 'dine-in',
      rider_name TEXT,
      rider_id INTEGER,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      shift_cleared BOOLEAN DEFAULT false,
      business_date DATE
    );`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS settlement_status TEXT NOT NULL DEFAULT 'Pending';`,
    `ALTER TABLE IF EXISTS public.cashier_queue ALTER COLUMN method DROP NOT NULL;`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS payment_details JSONB;`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS public_order_ref TEXT;`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS confirmed_by_staff_id INTEGER;`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS efris_fdn TEXT;`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS efris_verification_code TEXT;`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS efris_qr_code TEXT;`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS efris_business_tin TEXT;`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS efris_business_address TEXT;`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS efris_tax_details JSONB;`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS efris_status TEXT;`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS efris_error TEXT;`,
    `ALTER TABLE IF EXISTS public.cashier_queue ADD COLUMN IF NOT EXISTS efris_synced_at TIMESTAMPTZ;`,
    `CREATE INDEX IF NOT EXISTS cashier_queue_confirmed_by_staff_date_idx
       ON public.cashier_queue (confirmed_by_staff_id, business_date, confirmed_at DESC)
       WHERE confirmed_by_staff_id IS NOT NULL;`,
    `CREATE TABLE IF NOT EXISTS public.special_bill_discount_audit (
       id SERIAL PRIMARY KEY,
       order_id INTEGER NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
       queue_id INTEGER REFERENCES public.cashier_queue(id) ON DELETE SET NULL,
       discount_type TEXT NOT NULL DEFAULT 'fixed',
       discount_value NUMERIC(12,2) NOT NULL DEFAULT 0,
       original_bill_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
       discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
       final_payable_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
       reason TEXT NOT NULL DEFAULT '',
       applied_by INTEGER REFERENCES public.staff(id) ON DELETE SET NULL,
       applied_by_name TEXT NOT NULL DEFAULT '',
       max_discount_type TEXT NOT NULL DEFAULT 'percentage',
       max_discount_value NUMERIC(12,2) NOT NULL DEFAULT 0,
       config_updated_by INTEGER REFERENCES public.staff(id) ON DELETE SET NULL,
       config_updated_by_name TEXT,
       applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
     );`,
    `ALTER TABLE IF EXISTS public.special_bill_discount_audit
       ADD COLUMN IF NOT EXISTS order_id INTEGER REFERENCES public.orders(id) ON DELETE CASCADE,
       ADD COLUMN IF NOT EXISTS queue_id INTEGER REFERENCES public.cashier_queue(id) ON DELETE SET NULL,
       ADD COLUMN IF NOT EXISTS discount_type TEXT NOT NULL DEFAULT 'fixed',
       ADD COLUMN IF NOT EXISTS discount_value NUMERIC(12,2) NOT NULL DEFAULT 0,
       ADD COLUMN IF NOT EXISTS original_bill_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
       ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
       ADD COLUMN IF NOT EXISTS final_payable_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
       ADD COLUMN IF NOT EXISTS reason TEXT NOT NULL DEFAULT '',
       ADD COLUMN IF NOT EXISTS applied_by INTEGER REFERENCES public.staff(id) ON DELETE SET NULL,
       ADD COLUMN IF NOT EXISTS applied_by_name TEXT NOT NULL DEFAULT '',
       ADD COLUMN IF NOT EXISTS max_discount_type TEXT NOT NULL DEFAULT 'percentage',
       ADD COLUMN IF NOT EXISTS max_discount_value NUMERIC(12,2) NOT NULL DEFAULT 0,
       ADD COLUMN IF NOT EXISTS config_updated_by INTEGER REFERENCES public.staff(id) ON DELETE SET NULL,
       ADD COLUMN IF NOT EXISTS config_updated_by_name TEXT,
       ADD COLUMN IF NOT EXISTS applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`,
    `CREATE INDEX IF NOT EXISTS special_bill_discount_audit_order_idx
       ON public.special_bill_discount_audit (order_id, applied_at DESC);`,
    `CREATE INDEX IF NOT EXISTS special_bill_discount_audit_date_idx
       ON public.special_bill_discount_audit (applied_at DESC);`,
    `CREATE UNIQUE INDEX IF NOT EXISTS cashier_queue_public_order_ref_unique
       ON public.cashier_queue (public_order_ref) WHERE public_order_ref IS NOT NULL;`,
    `CREATE TABLE IF NOT EXISTS public.public_payment_requests (
      id SERIAL PRIMARY KEY,
      cashier_queue_id INTEGER NOT NULL UNIQUE REFERENCES public.cashier_queue(id) ON DELETE CASCADE,
      public_order_ref TEXT NOT NULL UNIQUE,
      request_key TEXT,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Confirmed', 'Rejected')),
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      mobile_money_number TEXT NOT NULL,
      payment_provider TEXT NOT NULL CHECK (payment_provider IN ('MTN', 'AIRTEL')),
      delivery_type TEXT NOT NULL CHECK (delivery_type IN ('Home', 'Store')),
      city TEXT NOT NULL,
      location_desc TEXT NOT NULL DEFAULT '',
      items JSONB NOT NULL,
      total NUMERIC(12,2) NOT NULL CHECK (total > 0),
      order_id INTEGER,
      transaction_id TEXT,
      confirmed_by TEXT,
      confirmed_by_staff_id INTEGER,
      confirmed_at TIMESTAMPTZ,
      rejected_by TEXT,
      rejected_by_staff_id INTEGER,
      rejected_at TIMESTAMPTZ,
      reject_reason TEXT,
      business_date DATE NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `ALTER TABLE IF EXISTS public.public_payment_requests ADD COLUMN IF NOT EXISTS business_date DATE;`,
    `UPDATE public.public_payment_requests p
     SET business_date = COALESCE(cq.business_date, (COALESCE(p.rejected_at, p.created_at) AT TIME ZONE 'Africa/Kampala')::date)
     FROM public.cashier_queue cq
     WHERE cq.id = p.cashier_queue_id AND p.business_date IS NULL;`,
    `ALTER TABLE public.public_payment_requests ALTER COLUMN business_date SET NOT NULL;`,
    `ALTER TABLE IF EXISTS public.public_payment_requests ADD COLUMN IF NOT EXISTS request_key TEXT;`,
    `ALTER TABLE IF EXISTS public.public_payment_requests ADD COLUMN IF NOT EXISTS preparation_status TEXT NOT NULL DEFAULT 'NotSent';`,
    `ALTER TABLE IF EXISTS public.public_payment_requests ADD COLUMN IF NOT EXISTS confirmed_by_staff_id INTEGER;`,
    `ALTER TABLE IF EXISTS public.public_payment_requests ADD COLUMN IF NOT EXISTS rejected_by_staff_id INTEGER;`,
    `CREATE UNIQUE INDEX IF NOT EXISTS public_payment_requests_request_key_unique
       ON public.public_payment_requests (request_key) WHERE request_key IS NOT NULL;`,
    `DROP INDEX IF EXISTS public.public_payment_requests_transaction_id_unique;`,
    `CREATE INDEX IF NOT EXISTS public_payment_requests_transaction_id_lookup_idx
       ON public.public_payment_requests (LOWER(transaction_id)) WHERE transaction_id IS NOT NULL;`,
    `CREATE INDEX IF NOT EXISTS public_payment_requests_status_idx
       ON public.public_payment_requests (status, created_at DESC);`,
    `CREATE INDEX IF NOT EXISTS public_payment_requests_business_date_idx
       ON public.public_payment_requests (business_date, status);`,

    `CREATE TABLE IF NOT EXISTS public.credits (
      id SERIAL PRIMARY KEY,
      order_id INTEGER REFERENCES public.orders(id) ON DELETE SET NULL,
      cashier_queue_id INTEGER,
      table_name TEXT,
      label TEXT,
      client_name TEXT,
      client_phone TEXT,
      pay_by DATE,
      amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      amount_paid NUMERIC(12,2) DEFAULT 0,
      balance NUMERIC(12,2) DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'PendingCashier',
      waiter_name TEXT,
      forwarded_by TEXT,
      approved_by TEXT,
      rejected_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      forwarded_at TIMESTAMPTZ,
      approved_at TIMESTAMPTZ,
      rejected_at TIMESTAMPTZ,
      paid_at TIMESTAMPTZ,
      reject_reason TEXT,
      business_date DATE
    );`,
    `ALTER TABLE IF EXISTS public.credits ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ;`,
    `ALTER TABLE IF EXISTS public.credits ADD COLUMN IF NOT EXISTS business_date DATE;`,

    `CREATE TABLE IF NOT EXISTS public.credit_settlements (
      id SERIAL PRIMARY KEY,
      credit_id INTEGER NOT NULL REFERENCES public.credits(id) ON DELETE CASCADE,
      amount_paid NUMERIC(12,2) NOT NULL,
      method TEXT NOT NULL,
      transaction_id TEXT,
      notes TEXT,
      settled_by TEXT,
      settled_by_staff_id INTEGER,
      request_key TEXT,
      business_date DATE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `ALTER TABLE IF EXISTS public.credit_settlements ADD COLUMN IF NOT EXISTS business_date DATE;`,
    `ALTER TABLE IF EXISTS public.credit_settlements ADD COLUMN IF NOT EXISTS settled_by_staff_id INTEGER;`,
    `ALTER TABLE IF EXISTS public.credit_settlements ADD COLUMN IF NOT EXISTS request_key TEXT;`,
    `CREATE UNIQUE INDEX IF NOT EXISTS credit_settlements_request_key_uidx
       ON public.credit_settlements (request_key) WHERE request_key IS NOT NULL;`,
    `CREATE INDEX IF NOT EXISTS credit_settlements_settled_by_staff_date_idx
       ON public.credit_settlements (settled_by_staff_id, business_date, created_at DESC)
       WHERE settled_by_staff_id IS NOT NULL;`,

    `CREATE TABLE IF NOT EXISTS public.staff_shifts (
      id SERIAL PRIMARY KEY,
      staff_id INTEGER,
      staff_name TEXT,
      role TEXT,
      shift_date DATE DEFAULT CURRENT_DATE,
      total_cash NUMERIC DEFAULT 0,
      total_mtn NUMERIC DEFAULT 0,
      total_airtel NUMERIC DEFAULT 0,
      total_card NUMERIC DEFAULT 0,
      gross_total NUMERIC DEFAULT 0,
      petty_cash_spent NUMERIC DEFAULT 0,
      order_count INTEGER DEFAULT 0,
      credit_approved INTEGER DEFAULT 0,
      credit_rejected INTEGER DEFAULT 0,
      credit_approved_amt NUMERIC DEFAULT 0,
      ended_at TIMESTAMPTZ DEFAULT NOW(),
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS public.day_closings (
      id SERIAL PRIMARY KEY,
      closing_date DATE NOT NULL UNIQUE,
      recorded_by TEXT NOT NULL,
      gross NUMERIC DEFAULT 0,
      cash NUMERIC DEFAULT 0,
      mtn NUMERIC DEFAULT 0,
      airtel NUMERIC DEFAULT 0,
      card NUMERIC DEFAULT 0,
      credit NUMERIC DEFAULT 0,
      cash_on_counter NUMERIC DEFAULT 0,
      order_count INTEGER DEFAULT 0,
      closed_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `ALTER TABLE IF EXISTS public.day_closings ADD COLUMN IF NOT EXISTS cash_on_counter NUMERIC DEFAULT 0;`,
    `ALTER TABLE IF EXISTS public.day_closings ADD COLUMN IF NOT EXISTS final_cash NUMERIC DEFAULT 0;`,
    `ALTER TABLE IF EXISTS public.day_closings ADD COLUMN IF NOT EXISTS final_card NUMERIC DEFAULT 0;`,
    `ALTER TABLE IF EXISTS public.day_closings ADD COLUMN IF NOT EXISTS final_mtn NUMERIC DEFAULT 0;`,
    `ALTER TABLE IF EXISTS public.day_closings ADD COLUMN IF NOT EXISTS final_airtel NUMERIC DEFAULT 0;`,
    `ALTER TABLE IF EXISTS public.day_closings ADD COLUMN IF NOT EXISTS final_gross NUMERIC DEFAULT 0;`,
    `ALTER TABLE IF EXISTS public.day_closings ADD COLUMN IF NOT EXISTS notes TEXT;`,

    `CREATE TABLE IF NOT EXISTS public.physical_counts (
      id SERIAL PRIMARY KEY,
      count_date DATE NOT NULL UNIQUE,
      cash NUMERIC DEFAULT 0,
      momo_mtn NUMERIC DEFAULT 0,
      momo_airtel NUMERIC DEFAULT 0,
      card NUMERIC DEFAULT 0,
      notes TEXT,
      submitted_by TEXT,
      credit_settled_today NUMERIC DEFAULT 0,
      credit_outstanding_today NUMERIC DEFAULT 0,
      saved BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `ALTER TABLE IF EXISTS public.physical_counts
       ADD COLUMN IF NOT EXISTS credit_settled_today NUMERIC DEFAULT 0,
       ADD COLUMN IF NOT EXISTS credit_outstanding_today NUMERIC DEFAULT 0,
       ADD COLUMN IF NOT EXISTS saved BOOLEAN NOT NULL DEFAULT true;`,

    `CREATE TABLE IF NOT EXISTS public.daily_reconciliations (
      id SERIAL PRIMARY KEY,
      recon_date DATE NOT NULL UNIQUE,
      system_cash NUMERIC DEFAULT 0,
      system_mtn NUMERIC DEFAULT 0,
      system_airtel NUMERIC DEFAULT 0,
      system_card NUMERIC DEFAULT 0,
      physical_cash NUMERIC DEFAULT 0,
      physical_mtn NUMERIC DEFAULT 0,
      physical_airtel NUMERIC DEFAULT 0,
      physical_card NUMERIC DEFAULT 0,
      variance NUMERIC DEFAULT 0,
      notes TEXT,
      reconciled_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS public.petty_cash (
      id SERIAL PRIMARY KEY,
      entry_date DATE NOT NULL,
      amount NUMERIC NOT NULL DEFAULT 0,
      direction TEXT NOT NULL DEFAULT 'OUT' CHECK (direction = 'OUT'),
      category TEXT NOT NULL DEFAULT 'General',
      description TEXT NOT NULL,
      logged_by TEXT,
      logged_by_staff_id INTEGER REFERENCES public.staff(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.purchases (
      id SERIAL PRIMARY KEY,
      purchase_date DATE NOT NULL,
      supplier TEXT,
      total_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      invoice_number TEXT,
      notes TEXT,
      created_by TEXT DEFAULT 'Accountant',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.inventory_snapshots (
      id SERIAL PRIMARY KEY,
      snapshot_date DATE NOT NULL,
      total_value NUMERIC(12,2) NOT NULL DEFAULT 0,
      notes TEXT,
      created_by TEXT DEFAULT 'Accountant',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.petty_cash'::regclass AND conname = 'petty_cash_expense_only'
      ) THEN
        ALTER TABLE public.petty_cash
        ADD CONSTRAINT petty_cash_expense_only CHECK (direction = 'OUT') NOT VALID;
      END IF;
    END $$;`,

    `CREATE TABLE IF NOT EXISTS public.monthly_expenses (
      id SERIAL PRIMARY KEY,
      month TEXT NOT NULL,
      category TEXT NOT NULL,
      amount NUMERIC NOT NULL DEFAULT 0,
      description TEXT,
      entered_by TEXT,
      payment_method TEXT NOT NULL DEFAULT 'Cash',
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (month, category)
    );`,
    `ALTER TABLE public.monthly_expenses ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'Cash';`,

    `CREATE TABLE IF NOT EXISTS public.monthly_targets (
      id SERIAL PRIMARY KEY,
      month TEXT NOT NULL UNIQUE,
      revenue NUMERIC DEFAULT 0,
      order_count INTEGER DEFAULT 0,
      set_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS public.business_targets (
      id SERIAL PRIMARY KEY,
      target_type TEXT NOT NULL,
      target_value NUMERIC NOT NULL DEFAULT 0,
      period TEXT,
      set_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS public.staff_order_goals (
      id SERIAL PRIMARY KEY,
      staff_id INTEGER,
      daily_order_target INTEGER DEFAULT 0,
      monthly_income_target NUMERIC DEFAULT 0,
      set_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (staff_id)
    );`,

    `CREATE TABLE IF NOT EXISTS public.shifts (
      id SERIAL PRIMARY KEY,
      staff_id INTEGER,
      staff_name TEXT,
      role TEXT,
      shift_date DATE DEFAULT CURRENT_DATE,
      started_at TIMESTAMPTZ DEFAULT NOW(),
      ended_at TIMESTAMPTZ,
      is_active BOOLEAN DEFAULT true,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS public.delivery_riders (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT,
      status TEXT DEFAULT 'available',
      is_active BOOLEAN DEFAULT true,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS public.events (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT,
      event_date DATE,
      event_time TEXT,
      image_url TEXT,
      is_active BOOLEAN DEFAULT true,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS public.site_visits (
      id SERIAL PRIMARY KEY,
      page TEXT,
      ip TEXT,
      user_agent TEXT,
      visited_at TIMESTAMPTZ DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS public.sms_log (
      id SERIAL PRIMARY KEY,
      recipient TEXT NOT NULL,
      message TEXT NOT NULL,
      status TEXT DEFAULT 'sent',
      provider TEXT,
      sent_at TIMESTAMPTZ DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS public.activity_logs (
      id SERIAL PRIMARY KEY,
      type TEXT,
      actor TEXT,
      role TEXT,
      message TEXT,
      meta JSONB,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS public.chart_of_accounts (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('Asset', 'Liability', 'Equity', 'Revenue', 'Expense')),
      account_type TEXT NOT NULL,
      normal_balance TEXT NOT NULL CHECK (normal_balance IN ('Debit', 'Credit')),
      is_active BOOLEAN DEFAULT true,
      parent_code TEXT,
      description TEXT,
      created_by TEXT DEFAULT 'System',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS public.inventory_locations (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL DEFAULT 'STORE',
      parent_id INTEGER REFERENCES public.inventory_locations(id) ON DELETE SET NULL,
      is_active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.suppliers (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      contact_person TEXT,
      phone TEXT,
      email TEXT,
      address TEXT,
      is_active BOOLEAN NOT NULL DEFAULT true,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.inventory_items (
      id SERIAL PRIMARY KEY,
      item_name TEXT NOT NULL,
      sku TEXT,
      category TEXT,
      unit TEXT NOT NULL DEFAULT 'kg',
      base_unit TEXT NOT NULL DEFAULT 'g',
      minimum_stock_level NUMERIC(12,3) NOT NULL DEFAULT 0,
      current_quantity NUMERIC(12,3) NOT NULL DEFAULT 0,
      unit_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
      inventory_value NUMERIC(12,2) NOT NULL DEFAULT 0,
      supplier_id INTEGER REFERENCES public.suppliers(id) ON DELETE SET NULL,
      location_id INTEGER REFERENCES public.inventory_locations(id) ON DELETE SET NULL,
      station TEXT,
      is_active BOOLEAN NOT NULL DEFAULT true,
      created_by TEXT,
      updated_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `ALTER TABLE IF EXISTS public.menus ADD COLUMN IF NOT EXISTS bottle_volume_ml NUMERIC(12,3);`,
    `ALTER TABLE IF EXISTS public.menus ADD COLUMN IF NOT EXISTS inventory_item_id INTEGER REFERENCES public.inventory_items(id) ON DELETE SET NULL;`,
    `ALTER TABLE IF EXISTS public.menus
       ADD COLUMN IF NOT EXISTS shot_inventory_item_id INTEGER REFERENCES public.inventory_items(id) ON DELETE SET NULL,
       ADD COLUMN IF NOT EXISTS shot_volume_ml NUMERIC(12,3),
       ADD COLUMN IF NOT EXISTS shot_price NUMERIC(12,2),
       ADD COLUMN IF NOT EXISTS wine_inventory_item_id INTEGER REFERENCES public.inventory_items(id) ON DELETE SET NULL,
       ADD COLUMN IF NOT EXISTS wine_glass_volume_ml NUMERIC(12,3),
       ADD COLUMN IF NOT EXISTS wine_glass_price NUMERIC(12,2);`,
    `CREATE TABLE IF NOT EXISTS public.inventory_transactions (
      id SERIAL PRIMARY KEY,
      item_id INTEGER REFERENCES public.inventory_items(id) ON DELETE CASCADE,
      reference_number TEXT,
      transaction_type TEXT NOT NULL CHECK (transaction_type IN ('PURCHASE','CONSUMPTION','TRANSFER_IN','TRANSFER_OUT','WASTE','ADJUSTMENT_IN','ADJUSTMENT_OUT','RETURN_TO_SUPPLIER','STOCK_COUNT','REVERSAL','OPENING_STOCK')),
      quantity NUMERIC(12,3) NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'kg',
      unit_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
      total_value NUMERIC(12,2) NOT NULL DEFAULT 0,
      source_location_id INTEGER REFERENCES public.inventory_locations(id) ON DELETE SET NULL,
      destination_location_id INTEGER REFERENCES public.inventory_locations(id) ON DELETE SET NULL,
      station TEXT,
      order_id INTEGER,
      recipe_id INTEGER,
      recipe_version TEXT,
      supplier_id INTEGER REFERENCES public.suppliers(id) ON DELETE SET NULL,
      business_date DATE NOT NULL DEFAULT CURRENT_DATE,
      created_by TEXT,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.inventory_transfers (
      id SERIAL PRIMARY KEY,
      reference_number TEXT NOT NULL UNIQUE,
      source_location_id INTEGER REFERENCES public.inventory_locations(id) ON DELETE SET NULL,
      destination_location_id INTEGER REFERENCES public.inventory_locations(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','COMPLETED','REVERSED')),
      notes TEXT,
      business_date DATE NOT NULL DEFAULT CURRENT_DATE,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.inventory_transfer_items (
      id SERIAL PRIMARY KEY,
      transfer_id INTEGER REFERENCES public.inventory_transfers(id) ON DELETE CASCADE,
      item_id INTEGER REFERENCES public.inventory_items(id) ON DELETE CASCADE,
      quantity NUMERIC(12,3) NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'kg',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.purchase_receipts (
      id SERIAL PRIMARY KEY,
      supplier_id INTEGER REFERENCES public.suppliers(id) ON DELETE SET NULL,
      receipt_number TEXT,
      payment_method TEXT DEFAULT 'Cash',
      total_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      amount_paid NUMERIC(12,2) NOT NULL DEFAULT 0,
      business_date DATE NOT NULL DEFAULT CURRENT_DATE,
      notes TEXT,
      description TEXT,
      accounting_category_code TEXT,
      purchase_type TEXT NOT NULL DEFAULT 'INVENTORY',
      request_key TEXT,
      request_payload_hash TEXT,
      created_by TEXT,
      created_by_staff_id INTEGER REFERENCES public.staff(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.purchase_receipt_items (
      id SERIAL PRIMARY KEY,
      purchase_id INTEGER REFERENCES public.purchase_receipts(id) ON DELETE CASCADE,
      item_id INTEGER REFERENCES public.inventory_items(id) ON DELETE CASCADE,
      quantity NUMERIC(12,3) NOT NULL DEFAULT 0,
      unit TEXT DEFAULT 'kg',
      unit_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
      total_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
      location_id INTEGER REFERENCES public.inventory_locations(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.inventory_recipes (
      id SERIAL PRIMARY KEY,
      menu_item_id INTEGER,
      menu_name TEXT NOT NULL,
      station TEXT NOT NULL,
      version_number INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','ACTIVE','INACTIVE')),
      created_by TEXT,
      updated_by TEXT,
      approved_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      approved_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `ALTER TABLE IF EXISTS public.inventory_recipes ADD COLUMN IF NOT EXISTS updated_by TEXT;`,
    `CREATE TABLE IF NOT EXISTS public.recipe_ingredients (
      id SERIAL PRIMARY KEY,
      recipe_id INTEGER NOT NULL REFERENCES public.inventory_recipes(id) ON DELETE CASCADE,
      ingredient_item_id INTEGER REFERENCES public.inventory_items(id) ON DELETE SET NULL,
      ingredient_name TEXT NOT NULL,
      quantity NUMERIC(12,3) NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'g',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.inventory_consumptions (
      id SERIAL PRIMARY KEY,
      order_id INTEGER,
      order_item_id TEXT,
      recipe_id INTEGER REFERENCES public.inventory_recipes(id) ON DELETE SET NULL,
      recipe_version TEXT,
      item_id INTEGER REFERENCES public.inventory_items(id) ON DELETE CASCADE,
      quantity NUMERIC(12,3) NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'g',
      station TEXT,
      business_date DATE NOT NULL DEFAULT CURRENT_DATE,
      created_by TEXT,
      reference_number TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.inventory_waste (
      id SERIAL PRIMARY KEY,
      item_id INTEGER REFERENCES public.inventory_items(id) ON DELETE CASCADE,
      quantity NUMERIC(12,3) NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'kg',
      station TEXT,
      reason TEXT,
      business_date DATE NOT NULL DEFAULT CURRENT_DATE,
      created_by TEXT,
      approved_by TEXT,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.stock_counts (
      id SERIAL PRIMARY KEY,
      item_id INTEGER REFERENCES public.inventory_items(id) ON DELETE CASCADE,
      location_id INTEGER REFERENCES public.inventory_locations(id) ON DELETE SET NULL,
      system_quantity NUMERIC(12,3) NOT NULL DEFAULT 0,
      physical_quantity NUMERIC(12,3) NOT NULL DEFAULT 0,
      variance NUMERIC(12,3) NOT NULL DEFAULT 0,
      reason TEXT,
      business_date DATE NOT NULL DEFAULT CURRENT_DATE,
      counted_by TEXT,
      approved_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.inventory_adjustments (
      id SERIAL PRIMARY KEY,
      item_id INTEGER REFERENCES public.inventory_items(id) ON DELETE CASCADE,
      location_id INTEGER REFERENCES public.inventory_locations(id) ON DELETE SET NULL,
      adjustment_type TEXT NOT NULL CHECK (adjustment_type IN ('ADJUSTMENT_IN','ADJUSTMENT_OUT')),
      quantity NUMERIC(12,3) NOT NULL DEFAULT 0,
      reason TEXT,
      business_date DATE NOT NULL DEFAULT CURRENT_DATE,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE TABLE IF NOT EXISTS public.accounting_periods (
      id SERIAL PRIMARY KEY,
      period_name TEXT NOT NULL UNIQUE,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Closed')),
      created_by TEXT DEFAULT 'System',
      closed_by TEXT,
      closed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS public.journal_entries (
      id SERIAL PRIMARY KEY,
      reference TEXT NOT NULL UNIQUE,
      entry_date DATE NOT NULL,
      description TEXT NOT NULL,
      source_transaction TEXT,
      transaction_type TEXT,
      transaction_amount NUMERIC(12,2),
      selected_account_code TEXT,
      counterpart_account_code TEXT,
      classification TEXT,
      reference_number TEXT,
      transaction_request_id TEXT,
      transaction_payload_hash TEXT,
      posted_by_id TEXT,
      posted_by TEXT NOT NULL DEFAULT 'System',
      posted_by_staff_id INTEGER,
      approved_by TEXT,
      approved_at TIMESTAMPTZ,
      reversal_of INTEGER REFERENCES public.journal_entries(id),
      reversal_reason TEXT,
      business_time TIME,
      posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      status TEXT NOT NULL DEFAULT 'Posted' CHECK (status IN ('Draft', 'Posted', 'Reversed', 'Voided')),
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `ALTER TABLE IF EXISTS public.journal_entries ADD COLUMN IF NOT EXISTS posted_by_staff_id INTEGER;`,
    `CREATE INDEX IF NOT EXISTS journal_entries_posted_by_staff_reversal_idx
       ON public.journal_entries (posted_by_staff_id, reversal_of, entry_date)
       WHERE posted_by_staff_id IS NOT NULL OR reversal_of IS NOT NULL;`,

    `CREATE TABLE IF NOT EXISTS public.general_ledger (
      id SERIAL PRIMARY KEY,
      journal_entry_id INTEGER NOT NULL REFERENCES public.journal_entries(id) ON DELETE CASCADE,
      account_code TEXT NOT NULL,
      account_name TEXT NOT NULL,
      debit NUMERIC(12,2) DEFAULT 0,
      credit NUMERIC(12,2) DEFAULT 0,
      entry_date DATE NOT NULL,
      business_time TIME,
      description TEXT,
      source_transaction TEXT,
      posted_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,

    `CREATE TABLE IF NOT EXISTS public.accounting_audit_log (
      id SERIAL PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id INTEGER,
      action TEXT NOT NULL,
      actor TEXT,
      details JSONB DEFAULT '{}',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`,

    `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'inventory_transactions_transaction_type_check'
             AND conrelid = 'public.inventory_transactions'::regclass
             AND pg_get_constraintdef(oid) LIKE '%OPENING_STOCK%'
         ) THEN
           ALTER TABLE public.inventory_transactions
             DROP CONSTRAINT IF EXISTS inventory_transactions_transaction_type_check;
           ALTER TABLE public.inventory_transactions
             ADD CONSTRAINT inventory_transactions_transaction_type_check
             CHECK (transaction_type IN ('PURCHASE','CONSUMPTION','TRANSFER_IN','TRANSFER_OUT','WASTE','ADJUSTMENT_IN','ADJUSTMENT_OUT','RETURN_TO_SUPPLIER','STOCK_COUNT','REVERSAL','OPENING_STOCK'));
         END IF;
       END $$;`,
    `CREATE TABLE IF NOT EXISTS public.opening_inventory_batches (
      id SERIAL PRIMARY KEY,
      reference TEXT NOT NULL UNIQUE,
      business_date DATE NOT NULL,
      equity_account_code TEXT NOT NULL REFERENCES public.chart_of_accounts(code) ON DELETE RESTRICT,
      status TEXT NOT NULL DEFAULT 'Posting'
        CHECK (status IN ('Posting','Pending Approval','Approved','Rejected','Posted')),
      total_value NUMERIC(14,2) NOT NULL CHECK (total_value > 0),
      notes TEXT NOT NULL,
      created_by_staff_id INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      approved_by_staff_id INTEGER,
      approved_by TEXT,
      approved_at TIMESTAMPTZ,
      rejected_by_staff_id INTEGER,
      rejected_by TEXT,
      rejected_at TIMESTAMPTZ,
      rejection_reason TEXT,
      posted_by_staff_id INTEGER,
      posted_by TEXT,
      posted_at TIMESTAMPTZ,
      journal_entry_id INTEGER UNIQUE REFERENCES public.journal_entries(id) ON DELETE RESTRICT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT opening_inventory_batches_lifecycle_check CHECK (
        (status = 'Posting' AND approved_at IS NULL AND posted_at IS NULL AND journal_entry_id IS NULL)
        OR
        (status = 'Pending Approval' AND approved_at IS NULL AND posted_at IS NULL AND journal_entry_id IS NULL)
        OR (status = 'Approved' AND approved_at IS NOT NULL AND posted_at IS NULL AND journal_entry_id IS NULL)
        OR (status = 'Rejected' AND rejected_at IS NOT NULL AND posted_at IS NULL AND journal_entry_id IS NULL)
        OR (status = 'Posted' AND posted_at IS NOT NULL AND journal_entry_id IS NOT NULL)
      )
    );`,
    `DO $$
       BEGIN
         ALTER TABLE public.opening_inventory_batches
           DROP CONSTRAINT IF EXISTS opening_inventory_batches_status_check;
         ALTER TABLE public.opening_inventory_batches
           ADD CONSTRAINT opening_inventory_batches_status_check
           CHECK (status IN ('Posting','Pending Approval','Approved','Rejected','Posted'));
         ALTER TABLE public.opening_inventory_batches
           DROP CONSTRAINT IF EXISTS opening_inventory_batches_check;
         ALTER TABLE public.opening_inventory_batches
           DROP CONSTRAINT IF EXISTS opening_inventory_batches_lifecycle_check;
         ALTER TABLE public.opening_inventory_batches
           ADD CONSTRAINT opening_inventory_batches_lifecycle_check CHECK (
             (status = 'Posting' AND approved_at IS NULL AND posted_at IS NULL AND journal_entry_id IS NULL)
             OR
             (status = 'Pending Approval' AND approved_at IS NULL AND posted_at IS NULL AND journal_entry_id IS NULL)
             OR (status = 'Approved' AND approved_at IS NOT NULL AND posted_at IS NULL AND journal_entry_id IS NULL)
             OR (status = 'Rejected' AND rejected_at IS NOT NULL AND posted_at IS NULL AND journal_entry_id IS NULL)
             OR (status = 'Posted' AND posted_at IS NOT NULL AND journal_entry_id IS NOT NULL)
           );
       END $$;`,
    `CREATE INDEX IF NOT EXISTS opening_inventory_batches_status_date_idx
       ON public.opening_inventory_batches (status, business_date, created_at DESC);`,
    `CREATE TABLE IF NOT EXISTS public.opening_inventory_lines (
      id SERIAL PRIMARY KEY,
      batch_id INTEGER NOT NULL REFERENCES public.opening_inventory_batches(id) ON DELETE RESTRICT,
      item_id INTEGER NOT NULL REFERENCES public.inventory_items(id) ON DELETE RESTRICT,
      station TEXT NOT NULL CHECK (station IN ('KITCHEN','BAR','BARISTA')),
      location_id INTEGER NOT NULL REFERENCES public.inventory_locations(id) ON DELETE RESTRICT,
      expected_location_id INTEGER REFERENCES public.inventory_locations(id) ON DELETE RESTRICT,
      quantity NUMERIC(12,3) NOT NULL CHECK (quantity > 0),
      unit TEXT NOT NULL,
      unit_cost NUMERIC(12,2) NOT NULL CHECK (unit_cost > 0),
      total_value NUMERIC(14,2) NOT NULL CHECK (total_value > 0),
      expected_quantity NUMERIC(12,3) NOT NULL DEFAULT 0,
      expected_inventory_value NUMERIC(12,2) NOT NULL DEFAULT 0,
      posted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (batch_id, item_id)
    );`,
    `CREATE UNIQUE INDEX IF NOT EXISTS opening_inventory_lines_posted_item_unique
       ON public.opening_inventory_lines (item_id) WHERE posted_at IS NOT NULL;`,
    `CREATE INDEX IF NOT EXISTS opening_inventory_lines_batch_idx
       ON public.opening_inventory_lines (batch_id, item_id);`,

    `CREATE TABLE IF NOT EXISTS public.accounts_receivable (
      id SERIAL PRIMARY KEY,
      reference TEXT NOT NULL,
      customer_name TEXT,
      amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      amount_paid NUMERIC(12,2) NOT NULL DEFAULT 0,
      outstanding_balance NUMERIC(12,2) NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Outstanding' CHECK (status IN ('Outstanding', 'Partially Paid', 'Fully Settled')),
      payment_method TEXT,
      settlement_date DATE,
      business_date DATE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `ALTER TABLE IF EXISTS public.accounts_receivable ADD COLUMN IF NOT EXISTS business_date DATE;`,
    `CREATE INDEX IF NOT EXISTS accounts_receivable_business_date_idx
       ON public.accounts_receivable (business_date);`,

    `CREATE TABLE IF NOT EXISTS public.accounts_payable (
      id SERIAL PRIMARY KEY,
      reference TEXT NOT NULL,
      supplier_name TEXT,
      amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      amount_paid NUMERIC(12,2) NOT NULL DEFAULT 0,
      outstanding_balance NUMERIC(12,2) NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Unpaid' CHECK (status IN ('Unpaid', 'Partially Paid', 'Fully Paid')),
      due_date DATE,
      payment_method TEXT,
      paid_at TIMESTAMPTZ,
      business_date DATE,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );`,
    `ALTER TABLE IF EXISTS public.accounts_payable ADD COLUMN IF NOT EXISTS business_date DATE;`,
    `CREATE INDEX IF NOT EXISTS accounts_payable_business_date_idx
       ON public.accounts_payable (business_date);`,
    `UPDATE public.menus SET category = 'Fast Foods'
      WHERE LOWER(BTRIM(category)) = 'starters';`,
    `UPDATE public.combos SET category = 'Fast Foods'
      WHERE LOWER(BTRIM(category)) = 'starters';`
  ];

  for (const statement of statements) {
    try {
      await pool.query(statement);
    } catch (error) {
      console.error('Schema bootstrap warning:', error.message);
    }
  }

  await pool.query(`CREATE TABLE IF NOT EXISTS public.system_business_context (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    business_date DATE,
    is_manual_override BOOLEAN NOT NULL DEFAULT false,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query(
    `ALTER TABLE public.system_business_context
     ADD COLUMN IF NOT EXISTS is_manual_override BOOLEAN NOT NULL DEFAULT false`
  );
  await pool.query(
    `INSERT INTO public.system_business_context (id, business_date, updated_by)
     VALUES (1, NULL, 'System')
     ON CONFLICT (id) DO NOTHING`
  );

  await pool.query(`CREATE OR REPLACE FUNCTION public.apply_system_business_date()
    RETURNS trigger AS $$
    DECLARE
      selected_date DATE;
    BEGIN
      SELECT COALESCE(business_date, (NOW() AT TIME ZONE 'Africa/Kampala')::date)
      INTO selected_date
      FROM public.system_business_context
      WHERE id = 1;
      selected_date := COALESCE(selected_date, (NOW() AT TIME ZONE 'Africa/Kampala')::date);
      NEW.business_date := selected_date;
      IF TG_TABLE_NAME = 'orders' THEN
        NEW.date := selected_date::timestamp AT TIME ZONE 'Africa/Kampala';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql`);
  const businessDateTables = [
    'orders',
    'cashier_queue',
    'credits',
    'credit_settlements',
    'inventory_transactions',
    'inventory_transfers',
    'purchase_receipts',
    'inventory_consumptions',
    'inventory_waste',
    'stock_counts',
    'inventory_adjustments',
    'accounts_receivable',
    'accounts_payable',
  ];
  for (const tableName of businessDateTables) {
    await pool.query(`DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_trigger
          WHERE tgname = 'apply_system_business_date_trigger'
            AND tgrelid = 'public.${tableName}'::regclass
            AND NOT tgisinternal
        ) THEN
          CREATE TRIGGER apply_system_business_date_trigger
          BEFORE INSERT ON public.${tableName}
          FOR EACH ROW EXECUTE FUNCTION public.apply_system_business_date();
        END IF;
      END $$`);
  }
  await pool.query(`CREATE OR REPLACE FUNCTION public.apply_system_shift_date()
    RETURNS trigger AS $$
    DECLARE
      selected_date DATE;
    BEGIN
      SELECT COALESCE(business_date, (NOW() AT TIME ZONE 'Africa/Kampala')::date)
      INTO selected_date
      FROM public.system_business_context
      WHERE id = 1;
      NEW.shift_date := COALESCE(selected_date, (NOW() AT TIME ZONE 'Africa/Kampala')::date);
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql`);
  await pool.query(`DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgname = 'apply_system_shift_date_trigger'
          AND tgrelid = 'public.staff_shifts'::regclass
          AND NOT tgisinternal
      ) THEN
        CREATE TRIGGER apply_system_shift_date_trigger
        BEFORE INSERT ON public.staff_shifts
        FOR EACH ROW EXECUTE FUNCTION public.apply_system_shift_date();
      END IF;
    END $$`);

  await pool.query(`ALTER TABLE public.menus
    ADD COLUMN IF NOT EXISTS website_published BOOLEAN,
    ADD COLUMN IF NOT EXISTS website_extra_fee NUMERIC(12,2) NOT NULL DEFAULT 0`);
  await pool.query(`UPDATE public.menus
    SET website_published = COALESCE(published, false)
    WHERE website_published IS NULL`);
  await pool.query(`ALTER TABLE public.menus
    ALTER COLUMN website_published SET DEFAULT false,
    ALTER COLUMN website_published SET NOT NULL`);

  await pool.query(`ALTER TABLE public.combos
    ADD COLUMN IF NOT EXISTS website_published BOOLEAN,
    ADD COLUMN IF NOT EXISTS website_extra_fee NUMERIC(12,2) NOT NULL DEFAULT 0`);
  await pool.query(`UPDATE public.combos
    SET website_published = COALESCE(published, false)
    WHERE website_published IS NULL`);
  await pool.query(`ALTER TABLE public.combos
    ALTER COLUMN website_published SET DEFAULT false,
    ALTER COLUMN website_published SET NOT NULL`);

  await pool.query(`ALTER TABLE public.purchase_receipts
    ADD COLUMN IF NOT EXISTS amount_paid NUMERIC(12,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS description TEXT,
    ADD COLUMN IF NOT EXISTS accounting_category_code TEXT,
    ADD COLUMN IF NOT EXISTS purchase_type TEXT NOT NULL DEFAULT 'INVENTORY',
    ADD COLUMN IF NOT EXISTS request_key TEXT,
    ADD COLUMN IF NOT EXISTS request_payload_hash TEXT,
    ADD COLUMN IF NOT EXISTS created_by_staff_id INTEGER REFERENCES public.staff(id) ON DELETE SET NULL`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_receipts_request_key
    ON public.purchase_receipts (request_key) WHERE request_key IS NOT NULL`);
  await pool.query(`ALTER TABLE public.petty_cash
    ADD COLUMN IF NOT EXISTS logged_by_staff_id INTEGER REFERENCES public.staff(id) ON DELETE SET NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_petty_cash_logged_by_staff_date
    ON public.petty_cash (logged_by_staff_id, entry_date, created_at DESC)
    WHERE logged_by_staff_id IS NOT NULL`);
  await pool.query(`ALTER TABLE public.inventory_items
    ADD COLUMN IF NOT EXISTS purchase_unit TEXT,
    ADD COLUMN IF NOT EXISTS purchase_conversion_factor NUMERIC(12,6) NOT NULL DEFAULT 1`);
  await pool.query(`UPDATE public.inventory_items
    SET purchase_unit = unit
    WHERE purchase_unit IS NULL OR BTRIM(purchase_unit) = ''`);
  await pool.query(`ALTER TABLE public.purchase_receipt_items
    ADD COLUMN IF NOT EXISTS normalized_stock_quantity NUMERIC(12,3),
    ADD COLUMN IF NOT EXISTS conversion_factor NUMERIC(12,6),
    ADD COLUMN IF NOT EXISTS transaction_reference TEXT`);
  await pool.query(`UPDATE public.purchase_receipt_items pri
    SET normalized_stock_quantity = COALESCE(pri.normalized_stock_quantity, pri.quantity),
        conversion_factor = COALESCE(pri.conversion_factor, 1)
    WHERE normalized_stock_quantity IS NULL OR conversion_factor IS NULL`);
  const canonicalInventoryUnits = {
    kg: 'kg', kilogram: 'kg', kilograms: 'kg', kgs: 'kg',
    g: 'g', gram: 'g', grams: 'g',
    l: 'L', litre: 'L', liter: 'L', litres: 'L', liters: 'L',
    ml: 'ml', millilitre: 'ml', milliliter: 'ml', millilitres: 'ml', milliliters: 'ml',
    pc: 'pc', piece: 'pc', pieces: 'pc', pcs: 'pc',
    pack: 'pack', packet: 'pack', packets: 'pack', packs: 'pack',
    btl: 'btl', bottle: 'btl', bottles: 'btl',
    can: 'can', cans: 'can', tin: 'tin', tins: 'tin',
    bag: 'bag', bags: 'bag', sachet: 'sachet', sachets: 'sachet',
    bunch: 'bunch', bunches: 'bunch', doz: 'doz', dozen: 'doz', dozens: 'doz',
    portion: 'portion', portions: 'portion', slice: 'slice', slices: 'slice',
    shot: 'shot', shots: 'shot', glass: 'glass', glasses: 'glass',
    pour: 'pour', pours: 'pour', crate: 'crate', crates: 'crate',
    carton: 'carton', cartons: 'carton', cup: 'cup', cups: 'cup',
    box: 'box', boxes: 'box', tab: 'tab', tablet: 'tab', tablets: 'tab', tabs: 'tab',
  };
  const unitColumns = [
    ['inventory_items', 'unit'],
    ['inventory_items', 'base_unit'],
    ['inventory_items', 'purchase_unit'],
    ['inventory_transactions', 'unit'],
    ['inventory_transfer_items', 'unit'],
    ['purchase_receipt_items', 'unit'],
    ['recipe_ingredients', 'unit'],
    ['inventory_consumptions', 'unit'],
    ['inventory_waste', 'unit'],
  ];
  const canonicalUnitCase = (column) => `CASE LOWER(BTRIM(${column}))
    ${Object.entries(canonicalInventoryUnits).map(([alias, canonical]) => `WHEN '${alias}' THEN '${canonical}'`).join('\n    ')}
    ELSE ${column} END`;
  for (const [table, column] of unitColumns) {
    const canonical = canonicalUnitCase(column);
    await pool.query(
      `UPDATE public.${table} SET ${column} = ${canonical}
       WHERE ${column} IS NOT NULL AND ${column} IS DISTINCT FROM ${canonical}`
    );
  }

  const indexStatements = [
    'CREATE INDEX IF NOT EXISTS idx_inventory_consumptions_recipe_business_date ON public.inventory_consumptions (recipe_id, business_date);',
    'CREATE INDEX IF NOT EXISTS idx_inventory_transactions_type_business_date ON public.inventory_transactions (transaction_type, business_date);',
    'CREATE INDEX IF NOT EXISTS idx_orders_items_gin ON public.orders USING GIN (items jsonb_path_ops);',
  ];

  for (const statement of indexStatements) {
    try {
      await pool.query(statement);
    } catch (error) {
      console.error('Schema index warning:', error.message);
    }
  }

  const defaultLocations = [
    ['MAIN STORE', 'STORE', null],
    ['KITCHEN', 'STATION', null],
    ['BAR', 'STATION', null],
    ['BARISTA', 'STATION', null],
  ];

  for (const [name, type, parentId] of defaultLocations) {
    await pool.query(
      `INSERT INTO public.inventory_locations (name, type, parent_id) VALUES ($1, $2, $3)
       ON CONFLICT (name) DO NOTHING`,
      [name, type, parentId]
    );
  }

  await pool.query(
    `INSERT INTO public.suppliers (name, contact_person, email, is_active)
     VALUES ('KURAX PRIMARY SUPPLIER', 'Operations', 'ops@kurax.local', true)
     ON CONFLICT (name) DO NOTHING`
  );
}

//  Listen for idle client errors to prevent Node from crashing
pool.on('error', (err, client) => {
  console.error('Unexpected idle client error:', err.message);
});

// 🔹 Optional: Test connection at startup
(async () => {
  try {
    const client = await pool.connect();
    console.log('Database connected successfully to PostgreSQL');
    client.release();
  } catch (err) {
    console.error('Database connection failed:', err.message);
    console.error('Error code:', err.code);
    console.error('Error detail:', err);
    console.error(
      'DATABASE_URL is',
      process.env.DATABASE_URL ? 'Set' : 'NOT SET'
    );
  }
})();

export default pool;