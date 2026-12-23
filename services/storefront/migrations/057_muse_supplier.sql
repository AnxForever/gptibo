-- Wallet-based Muse account supply. The deployment maps the neutral catalogue
-- IDs to upstream product IDs through MUSE_SUPPLIER_PRODUCTS; no real supplier
-- origin, key or product identifier is stored in source.
CREATE TABLE muse_supplier_orders (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  product_id TEXT NOT NULL,
  credential_hash TEXT NOT NULL,
  api_base TEXT NOT NULL,
  request_key TEXT NOT NULL UNIQUE,
  request_body TEXT NOT NULL,
  max_vnd bigint NOT NULL CHECK(max_vnd>0),
  cny_per_usd REAL NOT NULL CHECK(cny_per_usd>0),
  vnd_per_usd REAL NOT NULL CHECK(vnd_per_usd>0),
  instructions TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'prepared' CHECK(state IN ('prepared','creating','unknown','pending','purchased','rejected')),
  supplier_order TEXT UNIQUE,
  actual_vnd bigint CHECK(actual_vnd IS NULL OR actual_vnd>0),
  actual_usd_cents bigint,
  actual_usd_micros bigint,
  actual_cost_cents bigint,
  value TEXT,
  attempted_at bigint,
  lease_token TEXT,
  lease_until bigint NOT NULL DEFAULT 0,
  next_check_at bigint NOT NULL DEFAULT 0,
  updated_at bigint NOT NULL
);
CREATE INDEX muse_supplier_reconcile ON muse_supplier_orders(state,next_check_at,updated_at);

ALTER TABLE catalog_plans DROP CONSTRAINT catalog_plans_supplier_check;
ALTER TABLE catalog_plans ADD CONSTRAINT catalog_plans_supplier_check
  CHECK (supplier IN ('','delivery_supplier','muse_supplier','canboso','gmail','inventory'));

-- Keep checkout off until the deployment has a rotated key, a funded wallet and
-- successful acceptance checks. Historical muse-account orders remain readable.
INSERT INTO catalog_plans
  (id,product_id,name,price_cents,default_cost_cents,enabled,partner_enabled,
   renewal_only,supports_warranty,delivery_kind,supplier,supplier_product,
   supplier_ceiling_cents,sort_order,stock,purchase_note,delivery_instructions)
VALUES
  ('muse-1b','muse','Muse AI · 1B Tokens',990,52,false,false,
   false,false,'cdk','muse_supplier','muse-1b',2500,96,NULL,
   '付款后自动发货，交付内容为 Muse AI 账号资料，包含 1B Tokens。本套餐不支持售后质保，请付款前确认需要该服务；收到后请使用干净 IP 尽快登录并自行核对结果。',
   '请完整保存账号资料，使用干净 IP 登录。购买后不要修改账号资料或绑定 Facebook。本套餐不支持售后质保，请自行核对登录结果，不要转发账号资料。'),
  ('muse-2b','muse','Muse AI · 2B Tokens',1490,78,false,false,
   false,true,'cdk','muse_supplier','muse-2b',3500,97,NULL,
   '付款后自动发货，交付内容为 Muse AI 账号资料，包含 2B Tokens。提供 2 小时登录质保，首次登录即结束质保；请收到后使用干净 IP 尽快登录并核对。',
   '请完整保存账号资料，使用干净 IP 登录。购买后不要修改账号资料或绑定 Facebook。本套餐提供 2 小时登录质保，首次登录即结束质保；请勿转发账号资料。'),
  ('muse-31b','muse','Muse AI · 31B Tokens',3990,774,false,false,
   false,false,'cdk','muse_supplier','muse-31b',33000,98,NULL,
   '付款后自动发货，交付内容为 Muse AI 账号资料，包含 31B Tokens。本套餐不支持售后质保，请付款前确认需要该服务；收到后请使用干净 IP 尽快登录并自行核对结果。',
   '请完整保存账号资料，使用干净 IP 登录。购买后不要修改账号资料或绑定 Facebook。本套餐不支持售后质保，请自行核对登录结果，不要转发账号资料。')
