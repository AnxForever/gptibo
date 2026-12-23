-- Muse 1B is a loss-leader. Keep a hard supplier ceiling and wholesale price
-- below the CNY 0.50 retail price; runtime quote checks enforce a 10c margin.
UPDATE catalog_plans
SET price_cents=50,
    default_cost_cents=30,
    enabled=true,
    supplier='muse_supplier',
    supplier_product='muse-1b',
    supplier_ceiling_cents=1500,
    purchase_note='Muse AI 1B Tokens，售价 ¥0.50。请使用干净美国 IP 登录；上游可能要求人工验证。本套餐不支持售后质保。',
    delivery_instructions='请完整保存账号资料，使用干净美国 IP 登录并核对 OTP。首次生成视频请使用简单英文提示词，例如 A running dog in a park。不要转发账号资料。',
    version=version+1,
    updated_at=now()
WHERE id='muse-1b';

INSERT INTO accounting_costs(plan,cost_cents) VALUES ('muse-1b',30)
ON CONFLICT(plan) DO UPDATE SET cost_cents=EXCLUDED.cost_cents;

INSERT INTO partner_default_prices(plan,cost_cents) VALUES ('muse-1b',40)
ON CONFLICT(plan) DO UPDATE SET cost_cents=EXCLUDED.cost_cents;
UPDATE partner_default_price_settings SET version=version+1,updated_at=unixepoch()*1000 WHERE id=1;
