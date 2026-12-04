-- Migration: Create company_ai_knowledge (Single Source of Truth) and company_ai_skills (Progressive Disclosure / Campaigns)
-- Also adds role_template and knowledge_scopes to ai_agents for prompt-free guided configuration.

-- 1. Base Única de Conhecimento da Empresa (1 registro por empresa)
CREATE TABLE IF NOT EXISTS public.company_ai_knowledge (
  company_id UUID PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  brand_summary TEXT,
  tone_of_voice TEXT,
  services_offered TEXT,
  services_not_offered TEXT,
  payment_rules TEXT,
  ethics_and_forbidden TEXT,
  useful_links JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{ label, url, when_to_use }]
  global_rules TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL
);

ALTER TABLE public.company_ai_knowledge ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view company AI knowledge" ON public.company_ai_knowledge;
CREATE POLICY "Users can view company AI knowledge" ON public.company_ai_knowledge
  FOR SELECT
  USING (company_id IN (
    SELECT company_id FROM public.profiles WHERE id = auth.uid()
  ));

DROP POLICY IF EXISTS "Users can manage company AI knowledge" ON public.company_ai_knowledge;
CREATE POLICY "Users can manage company AI knowledge" ON public.company_ai_knowledge
  FOR ALL
  USING (company_id IN (
    SELECT company_id FROM public.profiles WHERE id = auth.uid()
  ))
  WITH CHECK (company_id IN (
    SELECT company_id FROM public.profiles WHERE id = auth.uid()
  ));

GRANT ALL ON public.company_ai_knowledge TO authenticated;
GRANT ALL ON public.company_ai_knowledge TO service_role;

-- 2. Skills e Campanhas com Vigência Automática (Progressive Disclosure)
CREATE TABLE IF NOT EXISTS public.company_ai_skills (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'policy', -- 'campaign', 'policy', 'script', 'faq', 'objection'
  trigger_description TEXT NOT NULL,
  content TEXT NOT NULL,
  always_inject_summary BOOLEAN NOT NULL DEFAULT false,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT true,
  allowed_agent_ids UUID[], -- NULL = disponível para todas as IAs da empresa
  order_index INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  CONSTRAINT company_ai_skills_company_slug_unique UNIQUE (company_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_company_ai_skills_lookup
  ON public.company_ai_skills(company_id, is_active, category, order_index);

CREATE INDEX IF NOT EXISTS idx_company_ai_skills_window
  ON public.company_ai_skills(company_id, is_active, starts_at, ends_at);

ALTER TABLE public.company_ai_skills ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view company AI skills" ON public.company_ai_skills;
CREATE POLICY "Users can view company AI skills" ON public.company_ai_skills
  FOR SELECT
  USING (company_id IN (
    SELECT company_id FROM public.profiles WHERE id = auth.uid()
  ));

DROP POLICY IF EXISTS "Users can manage company AI skills" ON public.company_ai_skills;
CREATE POLICY "Users can manage company AI skills" ON public.company_ai_skills
  FOR ALL
  USING (company_id IN (
    SELECT company_id FROM public.profiles WHERE id = auth.uid()
  ))
  WITH CHECK (company_id IN (
    SELECT company_id FROM public.profiles WHERE id = auth.uid()
  ));

GRANT ALL ON public.company_ai_skills TO authenticated;
GRANT ALL ON public.company_ai_skills TO service_role;

-- 3. Evolução retrocompatível em ai_agents
ALTER TABLE public.ai_agents
  ADD COLUMN IF NOT EXISTS role_template TEXT,
  ADD COLUMN IF NOT EXISTS knowledge_scopes JSONB NOT NULL DEFAULT '{
    "company_profile": true,
    "payment_rules": true,
    "campaigns": true,
    "skills": true,
    "catalog": true,
    "playbook": true,
    "useful_links": true
  }'::jsonb;
