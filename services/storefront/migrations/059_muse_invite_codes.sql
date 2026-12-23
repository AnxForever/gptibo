CREATE TABLE muse_invite_codes (
  id bigserial PRIMARY KEY,
  code text NOT NULL UNIQUE,
  state text NOT NULL DEFAULT 'available' CHECK (state IN ('available','assigned','redeemed','rewarded','rejected')),
  order_id text REFERENCES orders(id),
  invitee_email text,
  reward_tokens bigint NOT NULL DEFAULT 0 CHECK (reward_tokens >= 0),
  note text NOT NULL DEFAULT '',
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);

CREATE INDEX muse_invite_codes_state_idx ON muse_invite_codes(state, updated_at DESC);
CREATE INDEX muse_invite_codes_order_idx ON muse_invite_codes(order_id);
