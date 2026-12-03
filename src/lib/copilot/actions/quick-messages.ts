/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { CopilotAction, CopilotContext } from "../types";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function escapeIlikeExact(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

function normalizeShortcut(raw: unknown): string | null {
  let clean = String(raw || "")
    .trim()
    .replace(/\s+/g, "");
  if (!clean.startsWith("/")) clean = "/" + clean;
  if (clean.length <= 1) return null;
  return clean;
}

export const quickMessagesActions: CopilotAction[] = [
  // ─── Listar mensagens rápidas ─────────────────────────────────────────────
  {
    name: "listar_mensagens_rapidas",
    label: "Listar Mensagens Rápidas",
    description:
      "Lista todos os atalhos de mensagens rápidas cadastrados na empresa (ex: /saudacao, /preco, /horarios). Pode filtrar por texto ou atalho.",
    minRole: "agent",
    parameters: {
      type: "object",
      properties: {
        busca: {
          type: "string",
          description: "Pesquisar por atalho, nome ou texto da mensagem. Opcional.",
        },
      },
    },
    execute: async (params: any, context: CopilotContext) => {
      let query = supabaseAdmin
        .from("quick_messages")
        .select("id, name, shortcut, content, media_url, media_type, folder_id")
        .eq("company_id", context.companyId)
        .order("shortcut", { ascending: true });

      if (params.busca && typeof params.busca === "string" && params.busca.trim()) {
        const q = params.busca.trim();
        query = query.or(`shortcut.ilike.%${q}%,name.ilike.%${q}%,content.ilike.%${q}%`);
      }

      const { data: messages, error } = await query.limit(30);
      if (error) return { success: false, message: `Erro: ${error.message}` };

      return {
        success: true,
        message: `${messages?.length || 0} mensagem(ns) rápida(s) encontrada(s).`,
        data: (messages || []).map((m: any) => ({
          id: m.id,
          atalho: m.shortcut,
          nome: m.name,
          conteudo: m.content,
          possui_midia: !!m.media_url,
        })),
      };
    },
  },

  // ─── Consultar mensagem rápida por atalho ─────────────────────────────────
  {
    name: "consultar_mensagem_rapida",
    label: "Consultar Mensagem Rápida por Atalho",
    description:
      "Recupera o texto completo de uma mensagem rápida pelo atalho (ex: /saudacao). Útil para saber o conteúdo antes de enviar.",
    minRole: "agent",
    parameters: {
      type: "object",
      properties: {
        atalho: {
          type: "string",
          description:
            "O atalho da mensagem (ex: '/saudacao', '/pix', '/preco'). A barra '/' é adicionada automaticamente se não informada.",
        },
      },
      required: ["atalho"],
    },
    execute: async (params: any, context: CopilotContext) => {
      let clean = String(params.atalho).trim();
      if (!clean.startsWith("/")) clean = "/" + clean;

      const { data: msg, error } = await supabaseAdmin
        .from("quick_messages")
        .select("id, name, shortcut, content, media_url, media_type")
        .eq("company_id", context.companyId)
        .ilike("shortcut", escapeIlikeExact(clean))
        .maybeSingle();

      if (error || !msg) {
        return { success: false, message: `Mensagem rápida "${clean}" não encontrada.` };
      }

      return {
        success: true,
        message: `Mensagem rápida ${msg.shortcut} encontrada.`,
        data: {
          id: msg.id,
          atalho: msg.shortcut,
          nome: msg.name,
          conteudo: msg.content,
          media_url: msg.media_url,
          media_type: msg.media_type,
          variaveis_suportadas: [
            "{{cliente}}",
            "{{primeiro_nome}}",
            "{{atendente}}",
            "{{saudacao}}",
            "{{empresa}}",
            "{{unidade}}",
            "{{telefone}}",
            "{{protocolo}}",
            "{{data}}",
            "{{hora}}",
          ],
        },
      };
    },
  },

  // ─── Criar mensagem rápida ────────────────────────────────────────────────
  {
    name: "criar_mensagem_rapida",
    label: "Criar Novo Atalho de Mensagem Rápida",
    description:
      "Cadastra um novo atalho de mensagem rápida para a equipe usar no chat. Suporta variáveis: {{cliente}}, {{primeiro_nome}}, {{atendente}}, {{saudacao}}, {{empresa}}, {{unidade}}, {{telefone}}, {{protocolo}}, {{data}}, {{hora}}.",
    minRole: "manager",
    parameters: {
      type: "object",
      properties: {
        atalho: {
          type: "string",
          description:
            "Atalho que começa com '/' (ex: /tabela-precos, /horarios). A barra é adicionada automaticamente.",
        },
        conteudo: {
          type: "string",
          description:
            "Texto padrão da mensagem. Pode usar variáveis como {{cliente}}, {{atendente}}, etc.",
        },
        nome: {
          type: "string",
          description: "Título descritivo (opcional). Se omitido, usa o atalho.",
        },
      },
      required: ["atalho", "conteudo"],
    },
    execute: async (params: any, context: CopilotContext) => {
      const cleanShortcut = normalizeShortcut(params.atalho);
      if (!cleanShortcut) {
        return { success: false, message: "Defina um atalho válido (ex: /saudacao)." };
      }

      const cleanContent = String(params.conteudo || "").trim();
      if (!cleanContent) {
        return { success: false, message: "O conteúdo da mensagem rápida não pode ficar vazio." };
      }

      const { data: existing } = await supabaseAdmin
        .from("quick_messages")
        .select("id, shortcut")
        .eq("company_id", context.companyId)
        .ilike("shortcut", escapeIlikeExact(cleanShortcut))
        .limit(1);

      if (existing && existing.length > 0) {
        return {
          success: false,
          message: `Já existe uma mensagem rápida com o atalho "${existing[0].shortcut}" (ID: ${existing[0].id}).`,
        };
      }

      const { data, error } = await supabaseAdmin
        .from("quick_messages")
        .insert({
          company_id: context.companyId,
          shortcut: cleanShortcut,
          name: params.nome?.trim() || cleanShortcut,
          content: cleanContent,
        })
        .select("id, shortcut, name, content")
        .single();

      if (error) return { success: false, message: `Erro ao criar: ${error.message}` };

      return {
        success: true,
        message: `Atalho ${data.shortcut} criado com sucesso! ⚡ A equipe já pode usar digitando "${data.shortcut}" no chat.`,
        data,
      };
    },
  },

  // ─── Atualizar mensagem rápida ────────────────────────────────────────────
  {
    name: "atualizar_mensagem_rapida",
    label: "Atualizar Mensagem Rápida",
    description:
      "Edita uma mensagem rápida existente (atalho, nome ou conteúdo). Identifique pelo 'id' (UUID) ou pelo 'atalho_atual' (ex: /preco).",
    minRole: "manager",
    parameters: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "UUID da mensagem rápida (opcional se atalho_atual for informado).",
        },
        atalho_atual: {
          type: "string",
          description:
            "Atalho atual (ex: /preco) para localizar a mensagem se o ID não for informado.",
        },
        atalho: {
          type: "string",
          description: "Novo atalho (ex: /tabela-2026). A barra '/' é adicionada automaticamente.",
        },
        nome: {
          type: "string",
          description: "Novo título descritivo.",
        },
        conteudo: {
          type: "string",
          description: "Novo texto padrão da mensagem.",
        },
      },
    },
    execute: async (params: any, context: CopilotContext) => {
      let existing: { id: string; shortcut: string } | null = null;

      if (params.id) {
        const cleanId = String(params.id).trim();
        if (!UUID_REGEX.test(cleanId)) {
          return {
            success: false,
            message: "ID inválido. Use listar_mensagens_rapidas para obter o UUID.",
          };
        }
        const { data } = await supabaseAdmin
          .from("quick_messages")
          .select("id, shortcut")
          .eq("id", cleanId)
          .eq("company_id", context.companyId)
          .maybeSingle();
        existing = data;
      } else if (params.atalho_atual) {
        const clean = normalizeShortcut(params.atalho_atual);
        if (!clean) return { success: false, message: "Atalho atual inválido." };
        const { data } = await supabaseAdmin
          .from("quick_messages")
          .select("id, shortcut")
          .eq("company_id", context.companyId)
          .ilike("shortcut", escapeIlikeExact(clean));
        if (data && data.length > 1) {
          return {
            success: false,
            message: `Existem ${data.length} mensagens com o atalho "${clean}". Informe o ID exato.`,
          };
        }
        existing = data?.[0] || null;
      } else {
        return { success: false, message: "Informe 'id' ou 'atalho_atual' da mensagem rápida." };
      }

      if (!existing) {
        return { success: false, message: "Mensagem rápida não encontrada nesta empresa." };
      }

      const updates: {
        shortcut?: string;
        name?: string;
        content?: string;
      } = {};

      if (params.atalho !== undefined) {
        const cleanNew = normalizeShortcut(params.atalho);
        if (!cleanNew) return { success: false, message: "Novo atalho inválido." };
        if (cleanNew.toLowerCase() !== existing.shortcut.toLowerCase()) {
          const { data: dup } = await supabaseAdmin
            .from("quick_messages")
            .select("id, shortcut")
            .eq("company_id", context.companyId)
            .ilike("shortcut", escapeIlikeExact(cleanNew))
            .neq("id", existing.id)
            .limit(1);
          if (dup && dup.length > 0) {
            return {
              success: false,
              message: `Já existe outra mensagem rápida com o atalho "${dup[0].shortcut}".`,
            };
          }
        }
        updates.shortcut = cleanNew;
      }

      if (params.nome !== undefined) {
        updates.name = String(params.nome || "").trim() || updates.shortcut || existing.shortcut;
      }

      if (params.conteudo !== undefined) {
        const cleanContent = String(params.conteudo || "").trim();
        if (!cleanContent) {
          return { success: false, message: "O conteúdo da mensagem rápida não pode ficar vazio." };
        }
        updates.content = cleanContent;
      }

      if (Object.keys(updates).length === 0) {
        return {
          success: false,
          message: "Informe ao menos um campo para atualizar (atalho, nome ou conteudo).",
        };
      }

      const { data, error } = await supabaseAdmin
        .from("quick_messages")
        .update(updates)
        .eq("id", existing.id)
        .eq("company_id", context.companyId)
        .select("id, shortcut, name, content")
        .single();

      if (error || !data) {
        return {
          success: false,
          message: `Erro ao atualizar: ${error?.message || "Não encontrada"}`,
        };
      }

      return {
        success: true,
        message: `Mensagem rápida ${data.shortcut} atualizada com sucesso!`,
        data,
      };
    },
  },

  // ─── Excluir mensagem rápida ──────────────────────────────────────────────
  {
    name: "excluir_mensagem_rapida",
    label: "Excluir Mensagem Rápida",
    description:
      "Remove permanentemente uma mensagem rápida da empresa. Identifique pelo 'id' (UUID) ou pelo 'atalho' (ex: /preco).",
    minRole: "manager",
    parameters: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "UUID da mensagem rápida a excluir (opcional se atalho for informado).",
        },
        atalho: {
          type: "string",
          description: "Atalho (ex: /preco) para localizar a mensagem se o ID não for informado.",
        },
      },
    },
    execute: async (params: any, context: CopilotContext) => {
      let existing: { id: string; shortcut: string } | null = null;

      if (params.id) {
        const cleanId = String(params.id).trim();
        if (!UUID_REGEX.test(cleanId)) {
          return {
            success: false,
            message: "ID inválido. Use listar_mensagens_rapidas para obter o UUID.",
          };
        }
        const { data } = await supabaseAdmin
          .from("quick_messages")
          .select("id, shortcut")
          .eq("id", cleanId)
          .eq("company_id", context.companyId)
          .maybeSingle();
        existing = data;
      } else if (params.atalho) {
        const clean = normalizeShortcut(params.atalho);
        if (!clean) return { success: false, message: "Atalho inválido." };
        const { data } = await supabaseAdmin
          .from("quick_messages")
          .select("id, shortcut")
          .eq("company_id", context.companyId)
          .ilike("shortcut", escapeIlikeExact(clean));
        if (data && data.length > 1) {
          return {
            success: false,
            message: `Existem ${data.length} mensagens com o atalho "${clean}". Informe o ID exato.`,
          };
        }
        existing = data?.[0] || null;
      } else {
        return { success: false, message: "Informe 'id' ou 'atalho' da mensagem rápida." };
      }

      if (!existing) {
        return { success: false, message: "Mensagem rápida não encontrada nesta empresa." };
      }

      const { data: deleted, error } = await supabaseAdmin
        .from("quick_messages")
        .delete()
        .eq("id", existing.id)
        .eq("company_id", context.companyId)
        .select("id, shortcut, name")
        .single();

      if (error || !deleted) {
        return {
          success: false,
          message: `Erro ao excluir: ${error?.message || "Não encontrada"}`,
        };
      }

      return {
        success: true,
        message: `Mensagem rápida ${deleted.shortcut} excluída com sucesso.`,
        data: deleted,
      };
    },
  },
];
