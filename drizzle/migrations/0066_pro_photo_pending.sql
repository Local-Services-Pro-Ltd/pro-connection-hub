-- A firm can now send its own profile photo or logo. It does not show on the
-- listing until an admin approves it: the upload is parked in
-- `photo_pending_path`, and approval moves it to `photo_path`.
--
-- The pending path is private (no grant to visitors) and, like `photo_path`,
-- only the server or an admin may set it, so a firm cannot point its listing
-- at an arbitrary stored file or skip the approval.
ALTER TABLE public.pros
  ADD COLUMN IF NOT EXISTS photo_pending_path text
    CHECK (photo_pending_path IS NULL OR photo_pending_path ~ '^[a-z0-9-]{1,120}/[a-f0-9-]{36}\.webp$');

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
    NEW.photo_path := NULL;
    NEW.photo_pending_path := NULL;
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
    NEW.photo_path := OLD.photo_path;
    NEW.photo_pending_path := OLD.photo_pending_path;
  END IF;
  RETURN NEW;
END;
$function$;
