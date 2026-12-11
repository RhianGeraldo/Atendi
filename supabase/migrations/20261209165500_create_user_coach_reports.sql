-- Tabela de relatórios consolidados de Auditoria IA por Usuário (Condução de Vendas,
-- Aderência ao Playbook, Aderência ao IA ao-vivo e Disciplina de CRM).

CREATE TABLE IF NOT EXISTS public.user_coach_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  unit_id uuid NULL REFERENCES public.units(id) ON DELETE SET NULL,
  target_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_by uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  period_days integer NOT NULL DEFAULT 7,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  conversations_analyzed integer NOT NULL DEFAULT 0,
  avg_score numeric(4,2) NOT NULL DEFAULT 0,
  playbook_adherence_pct integer NOT NULL DEFAULT 0,
  coach_adherence_pct integer NULL,
  crm_discipline_pct integer NOT NULL DEFAULT 0,
  overall_status text NOT NULL DEFAULT 'atencao',
  summary text NOT NULL DEFAULT '',
  report_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  conversation_items jsonb NOT NULL DEFAULT '[]'::jsonb,
  model_used text NULL,
  total_tokens integer NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_coach_reports_company_created
  ON public.user_coach_reports (company_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_coach_reports_target_user
  ON public.user_coach_reports (target_user_id, created_at DESC);

ALTER TABLE public.user_coach_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "user_coach_reports_select" ON public.user_coach_reports;
CREATE POLICY "user_coach_reports_select"
  ON public.user_coach_reports
  FOR SELECT
  USING (
    is_super_admin()
    OR (
      company_id = current_company_id()
      AND (
        "current_role"() = ANY (ARRAY['admin_company'::app_role, 'manager'::app_role])
        OR target_user_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS "user_coach_reports_insert" ON public.user_coach_reports;
CREATE POLICY "user_coach_reports_insert"
  ON public.user_coach_reports
  FOR INSERT
  WITH CHECK (
    is_super_admin()
    OR (
      company_id = current_company_id()
      AND "current_role"() = ANY (ARRAY['admin_company'::app_role, 'manager'::app_role])
    )
  );

DROP POLICY IF EXISTS "user_coach_reports_delete" ON public.user_coach_reports;
CREATE POLICY "user_coach_reports_delete"
  ON public.user_coach_reports
  FOR DELETE
  USING (
    is_super_admin()
    OR (
      company_id = current_company_id()
      AND "current_role"() = 'admin_company'::app_role
    )
  );
