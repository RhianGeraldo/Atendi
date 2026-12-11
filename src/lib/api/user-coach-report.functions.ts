/* eslint-disable @typescript-eslint/no-explicit-any */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export interface AuditedConversationItem {
  conversation_id: string;
  contact_name: string;
  contact_phone: string | null;
  unit_name: string | null;
  last_message_at: string | null;
  agent_messages_count: number;
  client_messages_count: number;
  score: number;
  playbook_adherence_pct: number;
  coach_adherence_pct: number | null;
  crm_discipline_pct: number;
  crm_checks: {
    has_real_name: boolean;
    has_unit: boolean;
    has_source: boolean;
    has_opportunity: boolean;
    opportunity_status: string | null;
  };
  stage_stopped: string;
  outcome: "fechou" | "avancou" | "travou" | "perdeu";
  why_not_sold: string;
  strengths: string[];
  mistakes: string[];
  objections_missed: string[];
  followed_coach_suggestions: string[];
  ignored_coach_suggestions: string[];
  suggested_fix: string;
  stage_scores: Array<{ etapa: string; score: number }>;
  had_live_coach: boolean;
  tokens_used: number;
  model_used: string | null;
}

export interface ConsolidatedUserCoachReportData {
  why_not_selling: Array<{
    title: string;
    frequency: string;
    impact: "alto" | "medio" | "baixo";
    detail: string;
  }>;
  coach_adherence_analysis: string;
  playbook_adherence_analysis: string;
  strengths: string[];
  recurring_mistakes: string[];
  stage_averages: Array<{ etapa: string; avg_score: number }>;
  coaching_action_plan: Array<{
    priority: "alta" | "media";
    title: string;
    action: string;
    expected_impact: string;
  }>;
  metrics: {
    conversations_analyzed: number;
    with_live_coach: number;
    outcomes: { fechou: number; avancou: number; travou: number; perdeu: number };
    crm_opportunities_open: number;
    crm_opportunities_won: number;
    crm_opportunities_lost: number;
  };
}

async function assertAuditPermission(userId: string, companyId: string) {
  const { data: caller } = await supabaseAdmin
    .from("profiles")
    .select("id, role, company_id")
    .eq("id", userId)
    .single();

  if (!caller) throw new Error("Usuário não autenticado.");
  if (caller.role === "super_admin") return caller;
  if (caller.company_id !== companyId) throw new Error("Sem permissão para esta empresa.");
  if (caller.role !== "admin_company" && caller.role !== "manager") {
    throw new Error("Apenas administradores e gerentes podem executar a Auditoria IA de equipe.");
  }
  return caller;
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
    throw new Error("A IA retornou um JSON inválido durante a auditoria.");
  }
}

async function callCompanyCoachLlm({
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
    const tokens =
      (json.usage?.prompt_tokens || 0) + (json.usage?.completion_tokens || 0);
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
    const tokens =
      (json.usage?.prompt_tokens || 0) + (json.usage?.completion_tokens || 0);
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

  // Default: OpenRouter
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
      "X-Title": "Atendi Auditoria IA de Vendas",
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
  const tokens =
    (json.usage?.prompt_tokens || 0) + (json.usage?.completion_tokens || 0);
  return { raw: json.choices?.[0]?.message?.content || "{}", model, tokens };
}

/**
 * 1. Lista as conversas reais conduzidas por um usuário no período para auditoria.
 */
export const listUserConversationsForAuditAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      companyId: z.string().uuid(),
      targetUserId: z.string().uuid(),
      periodDays: z.number().int().min(1).max(90).default(7),
      limit: z.number().int().min(1).max(20).default(10),
      unitId: z.string().uuid().nullable().optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertAuditPermission(context.userId, data.companyId);

    const periodEnd = new Date();
    const periodStart = new Date(periodEnd.getTime() - data.periodDays * 24 * 60 * 60 * 1000);
    const startIso = periodStart.toISOString();

    // Buscar mensagens enviadas por este usuário humano no período
    const { data: userMsgs, error: msgErr } = await supabaseAdmin
      .from("messages")
      .select("conversation_id, created_at")
      .eq("sender_type", "agent")
      .eq("sender_id", data.targetUserId)
      .eq("is_internal", false)
      .gte("created_at", startIso)
      .order("created_at", { ascending: false })
      .limit(1200);

    if (msgErr) throw new Error(`Erro ao buscar mensagens do usuário: ${msgErr.message}`);

    const convStats = new Map<string, { count: number; lastAt: string }>();
    for (const m of userMsgs || []) {
      if (!m.conversation_id) continue;
      const prev = convStats.get(m.conversation_id);
      if (!prev) {
        convStats.set(m.conversation_id, { count: 1, lastAt: m.created_at });
      } else {
        prev.count += 1;
        if (m.created_at > prev.lastAt) prev.lastAt = m.created_at;
      }
    }

    const candidateIds = Array.from(convStats.entries())
      .sort((a, b) => (b[1].lastAt > a[1].lastAt ? 1 : -1))
      .slice(0, 60)
      .map(([id]) => id);

    if (candidateIds.length === 0) {
      return {
        periodStart: startIso,
        periodEnd: periodEnd.toISOString(),
        conversations: [],
      };
    }

    // Carregar metadados das conversas (filtrando empresa, sem grupos, e unidade se selecionada)
    let convQuery = supabaseAdmin
      .from("conversations")
      .select(
        "id, channel, status, unit_id, remote_id, last_message_at, contacts!inner(id, name, phone, company_id), units(name)",
      )
      .in("id", candidateIds)
      .eq("contacts.company_id", data.companyId);

    if (data.unitId) {
      convQuery = convQuery.eq("unit_id", data.unitId);
    }

    const { data: rawConvRows, error: convErr } = await convQuery;
    if (convErr) throw new Error(`Erro ao carregar conversas: ${convErr.message}`);

    const convRows = (rawConvRows || []).filter((c: any) => {
      const remoteId = String(c.remote_id || "");
      const phone = String(c.contacts?.phone || "");
      if (remoteId.includes("@g.us") || phone.includes("@g.us") || phone.startsWith("120363")) {
        return false;
      }
      return true;
    });

    const validIds = (convRows || []).map((c: any) => c.id);
    if (validIds.length === 0) {
      return {
        periodStart: startIso,
        periodEnd: periodEnd.toISOString(),
        conversations: [],
      };
    }

    // Verificar quais conversas tiveram resposta real do cliente e quais tiveram IA ao-vivo
    const [{ data: contactMsgs }, { data: coachRows }] = await Promise.all([
      supabaseAdmin
        .from("messages")
        .select("conversation_id")
        .in("conversation_id", validIds)
        .eq("sender_type", "contact")
        .limit(1000),
      supabaseAdmin
        .from("sales_coach_analyses")
        .select("conversation_id")
        .in("conversation_id", validIds)
        .limit(500),
    ]);

    const clientCountMap = new Map<string, number>();
    for (const cm of contactMsgs || []) {
      clientCountMap.set(cm.conversation_id, (clientCountMap.get(cm.conversation_id) || 0) + 1);
    }

    const coachCountMap = new Map<string, number>();
    for (const cr of coachRows || []) {
      coachCountMap.set(cr.conversation_id, (coachCountMap.get(cr.conversation_id) || 0) + 1);
    }

    const eligible = (convRows || [])
      .filter((c: any) => (clientCountMap.get(c.id) || 0) >= 1)
      .sort((a: any, b: any) => {
        const la = convStats.get(a.id)?.lastAt || a.last_message_at || "";
        const lb = convStats.get(b.id)?.lastAt || b.last_message_at || "";
        return lb > la ? 1 : -1;
      })
      .slice(0, data.limit)
      .map((c: any) => ({
        conversation_id: c.id as string,
        contact_name: (c.contacts?.name || c.contacts?.phone || "Cliente") as string,
        contact_phone: (c.contacts?.phone || null) as string | null,
        unit_name: (c.units?.name || null) as string | null,
        status: c.status as string,
        last_message_at: (c.last_message_at || convStats.get(c.id)?.lastAt || null) as string | null,
        agent_messages_count: convStats.get(c.id)?.count || 0,
        client_messages_count: clientCountMap.get(c.id) || 0,
        live_coach_runs: coachCountMap.get(c.id) || 0,
      }));

    return {
      periodStart: startIso,
      periodEnd: periodEnd.toISOString(),
      conversations: eligible,
    };
  });

