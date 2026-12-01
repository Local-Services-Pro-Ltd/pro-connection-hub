-- A real profile photo or logo for a firm, uploaded by an admin.
--
-- Until now every listing showed one of three stock portraits chosen by number,
-- so real firms appeared with a stranger's face. `photo_path` points at an
-- uploaded image in the public `pro-photos` bucket. Listings without one show
-- the firm's initials instead of a stock portrait.
--
-- Uploads only happen through a one-off link issued by the server to an admin,
-- so the bucket needs no storage policies. Only the server may set the path:
-- a firm can update its own row, and without the guard it could point its
-- listing at any stored file.
ALTER TABLE public.pros
  ADD COLUMN IF NOT EXISTS photo_path text
    CHECK (photo_path IS NULL OR photo_path ~ '^[a-z0-9-]{1,120}/[a-f0-9-]{36}\.webp$');

GRANT SELECT (photo_path) ON public.pros TO anon, authenticated;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('pro-photos', 'pro-photos', true, 4194304, ARRAY['image/webp'])
ON CONFLICT (id) DO UPDATE
  SET public = true,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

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
  END IF;
  RETURN NEW;
END;
$function$;
