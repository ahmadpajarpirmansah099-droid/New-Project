-- Master data now lives as one document per division in workspace_module_state, and HPP is
-- computed in the browser. Nothing reads these first-version tables or their cost functions.
-- Stops without dropping anything if any table still holds rows: export those first.
DO $$
DECLARE
  t text;
  has_rows boolean;
BEGIN
  FOREACH t IN ARRAY ARRAY['items', 'units', 'item_unit_conversions', 'menus',
                           'menu_recipe_lines', 'wip_recipes', 'wip_recipe_lines'] LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I)', t) INTO has_rows;
    IF has_rows THEN
      RAISE EXCEPTION 'public.% still has rows; export it before dropping the old master data tables', t;
    END IF;
  END LOOP;
END $$;

-- One statement, no CASCADE: their foreign keys point only at each other, so anything else
-- that still depends on them makes this fail instead of being dropped with them.
DROP TABLE public.menu_recipe_lines, public.wip_recipe_lines, public.item_unit_conversions,
           public.menus, public.wip_recipes, public.items, public.units;

DROP FUNCTION public.calculate_menu_recipe_cost(uuid);
DROP FUNCTION public.calculate_wip_recipe_cost(uuid, uuid[]);
DROP FUNCTION public.ensure_item_base_unit_conversion();
DROP FUNCTION public.prevent_base_conversion_delete();
DROP FUNCTION public.validate_item_price_snapshots();
DROP FUNCTION public.validate_item_unit_conversion();
DROP FUNCTION public.validate_menu_recipe_line();
DROP FUNCTION public.validate_wip_recipe_line();