/**
 * 2. Audita uma conversa individual focando na condução do usuário,
 * aderência ao Playbook/Catálogo, aderência às orientações do IA ao-vivo e disciplina de CRM.
 */
export const auditSingleConversationForUserAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      companyId: z.string().uuid(),
      targetUserId: z.string().uuid(),
      targetUserName: z.string(),
      conversationId: z.string().uuid(),
    }),
  )
  .handler(async ({ data, context }): Promise<AuditedConversationItem> => {
    await assertAuditPermission(context.userId, data.companyId);

    // 1. Buscar conversa, mensagens, sugestões do IA ao-vivo, oportunidade, empresa, playbook e catálogo
    const [
      { data: conv },
      { data: msgs },
      { data: liveCoachHistory },
      { data: companyRow },
      { data: kbRow },
      { data: catalogRows },
    ] = await Promise.all([
      supabaseAdmin
        .from("conversations")
        .select(
          "id, channel, status, unit_id, last_message_at, contacts(id, name, phone, source, unit_id), units(name)",
        )
        .eq("id", data.conversationId)
        .single(),
      supabaseAdmin
        .from("messages")
        .select("id, sender_type, sender_id, content, media_type, transcription, is_internal, created_at, metadata")
        .eq("conversation_id", data.conversationId)
        .eq("is_internal", false)
        .order("created_at", { ascending: false })
        .limit(45),
      supabaseAdmin
        .from("sales_coach_analyses")
        .select("id, structured_data, created_at")
        .eq("conversation_id", data.conversationId)
        .order("created_at", { ascending: true })
        .limit(10),
      supabaseAdmin
        .from("companies")
        .select("name, ai_settings")
        .eq("id", data.companyId)
        .single(),
      (supabaseAdmin as any)
        .from("company_ai_knowledge")
        .select("brand_summary, services_offered, payment_rules, ethics_and_forbidden, global_rules")
        .eq("company_id", data.companyId)
        .maybeSingle(),
      (supabaseAdmin as any)
        .from("company_services_packages")
        .select("name, areas, sessions_count, installment_text, cash_price, bonus_gift, sales_pitch")
        .eq("company_id", data.companyId)
        .eq("is_active", true)
        .order("order_index", { ascending: true })
        .limit(20),
    ]);

    if (!conv) throw new Error("Conversa não encontrada.");
    const contact: any = (conv as any).contacts;
    const aiSettings: any = (companyRow as any)?.ai_settings || {};

    // Oportunidade vinculada ao contato
    let oppRow: any = null;
    if (contact?.id) {
      const { data: opp } = await supabaseAdmin
        .from("opportunities")
        .select("id, title, value, status, stage_id, pipeline_stages(name)")
        .eq("contact_id", contact.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      oppRow = opp;
    }

    // Disciplina de CRM objetiva
    const rawName = String(contact?.name || "").trim();
    const hasRealName =
      rawName.length >= 2 && !/^[\d\s()+-]+$/.test(rawName) && !rawName.startsWith("@");
    const hasUnit = Boolean(conv.unit_id || contact?.unit_id);
    const hasSource = Boolean(contact?.source && String(contact.source).trim().length > 0);
    const hasOpportunity = Boolean(oppRow?.id);
    const crmScoreParts = [hasRealName, hasUnit, hasSource, hasOpportunity];
    const crmDisciplinePct = Math.round(
      (crmScoreParts.filter(Boolean).length / crmScoreParts.length) * 100,
    );

    const chronologicalMsgs = [...(msgs || [])].reverse();
    const agentMsgsCount = chronologicalMsgs.filter(
      (m: any) => m.sender_type === "agent" && m.sender_id === data.targetUserId,
    ).length;
    const clientMsgsCount = chronologicalMsgs.filter((m: any) => m.sender_type === "contact").length;

    // Intercalar sugestões do IA ao-vivo na linha do tempo para avaliar aderência!
    type TimelineItem = { at: string; line: string };
    const timeline: TimelineItem[] = [];

    for (const m of chronologicalMsgs as any[]) {
      const timeStr = new Date(m.created_at).toLocaleString("pt-BR", {
        timeZone: "America/Sao_Paulo",
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
      const text =
        m.media_type === "audio" && m.transcription
          ? `[Áudio transcrito]: ${m.transcription}`
          : String(m.content || `[${m.media_type || "mídia"}]`).slice(0, 500);

      let speaker = "CLIENTE";
      if (m.sender_type === "agent") {
        if (m.sender_id === data.targetUserId) {
          speaker = `VENDEDOR AUDITADO (${data.targetUserName})`;
        } else if (m.metadata?.ai_generated) {
          speaker = "IA AUTOMÁTICA";
        } else {
          speaker = "OUTRO ATENDENTE";
        }
      } else if (m.sender_type === "system") {
        speaker = "SISTEMA";
      }

      timeline.push({ at: m.created_at, line: `[${timeStr}] ${speaker}: ${text}` });
    }

    const validCoachRuns = (liveCoachHistory || []).filter(
      (c: any) => c.structured_data?.tactical_suggestion?.objective || c.structured_data?.tactical_suggestion?.suggested_speech,
    );
    for (const c of validCoachRuns as any[]) {
      const timeStr = new Date(c.created_at).toLocaleString("pt-BR", {
        timeZone: "America/Sao_Paulo",
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
      const sug = c.structured_data?.tactical_suggestion || {};
      const corr = Array.isArray(c.structured_data?.live_corrections)
        ? c.structured_data.live_corrections.map((x: any) => x.message).join(" | ")
        : "";
      timeline.push({
        at: c.created_at,
        line: `[${timeStr}] >>> ORIENTAÇÃO DO IA AO-VIVO: Objetivo="${sug.objective || ""}" | Fala sugerida="${String(sug.suggested_speech || "").slice(0, 300)}"${corr ? ` | Alertas="${corr}"` : ""}`,
      });
    }

    timeline.sort((a, b) => (a.at > b.at ? 1 : -1));
    const transcript = timeline.map((t) => t.line).join("\n");

    // Etapas oficiais do funil de vendas da empresa
    const funnelSteps: Array<{ name: string }> =
      Array.isArray(aiSettings?.sales_coach_funnel_steps) &&
      aiSettings.sales_coach_funnel_steps.length > 0
        ? aiSettings.sales_coach_funnel_steps.map((s: any) => ({ name: s.name || s.title || "Etapa" }))
        : [
            { name: "Abertura & Conexão" },
            { name: "Qualificação & Dor" },
            { name: "Proposta & Valor" },
            { name: "Contorno de Objeções" },
            { name: "Fechamento" },
          ];

    const catalogSummary = (catalogRows || [])
      .map(
        (p: any) =>
          `- ${p.name}: ${p.sessions_count || "?"} sessões | ${p.installment_text || ""}${p.cash_price ? ` | À vista R$ ${p.cash_price}` : ""}${p.bonus_gift ? ` | Bônus: ${p.bonus_gift}` : ""}`,
      )
      .join("\n");

    const playbookText = String(
      aiSettings?.sales_coach_prompt || aiSettings?.sales_playbook || "",
    ).slice(0, 2200);

    const systemPrompt = `Você é um Diretor Comercial e Auditor de Vendas de elite da empresa "${(companyRow as any)?.name || "Clínica"}".
Sua missão é auditar RIGOROSAMENTE a condução comercial do vendedor "${data.targetUserName}" nesta conversa específica — avaliando:
1. Qualidade da condução de vendas (rapport, qualificação, geração de valor, contorno de objeções e fechamento ativo).
2. ADERÊNCIA AO PLAYBOOK E CATÁLOGO OFICIAL (se respeitou regras de pagamento, preços reais, ética e processo).
3. ADERÊNCIA AO IA AO-VIVO (quando houver linhas ">>> ORIENTAÇÃO DO IA AO-VIVO" na transcrição, compare EXATAMENTE se o vendedor seguiu o que o IA ao-vivo mandou nas mensagens seguintes ou se ignorou!).
4. Motivo objetivo de por que a venda fechou, avançou, travou ou perdeu.

=== ETAPAS OFICIAIS DO FUNIL ===
${funnelSteps.map((s, i) => `${i + 1}. ${s.name}`).join("\n")}

=== REGRAS E PLAYBOOK DA EMPRESA ===
${kbRow?.payment_rules ? `PAGAMENTO:\n${kbRow.payment_rules}\n` : ""}${kbRow?.ethics_and_forbidden ? `ÉTICA/PROIBIÇÕES:\n${kbRow.ethics_and_forbidden}\n` : ""}${kbRow?.global_rules ? `REGRAS GERAIS:\n${kbRow.global_rules}\n` : ""}${playbookText ? `PLAYBOOK DO SALES COACH:\n${playbookText}\n` : ""}
=== CATÁLOGO OFICIAL ===
${catalogSummary || "(Catálogo não cadastrado)"}

=== STATUS REAL NO CRM ===
- Nome real salvo: ${hasRealName ? "Sim" : "Não"}
- Unidade vinculada: ${hasUnit ? ((conv as any).units?.name || "Sim") : "Não"}
- Origem do lead: ${hasSource ? contact.source : "Não informada"}
- Oportunidade no CRM: ${hasOpportunity ? `${oppRow.title} (Status: ${oppRow.status}, Etapa: ${oppRow.pipeline_stages?.name || "-"}, Valor: R$ ${oppRow.value || 0})` : "Nenhuma oportunidade criada"}

Retorne EXCLUSIVAMENTE um JSON válido com esta estrutura exata:
{
  "score": 0.0,
  "playbook_adherence_pct": 0,
  "coach_adherence_pct": null,
  "stage_stopped": "Nome da etapa onde travou ou concluiu",
  "outcome": "fechou | avancou | travou | perdeu",
  "why_not_sold": "Explicação curta, direta e objetiva (1 a 2 frases) de por que não vendeu ou como fechou",
  "strengths": ["ponto forte 1"],
  "mistakes": ["erro concreto 1 citando o que faltou fazer"],
  "objections_missed": ["objeção não contornada pelo vendedor, se houver"],
  "followed_coach_suggestions": ["o que o vendedor seguiu das orientações do IA ao-vivo"],
  "ignored_coach_suggestions": ["o que o vendedor ignorou das orientações do IA ao-vivo"],
  "suggested_fix": "Em 1 a 2 frases, exatamente o que o vendedor deveria ter feito/falado para converter",
  "stage_scores": [{ "etapa": "Nome da etapa", "score": 0.0 }]
}
Regras do JSON:
- "score" de 0 a 10 (decimal permitido, ex: 6.5).
- "playbook_adherence_pct" inteiro de 0 a 100.
- "coach_adherence_pct": inteiro de 0 a 100 SE houver pelo menos uma linha ">>> ORIENTAÇÃO DO IA AO-VIVO" na transcrição; caso NÃO haja nenhuma orientação do IA ao-vivo, retorne null.
- "stage_scores": dê nota de 0 a 10 para cada uma das etapas oficiais listadas acima.`;

    const { raw, model, tokens } = await callCompanyCoachLlm({
      aiSettings,
      systemPrompt,
      userPrompt: `Audite a condução de "${data.targetUserName}" nesta conversa:\n\n${transcript}`,
      maxTokens: 1600,
    });

    const parsed = parseJsonFromLlm(raw);
    const outcomeRaw = String(parsed.outcome || "travou").toLowerCase();
    const outcome: AuditedConversationItem["outcome"] =
      outcomeRaw === "fechou" ||
      outcomeRaw === "avancou" ||
      outcomeRaw === "perdeu" ||
      outcomeRaw === "travou"
        ? outcomeRaw
        : "travou";

    return {
      conversation_id: data.conversationId,
      contact_name: contact?.name || contact?.phone || "Cliente",
      contact_phone: contact?.phone || null,
      unit_name: (conv as any).units?.name || null,
      last_message_at: conv.last_message_at || null,
      agent_messages_count: agentMsgsCount,
      client_messages_count: clientMsgsCount,
      score: Math.min(10, Math.max(0, Number(parsed.score) || 0)),
      playbook_adherence_pct: Math.min(
        100,
        Math.max(0, Math.round(Number(parsed.playbook_adherence_pct) || 0)),
      ),
      coach_adherence_pct:
        validCoachRuns.length > 0 && parsed.coach_adherence_pct !== null && parsed.coach_adherence_pct !== undefined
          ? Math.min(100, Math.max(0, Math.round(Number(parsed.coach_adherence_pct) || 0)))
          : null,
      crm_discipline_pct: crmDisciplinePct,
      crm_checks: {
        has_real_name: hasRealName,
        has_unit: hasUnit,
        has_source: hasSource,
        has_opportunity: hasOpportunity,
        opportunity_status: oppRow?.status || null,
      },
      stage_stopped: String(parsed.stage_stopped || "Não identificada"),
      outcome,
      why_not_sold: String(parsed.why_not_sold || ""),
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
            score: Math.min(10, Math.max(0, Number(s.score) || 0)),
          }))
        : [],
      had_live_coach: validCoachRuns.length > 0,
      tokens_used: tokens,
      model_used: model,
    };
  });

/**
 * 3. Consolida as auditorias individuais em um relatório executivo do usuário e salva no banco.
 */
export const consolidateUserCoachReportAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      companyId: z.string().uuid(),
      unitId: z.string().uuid().nullable().optional(),
      targetUserId: z.string().uuid(),
      targetUserName: z.string(),
      periodDays: z.number().int().min(1).max(90),
      periodStart: z.string(),
      periodEnd: z.string(),
      items: z.array(z.any()).min(1),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertAuditPermission(context.userId, data.companyId);

    const items = data.items as AuditedConversationItem[];
    const count = items.length;

    const avgScore =
      Math.round((items.reduce((acc, i) => acc + (i.score || 0), 0) / count) * 10) / 10;
    const avgPlaybook = Math.round(
      items.reduce((acc, i) => acc + (i.playbook_adherence_pct || 0), 0) / count,
    );
    const coachItems = items.filter((i) => typeof i.coach_adherence_pct === "number");
    const avgCoach =
      coachItems.length > 0
        ? Math.round(
            coachItems.reduce((acc, i) => acc + (i.coach_adherence_pct || 0), 0) /
              coachItems.length,
          )
        : null;
    const avgCrm = Math.round(
      items.reduce((acc, i) => acc + (i.crm_discipline_pct || 0), 0) / count,
    );

    // Médias por etapa do funil (normalizando prefixos como "Etapa 1: " para evitar duplicatas)
    const canonicalStageLabel = (raw: string): string => {
      const cleaned = raw
        .trim()
        .replace(/^(?:etapa|fase)\s*\d+\s*[:\-–]\s*/i, "")
        .trim();
      return cleaned || raw.trim();
    };
    const stageMap = new Map<string, { label: string; scores: number[] }>();
    for (const item of items) {
      for (const st of item.stage_scores || []) {
        const label = canonicalStageLabel(st.etapa || "");
        if (!label) continue;
        const normKey = label
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "");
        const prev = stageMap.get(normKey);
        if (prev) {
          prev.scores.push(st.score);
        } else {
          stageMap.set(normKey, { label, scores: [st.score] });
        }
      }
    }
    const stageAverages = Array.from(stageMap.values()).map(({ label, scores }) => ({
      etapa: label,
      avg_score: Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10,
    }));

    const outcomes = {
      fechou: items.filter((i) => i.outcome === "fechou").length,
      avancou: items.filter((i) => i.outcome === "avancou").length,
      travou: items.filter((i) => i.outcome === "travou").length,
      perdeu: items.filter((i) => i.outcome === "perdeu").length,
    };

    // Oportunidades do usuário no período
    const { data: userOpps } = await supabaseAdmin
      .from("opportunities")
      .select("id, status")
      .eq("company_id", data.companyId)
      .eq("owner_id", data.targetUserId)
      .gte("created_at", data.periodStart);

    const oppMetrics = {
      open: (userOpps || []).filter((o: any) => o.status === "open").length,
      won: (userOpps || []).filter((o: any) => o.status === "won").length,
      lost: (userOpps || []).filter((o: any) => o.status === "lost").length,
    };

    const { data: companyRow } = await supabaseAdmin
      .from("companies")
      .select("name, ai_settings")
      .eq("id", data.companyId)
      .single();
    const aiSettings: any = (companyRow as any)?.ai_settings || {};

    const digestForLlm = items.map((i, idx) => ({
      n: idx + 1,
      cliente: i.contact_name,
      nota: i.score,
      aderencia_playbook: `${i.playbook_adherence_pct}%`,
      aderencia_ia_ao_vivo:
        i.coach_adherence_pct !== null ? `${i.coach_adherence_pct}%` : "IA ao-vivo não acionado",
      disciplina_crm: `${i.crm_discipline_pct}%`,
      etapa_parou: i.stage_stopped,
      desfecho: i.outcome,
      motivo_nao_vendeu: i.why_not_sold,
      acertos: i.strengths,
      erros: i.mistakes,
      objecoes_nao_contornadas: i.objections_missed,
      seguiu_ia: i.followed_coach_suggestions,
      ignorou_ia: i.ignored_coach_suggestions,
    }));

    const systemPrompt = `Você é um Diretor Comercial experiente gerando um Relatório Executivo de Auditoria de Vendas para o gestor sobre o vendedor "${data.targetUserName}".
Baseado EXCLUSIVAMENTE nas ${count} conversas auditadas abaixo, sintetize os padrões reais de comportamento do vendedor, responda claramente POR QUE ELE NÃO ESTÁ VENDENDO (ou o que falta para vender mais), avalie se ele segue o Playbook e o IA ao-vivo, e monte um plano prático de coaching 1:1.

Retorne EXCLUSIVAMENTE um JSON válido com esta estrutura:
{
  "overall_status": "excelente | bom | atencao | critico",
  "summary": "Resumo executivo direto (3 a 4 linhas) para o gestor ler em 10 segundos",
  "why_not_selling": [
    { "title": "Gargalo principal", "frequency": "Ex: em 7 de 10 conversas", "impact": "alto | medio | baixo", "detail": "Explicação concreta citando o padrão observado" }
  ],
  "coach_adherence_analysis": "Análise objetiva se o vendedor está seguindo ou ignorando as orientações do IA ao-vivo",
  "playbook_adherence_analysis": "Análise objetiva de aderência ao Playbook, catálogo, ordem de pagamento e etapas do funil",
  "strengths": ["ponto forte recorrente 1", "ponto forte recorrente 2"],
  "recurring_mistakes": ["erro repetitivo 1", "erro repetitivo 2"],
  "coaching_action_plan": [
    { "priority": "alta | media", "title": "Ação de treinamento 1:1", "action": "O que o gestor deve alinhar/treinar com esse vendedor hoje", "expected_impact": "Impacto esperado na conversão" }
  ]
}`;

    const { raw, model, tokens } = await callCompanyCoachLlm({
      aiSettings,
      systemPrompt,
      userPrompt: `Métricas consolidadas de "${data.targetUserName}" (últimos ${data.periodDays} dias):
- Nota média: ${avgScore}/10
- Aderência ao Playbook: ${avgPlaybook}%
- Aderência ao IA ao-vivo: ${avgCoach !== null ? `${avgCoach}% (${coachItems.length} conversas com IA ao-vivo)` : "Nenhuma conversa com IA ao-vivo acionado"}
- Disciplina de CRM: ${avgCrm}%
- Desfechos: ${outcomes.fechou} fechou, ${outcomes.avancou} avançou, ${outcomes.travou} travou, ${outcomes.perdeu} perdeu
- Notas por etapa: ${stageAverages.map((s) => `${s.etapa}: ${s.avg_score}`).join(" | ")}

Detalhes das conversas auditadas:
${JSON.stringify(digestForLlm, null, 2)}`,
      maxTokens: 2000,
    });

    const parsed = parseJsonFromLlm(raw);
    const totalTokens =
      items.reduce((acc, i) => acc + (i.tokens_used || 0), 0) + (tokens || 0);

    const statusRaw = String(parsed.overall_status || "").toLowerCase();
    const overallStatus = ["excelente", "bom", "atencao", "critico"].includes(statusRaw)
      ? statusRaw
      : avgScore >= 8
        ? "excelente"
        : avgScore >= 6.5
          ? "bom"
          : avgScore >= 4.5
            ? "atencao"
            : "critico";

    const reportData: ConsolidatedUserCoachReportData = {
      why_not_selling: Array.isArray(parsed.why_not_selling) ? parsed.why_not_selling : [],
      coach_adherence_analysis: String(parsed.coach_adherence_analysis || ""),
      playbook_adherence_analysis: String(parsed.playbook_adherence_analysis || ""),
      strengths: Array.isArray(parsed.strengths) ? parsed.strengths.map(String) : [],
      recurring_mistakes: Array.isArray(parsed.recurring_mistakes)
        ? parsed.recurring_mistakes.map(String)
        : [],
      stage_averages: stageAverages,
      coaching_action_plan: Array.isArray(parsed.coaching_action_plan)
        ? parsed.coaching_action_plan
        : [],
      metrics: {
        conversations_analyzed: count,
        with_live_coach: coachItems.length,
        outcomes,
        crm_opportunities_open: oppMetrics.open,
        crm_opportunities_won: oppMetrics.won,
        crm_opportunities_lost: oppMetrics.lost,
      },
    };

    const { data: saved, error: saveErr } = await (supabaseAdmin as any)
      .from("user_coach_reports")
      .insert({
        company_id: data.companyId,
        unit_id: data.unitId || null,
        target_user_id: data.targetUserId,
        created_by: context.userId,
        period_days: data.periodDays,
        period_start: data.periodStart,
        period_end: data.periodEnd,
        conversations_analyzed: count,
        avg_score: avgScore,
        playbook_adherence_pct: avgPlaybook,
        coach_adherence_pct: avgCoach,
        crm_discipline_pct: avgCrm,
        overall_status: overallStatus,
        summary: String(parsed.summary || ""),
        report_data: reportData,
        conversation_items: items,
        model_used: model,
        total_tokens: totalTokens,
      })
      .select("*, target_user:profiles!user_coach_reports_target_user_id_fkey(id, name, email, avatar_url, role)")
      .single();

    if (saveErr || !saved) {
      throw new Error(`Erro ao salvar relatório de auditoria: ${saveErr?.message}`);
    }

    return saved;
  });

