-- Muse Token boost: one plan per whole quantity 1..30B. Price is CNY 0.50/B;
-- cost follows the Pakai tier (Rp750/B for 1-29B, Rp650/B for 30B).
INSERT INTO catalog_plans
  (id, product_id, name, price_cents, default_cost_cents, enabled, partner_enabled,
   renewal_only, supports_warranty, delivery_kind, supplier, supplier_product,
   supplier_ceiling_cents, sort_order, stock, purchase_note, delivery_instructions)
SELECT
  'muse-boost-' || n || 'b',
  'muse',
  'Muse AI · ' || n || 'B Token 代充',
  n * 50,
  CASE WHEN n = 30 THEN 765 ELSE n * 30 END,
  true,
  false,
  false,
  false,
  'cdk',
  'muse_supplier',
  'BOOST_' || n || 'B',
  CASE WHEN n = 30 THEN 45000 ELSE n * 1500 END,
  100 + n,
  NULL,
  '付款后使用买家填写的本人 Muse 邀请码自动补充 ' || n || 'B Token。请确认邀请码对应本人账户；实际到账以 Muse 页面为准。',
  '代充任务完成后，请登录 Muse 查看 Token 余额。邀请码仅用于本人账户，不要向他人提供账号密码。'
FROM generate_series(1, 30) AS n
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

INSERT INTO accounting_costs(plan, cost_cents)
SELECT 'muse-boost-' || n || 'b', CASE WHEN n = 30 THEN 765 ELSE n * 30 END
FROM generate_series(1, 30) AS n
ON CONFLICT (plan) DO UPDATE SET cost_cents = EXCLUDED.cost_cents;
