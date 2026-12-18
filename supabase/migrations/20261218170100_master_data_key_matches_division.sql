-- Master data rows are keyed by (workspace, 'master_data:<division id>'). Staff of one division
-- could create the row keyed for another division under their own division_id, and that
-- division could then never save its master data. New and changed rows must carry their own key.
ALTER POLICY module_state_developer_or_assigned_manage ON public.workspace_module_state
  WITH CHECK (public.is_current_user_developer() OR (division_id IS NOT NULL
    AND module_key = 'master_data:' || division_id
    AND private.has_division_access(workspace_id, division_id)));
