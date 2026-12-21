-- Every posted job is now checked by a member of staff before firms can see
-- it. A job starts as 'pending'; an admin approves or rejects it.
--
-- The review fields can only be set by the server or an admin. Whoever posts
-- a job (signed in or not) cannot approve their own job: the trigger below
-- forces a new job to 'pending' and ignores any change to these fields.
ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'pending'
    CHECK (review_status IN ('pending', 'approved', 'rejected')),
  ADD COLUMN IF NOT EXISTS review_note text
    CHECK (review_note IS NULL OR length(review_note) <= 600),
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS reviewed_by_email text;

CREATE INDEX IF NOT EXISTS jobs_review_status_created_idx
  ON public.jobs (review_status, created_at DESC);

CREATE OR REPLACE FUNCTION public.guard_job_review_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  is_admin boolean := false;
BEGIN
  IF current_user IN ('postgres', 'supabase_admin', 'service_role')
     OR coalesce(auth.role(), '') = 'service_role' THEN
    RETURN NEW;
  END IF;
  -- Visitors who are not signed in post jobs too, and they are not allowed to
  -- call has_role. Only ask it for a signed-in user, and treat any refusal as
  -- "not an admin" so posting a job can never fail on this check.
  IF auth.uid() IS NOT NULL THEN
    BEGIN
      is_admin := public.has_role(auth.uid(), 'admin'::app_role);
    EXCEPTION WHEN insufficient_privilege THEN
      is_admin := false;
    END;
  END IF;
  IF is_admin THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.review_status := 'pending';
    NEW.review_note := NULL;
    NEW.reviewed_at := NULL;
    NEW.reviewed_by_email := NULL;
  ELSE
    NEW.review_status := OLD.review_status;
    NEW.review_note := OLD.review_note;
    NEW.reviewed_at := OLD.reviewed_at;
    NEW.reviewed_by_email := OLD.reviewed_by_email;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS guard_job_review_fields_trg ON public.jobs;
CREATE TRIGGER guard_job_review_fields_trg
  BEFORE INSERT OR UPDATE ON public.jobs
  FOR EACH ROW EXECUTE FUNCTION public.guard_job_review_fields();
