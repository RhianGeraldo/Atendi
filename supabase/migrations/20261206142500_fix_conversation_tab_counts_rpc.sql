-- Corrige divergências na RPC get_conversation_tab_counts:
-- 1. Respeita escopo de unidades do usuário (user_units / has_matriz_access) quando p_unit_id é NULL
-- 2. Alinha regra de visibilidade de 'waiting' para não-admins (não conta conversas atribuídas a outro agente)
-- 3. Deduplica por (contato + instância) com COUNT(DISTINCT ...) igual à lista da tela de Atendimentos

CREATE OR REPLACE FUNCTION public.get_conversation_tab_counts(
  p_company_id UUID,
  p_unit_id UUID DEFAULT NULL,
  p_instance_id UUID DEFAULT NULL,
  p_department_id UUID DEFAULT NULL,
  p_agent_id TEXT DEFAULT NULL,
  p_search TEXT DEFAULT NULL,
  p_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result JSONB;
  v_is_admin BOOLEAN := false;
  v_is_manager BOOLEAN := false;
  v_has_matriz BOOLEAN := false;
  v_user_dept UUID := NULL;
  v_user_units UUID[] := NULL;
BEGIN
  IF current_user NOT IN ('postgres', 'supabase_admin')
     AND auth.role() IS DISTINCT FROM 'service_role'
     AND NOT COALESCE(public.is_super_admin() OR p_company_id = public.current_company_id(), false) THEN
    RAISE EXCEPTION 'Acesso não autorizado para esta empresa' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NOT NULL THEN
    SELECT
      (role = 'admin_company' OR role = 'super_admin'),
      (role = 'manager'),
      COALESCE(has_matriz_access, false),
      department_id
    INTO v_is_admin, v_is_manager, v_has_matriz, v_user_dept
    FROM public.profiles
    WHERE id = p_user_id;

    IF NOT v_is_admin AND NOT v_has_matriz THEN
      SELECT ARRAY_AGG(unit_id)
      INTO v_user_units
      FROM public.user_units
      WHERE user_id = p_user_id;
    END IF;
  ELSE
    v_is_admin := true;
  END IF;

  WITH filtered AS (
    SELECT
      CASE
        WHEN c.channel::text = 'whatsapp_group'
             OR c.remote_id LIKE '%@g.us%'
             OR ct.phone LIKE '%@g.us%'
             OR ct.phone LIKE '120363%'
             OR (ct.phone LIKE '%-%' AND length(ct.phone) > 18) THEN 'groups'
        ELSE c.status::TEXT
      END AS status_group,
      COALESCE(NULLIF(ct.phone, ''), ct.id::text) || '__' || COALESCE(c.whatsapp_instance_id::text, 'none') AS dedup_key,
      COALESCE(c.unread_count, 0) AS unread_count
    FROM public.conversations c
    JOIN public.contacts ct ON ct.id = c.contact_id
    WHERE ct.company_id = p_company_id
      AND ct.is_blocked IS NOT TRUE
      AND (
        p_unit_id IS NOT NULL AND c.unit_id = p_unit_id
        OR (
          p_unit_id IS NULL
          AND (
            v_is_admin
            OR v_has_matriz
            OR (v_user_units IS NOT NULL AND c.unit_id = ANY(v_user_units))
          )
        )
      )
      AND (p_instance_id IS NULL OR c.whatsapp_instance_id = p_instance_id)
      AND (p_department_id IS NULL OR c.department_id = p_department_id)
      AND (
        p_agent_id IS NULL
        OR (p_agent_id = 'unassigned' AND c.assigned_agent_id IS NULL)
        OR (p_agent_id <> 'unassigned' AND c.assigned_agent_id::text = p_agent_id)
      )
      AND (
        p_search IS NULL
        OR p_search = ''
        OR ct.name ILIKE ('%' || p_search || '%')
        OR ct.phone ILIKE ('%' || p_search || '%')
        OR ct.whatsapp_lid ILIKE ('%' || p_search || '%')
      )
      AND (
        v_is_admin
        OR (
          (
            c.status = 'waiting'
            AND (
              c.assigned_agent_id = p_user_id
              OR (c.assigned_agent_id IS NULL AND (c.department_id IS NULL OR c.department_id = v_user_dept))
            )
          )
          OR (
            c.status = 'active'
            AND (
              c.assigned_agent_id = p_user_id
              OR (v_is_manager AND (c.department_id = v_user_dept OR (v_user_dept IS NULL AND c.department_id IS NULL)))
              OR (c.assigned_agent_id IS NULL AND (c.department_id = v_user_dept OR c.department_id IS NULL))
            )
          )
          OR (
            c.status = 'resolved'
            AND (
              c.assigned_agent_id = p_user_id
              OR (v_is_manager AND (c.department_id = v_user_dept OR (v_user_dept IS NULL AND c.department_id IS NULL)))
            )
          )
          OR (
            c.channel::text = 'whatsapp_group'
            OR c.remote_id LIKE '%@g.us%'
            OR ct.phone LIKE '%@g.us%'
            OR ct.phone LIKE '120363%'
            OR (ct.phone LIKE '%-%' AND length(ct.phone) > 18)
          )
        )
      )
  ),
  deduped AS (
    SELECT
      status_group,
      dedup_key,
      MAX(unread_count) AS unread_count
    FROM filtered
    GROUP BY status_group, dedup_key
  ),
  counts AS (
    SELECT
      status_group,
      COUNT(*)::INT AS total,
      COALESCE(SUM(unread_count), 0)::INT AS unread
    FROM deduped
    GROUP BY status_group
  )
  SELECT jsonb_build_object(
    'waiting', jsonb_build_object(
      'total', COALESCE((SELECT total FROM counts WHERE status_group = 'waiting'), 0),
      'unread', COALESCE((SELECT unread FROM counts WHERE status_group = 'waiting'), 0)
    ),
    'active', jsonb_build_object(
      'total', COALESCE((SELECT total FROM counts WHERE status_group = 'active'), 0),
      'unread', COALESCE((SELECT unread FROM counts WHERE status_group = 'active'), 0)
    ),
    'resolved', jsonb_build_object(
      'total', COALESCE((SELECT total FROM counts WHERE status_group = 'resolved'), 0),
      'unread', COALESCE((SELECT unread FROM counts WHERE status_group = 'resolved'), 0)
    ),
    'groups', jsonb_build_object(
      'total', COALESCE((SELECT total FROM counts WHERE status_group = 'groups'), 0),
      'unread', COALESCE((SELECT unread FROM counts WHERE status_group = 'groups'), 0)
    )
  ) INTO v_result;

  RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_conversation_tab_counts(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID) TO authenticated, service_role;
