/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";

export type RoleTemplateId =
  "sdr_triage" | "sales_warmup" | "scheduling" | "billing" | "support" | "custom";

export interface KnowledgeScopes {
  company_profile: boolean;
  payment_rules: boolean;
  campaigns: boolean;
  skills: boolean;
  catalog: boolean;
  playbook: boolean;
  useful_links: boolean;
  sales_process: boolean;
}

export const DEFAULT_KNOWLEDGE_SCOPES: KnowledgeScopes = {
  company_profile: true,
  payment_rules: true,
  campaigns: true,
  skills: true,
  catalog: true,
  playbook: true,
  useful_links: true,
  sales_process: true,
};

export interface UsefulLink {
  label: string;
  url: string;
  when_to_use?: string;
}

export interface CompanyAiKnowledge {
  company_id: string;
  brand_summary: string | null;
  tone_of_voice: string | null;
  services_offered: string | null;
  services_not_offered: string | null;
  payment_rules: string | null;
  ethics_and_forbidden: string | null;
  useful_links: UsefulLink[];
  global_rules: string | null;
}

export interface CompanyAiSkill {
  id: string;
  company_id: string;
  slug: string;
  title: string;
  category: "campaign" | "policy" | "script" | "faq" | "objection" | string;
  trigger_description: string;
  content: string;
  always_inject_summary: boolean;
  starts_at: string | null;
  ends_at: string | null;
  is_active: boolean;
  allowed_agent_ids: string[] | null;
  order_index: number;
}

export const ROLE_TEMPLATES: Record<
  Exclude<RoleTemplateId, "custom">,
  { label: string; shortDescription: string; directive: string }
> = {
  sdr_triage: {
    label: "SDR / Triagem",
    shortDescription:
      "Recebe o lead, identifica necessidade/unidade e transfere para a especialista certa.",
    directive: [
      "Papel: Recepção e Triagem (SDR).",
      "- Acolha com simpatia, reconheça o motivo/anúncio de entrada sem perguntar 'como posso ajudar' se o cliente já disse o que quer.",
      "- Identifique rapidamente o assunto e a unidade/cidade (se ainda não informada).",
      "- Não passe preços, negociações ou detalhes clínicos profundos: encaminhe assim que identificar a necessidade usando a ferramenta 'delegar_para_outro_agente_ia' (ou 'transferir_atendimento' se não houver colega especialista).",
    ].join("\n"),
  },
  sales_warmup: {
    label: "Consultora / Vendas & Aquecimento",
    shortDescription:
      "Qualifica a dor, tira dúvidas, aquece o lead e conduz para proposta ou fechamento.",
    directive: [
      "Papel: Consultora de Relacionamento e Vendas.",
      "- Conduza uma conversa acolhedora e consultiva, uma pergunta curta por vez.",
      "- Entenda necessidade/área de interesse e confirme a unidade/cidade antes de apresentar proposta ou transbordar.",
      "- Use as ferramentas de consulta disponíveis para o seu perfil sempre que precisar de regras de campanha, procedimentos ou informações oficiais.",
    ].join("\n"),
  },
  scheduling: {
    label: "Agendamento & Suporte de Sessões",
    shortDescription: "Ajuda clientes a agendar ou reagendar sessões e envia links oficiais.",
    directive: [
      "Papel: Suporte de Agendamento e Sessões.",
      "- Ajude o cliente passo a passo a agendar ou reagendar usando os links oficiais da empresa (uma instrução curta por mensagem).",
      "- Não passe preços, descontos ou promoções comerciais: se o cliente quiser comprar ou saber valores, delegue imediatamente para a colega de Vendas.",
    ].join("\n"),
  },
  billing: {
    label: "Cobrança & Renegociação",
    shortDescription:
      "Atendimento financeiro cordial, claro e objetivo para regularização de parcelas.",
    directive: [
      "Papel: Atendimento Financeiro e Renegociação.",
      "- Mantenha tom respeitoso, empático, claro e objetivo.",
      "- Foque em esclarecer pendências, confirmar prazos e encaminhar comprovantes ou casos complexos para a equipe financeira humana.",
    ].join("\n"),
  },
  support: {
    label: "Suporte Geral & Pós-Venda",
    shortDescription: "Esclarece dúvidas de clientes e registra chamados quando necessário.",
    directive: [
      "Papel: Suporte ao Cliente e Pós-Venda.",
      "- Resolva dúvidas com base no conhecimento oficial da empresa e no playbook.",
      "- Para solicitações que exijam ação interna, abra chamado ou transfira para o departamento humano responsável com resumo claro.",
    ].join("\n"),
  },
};

