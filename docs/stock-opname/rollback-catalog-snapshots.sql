-- Apply only to a database with the catalog snapshot storage migration installed.
BEGIN;
SET LOCAL lock_timeout = '1s';
LOCK TABLE public.stock_opname_state IN EXCLUSIVE MODE;

UPDATE public.stock_opname_state
SET payload = private.so_expand_catalog_snapshots(payload)
WHERE payload ? 'catalog_snapshots';

SELECT private.so_patch_catalog_snapshot_storage(false);
DROP FUNCTION private.so_patch_catalog_snapshot_storage(boolean),
  private.so_expand_catalog_snapshots(jsonb), private.so_catalog_snapshot(jsonb,jsonb);
COMMIT;
