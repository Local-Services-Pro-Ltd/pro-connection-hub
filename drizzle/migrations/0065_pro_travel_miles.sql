-- How far a firm is willing to travel for work, in miles from its base
-- postcode. Optional: listings without it show nothing. Firms and admins can
-- set it; anyone may read it, like the other public listing fields.
ALTER TABLE public.pros
  ADD COLUMN IF NOT EXISTS travel_miles smallint
    CHECK (travel_miles IS NULL OR (travel_miles >= 1 AND travel_miles <= 200));

GRANT SELECT (travel_miles) ON public.pros TO anon, authenticated;
