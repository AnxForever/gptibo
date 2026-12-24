-- Muse Token boost: one plan per whole quantity 1..30B. Price is CNY 0.50/B.
WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x < 30)
INSERT INTO catalog_plans(id,product_id,name,price_cents,enabled,renewal_only,updated_at,partner_enabled,supports_warranty,delivery_kind,stock,purchase_note,delivery_instructions)
SELECT
  'muse-boost-' || x || 'b',
  'muse',
  'Muse AI · ' || x || 'B Token 代充',
  x * 50,
  1,
  0,
  0,
  0,
  0,
  'cdk',
  NULL,
  '付款后使用买家填写的本人 Muse 邀请码自动补充 ' || x || 'B Token。请确认邀请码对应本人账户；实际到账以 Muse 页面为准。',
  '代充任务完成后，请登录 Muse 查看 Token 余额。邀请码仅用于本人账户，不要向他人提供账号密码。'
FROM n WHERE 1
ON CONFLICT(id) DO UPDATE SET
  product_id=excluded.product_id,
  name=excluded.name,
  price_cents=excluded.price_cents,
  enabled=excluded.enabled,
  partner_enabled=excluded.partner_enabled,
  supports_warranty=excluded.supports_warranty,
  delivery_kind=excluded.delivery_kind,
  stock=excluded.stock,
  purchase_note=excluded.purchase_note,
  delivery_instructions=excluded.delivery_instructions,
  version=catalog_plans.version+1,
  updated_at=excluded.updated_at;

WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x < 30)
INSERT INTO accounting_costs(plan,cost_cents)
SELECT 'muse-boost-' || x || 'b', CASE WHEN x = 30 THEN 765 ELSE x * 30 END
FROM n WHERE 1
ON CONFLICT(plan) DO UPDATE SET cost_cents=excluded.cost_cents;

WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x < 30)
INSERT INTO partner_default_prices(plan,cost_cents)
SELECT 'muse-boost-' || x || 'b', CASE WHEN x = 30 THEN 765 ELSE x * 30 END
FROM n WHERE 1
ON CONFLICT(plan) DO UPDATE SET cost_cents=excluded.cost_cents;
UPDATE partner_default_price_settings SET version=version+1,updated_at=unixepoch()*1000 WHERE id=1;
