/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  fetchCompanyKnowledgeContext,
  queryCompanySkillOnDemand,
} from "@/lib/server/ai-context-builder";
import type { CopilotAction, CopilotContext } from "../types";

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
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

function normalizeLocal(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

export const knowledgeActions: CopilotAction[] = [
  {
    name: "consultar_base_empresa",
    label: "Consultar Base Oficial e Campanhas da Empresa",
    description:
      "Consulta a Base Única de Conhecimento da Empresa (serviços atendidos/não atendidos, política oficial de pagamento, ética, links oficiais, regras gerais) e detalhes completos de campanhas vigentes ou skills sob demanda.",
    minRole: "agent",
    parameters: {
      type: "object",
      properties: {
        topico_ou_slug: {
          type: "string",
          description:
            "Opcional: slug ou termo de uma campanha/skill específica (ex: 'micro-day', 'pos-black', 'laser-day', 'campanhas'). Deixe vazio para ver a base geral + resumo.",
        },
      },
    },
    execute: async (params: any, context: CopilotContext) => {
      const term = typeof params.topico_ou_slug === "string" ? params.topico_ou_slug.trim() : "";

      if (term) {
        const skillRes = await queryCompanySkillOnDemand(context.companyId, null, term, (t) => t);
        if (skillRes.encontrado) {
          return {
            success: true,
            message: `${skillRes.total || 0} módulo(s) encontrado(s) para "${term}".`,
            data: skillRes.itens,
          };
        }
      }

      const { knowledge, skills } = await fetchCompanyKnowledgeContext(context.companyId, null);
      return {
        success: true,
        message: knowledge
          ? `Base da empresa carregada com ${skills.length} campanha(s)/skill(s) vigente(s).`
          : `Nenhuma base geral cadastrada ainda; ${skills.length} campanha(s)/skill(s) vigente(s).`,
        data: {
          base_empresa: knowledge,
          campanhas_e_skills_vigentes: skills.map((s) => ({
            slug: s.slug,
            titulo: s.title,
            categoria: s.category,
            gatilho: s.trigger_description,
            conteudo: s.content,
            fim: s.ends_at
              ? new Date(s.ends_at).toLocaleDateString("pt-BR", {
                  timeZone: "America/Sao_Paulo",
                })
              : null,
          })),
        },
      };
    },
  },
  {
    name: "buscar_servicos_catalogo",
    label: "Consultar Catálogo de Serviços, Pacotes e Preços",
    description:
      "Busca pacotes, combos, áreas, número de sessões, valores à vista/parcelados e brindes no catálogo comercial oficial da empresa.",
    minRole: "agent",
    parameters: {
      type: "object",
      properties: {
        termo_busca: {
          type: "string",
          description:
            "Nome do serviço, área ou pacote (ex: 'virilha', 'axilas', 'clareamento', 'combo', 'laser'). Opcional.",
        },
      },
    },
    execute: async (params: any, context: CopilotContext) => {
      let query = supabaseAdmin
        .from("company_services_packages")
        .select(
          "id, name, type, category, areas, sessions_count, anchor_price, cash_price, installment_text, installment_value, bonus_gift, sales_pitch, strategic_role, unit_id",
        )
        .eq("company_id", context.companyId)
        .eq("is_active", true)
        .order("order_index", { ascending: true });

      if (context.unitId) {
        query = query.or(`unit_id.is.null,unit_id.eq.${context.unitId}`);
      }

      const [{ data: pkgs, error }, { data: knowledgeRow }] = await Promise.all([
        query,
        supabaseAdmin
          .from("company_ai_knowledge" as any)
          .select("services_offered, services_not_offered")
          .eq("company_id", context.companyId)
          .maybeSingle(),
      ]);
      if (error) {
        return { success: false, message: `Erro ao consultar catálogo: ${error.message}` };
      }

      const allPkgs = pkgs || [];
      const search = params.termo_busca ? normalizeLocal(String(params.termo_busca)) : "";
      const filtered = search
        ? allPkgs.filter((p: any) => {
            const name = normalizeLocal(p.name || "");
            const cat = normalizeLocal(p.category || "");
            const areas = (p.areas || []).map((a: string) => normalizeLocal(String(a)));
            return (
              name.includes(search) ||
              cat.includes(search) ||
              areas.some((a: string) => a.includes(search))
            );
          })
        : allPkgs.slice(0, 20);

      const k = knowledgeRow as any;
      return {
        success: true,
        message: `${filtered.length} pacote(s) com preço encontrado(s) no catálogo comercial. Atenção: apresente também o portfólio completo da empresa se o usuário perguntou quais procedimentos atendemos.`,
        data: {
          portfolio_completo_empresa: k?.services_offered || null,
          servicos_nao_atendidos: k?.services_not_offered || null,
          pacotes_com_preco_cadastrado: filtered.map((p: any) => ({
            nome: p.name,
            categoria: p.category,
            tipo: p.type,
            areas: p.areas,
            sessoes: p.sessions_count,
            preco_tabela: p.anchor_price,
            a_vista: p.cash_price,
            parcelamento:
              p.installment_text ||
              (p.installment_value ? `12x de R$ ${Number(p.installment_value).toFixed(2)}` : null),
            brinde: p.bonus_gift,
            dica_venda: p.sales_pitch,
          })),
        },
      };
    },
  },
  {
    name: "atualizar_base_empresa",
    label: "Atualizar Base Única da Empresa (IAs + Sales Coach + Copilot)",
    description:
      "Atualiza regras globais da empresa (pagamento, ética, serviços atendidos/não atendidos, tom de voz, regras gerais). Efeito imediato em todas as IAs, no Sales Coach e no Copilot.",
    minRole: "manager",
    requiredMenu: "settings",
    parameters: {
      type: "object",
      properties: {
        sobre_empresa: { type: "string", description: "Resumo institucional e diferenciais." },
        tom_de_voz: { type: "string", description: "Tom de voz oficial da marca." },
        servicos_atendidos: { type: "string", description: "Serviços que a empresa realiza." },
        servicos_nao_atendidos: {
          type: "string",
          description: "Serviços que NÃO realizamos e como contornar.",
        },
        regras_pagamento: { type: "string", description: "Política oficial de pagamento." },
        etica_e_proibicoes: { type: "string", description: "Termos proibidos e regras éticas." },
        regras_gerais: { type: "string", description: "Regras gerais de atendimento." },
      },
    },
    execute: async (params: any, context: CopilotContext) => {
      const { data: existing } = await supabaseAdmin
        .from("company_ai_knowledge" as any)
        .select("*")
        .eq("company_id", context.companyId)
        .maybeSingle();

      const current = (existing as any) || {};
      const payload = {
        company_id: context.companyId,
        brand_summary:
          params.sobre_empresa !== undefined
            ? params.sobre_empresa?.trim() || null
            : (current.brand_summary ?? null),
        tone_of_voice:
          params.tom_de_voz !== undefined
            ? params.tom_de_voz?.trim() || null
            : (current.tone_of_voice ?? null),
        services_offered:
          params.servicos_atendidos !== undefined
            ? params.servicos_atendidos?.trim() || null
            : (current.services_offered ?? null),
        services_not_offered:
          params.servicos_nao_atendidos !== undefined
            ? params.servicos_nao_atendidos?.trim() || null
            : (current.services_not_offered ?? null),
        payment_rules:
          params.regras_pagamento !== undefined
            ? params.regras_pagamento?.trim() || null
            : (current.payment_rules ?? null),
        ethics_and_forbidden:
          params.etica_e_proibicoes !== undefined
            ? params.etica_e_proibicoes?.trim() || null
            : (current.ethics_and_forbidden ?? null),
        global_rules:
          params.regras_gerais !== undefined
            ? params.regras_gerais?.trim() || null
            : (current.global_rules ?? null),
        useful_links: current.useful_links ?? [],
        updated_at: new Date().toISOString(),
        updated_by: context.userId,
      };

      const { error } = await supabaseAdmin
        .from("company_ai_knowledge" as any)
        .upsert(payload, { onConflict: "company_id" });

      if (error) {
        return { success: false, message: `Erro ao atualizar Base da Empresa: ${error.message}` };
      }

      return {
        success: true,
        message:
          "Base Única da Empresa atualizada! Todas as IAs, o Sales Coach e o Copilot já usam a nova regra.",
      };
    },
  },
  {
    name: "salvar_campanha_skill_empresa",
    label: "Criar ou Atualizar Campanha / Skill na Base da Empresa",
    description:
      "Cadastra ou atualiza uma campanha com vigência automática (data início/fim) ou skill sob demanda para todas as IAs e Copilot.",
    minRole: "manager",
    requiredMenu: "settings",
    parameters: {
      type: "object",
      properties: {
        titulo: { type: "string", description: "Título da campanha ou skill." },
        slug: { type: "string", description: "Identificador único (ex: 'micro-day'). Opcional." },
        categoria: {
          type: "string",
          enum: ["campaign", "policy", "script", "faq", "objection"],
          description: "Categoria do módulo (padrão: 'campaign').",
        },
        gatilho: { type: "string", description: "Quando a IA deve usar este módulo." },
        conteudo: { type: "string", description: "Regras detalhadas do módulo/campanha." },
        data_inicio: { type: "string", description: "Início da vigência YYYY-MM-DD (opcional)." },
        data_fim: { type: "string", description: "Fim da vigência YYYY-MM-DD (opcional)." },
      },
      required: ["titulo", "gatilho", "conteudo"],
    },
    execute: async (params: any, context: CopilotContext) => {
      const finalSlug = slugify(params.slug || params.titulo);
      if (!finalSlug) return { success: false, message: "Slug inválido." };

      const category = params.categoria || "campaign";
      const { data, error } = await supabaseAdmin
        .from("company_ai_skills" as any)
        .upsert(
          {
            company_id: context.companyId,
            slug: finalSlug,
            title: params.titulo.trim(),
            category,
            trigger_description: params.gatilho.trim(),
            content: params.conteudo.trim(),
            always_inject_summary: category === "campaign",
            starts_at: parseDateBoundary(params.data_inicio, false),
            ends_at: parseDateBoundary(params.data_fim, true),
            is_active: true,
            updated_at: new Date().toISOString(),
            created_by: context.userId,
          },
          { onConflict: "company_id,slug" },
        )
        .select("id, slug, title")
        .single();

      if (error) {
        return { success: false, message: `Erro ao salvar campanha/skill: ${error.message}` };
      }

      return {
        success: true,
        message: `Módulo "${(data as any).title}" (${(data as any).slug}) salvo na Base Única da Empresa!`,
        data,
      };
    },
  },
  {
    name: "salvar_servico_catalogo",
    label: "Criar ou Atualizar Serviço/Combo no Catálogo",
    description:
      "Cadastra um novo serviço/pacote ou atualiza preço/condições de um serviço existente no catálogo oficial da empresa (company_services_packages).",
    minRole: "manager",
    requiredMenu: "settings",
    parameters: {
      type: "object",
      properties: {
        servico_id: {
          type: "string",
          description: "UUID do serviço se quiser atualizar um existente (omitir para criar novo).",
        },
        nome: { type: "string", description: "Nome do serviço ou pacote." },
        categoria: {
          type: "string",
          description: "Categoria (ex: 'Depilação a Laser', 'Estética Facial').",
        },
        descricao: { type: "string", description: "Descrição ou áreas incluídas." },
        preco_avista: { type: "number", description: "Valor à vista / Pix em reais." },
        preco_cheio: {
          type: "number",
          description: "Valor âncora / tabela cheia em reais (opcional).",
        },
        parcelamento: {
          type: "string",
          description: "Texto de parcelamento (ex: '10x de R$ 149,00').",
        },
        sessoes: { type: "number", description: "Quantidade de sessões (opcional)." },
        ativo: { type: "boolean", description: "Se o serviço está ativo (padrão true)." },
      },
      required: ["nome"],
    },
    execute: async (params: any, context: CopilotContext) => {
      const db = supabaseAdmin as any;
      const payload: Record<string, any> = {
        company_id: context.companyId,
        name: String(params.nome).trim(),
        updated_at: new Date().toISOString(),
      };
      if (params.categoria !== undefined) payload.category = String(params.categoria).trim();
      if (params.descricao !== undefined) payload.description = String(params.descricao).trim();
      if (params.preco_avista !== undefined) payload.cash_price = Number(params.preco_avista);
      if (params.preco_cheio !== undefined) payload.anchor_price = Number(params.preco_cheio);
      if (params.parcelamento !== undefined)
        payload.installment_text = String(params.parcelamento).trim();
      if (params.sessoes !== undefined) payload.sessions_count = Number(params.sessoes);
      if (params.ativo !== undefined) payload.is_active = Boolean(params.ativo);

      if (params.servico_id) {
        const { data, error } = await db
          .from("company_services_packages")
          .update(payload)
          .eq("id", params.servico_id)
          .eq("company_id", context.companyId)
          .select("id, name, cash_price, installment_text, is_active")
          .single();
        if (error)
          return { success: false, message: `Erro ao atualizar serviço: ${error.message}` };
        return { success: true, message: `Serviço "${data.name}" atualizado no catálogo!`, data };
      }

      payload.type = "service";
      payload.is_active = params.ativo !== false;
      payload.created_by = context.userId;
      const { data, error } = await db
        .from("company_services_packages")
        .insert(payload)
        .select("id, name, cash_price, installment_text, is_active")
        .single();
      if (error) return { success: false, message: `Erro ao criar serviço: ${error.message}` };
      return { success: true, message: `Serviço "${data.name}" criado no catálogo!`, data };
    },
  },
];
