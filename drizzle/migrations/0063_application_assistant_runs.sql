-- Applications assistant (stage 1): one row each time the assistant reviews a
-- firm's application. It holds the assistant's summary, what it read from each
-- document, its flags, its recommendation and a drafted email.
--
-- The assistant only advises. Nothing in this table changes an application's
-- status or sends anything: an admin does both. Admin-only, like the
-- verification run log it sits beside.

CREATE TABLE IF NOT EXISTS public.application_assistant_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES public.pro_applications(id) ON DELETE CASCADE,
  outcome text NOT NULL CHECK (outcome IN ('ok', 'failed')),
  recommendation text CHECK (
    recommendation IS NULL
    OR recommendation IN ('ready_to_approve', 'ask_for_more', 'needs_closer_look')
  ),
  summary text,
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  documents jsonb NOT NULL DEFAULT '[]'::jsonb,
  draft_subject text,
  draft_body text,
  -- What the run was based on, so the page can tell when it is out of date.
  documents_seen integer NOT NULL DEFAULT 0,
  latest_document_at timestamptz,
  model text,
  error text,
  duration_ms integer,
  triggered_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS application_assistant_runs_app_idx
  ON public.application_assistant_runs (application_id, created_at DESC);

REVOKE ALL ON public.application_assistant_runs FROM anon;
GRANT SELECT ON public.application_assistant_runs TO authenticated;
GRANT ALL ON public.application_assistant_runs TO service_role;

ALTER TABLE public.application_assistant_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "assistant runs admin read" ON public.application_assistant_runs;
CREATE POLICY "assistant runs admin read"
  ON public.application_assistant_runs FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
