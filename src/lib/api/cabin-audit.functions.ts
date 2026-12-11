/* eslint-disable @typescript-eslint/no-explicit-any */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export interface CabinSessionAuditData {
  summary: string;
  outcome: "fechou" | "avancou" | "travou" | "perdeu";
  stage_stopped: string;
  why_not_sold: string;
  fake_budget_alert: boolean;
  fake_budget_reason: string;
  strengths: string[];
  mistakes: string[];
  objections_missed: string[];
  followed_coach_suggestions: string[];
  ignored_coach_suggestions: string[];
  suggested_fix: string;
  stage_scores: Array<{ etapa: string; score: number }>;
}

export interface CabinSessionItem {
  id: string;
  unit_id: string | null;
  unit_name: string | null;
  applicator_user_id: string | null;
  applicator_name: string;
  applicator_belle_code: string | null;
  client_name: string;
  client_phone: string | null;
  room_name: string | null;
  session_status: string;
  started_at: string | null;
  finished_at: string;
  duration_seconds: number;
  target_minutes: number;
  areas_planned: string[];
  areas_done: string[];
  had_evolution_warning: boolean;
  cycle_phase: string | null;
  ai_suggested_offer: any;
  coach_timeline: Array<{
    timestamp?: string;
    origem?: string;
    etapa?: string;
    modo?: string;
    ofertaTitulo?: string | null;
    oQue?: string | null;
    porQue?: string | null;
    fala?: string;
  }>;
  transcript: string | null;
  audio_drive_url: string | null;
  opportunity_id: string | null;
  opportunity_status: string | null;
  opportunity_value: number | null;
  launched_offer_title: string | null;
  launched_offer_value: number;
  launched_offer_summary: string | null;
  audit_status: string;
  audit_score: number | null;
  coach_adherence_pct: number | null;
  playbook_adherence_pct: number | null;
  fake_budget_alert: boolean;
  audit_data: CabinSessionAuditData | null;
  audited_at: string | null;
}

export interface ApplicatorMetricsRow {
  applicator_key: string;
  applicator_user_id: string | null;
  applicator_name: string;
  applicator_belle_code: string | null;
  unit_names: string[];
  sessions_total: number;
  sessions_audited: number;
  opportunities_launched: number;
  opportunities_won: number;
  opportunities_open: number;
  opportunities_lost: number;
  revenue_won: number;
  revenue_pipeline: number;
  conversion_pct: number;
  avg_score: number | null;
  avg_coach_adherence_pct: number | null;
  avg_playbook_adherence_pct: number | null;
  fake_budget_count: number;
  avg_duration_min: number;
  avg_target_min: number;
  evolution_warnings: number;
  last_session_at: string | null;
}

export interface CabinMetricsOverview {
  totals: {
    sessions_total: number;
    sessions_audited: number;
    opportunities_launched: number;
    opportunities_won: number;
    opportunities_open: number;
    opportunities_lost: number;
    launch_rate_pct: number;
    conversion_pct: number;
    revenue_won: number;
    revenue_pipeline: number;
    avg_ticket_won: number;
    avg_score: number | null;
    avg_coach_adherence_pct: number | null;
    avg_playbook_adherence_pct: number | null;
    fake_budget_count: number;
    avg_duration_min: number;
  };
  applicators: ApplicatorMetricsRow[];
}

async function assertCabinAuditPermission(userId: string, companyId: string) {
  const { data: caller } = await supabaseAdmin
    .from("profiles")
    .select("id, role, company_id")
    .eq("id", userId)
    .single();

  if (!caller) throw new Error("Usuário não autenticado.");
  if (caller.role === "super_admin") return caller;
  if (caller.company_id !== companyId) throw new Error("Sem permissão para esta empresa.");
  if (caller.role !== "admin_company" && caller.role !== "manager") {
    throw new Error("Apenas administradores e gerentes podem acessar a Auditoria de Cabine.");
  }
  return caller;
}

function makeApplicatorKey(row: {
  applicator_user_id?: string | null;
  applicator_belle_code?: string | null;
  applicator_name?: string | null;
}): string {
  if (row.applicator_user_id) return `uid:${row.applicator_user_id}`;
  if (row.applicator_belle_code) return `belle:${row.applicator_belle_code.trim().toLowerCase()}`;
  return `name:${String(row.applicator_name || "aplicadora").trim().toLowerCase()}`;
}

function parseJsonFromLlm(raw: string): any {
  const cleaned = raw
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error("A IA retornou um JSON inválido durante a auditoria da cabine.");
  }
}

