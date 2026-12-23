-- Deposit-first payments (INV-028): record why a treatment payment did not use the
-- customer's available deposit. Additive and re-runnable. Apply BEFORE deploying the API.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE dbo.payments
  ADD COLUMN IF NOT EXISTS deposit_skip_reason text,
  ADD COLUMN IF NOT EXISTS deposit_skip_note text,
  ADD COLUMN IF NOT EXISTS deposit_skip_by uuid;

COMMENT ON COLUMN dbo.payments.deposit_skip_reason IS
  'Why available deposit was not (fully) used: other_service, customer_request, refund_pending, other; not_given = client sent no reason. NULL = nothing skipped.';

COMMIT;
