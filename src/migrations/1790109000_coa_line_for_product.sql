-- 1790109000: a COA line names the product line it is for, and is shown
-- under it.
--
-- Ian, 2026-12-06: "can We make it so COA items are always displayed as a
-- sub item for the product?"
--
-- A COA line (its product's SKU passes is_coa_sku, 1790102000) sells the lab
-- report of ANOTHER line of the same campaign. Until now nothing said which:
-- Ops listed lines by SKU (every "COA …" together), p2collective.app put
-- every COA after all the products, and the SKU alone cannot say it either
-- (Elora & More 2.0 sells "COA GHK/KPV" for GHK50/KPV20, "COA NAD1000" for
-- Buffered NAD+ 1000 and four Elora reports: COA M&P / Endo / Sterility /
-- NMR ELORA, all for Elora 10).
--
-- public.group_buy_products.coa_for_line_id: the line a COA line is for.
--  * A composite FK (coa_for_line_id, group_buy_id) keeps it in the same
--    campaign. NO ACTION on delete: a line another line's COA is for is not
--    deleted on its own (the app deletes no lines), while deleting a whole
--    campaign removes both in one statement.
--  * Trigger group_buy_products_coa_for, for every writer, on INSERT and on
--    an UPDATE of product_id, group_buy_id or coa_for_line_id:
--      - a line that is not a COA names nothing;
--      - a COA line written with none named keeps the link its line here
--        already has (an upsert of an existing line), else gets the line
--        whose SKU its own names ("COA - R30" → R30) when exactly one line
--        of the campaign sells it;
--      - the line named is not a COA itself, and a COA line has nothing
--        under it.
--    A COA line may still be written with no product found: the Ops
--    release before this one has no picker and must keep saving lines
--    until the next release is cut. Ops' line form requires the pick, the
--    Products table flags a COA line with none ("no product picked"), and
--    every reader shows such a line on its own, after the products.
--  * Trigger products_coa_for_kind: a catalog SKU edit (saveProduct renames
--    a SKU everywhere) that would turn a product into a COA or out of one is
--    refused while a COA line is linked to or from one of its lines.
--
-- It is shown, never priced, capped, shipped or checked by a payment rule:
-- Ops (listCampaignProducts, getOrderItems; src/lib/coaLines.ts) and
-- p2collective.app (lib/campaigns/queries.ts, the order page) list each COA
-- right after its product and draw it as a sub item.
--
-- Backfill: every COA line whose SKU names exactly one line of its campaign,
-- then the lines whose SKU does not (named below, each only while still
-- unlinked and only if the product line is there). One line stays unlinked:
-- "COA - Elora 10" in the "ZZ walkthrough test (delete me)" campaign, which
-- sells no Elora; readers show an unlinked COA on its own.

ALTER TABLE public.group_buy_products ADD COLUMN coa_for_line_id bigint;

ALTER TABLE public.group_buy_products
  ADD CONSTRAINT group_buy_products_coa_for_fk
  FOREIGN KEY (coa_for_line_id, group_buy_id) REFERENCES public.group_buy_products (id, group_buy_id);

ALTER TABLE public.group_buy_products
  ADD CONSTRAINT group_buy_products_coa_for_not_self CHECK (coa_for_line_id IS DISTINCT FROM id);

CREATE INDEX group_buy_products_coa_for_idx ON public.group_buy_products (coa_for_line_id) WHERE coa_for_line_id IS NOT NULL;

COMMENT ON COLUMN public.group_buy_products.coa_for_line_id IS
  'A COA line: the line of the same campaign whose lab report it sells; shown under it in Ops and on p2collective.app. NULL on every other line; NULL on a COA line = no product picked yet, shown on its own. Shown only, never priced or checked (1790109000).';

CREATE OR REPLACE FUNCTION public.group_buy_products_coa_for() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_sku text;
  v_target_sku text;
  v_match bigint;
  v_n int;
BEGIN
  SELECT p.sku_code INTO v_sku FROM public.products p WHERE p.id = NEW.product_id;

  IF NOT COALESCE(public.is_coa_sku(v_sku), false) THEN
    IF NEW.coa_for_line_id IS NOT NULL THEN
      RAISE EXCEPTION '% is not a COA report, so it does not go under another product.', v_sku
        USING ERRCODE = 'invalid_parameter_value', HINT = 'field:coa_for_line_id';
    END IF;
    RETURN NEW;
  END IF;

  -- a COA line has nothing under it (only reachable by a product change)
  IF TG_OP = 'UPDATE' AND EXISTS (
    SELECT 1 FROM public.group_buy_products c WHERE c.coa_for_line_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'Other COA lines are shown under this line, so it can''t become the COA %.', v_sku
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  IF NEW.coa_for_line_id IS NULL AND TG_OP = 'INSERT' THEN
    -- an upsert of a line that exists keeps its link (the row proposed here
    -- is not inserted; ON CONFLICT updates that line)
    SELECT g.coa_for_line_id INTO v_match
      FROM public.group_buy_products g
     WHERE g.group_buy_id = NEW.group_buy_id AND g.product_id = NEW.product_id AND g.id <> NEW.id;
    NEW.coa_for_line_id := v_match;
  END IF;

  IF NEW.coa_for_line_id IS NULL THEN
    -- the product its SKU names ("COA - R30" → R30), when exactly one line
    -- of this campaign sells it; none found leaves it unpicked
    SELECT min(g.id), count(*) INTO v_match, v_n
      FROM public.group_buy_products g
      JOIN public.products p ON p.id = g.product_id
     WHERE g.group_buy_id = NEW.group_buy_id
       AND g.id <> NEW.id
       AND NOT public.is_coa_sku(p.sku_code)
       AND lower(btrim(p.sku_code)) = lower(btrim(regexp_replace(v_sku, '^coa[\s-]*', '', 'i')));
    IF v_n = 1 THEN
      NEW.coa_for_line_id := v_match;
    ELSE
      RETURN NEW;
    END IF;
  END IF;

  SELECT p.sku_code INTO v_target_sku
    FROM public.group_buy_products g
    JOIN public.products p ON p.id = g.product_id
   WHERE g.id = NEW.coa_for_line_id AND g.group_buy_id = NEW.group_buy_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The product picked for % is not in this campaign.', v_sku
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:coa_for_line_id';
  END IF;
  IF public.is_coa_sku(v_target_sku) THEN
    RAISE EXCEPTION '% is a COA report itself. Pick the product % tests.', v_target_sku, v_sku
      USING ERRCODE = 'invalid_parameter_value', HINT = 'field:coa_for_line_id';
  END IF;
  RETURN NEW;
END
$fn$;

COMMENT ON FUNCTION public.group_buy_products_coa_for() IS
  'Only a COA line names a line, and only a non-COA line of its campaign; one written with none keeps its line''s link or takes the line its SKU names (1790109000).';

CREATE TRIGGER group_buy_products_coa_for
  BEFORE INSERT OR UPDATE OF product_id, group_buy_id, coa_for_line_id ON public.group_buy_products
  FOR EACH ROW EXECUTE FUNCTION public.group_buy_products_coa_for();

CREATE OR REPLACE FUNCTION public.products_coa_for_kind() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF public.is_coa_sku(OLD.sku_code) IS DISTINCT FROM public.is_coa_sku(NEW.sku_code)
     AND EXISTS (
       SELECT 1
         FROM public.group_buy_products g
         JOIN public.group_buy_products c ON c.coa_for_line_id = g.id OR g.coa_for_line_id = c.id
        WHERE g.product_id = NEW.id
     ) THEN
    RAISE EXCEPTION 'A COA line is shown under a line of % in a campaign, so its SKU can''t change between a COA and a product. Keep the SKU, or add a new catalog product.', OLD.sku_code
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NEW;
END
$fn$;

COMMENT ON FUNCTION public.products_coa_for_kind() IS
  'A SKU edit never turns a product with linked COA lines into a COA or out of one (1790109000).';

CREATE TRIGGER products_coa_for_kind
  BEFORE UPDATE OF sku_code ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.products_coa_for_kind();

-- backfill 1: the SKU names exactly one line of the campaign
UPDATE public.group_buy_products c
   SET coa_for_line_id = m.parent_id
  FROM (
    SELECT c2.id AS coa_id, min(g.id) AS parent_id
      FROM public.group_buy_products c2
      JOIN public.products cp ON cp.id = c2.product_id
      JOIN public.group_buy_products g ON g.group_buy_id = c2.group_buy_id AND g.id <> c2.id
      JOIN public.products p ON p.id = g.product_id
     WHERE public.is_coa_sku(cp.sku_code)
       AND NOT public.is_coa_sku(p.sku_code)
       AND lower(btrim(p.sku_code)) = lower(btrim(regexp_replace(cp.sku_code, '^coa[\s-]*', '', 'i')))
     GROUP BY c2.id
    HAVING count(*) = 1
  ) m
 WHERE c.id = m.coa_id AND c.coa_for_line_id IS NULL;

-- backfill 2: the lines whose SKU does not name the product (campaign, COA SKU, product SKU)
UPDATE public.group_buy_products c
   SET coa_for_line_id = g.id
  FROM (VALUES
          (1::bigint,  'COA - Klow',          'Klow80'),
          (30::bigint, 'COA M&P ELORA',       'Elora 10'),
          (30::bigint, 'COA Endo Elora',      'Elora 10'),
          (30::bigint, 'COA Sterility Elora', 'Elora 10'),
          (30::bigint, 'COA NMR ELORA',       'Elora 10'),
          (30::bigint, 'COA GHK/KPV',         'GHK50/KPV20'),
          (30::bigint, 'COA NAD1000',         'Buffered NAD+ 1000')
       ) AS v(group_buy_id, coa_sku, product_sku)
  JOIN public.products cp ON cp.sku_code = v.coa_sku
  JOIN public.products p ON p.sku_code = v.product_sku
  JOIN public.group_buy_products g ON g.group_buy_id = v.group_buy_id AND g.product_id = p.id
 WHERE c.group_buy_id = v.group_buy_id
   AND c.product_id = cp.id
   AND c.coa_for_line_id IS NULL;

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790109000_coa_line_for_product.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790109000_coa_line_for_product.sql');
