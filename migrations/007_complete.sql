-- v7: what sections 8-23 of the master document need beyond v6. Only adds, so v6 data is kept.

ALTER TABLE users ADD COLUMN language text NOT NULL DEFAULT 'en' CHECK (language IN ('en','hi','mr')),
  ADD COLUMN floor text, ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
DO $$ BEGIN -- codes and emails must not differ only by letter case (skipped if old data already clashes)
  IF NOT EXISTS (SELECT 1 FROM users WHERE emp_code IS NOT NULL GROUP BY lower(emp_code) HAVING count(*) > 1) THEN
    CREATE UNIQUE INDEX one_emp_code ON users (lower(emp_code)); END IF;
  IF NOT EXISTS (SELECT 1 FROM users WHERE email IS NOT NULL GROUP BY lower(email) HAVING count(*) > 1) THEN
    CREATE UNIQUE INDEX one_email ON users (lower(email)); END IF;
END $$;
ALTER TABLE sessions ADD COLUMN method text NOT NULL DEFAULT 'PASSWORD';
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE helpers (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id bigint NOT NULL REFERENCES users,
  name text NOT NULL, helper_user_id bigint REFERENCES users, active boolean NOT NULL DEFAULT true);
CREATE TABLE cafe_cards (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id bigint NOT NULL REFERENCES users,
  token_hash text NOT NULL UNIQUE, issued_at timestamptz NOT NULL DEFAULT now(), issued_by bigint NOT NULL REFERENCES users,
  revoked_at timestamptz);
CREATE UNIQUE INDEX one_live_card ON cafe_cards (user_id) WHERE revoked_at IS NULL;
CREATE TABLE releases (period text PRIMARY KEY, mode text NOT NULL CHECK (mode IN ('AUTO','MANUAL')),
  released_at timestamptz NOT NULL DEFAULT now(), released_by bigint REFERENCES users);
CREATE TABLE month_closures (period text PRIMARY KEY, closed_at timestamptz NOT NULL, closed_by bigint NOT NULL REFERENCES users,
  locked_at timestamptz, locked_by bigint REFERENCES users);

-- golden rule 8: at most one allocation per wallet, enforced by the database
CREATE UNIQUE INDEX one_allocation ON ledger (wallet_id) WHERE entry_type = 'ALLOCATION';
CREATE INDEX ledger_wallet ON ledger (wallet_id);
CREATE INDEX ledger_order ON ledger (order_id);

ALTER TABLE contracts ADD CONSTRAINT contract_dates CHECK (ends_at > starts_at),
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(), ADD COLUMN closed_at timestamptz;
ALTER TABLE qr_codes ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE items ADD COLUMN pending_price_paise int CHECK (pending_price_paise > 0),
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
-- approved items: name and category are frozen, and approval can never go back to PENDING (D7)
CREATE FUNCTION item_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'approved items are fixed; retire and create a new one'; END $$;
CREATE TRIGGER item_name_fixed BEFORE UPDATE OF name ON items FOR EACH ROW
  WHEN (OLD.approval <> 'PENDING' AND OLD.name <> NEW.name) EXECUTE FUNCTION item_frozen();
CREATE TRIGGER item_no_reopen BEFORE UPDATE OF approval ON items FOR EACH ROW
  WHEN (OLD.approval <> 'PENDING' AND NEW.approval = 'PENDING') EXECUTE FUNCTION item_frozen();

ALTER TABLE menu_entries ADD COLUMN meal_slot text NOT NULL DEFAULT 'ALL_DAY'
  CHECK (meal_slot IN ('BREAKFAST','LUNCH','SNACKS','ALL_DAY')), ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE menu_entries DROP CONSTRAINT menu_entries_pkey, ADD PRIMARY KEY (item_id, menu_date, meal_slot);

ALTER TABLE orders
  ADD COLUMN channel text NOT NULL DEFAULT 'COUNTER' CHECK (channel IN ('COUNTER','CABIN','PICKUP','VERBAL')),
  ADD COLUMN method text NOT NULL DEFAULT 'PHONE' CHECK (method IN ('PHONE','CARD','CATERER')),
  ADD COLUMN cabin text, ADD COLUMN floor text, ADD COLUMN pickup_code text, ADD COLUMN pickup_fails int NOT NULL DEFAULT 0,
  ADD COLUMN helper_name text, ADD COLUMN note text, ADD COLUMN paid_at timestamptz, ADD COLUMN delivered_at timestamptz,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
UPDATE orders SET paid_at = created_at;
ALTER TABLE orders ADD CONSTRAINT order_status CHECK (status IN ('PAID','PLACED','ACCEPTED','READY','DELIVERED',
  'UNDER_REVIEW','PENDING','CHANGE_PROPOSED','REJECT_PROPOSED','DISPUTED','APPROVED','AUTO_APPROVED','CANCELLED','REJECTED','REFUNDED'));
