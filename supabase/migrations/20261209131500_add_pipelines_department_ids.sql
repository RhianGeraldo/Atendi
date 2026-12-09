-- Permite restringir o acesso de cada funil do CRM (pipelines) a um ou mais departamentos.
-- Array vazio ('{}') significa funil visível para todos os departamentos.

ALTER TABLE public.pipelines
  ADD COLUMN IF NOT EXISTS department_ids uuid[] NOT NULL DEFAULT '{}'::uuid[];

CREATE INDEX IF NOT EXISTS idx_pipelines_department_ids
  ON public.pipelines USING GIN (department_ids);
