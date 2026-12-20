-- Standalone rollout. Run once with the application database owner on the
-- intended branch. Install *before* deploying the server change. Older builds
-- cannot insert new app users once the guard is in place.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
CREATE SCHEMA cairn_signup;
REVOKE ALL ON SCHEMA cairn_signup FROM PUBLIC;
-- Remember even a duplicate submission which did not create an approval.
-- A late retry of that request must not recreate a cancelled invitation.
CREATE TABLE cairn_signup.requests (id uuid PRIMARY KEY);
REVOKE ALL ON cairn_signup.requests FROM PUBLIC;
ALTER TABLE cairn_signup.requests ENABLE ROW LEVEL SECURITY;
CREATE TABLE cairn_signup.approvals (
  id uuid PRIMARY KEY,
  operator_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('email', 'naver', 'neon_auth')),
  binding text NOT NULL CHECK (binding ~ '^[0-9a-f]{64}$'),
  hint text,
  approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  cancelled_at timestamptz,
  used_at timestamptz,
  member_id uuid,
  used_xid xid8,
  CHECK (expires_at > approved_at),
  CHECK (cancelled_at IS NULL OR used_at IS NULL),
  CHECK ((member_id IS NULL) = (used_at IS NULL) AND (used_xid IS NULL) = (used_at IS NULL))
);
REVOKE ALL ON cairn_signup.approvals FROM PUBLIC;
ALTER TABLE cairn_signup.approvals ENABLE ROW LEVEL SECURITY;
CREATE UNIQUE INDEX pending_signup ON cairn_signup.approvals(operator_id,binding)
  WHERE used_at IS NULL AND cancelled_at IS NULL;
CREATE UNIQUE INDEX one_approval_per_member ON cairn_signup.approvals(member_id);

-- Old server actions and old builds must not reopen registration. The
-- admission and app user insert must belong to the same transaction.
CREATE FUNCTION cairn_signup.require_approval() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM 'user' OR NOT EXISTS (
    SELECT FROM cairn_signup.approvals
    WHERE member_id = NEW.id AND used_xid = pg_current_xact_id()
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'signup_unavailable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER require_signup_approval BEFORE INSERT ON public.app_users
  FOR EACH ROW EXECUTE FUNCTION cairn_signup.require_approval();
-- A legacy bootstrap code can otherwise activate a provisioning account,
-- even when served by a previous deployment. Private migration stays closed.
CREATE TRIGGER require_signup_activation BEFORE UPDATE OF status ON public.app_users
  FOR EACH ROW WHEN (OLD.status='provisioning' AND NEW.status='active')
  EXECUTE FUNCTION cairn_signup.require_approval();

-- A trigger that suppresses a row is still a failed signup. Roll back the
-- approval as well as the member, even when INSERT did not raise an error.
CREATE FUNCTION cairn_signup.require_member() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM public.app_users u JOIN public.auth_identities i ON i.app_user_id=u.id
    WHERE u.id=NEW.member_id AND u.status='active' AND i.status='active'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'signup_incomplete';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER check_approval_consumed AFTER UPDATE ON cairn_signup.approvals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.member_id IS NOT NULL AND OLD.member_id IS NULL)
  EXECUTE FUNCTION cairn_signup.require_member();

-- If a second invitation was mistakenly issued while already a member,
-- do not let it survive account closure. The normal closure removes the
-- identity before deleting the provider record. No FK can block closure.
CREATE FUNCTION cairn_signup.expire_on_closure() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE email_key text;
BEGIN
  IF OLD.provider = 'neon_auth' AND to_regclass('neon_auth."user"') IS NOT NULL THEN
    SELECT encode(sha256(convert_to('email:' || lower(trim(email)), 'UTF8')), 'hex')
      INTO email_key FROM neon_auth."user" WHERE id::text = OLD.provider_subject AND "emailVerified";
  END IF;
  UPDATE cairn_signup.approvals SET cancelled_at = clock_timestamp(), hint = NULL
    WHERE used_at IS NULL AND cancelled_at IS NULL
    AND binding IN (email_key, encode(sha256(convert_to(OLD.provider || ':' || OLD.provider_subject, 'UTF8')), 'hex'));
  RETURN OLD;
END $$;
CREATE TRIGGER expire_signup_on_closure BEFORE DELETE ON public.auth_identities
  FOR EACH ROW EXECUTE FUNCTION cairn_signup.expire_on_closure();
COMMIT;
