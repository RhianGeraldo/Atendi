-- Ao desativar ou remover um colaborador da empresa, devolve automaticamente
-- todas as suas conversas em aberto ('active' / 'waiting') para a fila geral
-- (status = 'waiting', assigned_agent_id = NULL), preservando unit_id,
-- department_id e todo o histórico de conversas já encerradas ('resolved').

CREATE OR REPLACE FUNCTION public.release_conversations_on_user_deactivate()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_name TEXT;
  v_deactivated BOOLEAN := (OLD.active IS DISTINCT FROM false AND NEW.active = false);
  v_removed_from_company BOOLEAN := (OLD.company_id IS NOT NULL AND NEW.company_id IS NULL);
BEGIN
  IF NOT (v_deactivated OR v_removed_from_company) THEN
    RETURN NEW;
  END IF;

  v_user_name := COALESCE(NULLIF(TRIM(NEW.name), ''), NULLIF(TRIM(OLD.name), ''), 'Colaborador');

  -- 1. Devolve conversas em aberto para a fila geral e registra aviso no histórico
  WITH released AS (
    UPDATE public.conversations
    SET
      assigned_agent_id = NULL,
      status = CASE WHEN ai_active IS TRUE THEN status ELSE 'waiting' END
    WHERE assigned_agent_id = NEW.id
      AND status IN ('active', 'waiting')
    RETURNING id
  )
  INSERT INTO public.messages (conversation_id, sender_type, is_internal, content)
  SELECT
    r.id,
    'system',
    false,
    'Atendimento devolvido para a fila geral: colaborador ' || v_user_name || ' foi desativado.'
  FROM released r;

  -- 2. Libera sessões abertas vinculadas a esse colaborador
  UPDATE public.conversation_sessions
  SET assigned_agent_id = NULL
  WHERE assigned_agent_id = NEW.id
    AND resolved_at IS NULL;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_release_conversations_on_user_deactivate ON public.profiles;
CREATE TRIGGER trg_release_conversations_on_user_deactivate
  AFTER UPDATE OF active, company_id ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.release_conversations_on_user_deactivate();

-- Saneamento retroativo: devolve conversas em aberto atualmente presas em colaboradores já desativados
WITH released_existing AS (
  UPDATE public.conversations c
  SET
    assigned_agent_id = NULL,
    status = CASE WHEN c.ai_active IS TRUE THEN c.status ELSE 'waiting' END
  FROM public.profiles p
  WHERE c.assigned_agent_id = p.id
    AND p.active = false
    AND c.status IN ('active', 'waiting')
  RETURNING c.id, COALESCE(NULLIF(TRIM(p.name), ''), 'Colaborador') AS agent_name
)
INSERT INTO public.messages (conversation_id, sender_type, is_internal, content)
SELECT
  re.id,
  'system',
  false,
  'Atendimento devolvido para a fila geral: colaborador ' || re.agent_name || ' está desativado.'
FROM released_existing re;

UPDATE public.conversation_sessions cs
SET assigned_agent_id = NULL
FROM public.profiles p
WHERE cs.assigned_agent_id = p.id
  AND p.active = false
  AND cs.resolved_at IS NULL;
