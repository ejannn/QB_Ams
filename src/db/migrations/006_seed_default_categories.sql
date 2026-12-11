-- =====================================================
-- QRBAMS DEFAULT ASSET CATEGORIES
-- Normalize legacy category and preserve relationships.
-- =====================================================

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM public.categories
        WHERE name = 'STAGING TEST Electronics'
    ) AND EXISTS (
        SELECT 1 FROM public.categories
        WHERE name = 'Electronics'
    ) THEN
        RAISE EXCEPTION 'Both electronics categories exist. Reconciliation required.';
    END IF;
END $$;

UPDATE public.categories
SET name = 'Electronics',
    updated_at = NOW()
WHERE name = 'STAGING TEST Electronics';

INSERT INTO public.categories (name)
VALUES
    ('Consumable'),
    ('Electronics'),
    ('Furniture')
ON CONFLICT (name) DO NOTHING;
