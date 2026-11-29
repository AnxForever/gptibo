-- ChatGPT Plus goes on sale as a ready-made account (成品号), delivered by mail.
--
-- `plus` stays as the retired own-account top-up line so historical orders keep
-- their recharge delivery. The new SKU is separate because the shop now ships
-- supplier account credentials rather than waiting for the buyer's own session;
-- reusing the old row would silently reinterpret in-flight and past orders.
--
-- Supply is the delivery supplier's live "ChatGPT Plus 1M Gpay" SKU at 3.90 USD
-- (~26.13 CNY at 6.7). Ceiling 4.20 USD lets a small restock bump through while
-- staying far under the 130 CNY sale price, so quote() keeps accepting it.
--
-- The upstream warranty is 12 hours; the storefront advertises 1 month, so the
-- shop itself absorbs replacements inside that window. Stock 2 is what the
-- funded wallet can settle today — raise it after a top-up.
INSERT INTO catalog_plans
  (id, product_id, name, price_cents, default_cost_cents, enabled, partner_enabled,
   renewal_only, supports_warranty, delivery_kind, supplier, supplier_product,
   supplier_ceiling_cents, sort_order, stock, purchase_note, delivery_instructions)
VALUES
  ('chatgpt-plus-1m', 'chatgpt', 'Plus · 1 个月', 13000, 2613, true, false,
   false, true, 'cdk', 'delivery_supplier', 'S_A056EE6D9F31821E',
   420, 94, 2,
   '付款后自动发货，交付内容为 ChatGPT Plus 成品账号资料（邮箱与密码，可能包含验证链接）。商品提供 1 个月质保：请收货后立即登录并修改密码；质保期内账号无法登录，请通过原订单申请售后。',
   '交付内容通常为邮箱、密码等账号资料；若包含网址，请从 https:// 开始整段复制。首次登录后立即修改密码，并妥善保管，不要转发给他人。1 个月质保期内如账号无法登录，请通过原订单联系支持处理。')
ON CONFLICT (id) DO UPDATE SET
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

-- Only the new ready-made SKU is on sale; the old tier rows remain for history.
UPDATE catalog_plans
SET enabled = false, version = version + 1, updated_at = now()
WHERE id IN ('plus', 'pro-5x', 'pro-20x', 'pro-25x') AND enabled;

-- Accounting reads cost overrides from this table; seed the new plan at the same
-- CNY cost as the catalogue row so profit reports are complete from day one.
INSERT INTO accounting_costs(plan, cost_cents)
VALUES ('chatgpt-plus-1m', 2613)
ON CONFLICT (plan) DO UPDATE SET cost_cents = EXCLUDED.cost_cents;
