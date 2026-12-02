-- SN7: extend the existing document owner; no file/category rewrites.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.customer_documents'::regclass
      AND conname = 'customer_documents_category_check_v2') THEN
    ALTER TABLE public.customer_documents
      ADD CONSTRAINT customer_documents_category_check_v2
      CHECK (category IN ('map', 'site_plan', 'irrigation', 'photo', 'other', 'snow_map'));
  END IF;
END $$;
ALTER TABLE public.customer_documents DROP CONSTRAINT IF EXISTS customer_documents_category_check;
-- Compatibility with an explicitly/automatically named check on the renamed owner.
ALTER TABLE public.customer_documents DROP CONSTRAINT IF EXISTS customer_map_documents_category_check;