CREATE INDEX orders_user_time ON orders (user_id, created_at);
CREATE INDEX orders_contract_time ON orders (contract_id, created_at);
CREATE INDEX orders_open ON orders (status) WHERE status IN ('PLACED','ACCEPTED','READY','UNDER_REVIEW','PENDING','CHANGE_PROPOSED','REJECT_PROPOSED','DISPUTED');
ALTER TABLE order_items ADD COLUMN proposed_qty int CHECK (proposed_qty >= 0), ADD COLUMN meal_slot text;
CREATE INDEX order_items_order ON order_items (order_id);

CREATE TABLE holds (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, order_id bigint NOT NULL REFERENCES orders,
  wallet_id bigint NOT NULL REFERENCES wallets, amount_paise int NOT NULL CHECK (amount_paise > 0), released_at timestamptz,
  UNIQUE (order_id, wallet_id));
CREATE TABLE order_flags (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, order_id bigint NOT NULL REFERENCES orders,
  measure text NOT NULL, value int NOT NULL, reviewed_by bigint REFERENCES users, reviewed_at timestamptz, note text);
ALTER TABLE payment_attempts ADD COLUMN detail jsonb, ADD COLUMN created_by bigint REFERENCES users;
CREATE INDEX payment_attempts_time ON payment_attempts (created_at);
CREATE TABLE disputes (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, order_id bigint NOT NULL REFERENCES orders,
  raised_by bigint NOT NULL REFERENCES users, reason text NOT NULL, status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','DECIDED')),
  decision text, decided_by bigint REFERENCES users, decided_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX one_open_dispute ON disputes (order_id) WHERE status = 'OPEN';

CREATE TABLE jobs (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, job_type text NOT NULL, ref_key text NOT NULL,
  due_at timestamptz NOT NULL, done_at timestamptz, attempts int NOT NULL DEFAULT 0, last_error text, UNIQUE (job_type, ref_key));
CREATE INDEX jobs_due ON jobs (due_at) WHERE done_at IS NULL;
CREATE TABLE notifications (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id bigint REFERENCES users, to_email text,
  order_id bigint REFERENCES orders, channel text NOT NULL CHECK (channel IN ('APP','PUSH','EMAIL')),
  subject text NOT NULL, message text NOT NULL, link text, send_after timestamptz NOT NULL DEFAULT now(), sent_at timestamptz,
  read_at timestamptz, attempts int NOT NULL DEFAULT 0, last_error text, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX notifications_user ON notifications (user_id, id DESC) WHERE channel = 'APP';
CREATE INDEX notifications_outbox ON notifications (send_after) WHERE sent_at IS NULL AND channel <> 'APP';
CREATE TABLE push_subscriptions (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id bigint NOT NULL REFERENCES users,
  endpoint text NOT NULL UNIQUE, subscription jsonb NOT NULL);
CREATE TABLE settings (key text NOT NULL, value jsonb NOT NULL, effective_from timestamptz NOT NULL DEFAULT now(),
  changed_by bigint REFERENCES users, PRIMARY KEY (key, effective_from));
CREATE TABLE holidays (day date PRIMARY KEY, name text NOT NULL);

ALTER TABLE risk_rules ADD CHECK (measure IN ('BEV_ORDER','BEV_30MIN','BEV_DAY','BEV_CUPS')),
  ADD CHECK (channel IN ('ANY','COUNTER','CABIN','PICKUP','VERBAL')), ADD CHECK (action IN ('FLAG','REVIEW','BLOCK')), ADD CHECK (at_least > 0);
-- section 10: a meeting order placed in advance to a cabin goes to HR instead of being blocked
INSERT INTO risk_rules (measure, channel, at_least, action)
  SELECT m, 'CABIN', 10000, 'REVIEW' FROM unnest(ARRAY['BEV_ORDER','BEV_30MIN']) AS m
  WHERE NOT EXISTS (SELECT 1 FROM risk_rules r WHERE r.measure = m AND r.channel = 'CABIN');
CREATE INDEX audit_time ON audit_log (created_at);

GRANT SELECT ON schema_migrations TO cafe_app;
GRANT SELECT, INSERT, UPDATE ON helpers, cafe_cards, releases, month_closures, holds, order_flags, disputes, jobs,
  notifications, push_subscriptions, settings, holidays, risk_rules, order_items, payment_attempts, menu_entries TO cafe_app;
GRANT DELETE ON helpers, push_subscriptions, holidays, notifications TO cafe_app;