ON CONFLICT (id) DO UPDATE SET
  product_id = EXCLUDED.product_id,
  name = EXCLUDED.name,
  price_cents = EXCLUDED.price_cents,
  default_cost_cents = EXCLUDED.default_cost_cents,
  enabled = EXCLUDED.enabled,
  partner_enabled = EXCLUDED.partner_enabled,
  renewal_only = EXCLUDED.renewal_only,
  supports_warranty = EXCLUDED.supports_warranty,
  delivery_kind = EXCLUDED.delivery_kind,
  supplier = EXCLUDED.supplier,
  supplier_product = EXCLUDED.supplier_product,
  supplier_ceiling_cents = EXCLUDED.supplier_ceiling_cents,
  sort_order = EXCLUDED.sort_order,
  stock = EXCLUDED.stock,
  purchase_note = EXCLUDED.purchase_note,
  delivery_instructions = EXCLUDED.delivery_instructions,
  version = catalog_plans.version + 1,
  updated_at = now();

UPDATE catalog_plans SET enabled=false,version=version+1,updated_at=now()
WHERE id='muse-account';

INSERT INTO accounting_costs(plan,cost_cents) VALUES
  ('muse-1b',52),('muse-2b',78),('muse-31b',774)
ON CONFLICT (plan) DO UPDATE SET cost_cents=EXCLUDED.cost_cents;

CREATE OR REPLACE VIEW accounting_candidates AS
SELECT o.id order_id,o.plan,o.plan_name,'order'::text kind,o.price_cents+COALESCE(p.fee_cents,0) sale_cents,
 CASE WHEN o.plan='gmail-account' THEN k.actual_cost_cents WHEN n.order_id IS NOT NULL THEN n.actual_cost_cents WHEN m.order_id IS NOT NULL THEN m.actual_cost_cents WHEN b.order_id IS NOT NULL THEN b.actual_cost_cents ELSE c.cost_cents END cost_cents,
 (greatest(o.refunded_cents,COALESCE(t.refunded_cents,0))+COALESCE(r.fee,0)) refund_cents,o.created_at
FROM orders o LEFT JOIN recharge_orders t ON t.order_id=o.id LEFT JOIN payments p ON p.order_id=o.id LEFT JOIN (SELECT order_id,sum(fee_cents)::bigint fee FROM payment_refund_attempts WHERE state='confirmed' GROUP BY order_id) r ON r.order_id=o.id LEFT JOIN accounting_costs c ON c.plan=o.plan LEFT JOIN account_supplier_orders k ON k.order_id=o.id LEFT JOIN delivery_supplier_orders n ON n.order_id=o.id LEFT JOIN muse_supplier_orders m ON m.order_id=o.id LEFT JOIN canboso_orders b ON b.order_id=o.id
WHERE o.mode='live' AND o.is_test=0 AND o.payment_status='paid' AND o.status='success'
 AND o.refund_hold=0 AND COALESCE(t.financial_hold,0)=0
 AND NOT EXISTS(SELECT 1 FROM accounting_items i WHERE i.order_id=o.id AND i.kind='order')
UNION ALL
SELECT o.id,o.plan,o.plan_name,'refund'::text,0::bigint,0::bigint,
 ((greatest(o.refunded_cents,COALESCE(t.refunded_cents,0))+COALESCE(r.fee,0))-(SELECT sum(i.refund_cents) FROM accounting_items i WHERE i.order_id=o.id))::bigint,o.created_at
FROM orders o LEFT JOIN recharge_orders t ON t.order_id=o.id LEFT JOIN payments p ON p.order_id=o.id LEFT JOIN (SELECT order_id,sum(fee_cents)::bigint fee FROM payment_refund_attempts WHERE state='confirmed' GROUP BY order_id) r ON r.order_id=o.id
WHERE o.mode='live' AND o.is_test=0 AND o.payment_status='paid' AND o.refund_hold=0 AND COALESCE(t.financial_hold,0)=0
 AND EXISTS(SELECT 1 FROM accounting_items i WHERE i.order_id=o.id AND i.kind='order')
 AND (greatest(o.refunded_cents,COALESCE(t.refunded_cents,0))+COALESCE(r.fee,0))>(SELECT sum(i.refund_cents) FROM accounting_items i WHERE i.order_id=o.id);
