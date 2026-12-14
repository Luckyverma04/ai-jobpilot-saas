-- Keep direct account audit writes append-only. Preserve cascading account erasure.
CREATE FUNCTION guard_admin_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Administrative billing events cannot be modified';
END;
$$;
CREATE TRIGGER immutable_admin_event
BEFORE UPDATE OR DELETE ON "BillingEvent"
FOR EACH ROW WHEN (OLD.kind = 'ADMIN_ACCESS')
EXECUTE FUNCTION guard_admin_event();