async function callCompanyCabinLlm({
  aiSettings,
  systemPrompt,
  userPrompt,
  maxTokens = 1800,
}: {
  aiSettings: any;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
}): Promise<{ raw: string; model: string; tokens: number }> {
  const provider =
    aiSettings?.engines?.sales_coach ||
    aiSettings?.engines?.chatbot ||
    aiSettings?.engines?.text ||
    "openrouter";

  const apiKey = aiSettings?.keys?.[provider];
  if (!apiKey) {
    throw new Error(
      `Chave de API não configurada para o provedor "${provider}" nas configurações de IA da empresa.`,
    );
  }

  const customModel: string | undefined = aiSettings?.sales_coach_model || undefined;

  if (provider === "openai") {
    const model =
      customModel && (!customModel.includes("/") || customModel.startsWith("openai/"))
        ? customModel.replace(/^openai\//, "")
        : "gpt-4o-mini";

    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.25,
        max_tokens: maxTokens,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      }),
    });
    if (!res.ok) throw new Error(`OpenAI Erro ${res.status}: ${await res.text()}`);
    const json = await res.json();
    const tokens = (json.usage?.prompt_tokens || 0) + (json.usage?.completion_tokens || 0);
    return { raw: json.choices?.[0]?.message?.content || "{}", model, tokens };
  }

  if (provider === "groq") {
    const model =
      customModel &&
      !customModel.startsWith("openai/") &&
      !customModel.startsWith("anthropic/") &&
      !customModel.startsWith("google/")
        ? customModel
        : "llama-3.3-70b-versatile";

    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.25,
        max_tokens: maxTokens,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      }),
    });
    if (!res.ok) throw new Error(`Groq Erro ${res.status}: ${await res.text()}`);
    const json = await res.json();
    const tokens = (json.usage?.prompt_tokens || 0) + (json.usage?.completion_tokens || 0);
    return { raw: json.choices?.[0]?.message?.content || "{}", model, tokens };
  }

  if (provider === "gemini" || provider === "google") {
    const model =
      customModel && (customModel.includes("gemini") || !customModel.includes("/"))
        ? customModel.replace(/^google\//, "")
        : "gemini-2.5-flash";

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature: 0.25,
            maxOutputTokens: maxTokens,
            responseMimeType: "application/json",
          },
        }),
      },
    );
    if (!res.ok) throw new Error(`Gemini Erro ${res.status}: ${await res.text()}`);
    const json = await res.json();
    const raw = json.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    const tokens =
      (json.usageMetadata?.promptTokenCount || 0) +
      (json.usageMetadata?.candidatesTokenCount || 0);
    return { raw, model, tokens };
  }

  const model =
    customModel ||
    aiSettings?.models?.sales_coach ||
    aiSettings?.models?.chatbot ||
    "openai/gpt-4o-mini";

  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://atendi.ai",
      "X-Title": "Atendi Auditoria IA Cabine",
    },
    body: JSON.stringify({
      model,
      temperature: 0.25,
      max_tokens: maxTokens,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    }),
  });
  if (!res.ok) throw new Error(`OpenRouter Erro ${res.status}: ${await res.text()}`);
  const json = await res.json();
  const tokens = (json.usage?.prompt_tokens || 0) + (json.usage?.completion_tokens || 0);
  return { raw: json.choices?.[0]?.message?.content || "{}", model, tokens };
}

function classifyAuditStatus(score: number): "excelente" | "bom" | "atencao" | "critico" {
  if (score >= 8) return "excelente";
  if (score >= 6.5) return "bom";
  if (score >= 4.5) return "atencao";
  return "critico";
}

async function hydrateOpportunitiesMap(opportunityIds: string[]) {
  const uniqueIds = Array.from(new Set(opportunityIds.filter(Boolean)));
  const map = new Map<string, { status: string; value: number }>();
  if (uniqueIds.length === 0) return map;

  const { data } = await supabaseAdmin
    .from("opportunities")
    .select("id, status, value")
    .in("id", uniqueIds);

  for (const opp of data || []) {
    map.set(opp.id, {
      status: String(opp.status || "open"),
      value: Number(opp.value || 0),
    });
  }
  return map;
}

