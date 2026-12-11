-- 1. Campo Código do Belle nos perfis de usuário para vincular automaticamente
--    aplicadoras da extensão Belle Copilot aos usuários do Atendi.
ALTER TABLE public.profiles
ADD COLUMN IF NOT EXISTS belle_user_code text NULL;

COMMENT ON COLUMN public.profiles.belle_user_code IS
  'Código/login do usuário no Belle Software (ex.: cod_usuario) para vincular sessões da cabine e oportunidades de revenda.';

CREATE INDEX IF NOT EXISTS idx_profiles_company_belle_user_code
  ON public.profiles (company_id, lower(belle_user_code))
  WHERE belle_user_code IS NOT NULL AND btrim(belle_user_code) <> '';

-- 2. Sessões de atendimento na cabine (enviadas pela extensão Belle Copilot)
CREATE TABLE IF NOT EXISTS public.cabin_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  unit_id uuid NULL REFERENCES public.units(id) ON DELETE SET NULL,
  unit_name text NULL,

  -- Aplicadora (vínculo automático via profiles.belle_user_code)
  applicator_user_id uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  applicator_name text NOT NULL,
  applicator_belle_code text NULL,

  -- Cliente & Agendamento Belle
  client_name text NOT NULL,
  client_phone text NULL,
  client_belle_id text NULL,
  belle_appointment_ids text[] NOT NULL DEFAULT '{}'::text[],
  room_name text NULL,

  -- Dados operacionais da sessão
  session_status text NOT NULL DEFAULT 'finalizado', -- 'finalizado' | 'abandonado' | 'avaliacao'
  started_at timestamptz NULL,
  finished_at timestamptz NOT NULL DEFAULT now(),
  duration_seconds integer NOT NULL DEFAULT 0,
  target_minutes integer NOT NULL DEFAULT 15,
  areas_planned jsonb NOT NULL DEFAULT '[]'::jsonb,
  areas_done jsonb NOT NULL DEFAULT '[]'::jsonb,
  had_evolution_warning boolean NOT NULL DEFAULT false,

  -- Live Sales Coach & Áudio/Transcrição
  cycle_phase text NULL, -- 'inicial' | 'expansao' | 'reta_final' | 'manutencao'
  ai_suggested_offer jsonb NULL,
  coach_timeline jsonb NOT NULL DEFAULT '[]'::jsonb,
  transcript text NULL,
  audio_drive_url text NULL,
  audio_drive_file_id text NULL,

  -- Vínculo com o CRM do Atendi
  opportunity_id uuid NULL REFERENCES public.opportunities(id) ON DELETE SET NULL,
  contact_id uuid NULL REFERENCES public.contacts(id) ON DELETE SET NULL,
  launched_offer_title text NULL,
  launched_offer_value numeric(12,2) NULL DEFAULT 0,
  launched_offer_summary text NULL,

  -- Resultado da Auditoria IA da Sessão
  audit_status text NOT NULL DEFAULT 'pendente', -- 'pendente' | 'excelente' | 'bom' | 'atencao' | 'critico'
  audit_score numeric(4,2) NULL,
  coach_adherence_pct integer NULL,
  playbook_adherence_pct integer NULL,
  fake_budget_alert boolean NOT NULL DEFAULT false,
  audit_data jsonb NULL,
  audited_at timestamptz NULL,
  model_used text NULL,
  total_tokens integer NULL,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cabin_sessions_company_finished
  ON public.cabin_sessions (company_id, finished_at DESC);

CREATE INDEX IF NOT EXISTS idx_cabin_sessions_unit_finished
  ON public.cabin_sessions (unit_id, finished_at DESC);

CREATE INDEX IF NOT EXISTS idx_cabin_sessions_applicator_user
  ON public.cabin_sessions (applicator_user_id, finished_at DESC);

CREATE INDEX IF NOT EXISTS idx_cabin_sessions_applicator_code
  ON public.cabin_sessions (company_id, lower(applicator_belle_code), finished_at DESC);

CREATE INDEX IF NOT EXISTS idx_cabin_sessions_opportunity
  ON public.cabin_sessions (opportunity_id);

