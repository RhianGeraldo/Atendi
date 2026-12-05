/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { CopilotAction, CopilotContext } from "../types";

function getBrasiliaBounds() {
  const now = new Date();
  const dateKey = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const [year, month, day] = dateKey.split("-").map(Number);
  const daysInMonth = new Date(year, month, 0).getDate();
  const daysLeftInMonth = Math.max(1, daysInMonth - day + 1);
  return {
    dateKey,
    monthKey: `${year}-${String(month).padStart(2, "0")}`,
    dayStartIso: new Date(`${dateKey}T00:00:00-03:00`).toISOString(),
    monthStartIso: new Date(
      `${year}-${String(month).padStart(2, "0")}-01T00:00:00-03:00`,
    ).toISOString(),
    daysLeftInMonth,
  };
}

export const todooActions: CopilotAction[] = [
  {
    name: "consultar_meta_todoo",
    label: "Consultar Minha Meta e Progresso no Todoo",
    description:
      "Consulta a meta diária/mensal de cadastros de contatos no Todoo do usuário atual, quantos já foram cadastrados hoje e quantos ainda faltam.",
    minRole: "agent",
    requiredMenu: "todoo",
    parameters: {
      type: "object",
      properties: {},
    },
    execute: async (_params: any, context: CopilotContext) => {
      const br = getBrasiliaBounds();
      const [goalRes, capturesRes] = await Promise.all([
        (supabaseAdmin.from("todoo_goals") as any)
          .select("target_contacts, contacts_period")
          .eq("company_id", context.companyId)
          .eq("user_id", context.userId)
          .eq("month_year", br.monthKey)
          .maybeSingle(),
        (supabaseAdmin.from("todoo_referrals") as any)
          .select("id, created_at")
          .eq("company_id", context.companyId)
          .eq("captured_by_user_id", context.userId)
          .gte("created_at", br.monthStartIso),
      ]);

      const captures = (capturesRes.data as any[]) || [];
      const doneMonth = captures.length;
      const doneToday = captures.filter((c) => c.created_at >= br.dayStartIso).length;
      const goal = goalRes.data as any;

      if (!goal || Number(goal.target_contacts) <= 0) {
        return {
          success: true,
          message: `Você cadastrou ${doneToday} contato(s) hoje e ${doneMonth} no mês (sem meta configurada para ${br.monthKey}).`,
          data: { cadastros_hoje: doneToday, cadastros_mes: doneMonth, meta_configurada: false },
        };
      }

      const target = Number(goal.target_contacts);
      const todayTarget =
        goal.contacts_period === "daily"
          ? target
          : Math.ceil(Math.max(0, target - (doneMonth - doneToday)) / br.daysLeftInMonth);
      const missingToday = Math.max(0, todayTarget - doneToday);

      return {
        success: true,
        message:
          missingToday > 0
            ? `Hoje: ${doneToday}/${todayTarget} cadastros (faltam ${missingToday} para bater a meta de hoje). Total no mês: ${doneMonth}.`
            : `Meta de hoje batida! 🎉 ${doneToday}/${todayTarget} cadastros hoje (${doneMonth} no mês).`,
        data: {
          cadastros_hoje: doneToday,
          meta_hoje: todayTarget,
          faltam_hoje: missingToday,
          cadastros_mes: doneMonth,
          periodo_meta: goal.contacts_period,
        },
      };
    },
  },
  {
    name: "cadastrar_contato_todoo",
    label: "Cadastrar Contato/Indicação no Todoo (Conta na Meta)",
    description:
      "Cadastra um novo contato de prospecção ou indicação diretamente no Todoo (tabela todoo_referrals) contabilizando na meta diária/mensal do usuário atual.",
    minRole: "agent",
    requiredMenu: "todoo",
    parameters: {
      type: "object",
      properties: {
        nome: { type: "string", description: "Nome do novo contato/indicado." },
        telefone: { type: "string", description: "Telefone com DDD (ex: 27999998888)." },
        origem: {
          type: "string",
          enum: ["prospeccao", "indicacao"],
          description: "Tipo de cadastro: 'prospeccao' ou 'indicacao'. Padrão: 'prospeccao'.",
        },
        quem_indicou: {
          type: "string",
          description:
            "Nome de quem indicou (obrigatório se origem='indicacao'; opcional em prospecção).",
        },
        servico_interesse: {
          type: "string",
          description:
            "Serviço ou procedimento de interesse (ex: 'Depilação a Laser', 'Micro Day'). Opcional.",
        },
      },
      required: ["nome", "telefone"],
    },
    execute: async (params: any, context: CopilotContext) => {
      const name = String(params.nome || "").trim();
      const rawPhone = String(params.telefone || "").replace(/\D/g, "");
      if (!name || rawPhone.length < 10) {
        return {
          success: false,
          message: "Informe o nome e um telefone válido com DDD (pelo menos 10 dígitos).",
        };
      }

      const phone = rawPhone.startsWith("55") ? rawPhone : `55${rawPhone}`;
      const origin = params.origem === "indicacao" ? "indicacao" : "prospeccao";
      const referrerName =
        String(params.quem_indicou || "").trim() ||
        (origin === "indicacao" ? "Indicação de cliente" : context.userName || "Prospecção Ativa");

      // 1. Garante que o contato existe na tabela contacts
      const { data: existingContact } = await supabaseAdmin
        .from("contacts")
        .select("id")
        .eq("company_id", context.companyId)
        .eq("phone", phone)
        .maybeSingle();

      let contactId = existingContact?.id || null;
      if (!contactId) {
        const { data: createdContact } = await supabaseAdmin
          .from("contacts")
          .insert({
            company_id: context.companyId,
            unit_id: context.unitId || null,
            name,
            phone,
            source: origin === "indicacao" ? "Indicação" : "Prospecção Ativa",
            created_by: context.userId,
          })
          .select("id")
          .single();
        contactId = createdContact?.id || null;
      }

      // 2. Registra em todoo_referrals para contabilizar na meta da consultora
      const { data: referral, error } = await (supabaseAdmin.from("todoo_referrals") as any)
        .insert({
          company_id: context.companyId,
          unit_id: context.unitId || null,
          referrer_name: referrerName,
          referred_contact_id: contactId,
          referred_name: name,
          referred_phone: phone,
          interested_service: params.servico_interesse?.trim() || null,
          captured_by_user_id: context.userId,
          origin,
          status: "pending",
        })
        .select("id, referred_name, referred_phone, origin")
        .single();

      if (error) {
        return { success: false, message: `Erro ao cadastrar no Todoo: ${error.message}` };
      }

      return {
        success: true,
        message: `Contato "${name}" (${phone}) cadastrado no Todoo (${origin}) e contabilizado na sua meta de hoje!`,
        data: referral,
      };
    },
  },
  {
    name: "listar_leads_meu_dia_todoo",
    label: "Listar Leads do Meu Dia no Todoo",
    description:
      "Lista os leads pendentes do Meu Dia no Todoo atribuídos ao usuário atual (campanhas ativas), com nome, telefone, campanha e status.",
    minRole: "agent",
    requiredMenu: "todoo",
    parameters: {
      type: "object",
      properties: {
        limite: { type: "number", description: "Máximo de leads a retornar (padrão 10, máx 25)." },
        apenas_sem_contato_hoje: {
          type: "boolean",
          description: "Se true (padrão), mostra primeiro leads ainda não contatados hoje.",
        },
      },
    },
    execute: async (params: any, context: CopilotContext) => {
      const br = getBrasiliaBounds();
      const limit = Math.min(Math.max(Number(params.limite) || 10, 1), 25);
      const { data, error } = await (supabaseAdmin.from("todoo_leads") as any)
        .select(
          "id, contact_name, contact_phone, status, last_interaction_at, callback_scheduled_at, outcome_notes, campaign:todoo_campaigns!inner(title, status)",
        )
        .eq("company_id", context.companyId)
        .eq("assigned_user_id", context.userId)
        .eq("campaign.status", "active")
        .in("status", ["pending", "contacted", "quoted", "callback"])
        .order("sla_deadline", { ascending: true, nullsFirst: false })
        .limit(100);

      if (error)
        return { success: false, message: `Erro ao listar leads do Todoo: ${error.message}` };

      let rows = (data as any[]) || [];
      if (params.apenas_sem_contato_hoje !== false) {
        const notToday = rows.filter(
          (r) => !r.last_interaction_at || r.last_interaction_at < br.dayStartIso,
        );
        if (notToday.length > 0) rows = notToday;
      }

      const slice = rows.slice(0, limit).map((r) => ({
        id: r.id,
        nome: r.contact_name,
        telefone: r.contact_phone,
        status: r.status,
        campanha: r.campaign?.title || null,
        ultimo_contato: r.last_interaction_at,
        retorno_agendado: r.callback_scheduled_at,
      }));

      return {
        success: true,
        message: `${rows.length} lead(s) pendente(s) no Meu Dia (exibindo ${slice.length}).`,
        data: slice,
      };
    },
  },
  {
    name: "registrar_interacao_lead_todoo",
    label: "Registrar Contato/Status em Lead do Todoo",
    description:
      "Atualiza o status e registra uma interação/observação em um lead do Meu Dia no Todoo (ex: contatado, orçado, agendou retorno, ganhou ou perdeu).",
    minRole: "agent",
    requiredMenu: "todoo",
    parameters: {
      type: "object",
      properties: {
        lead_id: { type: "string", description: "UUID do lead no Todoo." },
        status: {
          type: "string",
          enum: ["contacted", "quoted", "callback", "won", "lost"],
          description: "Novo status do lead.",
        },
        observacao: { type: "string", description: "Anotação curta sobre o contato realizado." },
        retorno_em: {
          type: "string",
          description: "Data/hora ISO para callback se status='callback' (opcional).",
        },
      },
      required: ["lead_id", "status"],
    },
    execute: async (params: any, context: CopilotContext) => {
      const nowIso = new Date().toISOString();
      const updatePayload: Record<string, any> = {
        status: params.status,
        last_interaction_at: nowIso,
        updated_at: nowIso,
      };
      if (params.observacao) updatePayload.outcome_notes = String(params.observacao).trim();
      if (params.retorno_em) updatePayload.callback_scheduled_at = params.retorno_em;
      if (params.status === "won") {
        updatePayload.won_at = nowIso;
        updatePayload.completed_at = nowIso;
      } else if (params.status === "lost") {
        updatePayload.lost_at = nowIso;
        updatePayload.completed_at = nowIso;
      }

      let updateQuery = (supabaseAdmin.from("todoo_leads") as any)
        .update(updatePayload)
        .eq("id", params.lead_id)
        .eq("company_id", context.companyId);

      // Atendentes só podem atualizar leads atribuídos a eles mesmos
      if (context.userRole === "agent") {
        updateQuery = updateQuery.eq("assigned_user_id", context.userId);
      }

      const { data, error } = await updateQuery.select("id, contact_name, status").maybeSingle();

      if (error) return { success: false, message: `Erro ao atualizar lead: ${error.message}` };
      if (!data) {
        return {
          success: false,
          message: "Lead não encontrado ou não está atribuído a você.",
        };
      }

      return {
        success: true,
        message: `Lead "${data.contact_name}" atualizado para "${data.status}" no Todoo!`,
        data,
      };
    },
  },
  {
    name: "consultar_meu_sonho_todoo",
    label: "Consultar Quadro dos Sonhos (Todoo)",
    description:
      "Consulta os sonhos e metas pessoais cadastrados pelo usuário atual no Quadro dos Sonhos do Todoo.",
    minRole: "agent",
    requiredMenu: "todoo",
    parameters: { type: "object", properties: {} },
    execute: async (_params: any, context: CopilotContext) => {
      const { data, error } = await (supabaseAdmin.from("todoo_dreams") as any)
        .select("id, title, target_value, category, status, is_featured, notes")
        .eq("company_id", context.companyId)
        .eq("user_id", context.userId)
        .order("is_featured", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(10);

      if (error) return { success: false, message: `Erro ao consultar sonhos: ${error.message}` };
      const list = (data as any[]) || [];
      return {
        success: true,
        message:
          list.length > 0
            ? `${list.length} sonho(s) encontrado(s) no seu Quadro dos Sonhos.`
            : "Você ainda não cadastrou sonhos no Quadro dos Sonhos do Todoo.",
        data: list,
      };
    },
  },
  {
    name: "resumo_equipe_todoo",
    label: "Resumo e Ranking da Equipe no Todoo",
    description:
      "Mostra o desempenho de hoje da equipe no Todoo (cadastros de hoje vs meta e leads trabalhados vs pendentes por consultora). Exclusivo para gerentes e admins.",
    minRole: "manager",
    requiredMenu: "todoo",
    parameters: { type: "object", properties: {} },
    execute: async (_params: any, context: CopilotContext) => {
      const br = getBrasiliaBounds();
      const db = supabaseAdmin as any;
      const [profilesRes, goalsRes, capturesRes, leadsRes] = await Promise.all([
        db
          .from("profiles")
          .select("id, name, role")
          .eq("company_id", context.companyId)
          .order("name"),
        db
          .from("todoo_goals")
          .select("user_id, target_contacts, contacts_period")
          .eq("company_id", context.companyId)
          .eq("month_year", br.monthKey),
        db
          .from("todoo_referrals")
          .select("captured_by_user_id, created_at")
          .eq("company_id", context.companyId)
          .gte("created_at", br.monthStartIso),
        (() => {
          let q = db
            .from("todoo_leads")
            .select(
              "assigned_user_id, status, last_interaction_at, campaign:todoo_campaigns!inner(status)",
            )
            .eq("company_id", context.companyId)
            .eq("campaign.status", "active")
            .or(
              `status.in.(pending,contacted,quoted,callback),last_interaction_at.gte.${br.dayStartIso}`,
            )
            .limit(1000);
          if (!context.hasMatrizAccess && context.unitId) q = q.eq("unit_id", context.unitId);
          return q;
        })(),
      ]);

      const nameMap = new Map<string, string>();
      for (const p of (profilesRes.data as any[]) || []) nameMap.set(p.id, p.name || "Sem nome");

      const stats = new Map<
        string,
        {
          nome: string;
          cadastros_hoje: number;
          cadastros_mes: number;
          leads_trabalhados_hoje: number;
          leads_pendentes: number;
        }
      >();
      const ensure = (uid: string) => {
        if (!stats.has(uid)) {
          stats.set(uid, {
            nome: nameMap.get(uid) || "Colaborador",
            cadastros_hoje: 0,
            cadastros_mes: 0,
            leads_trabalhados_hoje: 0,
            leads_pendentes: 0,
          });
        }
        return stats.get(uid)!;
      };

      for (const g of (goalsRes.data as any[]) || []) if (g.user_id) ensure(g.user_id);
      for (const c of (capturesRes.data as any[]) || []) {
        if (!c.captured_by_user_id) continue;
        const s = ensure(c.captured_by_user_id);
        s.cadastros_mes += 1;
        if (c.created_at >= br.dayStartIso) s.cadastros_hoje += 1;
      }
      for (const l of (leadsRes.data as any[]) || []) {
        if (!l.assigned_user_id) continue;
        const s = ensure(l.assigned_user_id);
        if (l.last_interaction_at && l.last_interaction_at >= br.dayStartIso) {
          s.leads_trabalhados_hoje += 1;
        } else if (["pending", "contacted", "quoted", "callback"].includes(l.status)) {
          s.leads_pendentes += 1;
        }
      }

      const ranking = Array.from(stats.values()).sort(
        (a, b) =>
          b.leads_trabalhados_hoje +
          b.cadastros_hoje -
          (a.leads_trabalhados_hoje + a.cadastros_hoje),
      );

      return {
        success: true,
        message: `Resumo do Todoo de hoje para ${ranking.length} colaborador(es).`,
        data: ranking.slice(0, 20),
      };
    },
  },
];
