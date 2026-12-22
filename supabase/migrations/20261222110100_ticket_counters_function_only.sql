-- Service staff could write the ticket and reservation counters straight through the API. A lowered
-- counter hands out numbers that are already taken, so new guests fail to save. Only these two
-- functions count now. They keep their own role check and run as owner, because staff lose the tables.
ALTER FUNCTION public.next_guest_ticket(uuid, date) SECURITY DEFINER SET search_path TO '';
ALTER FUNCTION public.next_reservation_code(uuid, date) SECURITY DEFINER SET search_path TO '';
DROP POLICY guest_counters_service_all ON public.guest_counters;
DROP POLICY reservation_counters_service_all ON public.reservation_counters;
REVOKE ALL ON public.guest_counters, public.reservation_counters FROM authenticated;
