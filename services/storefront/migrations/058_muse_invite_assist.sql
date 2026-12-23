-- Compliant Muse invite assistance: staff email a legitimate invite code and
-- redemption instructions. The customer keeps their own account; no supplier
-- purchase, bulk account creation or token-top-up automation is involved.
INSERT INTO catalog_plans
  (id,product_id,name,price_cents,default_cost_cents,enabled,partner_enabled,
   renewal_only,supports_warranty,delivery_kind,supplier,supplier_product,
   supplier_ceiling_cents,sort_order,stock,purchase_note,delivery_instructions)
VALUES
  ('muse-invite-assist','muse','Muse AI · 新用户邀请协助',500,1,true,false,
   false,false,'cdk','','',NULL,99,NULL,
   '人工交付一个合法 Muse 邀请码与兑换说明。请自行注册 Muse 新账号，并在注册后 48 小时内按说明兑换；实际 token 以 Muse 到账为准，不承诺固定数量。本服务不支持售后质保。',
   '请仅将邀请码用于您本人新注册的 Muse 账号，注册后 48 小时内在 Muse 设置中兑换。不要购买、共享或批量注册账号，也不要向他人提供账号密码。实际 token 与兑换结果以 Muse 页面为准。')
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

INSERT INTO accounting_costs(plan,cost_cents) VALUES ('muse-invite-assist',0)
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
 AND EXISTS(SELECT 1 FROM accounting_items i WHERE i.order_id=o.id AND i.kind='order');