// 1. OVERVIEW DE MÉTRICAS E RANKING POR APLICADORA
export const getCabinMetricsOverviewAction = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      companyId: z.string().uuid(),
      unitId: z.string().uuid().nullable().optional(),
      periodDays: z.number().int().min(1).max(180).default(15),
    }),
  )
  .handler(async ({ data }): Promise<CabinMetricsOverview> => {
    const authUser = await requireSupabaseAuth();
    await assertCabinAuditPermission(authUser.id, data.companyId);

    const sinceIso = new Date(Date.now() - data.periodDays * 86400_000).toISOString();

    let query = (supabaseAdmin as any)
      .from("cabin_sessions")
      .select(
        "id, unit_id, unit_name, applicator_user_id, applicator_name, applicator_belle_code, duration_seconds, target_minutes, had_evolution_warning, opportunity_id, launched_offer_value, audit_status, audit_score, coach_adherence_pct, playbook_adherence_pct, fake_budget_alert, finished_at",
      )
      .eq("company_id", data.companyId)
      .gte("finished_at", sinceIso)
      .order("finished_at", { ascending: false })
      .limit(1000);

    if (data.unitId) {
      query = query.eq("unit_id", data.unitId);
    }

    const { data: sessions, error } = await query;
    if (error) throw new Error(error.message);

    const rows: any[] = sessions || [];
    const oppMap = await hydrateOpportunitiesMap(
      rows.map((r) => r.opportunity_id).filter(Boolean),
    );

    const byApp = new Map<
      string,
      {
        applicator_key: string;
        applicator_user_id: string | null;
        applicator_name: string;
        applicator_belle_code: string | null;
        unit_names: Set<string>;
        sessions_total: number;
        sessions_audited: number;
        opportunities_launched: number;
        opportunities_won: number;
        opportunities_open: number;
        opportunities_lost: number;
        revenue_won: number;
        revenue_pipeline: number;
        scores: number[];
        coachPcts: number[];
        playbookPcts: number[];
        fake_budget_count: number;
        durationSecSum: number;
        targetMinSum: number;
        evolution_warnings: number;
        last_session_at: string | null;
      }
    >();

    let totalDurationSec = 0;
    let totalAudited = 0;
    let totalOppLaunched = 0;
    let totalWon = 0;
    let totalOpen = 0;
    let totalLost = 0;
    let totalRevWon = 0;
    let totalRevPipeline = 0;
    let totalFake = 0;
    const allScores: number[] = [];
    const allCoach: number[] = [];
    const allPlaybook: number[] = [];

    for (const r of rows) {
      const key = makeApplicatorKey(r);
      let acc = byApp.get(key);
      if (!acc) {
        acc = {
          applicator_key: key,
          applicator_user_id: r.applicator_user_id || null,
          applicator_name: r.applicator_name || "Aplicadora",
          applicator_belle_code: r.applicator_belle_code || null,
          unit_names: new Set<string>(),
          sessions_total: 0,
          sessions_audited: 0,
          opportunities_launched: 0,
          opportunities_won: 0,
          opportunities_open: 0,
          opportunities_lost: 0,
          revenue_won: 0,
          revenue_pipeline: 0,
          scores: [],
          coachPcts: [],
          playbookPcts: [],
          fake_budget_count: 0,
          durationSecSum: 0,
          targetMinSum: 0,
          evolution_warnings: 0,
          last_session_at: null,
        };
        byApp.set(key, acc);
      }

      if (r.unit_name) acc.unit_names.add(r.unit_name);
      acc.sessions_total += 1;
      acc.durationSecSum += Number(r.duration_seconds || 0);
      acc.targetMinSum += Number(r.target_minutes || 15);
      totalDurationSec += Number(r.duration_seconds || 0);
      if (r.had_evolution_warning) acc.evolution_warnings += 1;
      if (!acc.last_session_at || r.finished_at > acc.last_session_at) {
        acc.last_session_at = r.finished_at;
      }

      const hasOpp = Boolean(r.opportunity_id || Number(r.launched_offer_value || 0) > 0);
      if (hasOpp) {
        acc.opportunities_launched += 1;
        totalOppLaunched += 1;
      }

      if (r.opportunity_id && oppMap.has(r.opportunity_id)) {
        const opp = oppMap.get(r.opportunity_id)!;
        const val = opp.value || Number(r.launched_offer_value || 0);
        if (opp.status === "won") {
          acc.opportunities_won += 1;
          acc.revenue_won += val;
          totalWon += 1;
          totalRevWon += val;
        } else if (opp.status === "lost") {
          acc.opportunities_lost += 1;
          totalLost += 1;
        } else {
          acc.opportunities_open += 1;
          acc.revenue_pipeline += val;
          totalOpen += 1;
          totalRevPipeline += val;
        }
      } else if (hasOpp) {
        const val = Number(r.launched_offer_value || 0);
        acc.opportunities_open += 1;
        acc.revenue_pipeline += val;
        totalOpen += 1;
        totalRevPipeline += val;
      }

      if (r.audit_score != null) {
        const sc = Number(r.audit_score);
        acc.sessions_audited += 1;
        acc.scores.push(sc);
        totalAudited += 1;
        allScores.push(sc);
      }
      if (r.coach_adherence_pct != null) {
        const cp = Number(r.coach_adherence_pct);
        acc.coachPcts.push(cp);
        allCoach.push(cp);
      }
      if (r.playbook_adherence_pct != null) {
        const pp = Number(r.playbook_adherence_pct);
        acc.playbookPcts.push(pp);
        allPlaybook.push(pp);
      }
      if (r.fake_budget_alert) {
        acc.fake_budget_count += 1;
        totalFake += 1;
      }
    }

    const avg = (arr: number[]) =>
      arr.length > 0 ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null;

    const applicators: ApplicatorMetricsRow[] = Array.from(byApp.values())
      .map((a) => ({
        applicator_key: a.applicator_key,
        applicator_user_id: a.applicator_user_id,
        applicator_name: a.applicator_name,
        applicator_belle_code: a.applicator_belle_code,
        unit_names: Array.from(a.unit_names),
        sessions_total: a.sessions_total,
        sessions_audited: a.sessions_audited,
        opportunities_launched: a.opportunities_launched,
        opportunities_won: a.opportunities_won,
        opportunities_open: a.opportunities_open,
        opportunities_lost: a.opportunities_lost,
        revenue_won: Math.round(a.revenue_won * 100) / 100,
        revenue_pipeline: Math.round(a.revenue_pipeline * 100) / 100,
        conversion_pct:
          a.opportunities_launched > 0
            ? Math.round((a.opportunities_won / a.opportunities_launched) * 100)
            : 0,
        avg_score: avg(a.scores),
        avg_coach_adherence_pct: a.coachPcts.length ? Math.round(avg(a.coachPcts)!) : null,
        avg_playbook_adherence_pct: a.playbookPcts.length ? Math.round(avg(a.playbookPcts)!) : null,
        fake_budget_count: a.fake_budget_count,
        avg_duration_min:
          a.sessions_total > 0 ? Math.round(a.durationSecSum / a.sessions_total / 60) : 0,
        avg_target_min:
          a.sessions_total > 0 ? Math.round(a.targetMinSum / a.sessions_total) : 15,
        evolution_warnings: a.evolution_warnings,
        last_session_at: a.last_session_at,
      }))
      .sort((x, y) => y.revenue_won - x.revenue_won || y.sessions_total - x.sessions_total);

    return {
      totals: {
        sessions_total: rows.length,
        sessions_audited: totalAudited,
        opportunities_launched: totalOppLaunched,
        opportunities_won: totalWon,
        opportunities_open: totalOpen,
        opportunities_lost: totalLost,
        launch_rate_pct: rows.length > 0 ? Math.round((totalOppLaunched / rows.length) * 100) : 0,
        conversion_pct:
          totalOppLaunched > 0 ? Math.round((totalWon / totalOppLaunched) * 100) : 0,
        revenue_won: Math.round(totalRevWon * 100) / 100,
        revenue_pipeline: Math.round(totalRevPipeline * 100) / 100,
        avg_ticket_won: totalWon > 0 ? Math.round((totalRevWon / totalWon) * 100) / 100 : 0,
        avg_score: avg(allScores),
        avg_coach_adherence_pct: allCoach.length ? Math.round(avg(allCoach)!) : null,
        avg_playbook_adherence_pct: allPlaybook.length ? Math.round(avg(allPlaybook)!) : null,
        fake_budget_count: totalFake,
        avg_duration_min: rows.length > 0 ? Math.round(totalDurationSec / rows.length / 60) : 0,
      },
      applicators,
    };
  });

