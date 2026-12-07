-- Permite vincular um agente de IA a múltiplas instâncias/canais (ex.: todos os Instagrams da rede)
-- mantendo `instance_id` sincronizado com o primeiro item (ou NULL quando global) para retrocompatibilidade.

ALTER TABLE public.ai_agents
  ADD COLUMN IF NOT EXISTS instance_ids uuid[] NOT NULL DEFAULT '{}'::uuid[];

UPDATE public.ai_agents
SET instance_ids = ARRAY[instance_id]
WHERE instance_id IS NOT NULL
  AND (instance_ids IS NULL OR array_length(instance_ids, 1) IS NULL);

CREATE INDEX IF NOT EXISTS idx_ai_agents_instance_ids
  ON public.ai_agents USING GIN (instance_ids);
