INSERT INTO catalog_plans(id,product_id,name,price_cents,enabled,renewal_only,updated_at,partner_enabled,supports_warranty,delivery_kind,stock,purchase_note,delivery_instructions)
VALUES
  ('muse-boost-1b','muse','Muse AI · 1B Token 代充',50,1,0,0,0,0,'cdk',NULL,
   '付款后使用买家填写的本人 Muse 邀请码自动补充 1B Token。请确认邀请码对应本人账户；实际到账以 Muse 页面为准。',
   '代充任务完成后，请登录 Muse 查看 Token 余额。邀请码仅用于本人账户，不要向他人提供账号密码。'),
  ('muse-boost-5b','muse','Muse AI · 5B Token 代充',250,1,0,0,0,0,'cdk',NULL,
   '付款后使用买家填写的本人 Muse 邀请码自动补充 5B Token。请确认邀请码对应本人账户；实际到账以 Muse 页面为准。',
   '代充任务完成后，请登录 Muse 查看 Token 余额。邀请码仅用于本人账户，不要向他人提供账号密码。'),
  ('muse-boost-10b','muse','Muse AI · 10B Token 代充',500,1,0,0,0,0,'cdk',NULL,
   '付款后使用买家填写的本人 Muse 邀请码自动补充 10B Token。请确认邀请码对应本人账户；实际到账以 Muse 页面为准。',
   '代充任务完成后，请登录 Muse 查看 Token 余额。邀请码仅用于本人账户，不要向他人提供账号密码。'),
  ('muse-boost-30b','muse','Muse AI · 30B Token 代充',1500,1,0,0,0,0,'cdk',NULL,
   '付款后使用买家填写的本人 Muse 邀请码自动补充 30B Token。请确认邀请码对应本人账户；实际到账以 Muse 页面为准。',
   '代充任务完成后，请登录 Muse 查看 Token 余额。邀请码仅用于本人账户，不要向他人提供账号密码。')
ON CONFLICT(id) DO UPDATE SET
  product_id=excluded.product_id,name=excluded.name,price_cents=excluded.price_cents,
  enabled=excluded.enabled,partner_enabled=excluded.partner_enabled,
  supports_warranty=excluded.supports_warranty,delivery_kind=excluded.delivery_kind,
  stock=excluded.stock,purchase_note=excluded.purchase_note,
  delivery_instructions=excluded.delivery_instructions,
  version=catalog_plans.version+1,updated_at=excluded.updated_at;

INSERT INTO accounting_costs(plan,cost_cents) VALUES ('muse-boost-1b',30),('muse-boost-5b',147),('muse-boost-10b',294),('muse-boost-30b',764)
ON CONFLICT(plan) DO UPDATE SET cost_cents=excluded.cost_cents;
INSERT INTO partner_default_prices(plan,cost_cents) VALUES ('muse-boost-1b',30),('muse-boost-5b',147),('muse-boost-10b',294),('muse-boost-30b',764)
ON CONFLICT(plan) DO UPDATE SET cost_cents=excluded.cost_cents;
UPDATE partner_default_price_settings SET version=version+1,updated_at=unixepoch()*1000 WHERE id=1;
