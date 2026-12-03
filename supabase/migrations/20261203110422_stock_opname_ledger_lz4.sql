-- Compress future stock ledger writes without rewriting existing rows.
DO $migration$
BEGIN
  -- Keep the migration from queuing behind a long-running stock operation.
  PERFORM set_config('lock_timeout', '1s', true);
  ALTER TABLE public.stock_opname_state
    ALTER COLUMN payload SET COMPRESSION lz4;
END;
$migration$;
