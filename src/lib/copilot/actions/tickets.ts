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
  {
    name: "responder_chamado",
    label: "Adicionar Nota ou Resposta em Chamado",
    description: "Adiciona uma mensagem ou nota interna em um chamado (ticket) existente.",
    minRole: "agent",
    requiredMenu: "tickets",
    parameters: {
      type: "object",
      properties: {
        ticket_id: { type: "string", description: "UUID do chamado." },
        conteudo: { type: "string", description: "Texto da nota ou resposta." },
        nota_interna: {
          type: "boolean",
          description: "Se true (padrão), salva como nota interna da equipe.",
        },
      },
      required: ["ticket_id", "conteudo"],
    },
    execute: async (params: any, context: CopilotContext) => {
      const { data: ticket } = await (supabaseAdmin.from("tickets" as any) as any)
        .select("id, ticket_number, title, unit_id, assigned_to_user_id, requester_user_id")
        .eq("id", params.ticket_id)
        .eq("company_id", context.companyId)
        .maybeSingle();

      if (!ticket) {
        return { success: false, message: "Chamado não encontrado nesta empresa." };
      }
      if (
        !context.hasMatrizAccess &&
        context.unitId &&
        ticket.unit_id &&
        ticket.unit_id !== context.unitId &&
        ticket.assigned_to_user_id !== context.userId &&
        ticket.requester_user_id !== context.userId
      ) {
        return { success: false, message: "Você não tem acesso a chamados de outra unidade." };
      }

      const { data, error } = await (supabaseAdmin.from("ticket_messages" as any) as any)
        .insert({
          ticket_id: params.ticket_id,
          sender_user_id: context.userId,
          is_internal_note: params.nota_interna !== false,
          content: String(params.conteudo).trim(),
        })
        .select("id, content, created_at")
        .single();

      if (error) {
        return { success: false, message: `Erro ao responder chamado: ${error.message}` };
      }

      return {
        success: true,
        message: `Resposta adicionada ao chamado #${ticket.ticket_number || ticket.id.slice(0, 6)} ("${ticket.title}").`,
        data,
      };
    },
  },
  {
    name: "atualizar_status_chamado",
    label: "Atualizar Status de Chamado",
    description:
      "Atualiza o status de um chamado (ex: em andamento, aguardando, resolvido ou fechado).",
    minRole: "agent",
    requiredMenu: "tickets",
    parameters: {
      type: "object",
      properties: {
        ticket_id: { type: "string", description: "UUID do chamado." },
        status: {
          type: "string",
          enum: ["open", "in_progress", "waiting", "resolved", "closed"],
          description: "Novo status do chamado.",
        },
      },
      required: ["ticket_id", "status"],
    },
    execute: async (params: any, context: CopilotContext) => {
      const nowIso = new Date().toISOString();
      const payload: Record<string, any> = {
        status: params.status,
        updated_at: nowIso,
      };
      if (params.status === "resolved") payload.resolved_at = nowIso;
      if (params.status === "closed") payload.closed_at = nowIso;

      let updateQuery = (supabaseAdmin.from("tickets" as any) as any)
        .update(payload)
        .eq("id", params.ticket_id)
        .eq("company_id", context.companyId);

      if (!context.hasMatrizAccess && context.unitId) {
        updateQuery = updateQuery.or(
          `unit_id.eq.${context.unitId},assigned_to_user_id.eq.${context.userId},requester_user_id.eq.${context.userId}`,
        );
      }

      const { data, error } = await updateQuery
        .select("id, ticket_number, title, status")
        .maybeSingle();

      if (error) {
        return { success: false, message: `Erro ao atualizar status do chamado: ${error.message}` };
      }
      if (!data) {
        return {
          success: false,
          message: "Chamado não encontrado ou fora do escopo da sua unidade.",
        };
      }

      return {
        success: true,
        message: `Chamado #${data.ticket_number || data.id.slice(0, 6)} atualizado para "${data.status}".`,
        data,
      };
    },
  },
];
