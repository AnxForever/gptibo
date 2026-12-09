-- Local inventory is deliberately independent of supplier integrations. Only
-- AES-GCM ciphertext and a keyed fingerprint reach D1; never seed credentials.
CREATE TABLE inventory_items (
  id TEXT PRIMARY KEY,
  plan TEXT NOT NULL REFERENCES catalog_plans(id),
  credential_ciphertext BLOB NOT NULL,
  credential_fingerprint TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL DEFAULT 'available'
    CHECK(state IN ('available','reserved','allocated','delivered','quarantined')),
  order_id TEXT UNIQUE REFERENCES orders(id),
  cost_cents INTEGER NOT NULL DEFAULT 0 CHECK(cost_cents>=0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 0 CHECK(version>=0)
);
CREATE INDEX inventory_items_plan_state ON inventory_items(plan,state,created_at,id);
CREATE INDEX inventory_items_order ON inventory_items(order_id) WHERE order_id IS NOT NULL;

-- D1 previously exposed neither field. Keep them aligned with the primary
-- backend while leaving all existing plans' delivery copy unchanged.
ALTER TABLE catalog_plans ADD COLUMN supports_warranty INTEGER NOT NULL DEFAULT 1 CHECK(supports_warranty IN (0,1));
ALTER TABLE catalog_plans ADD COLUMN delivery_kind TEXT NOT NULL DEFAULT '' CHECK(delivery_kind IN ('','cdk','link','account'));

-- Disabled until an administrator imports credentials and explicitly enables
-- checkout. Copy is anonymous and does not promise a warranty.
INSERT INTO catalog_plans(id,product_id,name,price_cents,enabled,renewal_only,updated_at,partner_enabled,supports_warranty,delivery_kind,stock,purchase_note,delivery_instructions)
VALUES ('adobe-creative-cloud-1m','adobe','Adobe Creative Cloud · 1 个月',10000,0,0,0,0,0,'cdk',0,
'付款后自动发货，交付内容为 Adobe Creative Cloud 全家桶成品账号资料，使用期限 1 个月。不提供质保，请付款前确认需要该服务；收到后请立即登录并妥善保管账号资料。',
'账号资料可能包含多行内容，请完整复制交付邮件中的全部内容。登录后请及时修改可自行修改的密码，不要将账号转发给他人。')
ON CONFLICT(id) DO UPDATE SET
  product_id=excluded.product_id,name=excluded.name,price_cents=excluded.price_cents,
  enabled=excluded.enabled,partner_enabled=excluded.partner_enabled,
  supports_warranty=excluded.supports_warranty,delivery_kind=excluded.delivery_kind,
  stock=excluded.stock,purchase_note=excluded.purchase_note,
  delivery_instructions=excluded.delivery_instructions,
  version=catalog_plans.version+1,updated_at=excluded.updated_at;
