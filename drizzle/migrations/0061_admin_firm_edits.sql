-- Admin editing of firm profiles, and a gap it exposed.
--
-- 1. Protected listing fields. A firm with an account may update its own row,
--    and until now nothing stopped that update from changing its rating, review
--    count, featured flag, plan or trade and area. Those are set by reviews, by
--    billing or by an admin. For anyone who is not an admin or the server, an
--    update now keeps the old value of each, and an insert starts them clean.
--
-- 2. A record of admin edits. When an admin changes a listing's profile, the
--    vetting log gets an 'edited' row naming the fields that changed.
ALTER TABLE public.pro_feature_audit
  ADD COLUMN IF NOT EXISTS detail text CHECK (detail IS NULL OR length(detail) <= 500);
CREATE OR REPLACE FUNCTION public.guard_pro_protected_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF current_user IN ('postgres', 'supabase_admin', 'service_role')
     OR coalesce(auth.role(), '') = 'service_role'
     OR public.has_role(auth.uid(), 'admin'::app_role) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.rating := 0;
    NEW.review_count := 0;
    NEW.featured := false;
    NEW.plan_slug := NULL;
    NEW.subscription_status := 'none';
    NEW.subscription_provider := NULL;
    NEW.subscription_ref := NULL;
    NEW.current_period_end := NULL;
  ELSE
    NEW.id := OLD.id;
    NEW.created_at := OLD.created_at;
    NEW.rating := OLD.rating;
    NEW.review_count := OLD.review_count;
    NEW.featured := OLD.featured;
    NEW.is_demo := OLD.is_demo;
    NEW.plan_slug := OLD.plan_slug;
    NEW.subscription_status := OLD.subscription_status;
    NEW.subscription_provider := OLD.subscription_provider;
    NEW.subscription_ref := OLD.subscription_ref;
    NEW.current_period_end := OLD.current_period_end;
    NEW.trade_slug := OLD.trade_slug;
    NEW.area := OLD.area;
    NEW.area_slug := OLD.area_slug;
    NEW.postcode := OLD.postcode;
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS guard_pro_protected_fields_trg ON public.pros;
CREATE TRIGGER guard_pro_protected_fields_trg
  BEFORE INSERT OR UPDATE ON public.pros
  FOR EACH ROW EXECUTE FUNCTION public.guard_pro_protected_fields();
CREATE OR REPLACE FUNCTION public.log_pro_profile_edit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  actor uuid := auth.uid();
  actor_email text;
  v_verified integer;
  changed text[] := '{}';
BEGIN
  IF actor IS NULL OR NOT public.has_role(actor, 'admin'::app_role) THEN
    RETURN NEW;
  END IF;
  IF NEW.company IS DISTINCT FROM OLD.company THEN changed := array_append(changed, 'business name'); END IF;
  IF NEW.name IS DISTINCT FROM OLD.name THEN changed := array_append(changed, 'contact name'); END IF;
  IF NEW.trade_slug IS DISTINCT FROM OLD.trade_slug THEN changed := array_append(changed, 'trade'); END IF;
  IF NEW.area IS DISTINCT FROM OLD.area OR NEW.area_slug IS DISTINCT FROM OLD.area_slug THEN
    changed := array_append(changed, 'area');
  END IF;
  IF NEW.postcode IS DISTINCT FROM OLD.postcode THEN changed := array_append(changed, 'postcode'); END IF;
  IF NEW.bio IS DISTINCT FROM OLD.bio THEN changed := array_append(changed, 'description'); END IF;
  IF NEW.services IS DISTINCT FROM OLD.services THEN changed := array_append(changed, 'services'); END IF;
  IF NEW.years IS DISTINCT FROM OLD.years THEN changed := array_append(changed, 'years trading'); END IF;
  IF NEW.response_mins IS DISTINCT FROM OLD.response_mins THEN changed := array_append(changed, 'reply time'); END IF;
  IF NEW.day_rate IS DISTINCT FROM OLD.day_rate THEN changed := array_append(changed, 'day rate'); END IF;
  IF NEW.min_job_budget IS DISTINCT FROM OLD.min_job_budget THEN changed := array_append(changed, 'smallest job'); END IF;
  IF NEW.availability IS DISTINCT FROM OLD.availability THEN changed := array_append(changed, 'availability'); END IF;
  IF NEW.contact_email IS DISTINCT FROM OLD.contact_email THEN changed := array_append(changed, 'enquiry email'); END IF;
  IF array_length(changed, 1) IS NULL THEN
    RETURN NEW;
  END IF;

  BEGIN
    SELECT email INTO actor_email FROM auth.users WHERE id = actor;
  EXCEPTION WHEN OTHERS THEN
    actor_email := NULL;
  END;
  SELECT count(*) INTO v_verified FROM public.pro_credentials c
   WHERE c.pro_id = NEW.id AND c.verified;

  INSERT INTO public.pro_feature_audit
    (pro_id, pro_name, action, was_featured, is_featured, published,
     verified_credentials, changed_by, changed_by_email, detail)
  VALUES
    (NEW.id, NEW.company, 'edited', OLD.featured, NEW.featured, NEW.published,
     v_verified, actor, actor_email, left(array_to_string(changed, ', '), 500));
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.log_pro_profile_edit() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS pros_log_profile_edit ON public.pros;
CREATE TRIGGER pros_log_profile_edit
  AFTER UPDATE ON public.pros
  FOR EACH ROW EXECUTE FUNCTION public.log_pro_profile_edit();
