ALTER TABLE public.accounts
  ADD COLUMN contribution_buy_holds jsonb NOT NULL DEFAULT '{}'::jsonb
  CONSTRAINT accounts_contribution_buy_holds_object CHECK (jsonb_typeof(contribution_buy_holds) = 'object');
