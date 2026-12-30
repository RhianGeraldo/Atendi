-- Ignora mensagens automáticas de modo ausência (metadata->>'away_mode' = 'true')
-- na RPC conversations_awaiting_reply para que clientes que entraram em contato
-- durante o recesso continuem aparecendo em "Aguardando resposta" no retorno.

CREATE OR REPLACE FUNCTION public.conversations_awaiting_reply(
  p_company_id UUID,
  p_unit_id UUID DEFAULT NULL
)
RETURNS TABLE (conversation_id UUID, last_contact_message_at TIMESTAMPTZ)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND NOT COALESCE(public.is_super_admin() OR p_company_id = public.current_company_id(), false) THEN
    RAISE EXCEPTION 'Sem acesso a esta empresa' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT c.id, last.created_at
  FROM public.conversations c
  JOIN public.contacts ct ON ct.id = c.contact_id
  CROSS JOIN LATERAL (
    SELECT m.sender_type, m.created_at
    FROM public.messages m
    WHERE m.conversation_id = c.id
      AND m.is_internal = false
      AND m.sender_type IN ('contact', 'agent')
      AND COALESCE(m.metadata->>'away_mode', 'false') <> 'true'
    ORDER BY m.created_at DESC
    LIMIT 1
  ) last
  WHERE ct.company_id = p_company_id
    AND ct.is_blocked IS NOT TRUE
    AND c.status IN ('waiting', 'active')
    AND (p_unit_id IS NULL OR c.unit_id = p_unit_id)
    AND c.channel::text <> 'whatsapp_group'
    AND COALESCE(c.remote_id, '') NOT LIKE '%@g.us%'
    AND COALESCE(ct.phone, '') NOT LIKE '%@g.us%'
    AND COALESCE(ct.phone, '') NOT LIKE '120363%'
    AND NOT (COALESCE(ct.phone, '') LIKE '%-%' AND length(ct.phone) > 18)
    AND last.sender_type = 'contact'
  ORDER BY last.created_at ASC;
END;
$$;
