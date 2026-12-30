-- ═══════════════════════════════════════════════════════════════════════════════
--  KURAX FOOD LOUNGE & BISTRO — Complete Database Schema
-- ═══════════════════════════════════════════════════════════════════════════════

-- ─── EXTENSIONS ───────────────────────────────────────────────────────────────
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ═══════════════════════════════════════════════════════════════════════════════
-- 1. STAFF
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS staff (
  id                    SERIAL PRIMARY KEY,
  name                  TEXT        NOT NULL,
  email                 TEXT        UNIQUE,
  phone                 TEXT,
  role                  TEXT        NOT NULL DEFAULT 'WAITER',
  -- roles: WAITER, SUPERVISOR, MANAGER, DIRECTOR, ACCOUNTANT, CASHIER, CHEF, BARISTA, BARMAN
  password_hash         TEXT,
  pin                   TEXT, -- legacy compatibility only; application stores this as NULL after migration
  pin_salt              TEXT,
  pin_hash              TEXT,
  is_active             BOOLEAN     DEFAULT true,
  is_permitted          BOOLEAN     DEFAULT false,   -- supervisor permission flag
  is_requesting         BOOLEAN     NOT NULL DEFAULT false,
  daily_order_target    INTEGER     DEFAULT 0,
  monthly_income_target NUMERIC     DEFAULT 0,
  created_at            TIMESTAMPTZ DEFAULT NOW(),
  updated_at            TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS pin TEXT;
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS pin_salt TEXT;
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS pin_hash TEXT;
ALTER TABLE public.staff ADD COLUMN IF NOT EXISTS is_requesting BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.notification_devices (
  id SERIAL PRIMARY KEY,
  user_scope TEXT NOT NULL CHECK (user_scope IN ('restaurant', 'shisha')),
  user_id INTEGER NOT NULL,
  firebase_installation_id TEXT,
  installation_id TEXT,
  fcm_token TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('web', 'android', 'ios')),
  user_agent TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS notification_devices_user_installation_unique
  ON public.notification_devices (user_scope, user_id, installation_id)
  WHERE installation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS notification_devices_user_active_idx
  ON public.notification_devices (user_scope, user_id) WHERE is_active = true;

-- ═══════════════════════════════════════════════════════════════════════════════
-- 2. MENUS
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS menus (
  id          SERIAL PRIMARY KEY,
  name        TEXT        NOT NULL,
  description TEXT,
  price       NUMERIC     NOT NULL DEFAULT 0,
  category    TEXT,
  station     TEXT,       -- kitchen | barista | barman
  image_url   TEXT,
  is_available BOOLEAN    DEFAULT true,
  published   BOOLEAN     DEFAULT false,
  customer_visible BOOLEAN DEFAULT false,
  website_published BOOLEAN,
  promotion_enabled BOOLEAN NOT NULL DEFAULT false,
  promotion_discount_type TEXT NOT NULL DEFAULT 'percentage'
    CHECK (promotion_discount_type IN ('percentage', 'fixed')),
  promotion_discount_value NUMERIC(12,2) NOT NULL DEFAULT 0
    CHECK (promotion_discount_value >= 0),
  promotion_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
  promotion_starts_at TIMESTAMPTZ,
  promotion_ends_at TIMESTAMPTZ,
  efris_goods_category_id TEXT,
  efris_goods_category_name TEXT,
  efris_unit_of_measure TEXT,
  efris_tax_category_code TEXT,
  efris_tax_rate NUMERIC(6,4),
  efris_goods_code TEXT,
  efris_commodity_category_code TEXT,
  efris_measure_unit TEXT,
  efris_tax_category TEXT,
  efris_goods_type_code TEXT NOT NULL DEFAULT '101',
  efris_synced BOOLEAN NOT NULL DEFAULT false,
  efris_synced_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.menus
  ADD COLUMN IF NOT EXISTS efris_goods_category_id TEXT,
  ADD COLUMN IF NOT EXISTS efris_goods_category_name TEXT,
  ADD COLUMN IF NOT EXISTS efris_unit_of_measure TEXT,
  ADD COLUMN IF NOT EXISTS efris_tax_category_code TEXT,
  ADD COLUMN IF NOT EXISTS efris_tax_rate NUMERIC(6,4),
  ADD COLUMN IF NOT EXISTS efris_goods_code TEXT,
  ADD COLUMN IF NOT EXISTS efris_commodity_category_code TEXT,
  ADD COLUMN IF NOT EXISTS efris_measure_unit TEXT,
  ADD COLUMN IF NOT EXISTS efris_tax_category TEXT,
  ADD COLUMN IF NOT EXISTS efris_goods_type_code TEXT NOT NULL DEFAULT '101',
  ADD COLUMN IF NOT EXISTS efris_synced BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS efris_synced_at TIMESTAMPTZ;

UPDATE public.menus
SET efris_commodity_category_code = COALESCE(NULLIF(BTRIM(efris_commodity_category_code), ''), NULLIF(BTRIM(efris_goods_category_id), '')),
    efris_measure_unit = COALESCE(NULLIF(BTRIM(efris_measure_unit), ''), NULLIF(BTRIM(efris_unit_of_measure), '')),
    efris_tax_category = COALESCE(NULLIF(BTRIM(efris_tax_category), ''), NULLIF(BTRIM(efris_tax_category_code), ''))
WHERE efris_commodity_category_code IS NULL
   OR efris_measure_unit IS NULL
   OR efris_tax_category IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS menus_efris_goods_code_unique
  ON public.menus (efris_goods_code)
  WHERE efris_goods_code IS NOT NULL AND BTRIM(efris_goods_code) <> '';

ALTER TABLE public.menus
  ADD COLUMN IF NOT EXISTS promotion_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS promotion_discount_type TEXT NOT NULL DEFAULT 'percentage',
  ADD COLUMN IF NOT EXISTS promotion_discount_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS promotion_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS promotion_starts_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS promotion_ends_at TIMESTAMPTZ;

UPDATE public.menus
SET promotion_enabled = true,
    promotion_discount_type = 'percentage',
    promotion_discount_value = promotion_discount_percent
WHERE promotion_enabled = false
  AND promotion_discount_value = 0
  AND promotion_discount_percent > 0;

CREATE TABLE IF NOT EXISTS public.special_discount_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  max_discount_type TEXT NOT NULL DEFAULT 'percentage'
    CHECK (max_discount_type IN ('percentage', 'fixed')),
  max_discount_value NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (max_discount_value >= 0),
  max_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0
    CHECK (max_discount_percent >= 0 AND max_discount_percent <= 100),
  updated_by INTEGER REFERENCES public.staff(id) ON DELETE SET NULL,
  updated_by_name TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.special_discount_settings
  ADD COLUMN IF NOT EXISTS max_discount_type TEXT NOT NULL DEFAULT 'percentage',
  ADD COLUMN IF NOT EXISTS max_discount_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS updated_by INTEGER REFERENCES public.staff(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_by_name TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

UPDATE public.special_discount_settings
SET max_discount_value = max_discount_percent
WHERE max_discount_type = 'percentage'
  AND max_discount_value = 0
  AND max_discount_percent > 0;

INSERT INTO public.special_discount_settings (id, max_discount_type, max_discount_value, max_discount_percent)
VALUES (1, 'percentage', 0, 0)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS combos (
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
  website_published BOOLEAN,
  regular_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount_percentage NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
  gross_profit NUMERIC(12,2) NOT NULL DEFAULT 0,
  margin_percentage NUMERIC(12,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS combo_items (
  id SERIAL PRIMARY KEY,
  combo_id INTEGER NOT NULL REFERENCES combos(id) ON DELETE CASCADE,
  menu_item_id INTEGER NOT NULL REFERENCES menus(id) ON DELETE RESTRICT,
  quantity NUMERIC(12,2) NOT NULL CHECK (quantity > 0),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (combo_id, menu_item_id)
);

ALTER TABLE public.menus
  ADD COLUMN IF NOT EXISTS website_extra_fee NUMERIC(12,2) NOT NULL DEFAULT 0;

ALTER TABLE public.combos
  ADD COLUMN IF NOT EXISTS website_extra_fee NUMERIC(12,2) NOT NULL DEFAULT 0;

ALTER TABLE public.menus
  ADD COLUMN IF NOT EXISTS website_published BOOLEAN;

UPDATE public.menus
SET website_published = COALESCE(published, false)
WHERE website_published IS NULL;

ALTER TABLE public.menus
  ALTER COLUMN website_published SET DEFAULT false,
  ALTER COLUMN website_published SET NOT NULL;

ALTER TABLE public.combos
  ADD COLUMN IF NOT EXISTS website_published BOOLEAN;

UPDATE public.combos
SET website_published = COALESCE(published, false)
WHERE website_published IS NULL;

ALTER TABLE public.combos
  ALTER COLUMN website_published SET DEFAULT false,
  ALTER COLUMN website_published SET NOT NULL;

-- ═══════════════════════════════════════════════════════════════════════════════
-- 3. ORDERS
-- Core order table. items stored as JSONB array.
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS orders (
  id              SERIAL PRIMARY KEY,
  table_name      TEXT,
  staff_name      TEXT,
  staff_id        INTEGER     REFERENCES staff(id) ON DELETE SET NULL,
  staff_role      TEXT,
  items           JSONB       DEFAULT '[]',
  -- each item: { name, price, quantity, station, category, note,
  --              voidProcessed, voidRejected, voidRequested, voidReason, status,
  --              assignedTo, assignedAt, complimentary, originalLineAmount,
  --              complimentaryWaivedAmount, payableAmount, paidAmount }
  total           NUMERIC     DEFAULT 0,
  special_bill_discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  status          TEXT        DEFAULT 'Pending',
  -- statuses: Pending, Preparing, Ready, Delayed, Served, Paid, Mixed, Credit, Voided
  payment_method  TEXT        DEFAULT 'Cash',
  is_paid         BOOLEAN     DEFAULT false,
  payment_confirmed BOOLEAN   DEFAULT false,
  paid_at         TIMESTAMPTZ,
  transaction_id  TEXT,
  public_order_ref TEXT,
  client_submission_key TEXT,
  client_name     TEXT,
  client_phone    TEXT,
  order_type      TEXT        DEFAULT 'Dine-in',
  delivery_address TEXT,
  delivery_note   TEXT,
  sent_to_cashier BOOLEAN     DEFAULT false,
  shift_cleared   BOOLEAN     DEFAULT false,  -- waiter end-of-shift
  day_cleared     BOOLEAN     DEFAULT false,  -- accountant end-of-day
  void_reason     TEXT,
  timestamp       TIMESTAMPTZ DEFAULT NOW(),
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS efris_fdn TEXT,
  ADD COLUMN IF NOT EXISTS efris_verification_code TEXT,
  ADD COLUMN IF NOT EXISTS efris_qr_code TEXT,
  ADD COLUMN IF NOT EXISTS efris_business_tin TEXT,
  ADD COLUMN IF NOT EXISTS efris_business_address TEXT,
  ADD COLUMN IF NOT EXISTS efris_tax_details JSONB,
  ADD COLUMN IF NOT EXISTS efris_status TEXT,
  ADD COLUMN IF NOT EXISTS efris_error TEXT,
  ADD COLUMN IF NOT EXISTS efris_synced_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS efris_payment_group_id UUID,
  ADD COLUMN IF NOT EXISTS efris_fiscal_items JSONB,
  ADD COLUMN IF NOT EXISTS efris_payment_lines JSONB;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS special_bill_discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.complimentary_correction_requests (
  id SERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  order_item_index INTEGER NOT NULL CHECK (order_item_index >= 0),
  requested_complimentary BOOLEAN NOT NULL,
  requested_waived_amount NUMERIC(12,2) NOT NULL CHECK (requested_waived_amount >= 0),
  reason TEXT,
  previous_item JSONB NOT NULL,
  requested_by INTEGER NOT NULL REFERENCES public.staff(id),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected')),
  reviewed_by INTEGER REFERENCES public.staff(id),
  reviewed_at TIMESTAMPTZ,
  review_note TEXT,
  applied_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS complimentary_correction_one_pending_idx
  ON public.complimentary_correction_requests (order_id, order_item_index)
  WHERE status = 'Pending';

CREATE INDEX IF NOT EXISTS complimentary_correction_status_date_idx
  ON public.complimentary_correction_requests (status, requested_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_day_cleared  ON orders (day_cleared);
CREATE INDEX IF NOT EXISTS idx_orders_timestamp     ON orders (timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_orders_staff_id      ON orders (staff_id);
CREATE INDEX IF NOT EXISTS idx_orders_table_name    ON orders (table_name);
CREATE UNIQUE INDEX IF NOT EXISTS orders_public_order_ref_unique
  ON orders (public_order_ref) WHERE public_order_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS orders_client_submission_key_unique
  ON orders (client_submission_key) WHERE client_submission_key IS NOT NULL;

-- ═══════════════════════════════════════════════════════════════════════════════
-- 4. VOID REQUESTS
-- Waiter submits → accountant approves/rejects
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS void_requests (
  id            SERIAL PRIMARY KEY,
  order_id      INTEGER     REFERENCES orders(id) ON DELETE CASCADE,
  item_name     TEXT        NOT NULL,
  reason        TEXT,
  table_name    TEXT,
  waiter_name   TEXT,
  requested_by  TEXT,
  status        TEXT        DEFAULT 'Pending',
  -- statuses: Pending, Approved, Rejected, Expired
  approved_by   TEXT,
  rejected_by   TEXT,
  resolved_by   TEXT,
  resolved_at   TIMESTAMPTZ,
  original_price NUMERIC(12,2),
  original_quantity NUMERIC(12,3),
  created_at    TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_void_requests_order_id ON void_requests (order_id);
CREATE INDEX IF NOT EXISTS idx_void_requests_status   ON void_requests (status);
CREATE INDEX IF NOT EXISTS idx_void_requests_status_resolved_order
  ON void_requests (status, resolved_at, order_id);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 5. CASHIER QUEUE
-- Waiter sends payment request → cashier confirms
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS cashier_queue (
  id             SERIAL PRIMARY KEY,
  order_ids      JSONB,        -- array of order ids being paid
  table_name     TEXT,
  label          TEXT,         -- display label e.g. item name or "Full Table"
  amount         NUMERIC       NOT NULL DEFAULT 0,
  method         TEXT          NOT NULL DEFAULT 'Cash',
  -- methods: Cash, Card, Momo-MTN, Momo-Airtel, Credit
  status         TEXT          DEFAULT 'Pending',
  -- statuses: Pending, Confirmed, Rejected, PendingManagerApproval
  requested_by   TEXT,
  staff_id       INTEGER       REFERENCES staff(id) ON DELETE SET NULL,
  confirmed_by   TEXT,
  confirmed_at   TIMESTAMPTZ,
  rejected_at    TIMESTAMPTZ,
  reject_reason  TEXT,
  transaction_id TEXT,         -- for Momo
  is_item        BOOLEAN       DEFAULT false,
  item           JSONB,        -- single item details if is_item = true
  -- credit fields
  credit_name    TEXT,
  credit_phone   TEXT,
  credit_pay_by  TEXT,
  order_type     TEXT          DEFAULT 'dine-in',  -- dine-in | delivery
  rider_name     TEXT,
  public_order_ref TEXT UNIQUE,
  efris_fdn TEXT,
  efris_verification_code TEXT,
  efris_qr_code TEXT,
  efris_business_tin TEXT,
  efris_business_address TEXT,
  efris_tax_details JSONB,
  efris_status TEXT,
  efris_error TEXT,
  efris_synced_at TIMESTAMPTZ,
  created_at     TIMESTAMPTZ DEFAULT NOW(),
  updated_at     TIMESTAMPTZ   DEFAULT NOW()
);

ALTER TABLE public.cashier_queue
  ADD COLUMN IF NOT EXISTS efris_fdn TEXT,
  ADD COLUMN IF NOT EXISTS efris_verification_code TEXT,
  ADD COLUMN IF NOT EXISTS efris_qr_code TEXT,
  ADD COLUMN IF NOT EXISTS efris_business_tin TEXT,
  ADD COLUMN IF NOT EXISTS efris_business_address TEXT,
  ADD COLUMN IF NOT EXISTS efris_tax_details JSONB,
  ADD COLUMN IF NOT EXISTS efris_status TEXT,
  ADD COLUMN IF NOT EXISTS efris_error TEXT,
  ADD COLUMN IF NOT EXISTS efris_synced_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.special_bill_discount_audit (
  id SERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  queue_id INTEGER REFERENCES public.cashier_queue(id) ON DELETE SET NULL,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('percentage', 'fixed')),
  discount_value NUMERIC(12,2) NOT NULL CHECK (discount_value > 0),
  original_bill_amount NUMERIC(12,2) NOT NULL CHECK (original_bill_amount >= 0),
  discount_amount NUMERIC(12,2) NOT NULL CHECK (discount_amount > 0),
  final_payable_amount NUMERIC(12,2) NOT NULL CHECK (final_payable_amount >= 0),
  reason TEXT NOT NULL,
  applied_by INTEGER REFERENCES public.staff(id) ON DELETE SET NULL,
  applied_by_name TEXT NOT NULL,
  max_discount_type TEXT NOT NULL,
  max_discount_value NUMERIC(12,2) NOT NULL,
  config_updated_by INTEGER REFERENCES public.staff(id) ON DELETE SET NULL,
  config_updated_by_name TEXT,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS special_bill_discount_audit_order_idx
  ON public.special_bill_discount_audit (order_id, applied_at DESC);
CREATE INDEX IF NOT EXISTS special_bill_discount_audit_date_idx
  ON public.special_bill_discount_audit (applied_at DESC);

ALTER TABLE public.special_bill_discount_audit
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
  ADD COLUMN IF NOT EXISTS applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_cashier_queue_status       ON cashier_queue (status);
CREATE INDEX IF NOT EXISTS idx_cashier_queue_requested_by ON cashier_queue (requested_by);

CREATE TABLE IF NOT EXISTS public_payment_requests (
  id SERIAL PRIMARY KEY,
  cashier_queue_id INTEGER NOT NULL UNIQUE REFERENCES cashier_queue(id) ON DELETE CASCADE,
  public_order_ref TEXT NOT NULL UNIQUE,
  request_key TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Confirmed', 'Rejected')),
  preparation_status TEXT NOT NULL DEFAULT 'NotSent' CHECK (preparation_status IN ('NotSent', 'Preparing', 'Ready')),
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  mobile_money_number TEXT NOT NULL,
  payment_provider TEXT NOT NULL CHECK (payment_provider IN ('MTN', 'AIRTEL')),
  delivery_type TEXT NOT NULL CHECK (delivery_type IN ('Home', 'Store')),
  city TEXT NOT NULL,
  location_desc TEXT NOT NULL DEFAULT '',
  items JSONB NOT NULL,
  total NUMERIC(12,2) NOT NULL CHECK (total > 0),
  order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  transaction_id TEXT,
  confirmed_by TEXT,
  confirmed_at TIMESTAMPTZ,
  rejected_by TEXT,
  rejected_at TIMESTAMPTZ,
  reject_reason TEXT,
  business_date DATE NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS public_payment_requests_transaction_id_lookup_idx
  ON public_payment_requests (LOWER(transaction_id)) WHERE transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS public_payment_requests_status_idx
  ON public_payment_requests (status, created_at DESC);
CREATE INDEX IF NOT EXISTS public_payment_requests_business_date_idx
  ON public_payment_requests (business_date, status);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 6. CREDITS
-- Approved credit orders — cashier settles when client pays back
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS credits (
  id              SERIAL PRIMARY KEY,
  order_id        INTEGER     REFERENCES orders(id) ON DELETE SET NULL,
  cashier_queue_id INTEGER    REFERENCES cashier_queue(id) ON DELETE SET NULL,
  table_name      TEXT,
  client_name     TEXT,
  client_phone    TEXT,
  pay_by          TEXT,        -- expected pay date / note
  amount          NUMERIC      NOT NULL DEFAULT 0,
  amount_paid     NUMERIC      DEFAULT 0,
  approved_by     TEXT,
  requested_by    TEXT,        -- waiter name
  waiter_name     TEXT,
  paid            BOOLEAN      DEFAULT false,
  paid_at         TIMESTAMPTZ,
  settled         BOOLEAN      DEFAULT false,
  settle_method   TEXT,        -- Cash, Card, Momo-MTN, Momo-Airtel
  settle_txn      TEXT,
  settle_notes    TEXT,
  settled_by      TEXT,
  status          TEXT         DEFAULT 'outstanding',  -- outstanding | settled
  label           TEXT,
  created_at      TIMESTAMPTZ  DEFAULT NOW(),
  updated_at      TIMESTAMPTZ  DEFAULT NOW()
);

ALTER TABLE IF EXISTS public.credits ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_credits_paid       ON credits (paid);
CREATE INDEX IF NOT EXISTS idx_credits_table_name ON credits (table_name);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 7. KITCHEN TICKETS
-- One ticket per order_id on the kitchen board
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS kitchen_tickets (
  id                 SERIAL PRIMARY KEY,
  order_id           INTEGER      REFERENCES orders(id) ON DELETE CASCADE,
  table_name         TEXT,
  staff_name         TEXT,
  staff_role         TEXT,
  items              JSONB        DEFAULT '[]',
  total              NUMERIC      DEFAULT 0,
  status             TEXT         DEFAULT 'Pending',
  -- statuses: Pending, Preparing, Ready, Served, Paid
  ticket_date        DATE         DEFAULT CURRENT_DATE,
  ready_at           TIMESTAMPTZ,
  cleared_by_kitchen BOOLEAN      DEFAULT false,
  cleared_by         TEXT,
  cleared_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ  DEFAULT NOW(),
  updated_at         TIMESTAMPTZ  DEFAULT NOW(),
  UNIQUE (order_id)
);

CREATE INDEX IF NOT EXISTS idx_kitchen_tickets_ticket_date        ON kitchen_tickets (ticket_date);
CREATE INDEX IF NOT EXISTS idx_kitchen_tickets_cleared_by_kitchen ON kitchen_tickets (cleared_by_kitchen);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 8. CHEF ASSIGNMENTS
-- Tracks which chef is assigned to which item
-- FK → kitchen_tickets (ticket_id), NOT → orders
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS chef_assignments (
  id          SERIAL PRIMARY KEY,
  order_id    INTEGER      REFERENCES orders(id)          ON DELETE CASCADE,
  ticket_id   INTEGER      REFERENCES kitchen_tickets(id) ON DELETE CASCADE,
  item_name   TEXT         NOT NULL,
  assigned_to TEXT         NOT NULL,
  assigned_by TEXT,
  assigned_at TIMESTAMPTZ  DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chef_assignments_order_id ON chef_assignments (order_id);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 9. BARISTA TICKETS  (mirrors kitchen_tickets for the barista station)
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS barista_tickets (
  id                 SERIAL PRIMARY KEY,
  order_id           INTEGER      REFERENCES orders(id) ON DELETE CASCADE,
  table_name         TEXT,
  staff_name         TEXT,
  staff_role         TEXT,
  items              JSONB        DEFAULT '[]',
  total              NUMERIC      DEFAULT 0,
  status             TEXT         DEFAULT 'Pending',
  ticket_date        DATE         DEFAULT CURRENT_DATE,
  ready_at           TIMESTAMPTZ,
  cleared_by_kitchen BOOLEAN      DEFAULT false,
  cleared_by         TEXT,
  cleared_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ  DEFAULT NOW(),
  updated_at         TIMESTAMPTZ  DEFAULT NOW(),
  UNIQUE (order_id)
);

CREATE INDEX IF NOT EXISTS idx_barista_tickets_ticket_date ON barista_tickets (ticket_date);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 10. BARISTA ASSIGNMENTS  (mirrors chef_assignments for barista station)
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS barista_assignments (
  id          SERIAL PRIMARY KEY,
  order_id    INTEGER      REFERENCES orders(id)         ON DELETE CASCADE,
  ticket_id   INTEGER      REFERENCES barista_tickets(id) ON DELETE CASCADE,
  item_name   TEXT         NOT NULL,
  assigned_to TEXT         NOT NULL,
  assigned_by TEXT,
  assigned_at TIMESTAMPTZ  DEFAULT NOW()
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 11. BARMAN TICKETS  (mirrors kitchen_tickets for the bar station)
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS barman_tickets (
  id                 SERIAL PRIMARY KEY,
  order_id           INTEGER      REFERENCES orders(id) ON DELETE CASCADE,
  table_name         TEXT,
  staff_name         TEXT,
  staff_role         TEXT,
  items              JSONB        DEFAULT '[]',
  total              NUMERIC      DEFAULT 0,
  status             TEXT         DEFAULT 'Pending',
  ticket_date        DATE         DEFAULT CURRENT_DATE,
  ready_at           TIMESTAMPTZ,
  cleared_by_kitchen BOOLEAN      DEFAULT false,
  cleared_by         TEXT,
  cleared_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ  DEFAULT NOW(),
  updated_at         TIMESTAMPTZ  DEFAULT NOW(),
  UNIQUE (order_id)
);

CREATE INDEX IF NOT EXISTS idx_barman_tickets_ticket_date ON barman_tickets (ticket_date);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 12. BARMAN ASSIGNMENTS  (mirrors chef_assignments for bar station)
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS barman_assignments (
  id          SERIAL PRIMARY KEY,
  order_id    INTEGER      REFERENCES orders(id)        ON DELETE CASCADE,
  ticket_id   INTEGER      REFERENCES barman_tickets(id) ON DELETE CASCADE,
  item_name   TEXT         NOT NULL,
  assigned_to TEXT         NOT NULL,
  assigned_by TEXT,
  assigned_at TIMESTAMPTZ  DEFAULT NOW()
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 13. DAILY SUMMARY
-- Written by the cashier/accountant flow — one row per calendar date
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS daily_summary (
  id            SERIAL PRIMARY KEY,
  summary_date  DATE        NOT NULL UNIQUE,
  total_gross   NUMERIC     DEFAULT 0,
  total_cash    NUMERIC     DEFAULT 0,
  total_card    NUMERIC     DEFAULT 0,
  total_mtn     NUMERIC     DEFAULT 0,
  total_airtel  NUMERIC     DEFAULT 0,
  total_credit  NUMERIC     DEFAULT 0,
  total_mixed   NUMERIC     DEFAULT 0,
  order_count   INTEGER     DEFAULT 0,
  day_closed    BOOLEAN     DEFAULT false,   -- set true by accountant finalize-day
  closed_by     TEXT,
  closed_at     TIMESTAMPTZ,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 14. DAILY SUMMARIES  (legacy table name — same shape, kept for compatibility)
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS daily_summaries (
  id            SERIAL PRIMARY KEY,
  summary_date  DATE        NOT NULL UNIQUE,
  total_gross   NUMERIC     DEFAULT 0,
  total_cash    NUMERIC     DEFAULT 0,
  total_card    NUMERIC     DEFAULT 0,
  total_mtn     NUMERIC     DEFAULT 0,
  total_airtel  NUMERIC     DEFAULT 0,
  total_credit  NUMERIC     DEFAULT 0,
  total_mixed   NUMERIC     DEFAULT 0,
  order_count   INTEGER     DEFAULT 0,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 15. DAY CLOSINGS  — permanent audit trail of every accountant close-day action
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS day_closings (
  id           SERIAL PRIMARY KEY,
  closing_date DATE        NOT NULL UNIQUE,
  recorded_by  TEXT        NOT NULL,
  gross        NUMERIC     DEFAULT 0,
  cash         NUMERIC     DEFAULT 0,
  mtn          NUMERIC     DEFAULT 0,
  airtel       NUMERIC     DEFAULT 0,
  card         NUMERIC     DEFAULT 0,
  credit       NUMERIC     DEFAULT 0,
  cash_on_counter NUMERIC  DEFAULT 0,
  order_count  INTEGER     DEFAULT 0,
  closed_at    TIMESTAMPTZ DEFAULT NOW()
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 16. PHYSICAL COUNTS  — accountant physical cash count per day
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS physical_counts (
  id           SERIAL PRIMARY KEY,
  count_date   DATE        NOT NULL UNIQUE,
  cash         NUMERIC     DEFAULT 0,
  momo_mtn     NUMERIC     DEFAULT 0,
  momo_airtel  NUMERIC     DEFAULT 0,
  card         NUMERIC     DEFAULT 0,
  notes        TEXT,
  submitted_by TEXT,
  credit_settled_today NUMERIC DEFAULT 0,
  credit_outstanding_today NUMERIC DEFAULT 0,
  saved        BOOLEAN     NOT NULL DEFAULT true,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  updated_at   TIMESTAMPTZ
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 17. DAILY RECONCILIATIONS
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS daily_reconciliations (
  id              SERIAL PRIMARY KEY,
  recon_date      DATE        NOT NULL UNIQUE,
  system_cash     NUMERIC     DEFAULT 0,
  system_mtn      NUMERIC     DEFAULT 0,
  system_airtel   NUMERIC     DEFAULT 0,
  system_card     NUMERIC     DEFAULT 0,
  physical_cash   NUMERIC     DEFAULT 0,
  physical_mtn    NUMERIC     DEFAULT 0,
  physical_airtel NUMERIC     DEFAULT 0,
  physical_card   NUMERIC     DEFAULT 0,
  variance        NUMERIC     DEFAULT 0,
  notes           TEXT,
  reconciled_by   TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 18. PETTY CASH
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS petty_cash (
  id          SERIAL PRIMARY KEY,
  entry_date  DATE        NOT NULL,
  amount      NUMERIC     NOT NULL DEFAULT 0,
  direction   TEXT        NOT NULL DEFAULT 'OUT' CHECK (direction = 'OUT'),
  category    TEXT        NOT NULL DEFAULT 'General',
  description TEXT        NOT NULL,
  logged_by   TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_petty_cash_entry_date ON petty_cash (entry_date);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 19. MONTHLY EXPENSES
-- Fixed monthly costs (rent, wages, stock, etc.) — entered by director
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS monthly_expenses (
  id          SERIAL PRIMARY KEY,
  month       TEXT        NOT NULL,   -- format: YYYY-MM
  category    TEXT        NOT NULL,
  amount      NUMERIC     NOT NULL DEFAULT 0,
  description TEXT,
  entered_by  TEXT,
  payment_method TEXT NOT NULL DEFAULT 'Cash',
  updated_at  TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (month, category)
);

CREATE TABLE IF NOT EXISTS public.notification_devices (
  id SERIAL PRIMARY KEY,
  user_scope TEXT NOT NULL CHECK (user_scope IN ('restaurant', 'shisha')),
  user_id INTEGER NOT NULL,
  firebase_installation_id TEXT,
  installation_id TEXT,
  fcm_token TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('web', 'android', 'ios')),
  user_agent TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS notification_devices_user_installation_unique
  ON public.notification_devices (user_scope, user_id, installation_id)
  WHERE installation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS notification_devices_user_active_idx
  ON public.notification_devices (user_scope, user_id) WHERE is_active = true;

-- ═══════════════════════════════════════════════════════════════════════════════
-- 20. MONTHLY TARGETS  — director sets revenue targets per month
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS monthly_targets (
  id          SERIAL PRIMARY KEY,
  month       TEXT        NOT NULL UNIQUE,   -- format: YYYY-MM
  revenue     NUMERIC     DEFAULT 0,
  order_count INTEGER     DEFAULT 0,
  set_by      TEXT,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 21. BUSINESS TARGETS  — general targets (used alongside monthly_targets)
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS business_targets (
  id           SERIAL PRIMARY KEY,
  target_type  TEXT        NOT NULL,   -- daily | weekly | monthly
  target_value NUMERIC     NOT NULL DEFAULT 0,
  period       TEXT,                   -- YYYY-MM or YYYY-WW or YYYY-MM-DD
  set_by       TEXT,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  updated_at   TIMESTAMPTZ DEFAULT NOW()
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 22. STAFF ORDER GOALS  — per-staff daily order targets
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS staff_order_goals (
  id                    SERIAL PRIMARY KEY,
  staff_id              INTEGER     REFERENCES staff(id) ON DELETE CASCADE,
  daily_order_target    INTEGER     DEFAULT 0,
  monthly_income_target NUMERIC     DEFAULT 0,
  set_by                TEXT,
  created_at            TIMESTAMPTZ DEFAULT NOW(),
  updated_at            TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (staff_id)
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 23. SHIFTS  — general shift tracking
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS shifts (
  id           SERIAL PRIMARY KEY,
  staff_id     INTEGER     REFERENCES staff(id) ON DELETE SET NULL,
  staff_name   TEXT,
  role         TEXT,
  shift_date   DATE        DEFAULT CURRENT_DATE,
  started_at   TIMESTAMPTZ DEFAULT NOW(),
  ended_at     TIMESTAMPTZ,
  is_active    BOOLEAN     DEFAULT true,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 24. STAFF SHIFTS  — per-waiter end-of-shift archive (finer grained)
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS staff_shifts (
  id            SERIAL PRIMARY KEY,
  staff_id      INTEGER     REFERENCES staff(id) ON DELETE SET NULL,
  staff_name    TEXT,
  role          TEXT,
  shift_date    DATE        DEFAULT CURRENT_DATE,
  total_cash    NUMERIC     DEFAULT 0,
  total_mtn     NUMERIC     DEFAULT 0,
  total_airtel  NUMERIC     DEFAULT 0,
  total_card    NUMERIC     DEFAULT 0,
  gross_total   NUMERIC     DEFAULT 0,
  petty_cash_spent NUMERIC  DEFAULT 0,
  order_count   INTEGER     DEFAULT 0,
  ended_at      TIMESTAMPTZ DEFAULT NOW(),
  created_at    TIMESTAMPTZ DEFAULT NOW()
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 25. DELIVERY RIDERS
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS delivery_riders (
  id          SERIAL PRIMARY KEY,
  name        TEXT        NOT NULL,
  phone       TEXT,
  status      TEXT        DEFAULT 'available',  -- available | out | off
  is_active   BOOLEAN     DEFAULT true,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 26. EVENTS
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS events (
  id          SERIAL PRIMARY KEY,
  title       TEXT        NOT NULL,
  description TEXT,
  event_date  DATE,
  event_time  TEXT,
  image_url   TEXT,
  is_active   BOOLEAN     DEFAULT true,
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW()
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 27. SITE VISITS  — customer-facing page visit analytics
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS site_visits (
  id          SERIAL PRIMARY KEY,
  page        TEXT,
  ip          TEXT,
  user_agent  TEXT,
  visited_at  TIMESTAMPTZ DEFAULT NOW()
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 28. SMS LOG
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS sms_log (
  id          SERIAL PRIMARY KEY,
  recipient   TEXT        NOT NULL,
  message     TEXT        NOT NULL,
  status      TEXT        DEFAULT 'sent',
  provider    TEXT,
  sent_at     TIMESTAMPTZ DEFAULT NOW()
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 29. ACTIVITY LOGS  — system-wide audit trail
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS activity_logs (
  id         SERIAL PRIMARY KEY,
  type       TEXT,          -- ORDER, SHIFT, STAFF, PETTY, DAY_CLOSED, etc.
  actor      TEXT,
  role       TEXT,
  message    TEXT,
  meta       JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_activity_logs_created_at ON activity_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_type       ON activity_logs (type);

-- ═══════════════════════════════════════════════════════════════════════════════
-- 30. RESTAURANT STAFF PRODUCTION CLAIMS
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS restaurant_production_work (
  id BIGSERIAL PRIMARY KEY,
  station TEXT NOT NULL CHECK (station IN ('kitchen', 'bar', 'barista')),
  order_id INTEGER NOT NULL,
  ticket_id INTEGER NOT NULL,
  item_index INTEGER NOT NULL,
  item_name TEXT NOT NULL,
  item_notes TEXT,
  table_name TEXT,
  order_created_at TIMESTAMPTZ,
  quantity NUMERIC(12,2) NOT NULL CHECK (quantity > 0),
  completed_quantity NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (completed_quantity >= 0),
  staff_id INTEGER,
  staff_name TEXT,
  status TEXT NOT NULL DEFAULT 'Unclaimed',
  claimed_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (station, ticket_id, item_index)
);

CREATE INDEX IF NOT EXISTS restaurant_production_work_staff_date_idx
  ON restaurant_production_work (staff_id, claimed_at DESC);
CREATE INDEX IF NOT EXISTS restaurant_production_work_station_status_idx
  ON restaurant_production_work (station, status);

CREATE TABLE IF NOT EXISTS restaurant_production_events (
  id BIGSERIAL PRIMARY KEY,
  work_id BIGINT NOT NULL,
  event_type TEXT NOT NULL,
  from_staff_id INTEGER,
  to_staff_id INTEGER,
  actor_id INTEGER,
  from_status TEXT,
  to_status TEXT,
  quantity NUMERIC(12,2),
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS restaurant_production_events_work_idx
  ON restaurant_production_events (work_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS restaurant_production_terminal_event_idx
  ON restaurant_production_events (work_id)
  WHERE event_type IN ('VOIDED', 'CANCELLED');

CREATE TABLE IF NOT EXISTS restaurant_production_pin_attempts (
  identifier_hash TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- DONE
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.smtp_settings (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  smtp_host TEXT NOT NULL,
  smtp_port INTEGER NOT NULL,
  smtp_user TEXT NOT NULL,
  smtp_pass TEXT NOT NULL,
  smtp_from TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

