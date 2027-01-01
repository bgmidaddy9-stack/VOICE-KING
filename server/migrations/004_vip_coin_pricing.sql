ALTER TABLE public.membership_plans
  ADD COLUMN IF NOT EXISTS coin_price bigint NOT NULL DEFAULT 0
  CHECK (coin_price >= 0);
