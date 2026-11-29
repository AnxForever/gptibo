-- Mirrors the Go backend: ChatGPT Plus 1 个月 is sold as a ready-made account
-- from the delivery supplier. The old `plus` recharge row stays for historical
-- orders and is not shown on the product page.
INSERT INTO catalog_plans(id,product_id,name,price_cents,enabled,renewal_only,updated_at,partner_enabled,purchase_note,delivery_instructions,stock)
VALUES ('chatgpt-plus-1m','chatgpt','Plus · 1 个月',13000,1,0,0,0,
'付款后自动发货，交付内容为 ChatGPT Plus 成品账号资料（邮箱与密码，可能包含验证链接）。商品提供 1 个月质保：请收货后立即登录并修改密码；质保期内账号无法登录，请通过原订单申请售后。',
'交付内容通常为邮箱、密码等账号资料；若包含网址，请从 https:// 开始整段复制。首次登录后立即修改密码，并妥善保管，不要转发给他人。1 个月质保期内如账号无法登录，请通过原订单联系支持处理。',2);
-- The old `plus` row stays enabled in D1: the worker only sells it when the
-- recharge channel is configured, and its fixtures still exercise that path.
INSERT INTO accounting_costs(plan,cost_cents) VALUES ('chatgpt-plus-1m',2613)
ON CONFLICT(plan) DO UPDATE SET cost_cents=excluded.cost_cents;
INSERT INTO partner_default_prices(plan,cost_cents) VALUES ('chatgpt-plus-1m',2613)
ON CONFLICT(plan) DO UPDATE SET cost_cents=excluded.cost_cents;
UPDATE partner_default_price_settings SET version=version+1, updated_at=unixepoch()*1000 WHERE id=1;
