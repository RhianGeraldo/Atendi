/* eslint-disable @typescript-eslint/no-explicit-any */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { getUserEffectiveMenus } from "@/lib/permissions";
import type { CopilotContext, CopilotRole } from "@/lib/copilot/types";
import { runCopilotEngine } from "@/lib/copilot/engine";
import { getCopilotProactiveNudges } from "@/lib/copilot/proactive-nudges";

// 1. Ação para processar mensagem e executar ações nativas da plataforma
export const copilotSendMessageAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      companyId: z.string().uuid(),
      messages: z.array(
        z.object({
          role: z.enum(["user", "assistant", "system"]),
          content: z.string(),
        }),
      ),
      currentRoute: z.string().optional(),
      selectedUnitId: z.string().uuid().optional().nullable(),
      screenContext: z.record(z.any()).optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context as any;
    const { companyId, messages, currentRoute, selectedUnitId, screenContext } = data;

    // 1. Carregar perfil completo do usuário autenticado
    const { data: profile, error: profErr } = await supabaseAdmin
      .from("profiles")
      .select(
        "id, name, email, role, department_id, has_matriz_access, custom_role_id, allowed_menus, custom_role:company_roles(id, name, allowed_menus, base_role), user_units(unit_id, role)",
      )
      .eq("id", userId)
      .single();

    if (profErr || !profile) {
      throw new Error("Perfil de usuário não localizado.");
    }

    // 2. Carregar dados da empresa e chaves de IA (ai_settings)
    const { data: company, error: compErr } = await supabaseAdmin
      .from("companies")
      .select("id, name, ai_settings")
      .eq("id", companyId)
      .single();

    if (compErr || !company) {
      throw new Error("Empresa não encontrada.");
    }

    // 3. Determinar unidade de contexto
    let unitName: string | null = null;
    let effectiveUnitId = selectedUnitId || null;

    if (
      !effectiveUnitId &&
      !profile.has_matriz_access &&
      profile.role !== "admin_company" &&
      profile.role !== "super_admin"
    ) {
      const userUnits = (profile.user_units as any[]) || [];
      if (userUnits.length > 0) {
        effectiveUnitId = userUnits[0].unit_id;
      }
    }

    if (effectiveUnitId) {
      const { data: u } = await supabaseAdmin
        .from("units")
        .select("name")
        .eq("id", effectiveUnitId)
        .single();
      if (u?.name) unitName = u.name;
    }

    // 4. Calcular permissões de menus e perfil
    const effectiveMenus = getUserEffectiveMenus(profile as any);
    const userRole = (profile.role || "agent") as CopilotRole;
    const userUnits = ((profile.user_units as any[]) || []).map((u) => u.unit_id);

    // 5. Montar contexto de execução do Copilot
    const copilotContext: CopilotContext = {
      companyId,
      companyName: company.name,
      userId,
      userName: profile.name || "Colaborador",
      userEmail: profile.email || "",
      userRole,
      allowedMenus: effectiveMenus,
      hasMatrizAccess: Boolean(
        profile.has_matriz_access || userRole === "admin_company" || userRole === "super_admin",
      ),
      unitId: effectiveUnitId,
      unitName,
      userUnitIds: userUnits,
    };

    // 6. Executar motor nativo do Copilot
    const result = await runCopilotEngine({
      company,
      context: copilotContext,
      messages,
      currentRoute,
      screenContext,
    });

    return {
      reply: result.reply,
      executedActions: result.executedActions,
      userRole,
      userName: profile.name,
    };
  });

