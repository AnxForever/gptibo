-- Canboso buyer-key fulfillment mirrors the Go backend. The purchase response
-- is the only endpoint that returns credentials; completed history orders are
-- recovered by replaying the original idempotency key.
CREATE TABLE canboso_orders (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  product_id TEXT NOT NULL,
  credential_hash TEXT NOT NULL,
  request_key TEXT NOT NULL UNIQUE,
  request_body TEXT NOT NULL,
  max_usd_cents INTEGER NOT NULL CHECK(max_usd_cents>0),
  cny_per_usd REAL NOT NULL CHECK(cny_per_usd>0),
  instructions TEXT NOT NULL,
  supplier_account TEXT NOT NULL DEFAULT 'key4' CHECK(supplier_account='key4'),
  state TEXT NOT NULL DEFAULT 'prepared' CHECK(state IN ('prepared','creating','unknown','pending','purchased','rejected')),
  supplier_order TEXT UNIQUE,
  actual_usd_cents INTEGER,
  actual_usd_micros INTEGER CHECK(actual_usd_micros IS NULL OR (actual_usd_micros>0 AND actual_usd_micros<=max_usd_cents*10000)),
  actual_cost_cents INTEGER,
  delivery TEXT,
  value TEXT,
  attempted_at INTEGER,
  lease_token TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  next_check_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX canboso_reconcile ON canboso_orders(state,next_check_at,updated_at);

-- Freeze the fulfillment route on each order so later catalogue edits cannot
-- move an in-flight purchase to another supplier.
ALTER TABLE orders ADD COLUMN procurement_kind TEXT NOT NULL DEFAULT '';

UPDATE catalog_plans
SET purchase_note='本商品为 ChatGPT Plus 1 个月成品账号，付款后自动发货，交付邮箱、密码与 2FA 密钥。
账号在交付前已逐项检查，收到后直接登录即可，不需要修改密码或 2FA。
质保期 1 个月：非客户操作导致的账号无法登录，可在原订单申请售后。
使用 Codex 需自备可接收验证码的手机号；Codex、9Router 及其他第三方工具导致的问题不在上游质保范围。',
    delivery_instructions='1. 打开 ChatGPT 官网，选择「使用邮箱登录」，输入交付的邮箱与密码。
2. 出现验证码时，使用可信的 TOTP 验证器粘贴交付的 2FA 密钥生成 6 位验证码；验证码 30 秒刷新，过期后重新生成。
3. 收到后请尽快登录并核对 Plus 会员状态；直接使用即可，不需要修改密码或 2FA。
4. 使用 Codex 需自备可接收验证码的手机号；请勿使用 9Router 等第三方工具。
5. 账号异常请保留订单号，通过原订单联系支持。质保 1 个月，客户操作导致的故障不在质保范围。',
    stock=1, enabled=1, version=version+1, updated_at=unixepoch()*1000
WHERE id='chatgpt-plus-1m';

INSERT INTO accounting_costs(plan,cost_cents) VALUES ('chatgpt-plus-1m',5641)
ON CONFLICT(plan) DO UPDATE SET cost_cents=excluded.cost_cents;
INSERT INTO partner_default_prices(plan,cost_cents) VALUES ('chatgpt-plus-1m',5641)
ON CONFLICT(plan) DO UPDATE SET cost_cents=excluded.cost_cents;
UPDATE partner_default_price_settings SET version=version+1,updated_at=unixepoch()*1000 WHERE id=1;

DROP VIEW accounting_candidates;
CREATE VIEW accounting_candidates AS
SELECT o.id order_id,o.plan,o.plan_name,'order' kind,o.price_cents sale_cents,
  CASE WHEN o.plan='gmail-account' THEN k.actual_cost_cents WHEN c.order_id IS NOT NULL THEN c.actual_cost_cents WHEN n.order_id IS NOT NULL THEN n.actual_cost_cents ELSE a.cost_cents END cost_cents,
  MAX(o.refunded_cents,COALESCE(t.refunded_cents,0)) refund_cents,o.created_at
FROM orders o LEFT JOIN recharge_orders t ON t.order_id=o.id LEFT JOIN accounting_costs a ON a.plan=o.plan LEFT JOIN account_supplier_orders k ON k.order_id=o.id LEFT JOIN canboso_orders c ON c.order_id=o.id LEFT JOIN delivery_supplier_orders n ON n.order_id=o.id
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