/**
 * 4. Lista o histórico de relatórios de auditoria IA da empresa.
 */
export const listUserCoachReportsAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      companyId: z.string().uuid(),
      targetUserId: z.string().uuid().nullable().optional(),
      limit: z.number().int().min(1).max(100).default(30),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertAuditPermission(context.userId, data.companyId);

    let query = (supabaseAdmin as any)
      .from("user_coach_reports")
      .select(
        "*, target_user:profiles!user_coach_reports_target_user_id_fkey(id, name, email, avatar_url, role)",
      )
      .eq("company_id", data.companyId)
      .order("created_at", { ascending: false })
      .limit(data.limit);

    if (data.targetUserId) {
      query = query.eq("target_user_id", data.targetUserId);
    }

    const { data: rows, error } = await query;
    if (error) throw new Error(`Erro ao listar relatórios: ${error.message}`);
    return rows || [];
  });

export const deleteUserCoachReportAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      companyId: z.string().uuid(),
      reportId: z.string().uuid(),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertAuditPermission(context.userId, data.companyId);
    const { error } = await (supabaseAdmin as any)
      .from("user_coach_reports")
      .delete()
      .eq("id", data.reportId)
      .eq("company_id", data.companyId);
    if (error) throw new Error(`Erro ao excluir relatório: ${error.message}`);
    return { success: true };
  });

