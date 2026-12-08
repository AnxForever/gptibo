-- Move the ready-made ChatGPT Plus SKU to Canboso key4's in-stock Apple Pay
-- account. The previous VIP GPay SKU (6b03506150b74633a5a142cf, 5.34 USD) is
-- sold out, while NyStore's old SKU has risen to 6.68 USD and its wallet cannot
-- cover a purchase.
--
-- key4 product 6b12e18ba66bb00aee45a665 is 8.42 USD (~56.41 CNY at 6.7), has
-- stock, and carries a 1-month account warranty. Codex, 9Router and third-party
-- tooling are excluded by the upstream warranty, so the storefront copy must
-- say so explicitly. Ceiling 900 cents allows a small price movement while
-- remaining far below the 130 CNY sale price.
UPDATE catalog_plans
SET supplier = 'canboso',
    supplier_account = 'key4',
    supplier_product = '6b12e18ba66bb00aee45a665',
    supplier_ceiling_cents = 900,
    default_cost_cents = 5641,
    delivery_kind = 'cdk',
    enabled = true,
    stock = 1,
    purchase_note = '本商品为 ChatGPT Plus 1 个月成品账号，付款后自动发货，交付邮箱、密码与 2FA 密钥。
账号在交付前已逐项检查，收到后直接登录即可，不需要修改密码或 2FA。
质保期 1 个月：非客户操作导致的账号无法登录，可在原订单申请售后。
使用 Codex 需自备可接收验证码的手机号；Codex、9Router 及其他第三方工具导致的问题不在上游质保范围。',
    delivery_instructions = '1. 打开 https://chatgpt.com，选择「使用邮箱登录」，输入交付的邮箱与密码。
2. 出现验证码时，打开 https://2fa.page，粘贴交付的 2FA 密钥生成 6 位验证码；验证码 30 秒刷新，过期后重新生成。
3. 收到后请尽快登录并核对 Plus 会员状态；直接使用即可，不需要修改密码或 2FA。
4. 使用 Codex 需自备可接收验证码的手机号；Codex、9Router 及其他第三方工具导致的问题不在质保范围。
5. 账号异常请保留订单号，通过原订单联系支持。质保 1 个月，客户操作导致的故障不在质保范围。',
    version = version + 1,
    updated_at = now()
WHERE id = 'chatgpt-plus-1m';

-- Keep profit reports on the real purchase price. This value is administrative
-- only and is not exposed as customer pricing.
INSERT INTO accounting_costs(plan, cost_cents)
VALUES ('chatgpt-plus-1m', 5641)
ON CONFLICT (plan) DO UPDATE SET cost_cents = EXCLUDED.cost_cents;
