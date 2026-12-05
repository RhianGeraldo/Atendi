/* eslint-disable @typescript-eslint/no-explicit-any */
import type { CopilotAction, CopilotActionResult, CopilotContext, CopilotRole } from "./types";
import { settingsActions } from "./actions/settings";
import { crmActions } from "./actions/crm";
import { playbookActions } from "./actions/playbook";
import { tasksActions } from "./actions/tasks";
import { contactsActions } from "./actions/contacts";
import { analyticsActions } from "./actions/analytics";
import { conversationsActions } from "./actions/conversations";
import { quickMessagesActions } from "./actions/quick-messages";
import { intelligenceActions } from "./actions/intelligence";
import { callsActions } from "./actions/calls";
import { knowledgeActions } from "./actions/knowledge";
import { systemHelpActions } from "./actions/system-help";
import { todooActions } from "./actions/todoo";
import { ticketsActions } from "./actions/tickets";
import { aiControlActions } from "./actions/ai-control";
import { radarActions } from "./actions/radar";
import { teamChatActions } from "./actions/team-chat";
import { marketingActions } from "./actions/marketing";
import { salesCoachActions } from "./actions/sales-coach";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  assertCompanyUnitAccess,
  assertContactAccess,
  assertConversationAccess,
} from "@/lib/server/access-control";

export const allCopilotActions: CopilotAction[] = [
  ...settingsActions,
  ...crmActions,
  ...playbookActions,
  ...tasksActions,
  ...contactsActions,
  ...analyticsActions,
  ...conversationsActions,
  ...quickMessagesActions,
  ...intelligenceActions,
  ...callsActions,
  ...knowledgeActions,
  ...systemHelpActions,
  ...todooActions,
  ...ticketsActions,
  ...aiControlActions,
  ...radarActions,
  ...teamChatActions,
  ...marketingActions,
  ...salesCoachActions,
];

const ACTION_CATEGORY_META: Array<{
  key: string;
  label: string;
  summary: string;
  names: Set<string>;
}> = [
  {
    key: "conversas",
    label: "Conversas & WhatsApp",
    summary:
      "listar/ler conversas, enviar WhatsApp proativo, ligar/desligar IA na conversa, transferir, encerrar, notas internas e instâncias",
    names: new Set([
      ...conversationsActions.map((a) => a.name),
      ...aiControlActions.map((a) => a.name),
    ]),
  },
  {
    key: "todoo",
    label: "Todoo, Meu Dia & Metas",
    summary:
      "consultar meta, listar/atualizar leads do Meu Dia, cadastrar contatos/indicações, ver Quadro dos Sonhos e ranking da equipe",
    names: new Set(todooActions.map((a) => a.name)),
  },
  {
    key: "radar",
    label: "Radar de Riscos",
    summary: "listar alertas críticos de churn/insatisfação e marcar alertas como resolvidos",
    names: new Set(radarActions.map((a) => a.name)),
  },
  {
    key: "tickets",
    label: "Chamados / Tickets",
    summary: "listar, abrir, responder e atualizar status/concluir chamados internos",
    names: new Set(ticketsActions.map((a) => a.name)),
  },
  {
    key: "equipe",
    label: "Chat Interno da Equipe",
    summary: "listar canais internos e enviar recados diretos para colegas ou gerentes",
    names: new Set(teamChatActions.map((a) => a.name)),
  },
  {
    key: "marketing",
    label: "Campanhas & Tráfego Pago",
    summary: "consultar campanhas de disparo em massa e resumo de leads de anúncios Meta Ads",
    names: new Set(marketingActions.map((a) => a.name)),
  },
  {
    key: "treinamento",
    label: "Sales Coach & Objeções",
    summary: "consultar objeções reais dos clientes e dicas do Sales Coach para quebrar objeções",
    names: new Set(salesCoachActions.map((a) => a.name)),
  },
  {
    key: "contatos",
    label: "Contatos",
    summary: "buscar, criar, atualizar contatos, gerenciar etiquetas e origens",
    names: new Set(contactsActions.map((a) => a.name)),
  },
  {
    key: "crm",
    label: "Funil / CRM",
    summary: "listar funis e etapas, criar, mover e atualizar oportunidades",
    names: new Set(crmActions.map((a) => a.name)),
  },
  {
    key: "tarefas",
    label: "Tarefas & Lembretes",
    summary: "listar, criar e concluir tarefas e lembretes de retorno",
    names: new Set(tasksActions.map((a) => a.name)),
  },
  {
    key: "mensagens_rapidas",
    label: "Mensagens Rápidas",
    summary: "listar, criar, editar e excluir templates de mensagens rápidas",
    names: new Set(quickMessagesActions.map((a) => a.name)),
  },
  {
    key: "relatorios",
    label: "Métricas & Inteligência",
    summary: "resumo do dashboard, taxa de conversão, desempenho e análises",
    names: new Set([
      ...analyticsActions.map((a) => a.name),
      ...intelligenceActions.map((a) => a.name),
    ]),
  },
  {
    key: "ligacoes",
    label: "Ligações / Chamadas",
    summary: "listar chamadas e consultar transcrições de ligações",
    names: new Set(callsActions.map((a) => a.name)),
  },
  {
    key: "configuracoes",
    label: "Configurações, Catálogo & Agentes IA",
    summary:
      "SLA, etiquetas, motivos de encerramento, equipe, unidades, listar/pausar agentes IA, atualizar catálogo de serviços, Base da Empresa e campanhas/skills",
    names: new Set([
      ...settingsActions.map((a) => a.name),
      "listar_agentes_ia",
      "alternar_status_agente_ia",
      "salvar_servico_catalogo",
      "atualizar_base_empresa",
      "salvar_campanha_skill_empresa",
      "salvar_procedimento_playbook",
    ]),
  },
];

