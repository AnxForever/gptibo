-- Local, preloaded Adobe Creative Cloud account inventory. Credentials are
-- encrypted with AUTH_SECRET before reaching PostgreSQL; no plaintext seed data.
CREATE TABLE inventory_items (
    id text PRIMARY KEY,
    plan text NOT NULL REFERENCES catalog_plans(id),
    credential_ciphertext bytea NOT NULL,
    credential_fingerprint text NOT NULL UNIQUE,
    state text NOT NULL DEFAULT 'available'
        CHECK (state IN ('available','reserved','allocated','delivered','quarantined')),
    order_id text UNIQUE REFERENCES orders(id),
    cost_cents bigint NOT NULL DEFAULT 0 CHECK (cost_cents >= 0),
    created_at bigint NOT NULL,
    updated_at bigint NOT NULL,
    version integer NOT NULL DEFAULT 0 CHECK (version >= 0)
);
CREATE INDEX inventory_items_plan_state ON inventory_items(plan,state,created_at,id);
CREATE INDEX inventory_items_order ON inventory_items(order_id) WHERE order_id IS NOT NULL;

ALTER TABLE catalog_plans DROP CONSTRAINT catalog_plans_supplier_check;
ALTER TABLE catalog_plans ADD CONSTRAINT catalog_plans_supplier_check
    CHECK (supplier IN ('','delivery_supplier','canboso','gmail','inventory'));

-- Deliberately disabled until an administrator imports credentials and enables
-- checkout. Anonymous copy: no supplier identity or production endpoint.
INSERT INTO catalog_plans
  (id,product_id,name,price_cents,default_cost_cents,enabled,partner_enabled,
   renewal_only,supports_warranty,delivery_kind,supplier,supplier_product,
   supplier_ceiling_cents,sort_order,stock,purchase_note,delivery_instructions)
VALUES
  ('adobe-creative-cloud-1m','adobe','Adobe Creative Cloud · 1 个月',10000,10000,false,false,
   false,false,'cdk','inventory','',NULL,95,0,
   '付款后自动发货，交付内容为 Adobe Creative Cloud 全家桶成品账号资料，使用期限 1 个月。不提供质保，请付款前确认需要该服务；收到后请立即登录并妥善保管账号资料。',
   '账号资料可能包含多行内容，请完整复制交付邮件中的全部内容。登录后请及时修改可自行修改的密码，不要将账号转发给他人。')
ON CONFLICT (id) DO UPDATE SET
  product_id = EXCLUDED.product_id,
  name = EXCLUDED.name,
  price_cents = EXCLUDED.price_cents,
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