// 2. Ação para obter sugestões rápidas de prompt com base na tela e permissão
export const copilotGetSuggestionsAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      currentRoute: z.string().optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context as any;
    const { currentRoute } = data;

    const { data: profile } = await supabaseAdmin
      .from("profiles")
      .select("role")
      .eq("id", userId)
      .single();

    const role = (profile?.role || "agent") as CopilotRole;
    const isAdmin = role === "admin_company" || role === "super_admin";
    const isManagerOrAdmin = isAdmin || role === "manager";

    if (currentRoute?.startsWith("/todoo")) {
      return isManagerOrAdmin
        ? [
            "Como está o desempenho e o ranking da equipe no Todoo hoje?",
            "Quais leads ainda estão pendentes no meu Meu Dia?",
            "Quero cadastrar um novo contato na minha meta do Todoo",
            "Qual é o meu sonho cadastrado no Quadro dos Sonhos?",
          ]
        : [
            "Quais são os próximos leads pendentes no meu Meu Dia do Todoo?",
            "Como está minha meta de cadastros no Todoo hoje?",
            "Quero cadastrar um novo contato/indicação no Todoo agora",
            "Me ajude a quebrar uma objeção de preço com uma cliente",
          ];
    }

    if (currentRoute?.startsWith("/radar")) {
      return [
        "Liste e resuma os alertas críticos abertos no Radar de Riscos",
        "Sugira uma resposta acolhedora para contornar o alerta mais urgente",
        "Envie um recado no chat da equipe avisando sobre um risco crítico",
        "Quais chamados abertos estão relacionados a reclamações?",
      ];
    }

    if (currentRoute?.startsWith("/tickets")) {
      return [
        "Liste meus chamados abertos mais urgentes",
        "Quero abrir um novo chamado interno para outro setor",
        "Ajude-me a responder um chamado aberto",
        "Envie um recado rápido para a equipe sobre um chamado",
      ];
    }

    if (currentRoute?.startsWith("/marketing") || currentRoute?.startsWith("/campaigns")) {
      return [
        "Quantos leads vieram dos anúncios do Meta Ads nos últimos 7 dias?",
        "Como estão nossas campanhas de disparo em massa recentes?",
        "Quais campanhas promocionais estão vigentes na Base da Empresa hoje?",
        "Qual o resumo das métricas e taxa de conversão desta semana?",
      ];
    }

    if (currentRoute?.startsWith("/training")) {
      return [
        "Quais são as objeções mais comuns dos clientes segundo o Sales Coach?",
        "A cliente disse que está caro — como posso responder sem dar desconto?",
        "Quais campanhas e brindes vigentes posso usar para fechar hoje?",
        "Qual a ordem oficial das formas de pagamento da empresa?",
      ];
    }

    if (currentRoute?.startsWith("/contacts")) {
      return [
        "Busque um contato pelo nome ou telefone para mim",
        "Quais campanhas vigentes posso oferecer para reativar clientes?",
        "Quero cadastrar um novo contato no Todoo para minha meta",
        "Consulte os pacotes e valores no catálogo oficial",
      ];
    }

    if (isManagerOrAdmin) {
      if (currentRoute?.startsWith("/settings")) {
        return [
          "Liste os agentes de IA ativos e seus papéis na empresa",
          "Quais campanhas e regras estão ativas na Base da Empresa hoje?",
          "Como está configurado o SLA de atendimento hoje?",
          "Quais colaboradores estão cadastrados na empresa?",
        ];
      }
      if (currentRoute?.startsWith("/pipeline")) {
        return [
          "Quantas oportunidades temos no funil e qual o valor total?",
          "Quais campanhas vigentes posso usar para destravar leads parados?",
          "Quais são as objeções mais frequentes segundo o Sales Coach?",
          "Adicione uma nova etapa no funil de vendas",
        ];
      }
      return [
        "Como está o desempenho da equipe no Todoo hoje?",
        "Tem algum alerta crítico aberto no Radar de Riscos?",
        "Qual o resumo das métricas e leads de anúncios desta semana?",
        "Quais campanhas estão ativas hoje na Base da Empresa?",
      ];
    }

    // Sugestões para Atendentes
    if (currentRoute?.startsWith("/conversations")) {
      return [
        "Quais campanhas estão ativas hoje e quais são as regras?",
        "A cliente achou caro — me dê uma resposta pronta usando o Sales Coach",
        "Consulte no catálogo os pacotes e valores de depilação a laser",
        "Avisa minha gerente no chat da equipe sobre um atendimento",
      ];
    }

    if (currentRoute?.startsWith("/pipeline")) {
      return [
        "Quais funis e etapas temos disponíveis no CRM?",
        "Crie uma nova oportunidade no funil de vendas",
        "Consulte os pacotes e brindes da campanha vigente",
      ];
    }

    return [
      "Quais são meus próximos leads no Meu Dia do Todoo?",
      "Quais campanhas estão ativas hoje na empresa?",
      "Quais tarefas e chamados pendentes eu tenho hoje?",
      "Me ajude a quebrar uma objeção de cliente",
    ];
  });