ALTER TABLE public.cabin_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "cabin_sessions_select" ON public.cabin_sessions;
CREATE POLICY "cabin_sessions_select"
  ON public.cabin_sessions
  FOR SELECT
  USING (
    is_super_admin()
    OR (
      company_id = current_company_id()
      AND (
        "current_role"() = ANY (ARRAY['admin_company'::app_role, 'manager'::app_role])
        OR applicator_user_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "cabin_sessions_insert" ON public.cabin_sessions;
CREATE POLICY "cabin_sessions_insert"
  ON public.cabin_sessions
  FOR INSERT
  WITH CHECK (
    is_super_admin()
    OR (
      company_id = current_company_id()
      AND "current_role"() = ANY (ARRAY['admin_company'::app_role, 'manager'::app_role])
    )
  );

DROP POLICY IF EXISTS "cabin_sessions_update" ON public.cabin_sessions;
CREATE POLICY "cabin_sessions_update"
  ON public.cabin_sessions
  FOR UPDATE
  USING (
    is_super_admin()
    OR (
      company_id = current_company_id()
      AND "current_role"() = ANY (ARRAY['admin_company'::app_role, 'manager'::app_role])
    )
  );

DROP POLICY IF EXISTS "cabin_sessions_delete" ON public.cabin_sessions;
CREATE POLICY "cabin_sessions_delete"
  ON public.cabin_sessions
  FOR DELETE
  USING (
    is_super_admin()
    OR (
      company_id = current_company_id()
      AND "current_role"() = 'admin_company'::app_role
    )
  );

-- 3. Relatórios consolidados de Auditoria IA por Aplicadora (espelho de user_coach_reports)
CREATE TABLE IF NOT EXISTS public.cabin_coach_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  unit_id uuid NULL REFERENCES public.units(id) ON DELETE SET NULL,
  applicator_user_id uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  applicator_name text NOT NULL,
  applicator_belle_code text NULL,
  created_by uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  period_days integer NOT NULL DEFAULT 7,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  sessions_analyzed integer NOT NULL DEFAULT 0,
  avg_score numeric(4,2) NOT NULL DEFAULT 0,
  playbook_adherence_pct integer NOT NULL DEFAULT 0,
  coach_adherence_pct integer NULL,
  crm_conversion_pct integer NOT NULL DEFAULT 0,
  fake_budget_count integer NOT NULL DEFAULT 0,
  overall_status text NOT NULL DEFAULT 'atencao',
  summary text NOT NULL DEFAULT '',
  report_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  session_items jsonb NOT NULL DEFAULT '[]'::jsonb,
  model_used text NULL,
  total_tokens integer NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cabin_coach_reports_company_created
  ON public.cabin_coach_reports (company_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_cabin_coach_reports_applicator
  ON public.cabin_coach_reports (company_id, applicator_user_id, created_at DESC);

ALTER TABLE public.cabin_coach_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "cabin_coach_reports_select" ON public.cabin_coach_reports;
CREATE POLICY "cabin_coach_reports_select"
  ON public.cabin_coach_reports
  FOR SELECT
  USING (
    is_super_admin()
    OR (
      company_id = current_company_id()
      AND (
        "current_role"() = ANY (ARRAY['admin_company'::app_role, 'manager'::app_role])
        OR applicator_user_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "cabin_coach_reports_insert" ON public.cabin_coach_reports;
CREATE POLICY "cabin_coach_reports_insert"
  ON public.cabin_coach_reports
  FOR INSERT
  WITH CHECK (
    is_super_admin()
    OR (
      company_id = current_company_id()
      AND "current_role"() = ANY (ARRAY['admin_company'::app_role, 'manager'::app_role])
    )
  );

DROP POLICY IF EXISTS "cabin_coach_reports_delete" ON public.cabin_coach_reports;
CREATE POLICY "cabin_coach_reports_delete"
  ON public.cabin_coach_reports
  FOR DELETE
  USING (
    is_super_admin()
    OR (
      company_id = current_company_id()
      AND "current_role"() = 'admin_company'::app_role
    )
  );