export const DIRECT_COPILOT_TOOL_NAMES = new Set<string>([
  "consultar_base_empresa",
  "buscar_servicos_catalogo",
  "consultar_playbook",
  "consultar_ajuda_sistema",
  "consultar_conversa",
]);

function normalizeSearch(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

/**
 * Gera um mapa compacto (1 linha por categoria) apenas com as capacidades
 * que o usuário autenticado tem permissão para executar.
 */
export function buildCopilotCapabilityMap(authorizedActions: CopilotAction[]): string {
  const authorizedNames = new Set(authorizedActions.map((a) => a.name));
  const lines: string[] = [];

  for (const cat of ACTION_CATEGORY_META) {
    const count = [...cat.names].filter((n) => authorizedNames.has(n)).length;
    if (count > 0) {
      lines.push(`- ${cat.key} (${cat.label} — ${count} ações): ${cat.summary}`);
    }
  }

  return lines.join("\n");
}

/**
 * Busca ferramentas autorizadas sob demanda (Progressive Tool Discovery),
 * retornando apenas os schemas necessários para a tarefa solicitada.
 */
export function searchAuthorizedCopilotTools(
  authorizedActions: CopilotAction[],
  queryOrCategory: string,
  limit = 6,
): Array<{
  nome: string;
  titulo: string;
  descricao: string;
  parametros: any;
}> {
  const pool = authorizedActions.filter((a) => !DIRECT_COPILOT_TOOL_NAMES.has(a.name));
  const term = normalizeSearch(queryOrCategory || "");

  if (!term) {
    return pool.slice(0, limit).map((a) => ({
      nome: a.name,
      titulo: a.label,
      descricao: a.description,
      parametros: a.parameters,
    }));
  }

  // 1. Match direto por categoria
  const matchedCat = ACTION_CATEGORY_META.find(
    (c) => normalizeSearch(c.key) === term || normalizeSearch(c.label).includes(term),
  );
  if (matchedCat) {
    const catTools = pool.filter((a) => matchedCat.names.has(a.name));
    if (catTools.length > 0) {
      return catTools.slice(0, Math.max(limit, 10)).map((a) => ({
        nome: a.name,
        titulo: a.label,
        descricao: a.description,
        parametros: a.parameters,
      }));
    }
  }

  // 2. Busca por relevância em nome, título, descrição e parâmetros
  const tokens = term.split(/\s+/).filter((t) => t.length >= 2);
  const scored = pool
    .map((a) => {
      const nameNorm = normalizeSearch(a.name.replace(/_/g, " "));
      const labelNorm = normalizeSearch(a.label);
      const descNorm = normalizeSearch(a.description);
      const hay = `${nameNorm} ${labelNorm} ${descNorm}`;
      let score = 0;
      if (nameNorm.includes(term)) score += 12;
      if (labelNorm.includes(term)) score += 10;
      if (descNorm.includes(term)) score += 6;
      for (const tok of tokens) {
        if (nameNorm.includes(tok)) score += 5;
        else if (labelNorm.includes(tok)) score += 4;
        else if (descNorm.includes(tok)) score += 2;
      }
      return { action: a, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return scored.map(({ action: a }) => ({
    nome: a.name,
    titulo: a.label,
    descricao: a.description,
    parametros: a.parameters,
  }));
}

const actionsByName = new Map<string, CopilotAction>();
for (const action of allCopilotActions) {
  actionsByName.set(action.name, action);
}

const ROLE_RANK: Record<CopilotRole, number> = {
  agent: 1,
  manager: 2,
  admin_company: 3,
  super_admin: 4,
};

/**
 * Valida se o usuário tem autorização para executar a ação
 */
export function isActionAuthorized(action: CopilotAction, context: CopilotContext): boolean {
  if (context.userRole === "super_admin") return true;

  // Verificar hierarquia mínima de papel
  if (action.minRole) {
    const userWeight = ROLE_RANK[context.userRole] || 1;
    const requiredWeight = ROLE_RANK[action.minRole] || 1;
    if (userWeight < requiredWeight) {
      return false;
    }
  }

  // Se a ação exige acesso à matriz
  if (action.requiresMatriz && !context.hasMatrizAccess && context.userRole !== "admin_company") {
    return false;
  }

  // Administrador da empresa tem acesso a todos os menus internos
  if (context.userRole === "admin_company") return true;

  // Para atendente ou gerente, checar se tem o menu correspondente
  if (action.requiredMenu) {
    if (!context.allowedMenus.includes(action.requiredMenu)) {
      return false;
    }
  }

  return true;
}

/**
 * Retorna somente as ações permitidas para o perfil do usuário
 */
export function getAuthorizedCopilotActions(context: CopilotContext): CopilotAction[] {
  return allCopilotActions.filter((action) => isActionAuthorized(action, context));
}

async function assertCopilotParamsScope(params: any, context: CopilotContext) {
  if (typeof params.conversa_id === "string" && params.conversa_id) {
    await assertConversationAccess(context.userId, params.conversa_id);
  }
  if (typeof params.contato_id === "string" && params.contato_id) {
    await assertContactAccess(context.userId, params.contato_id);
  }
  if (typeof params.oportunidade_id === "string" && params.oportunidade_id) {
    const { data: opp } = await supabaseAdmin
      .from("opportunities")
      .select("company_id, unit_id")
      .eq("id", params.oportunidade_id)
      .maybeSingle();
    if (!opp) throw new Error("Oportunidade não encontrada.");
    await assertCompanyUnitAccess(context.userId, (opp as any).company_id, opp.unit_id);
  }
  if (typeof params.tarefa_id === "string" && params.tarefa_id) {
    const { data: task } = await supabaseAdmin
      .from("tasks")
      .select("company_id, unit_id, assigned_to")
      .eq("id", params.tarefa_id)
      .maybeSingle();
    if (!task) throw new Error("Tarefa não encontrada.");
    if (task.assigned_to !== context.userId) {
      await assertCompanyUnitAccess(context.userId, (task as any).company_id, task.unit_id);
    }
  }
}

/**
 * Executa uma ação de forma segura
 */
export async function executeCopilotAction(
  name: string,
  params: any,
  context: CopilotContext,
): Promise<CopilotActionResult> {
  const action = actionsByName.get(name);
  if (!action) {
    return {
      success: false,
      message: `Ação "${name}" não encontrada no sistema.`,
    };
  }

  // Guarda de permissão
  if (!isActionAuthorized(action, context)) {
    return {
      success: false,
      message: `Acesso negado: Seu perfil de ${context.userRole} não tem permissão para executar "${action.label}".`,
    };
  }

  // Guarda de escopo: IDs recebidos precisam estar ao alcance do usuário (unidade/Rede/empresa)
  try {
    await assertCopilotParamsScope(params || {}, context);
  } catch (err: any) {
    return { success: false, message: `Acesso negado: ${err?.message || "fora do seu escopo."}` };
  }

  try {
    const result = await action.execute(params || {}, context);
    return result;
  } catch (err: any) {
    console.error(`[CopilotAction] Erro ao executar ação ${name}:`, err);
    return {
      success: false,
      message: `Erro na execução de ${action.label}: ${err?.message || "Erro desconhecido"}`,
    };
  }
}