// 2. LISTAR SESSÕES PARA DRILL-DOWN E AUDITORIA
export const listApplicatorCabinSessionsAction = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      companyId: z.string().uuid(),
      unitId: z.string().uuid().nullable().optional(),
      applicatorKey: z.string().optional(),
      periodDays: z.number().int().min(1).max(180).default(15),
    }),
  )
  .handler(async ({ data }): Promise<CabinSessionItem[]> => {
    const authUser = await requireSupabaseAuth();
    await assertCabinAuditPermission(authUser.id, data.companyId);

    const sinceIso = new Date(Date.now() - data.periodDays * 86400_000).toISOString();

    let query = (supabaseAdmin as any)
      .from("cabin_sessions")
      .select("*")
      .eq("company_id", data.companyId)
      .gte("finished_at", sinceIso)
      .order("finished_at", { ascending: false })
      .limit(200);

    if (data.unitId) {
      query = query.eq("unit_id", data.unitId);
    }

    const { data: sessions, error } = await query;
    if (error) throw new Error(error.message);

    let rows: any[] = sessions || [];
    if (data.applicatorKey && data.applicatorKey !== "all") {
      rows = rows.filter((r) => makeApplicatorKey(r) === data.applicatorKey);
    }

    const oppMap = await hydrateOpportunitiesMap(
      rows.map((r) => r.opportunity_id).filter(Boolean),
    );

    return rows.map((r) => {
      const opp = r.opportunity_id ? oppMap.get(r.opportunity_id) : null;
      return {
        ...r,
        areas_planned: Array.isArray(r.areas_planned) ? r.areas_planned : [],
        areas_done: Array.isArray(r.areas_done) ? r.areas_done : [],
        coach_timeline: Array.isArray(r.coach_timeline) ? r.coach_timeline : [],
        launched_offer_value: Number(r.launched_offer_value || 0),
        audit_score: r.audit_score != null ? Number(r.audit_score) : null,
        opportunity_status: opp?.status || null,
        opportunity_value: opp?.value ?? null,
      };
    });
  });

