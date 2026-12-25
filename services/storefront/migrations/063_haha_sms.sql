-- SMS verification-code supply for codex-sms-once. The real API origin and key
-- live only on the deployment host (HAHA_SMS_API_BASE / HAHA_SMS_API_KEY_FILE);
-- no supplier host, key or product identifier is committed to source.
--
-- One order buys one received SMS code: acquiring a number reserves a quota
-- slot, receiving a code consumes one count, and cancelling or letting the
-- number expire releases the reservation without charge.
CREATE TABLE haha_sms_orders (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  credential_hash TEXT NOT NULL,
  api_base TEXT NOT NULL,
  cost_cents bigint NOT NULL CHECK(cost_cents > 0),
  state TEXT NOT NULL DEFAULT 'prepared' CHECK(state IN ('prepared','requesting','acquiring','waiting','received','completed','cancelled','expired','failed')),
  supplier_order TEXT UNIQUE,
  phone TEXT NOT NULL DEFAULT '',
  formatted_phone TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  sms_code TEXT NOT NULL DEFAULT '',
  sms_count integer NOT NULL DEFAULT 0 CHECK(sms_count >= 0),
  replace_count integer NOT NULL DEFAULT 0 CHECK(replace_count >= 0),
  max_replaces integer NOT NULL DEFAULT 0 CHECK(max_replaces >= 0),
  replace_available_at bigint NOT NULL DEFAULT 0,
  expires_at bigint NOT NULL DEFAULT 0,
  received_at bigint,
  actual_cost_cents bigint CHECK(actual_cost_cents IS NULL OR actual_cost_cents >= 0),
  lease_token TEXT,
  lease_until bigint NOT NULL DEFAULT 0,
  next_check_at bigint NOT NULL DEFAULT 0,
  updated_at bigint NOT NULL
);
CREATE INDEX haha_sms_reconcile ON haha_sms_orders(state,next_check_at,updated_at);

ALTER TABLE catalog_plans DROP CONSTRAINT catalog_plans_supplier_check;
ALTER TABLE catalog_plans ADD CONSTRAINT catalog_plans_supplier_check
  CHECK (supplier IN ('','delivery_supplier','muse_supplier','canboso','gmail','inventory','haha_sms'));

-- Keep the plan row self-contained: a fresh install may not have the legacy
-- codex-sms-once row from older releases.
INSERT INTO catalog_plans
  (id, product_id, name, price_cents, default_cost_cents, enabled, partner_enabled,
   renewal_only, supports_warranty, delivery_kind, supplier, supplier_product,
   supplier_ceiling_cents, sort_order, stock, purchase_note, delivery_instructions)
VALUES
  ('codex-sms-once', 'codex-sms', '单次接码', 1000, 500, true, false,
   false, false, '', 'haha_sms', 'sms', 300, 105, NULL,
   '付款后在订单中获取随机国际手机号，再查询短信验证码。号码随机分配，不支持指定国家；仅支持短信 (SMS) 接收，请勿选择 WhatsApp。',
   '请将订单中的手机号填入需要验证的页面，并选择「短信 (SMS)」发送。验证码到达后会自动显示在订单中。取号满 60 秒未收到验证码可更换号码或取消接码。')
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

INSERT INTO accounting_costs(plan, cost_cents) VALUES ('codex-sms-once', 500)
ON CONFLICT (plan) DO UPDATE SET cost_cents = EXCLUDED.cost_cents;

CREATE OR REPLACE VIEW accounting_candidates AS
SELECT o.id order_id,o.plan,o.plan_name,'order'::text kind,o.price_cents+COALESCE(p.fee_cents,0) sale_cents,
 CASE WHEN o.plan='gmail-account' THEN k.actual_cost_cents WHEN n.order_id IS NOT NULL THEN n.actual_cost_cents WHEN m.order_id IS NOT NULL THEN m.actual_cost_cents WHEN b.order_id IS NOT NULL THEN b.actual_cost_cents WHEN h.order_id IS NOT NULL THEN h.actual_cost_cents ELSE c.cost_cents END cost_cents,
 (greatest(o.refunded_cents,COALESCE(t.refunded_cents,0))+COALESCE(r.fee,0)) refund_cents,o.created_at
FROM orders o LEFT JOIN recharge_orders t ON t.order_id=o.id LEFT JOIN payments p ON p.order_id=o.id LEFT JOIN (SELECT order_id,sum(fee_cents)::bigint fee FROM payment_refund_attempts WHERE state='confirmed' GROUP BY order_id) r ON r.order_id=o.id LEFT JOIN accounting_costs c ON c.plan=o.plan LEFT JOIN account_supplier_orders k ON k.order_id=o.id LEFT JOIN delivery_supplier_orders n ON n.order_id=o.id LEFT JOIN muse_supplier_orders m ON m.order_id=o.id LEFT JOIN canboso_orders b ON b.order_id=o.id LEFT JOIN haha_sms_orders h ON h.order_id=o.id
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
