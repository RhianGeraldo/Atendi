/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { getCompanyPlaybookSummary } from "@/lib/api/training.functions";
import type { McpContext, McpToolDefinition } from "../types";

const DEFAULT_SALES_COACH_STEPS = [
  {
    id: "step_1",
    title: "Abordagem & Conexão",
    description: "Acolha o lead, identifique origem/interesse e abra o diálogo.",
  },
  {
    id: "step_2",
    title: "Descoberta & Qualificação",
    description: "Entenda a necessidade, urgência, contexto e perfil do cliente.",
  },
  {
    id: "step_3",
    title: "Apresentação de Valor",
    description: "Conecte a oferta e diferenciais do Playbook à necessidade do cliente.",
  },
  {
    id: "step_4",
    title: "Proposta & Objeções",
    description: "Ancore valor, apresente condições comerciais e contorne objeções.",
  },
  {
    id: "step_5",
    title: "Fechamento da Venda",
    description: "Conduza para decisão final, envio do link/pagamento ou confirmação do pedido.",
  },
];

export const playbookTools: McpToolDefinition[] = [
  {
    name: "consultar_playbook",
    description:
      "Retorna a base de conhecimento consolidada do Playbook Comercial da empresa (procedimentos, explicações técnicas, regras de preço e scripts de contorno de objeções).",
    inputSchema: {
      type: "object",
      properties: {},
    },
    handler: async (_args: any, context: McpContext) => {
      const summary = await getCompanyPlaybookSummary(context.companyId);
      return {
        empresa: context.companyName,
        playbook_resumo:
          summary || "Nenhum procedimento cadastrado no Playbook da empresa até o momento.",
      };
    },
  },
  {
    name: "listar_procedimentos",
    description:
      "Lista os procedimentos e conteúdos cadastrados no Playbook Comercial com filtros por categoria.",
    inputSchema: {
      type: "object",
      properties: {
        categoria: {
          type: "string",
          description:
            "Categoria: 'all', 'procedure' (procedimentos/serviços), 'faq' (perguntas frequentes), 'pricing' (preços e condições), 'objection_script' (scripts de objeção), 'policy' (políticas).",
          enum: ["all", "procedure", "faq", "pricing", "objection_script", "policy"],
        },
        busca: {
          type: "string",
          description: "Palavra-chave para pesquisar no título ou conteúdo.",
        },
      },
    },
    handler: async (args: any, context: McpContext) => {
      let query = supabaseAdmin
        .from("sales_playbook_procedures")
        .select("id, title, category, content, key_points, target_audience, is_active, updated_at")
        .eq("company_id", context.companyId)
        .order("title", { ascending: true });

      if (args?.categoria && args.categoria !== "all") {
        query = query.eq("category", args.categoria);
      }

      if (args?.busca && typeof args.busca === "string" && args.busca.trim()) {
        const term = args.busca.trim();
        query = query.or(`title.ilike.%${term}%,content.ilike.%${term}%`);
      }

      const { data: procs, error } = await query;
      if (error) {
        throw new Error(`Erro ao listar procedimentos: ${error.message}`);
      }

      return {
        total: procs?.length || 0,
        procedimentos: procs || [],
      };
    },
  },
  {
    name: "salvar_procedimento",
    description:
      "Cadastra ou atualiza um procedimento, FAQ, regra de preço ou script comercial no Playbook Oficial da empresa. Exclusivo para administradores.",
    security: {
      requiredMenu: "training",
      minRole: "admin_company",
      isWriteAction: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        procedimento_id: {
          type: "string",
          description:
            "ID do procedimento caso queira atualizar um existente. Deixe vazio para criar um novo.",
        },
        titulo: {
          type: "string",
          description:
            "Título do procedimento ou tópico (ex: 'Harmonização Facial', 'Formas de Pagamento e Parcelamento').",
        },
        conteudo: {
          type: "string",
          description: "Explicação detalhada, passo a passo ou script comercial.",
        },
        categoria: {
          type: "string",
          description: "Categoria do item.",
          enum: ["procedure", "faq", "pricing", "objection_script", "policy"],
          default: "procedure",
        },
        pontos_chave: {
          type: "array",
          items: { type: "string" },
          description: "Lista de benefícios principais, diferenciais ou gatilhos mentais.",
        },
        publico_alvo: {
          type: "string",
          description: "Indicação ou público recomendado (opcional).",
        },
      },
      required: ["titulo", "conteudo"],
    },
    handler: async (args: any, context: McpContext) => {
      const title = String(args.titulo).trim();
      const content = String(args.conteudo).trim();
      const category = args.categoria || "procedure";
      const keyPoints = Array.isArray(args.pontos_chave) ? args.pontos_chave : [];
      const targetAudience = args.publico_alvo ? String(args.publico_alvo).trim() : null;

      if (args.procedimento_id) {
        const { data: updated, error } = await supabaseAdmin
          .from("sales_playbook_procedures")
          .update({
            title,
            content,
            category,
            key_points: keyPoints,
            target_audience: targetAudience,
            updated_at: new Date().toISOString(),
          })
          .eq("id", args.procedimento_id)
          .eq("company_id", context.companyId)
          .select()
          .single();

        if (error || !updated) {
          throw new Error(`Erro ao atualizar procedimento: ${error?.message}`);
        }

        return {
          sucesso: true,
          mensagem: "Procedimento atualizado no Playbook!",
          procedimento: updated,
        };
      } else {
        const { data: created, error } = await supabaseAdmin
          .from("sales_playbook_procedures")
          .insert({
            company_id: context.companyId,
            title,
            content,
            category,
            key_points: keyPoints,
            target_audience: targetAudience,
            is_active: true,
          })
          .select()
          .single();

        if (error || !created) {
          throw new Error(`Erro ao criar procedimento: ${error?.message}`);
        }

        return {
          sucesso: true,
          mensagem: "Procedimento adicionado ao Playbook com sucesso!",
          procedimento: created,
        };
      }
    },
  },
  {
    name: "excluir_procedimento",
    description:
      "Desativa (soft delete) ou exclui permanentemente um procedimento, FAQ, regra de preço ou script do Playbook Comercial da empresa. Exclusivo para administradores.",
    security: {
      requiredMenu: "training",
      minRole: "admin_company",
      isWriteAction: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        procedimento_id: {
          type: "string",
          description: "ID (UUID) do procedimento a ser desativado ou excluído.",
        },
        apenas_desativar: {
          type: "boolean",
          description:
            "Se true (padrão), apenas marca is_active=false preservando o histórico. Se false, remove definitivamente do banco.",
          default: true,
        },
      },
      required: ["procedimento_id"],
    },
    handler: async (args: any, context: McpContext) => {
      const procId = String(args.procedimento_id || "").trim();
      if (
        !procId ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(procId)
      ) {
        throw new Error(
          "procedimento_id inválido. Use a ferramenta listar_procedimentos para obter o UUID correto.",
        );
      }

      const softDelete = args.apenas_desativar !== false;

      if (softDelete) {
        const { data: updated, error } = await supabaseAdmin
          .from("sales_playbook_procedures")
          .update({
            is_active: false,
            updated_at: new Date().toISOString(),
          })
          .eq("id", procId)
          .eq("company_id", context.companyId)
          .select("id, title, is_active")
          .single();

        if (error || !updated) {
          throw new Error(
            `Erro ao desativar procedimento (verifique o ID): ${error?.message || "Não encontrado"}`,
          );
        }

        return {
          sucesso: true,
          mensagem: `Procedimento "${updated.title}" desativado no Playbook.`,
          procedimento: updated,
        };
      }

      const { data: deleted, error } = await supabaseAdmin
        .from("sales_playbook_procedures")
        .delete()
        .eq("id", procId)
        .eq("company_id", context.companyId)
        .select("id, title")
        .single();

      if (error || !deleted) {
        throw new Error(
          `Erro ao excluir procedimento (verifique o ID): ${error?.message || "Não encontrado"}`,
        );
      }

      return {
        sucesso: true,
        mensagem: `Procedimento "${deleted.title}" excluído permanentemente do Playbook.`,
        procedimento: deleted,
      };
    },
  },
  {
    name: "consultar_configuracao_sales_coach",
    description:
      "Retorna a configuração atual do Live Sales Coach da empresa: etapas do processo de vendas (trilha ao vivo), prompt de diretrizes, critérios de avaliação do scorecard, modelo de IA e instâncias habilitadas.",
    inputSchema: {
      type: "object",
      properties: {},
    },
    handler: async (_args: any, context: McpContext) => {
      const { data: comp, error } = await supabaseAdmin
        .from("companies")
        .select("name, ai_settings")
        .eq("id", context.companyId)
        .single();

      if (error || !comp) {
        throw new Error("Empresa não encontrada.");
      }

      const aiSettings = (comp.ai_settings as any) || {};
      const customSteps = Array.isArray(aiSettings.sales_coach_funnel_steps)
        ? aiSettings.sales_coach_funnel_steps
        : [];
      const usingDefaultSteps = customSteps.length < 2;

      return {
        empresa: comp.name,
        usando_etapas_padrao: usingDefaultSteps,
        etapas_funil: usingDefaultSteps ? DEFAULT_SALES_COACH_STEPS : customSteps,
        prompt_coach: aiSettings.sales_coach_prompt || "",
        prompt_avaliacao: aiSettings.sales_coach_evaluation_prompt || "",
        modelo: aiSettings.sales_coach_model || "(Padrão do provedor ativo)",
        instancias_habilitadas: aiSettings.sales_coach_instances || [],
      };
    },
  },
  {
    name: "configurar_sales_coach",
    description:
      "Configura o Live Sales Coach da empresa: define as etapas do processo de vendas (trilha ao vivo de 2 a 7 fases), prompt de diretrizes comerciais, critérios do scorecard e modelo de IA. Exclusivo para administradores.",
    security: {
      requiredMenu: "settings",
      minRole: "admin_company",
      isWriteAction: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        etapas_funil: {
          type: "array",
          description:
            "Lista ordenada de 2 a 7 etapas do processo de vendas exibidas na trilha do Live Sales Coach.",
          items: {
            type: "object",
            properties: {
              titulo: {
                type: "string",
                description:
                  "Nome curto da etapa (ex: 'Abordagem & Conexão', 'Fechamento da Venda').",
              },
              descricao: {
                type: "string",
                description: "O que o vendedor deve fazer/cumprir nessa etapa.",
              },
            },
            required: ["titulo"],
          },
        },
        restaurar_etapas_padrao: {
          type: "boolean",
          description: "Se true, restaura as 5 etapas padrão do processo de vendas.",
        },
        prompt_coach: {
          type: "string",
          description:
            "Diretrizes personalizadas do Live Sales Coach (tom de voz, regras comerciais, foco de conversão).",
        },
        prompt_avaliacao: {
          type: "string",
          description: "Critérios de avaliação (scorecard 0 a 10) da Arena / Sales Coach.",
        },
        modelo: {
          type: "string",
          description:
            "Modelo dedicado do Sales Coach (ex: 'openai/gpt-4o-mini', 'gpt-4o-mini'). Envie string vazia para usar o padrão.",
        },
      },
    },
    handler: async (args: any, context: McpContext) => {
      const { data: comp, error: compErr } = await supabaseAdmin
        .from("companies")
        .select("ai_settings")
        .eq("id", context.companyId)
        .single();

      if (compErr || !comp) {
        throw new Error("Empresa não encontrada.");
      }

      const currentSettings = (comp.ai_settings as any) || {};
      const nextSettings: Record<string, any> = { ...currentSettings };

      if (args.restaurar_etapas_padrao === true) {
        nextSettings.sales_coach_funnel_steps = DEFAULT_SALES_COACH_STEPS;
      } else if (Array.isArray(args.etapas_funil)) {
        const sanitized = args.etapas_funil
          .filter((s: any) => s && typeof s.titulo === "string" && s.titulo.trim().length > 0)
          .slice(0, 7)
          .map((s: any, idx: number) => ({
            id: `step_${idx + 1}`,
            title: s.titulo.trim(),
            description: typeof s.descricao === "string" ? s.descricao.trim() : "",
          }));

        if (sanitized.length < 2) {
          throw new Error("Informe pelo menos 2 etapas válidas com 'titulo' em etapas_funil.");
        }
        nextSettings.sales_coach_funnel_steps = sanitized;
      }

      if (typeof args.prompt_coach === "string") {
        nextSettings.sales_coach_prompt = args.prompt_coach.trim();
      }
      if (typeof args.prompt_avaliacao === "string") {
        nextSettings.sales_coach_evaluation_prompt = args.prompt_avaliacao.trim();
      }
      if (typeof args.modelo === "string") {
        nextSettings.sales_coach_model = args.modelo.trim();
      }

      const { error: updateErr } = await supabaseAdmin
        .from("companies")
        .update({ ai_settings: nextSettings })
        .eq("id", context.companyId);

      if (updateErr) {
        throw new Error(`Erro ao salvar configurações do Sales Coach: ${updateErr.message}`);
      }

      return {
        sucesso: true,
        mensagem: "Configurações do Live Sales Coach atualizadas com sucesso!",
        configuracao_atual: {
          etapas_funil: nextSettings.sales_coach_funnel_steps || DEFAULT_SALES_COACH_STEPS,
          prompt_coach: nextSettings.sales_coach_prompt || "",
          prompt_avaliacao: nextSettings.sales_coach_evaluation_prompt || "",
          modelo: nextSettings.sales_coach_model || "(Padrão do provedor ativo)",
        },
      };
    },
  },
];
