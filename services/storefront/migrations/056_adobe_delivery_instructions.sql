-- Adobe delivery copy is part of the fulfilled email, not just the product page.
UPDATE catalog_plans
SET delivery_instructions = $instructions$Adobe Creative Cloud 全家桶使用说明：
1. 请先完整复制并保存本邮件中的账号资料，不要按竖线拆开，也不要转发给他人。
2. 打开 Adobe 官网或 Adobe Creative Cloud 桌面应用，使用资料中的邮箱和密码登录。
3. 如登录时额外要求验证，请使用资料中配套的验证信息；长串与 UUID 请一并保留，不要随意丢弃。
4. 登录后请核对 Creative Cloud 全家桶会员状态，再安装或使用所需软件。
5. 首次登录后请及时修改可自行修改的密码，并妥善保存原交付资料。
6. 本商品不支持售后质保，请在购买前确认所需应用、适用地区与账号使用限制。$instructions$,
    version = version + 1,
    updated_at = now()
WHERE id = 'adobe-creative-cloud-1m';
