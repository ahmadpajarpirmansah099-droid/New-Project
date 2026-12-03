-- Return a small opt-in acknowledgment without materializing the stock view.
-- Keep the original response for callers that still use the legacy contract.
CREATE FUNCTION private.so_write_result(d uuid, ack_only boolean)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
 IF ack_only THEN
  RETURN (SELECT jsonb_build_object('write_confirmed',true,'revision',s.revision)
   FROM public.stock_opname_state s WHERE s.division_id=d);
 END IF;
 RETURN private.so_view(d);
END;
$function$;

REVOKE ALL ON FUNCTION private.so_write_result(uuid,boolean) FROM PUBLIC, anon, authenticated, service_role;

-- Change only the response of the two existing write functions. The early
-- returns (idempotent retries and a no-op activation) use the same contract.
DO $patch$
DECLARE
 signatures regprocedure[] := ARRAY[
  'private.so_mutate(uuid,bigint,uuid,text,jsonb)'::regprocedure,
  'private.so_reset_opening(uuid,bigint,uuid,text,jsonb)'::regprocedure
 ];
 expected_counts int[] := ARRAY[3,2];
 definition text;
 anchor constant text := 'return private.so_view(d);';
 replacement constant text := $sql$return private.so_write_result(d, input->'_ack_only'='true'::jsonb);$sql$;
 reset_retry constant text := $sql$q.action='opening_'||action$sql$;
BEGIN
 FOR i IN 1..array_length(signatures,1) LOOP
  definition := pg_get_functiondef(signatures[i]);
  IF length(definition)-length(replace(definition,anchor,''))<>length(anchor)*expected_counts[i] THEN
   RAISE EXCEPTION 'Pola respons Stock Opname berubah pada %; migrasi dibatalkan.',signatures[i];
  END IF;
  definition := replace(definition,anchor,replacement);
  IF signatures[i]='private.so_reset_opening(uuid,bigint,uuid,text,jsonb)'::regprocedure THEN
   IF length(definition)-length(replace(definition,reset_retry,''))<>length(reset_retry) THEN
    RAISE EXCEPTION 'Pola retry Stock Awal berubah; migrasi dibatalkan.';
   END IF;
   -- Disambiguate the existing retry check from stock_opname_requests.action.
   definition := replace(definition,reset_retry,$sql$q.action='opening_'||so_reset_opening.action$sql$);
  END IF;
  EXECUTE definition;
 END LOOP;
END;
$patch$;
