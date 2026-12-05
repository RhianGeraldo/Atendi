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
];
