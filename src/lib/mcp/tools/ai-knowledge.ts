/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { McpContext, McpToolDefinition } from "../types";

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

function formatDateBR(iso: string | null): string | null {
  if (!iso) return null;
  try {
    return new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  } catch {
    return iso;
  }
}

function parseDateBoundary(raw: string | null | undefined, endOfDay: boolean): string | null {
  if (!raw || typeof raw !== "string" || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return new Date(`${trimmed}T${endOfDay ? "23:59:59" : "00:00:00"}-03:00`).toISOString();
  }
  const parsed = new Date(trimmed);
  return isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function computeSkillStatus(skill: any): "vigente" | "agendada" | "expirada" | "inativa" {
  if (!skill.is_active) return "inativa";
  const now = Date.now();
  if (skill.starts_at && new Date(skill.starts_at).getTime() > now) return "agendada";
  if (skill.ends_at && new Date(skill.ends_at).getTime() < now) return "expirada";
  return "vigente";
}

async function resolveSkill(companyId: string, idOrSlug: string) {
  if (!idOrSlug || !idOrSlug.trim()) return null;
  const trimmed = idOrSlug.trim();
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed);

  if (isUuid) {
    const { data } = await supabaseAdmin
      .from("company_ai_skills" as any)
      .select("*")
      .eq("id", trimmed)
      .eq("company_id", companyId)
      .maybeSingle();
    if (data) return data as any;
  }

  const normalizedSlug = slugify(trimmed);
  const { data: bySlug } = await supabaseAdmin
    .from("company_ai_skills" as any)
    .select("*")
    .eq("company_id", companyId)
    .eq("slug", normalizedSlug)
    .maybeSingle();
  return (bySlug as any) || null;
}