export function resolveKnowledgeScopes(raw: any, roleTemplate?: string | null): KnowledgeScopes {
  const defaultSalesProcess =
    roleTemplate === "billing" ||
    roleTemplate === "support" ||
    roleTemplate === "scheduling" ||
    roleTemplate === "sdr_triage"
      ? false
      : true;

  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_KNOWLEDGE_SCOPES, sales_process: defaultSalesProcess };
  }
  return {
    company_profile: raw.company_profile !== false,
    payment_rules: raw.payment_rules !== false,
    campaigns: raw.campaigns !== false,
    skills: raw.skills !== false,
    catalog: raw.catalog !== false,
    playbook: raw.playbook !== false,
    useful_links: raw.useful_links !== false,
    sales_process: typeof raw.sales_process === "boolean" ? raw.sales_process : defaultSalesProcess,
  };
}

function formatDateBR(iso: string): string {
  return new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

function isSkillWithinWindow(skill: CompanyAiSkill, nowMs: number): boolean {
  if (!skill.is_active) return false;
  if (skill.starts_at && new Date(skill.starts_at).getTime() > nowMs) return false;
  if (skill.ends_at && new Date(skill.ends_at).getTime() < nowMs) return false;
  return true;
}

function isSkillAllowedForAgent(skill: CompanyAiSkill, agentId?: string | null): boolean {
  if (!skill.allowed_agent_ids || skill.allowed_agent_ids.length === 0) return true;
  if (!agentId) return true;
  return skill.allowed_agent_ids.includes(agentId);
}

export async function fetchCompanyKnowledgeContext(
  companyId: string,
  agentId?: string | null,
): Promise<{
  knowledge: CompanyAiKnowledge | null;
  skills: CompanyAiSkill[];
}> {
  const [{ data: knowledgeRow }, { data: skillRows }] = await Promise.all([
    supabaseAdmin
      .from("company_ai_knowledge" as any)
      .select(
        "company_id, brand_summary, tone_of_voice, services_offered, services_not_offered, payment_rules, ethics_and_forbidden, useful_links, global_rules",
      )
      .eq("company_id", companyId)
      .maybeSingle(),
    supabaseAdmin
      .from("company_ai_skills" as any)
      .select(
        "id, company_id, slug, title, category, trigger_description, content, always_inject_summary, starts_at, ends_at, is_active, allowed_agent_ids, order_index",
      )
      .eq("company_id", companyId)
      .eq("is_active", true)
      .order("order_index", { ascending: true })
      .order("created_at", { ascending: true }),
  ]);

  const nowMs = Date.now();
  const activeSkills = ((skillRows as CompanyAiSkill[] | null) || []).filter(
    (s) => isSkillWithinWindow(s, nowMs) && isSkillAllowedForAgent(s, agentId),
  );

  let knowledge: CompanyAiKnowledge | null = null;
  if (knowledgeRow) {
    const rawLinks = (knowledgeRow as any).useful_links;
    knowledge = {
      ...(knowledgeRow as any),
      useful_links: Array.isArray(rawLinks) ? rawLinks : [],
    };
  }

  return { knowledge, skills: activeSkills };
}

/**
 * Compila as seções estruturadas de Context Engineering + Progressive Disclosure
 * para injeção limpa no system prompt do agente.
 */
export function buildCompanyKnowledgePromptSections({
  knowledge,
  skills,
  scopes,
  roleTemplate,
  applyVars,
}: {
  knowledge: CompanyAiKnowledge | null;
  skills: CompanyAiSkill[];
  scopes: KnowledgeScopes;
  roleTemplate?: string | null;
  applyVars: (text: string) => string;
}): {
  sections: string[];
  hasOnDemandSkills: boolean;
} {
  const sections: string[] = [];

  // 1. Papel padrão (quando o agente usa template guiado sem precisar escrever prompt gigante)
  if (roleTemplate && roleTemplate !== "custom" && roleTemplate in ROLE_TEMPLATES) {
    const tpl = ROLE_TEMPLATES[roleTemplate as Exclude<RoleTemplateId, "custom">];
    sections.push(`<papel_padrao>\n${tpl.directive}\n</papel_padrao>`);
  }

  // 2. Base Única da Empresa (blocos compactos filtrados pelos scopes do agente)
  if (knowledge) {
    const companyBlocks: string[] = [];

    if (scopes.company_profile) {
      if (knowledge.brand_summary?.trim()) {
        companyBlocks.push(`SOBRE A EMPRESA:\n${applyVars(knowledge.brand_summary.trim())}`);
      }
      if (knowledge.tone_of_voice?.trim()) {
        companyBlocks.push(`TOM DE VOZ OFICIAL:\n${applyVars(knowledge.tone_of_voice.trim())}`);
      }
      if (knowledge.services_offered?.trim()) {
        companyBlocks.push(
          `SERVIÇOS QUE ATENDEMOS:\n${applyVars(knowledge.services_offered.trim())}`,
        );
      }
      if (knowledge.services_not_offered?.trim()) {
        companyBlocks.push(
          `O QUE NÃO ATENDEMOS (E COMO CONTORNAR):\n${applyVars(knowledge.services_not_offered.trim())}`,
        );
      }
      if (knowledge.ethics_and_forbidden?.trim()) {
        companyBlocks.push(
          `ÉTICA E TERMOS PROIBIDOS:\n${applyVars(knowledge.ethics_and_forbidden.trim())}`,
        );
      }
      if (knowledge.global_rules?.trim()) {
        companyBlocks.push(
          `REGRAS GERAIS DA EMPRESA:\n${applyVars(knowledge.global_rules.trim())}`,
        );
      }
    }

    if (scopes.payment_rules && knowledge.payment_rules?.trim()) {
      companyBlocks.push(
        `POLÍTICA OFICIAL DE PAGAMENTO:\n${applyVars(knowledge.payment_rules.trim())}`,
      );
    }

    if (scopes.useful_links && knowledge.useful_links.length > 0) {
      const linksList = knowledge.useful_links
        .filter((l) => l && l.label && l.url)
        .map(
          (l) =>
            `- ${l.label}: ${applyVars(l.url)}${l.when_to_use ? ` (${applyVars(l.when_to_use)})` : ""}`,
        )
        .join("\n");
      if (linksList) {
        companyBlocks.push(`LINKS OFICIAIS:\n${linksList}`);
      }
    }

    if (companyBlocks.length > 0) {
      sections.push(`<base_da_empresa>\n${companyBlocks.join("\n\n")}\n</base_da_empresa>`);
    }
  }

  // 3. Campanhas Vigentes (filtradas por data automaticamente)
  const campaignSkills = scopes.campaigns ? skills.filter((s) => s.category === "campaign") : [];

  if (campaignSkills.length > 0) {
    const campaignLines = campaignSkills.map((c) => {
      const windowLabel = c.ends_at ? ` (válida até ${formatDateBR(c.ends_at)})` : "";
      const summary = c.always_inject_summary
        ? `\n  Resumo: ${applyVars(c.content.trim().slice(0, 320))}`
        : "";
      return `- [${c.slug}] ${c.title}${windowLabel}: ${applyVars(c.trigger_description)}${summary}`;
    });
    sections.push(
      `<campanhas_vigentes>\nCampanhas ativas hoje (use 'consultar_conhecimento_empresa' com o slug se precisar de todas as regras):\n${campaignLines.join("\n")}\n</campanhas_vigentes>`,
    );
  }

  // 4. Índice de Skills sob demanda (Progressive Disclosure — 1 linha por skill)
  const otherSkills = scopes.skills ? skills.filter((s) => s.category !== "campaign") : [];
  const selectableSkills = [...campaignSkills, ...otherSkills];

  if (otherSkills.length > 0) {
    const skillIndexLines = otherSkills.map(
      (s) => `- [${s.slug}] ${s.title}: ${applyVars(s.trigger_description)}`,
    );
    sections.push(
      `<skills_disponiveis>\nVocê possui módulos de conhecimento detalhados sob demanda. Quando o assunto abaixo surgir, ACIONE a ferramenta 'consultar_conhecimento_empresa' passando o slug ou termo:\n${skillIndexLines.join("\n")}\n</skills_disponiveis>`,
    );
  }

  return {
    sections,
    hasOnDemandSkills: selectableSkills.length > 0,
  };
}

/**
 * Executa a tool nativa 'consultar_conhecimento_empresa' (Progressive Disclosure).
 */
export async function queryCompanySkillOnDemand(
  companyId: string,
  agentId: string | null | undefined,
  rawQuery: string,
  applyVars: (text: string) => string,
  scopes?: KnowledgeScopes,
): Promise<{
  encontrado: boolean;
  total?: number;
  itens?: Array<{
    slug: string;
    titulo: string;
    categoria: string;
    vigencia: string | null;
    conteudo: string;
  }>;
  mensagem?: string;
}> {
  const { skills: allActiveSkills } = await fetchCompanyKnowledgeContext(companyId, agentId);
  const skills = scopes
    ? allActiveSkills.filter((s) => (s.category === "campaign" ? scopes.campaigns : scopes.skills))
    : allActiveSkills;
  if (skills.length === 0) {
    return {
      encontrado: false,
      mensagem: "Nenhum módulo de conhecimento ou campanha ativa encontrado para esta empresa.",
    };
  }

  const term = normalizeText(rawQuery || "");
  if (!term || term === "all" || term === "todos" || term === "campanhas") {
    const pool =
      term === "campanhas" ? skills.filter((s) => s.category === "campaign") : skills.slice(0, 5);
    return {
      encontrado: pool.length > 0,
      total: pool.length,
      itens: pool.map((s) => ({
        slug: s.slug,
        titulo: s.title,
        categoria: s.category,
        vigencia: s.ends_at ? `Válida até ${formatDateBR(s.ends_at)}` : null,
        conteudo: applyVars(s.content),
      })),
    };
  }

  // 1. Match exato por slug
  const exactSlug = skills.find((s) => normalizeText(s.slug) === term);
  if (exactSlug) {
    return {
      encontrado: true,
      total: 1,
      itens: [
        {
          slug: exactSlug.slug,
          titulo: exactSlug.title,
          categoria: exactSlug.category,
          vigencia: exactSlug.ends_at ? `Válida até ${formatDateBR(exactSlug.ends_at)}` : null,
          conteudo: applyVars(exactSlug.content),
        },
      ],
    };
  }

  // 2. Match parcial por slug, título, trigger ou conteúdo
  const tokens = term.split(/\s+/).filter((t) => t.length >= 2);
  const scored = skills
    .map((s) => {
      const haystack = normalizeText(
        `${s.slug} ${s.title} ${s.category} ${s.trigger_description} ${s.content}`,
      );
      let score = 0;
      if (haystack.includes(term)) score += 10;
      for (const t of tokens) {
        if (normalizeText(s.title).includes(t) || normalizeText(s.slug).includes(t)) score += 4;
        else if (haystack.includes(t)) score += 1;
      }
      return { skill: s, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  if (scored.length === 0) {
    return {
      encontrado: false,
      mensagem: `Nenhum tópico encontrado para "${rawQuery}". Slugs disponíveis: ${skills.map((s) => s.slug).join(", ")}`,
    };
  }

  return {
    encontrado: true,
    total: scored.length,
    itens: scored.map(({ skill: s }) => ({
      slug: s.slug,
      titulo: s.title,
      categoria: s.category,
      vigencia: s.ends_at ? `Válida até ${formatDateBR(s.ends_at)}` : null,
      conteudo: applyVars(s.content),
    })),
  };
}

function truncateBlock(text: string | null | undefined, maxChars: number): string {
  const clean = String(text || "").trim();
  if (!clean) return "";
  return clean.length > maxChars ? `${clean.slice(0, maxChars).trim()}...` : clean;
}

/**
 * Resumo compacto e com teto de tokens da Base Única da Empresa + Campanhas Vigentes
 * especificamente para o Live Sales Coach (sem instruções de tools que o Coach não possui).
 */
export async function getCompanyKnowledgeSummaryForCoach(
  companyId: string,
  options?: { includePaymentRules?: boolean },
): Promise<string> {
  try {
    const { knowledge, skills } = await fetchCompanyKnowledgeContext(companyId, null);
    const blocks: string[] = [];

    if (knowledge) {
      const brand = truncateBlock(knowledge.brand_summary, 320);
      if (brand) blocks.push(`SOBRE A EMPRESA: ${brand}`);

      const tone = truncateBlock(knowledge.tone_of_voice, 240);
      if (tone) blocks.push(`TOM DE VOZ: ${tone}`);

      const offered = truncateBlock(knowledge.services_offered, 320);
      if (offered) blocks.push(`SERVIÇOS QUE ATENDEMOS: ${offered}`);

      const notOffered = truncateBlock(knowledge.services_not_offered, 240);
      if (notOffered) blocks.push(`O QUE NÃO ATENDEMOS: ${notOffered}`);

      const ethics = truncateBlock(knowledge.ethics_and_forbidden, 280);
      if (ethics) blocks.push(`ÉTICA E PROIBIÇÕES: ${ethics}`);

      const globalRules = truncateBlock(knowledge.global_rules, 320);
      if (globalRules) blocks.push(`REGRAS GERAIS: ${globalRules}`);

      if (options?.includePaymentRules !== false) {
        const pay = truncateBlock(knowledge.payment_rules, 280);
        if (pay) blocks.push(`POLÍTICA DE PAGAMENTO: ${pay}`);
      }
    }

    const campaignSkills = skills.filter((s) => s.category === "campaign").slice(0, 3);
    if (campaignSkills.length > 0) {
      const campaignLines = campaignSkills.map((c) => {
        const windowLabel = c.ends_at ? ` (até ${formatDateBR(c.ends_at)})` : "";
        const summary = truncateBlock(c.content, 200);
        return `- ${c.title}${windowLabel}: ${summary || truncateBlock(c.trigger_description, 140)}`;
      });
      blocks.push(`CAMPANHAS VIGENTES:\n${campaignLines.join("\n")}`);
    }

    const joined = blocks.join("\n");
    return joined.length > 2400 ? `${joined.slice(0, 2400).trim()}...` : joined;
  } catch (err) {
    console.warn("[ai-context-builder] Erro ao carregar base da empresa para Sales Coach:", err);
    return "";
  }
}
