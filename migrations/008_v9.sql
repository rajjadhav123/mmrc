-- v9 (HR approved): one wallet covers the other; what tokens cannot cover the employee pays the caterer.
-- Only adds, so v8 data is kept.

-- "due" is the employee's own share of an order. It never touches the wallets or the ledger.
ALTER TABLE orders
  ADD COLUMN due_paise int NOT NULL DEFAULT 0 CHECK (due_paise >= 0),
  ADD COLUMN due_bev_paise int NOT NULL DEFAULT 0 CHECK (due_bev_paise >= 0), -- tea/coffee part: limits count tokens only
  ADD COLUMN due_paid_paise int NOT NULL DEFAULT 0 CHECK (due_paid_paise >= 0), -- what the caterer confirmed receiving
  ADD COLUMN due_claim_paise int CHECK (due_claim_paise > 0), -- "I have paid", waiting for the caterer
  ADD COLUMN due_claim_ref text,
  ADD COLUMN due_claim_at timestamptz,
  ADD COLUMN due_method text CHECK (due_method IN ('UPI','CASH')),
  ADD COLUMN due_paid_at timestamptz;
CREATE INDEX orders_due ON orders (user_id) WHERE due_paise > 0 OR due_paid_paise > 0;

ALTER TABLE orders DROP CONSTRAINT order_status;
ALTER TABLE orders ADD CONSTRAINT order_status CHECK (status IN ('PAID','PLACED','ACCEPTED','READY','OUT_FOR_DELIVERY','DELIVERED',
  'UNDER_REVIEW','PENDING','CHANGE_PROPOSED','REJECT_PROPOSED','DISPUTED','APPROVED','AUTO_APPROVED','CANCELLED','REJECTED','REFUNDED'));

-- the caterer's own GPay / PhonePe QR; employees see it only after HR approves it
CREATE TABLE payment_qrs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, vendor_id bigint NOT NULL REFERENCES vendors,
  upi_id text NOT NULL, payee_name text NOT NULL, image text NOT NULL,
  read_from_qr boolean NOT NULL, -- false: the server could not read the picture, so HR must check the typed UPI ID
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REPLACED','REJECTED')),
  uploaded_by bigint NOT NULL REFERENCES users, decided_by bigint REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz
);
CREATE UNIQUE INDEX one_qr_per_state ON payment_qrs (vendor_id, status) WHERE status IN ('PENDING','APPROVED');
GRANT SELECT, INSERT, UPDATE ON payment_qrs TO cafe_app;

-- a card made from a seed (plus the server secret) can be shown to its owner again
ALTER TABLE cafe_cards ADD COLUMN seed text;
