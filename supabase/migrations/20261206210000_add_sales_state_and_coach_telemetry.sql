-- Estado compartilhado do processo de vendas por conversa (IA de Vendas Autônoma <-> Live Sales Coach)
-- e telemetria de consumo de tokens nas análises do Live Sales Coach.

ALTER TABLE public.conversations
ADD COLUMN IF NOT EXISTS sales_state JSONB DEFAULT NULL;

COMMENT ON COLUMN public.conversations.sales_state IS
  'Estado atual da máquina de etapas de vendas na conversa: { current_step_id, completed_step_ids, completed_checklist_ids, fast_track, updated_at, updated_by }. Compartilhado entre Agentes de IA de Vendas e Live Sales Coach.';

ALTER TABLE public.sales_coach_analyses
ADD COLUMN IF NOT EXISTS prompt_tokens INTEGER DEFAULT NULL,
ADD COLUMN IF NOT EXISTS completion_tokens INTEGER DEFAULT NULL,
ADD COLUMN IF NOT EXISTS model_used TEXT DEFAULT NULL;

COMMENT ON COLUMN public.sales_coach_analyses.prompt_tokens IS 'Tokens de entrada consumidos na chamada de LLM do Sales Coach.';
COMMENT ON COLUMN public.sales_coach_analyses.completion_tokens IS 'Tokens de saída consumidos na chamada de LLM do Sales Coach.';
COMMENT ON COLUMN public.sales_coach_analyses.model_used IS 'Modelo de IA utilizado na análise.';
