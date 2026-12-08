-- Gateway B has no refund-query or idempotency API. Persist the one and only
-- submission before calling it so a timeout can never trigger a second refund.
CREATE TABLE payment_refund_attempts (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES payments(order_id),
  amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
  state TEXT NOT NULL DEFAULT 'prepared' CHECK(state IN ('prepared','submitted','confirmed')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX payment_refund_attempts_order ON payment_refund_attempts(order_id,state);