export const aiKnowledgeTools: McpToolDefinition[] = [
  // 1. Consultar Base Única da Empresa + resumo de campanhas/skills
  {
    name: "consultar_base_ia_empresa",
    description:
      "Consulta a Base Única de Conhecimento da Empresa (sobre, tom de voz, serviços atendidos/não atendidos, política oficial de pagamento, ética, links úteis e regras gerais) compartilhada por todas as IAs e pelo Sales Coach, além do resumo de campanhas e skills cadastradas.",
    security: {
      category: "ai_agents",
      requiredMenu: "settings",
      minRole: "agent",
    },
    inputSchema: {
      type: "object",
      properties: {},
    },
    handler: async (_args: any, context: McpContext) => {
      const [{ data: knowledge, error: kErr }, { data: skills, error: sErr }] = await Promise.all([
        supabaseAdmin
          .from("company_ai_knowledge" as any)
          .select("*")
          .eq("company_id", context.companyId)
          .maybeSingle(),
        supabaseAdmin
          .from("company_ai_skills" as any)
          .select("*")
          .eq("company_id", context.companyId)
          .order("order_index", { ascending: true })
          .order("created_at", { ascending: false }),
      ]);

      if (kErr) throw new Error(`Erro ao consultar base da empresa: ${kErr.message}`);
      if (sErr) throw new Error(`Erro ao consultar skills/campanhas: ${sErr.message}`);

      const k = knowledge as any;
      const skillList = ((skills as any[]) || []).map((s) => ({
        id: s.id,
        slug: s.slug,
        titulo: s.title,
        categoria: s.category,
        status: computeSkillStatus(s),
        ativa: s.is_active,
        injetar_resumo: s.always_inject_summary,
        inicio: formatDateBR(s.starts_at),
        fim: formatDateBR(s.ends_at),
        gatilho: s.trigger_description,
      }));

      return {
        configurada: !!k,
        base_empresa: k
          ? {
              sobre_empresa: k.brand_summary,
              tom_de_voz: k.tone_of_voice,
              servicos_atendidos: k.services_offered,
              servicos_nao_atendidos: k.services_not_offered,
              regras_pagamento: k.payment_rules,
              etica_e_proibicoes: k.ethics_and_forbidden,
              links_uteis: k.useful_links || [],
              regras_gerais: k.global_rules,
              atualizado_em: k.updated_at,
            }
          : null,
        total_skills_campanhas: skillList.length,
        skills_e_campanhas: skillList,
      };
    },
  },

  // 2. Atualizar Base Única da Empresa (efeito imediato em todas as IAs e Sales Coach)
  {
    name: "atualizar_base_ia_empresa",
    description:
      "Atualiza a Base Única de Conhecimento da Empresa (Single Source of Truth). Qualquer alteração aqui passa a valer imediatamente para TODAS as IAs de atendimento e para o Sales Coach, sem precisar editar cada agente individualmente.",
    security: {
      category: "ai_agents",
      requiredMenu: "settings",
      minRole: "manager",
      isWriteAction: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        sobre_empresa: {
          type: "string",
          description: "Resumo institucional da empresa, tecnologia e diferenciais.",
        },
        tom_de_voz: {
          type: "string",
          description: "Tom de voz oficial da marca nas conversas.",
        },
        servicos_atendidos: {
          type: "string",
          description: "Portfólio oficial de serviços que a empresa realiza.",
        },
        servicos_nao_atendidos: {
          type: "string",
          description: "Serviços que a empresa NÃO realiza e como contornar.",
        },
        regras_pagamento: {
          type: "string",
          description: "Política oficial única de formas de pagamento e parcelamento.",
        },
        etica_e_proibicoes: {
          type: "string",
          description: "Termos proibidos, restrições clínicas e regras éticas.",
        },
        regras_gerais: {
          type: "string",
          description: "Regras gerais de atendimento válidas para todos os agentes.",
        },
        links_uteis: {
          type: "array",
          description: "Lista de links oficiais (ex: Portal do Cliente).",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "Nome do link." },
              url: { type: "string", description: "URL completa (https://...)." },
              when_to_use: { type: "string", description: "Quando a IA deve enviar esse link." },
            },
            required: ["label", "url"],
          },
        },
      },
    },
    handler: async (args: any, context: McpContext) => {
      const { data: existing } = await supabaseAdmin
        .from("company_ai_knowledge" as any)
        .select("*")
        .eq("company_id", context.companyId)
        .maybeSingle();

      const current = (existing as any) || {};
      const payload: Record<string, any> = {
        company_id: context.companyId,
        brand_summary:
          args.sobre_empresa !== undefined
            ? args.sobre_empresa?.trim() || null
            : (current.brand_summary ?? null),
        tone_of_voice:
          args.tom_de_voz !== undefined
            ? args.tom_de_voz?.trim() || null
            : (current.tone_of_voice ?? null),
        services_offered:
          args.servicos_atendidos !== undefined
            ? args.servicos_atendidos?.trim() || null
            : (current.services_offered ?? null),
        services_not_offered:
          args.servicos_nao_atendidos !== undefined
            ? args.servicos_nao_atendidos?.trim() || null
            : (current.services_not_offered ?? null),
        payment_rules:
          args.regras_pagamento !== undefined
            ? args.regras_pagamento?.trim() || null
            : (current.payment_rules ?? null),
        ethics_and_forbidden:
          args.etica_e_proibicoes !== undefined
            ? args.etica_e_proibicoes?.trim() || null
            : (current.ethics_and_forbidden ?? null),
        global_rules:
          args.regras_gerais !== undefined
            ? args.regras_gerais?.trim() || null
            : (current.global_rules ?? null),
        useful_links:
          args.links_uteis !== undefined
            ? Array.isArray(args.links_uteis)
              ? args.links_uteis
              : []
            : (current.useful_links ?? []),
        updated_at: new Date().toISOString(),
        updated_by: context.userId || null,
      };

      const { data, error } = await supabaseAdmin
        .from("company_ai_knowledge" as any)
        .upsert(payload, { onConflict: "company_id" })
        .select("*")
        .single();

      if (error) throw new Error(`Erro ao atualizar base da empresa: ${error.message}`);

      return {
        sucesso: true,
        mensagem:
          "Base Única da Empresa atualizada com sucesso! Todas as IAs e o Sales Coach já utilizam os novos dados.",
        base_empresa: data,
      };
    },
  },

  // 3. Listar Skills e Campanhas da Empresa
  {
    name: "listar_skills_campanhas_ia",
    description:
      "Lista todas as campanhas vigentes/agendadas/expiradas e módulos de conhecimento (skills sob demanda) da Base da Empresa.",
    security: {
      category: "ai_agents",
      requiredMenu: "settings",
      minRole: "agent",
    },
    inputSchema: {
      type: "object",
      properties: {
        categoria: {
          type: "string",
          enum: ["all", "campaign", "policy", "script", "faq", "objection"],
          description: "Filtrar por categoria. Padrão: 'all'.",
        },
        somente_vigentes: {
          type: "boolean",
          description: "Se true, retorna apenas módulos ativos dentro da janela de vigência hoje.",
          default: false,
        },
      },
    },
    handler: async (args: any, context: McpContext) => {
      let query = supabaseAdmin
        .from("company_ai_skills" as any)
        .select("*")
        .eq("company_id", context.companyId)
        .order("order_index", { ascending: true })
        .order("created_at", { ascending: false });

      if (args.categoria && args.categoria !== "all") {
        query = query.eq("category", args.categoria);
      }

      const { data, error } = await query;
      if (error) throw new Error(`Erro ao listar skills/campanhas: ${error.message}`);

      let items = ((data as any[]) || []).map((s) => ({
        id: s.id,
        slug: s.slug,
        titulo: s.title,
        categoria: s.category,
        status: computeSkillStatus(s),
        ativa: s.is_active,
        injetar_resumo: s.always_inject_summary,
        inicio: formatDateBR(s.starts_at),
        fim: formatDateBR(s.ends_at),
        gatilho: s.trigger_description,
        conteudo: s.content,
        agentes_permitidos: s.allowed_agent_ids,
      }));

      if (args.somente_vigentes) {
        items = items.filter((i) => i.status === "vigente");
      }

      return {
        total: items.length,
        itens: items,
      };
    },
  },

  // 4. Criar ou Atualizar Campanha / Skill sob demanda
  {
    name: "salvar_skill_campanha_ia",
    description:
      "Cria ou atualiza (upsert por id ou slug) uma campanha com vigência automática ou um módulo de conhecimento (skill) na Base da Empresa. Campanhas vencidas saem automaticamente do contexto das IAs.",
    security: {
      category: "ai_agents",
      requiredMenu: "settings",
      minRole: "manager",
      isWriteAction: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        id_ou_slug: {
          type: "string",
          description: "ID ou slug existente para atualizar. Omita para criar novo.",
        },
        titulo: {
          type: "string",
          description: "Título da campanha ou skill (ex: 'Campanha Micro Day (R$ 99,90)').",
        },
        slug: {
          type: "string",
          description: "Identificador curto único (ex: 'micro-day'). Gerado do título se omitido.",
        },
        categoria: {
          type: "string",
          enum: ["campaign", "policy", "script", "faq", "objection"],
          description: "Categoria do módulo. Padrão: 'campaign'.",
        },
        gatilho: {
          type: "string",
          description: "Frase curta explicando QUANDO a IA deve consultar ou usar este módulo.",
        },
        conteudo: {
          type: "string",
          description: "Regras detalhadas que a IA deve seguir quando o tema surgir.",
        },
        injetar_resumo: {
          type: "boolean",
          description:
            "Se true, injeta resumo curto já na abertura (recomendado para campanhas ativas). Padrão: true para campanhas, false para skills.",
        },
        data_inicio: {
          type: "string",
          description: "Data de início da vigência no formato YYYY-MM-DD (opcional; null limpa).",
        },
        data_fim: {
          type: "string",
          description:
            "Data final da vigência no formato YYYY-MM-DD (opcional; após essa data sai automaticamente do ar).",
        },
        ativa: { type: "boolean", description: "Se o módulo está ativo. Padrão: true." },
        agentes_permitidos: {
          type: "array",
          items: { type: "string" },
          description:
            "Lista de UUIDs de agentes que podem ver este módulo. Omita ou passe null para disponibilizar para TODAS as IAs.",
        },
      },
      required: ["titulo", "gatilho", "conteudo"],
    },
    handler: async (args: any, context: McpContext) => {
      const existing = args.id_ou_slug
        ? await resolveSkill(context.companyId, args.id_ou_slug)
        : null;

      const finalSlug = slugify(args.slug || existing?.slug || args.titulo);
      if (!finalSlug) throw new Error("Não foi possível gerar um slug válido.");

      const category = args.categoria || existing?.category || "campaign";
      const payload: Record<string, any> = {
        company_id: context.companyId,
        slug: finalSlug,
        title: args.titulo.trim(),
        category,
        trigger_description: args.gatilho.trim(),
        content: args.conteudo.trim(),
        always_inject_summary:
          args.injetar_resumo !== undefined
            ? Boolean(args.injetar_resumo)
            : (existing?.always_inject_summary ?? category === "campaign"),
        starts_at:
          args.data_inicio !== undefined
            ? parseDateBoundary(args.data_inicio, false)
            : (existing?.starts_at ?? null),
        ends_at:
          args.data_fim !== undefined
            ? parseDateBoundary(args.data_fim, true)
            : (existing?.ends_at ?? null),
        is_active: args.ativa !== undefined ? Boolean(args.ativa) : (existing?.is_active ?? true),
        allowed_agent_ids:
          args.agentes_permitidos !== undefined
            ? Array.isArray(args.agentes_permitidos) && args.agentes_permitidos.length > 0
              ? args.agentes_permitidos
              : null
            : (existing?.allowed_agent_ids ?? null),
        updated_at: new Date().toISOString(),
      };

      let saved: any;
      if (existing) {
        const { data, error } = await supabaseAdmin
          .from("company_ai_skills" as any)
          .update(payload)
          .eq("id", existing.id)
          .select("*")
          .single();
        if (error) throw new Error(`Erro ao atualizar skill/campanha: ${error.message}`);
        saved = data;
      } else {
        const { data, error } = await supabaseAdmin
          .from("company_ai_skills" as any)
          .upsert(payload, { onConflict: "company_id,slug" })
          .select("*")
          .single();
        if (error) throw new Error(`Erro ao salvar skill/campanha: ${error.message}`);
        saved = data;
      }

      return {
        sucesso: true,
        mensagem: `Módulo "${saved.title}" (${saved.slug}) salvo com sucesso! Status: ${computeSkillStatus(saved)}.`,
        item: {
          id: saved.id,
          slug: saved.slug,
          titulo: saved.title,
          categoria: saved.category,
          status: computeSkillStatus(saved),
          inicio: formatDateBR(saved.starts_at),
          fim: formatDateBR(saved.ends_at),
        },
      };
    },
  },

  // 5. Ativar ou Pausar Campanha / Skill
  {
    name: "alternar_status_skill_ia",
    description:
      "Liga ou pausa rapidamente uma campanha ou skill da Base da Empresa pelo ID ou slug.",
    security: {
      category: "ai_agents",
      requiredMenu: "settings",
      minRole: "manager",
      isWriteAction: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        id_ou_slug: { type: "string", description: "ID (UUID) ou slug (ex: 'micro-day')." },
        ativa: { type: "boolean", description: "true para ativar, false para pausar." },
      },
      required: ["id_ou_slug", "ativa"],
    },
    handler: async (args: any, context: McpContext) => {
      const existing = await resolveSkill(context.companyId, args.id_ou_slug);
      if (!existing) {
        throw new Error(`Campanha/skill "${args.id_ou_slug}" não encontrada.`);
      }

      const { error } = await supabaseAdmin
        .from("company_ai_skills" as any)
        .update({ is_active: Boolean(args.ativa), updated_at: new Date().toISOString() })
        .eq("id", existing.id);

      if (error) throw new Error(`Erro ao alterar status: ${error.message}`);

      return {
        sucesso: true,
        mensagem: `Módulo "${existing.title}" (${existing.slug}) ${args.ativa ? "ATIVADO" : "PAUSADO"}.`,
      };
    },
  },

  // 6. Excluir Campanha / Skill
  {
    name: "excluir_skill_campanha_ia",
    description: "Remove permanentemente uma campanha ou skill da Base da Empresa pelo ID ou slug.",
    security: {
      category: "ai_agents",
      requiredMenu: "settings",
      minRole: "manager",
      isWriteAction: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        id_ou_slug: { type: "string", description: "ID (UUID) ou slug (ex: 'pos-black')." },
      },
      required: ["id_ou_slug"],
    },
    handler: async (args: any, context: McpContext) => {
      const existing = await resolveSkill(context.companyId, args.id_ou_slug);
      if (!existing) {
        throw new Error(`Campanha/skill "${args.id_ou_slug}" não encontrada.`);
      }

      const { error } = await supabaseAdmin
        .from("company_ai_skills" as any)
        .delete()
        .eq("id", existing.id);

      if (error) throw new Error(`Erro ao excluir módulo: ${error.message}`);

      return {
        sucesso: true,
        mensagem: `Módulo "${existing.title}" (${existing.slug}) excluído com sucesso.`,
      };
    },
  },
];
