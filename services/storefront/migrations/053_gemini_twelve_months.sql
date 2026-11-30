-- Gemini's replacement SKU is a 12-month product, so stop advertising 6 months.
--
-- The plan id stays `gemini-plus-6m`: orders, accounting rows and the email
-- template map all key off it, and renaming it would orphan history. Only the
-- buyer-facing name changes, matching shared/email-products.ts and the
-- storefront product copy.

UPDATE catalog_plans
SET name = 'Gemini Plus · 12 个月',
    version = version + 1,
    updated_at = now()
WHERE id = 'gemini-plus-6m';
