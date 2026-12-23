-- Wallet-based Muse account supply. Real origin, key and upstream product IDs
-- are deployment configuration only; catalogue rows use neutral local IDs.
CREATE TABLE muse_supplier_orders (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  product_id TEXT NOT NULL,
  credential_hash TEXT NOT NULL,
  api_base TEXT NOT NULL,
  request_key TEXT NOT NULL UNIQUE,
  request_body TEXT NOT NULL,
  max_vnd INTEGER NOT NULL CHECK(max_vnd>0),
  cny_per_usd REAL NOT NULL CHECK(cny_per_usd>0),
  vnd_per_usd REAL NOT NULL CHECK(vnd_per_usd>0),
  instructions TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'prepared' CHECK(state IN ('prepared','creating','unknown','pending','purchased','rejected')),
  supplier_order TEXT UNIQUE,
  actual_vnd INTEGER,
  actual_usd_cents INTEGER,
  actual_usd_micros INTEGER,
  actual_cost_cents INTEGER,
  value TEXT,
  attempted_at INTEGER,
  lease_token TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  next_check_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX muse_supplier_reconcile ON muse_supplier_orders(state,next_check_at,updated_at);

-- Disabled until the deployment has a rotated key, a funded wallet and
-- successful acceptance checks. The three tiers share the existing Muse page.
INSERT INTO catalog_plans(id,product_id,name,price_cents,enabled,renewal_only,updated_at,partner_enabled,supports_warranty,delivery_kind,stock,purchase_note,delivery_instructions)
VALUES
  ('muse-1b','muse','Muse AI · 1B Tokens',990,0,0,0,0,0,'cdk',NULL,
   '付款后自动发货，交付内容为 Muse AI 账号资料，包含 1B Tokens。本套餐不支持售后质保，请付款前确认需要该服务；收到后请使用干净 IP 尽快登录并自行核对结果。',
   '请完整保存账号资料，使用干净 IP 登录。购买后不要修改账号资料或绑定 Facebook。本套餐不支持售后质保，请自行核对登录结果，不要转发账号资料。'),
  ('muse-2b','muse','Muse AI · 2B Tokens',1490,0,0,0,0,1,'cdk',NULL,
   '付款后自动发货，交付内容为 Muse AI 账号资料，包含 2B Tokens。提供 2 小时登录质保，首次登录即结束质保；请收到后使用干净 IP 尽快登录并核对。',
   '请完整保存账号资料，使用干净 IP 登录。购买后不要修改账号资料或绑定 Facebook。本套餐提供 2 小时登录质保，首次登录即结束质保；请勿转发账号资料。'),
  ('muse-31b','muse','Muse AI · 31B Tokens',3990,0,0,0,0,0,'cdk',NULL,
   '付款后自动发货，交付内容为 Muse AI 账号资料，包含 31B Tokens。本套餐不支持售后质保，请付款前确认需要该服务；收到后请使用干净 IP 尽快登录并自行核对结果。',
   '请完整保存账号资料，使用干净 IP 登录。购买后不要修改账号资料或绑定 Facebook。本套餐不支持售后质保，请自行核对登录结果，不要转发账号资料。')
ON CONFLICT(id) DO UPDATE SET
  product_id=excluded.product_id,name=excluded.name,price_cents=excluded.price_cents,
  enabled=excluded.enabled,partner_enabled=excluded.partner_enabled,
  supports_warranty=excluded.supports_warranty,delivery_kind=excluded.delivery_kind,
  stock=excluded.stock,purchase_note=excluded.purchase_note,
  delivery_instructions=excluded.delivery_instructions,
  version=catalog_plans.version+1,updated_at=excluded.updated_at;

INSERT INTO accounting_costs(plan,cost_cents) VALUES ('muse-1b',52),('muse-2b',78),('muse-31b',774)
ON CONFLICT(plan) DO UPDATE SET cost_cents=excluded.cost_cents;
INSERT INTO partner_default_prices(plan,cost_cents) VALUES ('muse-1b',52),('muse-2b',78),('muse-31b',774)
ON CONFLICT(plan) DO UPDATE SET cost_cents=excluded.cost_cents;
UPDATE partner_default_price_settings SET version=version+1,updated_at=unixepoch()*1000 WHERE id=1;

DROP VIEW accounting_candidates;
CREATE VIEW accounting_candidates AS
SELECT o.id order_id,o.plan,o.plan_name,'order' kind,o.price_cents sale_cents,
  CASE WHEN o.plan='gmail-account' THEN k.actual_cost_cents WHEN c.order_id IS NOT NULL THEN c.actual_cost_cents WHEN n.order_id IS NOT NULL THEN n.actual_cost_cents WHEN m.order_id IS NOT NULL THEN m.actual_cost_cents ELSE a.cost_cents END cost_cents,
  MAX(o.refunded_cents,COALESCE(t.refunded_cents,0)) refund_cents,o.created_at
FROM orders o LEFT JOIN recharge_orders t ON t.order_id=o.id LEFT JOIN accounting_costs a ON a.plan=o.plan LEFT JOIN account_supplier_orders k ON k.order_id=o.id LEFT JOIN canboso_orders c ON c.order_id=o.id LEFT JOIN delivery_supplier_orders n ON n.order_id=o.id LEFT JOIN muse_supplier_orders m ON m.order_id=o.id
WHERE o.mode='live' AND o.is_test=0 AND o.payment_status='paid' AND o.status='success'
  AND o.refund_hold=0 AND COALESCE(t.financial_hold,0)=0
  AND NOT EXISTS(SELECT 1 FROM accounting_items i WHERE i.order_id=o.id AND i.kind='order')
UNION ALL
SELECT o.id,o.plan,o.plan_name,'refund',0,0,
  MAX(o.refunded_cents,COALESCE(t.refunded_cents,0))-(SELECT SUM(i.refund_cents) FROM accounting_items i WHERE i.order_id=o.id),o.created_at
FROM orders o LEFT JOIN recharge_orders t ON t.order_id=o.id
WHERE o.mode='live' AND o.is_test=0 AND o.payment_status='paid' AND o.refund_hold=0 AND COALESCE(t.financial_hold,0)=0
  AND EXISTS(SELECT 1 FROM accounting_items i WHERE i.order_id=o.id AND i.kind='order')
  AND MAX(o.refunded_cents,COALESCE(t.refunded_cents,0))>(SELECT SUM(i.refund_cents) FROM accounting_items i WHERE i.order_id=o.id);
