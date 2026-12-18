-- User Monitoring (removed from the app 2026-12-15) and the Stock Opname dashboard (2026-11-19)
-- still had callable functions, and the monitoring ones wrote rows. Drops them with their tables,
-- their two cron jobs (offline sweep each minute, daily retention), and the snapshot patch helper that only the 2026-12-03
-- migration used (it names the dashboard view). No CASCADE: anything else that still depends
-- on these makes this fail instead of being dropped with them.
DO $$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    PERFORM cron.unschedule(jobid) FROM cron.job
      WHERE jobname IN ('user-monitoring-mark-offline', 'user-monitoring-retention-daily');
  END IF;
END $$;

DROP FUNCTION public.register_user_monitoring_session(text, text, text, uuid);
DROP FUNCTION public.register_user_monitoring_session(text, text, text, uuid, uuid);
DROP FUNCTION public.touch_user_monitoring_session();
DROP FUNCTION public.end_user_monitoring_session();
DROP FUNCTION public.stock_opname_dashboard_read(uuid);
DROP FUNCTION private.so_dashboard_view(uuid);
DROP FUNCTION private.so_patch_catalog_snapshot_storage(boolean);
DROP TABLE public.user_monitoring_activity, public.user_monitoring_sessions;
