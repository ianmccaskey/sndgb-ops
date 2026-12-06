-- 1790108800: a campaign line may carry a description members read under it.
--
-- Ian, 2026-12-06: "Can I get a Description field added for products so we
-- can type important information for customers to see for items?"
--
-- public.group_buy_products.description: plain text, kept per campaign LINE
-- like the line's price, cap and image (1790106700), so a note for one buy
-- ("ships in January", "this vendor's kits are 10 x 10 mg") never changes
-- what an earlier or later buy of the same product says. NULL = none. Written
-- only by Ops' line form (upsertCampaignProduct, Products and Campaign Setup →
-- Products); p2collective.app shows it under the line's name and tags, line
-- breaks kept (lib/campaigns/queries.ts, components/campaign/product-row.tsx).
-- It is shown, never read by a price, cap, ship or payment rule. Plain text,
-- not Markdown: the line rows render in the member's browser and carry no
-- Markdown renderer.
--
-- The CHECK binds every writer: blank is stored as NULL, and at most 1,000
-- characters. Adding a nullable column is a catalog change; the CHECK reads
-- the table once (every row NULL).

ALTER TABLE public.group_buy_products ADD COLUMN description text;

ALTER TABLE public.group_buy_products ADD CONSTRAINT group_buy_products_description_shape CHECK (
  description IS NULL
  OR (btrim(description, ' ' || chr(9) || chr(10) || chr(13)) <> '' AND char_length(description) <= 1000)
);

COMMENT ON COLUMN public.group_buy_products.description IS
  'What members read under this line on p2collective.app: plain text, line breaks kept, at most 1,000 characters; NULL = none. Shown only, never priced or checked (1790108800).';

INSERT INTO public.claude_migrations_applied (filename)
SELECT '1790108800_campaign_line_description.sql'
WHERE NOT EXISTS (SELECT 1 FROM public.claude_migrations_applied WHERE filename = '1790108800_campaign_line_description.sql');