// 3. AUDITAR UMA ÚNICA SESSÃO DE CABINE COM IA
export const auditSingleCabinSessionAction = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      companyId: z.string().uuid(),
      sessionId: z.string().uuid(),
    }),
  )
  .handler(async ({ data }): Promise<CabinSessionItem> => {
    const authUser = await requireSupabaseAuth();
    await assertCabinAuditPermission(authUser.id, data.companyId);

    const [{ data: session, error: sessErr }, { data: company }] = await Promise.all([
      (supabaseAdmin as any)
        .from("cabin_sessions")
        .select("*")
        .eq("id", data.sessionId)
        .eq("company_id", data.companyId)
        .single(),
      supabaseAdmin
        .from("companies")
        .select("id, name, ai_settings")
        .eq("id", data.companyId)
        .single(),
    ]);

    if (sessErr || !session) {
      throw new Error("Sessão da cabine não encontrada.");
    }

    const oppMap = await hydrateOpportunitiesMap(
      session.opportunity_id ? [session.opportunity_id] : [],
    );
    const opp = session.opportunity_id ? oppMap.get(session.opportunity_id) : null;

    const timeline = Array.isArray(session.coach_timeline) ? session.coach_timeline : [];
    const timelineTexto =
      timeline.length > 0
        ? timeline
            .map(
              (t: any, idx: number) =>
                `${idx + 1}. [${t.etapa || "gancho"} | ${t.modo || "roteiro"}] Oferta: ${t.ofertaTitulo || "-"} | O quê: ${t.oQue || "-"} | Fala sugerida: "${t.fala || ""}"`,
            )
            .join("\n")
        : "(Nenhuma sugestão do Live Coach registrada nesta sessão)";

    const transcriptTexto = session.transcript?.trim()
      ? session.transcript.trim().slice(0, 12000)
      : "(Transcrição vazia ou microfone não capturou fala durante a sessão)";

    const systemPrompt = `Você é um Auditor Sênior de Vendas Consultivas em Cabine de Depilação a Laser.
Sua missão é auditar a condução comercial da aplicadora durante a sessão presencial comparando:
1. O que o Live Sales Coach (IA) sugeriu na tela (oferta, gancho e falas).
2. O que realmente foi falado na cabine (transcrição do áudio).
3. O orçamento/oportunidade que a aplicadora lançou no CRM ao final.

Atenção especial ao detector de "Orçamento Fake" (fake_budget_alert):
- No sistema da cabine, a aplicadora precisa lançar um orçamento para liberar o botão Finalizar.
- Marque fake_budget_alert = true se houver transcrição relevante na sessão, mas NÃO houver evidência de oferta/conversa comercial compatível com o orçamento lançado no CRM (ou se ela não ofertou nada e lançou algo genérico só para liberar a tela). Se a transcrição estiver totalmente vazia por falha técnica de microfone, marque fake_budget_alert = false e registre a limitação no summary.

Retorne EXCLUSIVAMENTE um JSON válido com a estrutura:
{
  "score": 0.0, // nota de 0 a 10
  "coach_adherence_pct": 0, // 0 a 100: quanto seguiu a oferta e as falas sugeridas pela IA
  "playbook_adherence_pct": 0, // 0 a 100: gancho natural -> aprofundamento -> contorno de objeção -> encaminhamento à recepção
  "outcome": "fechou" | "avancou" | "travou" | "perdeu",
  "stage_stopped": "ex: Gancho | Aprofundamento | Contorno de Objeção | Fechamento na Recepção",
  "why_not_sold": "Explicação objetiva do motivo se não avançou/fechou (ou string vazia se foi ótimo)",
  "fake_budget_alert": false,
  "fake_budget_reason": "",
  "summary": "Resumo executivo de 2 frases sobre a condução na cabine",
  "strengths": ["ponto forte 1"],
  "mistakes": ["erro cometido 1"],
  "objections_missed": ["objeção da cliente que não foi contornada"],
  "followed_coach_suggestions": ["sugestão da IA que ela aplicou"],
  "ignored_coach_suggestions": ["sugestão da IA que ela ignorou"],
  "suggested_fix": "Orientação prática e direta do que falar na próxima vez",
  "stage_scores": [
    { "etapa": "Gancho & Abertura", "score": 0 },
    { "etapa": "Aprofundamento de Necessidade", "score": 0 },
    { "etapa": "Contorno de Objeções", "score": 0 },
    { "etapa": "Encaminhamento / Orçamento", "score": 0 }
  ]
}`;

    const userPrompt = `DADOS DA SESSÃO NA CABINE:
- Aplicadora: ${session.applicator_name}
- Cliente: ${session.client_name}
- Unidade: ${session.unit_name || "N/I"}
- Fase do ciclo da cliente: ${session.cycle_phase || "N/I"}
- Tempo em cabine: ${Math.round(Number(session.duration_seconds || 0) / 60)} min (meta: ${session.target_minutes || 15} min)
- Áreas planejadas: ${(session.areas_planned || []).join(", ") || "N/I"}

SUGESTÕES DO LIVE SALES COACH (O QUE A IA PEDIU):
${timelineTexto}

TRANSCRIÇÃO REAL DA CABINE (O QUE FOI FALADO):
${transcriptTexto}

ORÇAMENTO LANÇADO NO CRM ATENDI:
- Título: ${session.launched_offer_title || "Nenhum"}
- Valor: R$ ${Number(session.launched_offer_value || 0).toFixed(2)}
- Resumo digitado/falado pela aplicadora: ${session.launched_offer_summary || "Nenhum"}
- Status atual da oportunidade no CRM: ${opp?.status || "sem vínculo"} (R$ ${Number(opp?.value || 0).toFixed(2)})`;

    const llmRes = await callCompanyCabinLlm({
      aiSettings: company?.ai_settings,
      systemPrompt,
      userPrompt,
      maxTokens: 1600,
    });

    const parsed = parseJsonFromLlm(llmRes.raw);
    const score = Math.min(10, Math.max(0, Number(parsed.score ?? 0)));
    const coachPct = Math.min(100, Math.max(0, Math.round(Number(parsed.coach_adherence_pct ?? 0))));
    const playbookPct = Math.min(
      100,
      Math.max(0, Math.round(Number(parsed.playbook_adherence_pct ?? 0))),
    );
    const fakeBudgetAlert = Boolean(parsed.fake_budget_alert);
    const auditStatus = classifyAuditStatus(score);

    const auditData: CabinSessionAuditData = {
      summary: String(parsed.summary || ""),
      outcome: ["fechou", "avancou", "travou", "perdeu"].includes(parsed.outcome)
        ? parsed.outcome
        : "avancou",
      stage_stopped: String(parsed.stage_stopped || ""),
      why_not_sold: String(parsed.why_not_sold || ""),
      fake_budget_alert: fakeBudgetAlert,
      fake_budget_reason: String(parsed.fake_budget_reason || ""),
      strengths: Array.isArray(parsed.strengths) ? parsed.strengths.map(String) : [],
      mistakes: Array.isArray(parsed.mistakes) ? parsed.mistakes.map(String) : [],
      objections_missed: Array.isArray(parsed.objections_missed)
        ? parsed.objections_missed.map(String)
        : [],
      followed_coach_suggestions: Array.isArray(parsed.followed_coach_suggestions)
        ? parsed.followed_coach_suggestions.map(String)
        : [],
      ignored_coach_suggestions: Array.isArray(parsed.ignored_coach_suggestions)
        ? parsed.ignored_coach_suggestions.map(String)
        : [],
      suggested_fix: String(parsed.suggested_fix || ""),
      stage_scores: Array.isArray(parsed.stage_scores)
        ? parsed.stage_scores.map((s: any) => ({
            etapa: String(s.etapa || "Etapa"),
            score: Math.min(10, Math.max(0, Number(s.score ?? 0))),
          }))
        : [],
    };

    const nowIso = new Date().toISOString();
    const { data: updated, error: updErr } = await (supabaseAdmin as any)
      .from("cabin_sessions")
      .update({
        audit_status: auditStatus,
        audit_score: score,
        coach_adherence_pct: coachPct,
        playbook_adherence_pct: playbookPct,
        fake_budget_alert: fakeBudgetAlert,
        audit_data: auditData,
        audited_at: nowIso,
        model_used: llmRes.model,
        total_tokens: llmRes.tokens,
        updated_at: nowIso,
      })
      .eq("id", session.id)
      .select("*")
      .single();

    if (updErr) throw new Error(updErr.message);

    return {
      ...updated,
      areas_planned: Array.isArray(updated.areas_planned) ? updated.areas_planned : [],
      areas_done: Array.isArray(updated.areas_done) ? updated.areas_done : [],
      coach_timeline: Array.isArray(updated.coach_timeline) ? updated.coach_timeline : [],
      launched_offer_value: Number(updated.launched_offer_value || 0),
      audit_score: Number(updated.audit_score),
      opportunity_status: opp?.status || null,
      opportunity_value: opp?.value ?? null,
    };
  });

