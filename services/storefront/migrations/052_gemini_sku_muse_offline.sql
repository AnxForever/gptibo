-- Swap Gemini's upstream SKU and take Muse offline.
--
-- NyStore delisted both SKUs these plans pointed at. A /quote against each one
-- now answers SERVICE_NOT_FOUND, so checkout was failing with a 409 while the
-- storefront still advertised "剩余 3 件" / "剩余 4 件":
--
--   gemini-plus-6m -> S_A74FEDC6ACCA8F00   (delisted)
--   muse-account   -> S_E0D9F5D6FD463074   (delisted)
--
-- Gemini's replacement is S_0B2D3D07E6C2FB01 at 0.73 USD (129 in stock). The
-- old 55-cent ceiling would classify every quote as ErrPriceChanged, so the
-- ceiling moves to 90 cents and the recorded cost follows the new price
-- (0.73 USD x 6.7 = 4.89 CNY).
--
-- Muse's replacement, S_0400E5765866BD7F, is sold out (QUOTE_UNAVAILABLE), so
-- the plan goes offline rather than promising an account nobody can buy.
-- Re-enable it only after the supplier lists a buyable SKU.

UPDATE catalog_plans
SET supplier_product = 'S_0B2D3D07E6C2FB01',
    supplier_ceiling_cents = 90,
    default_cost_cents = 489,
    version = version + 1,
    updated_at = now()
WHERE id = 'gemini-plus-6m';

UPDATE catalog_plans
SET enabled = false,
    version = version + 1,
    updated_at = now()
WHERE id = 'muse-account';

-- Accounting reads cost overrides from this table; keep the profit report in
-- step with the new supplier price.
INSERT INTO accounting_costs(plan, cost_cents)
VALUES ('gemini-plus-6m', 489)
ON CONFLICT (plan) DO UPDATE SET cost_cents = EXCLUDED.cost_cents;
