/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { CopilotAction, CopilotContext } from "../types";

export const playbookActions: CopilotAction[] = [
  {
    name: "consultar_playbook",
    label: "Consultar Procedimentos e Regras no Playbook",
    description:
      "Consulta o Playbook de vendas e suporte oficial da empresa (procedimentos, dúvidas frequentes, formas de pagamento, regras de cancelamento e scripts de negociação).",
    minRole: "agent",
    parameters: {
      type: "object",
      properties: {
        termo_busca: {
          type: "string",
          description:
            "Palavra-chave ou assunto da dúvida (ex: 'clareamento', 'peeling', 'rejuvenescimento', 'reembolso', 'parcelamento').",
        },
        categoria: {
          type: "string",
          enum: ["all", "procedure", "faq", "pricing", "objection_script", "policy"],
          description:
            "Filtrar por categoria do Playbook (ex: 'procedure' para listar todos os procedimentos clínicos, 'objection_script' para objeções). Opcional.",
        },
      },
    },
    execute: async (params: any, context: CopilotContext) => {
      const hasTerm = Boolean(params.termo_busca?.trim());
      const hasCategory = Boolean(params.categoria && params.categoria !== "all");

      let query = supabaseAdmin
        .from("sales_playbook_procedures")
        .select("id, title, category, content, key_points, updated_at")
        .eq("company_id", context.companyId)
        .eq("is_active", true)
        .order("title", { ascending: true })
        .limit(hasTerm || hasCategory ? 20 : 40);

      if (hasCategory) {
        query = query.eq("category", params.categoria);
      }

      if (hasTerm) {
        const term = params.termo_busca.trim();
        query = query.or(`title.ilike.%${term}%,content.ilike.%${term}%,category.ilike.%${term}%`);
      }

      const { data: procedures, error } = await query;
      if (error) return { success: false, message: `Erro ao consultar Playbook: ${error.message}` };

      const list = procedures || [];
      // Se não houve filtro nem termo e há muitos itens, retorna resumo compacto (título + categoria) para não estourar tokens nem cortar itens de P a Z
      const data =
        !hasTerm && !hasCategory && list.length > 12
          ? list.map((p: any) => ({
              id: p.id,
              titulo: p.title,
              categoria: p.category,
              resumo: p.key_points || String(p.content || "").slice(0, 140),
            }))
          : list;

      return {
        success: true,
        message: `${list.length} item(ns) encontrado(s) no Playbook.`,
        data,
      };
    },
  },
  {
    name: "salvar_procedimento_playbook",
    label: "Salvar Novo Procedimento no Playbook",
    description:
      "Cadastra ou atualiza uma regra de negócio, roteiro ou FAQ oficial no Playbook da empresa. Exclusivo para administradores.",
    minRole: "admin_company",
    requiredMenu: "training",
    parameters: {
      type: "object",
      properties: {
        titulo: {
          type: "string",
          description: "Título do tópico ou procedimento (ex: 'Política de Desconto Máximo').",
        },
        categoria: {
          type: "string",
          description: "Categoria do procedimento (ex: 'Vendas', 'Suporte', 'Financeiro').",
        },
        conteudo: { type: "string", description: "Texto completo com as instruções e diretrizes." },
      },
      required: ["titulo", "conteudo"],
    },
    execute: async (params: any, context: CopilotContext) => {
      const { data: created, error } = await supabaseAdmin
        .from("sales_playbook_procedures")
        .insert({
          company_id: context.companyId,
          title: params.titulo.trim(),
          category: params.categoria?.trim() || "Geral",
          content: params.conteudo.trim(),
          is_active: true,
        })
        .select("id, title, category")
        .single();

      if (error) return { success: false, message: `Erro ao salvar no Playbook: ${error.message}` };

      return {
        success: true,
        message: `Procedimento "${created.title}" cadastrado com sucesso no Playbook oficial!`,
        data: created,
      };
    },
  },
  {
    name: "listar_procedimentos",
    label: "Listar Procedimentos do Playbook",
    description:
      "Lista os procedimentos e conteúdos cadastrados no Playbook Comercial com filtros por categoria e busca.",
    minRole: "agent",
    requiredMenu: "training",
    parameters: {
      type: "object",
      properties: {
        busca: { type: "string", description: "Termo de busca no título ou conteúdo." },
        categoria: { type: "string", description: "Categoria do procedimento." },
      },
    },
    execute: async (params: any, context: CopilotContext) => {
      const action = playbookActions.find((a) => a.name === "consultar_playbook");
      if (action) return action.execute({ termo_busca: params.busca || params.categoria }, context);
      return { success: false, message: "Ação não encontrada." };
    },
  },
  {
    name: "salvar_procedimento",
    label: "Salvar Procedimento no Playbook",
    description:
      "Cadastra ou atualiza um procedimento, FAQ, regra de preço ou script comercial no Playbook Oficial da empresa.",
    minRole: "admin_company",
    requiredMenu: "training",
    parameters: {
      type: "object",
      properties: {
        titulo: { type: "string", description: "Título do tópico ou procedimento." },
        categoria: { type: "string", description: "Categoria do procedimento." },
        conteudo: { type: "string", description: "Texto completo com as instruções." },
      },
      required: ["titulo", "conteudo"],
    },
    execute: async (params: any, context: CopilotContext) => {
      const action = playbookActions.find((a) => a.name === "salvar_procedimento_playbook");
      if (action) return action.execute(params, context);
      return { success: false, message: "Ação não encontrada." };
    },
  },
];