// 4. CONSOLIDAR RELATÓRIO DA APLICADORA NO PERÍODO
export const consolidateApplicatorCoachReportAction = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      companyId: z.string().uuid(),
      unitId: z.string().uuid().nullable().optional(),
      applicatorUserId: z.string().uuid().nullable().optional(),
      applicatorName: z.string().min(1),
      applicatorBelleCode: z.string().nullable().optional(),
      periodDays: z.number().int().min(1).max(180).default(15),
      sessionIds: z.array(z.string().uuid()).min(1),
    }),
  )
  .handler(async ({ data }) => {
    const authUser = await requireSupabaseAuth();
    await assertCabinAuditPermission(authUser.id, data.companyId);

    const [{ data: sessions }, { data: company }] = await Promise.all([
      (supabaseAdmin as any)
        .from("cabin_sessions")
        .select("*")
        .eq("company_id", data.companyId)
        .in("id", data.sessionIds),
      supabaseAdmin
        .from("companies")
        .select("id, ai_settings")
        .eq("id", data.companyId)
        .single(),
    ]);

    const audited = (sessions || []).filter((s: any) => s.audit_score != null);
    if (audited.length === 0) {
      throw new Error("Nenhuma sessão auditada para consolidar.");
    }

    const oppMap = await hydrateOpportunitiesMap(
      audited.map((s: any) => s.opportunity_id).filter(Boolean),
    );

    const avgScore =
      Math.round(
        (audited.reduce((acc: number, s: any) => acc + Number(s.audit_score || 0), 0) /
          audited.length) *
          100,
      ) / 100;
    const avgCoach = Math.round(
      audited.reduce((acc: number, s: any) => acc + Number(s.coach_adherence_pct || 0), 0) /
        audited.length,
    );
    const avgPlaybook = Math.round(
      audited.reduce((acc: number, s: any) => acc + Number(s.playbook_adherence_pct || 0), 0) /
        audited.length,
    );
    const fakeCount = audited.filter((s: any) => s.fake_budget_alert).length;
    const wonCount = audited.filter(
      (s: any) => s.opportunity_id && oppMap.get(s.opportunity_id)?.status === "won",
    ).length;
    const crmConversionPct = Math.round((wonCount / audited.length) * 100);

    const compactItems = audited.map((s: any) => ({
      session_id: s.id,
      client_name: s.client_name,
      finished_at: s.finished_at,
      score: Number(s.audit_score),
      coach_adherence_pct: s.coach_adherence_pct,
      playbook_adherence_pct: s.playbook_adherence_pct,
      fake_budget_alert: Boolean(s.fake_budget_alert),
      crm_status: s.opportunity_id ? oppMap.get(s.opportunity_id)?.status || "open" : "sem_card",
      summary: s.audit_data?.summary || "",
      mistakes: s.audit_data?.mistakes || [],
      strengths: s.audit_data?.strengths || [],
      objections_missed: s.audit_data?.objections_missed || [],
    }));

    const systemPrompt = `Você é um Diretor Comercial de Clínicas de Estética e Depilação a Laser.
Consolide as auditorias individuais das sessões de cabine da aplicadora em um relatório gerencial objetivo.
Retorne EXCLUSIVAMENTE JSON válido:
{
  "summary": "Síntese executiva em 2-3 frases do desempenho da aplicadora na cabine",
  "coach_adherence_analysis": "Análise clara de como ela está seguindo (ou ignorando) as falas e ofertas do Live Coach",
  "playbook_adherence_analysis": "Análise da condução consultiva na maca",
  "why_not_selling": [
    { "title": "Causa principal", "frequency": "ex: 4 de 6 sessões", "impact": "alto" | "medio" | "baixo", "detail": "Detalhe prático" }
  ],
  "strengths": ["ponto forte recorrente"],
  "recurring_mistakes": ["erro recorrente"],
  "coaching_action_plan": [
    { "priority": "alta" | "media", "title": "Ação de treinamento", "action": "Passo concreto para a gerente aplicar no 1:1", "expected_impact": "Impacto esperado na revenda" }
  ]
}`;

    const llmRes = await callCompanyCabinLlm({
      aiSettings: company?.ai_settings,
      systemPrompt,
      userPrompt: `Aplicadora: ${data.applicatorName}
Período: últimos ${data.periodDays} dias
Sessões auditadas: ${audited.length} | Nota média: ${avgScore}/10 | Aderência IA: ${avgCoach}% | Conversão CRM: ${crmConversionPct}% | Alertas Orçamento Fake: ${fakeCount}

AUDITORIAS INDIVIDUAIS:
${JSON.stringify(compactItems, null, 2)}`,
      maxTokens: 1600,
    });

    const parsed = parseJsonFromLlm(llmRes.raw);
    const periodEnd = new Date();
    const periodStart = new Date(periodEnd.getTime() - data.periodDays * 86400_000);

    const { data: savedReport, error } = await (supabaseAdmin as any)
      .from("cabin_coach_reports")
      .insert({
        company_id: data.companyId,
        unit_id: data.unitId || null,
        applicator_user_id: data.applicatorUserId || null,
        applicator_name: data.applicatorName,
        applicator_belle_code: data.applicatorBelleCode || null,
        created_by: authUser.id,
        period_days: data.periodDays,
        period_start: periodStart.toISOString(),
        period_end: periodEnd.toISOString(),
        sessions_analyzed: audited.length,
        avg_score: avgScore,
        playbook_adherence_pct: avgPlaybook,
        coach_adherence_pct: avgCoach,
        crm_conversion_pct: crmConversionPct,
        fake_budget_count: fakeCount,
        overall_status: classifyAuditStatus(avgScore),
        summary: String(parsed.summary || ""),
        report_data: parsed,
        session_items: compactItems,
        model_used: llmRes.model,
        total_tokens: llmRes.tokens,
      })
      .select("*")
      .single();

    if (error) throw new Error(error.message);
    return savedReport;
  });

// 5. LISTAR / EXCLUIR RELATÓRIOS CONSOLIDADOS
export const listCabinCoachReportsAction = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      companyId: z.string().uuid(),
      unitId: z.string().uuid().nullable().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const authUser = await requireSupabaseAuth();
    await assertCabinAuditPermission(authUser.id, data.companyId);

    let query = (supabaseAdmin as any)
      .from("cabin_coach_reports")
      .select("*")
      .eq("company_id", data.companyId)
      .order("created_at", { ascending: false })
      .limit(30);

    if (data.unitId) {
      query = query.eq("unit_id", data.unitId);
    }

    const { data: reports, error } = await query;
    if (error) throw new Error(error.message);
    return reports || [];
  });

export const deleteCabinCoachReportAction = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      companyId: z.string().uuid(),
      reportId: z.string().uuid(),
    }),
  )
  .handler(async ({ data }) => {
    const authUser = await requireSupabaseAuth();
    await assertCabinAuditPermission(authUser.id, data.companyId);

    const { error } = await (supabaseAdmin as any)
      .from("cabin_coach_reports")
      .delete()
      .eq("id", data.reportId)
      .eq("company_id", data.companyId);

    if (error) throw new Error(error.message);
    return { ok: true };
  });
