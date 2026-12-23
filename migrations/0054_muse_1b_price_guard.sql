UPDATE catalog_plans
SET price_cents=50,
    enabled=1,
    purchase_note='Muse AI 1B Tokens，售价 ¥0.50。请使用干净美国 IP 登录；上游可能要求人工验证。本套餐不支持售后质保。',
    delivery_instructions='请完整保存账号资料，使用干净美国 IP 登录并核对 OTP。首次生成视频请使用简单英文提示词，例如 A running dog in a park。不要转发账号资料。',
    version=version+1,
    updated_at=unixepoch()*1000
WHERE id='muse-1b';

INSERT INTO accounting_costs(plan,cost_cents) VALUES ('muse-1b',30)
ON CONFLICT(plan) DO UPDATE SET cost_cents=excluded.cost_cents;

INSERT INTO partner_default_prices(plan,cost_cents) VALUES ('muse-1b',40)
ON CONFLICT(plan) DO UPDATE SET cost_cents=excluded.cost_cents;
UPDATE partner_default_price_settings SET version=version+1,updated_at=unixepoch()*1000 WHERE id=1;