export interface TeamAuditUserOverview {
  user_id: string;
  name: string;
  email: string | null;
  role: string;
  handled_conversations: number;
  live_coach_uses: number;
  live_coach_avg_score: number | null;
  latest_audit_id: string | null;
  latest_audit_at: string | null;
  audit_score: number | null;
  playbook_adherence_pct: number | null;
  coach_adherence_pct: number | null;
  crm_discipline_pct: number | null;
  overall_status: string | null;
  effective_score: number | null;
  score_source: "audit" | "live_coach" | "none";
  compliance_status: "doing_well" | "not_doing" | "pending_audit" | "no_activity";
  compliance_reason: string;
}

/**
 * 5. Visão geral da equipe: nota, quem está fazendo e quem não está fazendo.
 * Cruza auditorias salvas (user_coach_reports) + IA ao-vivo (sales_coach_analyses) + atendimentos reais.
 */
export const getTeamAuditOverviewAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      companyId: z.string().uuid(),
      periodDays: z.number().int().min(1).max(90).default(7),
      unitId: z.string().uuid().nullable().optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertAuditPermission(context.userId, data.companyId);

    const periodStart = new Date(Date.now() - data.periodDays * 86400_000).toISOString();

    const [{ data: profiles, error: profErr }, { data: reports }] = await Promise.all([
      supabaseAdmin
        .from("profiles")
        .select("id, name, email, role, active")
        .eq("company_id", data.companyId)
        .eq("active", true)
        .order("name"),
      (supabaseAdmin as any)
        .from("user_coach_reports")
        .select(
          "id, target_user_id, avg_score, playbook_adherence_pct, coach_adherence_pct, crm_discipline_pct, overall_status, conversations_analyzed, period_days, created_at",
        )
        .eq("company_id", data.companyId)
        .order("created_at", { ascending: false })
        .limit(300),
    ]);

    if (profErr) throw new Error(`Erro ao carregar equipe: ${profErr.message}`);
    const teamProfiles = profiles || [];
    const userIds = teamProfiles.map((p: any) => p.id);

    // Helper para paginar além do limite padrão de 1.000 linhas do PostgREST
    const fetchPaginated = async <T = any>(
      buildQuery: (from: number, to: number) => any,
      maxRows = 6000,
    ): Promise<T[]> => {
      const pageSize = 1000;
      const all: T[] = [];
      for (let offset = 0; offset < maxRows; offset += pageSize) {
        const { data: chunk, error } = await buildQuery(offset, offset + pageSize - 1);
        if (error || !chunk || chunk.length === 0) break;
        all.push(...chunk);
        if (chunk.length < pageSize) break;
      }
      return all;
    };

    // Busca paginada de mensagens enviadas por atendentes humanos + análises do IA ao-vivo no período
    const [agentMsgs, liveAnalyses] = await Promise.all([
      userIds.length > 0
        ? fetchPaginated(
            (from, to) =>
              supabaseAdmin
                .from("messages")
                .select("sender_id, conversation_id, metadata")
                .eq("sender_type", "agent")
                .eq("is_internal", false)
                .in("sender_id", userIds)
                .gte("created_at", periodStart)
                .order("created_at", { ascending: false })
                .range(from, to),
            8000,
          )
        : Promise.resolve([]),
      fetchPaginated(
        (from, to) =>
          supabaseAdmin
            .from("sales_coach_analyses")
            .select("conversation_id, created_by, structured_data, created_at")
            .eq("company_id", data.companyId)
            .gte("created_at", periodStart)
            .order("created_at", { ascending: false })
            .range(from, to),
        5000,
      ),
    ]);

    // Mensagens enviadas por cada usuário no período para saber quem realmente atendeu
    const userConvMap = new Map<string, Set<string>>();

    if (agentMsgs.length > 0) {
      let allowedConvIds: Set<string> | null = null;
      if (data.unitId) {
        const uniqueCids = Array.from(new Set(agentMsgs.map((m: any) => m.conversation_id)));
        allowedConvIds = new Set<string>();
        for (let i = 0; i < uniqueCids.length; i += 400) {
          const slice = uniqueCids.slice(i, i + 400);
          const { data: unitConvs } = await supabaseAdmin
            .from("conversations")
            .select("id")
            .in("id", slice)
            .eq("unit_id", data.unitId);
          for (const c of unitConvs || []) allowedConvIds.add((c as any).id);
        }
      }

      for (const m of agentMsgs) {
        if (!m.sender_id || !m.conversation_id) continue;
        if ((m.metadata as any)?.ai_generated) continue;
        if (allowedConvIds && !allowedConvIds.has(m.conversation_id)) continue;
        if (!userConvMap.has(m.sender_id)) userConvMap.set(m.sender_id, new Set());
        userConvMap.get(m.sender_id)!.add(m.conversation_id);
      }
    }

    // Última auditoria por usuário
    const latestReportByUser = new Map<string, any>();
    for (const r of reports || []) {
      if (r.target_user_id && !latestReportByUser.has(r.target_user_id)) {
        latestReportByUser.set(r.target_user_id, r);
      }
    }

    // Notas e orientações do IA ao-vivo por usuário:
    // 1) Só atribui ao usuário se created_by === uid E ele realmente respondeu nessa conversa
    //    (evita poluir a nota de gerentes/admins que apenas abrem conversas da equipe para fiscalizar).
    // 2) Ignora awaiting_first_reply === true (nota 10 artificial de espera) e score null/vazio.
    // 3) Deduplica a nota por conversation_id (usa a análise mais recente de cada conversa) para
    //    evitar que uma única conversa longa com 10 rodadas domine a média.
    const liveLatestScoreByUserConv = new Map<string, Map<string, number>>();
    const liveUsesByUser = new Map<string, number>();

    for (const a of liveAnalyses) {
      const uid = a.created_by;
      if (!uid || !userIds.includes(uid)) continue;
      // Só conta se o próprio usuário efetivamente atendeu essa conversa
      if (!userConvMap.get(uid)?.has(a.conversation_id)) continue;

      const sd = (a.structured_data as any) || {};
      liveUsesByUser.set(uid, (liveUsesByUser.get(uid) || 0) + 1);

      if (sd.awaiting_first_reply === true) continue;
      if (sd.score !== null && sd.score !== undefined && sd.score !== "") {
        const rawScore = Number(sd.score);
        if (Number.isFinite(rawScore) && rawScore >= 0 && rawScore <= 10) {
          if (!liveLatestScoreByUserConv.has(uid)) {
            liveLatestScoreByUserConv.set(uid, new Map());
          }
          const convMap = liveLatestScoreByUserConv.get(uid)!;
          // Como liveAnalyses já vem ordenado por created_at DESC, o 1º registro é o mais recente
          if (!convMap.has(a.conversation_id)) {
            convMap.set(a.conversation_id, rawScore);
          }
        }
      }
    }

    const usersOverview: TeamAuditUserOverview[] = teamProfiles.map((p: any) => {
      const handled = userConvMap.get(p.id)?.size || 0;
      const liveUses = liveUsesByUser.get(p.id) || 0;
      const liveScores = Array.from(liveLatestScoreByUserConv.get(p.id)?.values() || []);
      const liveAvg =
        liveScores.length > 0
          ? Number((liveScores.reduce((s, n) => s + n, 0) / liveScores.length).toFixed(1))
          : null;

      const latest = latestReportByUser.get(p.id) || null;
      const auditScore = latest ? Number(Number(latest.avg_score || 0).toFixed(1)) : null;
      const playbookPct = latest ? Number(latest.playbook_adherence_pct ?? 0) : null;
      const coachPct =
        latest && latest.coach_adherence_pct !== null && latest.coach_adherence_pct !== undefined
          ? Number(latest.coach_adherence_pct)
          : null;
      const crmPct = latest ? Number(latest.crm_discipline_pct ?? 0) : null;

      const effectiveScore = auditScore !== null ? auditScore : liveAvg;
      const scoreSource: "audit" | "live_coach" | "none" =
        auditScore !== null ? "audit" : liveAvg !== null ? "live_coach" : "none";

      let complianceStatus: "doing_well" | "not_doing" | "pending_audit" | "no_activity" =
        "no_activity";
      let complianceReason = "Sem atendimentos no período";

      if (latest) {
        const goodScore = (auditScore ?? 0) >= 7;
        const goodPlaybook = (playbookPct ?? 0) >= 65;
        const goodCoach = coachPct === null || coachPct >= 60;

        if (goodScore && goodPlaybook && goodCoach) {
          complianceStatus = "doing_well";
          complianceReason = `Auditado: nota ${auditScore?.toFixed(1)} • Playbook ${playbookPct}%${coachPct !== null ? ` • Seguiu IA ${coachPct}%` : ""}`;
        } else {
          complianceStatus = "not_doing";
          const reasons: string[] = [];
          if (!goodScore) reasons.push(`nota ${auditScore?.toFixed(1)}`);
          if (!goodPlaybook) reasons.push(`playbook ${playbookPct}%`);
          if (!goodCoach) reasons.push(`seguiu IA só ${coachPct}%`);
          if ((crmPct ?? 100) < 60) reasons.push(`CRM ${crmPct}%`);
          complianceReason = `Não está executando: ${reasons.join(", ")}`;
        }
      } else if (liveUses > 0 && liveAvg !== null && liveAvg < 6.5) {
        complianceStatus = "not_doing";
        complianceReason = `Nota baixa no IA ao-vivo (${liveAvg.toFixed(1)}) — clique em Auditar para ver o que ignorou`;
      } else if (liveUses > 0) {
        // O sistema gerou orientações, mas só a Auditoria comprova se o vendedor realmente executou
        complianceStatus = "pending_audit";
        complianceReason = `IA gerou ${liveUses} orientação(ões) — falta auditar para confirmar se seguiu`;
      } else if (handled > 0) {
        complianceStatus = "not_doing";
        complianceReason = `Atendeu ${handled} conversa(s) sem abrir o IA ao-vivo`;
      }

      return {
        user_id: p.id,
        name: p.name || p.email || "Usuário",
        email: p.email || null,
        role: p.role || "agent",
        handled_conversations: handled,
        live_coach_uses: liveUses,
        live_coach_avg_score: liveAvg,
        latest_audit_id: latest?.id || null,
        latest_audit_at: latest?.created_at || null,
        audit_score: auditScore,
        playbook_adherence_pct: playbookPct,
        coach_adherence_pct: coachPct,
        crm_discipline_pct: crmPct,
        overall_status: latest?.overall_status || null,
        effective_score: effectiveScore,
        score_source: scoreSource,
        compliance_status: complianceStatus,
        compliance_reason: complianceReason,
      };
    });

    // Ordenação: primeiro "not_doing", depois "pending_audit", depois "doing_well" por maior nota, depois "no_activity"
    const orderRank = { not_doing: 0, pending_audit: 1, doing_well: 2, no_activity: 3 };
    usersOverview.sort((a, b) => {
      if (orderRank[a.compliance_status] !== orderRank[b.compliance_status]) {
        return orderRank[a.compliance_status] - orderRank[b.compliance_status];
      }
      if (a.compliance_status === "not_doing") {
        // Piores notas primeiro
        return (a.effective_score ?? -1) - (b.effective_score ?? -1);
      }
      return (b.effective_score ?? -1) - (a.effective_score ?? -1);
    });

    const scoredUsers = usersOverview.filter((u) => u.effective_score !== null);
    const teamAvgScore =
      scoredUsers.length > 0
        ? Number(
            (
              scoredUsers.reduce((s, u) => s + (u.effective_score || 0), 0) / scoredUsers.length
            ).toFixed(1),
          )
        : null;

    return {
      summary: {
        total_users: usersOverview.length,
        doing_well_count: usersOverview.filter((u) => u.compliance_status === "doing_well").length,
        not_doing_count: usersOverview.filter((u) => u.compliance_status === "not_doing").length,
        pending_audit_count: usersOverview.filter((u) => u.compliance_status === "pending_audit")
          .length,
        no_activity_count: usersOverview.filter((u) => u.compliance_status === "no_activity").length,
        using_live_coach_count: usersOverview.filter((u) => u.live_coach_uses > 0).length,
        audited_count: usersOverview.filter((u) => u.latest_audit_id !== null).length,
        team_avg_score: teamAvgScore,
      },
      users: usersOverview,
    };
  });
