-- Muse Token top-up plans. The deployment maps BOOST_<quantity>B to the
-- Pakai boost API through MUSE_SUPPLIER_PRODUCTS; no real origin or key is stored.
INSERT INTO catalog_plans
  (id,product_id,name,price_cents,default_cost_cents,enabled,partner_enabled,
   renewal_only,supports_warranty,delivery_kind,supplier,supplier_product,
   supplier_ceiling_cents,sort_order,stock,purchase_note,delivery_instructions)
VALUES
  ('muse-boost-1b','muse','Muse AI · 1B Token 代充',50,30,true,false,
   false,false,'cdk','muse_supplier','BOOST_1B',1500,101,NULL,
   '付款后使用买家填写的本人 Muse 邀请码自动补充 1B Token。请确认邀请码对应本人账户；实际到账以 Muse 页面为准。',
   '代充任务完成后，请登录 Muse 查看 Token 余额。邀请码仅用于本人账户，不要向他人提供账号密码。'),
  ('muse-boost-5b','muse','Muse AI · 5B Token 代充',250,147,true,false,
   false,false,'cdk','muse_supplier','BOOST_5B',7500,102,NULL,
   '付款后使用买家填写的本人 Muse 邀请码自动补充 5B Token。请确认邀请码对应本人账户；实际到账以 Muse 页面为准。',
   '代充任务完成后，请登录 Muse 查看 Token 余额。邀请码仅用于本人账户，不要向他人提供账号密码。'),
  ('muse-boost-10b','muse','Muse AI · 10B Token 代充',500,294,true,false,
   false,false,'cdk','muse_supplier','BOOST_10B',15000,103,NULL,
   '付款后使用买家填写的本人 Muse 邀请码自动补充 10B Token。请确认邀请码对应本人账户；实际到账以 Muse 页面为准。',
   '代充任务完成后，请登录 Muse 查看 Token 余额。邀请码仅用于本人账户，不要向他人提供账号密码。'),
  ('muse-boost-30b','muse','Muse AI · 30B Token 代充',1500,764,true,false,
   false,false,'cdk','muse_supplier','BOOST_30B',40000,104,NULL,
   '付款后使用买家填写的本人 Muse 邀请码自动补充 30B Token。请确认邀请码对应本人账户；实际到账以 Muse 页面为准。',
   '代充任务完成后，请登录 Muse 查看 Token 余额。邀请码仅用于本人账户，不要向他人提供账号密码。')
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

INSERT INTO accounting_costs(plan,cost_cents) VALUES
  ('muse-boost-1b',30),('muse-boost-5b',147),('muse-boost-10b',294),('muse-boost-30b',764)
ON CONFLICT (plan) DO UPDATE SET cost_cents=EXCLUDED.cost_cents;

INSERT INTO partner_default_prices(plan,cost_cents) VALUES
  ('muse-boost-1b',30),('muse-boost-5b',147),('muse-boost-10b',294),('muse-boost-30b',764)
ON CONFLICT (plan) DO UPDATE SET cost_cents=EXCLUDED.cost_cents;
