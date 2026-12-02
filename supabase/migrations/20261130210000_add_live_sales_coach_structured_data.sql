-- Adiciona suporte a dados estruturados e cache de última mensagem analisada para o Live Sales Coach Copilot
ALTER TABLE public.sales_coach_analyses 
ADD COLUMN IF NOT EXISTS structured_data JSONB,
ADD COLUMN IF NOT EXISTS last_message_id UUID;

COMMENT ON COLUMN public.sales_coach_analyses.structured_data IS 'Estado estruturado em JSON com nota ao vivo, funil do playbook, sugestão de fala, memória de fatos e ações recomendadas do CRM.';
COMMENT ON COLUMN public.sales_coach_analyses.last_message_id IS 'UUID da última mensagem incluída na análise, permitindo processamento incremental e economia de tokens.';
