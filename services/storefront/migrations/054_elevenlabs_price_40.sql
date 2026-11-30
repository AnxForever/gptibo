-- ElevenLabs Creator drops from 59 to 40 CNY.
--
-- Supply is unchanged: the delivery supplier's Creator 3M SKU costs 4.50 USD
-- (30.15 CNY at 6.7), so the new price still clears the recorded cost and
-- leaves roughly 9.85 CNY per unit.

UPDATE catalog_plans
SET price_cents = 4000,
    version = version + 1,
    updated_at = now()
WHERE id = 'elevenlabs-creator-3m';