// 3. Ação para transcrever áudio gravado pelo usuário via motor Whisper
export const copilotTranscribeAudioAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      companyId: z.string().uuid(),
      audioBase64: z.string().min(1, "Áudio é obrigatório"),
      mimeType: z.string().optional().default("audio/webm"),
    }),
  )
  .handler(async ({ data }) => {
    const { companyId, audioBase64, mimeType } = data;

    // 1. Carregar configurações de IA da empresa
    const { data: company, error: compErr } = await supabaseAdmin
      .from("companies")
      .select("id, name, ai_settings")
      .eq("id", companyId)
      .single();

    if (compErr || !company) {
      throw new Error("Empresa não encontrada.");
    }

    const aiSettings = company.ai_settings || {};

    // 2. Determinar provedor e chave de transcrição
    let provider = aiSettings.engines?.transcription;
    if (!provider || provider === "none") {
      if (aiSettings.keys?.groq) provider = "groq";
      else if (aiSettings.keys?.openai) provider = "openai";
      else if (aiSettings.keys?.openrouter) provider = "openrouter";
      else if (process.env.GROQ_API_KEY) provider = "groq";
      else if (process.env.OPENAI_API_KEY) provider = "openai";
      else provider = "groq";
    }

    let apiKey = aiSettings.keys?.[provider];
    if (!apiKey) {
      if (provider === "groq" && process.env.GROQ_API_KEY) apiKey = process.env.GROQ_API_KEY;
      else if (provider === "openai" && process.env.OPENAI_API_KEY)
        apiKey = process.env.OPENAI_API_KEY;
    }

    if (!apiKey) {
      throw new Error(
        `Nenhuma chave de API configurada para o provedor de transcrição (${provider}). Configure nas Configurações > IA.`,
      );
    }

    // 3. Limpar base64 e detectar formato de áudio
    let cleanBase64 = audioBase64;
    if (cleanBase64.includes(",")) {
      cleanBase64 = cleanBase64.split(",")[1];
    }

    const rawMime = mimeType || "audio/webm";
    let ext = "webm";
    if (rawMime.includes("mp4") || rawMime.includes("m4a")) ext = "mp4";
    else if (rawMime.includes("wav")) ext = "wav";
    else if (rawMime.includes("ogg")) ext = "ogg";
    else if (rawMime.includes("mp3") || rawMime.includes("mpeg")) ext = "mp3";
    else ext = "webm";

    const fileName = `audio.${ext}`;

    // 4. Chamar motor Whisper
    let response: Response;

    if (provider === "openrouter") {
      response = await fetch("https://openrouter.ai/api/v1/audio/transcriptions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "openai/whisper-1",
          input_audio: {
            data: cleanBase64,
            format: ext,
          },
        }),
      });
    } else {
      const buffer = Buffer.from(cleanBase64, "base64");
      const cleanMime = rawMime.split(";")[0];
      const blob = new Blob([buffer], { type: cleanMime });
      const formData = new FormData();
      formData.append("file", blob, fileName);

      let baseUrl = "https://api.groq.com/openai/v1/audio/transcriptions";
      if (provider === "groq") {
        formData.append("model", "whisper-large-v3-turbo");
      } else {
        baseUrl = "https://api.openai.com/v1/audio/transcriptions";
        formData.append("model", "whisper-1");
      }

      formData.append("language", "pt");
      formData.append("response_format", "json");

      response = await fetch(baseUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        body: formData as any,
      });
    }

    if (!response.ok) {
      const err = await response.text();
      console.error(
        "[copilotTranscribeAudioAction] Erro na API de transcrição:",
        response.status,
        err,
      );
      throw new Error(`Falha na API de transcrição (${response.status}): ${err}`);
    }

    const apiData = await response.json();
    const text = (apiData.text || "").trim();

    return {
      success: true,
      text,
      provider,
    };
  });

// 4. Ação para buscar lembretes proativos reais do usuário (Todoo, SLA, Follow-up, Oportunidades e Tarefas)
export const copilotGetProactiveNudgesAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      companyId: z.string().uuid(),
      selectedUnitId: z.string().uuid().optional().nullable(),
    }),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context as any;
    const { companyId, selectedUnitId } = data;

    const { data: profile } = await supabaseAdmin
      .from("profiles")
      .select(
        "id, name, role, has_matriz_access, custom_role_id, allowed_menus, custom_role:company_roles(id, name, allowed_menus, base_role), user_units(unit_id, role)",
      )
      .eq("id", userId)
      .single();

    if (!profile) {
      return { nudges: [], dailyChecklist: [], totalPending: 0, userDream: null };
    }

    const effectiveMenus = getUserEffectiveMenus(profile as any);
    const userRole = (profile.role || "agent") as CopilotRole;
    let effectiveUnitId = selectedUnitId || null;
    if (
      !effectiveUnitId &&
      !profile.has_matriz_access &&
      userRole !== "admin_company" &&
      userRole !== "super_admin"
    ) {
      const userUnits = (profile.user_units as any[]) || [];
      if (userUnits.length > 0) effectiveUnitId = userUnits[0].unit_id;
    }

    return getCopilotProactiveNudges({
      companyId,
      userId,
      userName: profile.name || "Colaborador",
      userRole,
      unitId: effectiveUnitId,
      allowedMenus: effectiveMenus,
    });
  });
