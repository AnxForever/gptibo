CREATE TABLE muse_invite_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL DEFAULT 'available' CHECK (state IN ('available','assigned','redeemed','rewarded','rejected')),
  order_id TEXT REFERENCES orders(id),
  invitee_email TEXT,
  reward_tokens INTEGER NOT NULL DEFAULT 0 CHECK (reward_tokens >= 0),
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX muse_invite_codes_state_idx ON muse_invite_codes(state, updated_at DESC);
CREATE INDEX muse_invite_codes_order_idx ON muse_invite_codes(order_id);
