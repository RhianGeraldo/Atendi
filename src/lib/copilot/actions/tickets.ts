/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { CopilotAction, CopilotContext } from "../types";

export const ticketsActions: CopilotAction[] = [
  {
    name: "listar_chamados",
    label: "Listar Chamados / Tickets",
    description:
      "Lista chamados (tickets) abertos ou recentes da empresa/unidade com número, título, status e prioridade.",
    minRole: "agent",
    requiredMenu: "tickets",
    parameters: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["all", "open", "in_progress", "waiting", "resolved", "closed"],
          description: "Filtrar por status do chamado. Padrão: 'open'.",
        },
        limite: { type: "number", description: "Quantidade máxima (padrão 10)." },
      },
    },
    execute: async (params: any, context: CopilotContext) => {
      const limit = Math.min(Math.max(Number(params.limite) || 10, 1), 25);
      let query = supabaseAdmin
        .from("tickets" as any)
        .select("id, ticket_number, title, status, priority, created_at, unit_id")
        .eq("company_id", context.companyId)
        .order("created_at", { ascending: false })
        .limit(limit);

      if (params.status && params.status !== "all") {
        query = query.eq("status", params.status);
      } else if (!params.status) {
        query = query.in("status", ["open", "in_progress", "waiting"]);
      }

      if (!context.hasMatrizAccess && context.unitId) {
        query = query.eq("unit_id", context.unitId);
      }

      const { data, error } = await query;
      if (error) return { success: false, message: `Erro ao listar chamados: ${error.message}` };

      const list = (data as any[]) || [];
      return {
        success: true,
        message: `${list.length} chamado(s) encontrado(s).`,
        data: list,
      };
    },
  },
  {
    name: "abrir_chamado",
    label: "Abrir Novo Chamado / Ticket Interno",
    description:
      "Abre um novo chamado/ticket para o setor responsável (financeiro, suporte, pós-venda, gerência).",
    minRole: "agent",
    requiredMenu: "tickets",
    parameters: {
      type: "object",
      properties: {
        titulo: { type: "string", description: "Assunto curto e claro do chamado." },
        descricao: { type: "string", description: "Detalhes do problema ou solicitação." },
        prioridade: {
          type: "string",
          enum: ["low", "medium", "high", "urgent"],
          description: "Prioridade do chamado. Padrão: 'medium'.",
        },
        contato_id: { type: "string", description: "UUID do contato relacionado (opcional)." },
      },
      required: ["titulo", "descricao"],
    },
    execute: async (params: any, context: CopilotContext) => {
      const { data, error } = await (supabaseAdmin.from("tickets" as any) as any)
        .insert({
          company_id: context.companyId,
          unit_id: context.unitId || null,
          title: String(params.titulo).trim(),
          description: String(params.descricao).trim(),
          priority: params.prioridade || "medium",
          status: "open",
          scope: "internal",
          requester_user_id: context.userId,
          requester_contact_id: params.contato_id || null,
        })
        .select("id, ticket_number, title, status, priority")
        .single();

      if (error) return { success: false, message: `Erro ao abrir chamado: ${error.message}` };

      return {
        success: true,
        message: `Chamado #${(data as any).ticket_number || (data as any).id.slice(0, 6)} "${(data as any).title}" aberto com sucesso!`,
        data,
      };
    },
  },
];
