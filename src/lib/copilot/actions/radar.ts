/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { CopilotAction, CopilotContext } from "../types";

export const radarActions: CopilotAction[] = [
  {
    name: "listar_alertas_radar",
    label: "Listar Alertas do Radar de Riscos",
    description:
      "Lista alertas abertos no Radar de Riscos (reclamações, risco de churn, cancelamento, insatisfação crítica) com severidade, resumo da IA e ação sugerida.",
    minRole: "agent",
    requiredMenu: "radar",
    parameters: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["open", "in_progress", "resolved", "all"],
          description: "Status do alerta. Padrão: 'open'.",
        },
        severidade: {
          type: "string",
          enum: ["critical", "high", "medium", "low"],
          description: "Filtrar por severidade (opcional).",
        },
        limite: { type: "number", description: "Quantidade máxima (padrão 10, máx 25)." },
      },
    },
    execute: async (params: any, context: CopilotContext) => {
      const limit = Math.min(Math.max(Number(params.limite) || 10, 1), 25);
      let query = (supabaseAdmin.from("conversation_radar_alerts") as any)
        .select(
          "id, conversation_id, category, severity, status, trigger_message, ai_summary, suggested_action, created_at, contacts(name, phone)",
        )
        .eq("company_id", context.companyId)
        .order("created_at", { ascending: false })
        .limit(limit);

      if (params.status && params.status !== "all") {
        query = query.eq("status", params.status);
      } else if (!params.status) {
        query = query.in("status", ["open", "in_progress"]);
      }

      if (params.severidade) {
        query = query.eq("severity", params.severidade);
      }

      if (!context.hasMatrizAccess && context.unitId) {
        query = query.eq("unit_id", context.unitId);
      }

      const { data, error } = await query;
      if (error) {
        return { success: false, message: `Erro ao listar alertas do Radar: ${error.message}` };
      }

      const list = ((data as any[]) || []).map((a) => ({
        id: a.id,
        conversa_id: a.conversation_id,
        cliente: a.contacts?.name || a.contacts?.phone || "Cliente",
        categoria: a.category,
        severidade: a.severity,
        status: a.status,
        resumo: a.ai_summary || a.trigger_message,
        acao_sugerida: a.suggested_action,
        criado_em: a.created_at,
      }));

      return {
        success: true,
        message: `${list.length} alerta(s) encontrado(s) no Radar de Riscos.`,
        data: list,
      };
    },
  },
  {
    name: "resolver_alerta_radar",
    label: "Marcar Alerta do Radar como Resolvido",
    description:
      "Marca um alerta do Radar de Riscos como resolvido (resolved) após a equipe tratar a situação.",
    minRole: "manager",
    requiredMenu: "radar",
    parameters: {
      type: "object",
      properties: {
        alerta_id: { type: "string", description: "UUID do alerta no Radar de Riscos." },
      },
      required: ["alerta_id"],
    },
    execute: async (params: any, context: CopilotContext) => {
      let updateQuery = (supabaseAdmin.from("conversation_radar_alerts") as any)
        .update({
          status: "resolved",
          resolved_by_user_id: context.userId,
          resolved_at: new Date().toISOString(),
        })
        .eq("id", params.alerta_id)
        .eq("company_id", context.companyId);

      if (!context.hasMatrizAccess && context.unitId) {
        updateQuery = updateQuery.eq("unit_id", context.unitId);
      }

      const { data, error } = await updateQuery.select("id, category, status").maybeSingle();

      if (error) {
        return { success: false, message: `Erro ao resolver alerta: ${error.message}` };
      }
      if (!data) {
        return {
          success: false,
          message: "Alerta não encontrado ou fora do escopo da sua unidade.",
        };
      }

      return {
        success: true,
        message: `Alerta "${data.category}" marcado como resolvido no Radar de Riscos!`,
        data,
      };
    },
  },
];
