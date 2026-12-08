-- TJ2: Record work on tickets — unified labor hours/rate key and structured work lines.
ALTER TABLE public.tickets
  ADD COLUMN IF NOT EXISTS work_labor_hours numeric(7,2),
  ADD COLUMN IF NOT EXISTS work_labor_rate_key text;

CREATE TABLE IF NOT EXISTS public.ticket_work_lines (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id varchar NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  ticket_id varchar NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
  line_type text NOT NULL CONSTRAINT ticket_work_lines_line_type_check
    CHECK (line_type IN ('plant', 'hardscape', 'irrigation', 'equipment', 'service', 'fee', 'custom')),
  catalog_ref text,
  name text NOT NULL,
  detail text,
  quantity numeric(12,3) NOT NULL CONSTRAINT ticket_work_lines_quantity_check
    CHECK (quantity > 0),
  unit text NOT NULL,
  unit_price_cents integer NOT NULL CONSTRAINT ticket_work_lines_unit_price_cents_check
    CHECK (unit_price_cents >= 0),
  category text NOT NULL CONSTRAINT ticket_work_lines_category_check
    CHECK (category IN ('plants', 'landscape_materials', 'irrigation_materials', 'fees_surcharges')),
  price_source text NOT NULL CONSTRAINT ticket_work_lines_price_source_check
    CHECK (price_source IN ('catalog', 'custom')),
  sort_order integer NOT NULL DEFAULT 0,
  created_by_id varchar REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ticket_work_lines_ticket_sort_idx
  ON public.ticket_work_lines (ticket_id, sort_order);
