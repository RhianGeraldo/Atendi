/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { CopilotAction, CopilotContext } from "../types";

export const aiControlActions: CopilotAction[] = [
  {
    name: "alternar_ia_conversa",
    label: "Ligar ou Desligar IA em uma Conversa",
    description:
      "Ativa ou desativa o atendimento automático da IA em uma conversa específica (e opcionalmente troca o agente de IA responsável).",
    minRole: "agent",
    requiredMenu: "conversations",
    parameters: {
      type: "object",
      properties: {
        conversa_id: { type: "string", description: "UUID da conversa." },
        ativa: { type: "boolean", description: "true para ligar a IA, false para desligar." },
        agente_nome: {
          type: "string",
          description: "Opcional: nome do agente de IA (ex: 'Sofia', 'Helena', 'Alice').",
        },
      },
      required: ["conversa_id", "ativa"],
    },
    execute: async (params: any, context: CopilotContext) => {
      const updatePayload: Record<string, any> = {
        ai_active: Boolean(params.ativa),
      };

      let chosenAgentName: string | null = null;
      if (params.agente_nome && String(params.agente_nome).trim()) {
        const { data: matched } = await supabaseAdmin
          .from("ai_agents")
          .select("id, name")
          .eq("company_id", context.companyId)
          .eq("is_active", true)
          .ilike("name", `%${String(params.agente_nome).trim()}%`)
          .limit(1)
          .maybeSingle();

        if (!matched) {
          return {
            success: false,
            message: `Agente de IA "${params.agente_nome}" não encontrado ou inativo.`,
          };
        }
        updatePayload.ai_agent_id = matched.id;
        chosenAgentName = matched.name;
      }

      const { error } = await supabaseAdmin
        .from("conversations")
        .update(updatePayload)
        .eq("id", params.conversa_id)
        .eq("company_id", context.companyId);

      if (error) {
        return { success: false, message: `Erro ao alterar IA na conversa: ${error.message}` };
      }

      return {
        success: true,
        message: params.ativa
          ? `IA LIGADA na conversa${chosenAgentName ? ` com o agente ${chosenAgentName}` : ""}.`
          : "IA DESLIGADA na conversa (somente humanos responderão agora).",
      };
    },
  },
  {
    name: "listar_agentes_ia",
    label: "Listar Agentes de IA da Empresa",
    description:
      "Lista todos os agentes de IA configurados na empresa com status (ativo/inativo), modelo, papel (role_template) e se é principal/ativo por padrão.",
    minRole: "manager",
    requiredMenu: "settings",
    parameters: { type: "object", properties: {} },
    execute: async (_params: any, context: CopilotContext) => {
      const { data, error } = await (supabaseAdmin.from("ai_agents") as any)
        .select(
          "id, name, description, is_active, is_main_agent, active_by_default, model, provider, role_template, instance_id, unit_id",
        )
        .eq("company_id", context.companyId)
        .order("is_active", { ascending: false })
        .order("name");

      if (error) return { success: false, message: `Erro ao listar agentes IA: ${error.message}` };
      const list = (data as any[]) || [];
      return {
        success: true,
        message: `${list.length} agente(s) de IA encontrado(s).`,
        data: list,
      };
    },
  },
  {
    name: "alternar_status_agente_ia",
    label: "Ativar ou Pausar um Agente de IA",
    description:
      "Ativa ou desativa um agente de IA da empresa (ex: pausar ou religar Sofia, Helena, Alice, Flor).",
    minRole: "admin_company",
    requiredMenu: "settings",
    parameters: {
      type: "object",
      properties: {
        agente_nome_ou_id: { type: "string", description: "Nome ou UUID do agente de IA." },
        ativo: { type: "boolean", description: "true para ativar, false para pausar." },
      },
      required: ["agente_nome_ou_id", "ativo"],
    },
    execute: async (params: any, context: CopilotContext) => {
      const ref = String(params.agente_nome_ou_id || "").trim();
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);
      let query = (supabaseAdmin.from("ai_agents") as any)
        .select("id, name")
        .eq("company_id", context.companyId);
      query = isUuid ? query.eq("id", ref) : query.ilike("name", `%${ref}%`);

      const { data: found } = await query.limit(1).maybeSingle();
      if (!found) {
        return { success: false, message: `Agente de IA "${ref}" não encontrado.` };
      }

      const { error } = await (supabaseAdmin.from("ai_agents") as any)
        .update({ is_active: Boolean(params.ativo), updated_at: new Date().toISOString() })
        .eq("id", found.id)
        .eq("company_id", context.companyId);

      if (error) return { success: false, message: `Erro ao atualizar agente: ${error.message}` };
      return {
        success: true,
        message: `Agente de IA "${found.name}" foi ${params.ativo ? "ATIVADO" : "PAUSADO"} com sucesso!`,
      };
    },
  },
];
