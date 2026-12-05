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
];
