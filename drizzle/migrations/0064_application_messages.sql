-- Replies from firms to application emails, received at
-- applications@reply.tradesmanfinder.org and filed against their application.
--
-- application_id is null when a reply could not be matched to an application;
-- those are shown to admins as "unmatched" instead of being dropped.
-- Admin-only: the text is whatever the firm wrote.

CREATE TABLE IF NOT EXISTS public.application_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid REFERENCES public.pro_applications(id) ON DELETE CASCADE,
  -- Resend's id for the received email; makes redelivery of the same event harmless.
  provider_email_id text NOT NULL UNIQUE,
  from_address text NOT NULL,
  to_address text,
  subject text,
  body_text text NOT NULL DEFAULT '',
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- 'address' = the reply address named the application; 'sender' = matched on
  -- the applicant's email address; null = unmatched.
  matched_by text CHECK (matched_by IS NULL OR matched_by IN ('address', 'sender')),
  -- False when the sender is not the email address on the application.
  sender_matches boolean NOT NULL DEFAULT false,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS application_messages_app_idx
  ON public.application_messages (application_id, received_at DESC);

REVOKE ALL ON public.application_messages FROM anon;
GRANT SELECT ON public.application_messages TO authenticated;
GRANT ALL ON public.application_messages TO service_role;

ALTER TABLE public.application_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "application messages admin read" ON public.application_messages;
CREATE POLICY "application messages admin read"
  ON public.application_messages FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
