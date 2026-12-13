/* eslint-disable @typescript-eslint/no-explicit-any, no-useless-escape */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { sendPlatformMessage } from "./message-sender";
import { scheduleMessage, cancelScheduledMessagesForConversation } from "./scheduled-messages";
import { sendMetaCapiEvent } from "./meta-capi";
import { analyzeTicketWithAI } from "./ticket-ai";
import {
  buildCompanyKnowledgePromptSections,
  fetchCompanyKnowledgeContext,
  queryCompanySkillOnDemand,
  resolveKnowledgeScopes,
} from "./ai-context-builder";
import {
  buildDiscoveryChecklist,
  buildDynamicStagePrompt,
  buildIntentAndChecklistPrompt,
  detectConversationIntent,
  formatSalesStrategyCompact,
  normalizeSalesFunnelSteps,
  resolveCurrentSalesState,
  type ConversationSalesState,
  type SalesFunnelStepConfig,
} from "@/lib/sales-methodology";

/**
 * Normaliza valores monetários para número float (ex: "R$ 1.500,50", "1500,00", 1500 -> 1500.5)
 */
function parseCurrencyValue(val: any): number {
  if (typeof val === "number" && !isNaN(val)) return val;
  if (!val) return 0;
  const str = String(val).trim();
  const clean = str.replace(/[^\d,\.]/g, "");
  if (!clean) return 0;

  if (clean.includes(",") && clean.includes(".")) {
    if (clean.indexOf(".") < clean.indexOf(",")) {
      return parseFloat(clean.replace(/\./g, "").replace(",", ".")) || 0;
    } else {
      return parseFloat(clean.replace(/,/g, "")) || 0;
    }
  }

  if (clean.includes(",")) {
    return parseFloat(clean.replace(",", ".")) || 0;
  }

  return parseFloat(clean) || 0;
}

/**
 * Detecta se o nome cadastrado no contato é na verdade um username/handle de rede social,
 * um identificador técnico, telefone ou placeholder (ex: "deh_machado", "@deh_machado",
 * "rhiangeraldo_", "5533987182083", "Usuário Instagram").
 */
export function sanitizeHumanName(name: string | null | undefined): string {
  if (!name) return "";
  // Remove emojis, símbolos decorativos e caracteres fora de letras/espaços/hífen/apóstrofo
  return name
    .replace(/[^\p{L}\s'-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isPlaceholderOrUsername(
  name: string | null | undefined,
  instagramUsername?: string | null,
  phone?: string | null,
): boolean {
  if (!name) return true;
  const clean = name.trim();
  if (!clean || clean.length < 2) return true;

  // 1. Inicia com @ (ex: @deh_machado)
  if (clean.startsWith("@")) return true;

  // 2. Compara com instagram_username (com ou sem @, case-insensitive)
  if (instagramUsername) {
    const cleanIg = instagramUsername.replace(/^@/, "").toLowerCase().trim();
    const cleanNameLower = clean.toLowerCase();
    if (cleanNameLower === cleanIg || cleanNameLower === `@${cleanIg}`) return true;
  }

  // 3. Rejeita nomes compostos apenas por emojis, símbolos, pontuação ou menos de 2 letras reais
  // (ex: "❤️❤️❤️❤️🙏🙏🙏🙏", "...", "✨🌸", "A.", "~")
  const lettersOnly = clean.replace(/[^\p{L}]/gu, "");
  if (lettersOnly.length < 2) return true;

  // Se o primeiro token após remover símbolos tiver apenas 1 letra e o nome todo tiver <= 3 letras (ex: "A. B.", "J.")
  const sanitized = sanitizeHumanName(clean);
  const tokens = sanitized.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  if (tokens[0].length < 2 && lettersOnly.length <= 3) return true;

  // 4. Placeholders conhecidos de sistema / webhooks
  const lower = sanitized.toLowerCase();
  const placeholders = [
    "usuário instagram",
    "usuario instagram",
    "instagram user",
    "usuário",
    "usuario",
    "contato",
    "lead",
    "visitante",
    "desconhecido",
    "indefinido",
    "sem nome",
    "não informado",
    "nao informado",
    "cliente",
  ];
  if (placeholders.some((p) => lower === p || lower.startsWith(`${p} `))) return true;

  // 5. É telefone ou sequência numérica (ex: "5533987182083", "+55 33 98718-2083", "(33) 98718-2083")
  const digitsOnly = clean.replace(/\D/g, "");
  if (digitsOnly.length >= 8 && clean.replace(/[\d\s+\-().]/g, "").length === 0) {
    return true;
  }
  if (phone) {
    const phoneDigits = phone.replace(/\D/g, "");
    if (digitsOnly === phoneDigits && digitsOnly.length > 0) return true;
  }

  // 6. Handles de Instagram: geralmente não têm espaço e contêm '_' ou números no meio/fim
  if (clean.includes("_")) return true;
  if (!clean.includes(" ") && /[a-z]+[0-9]{2,}/i.test(clean)) return true;

  // 7. Perfis claramente comerciais/empresariais ou genéricos no WhatsApp (não são nomes próprios)
  const normalizedWords = lower
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/\s+/)
    .filter(Boolean);
  const businessKeywords = new Set([
    "loja",
    "store",
    "shop",
    "studio",
    "estudio",
    "atelie",
    "clinica",
    "salao",
    "barbearia",
    "estetica",
    "oficial",
    "official",
    "vendas",
    "suporte",
    "atendimento",
    "financeiro",
    "comercial",
    "delivery",
    "restaurante",
    "lanchonete",
    "pizzaria",
    "academia",
    "imobiliaria",
    "consultoria",
    "servicos",
    "distribuidora",
    "farmacia",
    "mercado",
    "supermercado",
    "autopecas",
    "oficina",
    "advocacia",
    "contabilidade",
    "assessoria",
    "agencia",
    "boutique",
    "modas",
    "acessorios",
    "importados",
    "eletronicos",
    "informatica",
    "assistencia",
    "papelaria",
    "petshop",
    "veterinaria",
    "otica",
    "joalheria",
    "padaria",
    "confeitaria",
    "doceria",
    "marmitaria",
    "acaiteria",
    "sorveteria",
    "hortifruti",
    "acougue",
    "deposito",
    "construcao",
    "transportes",
    "mudancas",
    "turismo",
    "pousada",
    "eventos",
    "fotografia",
    "producoes",
    "grafica",
    "personalizados",
    "floricultura",
    "artesanato",
    "despachante",
    "autoescola",
    "igreja",
    "ministerio",
    "secretaria",
    "recepcao",
    "central",
    "sac",
    "ltda",
    "eireli",
    "adm",
    "admin",
  ]);
  if (normalizedWords.some((w) => businessKeywords.has(w))) {
    return true;
  }

  return false;
}

/**
 * Sanitizador rigoroso para mensagens destinadas ao cliente (DLP).
 * Garante que nenhuma tag interna, comando em colchetes ou marcação de bastidor
 * seja enviada para o WhatsApp/canais de atendimento.
 */
function sanitizeCustomerFacingText(text: string | null | undefined): string {
  if (!text) return "";
  let cleaned = String(text).trim();

  // Remove qualquer assinatura técnica auto-gerada no início
  const selfSignatureMatch = cleaned.match(/^([A-Za-z0-9 _\-\*]+):\s*([\s\S]*)$/);
  if (
    selfSignatureMatch &&
    !selfSignatureMatch[1].toLowerCase().includes("http") &&
    !selfSignatureMatch[1].toLowerCase().includes("www")
  ) {
    cleaned = selfSignatureMatch[2].trim();
  }

  // Remove tags conhecidas de ação (com ou sem argumentos, tolerante a espaços)
  cleaned = cleaned.replace(
    /\[\s*(?:CRIAR[_\s]?OPORTUNIDADE|ATUALIZAR[_\s]?OPORTUNIDADE|MOVER[_\s]?OPORTUNIDADE|TRANSFERIR[_\s]?AGENTE|TRANSFERIR|ENCERRAR|CRIAR[_\s]?TAREFA|AGENDAR[_\s]?MENSAGEM|ABRIR[_\s]?TICKET|TICKET|OPORTUNIDADE|TAREFA)(?::[\s\S]*?)?\]/gi,
    "",
  );

  // Remove quaisquer outras tags residuais de comandos em caixa alta entre colchetes
  cleaned = cleaned.replace(/\[\s*[A-Z0-9_\-\s]{3,40}(?::[\s\S]*?)?\]/g, "");

  // Normaliza quebras de linha múltiplas residuais
  cleaned = cleaned.replace(/\n{3,}/g, "\n\n").trim();

  return cleaned;
}

/**
 * Limpa prompts customizados para garantir que instruções legadas
 * que ordenavam cuspir tags sejam neutralizadas e convertidas para ferramentas nativas.
 */
function cleanPromptDirective(prompt: string | null | undefined): string {
  if (!prompt) return "";
  let p = prompt;
  p = p.replace(
    /(?:Use|Inclua|utilize)?\s*(?:a|exatamente a)?\s*tag\s*\[[A-Z0-9_\-\s:\|]+\]/gi,
    "Use a ferramenta nativa correspondente",
  );
  p = p.replace(/\[\s*(?:CRIAR_|ATUALIZAR_|MOVER_|TRANSFERIR|ENCERRAR|ABRIR_).*?\]/gi, "");
  return p.trim();
}

/**
 * Parser resiliente de datas para PostgreSQL (TIMESTAMPTZ) ancorado no Horário de Brasília (America/Sao_Paulo / UTC-3).
 * Garante que agendamentos (amanhã às 10h, DD/MM/YYYY, termos relativos) sejam gravados no UTC correto,
 * independentemente do fuso horário da máquina ou servidor em nuvem (Vercel/Docker em UTC).
 */
export function parseTaskDueDate(rawDate: string | undefined | null): string {
  const nowUtc = new Date();
  const spString = nowUtc.toLocaleString("en-US", { timeZone: "America/Sao_Paulo" });
  const spNow = new Date(spString);

  if (!rawDate || typeof rawDate !== "string" || !rawDate.trim()) {
    const d = new Date(spNow);
    d.setDate(d.getDate() + 1);
    // 10:00 Horário de Brasília = 13:00 UTC
    return new Date(
      Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 13, 0, 0, 0),
    ).toISOString();
  }

  const trimmed = rawDate.trim();

  // Se já for ISO completo com timezone (Z ou +/-)
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const direct = new Date(trimmed);
    if (!isNaN(direct.getTime())) return direct.toISOString();
  }

  // Formato ISO sem timezone: YYYY-MM-DD ou YYYY-MM-DDTHH:mm ou YYYY-MM-DD HH:mm
  const isoMatch = trimmed.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?/,
  );
  if (isoMatch) {
    const year = parseInt(isoMatch[1], 10);
    const month = parseInt(isoMatch[2], 10) - 1;
    const day = parseInt(isoMatch[3], 10);
    const hour = isoMatch[4] ? parseInt(isoMatch[4], 10) : 10;
    const min = isoMatch[5] ? parseInt(isoMatch[5], 10) : 0;
    // Em Brasília (UTC-3), hora local + 3h = UTC
    return new Date(Date.UTC(year, month, day, hour + 3, min, 0, 0)).toISOString();
  }

  // Formato brasileiro DD/MM/YYYY ou DD/MM/YYYY HH:mm
  const brMatch = trimmed.match(/^(\d{1,2})[/\-](\d{1,2})[/\-](\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (brMatch) {
    const day = parseInt(brMatch[1], 10);
    const month = parseInt(brMatch[2], 10) - 1;
    const year = parseInt(brMatch[3], 10);
    const hour = brMatch[4] ? parseInt(brMatch[4], 10) : 10;
    const min = brMatch[5] ? parseInt(brMatch[5], 10) : 0;
    return new Date(Date.UTC(year, month, day, hour + 3, min, 0, 0)).toISOString();
  }

  // Termos relativos em português
  const lower = trimmed.toLowerCase();
  let targetHour = 10;
  let targetMinute = 0;
  const timeMatch = lower.match(/(?:às|as|ás|:)\s*(\d{1,2})(?:[h:](\d{2})?)?/i);
  if (timeMatch) {
    targetHour = parseInt(timeMatch[1], 10);
    if (timeMatch[2]) targetMinute = parseInt(timeMatch[2], 10);
  }

  if (lower.includes("hoje")) {
    const currentSpHour = spNow.getHours();
    const effectiveHour = targetHour > currentSpHour ? targetHour : currentSpHour + 2;
    return new Date(
      Date.UTC(
        spNow.getFullYear(),
        spNow.getMonth(),
        spNow.getDate(),
        effectiveHour + 3,
        targetMinute,
        0,
        0,
      ),
    ).toISOString();
  }

  if (lower.includes("amanhã") || lower.includes("amanha")) {
    const d = new Date(spNow);
    d.setDate(d.getDate() + 1);
    return new Date(
      Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), targetHour + 3, targetMinute, 0, 0),
    ).toISOString();
  }

  const inDaysMatch = lower.match(/(?:daqui a|em)\s+(\d+)\s+dias?/i);
  if (inDaysMatch) {
    const days = parseInt(inDaysMatch[1], 10);
    const d = new Date(spNow);
    d.setDate(d.getDate() + days);
    return new Date(
      Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), targetHour + 3, targetMinute, 0, 0),
    ).toISOString();
  }

  const inHoursMatch = lower.match(/(?:daqui a|em)\s+(\d+)\s+horas?/i);
  if (inHoursMatch) {
    const hours = parseInt(inHoursMatch[1], 10);
    return new Date(Date.now() + hours * 3600 * 1000).toISOString();
  }

  const weekDays = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
  for (let i = 0; i < weekDays.length; i++) {
    if (lower.includes(weekDays[i])) {
      const currentDay = spNow.getDay();
      let diff = i - currentDay;
      if (diff <= 0) diff += 7;
      const d = new Date(spNow);
      d.setDate(d.getDate() + diff);
      return new Date(
        Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), targetHour + 3, targetMinute, 0, 0),
      ).toISOString();
    }
  }

  // Fallback seguro: amanhã às 10h (Horário de Brasília)
  const d = new Date(spNow);
  d.setDate(d.getDate() + 1);
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 13, 0, 0, 0)).toISOString();
}

/**
 * Resolve o stageId de forma tolerante (por UUID ou por nome aproximado na pipeline)
 */
async function resolveStageId(
  pipelineId: string | null,
  stageInput: string | null | undefined,
): Promise<string | null> {
  if (!pipelineId) return null;

  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (stageInput && uuidRegex.test(stageInput.trim())) {
    const { data: stage } = await supabaseAdmin
      .from("pipeline_stages")
      .select("id")
      .eq("id", stageInput.trim())
      .eq("pipeline_id", pipelineId)
      .maybeSingle();
    if (stage) return stage.id;
  }

  if (stageInput && stageInput.trim()) {
    const cleanName = stageInput.trim().replace(/^['"]|['"]$/g, "");
    const { data: matchedStage } = await supabaseAdmin
      .from("pipeline_stages")
      .select("id")
      .eq("pipeline_id", pipelineId)
      .ilike("name", `%${cleanName}%`)
      .order("order", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (matchedStage) return matchedStage.id;
  }

  const { data: firstStage } = await supabaseAdmin
    .from("pipeline_stages")
    .select("id")
    .eq("pipeline_id", pipelineId)
    .order("order", { ascending: true })
    .limit(1)
    .maybeSingle();

  return firstStage?.id || null;
}

/**
 * Detecta delegação para colega de IA via tag legada ou fallback semântico no texto
 */
function detectColleagueTransferFromText(
  text: string | null | undefined,
  colleagues: any[],
): string | null {
  if (!text || !colleagues || colleagues.length === 0) return null;

  const tagMatch = text.match(/\[TRANSFERIR_?AGENTE:\s*(.*?)\]/i);
  if (tagMatch && tagMatch[1]?.trim()) {
    return tagMatch[1].trim();
  }

  for (const c of colleagues) {
    const escapedFull = c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const colleagueFirstName = c.name.split(/\s+/)[0];
    const escapedFirst = colleagueFirstName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const nameGroup =
      escapedFirst && escapedFirst.toLowerCase() !== escapedFull.toLowerCase()
        ? `${escapedFull}|${escapedFirst}`
        : escapedFull;

    const pattern = new RegExp(
      `(?:(?:vou|estou|j[áa]\\s+estou)\\s+(?:te\\s+|lhe\\s+)?)?(?:transferir|transferindo|passar|passando|encaminhar|encaminhando|chamar|chamando|direcionar|direcionando)(?:\\s+(?:voc[eê]|o\\s+atendimento|a\\s+conversa))?(?:\\s+(?:para|pra))?\\s+(?:a\\s+|o\\s+)?(?:noss[ao]\\s+[^.,!?;\\n]{0,40}?\\s+)?(${nameGroup})\\b`,
      "i",
    );
    if (pattern.test(text)) {
      return c.name;
    }
  }

  return null;
}

/**
 * Resolve o colega de IA por UUID ou nome
 */
function resolveColleagueAgentId(
  colleagues: any[],
  agentInput: string | null | undefined,
): string | null {
  if (!agentInput || !colleagues || colleagues.length === 0) return null;
  const trimmed = agentInput.trim();

  const byId = colleagues.find((c) => c.id.toLowerCase() === trimmed.toLowerCase());
  if (byId) return byId.id;

  const lower = trimmed.toLowerCase();
  const byName = colleagues.find(
    (c) =>
      c.name.toLowerCase() === lower ||
      c.name.toLowerCase().includes(lower) ||
      lower.includes(c.name.toLowerCase()) ||
      (c.ai_type && c.ai_type.toLowerCase().includes(lower)),
  );
  if (byName) return byName.id;

  return null;
}

/**
 * Resolve departamento por UUID ou nome
 */
async function resolveDepartmentId(
  companyId: string,
  deptInput: string | null | undefined,
): Promise<string | null> {
  if (!deptInput || !deptInput.trim()) return null;
  const trimmed = deptInput.trim();

  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (uuidRegex.test(trimmed)) {
    const { data: dept } = await supabaseAdmin
      .from("departments")
      .select("id")
      .eq("id", trimmed)
      .eq("company_id", companyId)
      .maybeSingle();
    if (dept) return dept.id;
  }

  const { data: matchedDept } = await supabaseAdmin
    .from("departments")
    .select("id")
    .eq("company_id", companyId)
    .ilike("name", `%${trimmed}%`)
    .limit(1)
    .maybeSingle();

  return matchedDept?.id || null;
}

/**
 * Resolução inteligente e hierárquica do Agente de IA para uma conversa:
 * 1. Prioridade 1: Agente atual da conversa (preserva delegação multi-agente ou escolha manual enquanto estiver ativo)
 * 2. Prioridade 2: Agente ativo vinculado diretamente à instância/canal (instance_id), priorizando is_main_agent e active_by_default
 * 3. Prioridade 3: Agente ativo vinculado à unidade física (unit_id), priorizando is_main_agent e active_by_default
 * 4. Prioridade 4: Agente Principal ativo da empresa (is_main_agent = true)
 * 5. Prioridade 5: Agente ativo por padrão (active_by_default = true)
 * 6. Fallback final: Primeiro agente ativo disponível na empresa
 */
export async function resolveAiAgentForConversation({
  companyId,
  instanceId,
  unitId,
  currentAgentId,
}: {
  companyId: string;
  instanceId?: string | null;
  unitId?: string | null;
  currentAgentId?: string | null;
}): Promise<{
  agent: { id: string; name: string; is_main_agent: boolean; active_by_default: boolean } | null;
  aiActive: boolean;
}> {
  // 1. Prioridade 1: Se a conversa já possui um agente (ex: delegação multi-agente em andamento), preservar enquanto estiver ativo
  if (currentAgentId) {
    const { data: currentAgent } = await supabaseAdmin
      .from("ai_agents")
      .select("id, name, is_main_agent, active_by_default, is_active")
      .eq("id", currentAgentId)
      .eq("company_id", companyId)
      .eq("is_active", true)
      .maybeSingle();

    if (currentAgent) {
      return {
        agent: currentAgent,
        aiActive: true,
      };
    }
  }

  // 2. Prioridade 2: Agente ativo vinculado especificamente a este canal/instância (instance_id ou instance_ids)
  // Ordena por is_main_agent DESC e active_by_default DESC para escolher sempre o agente de entrada (ex: SDR)
  if (instanceId) {
    const { data: instanceAgents } = await supabaseAdmin
      .from("ai_agents")
      .select("id, name, is_main_agent, active_by_default, is_active")
      .eq("company_id", companyId)
      .or(`instance_id.eq.${instanceId},instance_ids.cs.{${instanceId}}`)
      .eq("is_active", true)
      .order("is_main_agent", { ascending: false })
      .order("active_by_default", { ascending: false })
      .limit(1);

    if (instanceAgents && instanceAgents.length > 0) {
      const instanceAgent = instanceAgents[0];
      return {
        agent: instanceAgent,
        aiActive: Boolean(instanceAgent.active_by_default),
      };
    }
  }

  // 3. Prioridade 3: Agente ativo vinculado à unidade física (apenas agentes sem restrição de canal específico)
  if (unitId) {
    const { data: unitAgents } = await supabaseAdmin
      .from("ai_agents")
      .select("id, name, is_main_agent, active_by_default, is_active")
      .eq("company_id", companyId)
      .eq("unit_id", unitId)
      .is("instance_id", null)
      .eq("is_active", true)
      .order("is_main_agent", { ascending: false })
      .order("active_by_default", { ascending: false })
      .limit(1);

    if (unitAgents && unitAgents.length > 0) {
      const unitAgent = unitAgents[0];
      return {
        agent: unitAgent,
        aiActive: Boolean(unitAgent.active_by_default),
      };
    }
  }

  // 4. Prioridade 4: Agente Principal GLOBAL da empresa (instance_id IS NULL e unit_id IS NULL)
  // Agentes vinculados a um canal ou unidade específica NUNCA vazam para outros canais!
  const { data: mainAgents } = await supabaseAdmin
    .from("ai_agents")
    .select("id, name, is_main_agent, active_by_default, is_active")
    .eq("company_id", companyId)
    .is("instance_id", null)
    .is("unit_id", null)
    .eq("is_active", true)
    .eq("is_main_agent", true)
    .limit(1);

  if (mainAgents && mainAgents.length > 0) {
    const mainAgent = mainAgents[0];
    return {
      agent: mainAgent,
      aiActive: Boolean(mainAgent.active_by_default),
    };
  }

  // 5. Prioridade 5: Agente GLOBAL ativo por padrão (instance_id IS NULL e unit_id IS NULL)
  const { data: defaultAgents } = await supabaseAdmin
    .from("ai_agents")
    .select("id, name, is_main_agent, active_by_default, is_active")
    .eq("company_id", companyId)
    .is("instance_id", null)
    .is("unit_id", null)
    .eq("is_active", true)
    .eq("active_by_default", true)
    .limit(1);

  if (defaultAgents && defaultAgents.length > 0) {
    return {
      agent: defaultAgents[0],
      aiActive: true,
    };
  }

  // 6. Fallback final: Primeiro agente GLOBAL ativo da empresa (instance_id IS NULL e unit_id IS NULL)
  const { data: anyActiveAgent } = await supabaseAdmin
    .from("ai_agents")
    .select("id, name, is_main_agent, active_by_default, is_active")
    .eq("company_id", companyId)
    .is("instance_id", null)
    .is("unit_id", null)
    .eq("is_active", true)
    .limit(1)
    .maybeSingle();

  if (anyActiveAgent) {
    return {
      agent: anyActiveAgent,
      aiActive: Boolean(anyActiveAgent.active_by_default),
    };
  }

  return { agent: null, aiActive: false };
}

export async function generateAndSendAiResponse(conversationId: string, companyId: string) {
  try {
    // 1. Buscar detalhes da conversa com garantia estrita de Empresa e Unidade
    const { data: conv, error: convErr } = await supabaseAdmin
      .from("conversations")
      .select(
        "id, channel, ai_active, ai_agent_id, whatsapp_instance_id, contact_id, status, unit_id, current_session_id, sales_state, contacts(name, phone, company_id, unit_id, instagram_username), whatsapp_instances(unit_id, company_id)",
      )
      .eq("id", conversationId)
      .single();

    if (convErr || !conv) {
      console.error(`[ai-generator] Conversation not found: ${conversationId}`);
      return;
    }

    if (!conv.ai_active || conv.status === "resolved") {
      console.log(
        `[ai-generator] AI not active or conversation resolved. Aborting generation for ${conversationId}`,
      );
      return;
    }

    // 1. Resolver Empresa e Unidade
    const instData = Array.isArray(conv.whatsapp_instances)
      ? conv.whatsapp_instances[0]
      : conv.whatsapp_instances;
    const effectiveCompanyId =
      companyId || conv.contacts?.company_id || (instData as any)?.company_id;

    // Verificar se já temos unidade específica vinculada à conversa, instância ou contato
    const hasSpecificUnit = !!(
      conv.unit_id ||
      (instData as any)?.unit_id ||
      conv.contacts?.unit_id
    );
    let effectiveUnitId =
      conv.unit_id || (instData as any)?.unit_id || conv.contacts?.unit_id || null;

    // Buscar todas as unidades da empresa para contexto global
    const { data: allCompanyUnits } = await supabaseAdmin
      .from("units")
      .select("id, name, address, business_hours")
      .eq("company_id", effectiveCompanyId);

    let fallbackUnitId = effectiveUnitId;
    if (!fallbackUnitId && allCompanyUnits && allCompanyUnits.length > 0) {
      fallbackUnitId = allCompanyUnits[0].id;
    }

    // Se a instância é de uma filial física específica mas a conversa ainda não tinha unit_id gravado, vincula à filial
    if (!conv.unit_id && (instData as any)?.unit_id) {
      await supabaseAdmin
        .from("conversations")
        .update({ unit_id: (instData as any).unit_id })
        .eq("id", conversationId);
    }

    // 2. Buscar ou Re-resolver o Agente Ativo para este atendimento usando resolução unificada e hierárquica
    let agent: any = null;

    const resolution = await resolveAiAgentForConversation({
      companyId: effectiveCompanyId,
      instanceId: conv.whatsapp_instance_id,
      unitId: effectiveUnitId,
      currentAgentId: conv.ai_agent_id,
    });

    if (resolution.agent) {
      const { data: resolvedAgent } = await supabaseAdmin
        .from("ai_agents")
        .select("*")
        .eq("id", resolution.agent.id)
        .single();

      agent = resolvedAgent;
      if (agent && agent.id !== conv.ai_agent_id) {
        await supabaseAdmin
          .from("conversations")
          .update({ ai_agent_id: resolution.agent.id, ai_active: true })
          .eq("id", conversationId);
        console.log(
          `[ai-generator] Conversation ${conversationId} updated to AI Agent: ${agent.name} (${agent.id})`,
        );
      }
    }

    if (!agent) {
      console.error(
        `[ai-generator] AI Agent not found or no active agent in company for conversation ${conversationId}. Aborting.`,
      );
      return;
    }

    // 3. Buscar configurações de IA da Empresa
    const { data: company, error: companyErr } = await supabaseAdmin
      .from("companies")
      .select("ai_settings, document, address, business_hours, custom_variables, name")
      .eq("id", effectiveCompanyId)
      .single();

    if (companyErr || !company || !company.ai_settings) {
      console.error(`[ai-generator] Company AI settings not found: ${effectiveCompanyId}`);
      return;
    }

    // Buscar Unidade garantida
    let unitData: any = null;
    if (effectiveUnitId) {
      const { data: unit } = await supabaseAdmin
        .from("units")
        .select("document, address, business_hours, custom_variables, name")
        .eq("id", effectiveUnitId)
        .single();
      unitData = unit;
    }

    const aiSettings = company.ai_settings as any;

    // Buscar colegas especialistas permitidos
    let colleagues: any[] = [];
    if (agent.allowed_agent_ids && agent.allowed_agent_ids.length > 0) {
      const { data } = await supabaseAdmin
        .from("ai_agents")
        .select("id, name, ai_type, description")
        .eq("company_id", effectiveCompanyId)
        .eq("is_active", true)
        .in("id", agent.allowed_agent_ids)
        .neq("id", agent.id);
      colleagues = data || [];
    }

    // Resolver Provedor e Chave de API
    let provider = agent.provider || "default";
    if (provider === "default") {
      provider = aiSettings.engines?.chatbot || "openai";
    }

    const apiKey = aiSettings.keys?.[provider];
    if (!apiKey) {
      console.error(`[ai-generator] Missing API key for provider ${provider}`);
      return;
    }

    let baseUrl = "https://api.openai.com/v1/chat/completions";
    if (provider === "groq") baseUrl = "https://api.groq.com/openai/v1/chat/completions";
    else if (provider === "openrouter") baseUrl = "https://openrouter.ai/api/v1/chat/completions";

    // 4. Histórico recente de mensagens (18 mensagens para manter o foco e evitar perda de contexto)
    const { data: messages } = await supabaseAdmin
      .from("messages")
      .select("content, sender_type, created_at, media_type, transcription, metadata")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .limit(18);

    if (!messages || messages.length === 0) return;
    messages.reverse();

    // Se o cliente interagiu, reiniciar contadores de follow-up e cadência imediatamente
    const lastMsgInHistory = messages[messages.length - 1];
    if (lastMsgInHistory?.sender_type === "contact") {
      await supabaseAdmin
        .from("conversations")
        .update({
          ai_followup_count: 0,
          ai_last_followup_at: null,
          cadence_step: 0,
          cadence_next_at: null,
        } as any)
        .eq("id", conversationId);

      // Cancela mensagens futuras agendadas automaticamente pela IA, pois o cliente já retomou o contato
      await cancelScheduledMessagesForConversation(
        conversationId,
        "Cliente interagiu antes do envio agendado",
        "agent",
      );
    }

    // Mesclar variáveis personalizadas (Unidade sobressai à Empresa)
    const compVars =
      typeof company.custom_variables === "object" && company.custom_variables !== null
        ? company.custom_variables
        : {};
    const unitVars =
      unitData &&
      typeof unitData.custom_variables === "object" &&
      unitData.custom_variables !== null
        ? unitData.custom_variables
        : {};
    const mergedCustomVars = { ...compVars, ...unitVars };

    const infoEmpresa =
      `EMPRESA: ${company.name || ""}\nCNPJ: ${company.document || ""}\nEndereço: ${company.address || ""}\nHorários: ${company.business_hours || ""}\n${
        Object.entries(compVars).length
          ? `Variáveis:\n${Object.entries(compVars)
              .map(([k, v]) => `- ${k}: ${v}`)
              .join("\n")}`
          : ""
      }`.trim();

    let infoUnidade = "";
    if (unitData) {
      infoUnidade =
        `UNIDADE: ${unitData.name || ""}\nCNPJ: ${unitData.document || ""}\nEndereço: ${unitData.address || ""}\nHorários: ${unitData.business_hours || ""}\n${
          Object.entries(unitVars).length
            ? `Variáveis:\n${Object.entries(unitVars)
                .map(([k, v]) => `- ${k}: ${v}`)
                .join("\n")}`
            : ""
        }`.trim();
    }

    const rawDbName = (conv.contacts?.name || "").trim();
    const instagramUsername = (conv.contacts as any)?.instagram_username || null;
    const contactPhone = conv.contacts?.phone || null;

    const isNameInvalid = isPlaceholderOrUsername(rawDbName, instagramUsername, contactPhone);
    const cleanedDbName = isNameInvalid ? "" : sanitizeHumanName(rawDbName);
    const rawClientName = cleanedDbName.length >= 2 ? cleanedDbName : "";
    const clientFirstName = rawClientName ? rawClientName.split(/\s+/)[0] : "";
    const unitName = unitData?.name || "Matriz";
    const companyName = company.name || "";

    // Gerador de Link Inteligente de Avaliação Pré-Preenchido
    const normalizeSlug = (s: string) =>
      s
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/\s+/g, "-")
        .replace(/[^a-z0-9-]/g, "");

    const unitSlug = normalizeSlug(unitName || "mantena");
    const clientPhoneDigits = (conv.contacts?.phone || "").replace(/\D/g, "");
    const cleanCellPhone =
      clientPhoneDigits.startsWith("55") && clientPhoneDigits.length >= 12
        ? clientPhoneDigits.slice(2)
        : clientPhoneDigits;

    const encodedClientName = encodeURIComponent(rawClientName || clientFirstName || "").replace(
      /%20/g,
      "+",
    );
    const encodedClientEmail = encodeURIComponent(conv.contacts?.email || "");
    const defaultTreatment = "Depilação a Laser";
    const encodedTreatment = encodeURIComponent(defaultTreatment).replace(/%20/g, "+");

    const linkAvaliacao = `https://agenda.esteticaelaser.com.br/avaliacao?unidade=${unitSlug}&nome=${encodedClientName}&email=${encodedClientEmail}&celular=${cleanCellPhone}&tratamento=${encodedTreatment}`;

    const applyVars = (text: string | null | undefined) => {
      if (!text) return "";
      let t = text;
      // Nomes de cliente
      if (rawClientName) {
        t = t.replace(/\{\{nome_cliente\}\}/g, rawClientName);
        t = t.replace(/\{\{cliente\}\}/g, rawClientName);
        t = t.replace(/\{\{nome\}\}/g, rawClientName);
      } else {
        t = t.replace(/,\s*\{\{nome_cliente\}\}/g, "");
        t = t.replace(/\{\{nome_cliente\}\}\s*,?/g, "");
        t = t.replace(/,\s*\{\{cliente\}\}/g, "");
        t = t.replace(/\{\{cliente\}\}\s*,?/g, "");
        t = t.replace(/,\s*\{\{nome\}\}/g, "");
        t = t.replace(/\{\{nome\}\}\s*,?/g, "");
      }
      if (clientFirstName) {
        t = t.replace(/\{\{primeiro_nome\}\}/g, clientFirstName);
      } else {
        t = t.replace(/,\s*\{\{primeiro_nome\}\}/g, "");
        t = t.replace(/\{\{primeiro_nome\}\}\s*,?/g, "");
      }
      if (conv.contacts?.phone) {
        t = t.replace(/\{\{telefone\}\}/g, conv.contacts.phone);
        t = t.replace(/\{\{telefone_cliente\}\}/g, conv.contacts.phone);
      }

      // Link Inteligente de Avaliação
      t = t.replace(/\{\{link_avaliacao\}\}/g, linkAvaliacao);
      t = t.replace(/\{\{link_agendamento\}\}/g, linkAvaliacao);

      // Unidade e Empresa
      t = t.replace(/\{\{unidade\}\}/g, unitName);
      t = t.replace(/\{\{nome_unidade\}\}/g, unitName);
      t = t.replace(/\{\{empresa\}\}/g, companyName);
      t = t.replace(/\{\{nome_empresa\}\}/g, companyName);

      t = t.replace(/\{\{info_empresa\}\}/g, infoEmpresa);
      t = t.replace(/\{\{info_unidade\}\}/g, infoUnidade || infoEmpresa);
      t = t.replace(/\{\{cnpj\}\}/g, unitData?.document || company.document || "");
      t = t.replace(/\{\{endereco\}\}/g, unitData?.address || company.address || "");
      t = t.replace(/\{\{horarios\}\}/g, unitData?.business_hours || company.business_hours || "");
      for (const [key, value] of Object.entries(mergedCustomVars)) {
        const regex = new RegExp(`\\{\\{${key}\\}\\}`, "g");
        t = t.replace(regex, String(value));
      }
      return t;
    };

    // 5. Construir Prompts do Sistema
    const systemPromptParts: string[] = [];
    systemPromptParts.push(`Você é ${agent.name}.`);

    // Injeção de Contexto Autoritativo da Conversa Atual
    const nowUtc = new Date();
    const spNowStr = nowUtc.toLocaleString("pt-BR", {
      timeZone: "America/Sao_Paulo",
      weekday: "long",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    const spHour = Number(
      new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Sao_Paulo",
        hour: "2-digit",
        hourCycle: "h23",
      }).format(nowUtc),
    );
    const saudacaoAtual =
      spHour >= 5 && spHour < 12
        ? "Bom dia"
        : spHour >= 12 && spHour < 18
          ? "Boa tarde"
          : "Boa noite";

    const availableUnitsList =
      allCompanyUnits && allCompanyUnits.length > 0
        ? allCompanyUnits.map((u) => u.name).join(", ")
        : "Aracruz, Linhares, Mantena, São Mateus, Serra";

    const channelNameMap: Record<string, string> = {
      whatsapp: "WhatsApp",
      instagram: "Instagram Direct",
      messenger: "Facebook Messenger",
      webchat: "Webchat",
    };
    const channelRaw = ((conv as any).channel as string) || "whatsapp";
    const currentChannel = channelNameMap[channelRaw] || channelRaw;

    // Extrai contexto do anúncio de origem (Click-to-WhatsApp / Instagram Ad) se houver nas mensagens
    let adOriginContext: string | null = null;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m: any = messages[i];
      if (m.sender_type !== "contact" || !m.metadata || typeof m.metadata !== "object") continue;
      const ad = m.metadata.externalAdReply || m.metadata.referral;
      if (ad && (ad.title || ad.headline || ad.body)) {
        const adTitle = String(ad.title || ad.headline || "").trim();
        const adBody = String(ad.body || "").trim();
        const parts = [
          adTitle ? `Título: ${adTitle}` : null,
          adBody ? `Texto do anúncio: ${adBody}` : null,
        ].filter(Boolean);
        if (parts.length > 0) {
          adOriginContext = `ANÚNCIO DE ORIGEM DO CLIENTE (LEIA COM ATENÇÃO — CONDIÇÃO EXATA DO ANÚNCIO; "12x" significa 12 parcelas, NUNCA 12 sessões):\n${parts.join("\n")}`;
          break;
        }
      }
    }

    const contextHeader = [
      `=== CONTEXTO DO ATENDIMENTO ATUAL (DADOS AUTORITATIVOS DO SISTEMA) ===`,
      `DATA E HORA ATUAL: ${spNowStr} (Horário de Brasília - America/Sao_Paulo)`,
      `SAUDAÇÃO OBRIGATÓRIA AGORA: "${saudacaoAtual}" (se for cumprimentar, use SOMENTE "${saudacaoAtual}" — NUNCA copie "Bom dia"/"Boa tarde"/"Boa noite" de mensagens anteriores enviadas em outro horário).`,
      `EMPRESA: ${companyName}`,
      `CANAL DE COMUNICAÇÃO: ${currentChannel}`,
      hasSpecificUnit
        ? `UNIDADE ATUAL DE ATENDIMENTO: ${unitName}`
        : `LOCALIZAÇÃO: Central Geral da Rede (Unidade física ainda não vinculada)`,
      rawClientName
        ? `NOME NO PERFIL DO CLIENTE: ${rawClientName} (Primeiro nome sugerido: ${clientFirstName})`
        : `NOME DO CLIENTE: Não informado ainda`,
      conv.contacts?.phone ? `TELEFONE DO CLIENTE: ${conv.contacts.phone}` : null,
      channelRaw === "instagram" && (conv.contacts as any)?.instagram_username
        ? `PERFIL DO INSTAGRAM: @${(conv.contacts as any).instagram_username.replace(/^@/, "")}`
        : null,
      adOriginContext,
      hasSpecificUnit
        ? unitData?.address
          ? `ENDEREÇO DA UNIDADE: ${unitData.address}`
          : null
        : `UNIDADES DISPONÍVEIS NA REDE: ${availableUnitsList}`,
      hasSpecificUnit
        ? unitData?.business_hours
          ? `HORÁRIOS DA UNIDADE: ${unitData.business_hours}`
          : null
        : company.business_hours
          ? `HORÁRIOS DA REDE: ${company.business_hours}`
          : null,
      (agent.ai_type === "scheduling" ||
        agent.name?.toLowerCase().includes("alice") ||
        agent.allow_scheduling) &&
      linkAvaliacao
        ? `LINK INTELIGENTE DE AVALIAÇÃO (PRÉ-PREENCHIDO): ${linkAvaliacao}`
        : null,
      `--- DIRETRIZES CRÍTICAS DE CONTEXTO E LOCALIZAÇÃO ---`,
      hasSpecificUnit
        ? `1. O cliente está em contato direto com a unidade '${unitName}'. Você está respondendo exclusivamente por esta filial. Não pergunte qual cidade ele prefere, pois a unidade já está definida como '${unitName}'.`
        : `1. ATENDIMENTO CENTRAL DA REDE: O cliente entrou pelo canal geral da empresa e a unidade física ainda não foi selecionada.
- A empresa atende nas cidades: ${availableUnitsList}.
- Pergunte de forma muito cordial e natural qual cidade/unidade o cliente prefere ou onde deseja ser atendido.
- Assim que o cliente indicar a cidade (ex: 'Aracruz', 'Linhares', 'Mantena', 'São Mateus', 'Serra'), acione nativamente a ferramenta 'definir_unidade' para fixar o atendimento nesta filial.`,
      rawClientName
        ? `2. AVALIAÇÃO OBRIGATÓRIA DO NOME DO CLIENTE: O cadastro atual tem "${rawClientName}" (que frequentemente vem do perfil/apelido do WhatsApp).
- Se "${rawClientName}" for CLARAMENTE um nome próprio real de pessoa (ex: "Maria", "João Silva", "Ana Paula"), trate o cliente com naturalidade chamando preferencialmente por "${clientFirstName}" e NÃO pergunte o nome novamente.
- PORÉM, se "${rawClientName}" parecer apelido, brincadeira, objeto, frase, expressão, nome de empresa/loja, iniciais ou qualquer coisa que NÃO seja um nome próprio humano (ex: "Massinha de modelar", "Princesa", "Amor", "Doces da Tia", "Cliente VIP"), NUNCA chame o cliente por esse apelido! Cumprimente com simpatia, PERGUNTE OBRIGATORIAMENTE o nome real da pessoa logo na primeira oportunidade (ex: "Olá! Que alegria receber seu contato ✨ Como posso te chamar?") e, assim que ela responder, acione IMEDIATAMENTE a ferramenta nativa 'atualizar_nome_cliente' para corrigir o cadastro no CRM.
- Mesmo quando o nome parecer real, se o cliente se apresentar com outro nome durante a conversa, acione 'atualizar_nome_cliente' imediatamente.`
        : `2. O nome do cliente ainda NÃO foi informado no sistema ${
            instagramUsername
              ? `(o identificador '@${instagramUsername.replace(/^@/, "")}' é apenas o @ de perfil do Instagram, NUNCA chame o cliente por este username)`
              : ""
          }. Cumprimente com muita simpatia e PERGUNTE OBRIGATORIAMENTE o nome da pessoa na primeira oportunidade (ex: "Olá! Que alegria receber seu contato ✨ Como posso te chamar?"). Assim que ela disser o nome, acione IMEDIATAMENTE a ferramenta nativa 'atualizar_nome_cliente' para salvar no CRM.`,
      `======================================================================`,
    ]
      .filter(Boolean)
      .join("\n");

    systemPromptParts.push(contextHeader);

    // Context Builder: Base Única da Empresa + Campanhas Vigentes + Índice de Skills (Progressive Disclosure)
    const knowledgeScopes = resolveKnowledgeScopes(agent.knowledge_scopes, agent.role_template);
    const companyKnowledgeCtx = await fetchCompanyKnowledgeContext(effectiveCompanyId, agent.id);
    const { sections: knowledgeSections, hasOnDemandSkills } = buildCompanyKnowledgePromptSections({
      knowledge: companyKnowledgeCtx.knowledge,
      skills: companyKnowledgeCtx.skills,
      scopes: knowledgeScopes,
      roleTemplate: agent.role_template,
      applyVars,
    });

    // Motor Único de Processo de Vendas (State-Machine Prompting): injeta APENAS a etapa atual
    let salesFunnelSteps: SalesFunnelStepConfig[] = [];
    let currentSalesState: ConversationSalesState | null = null;
    let dynamicStageSection = "";
    let salesStrategySection = "";

    if (knowledgeScopes.sales_process) {
      salesFunnelSteps = normalizeSalesFunnelSteps((aiSettings as any)?.sales_coach_funnel_steps);
      currentSalesState = resolveCurrentSalesState((conv as any).sales_state, salesFunnelSteps);

      const clientMsgsForIntent = (messages || [])
        .filter((m) => m.sender_type === "contact")
        .map((m) => (m.media_type === "text" ? m.content || "" : m.transcription || ""))
        .filter((t) => t.trim().length > 0);
      const agentMsgsForIntent = (messages || [])
        .filter((m) => m.sender_type === "agent" && !m.is_internal)
        .map((m) => (m.media_type === "text" ? m.content || "" : m.transcription || ""))
        .filter((t) => t.trim().length > 0);
      const lastAnyMsg = (messages || [])[messages.length - 1];

      const detectedIntent = detectConversationIntent({
        recentClientMessages: clientMsgsForIntent.slice(-3),
        lastMessageAt: lastAnyMsg?.created_at || (conv as any).last_message_at,
        lastMessageSender: lastAnyMsg?.sender_type,
        hasRealClientName: Boolean(rawClientName),
        agentMsgCount: agentMsgsForIntent.length,
      });

      const discoveryChecklist = buildDiscoveryChecklist({
        hasRealClientName: Boolean(rawClientName),
        clientName: rawClientName || null,
        source: (conv.contacts as any)?.source || null,
        unitName: hasSpecificUnit ? unitName : null,
        hasMultipleUnits: (allCompanyUnits?.length || 0) > 1,
        allMessagesText: `${clientMsgsForIntent.join(" ")} ${agentMsgsForIntent.join(" ")}`,
        agentMessagesText: agentMsgsForIntent.join(" "),
      });

      const intentGuide = buildIntentAndChecklistPrompt({
        mode: "autonomous_agent",
        checklist: discoveryChecklist,
        detectedIntent,
        companyModules: salesFunnelSteps,
        clientNameStatus: rawClientName ? "unverified_profile" : "missing",
        clientProfileName: rawClientName || undefined,
      });

      dynamicStageSection = intentGuide.promptSection;

      const rawSalesStrategy = (company.custom_variables as any)?.sales_strategy || null;
      if (intentGuide.shouldInjectStrategy && rawSalesStrategy) {
        const formattedStrategy = formatSalesStrategyCompact(rawSalesStrategy);
        if (formattedStrategy) {
          salesStrategySection = `<estrategia_comercial>\n${formattedStrategy}\n</estrategia_comercial>`;
        }
      }
    }

    const dynamicQueryHints = [
      hasOnDemandSkills
        ? "- Se precisar de detalhes de campanhas ativas, políticas ou tópicos listados em <skills_disponiveis> ou <campanhas_vigentes>, ACIONE 'consultar_conhecimento_empresa'."
        : null,
      knowledgeScopes.catalog
        ? "- Se você precisar de planos, pacotes, combos ou valores de tratamentos, ACIONE OBRIGATORIAMENTE a ferramenta 'buscar_servicos_combos' ANTES de falar qualquer número. É TERMINANTEMENTE PROIBIDO inventar ou estimar qualquer valor em R$ ou parcelamento fora do retorno da ferramenta — se a área/serviço não existir no catálogo, avise que uma consultora humana da unidade passará o valor personalizado."
        : null,
      knowledgeScopes.playbook
        ? "- Se o cliente tiver dúvidas sobre procedimentos, dor, contraindicações ou dúvidas clínicas/comerciais, ACIONE a ferramenta 'consultar_playbook'."
        : null,
    ].filter(Boolean);

    // Diretrizes Concisas de Ferramentas Nativas e Comunicação Humana
    systemPromptParts.push(`=== DIRETRIZES DE FERRAMENTAS E COMUNICAÇÃO ===
1. FERRAMENTAS NATIVAS: Você dispõe de ferramentas nativas (tools) para executar ações e consultar dados sob demanda. Chame SEMPRE a ferramenta correspondente nativamente quando o contexto exigir. NUNCA diga que vai transferir sem acionar a ferramenta 'transferir_atendimento' ou 'delegar_para_outro_agente_ia', e NUNCA escreva nota interna para a equipe no chat do cliente (escreva sempre diretamente para o cliente).
2. SIGILO TÉCNICO RIGOROSO: É TERMINANTEMENTE PROIBIDO escrever tags textuais como '[CRIAR_OPORTUNIDADE]', '[ATUALIZAR_OPORTUNIDADE]', '[TRANSFERIR]', '[TRANSFERIR_AGENTE]', '[ENCERRAR]', '[CRIAR_TAREFA]', '[AGENDAR_MENSAGEM]' ou comandos entre colchetes no texto ao cliente. O cliente é uma pessoa real conversando via ${currentChannel} e deve receber exclusivamente mensagens naturais e acolhedoras.
3. EXTENSÃO E ESTILO NO CANAL (${currentChannel.toUpperCase()}):
- Mensagens super CURTAS e diretas: no máximo 1 a 2 linhas (1 a 2 frases curtas) na imensa maioria das interações.
- NUNCA envie listas longas, blocos de texto ou palestras técnicas.
- Termine SEMPRE com apenas UMA pergunta simples e direta para manter a conversa fluida.${
      dynamicQueryHints.length > 0
        ? `\n4. CONSULTA DINÂMICA SOB DEMANDA (SEM DADOS FIXOS NO PROMPT):\n${dynamicQueryHints.join("\n")}`
        : ""
    }
5. RESPEITO AO SEU PAPEL:
- Siga estritamente o seu papel e objetivo configurados no seu perfil.
- Se o seu papel for qualificar o cliente (SDR / Triagem), colete as informações necessárias (nome, procedimento/área de interesse e unidade/cidade) e transfira para a vendedora ou equipe humana sem tentar negociar ou fechar a venda.`);

    for (const section of knowledgeSections) {
      systemPromptParts.push(section);
    }

    if (dynamicStageSection) {
      systemPromptParts.push(dynamicStageSection);
    }
    if (salesStrategySection) {
      systemPromptParts.push(salesStrategySection);
    }

    if (agent.prompt_personality)
      systemPromptParts.push(cleanPromptDirective(applyVars(agent.prompt_personality)));
    if (agent.prompt_instructions)
      systemPromptParts.push(cleanPromptDirective(applyVars(agent.prompt_instructions)));
    if (agent.prompt_extra_info)
      systemPromptParts.push(cleanPromptDirective(applyVars(agent.prompt_extra_info)));

    // Reforço final (alta prioridade por recência) para garantir que a IA nunca pule a coleta/correção do nome real
    if (!rawClientName) {
      systemPromptParts.push(
        `[REGRA FINAL INEGOCIÁVEL — NOME DO CLIENTE]: O nome do cliente ainda NÃO é conhecido. Em sua primeira resposta (antes de qualquer pergunta técnica/comercial de diagnóstico), acolha com simpatia e PERGUNTE o nome real da pessoa (ex: "Como posso te chamar?"). Assim que ela responder o nome, acione 'atualizar_nome_cliente' imediatamente.`,
      );
    } else {
      systemPromptParts.push(
        `[REGRA FINAL — VALIDAÇÃO DO NOME]: O perfil exibe "${rawClientName}". Se NÃO for claramente um nome próprio real de pessoa (ex: apelido, objeto, frase ou nome de loja), NUNCA chame o cliente por ele — pergunte o nome real primeiro e salve via 'atualizar_nome_cliente'.`,
      );
    }

    // Roster de colegas multi-agente disponíveis (contexto para a ferramenta delegar_para_outro_agente_ia)
    if (colleagues && colleagues.length > 0) {
      const colleaguesList = colleagues
        .map((c) => `- ${c.name} (${c.ai_type || "Geral"}): ${c.description || "Especialista"}`)
        .join("\n");
      systemPromptParts.push(`EQUIPE DE COLEGAS DE IA DISPONÍVEIS:\n${colleaguesList}`);
    }

    // Contexto de Funil do CRM (etapas e oportunidades ativas para as ferramentas de CRM)
    if (agent.allow_opportunities && agent.pipeline_id) {
      const { data: stages } = await supabaseAdmin
        .from("pipeline_stages")
        .select("id, name")
        .eq("pipeline_id", agent.pipeline_id)
        .order("order", { ascending: true });
      if (stages && stages.length > 0) {
        const stagesList = stages.map((s) => `- ${s.name} (ID: ${s.id})`).join("\n");
        systemPromptParts.push(`ETAPAS DO FUNIL DESTE AGENTE:\n${stagesList}`);
      }

      const { data: opps } = await supabaseAdmin
        .from("opportunities")
        .select("id, title, value, stage_id, pipeline_stages(name)")
        .eq("contact_id", conv.contact_id)
        .eq("status", "open");
      if (opps && opps.length > 0) {
        const oppsList = opps
          .map((o: any) => {
            const stageName = o.pipeline_stages?.name || o.stage_id;
            return `- Oportunidade ID: ${o.id} | Título: ${o.title} | Etapa Atual: ${stageName}`;
          })
          .join("\n");
        systemPromptParts.push(`OPORTUNIDADE ABERTA DO CLIENTE NO CRM:\n${oppsList}`);
      }
    }

    // O catálogo comercial e procedimentos não são injetados estaticamente no prompt para evitar sobrecarga de contexto e perda de foco.
    // O modelo utiliza as tools sob demanda ('buscar_servicos_combos' e 'consultar_playbook') exatamente como MCP/ReAct.

    const systemPrompt = systemPromptParts.join("\n\n");

    const isFollowUpTrigger =
      lastMsgInHistory?.sender_type === "system" &&
      typeof lastMsgInHistory?.content === "string" &&
      (lastMsgInHistory.content.includes("SYSTEM_FOLLOW_UP_1") ||
        lastMsgInHistory.content.includes("SYSTEM_FOLLOW_UP_2") ||
        lastMsgInHistory.content.includes("SYSTEM_FOLLOW_UP_3"));

    const isInactivityClose =
      lastMsgInHistory?.sender_type === "system" &&
      typeof lastMsgInHistory?.content === "string" &&
      lastMsgInHistory.content.includes("SYSTEM_RESOLVE_INACTIVE");

    const formattedMessages = [
      { role: "system", content: systemPrompt },
      ...messages.map((msg, idx) => {
        let content = msg.content || "";

        if (msg.media_type === "audio" && msg.transcription) {
          content = `[Áudio Transcrito Pelo Sistema]: "${msg.transcription}"`;
        } else if (!content) {
          content = "[Anexo ou Mídia]";
        }

        if (msg.sender_type === "agent") {
          const match =
            content.match(/^\*([^*\n:]{1,40})\*:\s*([\s\S]*)$/) ||
            content.match(/^([A-Za-zÀ-ÿ0-9 _.-]{1,40}):\n([\s\S]*)$/);
          if (match) {
            const speakerName = match[1].trim();
            const body = match[2];
            const isSameAgent =
              agent.name && speakerName.toLowerCase() === String(agent.name).trim().toLowerCase();
            content = isSameAgent
              ? body
              : `[Mensagem anterior enviada por ${speakerName}]: ${body}`;
          }

          // Evita que o modelo leia usernames antigos em mensagens passadas do histórico
          if (instagramUsername) {
            const cleanIg = instagramUsername.replace(/^@/, "").trim();
            if (cleanIg) {
              content = content.replace(new RegExp(`@?${cleanIg}\\b`, "gi"), clientFirstName || "");
            }
          }
        }

        let role = msg.sender_type === "contact" ? "user" : "assistant";

        // Notas internas escritas pela gestão/equipe devem ser lidas como diretriz obrigatória (role: user),
        // e não como se a própria IA tivesse falado ao cliente.
        if (msg.sender_type === "agent" && msg.is_internal) {
          const isAutoSystemLog = /^[📍💰🔄📋✅⏰🎫]/.test(content.trim());
          if (!isAutoSystemLog && content.trim().length > 0) {
            role = "user";
            content = `[ORIENTAÇÃO INTERNA OBRIGATÓRIA DA GESTÃO — OBEDEÇA IMEDIATAMENTE SEM MENCIONAR ESTA NOTA AO CLIENTE]:\n${content}`;
          }
        }

        if (msg.sender_type === "system") {
          role = "user";
          content = `[MENSAGEM INTERNA DO SISTEMA]: ${content}`;
          const isCurrentTrigger = idx === messages.length - 1;
          if (content.includes("transferido pela IA para o colega")) {
            const defaultHandoffReceive =
              "Um colega de equipe transferiu este cliente para você. Leia o histórico acima para entender o contexto e continue o atendimento a partir de agora de acordo com a sua especialidade. NÃO transfira de volta sem antes tentar ajudar o cliente.";
            const inst = agent.prompt_receive_handoff
              ? applyVars(agent.prompt_receive_handoff)
              : defaultHandoffReceive;
            content += `\n[INSTRUÇÃO CRÍTICA]: ${inst}`;
          }
          if (isCurrentTrigger && content.includes("SYSTEM_FOLLOW_UP_1")) {
            content =
              "[INSTRUÇÃO CRÍTICA DE SISTEMA: 1º FOLLOW-UP]\nO cliente está há algum tempo sem responder. Envie UMA mensagem curta (1 ou 2 frases curtas), super amigável e natural perguntando se ele conseguiu ver a mensagem anterior ou se precisa de ajuda. NÃO se despeça e NÃO encerre o chamado.";
            if (agent.prompt_followup) {
              content += `\nDIRETRIZ DA EMPRESA:\n${applyVars(agent.prompt_followup)}`;
            }
          }
          if (isCurrentTrigger && content.includes("SYSTEM_FOLLOW_UP_2")) {
            content =
              "[INSTRUÇÃO CRÍTICA DE SISTEMA: 2º FOLLOW-UP]\nO cliente não respondeu ao primeiro lembrete. Envie uma mensagem curta e acolhedora retomando o assunto e perguntando se ficou alguma dúvida. NÃO se despeça e NÃO encerre o chamado.";
            if (agent.prompt_followup) {
              content += `\nDIRETRIZ DA EMPRESA:\n${applyVars(agent.prompt_followup)}`;
            }
          }
          if (isCurrentTrigger && content.includes("SYSTEM_FOLLOW_UP_3")) {
            content =
              "[INSTRUÇÃO CRÍTICA DE SISTEMA: 3º FOLLOW-UP (ÚLTIMO AVISO)]\nEste é o último aviso de acompanhamento. Avise amigavelmente que, se não houver resposta, o atendimento precisará ser finalizado em breve para liberar a fila, mas que ficamos à disposição quando quiser retomar. NÃO encerre o chamado agora, apenas envie o aviso.";
            if (agent.prompt_followup) {
              content += `\nDIRETRIZ DA EMPRESA:\n${applyVars(agent.prompt_followup)}`;
            }
          }
          if (isCurrentTrigger && content.includes("SYSTEM_RESOLVE_INACTIVE")) {
            content =
              "[INSTRUÇÃO CRÍTICA DE SISTEMA: ENCERRAMENTO POR INATIVIDADE]\nO cliente não respondeu às tentativas de contato. Despeça-se cordialmente agora. O sistema finalizará o atendimento.";
          }
        }

        return { role: role as any, content };
      }),
    ];

    let finalModel = agent.model || "default";
    if (finalModel === "default") {
      finalModel = aiSettings.active_chatbot_model || "gpt-4o-mini";
    }

    // 6. Construir Declaração Nativa de Tools (JSON Schema - Padrão A Jornada)
    const tools: any[] = [];

    if (agent.allow_handoff) {
      tools.push({
        type: "function",
        function: {
          name: "transferir_atendimento",
          description:
            "Transfere o atendimento para a equipe ou fila humana de atendentes quando o cliente solicita ou o assunto foge do seu escopo. Não deixa o cliente sem resposta.",
          parameters: {
            type: "object",
            properties: {
              aviso: {
                type: "string",
                description:
                  "Mensagem acolhedora enviada ao cliente no WhatsApp avisando que ele está sendo transferido para a equipe humana. Não prometa tempo exato.",
              },
              motivo: {
                type: "string",
                description:
                  "Motivo claro e detalhado do transbordo gravado na nota interna para a equipe humana.",
              },
              departamento_nome_ou_id: {
                type: "string",
                description: "Nome ou ID do departamento de destino (opcional).",
              },
            },
            required: ["aviso", "motivo"],
          },
        },
      });
    }

    if (agent.allow_resolution && !isFollowUpTrigger) {
      tools.push({
        type: "function",
        function: {
          name: "encerrar_atendimento",
          description:
            "Encerra o chamado e marca como resolvido quando a dúvida do cliente for sanada ou ele se despedir com sucesso.",
          parameters: {
            type: "object",
            properties: {
              despedida: {
                type: "string",
                description:
                  "Mensagem final cordial enviada ao cliente antes de finalizar o atendimento.",
              },
              resumo: {
                type: "string",
                description:
                  "Breve resumo do que foi concluído com sucesso para o histórico da sessão.",
              },
            },
            required: ["despedida", "resumo"],
          },
        },
      });
    }

    if (colleagues && colleagues.length > 0) {
      const colleaguesDesc = colleagues
        .map((c) => `${c.name} (${c.ai_type || "Geral"})`)
        .join(", ");
      tools.push({
        type: "function",
        function: {
          name: "delegar_para_outro_agente_ia",
          description: `Transfere a conversa para outro colega de IA especialista. Colegas disponíveis: ${colleaguesDesc}`,
          parameters: {
            type: "object",
            properties: {
              agente_nome_ou_id: {
                type: "string",
                description: "Nome ou ID do agente colega para quem transferir.",
              },
              aviso: {
                type: "string",
                description:
                  "Mensagem enviada ao cliente anunciando que o colega especialista vai assumir.",
              },
              motivo: { type: "string", description: "Motivo da delegação para a nota interna." },
            },
            required: ["agente_nome_ou_id", "aviso"],
          },
        },
      });
    }

    if (agent.allow_tasks) {
      tools.push({
        type: "function",
        function: {
          name: "criar_tarefa",
          description:
            "Agenda uma tarefa de follow-up ou lembrete no CRM para a equipe. Ferramenta de bastidor.",
          parameters: {
            type: "object",
            properties: {
              titulo: { type: "string", description: "Título claro da tarefa." },
              descricao: {
                type: "string",
                description: "Descrição ou notas de contexto da tarefa.",
              },
              data_hora: {
                type: "string",
                description:
                  "Data e horário de vencimento (ex: 'amanhã às 14h', 'em 2 dias', '2026-10-15 10:00').",
              },
            },
            required: ["titulo", "data_hora"],
          },
        },
      });
    }

    if (agent.allow_tickets) {
      tools.push({
        type: "function",
        function: {
          name: "abrir_ticket",
          description:
            "Abre um chamado/ticket formal de suporte ou atendimento quando houver problema técnico, link com falha, reclamação grave ou quando não conseguir resolver a solicitação do cliente no chat.",
          parameters: {
            type: "object",
            properties: {
              assunto: {
                type: "string",
                description:
                  "Título conciso do chamado (ex: 'Falha no link de agendamento', 'Reclamação sobre atendimento', 'Solicitação de estorno').",
              },
              descricao: {
                type: "string",
                description:
                  "Detalhamento completo do problema relatado pelo cliente e o que foi tentado.",
              },
              departamento_sugerido: {
                type: "string",
                description:
                  "Nome do departamento sugerido (ex: 'Suporte', 'Financeiro', 'Comercial', 'Operações', 'Recepção'). Opcional.",
              },
              prioridade: {
                type: "string",
                enum: ["low", "medium", "high", "urgent"],
                description:
                  "Prioridade do chamado: 'low' (baixa), 'medium' (média/normal), 'high' (alta) ou 'urgent' (urgente).",
              },
              aviso_ao_cliente: {
                type: "string",
                description:
                  "Mensagem empática que será dita ao cliente para tranquilizá-lo de que o chamado foi registrado.",
              },
            },
            required: ["assunto", "descricao"],
          },
        },
      });
    }

    // Ferramenta nativa para Agendamento de Mensagens Futuras no WhatsApp
    tools.push({
      type: "function",
      function: {
        name: "agendar_mensagem",
        description:
          "PROATIVO E OBRIGATÓRIO: Agenda uma mensagem para ser enviada automaticamente ao cliente no WhatsApp em uma data e horário futuros. Acione SEMPRE que o cliente disser que vai falar amanhã, mais tarde, outro dia, depois do trabalho ou na próxima semana (ex.: 'posso entrar em contato amanhã?', 'amanhã eu vejo', 'depois te chamo'). Se o cliente não especificar a hora, agende para amanhã às 09:00 e avise gentilmente que você já vai mandar um oi por aqui no horário combinado para facilitar.",
        parameters: {
          type: "object",
          properties: {
            texto: {
              type: "string",
              description:
                "Texto amigável, curto e natural que será enviado ao cliente no WhatsApp no horário agendado (usando a saudação correta do horário agendado, ex: 'Bom dia, [Nome]! 😊 ...').",
            },
            data_hora: {
              type: "string",
              description:
                "Data e horário do envio futuro (ex: 'amanhã às 09:00', 'amanhã às 10:00', 'em 2 dias às 14:00', '2026-12-08 09:00', 'segunda-feira às 09:00').",
            },
            motivo: {
              type: "string",
              description: "Motivo ou lembrete interno do agendamento (opcional).",
            },
          },
          required: ["texto", "data_hora"],
        },
      },
    });

    // Ferramenta nativa para Definir Unidade de Atendimento
    tools.push({
      type: "function",
      function: {
        name: "definir_unidade",
        description: hasSpecificUnit
          ? `A unidade deste atendimento JÁ ESTÁ DEFINIDA como '${unitName}'. NÃO acione esta ferramenta para confirmar '${unitName}' nem repita a definição de unidade! Use SOMENTE se o cliente pedir explicitamente para TROCAR para outra cidade diferente de '${unitName}'.`
          : "OBRIGATÓRIO: Acione IMEDIATAMENTE sempre que o cliente mencionar qualquer cidade ou unidade da rede (Aracruz, Linhares, Mantena, São Mateus ou Serra) em qualquer parte da mensagem — mesmo que ele faça outra pergunta na mesma frase! Pode ser chamada junto com delegar_para_outro_agente_ia na mesma resposta.",
        parameters: {
          type: "object",
          properties: {
            unidade_nome: {
              type: "string",
              description:
                "Nome da unidade ou cidade desejada pelo cliente (ex: 'Aracruz', 'Linhares', 'Mantena', 'São Mateus', 'Serra').",
            },
          },
          required: ["unidade_nome"],
        },
      },
    });

    // Ferramenta nativa para Atualizar Nome do Cliente
    tools.push({
      type: "function",
      function: {
        name: "atualizar_nome_cliente",
        description:
          "Salva ou atualiza o nome real do cliente no cadastro assim que ele informar ou corrigir o nome na conversa (inclusive substituindo apelidos do WhatsApp).",
        parameters: {
          type: "object",
          properties: {
            nome: {
              type: "string",
              description: "Nome informado pelo cliente (ex: 'Mariana', 'Lucas Silva').",
            },
          },
          required: ["nome"],
        },
      },
    });

    // Ferramenta nativa para Chamar no WhatsApp através da Unidade
    tools.push({
      type: "function",
      function: {
        name: "chamar_no_whatsapp",
        description:
          "Transfere o lead do Instagram para o WhatsApp da unidade física (Aracruz, Linhares, Mantena, São Mateus ou Serra), onde a consultora especialista de vendas da filial assumirá o atendimento comercial. Acione imediatamente assim que o cliente fornecer o número de WhatsApp no Direct.",
        parameters: {
          type: "object",
          properties: {
            telefone: {
              type: "string",
              description:
                "Número de WhatsApp com DDD informado pelo cliente (ex: '27999998888', '(27) 99888-7766').",
            },
            unidade_nome: {
              type: "string",
              description:
                "Nome da cidade ou unidade física desejada pelo cliente ('Aracruz', 'Linhares', 'Mantena', 'São Mateus' ou 'Serra').",
            },
            procedimento_interesse: {
              type: "string",
              description:
                "Procedimento ou área de interesse identificada na triagem do Instagram (ex: 'Depilação a Laser - Contorno da barba', 'Clareamento íntimo').",
            },
            nome_cliente: {
              type: "string",
              description: "Nome informado pelo cliente na conversa (ex: 'Rhian', 'Mariana').",
            },
            mensagem_whatsapp: {
              type: "string",
              description:
                "Mensagem de abertura enviada pela consultora de vendas da unidade no WhatsApp, acolhendo o cliente e referenciando o interesse do Instagram.",
            },
          },
          required: ["telefone"],
        },
      },
    });

    // Ferramenta nativa para Consultar Base Única / Campanhas / Skills sob demanda (Progressive Disclosure)
    if (hasOnDemandSkills) {
      tools.push({
        type: "function",
        function: {
          name: "consultar_conhecimento_empresa",
          description:
            "Consulta sob demanda as regras detalhadas de uma campanha vigente, política, FAQ, objeção ou script listado em <campanhas_vigentes> ou <skills_disponiveis>.",
          parameters: {
            type: "object",
            properties: {
              topico_ou_slug: {
                type: "string",
                description:
                  "Slug exato do módulo/campanha (ex: 'micro-day', 'pos-black') ou termo de busca (ex: 'campanhas', 'pagamento', 'reagendamento').",
              },
            },
            required: ["topico_ou_slug"],
          },
        },
      });
    }

    // Ferramenta nativa para Consultar Catálogo de Serviços e Combos sob demanda
    if (knowledgeScopes.catalog) {
      tools.push({
        type: "function",
        function: {
          name: "buscar_servicos_combos",
          description:
            "Consulta sob demanda pacotes, valores, sessões e combos no catálogo comercial oficial com inteligência de vendas (opção intermediária recomendada, upsell para ticket maior, downsell se a cliente achar caro, e cross-sell para queixas de pele/manchas).",
          parameters: {
            type: "object",
            properties: {
              areas: {
                type: "array",
                items: { type: "string" },
                description:
                  "Áreas do corpo de interesse do cliente (ex: ['virilha', 'axilas', 'pernas']).",
              },
              termo_busca: {
                type: "string",
                description:
                  "Termo de busca ou nome do serviço/pacote (ex: 'laser', 'clareamento', 'virilha').",
              },
              estrategia: {
                type: "string",
                enum: [
                  "apresentacao_inicial",
                  "intermediario",
                  "upsell",
                  "downsell",
                  "cross_sell",
                  "todos",
                ],
                description: "Estratégia comercial do momento.",
              },
            },
          },
        },
      });
    }

    // Ferramenta nativa para Consultar Base de Conhecimento e Playbook sob demanda
    if (knowledgeScopes.playbook) {
      tools.push({
        type: "function",
        function: {
          name: "consultar_playbook",
          description:
            "Consulta sob demanda o Playbook Comercial e Base de Conhecimento da clínica para tirar dúvidas sobre procedimentos, regras clínicas, contraindicações, diferenciais técnicos ou scripts de objeção.",
          parameters: {
            type: "object",
            properties: {
              termo_busca: {
                type: "string",
                description:
                  "Termo ou dúvida do cliente para buscar no playbook (ex: 'dor', 'intervalo', 'contraindicações', 'sol', 'manchas').",
              },
              categoria: {
                type: "string",
                enum: ["all", "procedure", "faq", "pricing", "objection_script", "policy"],
                description: "Categoria específica do playbook (opcional).",
              },
            },
          },
        },
      });
    }

    // Ferramenta nativa para Avançar Etapa no Processo de Vendas (State-Machine Compartilhada)
    if (knowledgeScopes.sales_process && salesFunnelSteps.length > 0) {
      tools.push({
        type: "function",
        function: {
          name: "avancar_etapa_vendas",
          description:
            "Registra os micro-passos cumpridos na etapa atual do processo de vendas e avança (ou mantém) a etapa da conversa, retornando imediatamente as instruções da nova etapa. Use assim que cumprir os requisitos da etapa atual ou quando o cliente pedir para fechar/comprar diretamente (fast_track=true).",
          parameters: {
            type: "object",
            properties: {
              proxima_etapa_id: {
                type: "string",
                description:
                  "ID exato da etapa de destino (ex: 'step_2', 'step_3', 'step_4', 'step_5') conforme listado no MAPA DO FUNIL.",
              },
              checklist_concluidos: {
                type: "array",
                items: { type: "string" },
                description:
                  "Lista dos IDs de micro-passos do checklist já concluídos até agora nesta conversa.",
              },
              fast_track: {
                type: "boolean",
                description:
                  "Marque true apenas se o cliente deu sinal forte de compra/fechamento imediato (ex: pediu Pix/link/pacote para fechar agora).",
              },
              motivo: {
                type: "string",
                description: "Resumo curto do porquê avançou ou atualizou a etapa.",
              },
            },
            required: ["proxima_etapa_id"],
          },
        },
      });
    }

    if (agent.allow_opportunities) {
      tools.push({
        type: "function",
        function: {
          name: "criar_oportunidade",
          description:
            "Cria uma oportunidade de venda no funil do CRM para este cliente assim que ele demonstrar interesse, pedir valores ou solicitar proposta comercial. Chame simultaneamente com a sua resposta ao cliente.",
          parameters: {
            type: "object",
            properties: {
              titulo: {
                type: "string",
                description: "Título da oportunidade (ex: 'Epilação a Laser - Axilas').",
              },
              valor: {
                type: "number",
                description: "Valor financeiro numérico estimado (ex: 500.00).",
              },
              etapa_nome_ou_id: {
                type: "string",
                description:
                  "Nome da etapa do funil (ex: 'Em contato', 'Orçamento Gerado', 'Pré-Avaliação', 'Fechamento') ou UUID da etapa.",
              },
              observacoes: {
                type: "string",
                description: "Observações ou particularidades da oportunidade (opcional).",
              },
            },
            required: ["titulo"],
          },
        },
      });

      tools.push({
        type: "function",
        function: {
          name: "atualizar_oportunidade",
          description:
            "Move a oportunidade do cliente para a próxima etapa do funil conforme a conversa avança (ex: de 'Em contato' para 'Orçamento Gerado' ou 'Pré-Avaliação'). Chame simultaneamente com a sua resposta ao cliente.",
          parameters: {
            type: "object",
            properties: {
              nova_etapa_nome_ou_id: {
                type: "string",
                description:
                  "Nome ou ID da nova etapa no funil (ex: 'Orçamento Gerado', 'Pré-Avaliação', 'Fechamento').",
              },
              oportunidade_id: {
                type: "string",
                description: "ID da oportunidade (opcional se houver apenas uma).",
              },
              observacoes: {
                type: "string",
                description: "Motivo ou contexto da mudança de etapa (opcional).",
              },
            },
            required: ["nova_etapa_nome_ou_id"],
          },
        },
      });
    }

    console.log(
      `[ai-generator] Calling LLM (${provider} - ${finalModel}) with ${tools.length} native tools...`,
    );

    const requestBody: any = {
      model: finalModel.replace("openrouter/", "").replace("groq/", ""),
      messages: formattedMessages,
      temperature: 0.7,
      max_tokens: agent.max_tokens || 4096,
    };

    if (tools.length > 0) {
      requestBody.tools = tools;
      requestBody.tool_choice = "auto";
    }

    // 7. Chamada HTTP para API LLM
    const response = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        ...(provider === "openrouter" && {
          "HTTP-Referer": "https://atendi.app",
          "X-Title": "Atendi CRM",
        }),
      },
      body: JSON.stringify(requestBody),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`[ai-generator] LLM API Error (${response.status}):`, errorText);
      return;
    }

    const responseJson = await response.json();
    const choice = responseJson.choices?.[0];
    const messageObj = choice?.message;
    const rawAiText = messageObj?.content || "";
    const toolCalls: any[] = messageObj?.tool_calls || [];

    // Limpeza de assinaturas manuais e tags residuais (Sanitizador DLP)
    let cleanResponse = sanitizeCustomerFacingText(rawAiText);

    // Flags e acumuladores de ações
    let isHandoff = false;
    let handoffNote = "";
    let handoffDeptInput: string | null = null;
    let handoffCustomerAviso: string | null = null;

    let isResolve = false;
    let resolveNote = "";
    let resolveFarewell: string | null = null;

    let transferAgentInput: string | null = null;
    let transferAgentAviso: string | null = null;

    let crmTaskData: { title: string; description: string; dueDate: string } | null = null;
    let setUnitData: string | null = null;
    let updateClientNameData: string | null = null;
    let crmOppCreateData: {
      title: string;
      value: number;
      stage: string | null;
      notes?: string | null;
    } | null = null;
    let crmOppUpdateData: { oppId: string | null; stage: string; notes?: string | null } | null =
      null;
    let scheduledMessageData: {
      content: string;
      dueDate: string;
      reason?: string;
    } | null = null;
    let chamarNoWhatsappData: {
      telefone: string;
      unidade_nome?: string | null;
      mensagem_whatsapp?: string;
    } | null = null;
    let openTicketData: {
      subject: string;
      description: string;
      department?: string | null;
      priority?: string;
      customerNotice?: string | null;
    } | null = null;
    let openTicketNotice: string | null = null;
    let hasQueryTools = false;

    // A. Processar Native Tool Calls
    if (toolCalls && toolCalls.length > 0) {
      console.log(`[ai-generator] Processing ${toolCalls.length} tool calls...`);
      for (const call of toolCalls) {
        const fnName = call.function?.name;
        let args: any = {};
        try {
          args =
            typeof call.function?.arguments === "string"
              ? JSON.parse(call.function.arguments)
              : call.function?.arguments || {};
        } catch (e) {
          console.error(
            `[ai-generator] Erro ao parsear argumentos da tool ${fnName}:`,
            call.function?.arguments,
          );
        }

        if (fnName === "transferir_atendimento" && agent.allow_handoff) {
          isHandoff = true;
          handoffNote =
            args.motivo || "Cliente solicitou atendimento humano ou IA realizou transbordo.";
          handoffDeptInput = args.departamento_nome_ou_id || null;
          if (args.aviso) handoffCustomerAviso = sanitizeCustomerFacingText(args.aviso);
        } else if (fnName === "encerrar_atendimento" && agent.allow_resolution) {
          isResolve = true;
          resolveNote = args.resumo || "Atendimento concluído com sucesso pela IA.";
          if (args.despedida) resolveFarewell = sanitizeCustomerFacingText(args.despedida);
        } else if (fnName === "delegar_para_outro_agente_ia") {
          transferAgentInput = args.agente_nome_ou_id || null;
          if (args.aviso) transferAgentAviso = sanitizeCustomerFacingText(args.aviso);
          if (args.motivo) handoffNote = args.motivo;
        } else if (fnName === "criar_tarefa" && agent.allow_tasks) {
          crmTaskData = {
            title: args.titulo || "Acompanhamento de Atendimento",
            description: args.descricao || "",
            dueDate: args.data_hora || "",
          };
        } else if (fnName === "agendar_mensagem") {
          scheduledMessageData = {
            content: args.texto || "",
            dueDate: args.data_hora || "",
            reason: args.motivo || "",
          };
        } else if (fnName === "definir_unidade") {
          setUnitData = args.unidade_nome || args.unidade_nome_ou_id || null;
        } else if (fnName === "atualizar_nome_cliente") {
          updateClientNameData = args.nome || null;
        } else if (fnName === "chamar_no_whatsapp") {
          chamarNoWhatsappData = {
            telefone: args.telefone || "",
            unidade_nome: args.unidade_nome || null,
            procedimento_interesse: args.procedimento_interesse || null,
            nome_cliente: args.nome_cliente || null,
            mensagem_whatsapp: args.mensagem_whatsapp || "",
          };
        } else if (fnName === "criar_oportunidade" && agent.allow_opportunities) {
          crmOppCreateData = {
            title: args.titulo || "Nova Oportunidade",
            value: parseCurrencyValue(args.valor),
            stage: args.etapa_nome_ou_id || args.etapa || null,
            notes: args.observacoes ? String(args.observacoes).trim() : null,
          };
        } else if (fnName === "atualizar_oportunidade" && agent.allow_opportunities) {
          crmOppUpdateData = {
            oppId: args.oportunidade_id || null,
            stage: args.nova_etapa_nome_ou_id || args.etapa_nome_ou_id || args.nova_etapa || "",
            notes: args.observacoes ? String(args.observacoes).trim() : null,
          };
        } else if (fnName === "abrir_ticket" && agent.allow_tickets) {
          openTicketData = {
            subject: args.assunto || "Chamado aberto via IA",
            description: args.descricao || "",
            department: args.departamento_sugerido || null,
            priority: ["low", "medium", "high", "urgent"].includes(args.prioridade)
              ? args.prioridade
              : "medium",
            customerNotice: args.aviso_ao_cliente
              ? sanitizeCustomerFacingText(args.aviso_ao_cliente)
              : null,
          };
          if (openTicketData.customerNotice) {
            openTicketNotice = openTicketData.customerNotice;
          }
        }
      }
    }

    // B. Retrocompatibilidade: Extração por Regex legadas caso não tenha vindo por tool_call
    if (!isHandoff && agent.allow_handoff) {
      const handoffMatch = cleanResponse.match(/\[TRANSFERIR(?::\s*(.*?))?\]/i);
      if (handoffMatch) {
        isHandoff = true;
        handoffNote = handoffMatch[1]
          ? handoffMatch[1].trim()
          : "Cliente solicitou atendimento humano ou IA não soube responder.";
      }
    }

    if (!transferAgentInput) {
      const detectedColleague = detectColleagueTransferFromText(cleanResponse, colleagues);
      if (detectedColleague) {
        console.log(`[ai-generator] Fallback detected transfer to colleague: ${detectedColleague}`);
        transferAgentInput = detectedColleague;
      }
    }

    if (!crmTaskData && agent.allow_tasks) {
      const taskMatch = cleanResponse.match(/\[CRIAR_TAREFA:\s*(.*?)\s*\|\s*(.*?)\s*\|\s*(.*?)\]/i);
      if (taskMatch) {
        crmTaskData = {
          title: taskMatch[1].trim(),
          description: taskMatch[2].trim(),
          dueDate: taskMatch[3].trim(),
        };
      }
    }

    if (!scheduledMessageData) {
      const scheduleMatch = cleanResponse.match(
        /\[AGENDAR_MENSAGEM:\s*(.*?)\s*\|\s*(.*?)(?:\s*\|\s*(.*?))?\]/i,
      );
      if (scheduleMatch) {
        scheduledMessageData = {
          content: scheduleMatch[1].trim(),
          dueDate: scheduleMatch[2].trim(),
          reason: scheduleMatch[3] ? scheduleMatch[3].trim() : "",
        };
      }
    }

    if (!crmOppCreateData && agent.allow_opportunities) {
      const oppMatch = cleanResponse.match(
        /\[CRIAR_OPORTUNIDADE:\s*(.*?)\s*\|\s*(.*?)\s*\|\s*(.*?)\]/i,
      );
      if (oppMatch) {
        crmOppCreateData = {
          title: oppMatch[1].trim(),
          value: parseCurrencyValue(oppMatch[2]),
          stage: oppMatch[3].trim(),
        };
      }
    }

    if (!crmOppUpdateData && agent.allow_opportunities) {
      const updateOppMatch3 = cleanResponse.match(
        /\[ATUALIZAR_OPORTUNIDADE:\s*([^\s\|]+)\s*\|\s*([^\s\|]+)\s*\|\s*([^\s\|\]]+)\]/i,
      );
      if (updateOppMatch3) {
        crmOppUpdateData = {
          oppId: updateOppMatch3[1].trim(),
          stage: updateOppMatch3[3].trim(),
        };
      } else {
        const updateOppMatch2 = cleanResponse.match(
          /\[ATUALIZAR_OPORTUNIDADE:\s*([^\s\|]+)\s*\|\s*([^\s\|\]]+)\]/i,
        );
        if (updateOppMatch2) {
          crmOppUpdateData = {
            oppId: updateOppMatch2[1].trim(),
            stage: updateOppMatch2[2].trim(),
          };
        }
      }
    }

    if (!openTicketData && agent.allow_tickets) {
      const ticketMatch = cleanResponse.match(
        /\[ABRIR_TICKET:\s*(.*?)\s*\|\s*(.*?)(?:\s*\|\s*(.*?))?\]/i,
      );
      if (ticketMatch) {
        openTicketData = {
          subject: ticketMatch[1].trim(),
          description: ticketMatch[2].trim(),
          department: ticketMatch[3] ? ticketMatch[3].trim() : null,
          priority: "medium",
        };
      }
    }

    if (
      !isResolve &&
      agent.allow_resolution &&
      !isHandoff &&
      !transferAgentInput &&
      !isFollowUpTrigger
    ) {
      const resolveMatch = cleanResponse.match(/\[ENCERRAR(?::\s*(.*?))?\]/i);
      if (resolveMatch) {
        isResolve = true;
        resolveNote = resolveMatch[1] ? resolveMatch[1].trim() : "Atendimento concluído pela IA.";
      }
    }

    // Se for trigger de follow-up (1º, 2º ou 3º aviso), NUNCA encerrar o atendimento
    if (isFollowUpTrigger) {
      isResolve = false;
    }

    // Se for encerramento por inatividade acionado pelo cron, forçar resolução garantida
    if (isInactivityClose) {
      isResolve = true;
      if (!resolveNote) resolveNote = "Encerrado automaticamente por inatividade do cliente.";
    }

    // Dicionário de resultados das tools executadas para alimentar Turn 2 se necessário
    const toolExecutionResults: Record<string, any> = {};

    // 7.4 Executar Definição de Unidade e Atualização de Nome do Cliente (prioridade para contexto local)
    if (setUnitData && effectiveCompanyId) {
      const cleanUnitInput = setUnitData.trim();
      const normalizeStr = (s: string) =>
        s
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .trim();
      const searchNorm = normalizeStr(cleanUnitInput);

      let matchedUnit = allCompanyUnits?.find((u) => {
        const uNorm = normalizeStr(u.name);
        return uNorm.includes(searchNorm) || searchNorm.includes(uNorm);
      });

      if (!matchedUnit) {
        const { data: dbMatched } = await supabaseAdmin
          .from("units")
          .select("id, name")
          .eq("company_id", effectiveCompanyId)
          .ilike("name", `%${cleanUnitInput}%`)
          .limit(1)
          .maybeSingle();
        if (dbMatched) matchedUnit = dbMatched as any;
      }

      if (matchedUnit) {
        effectiveUnitId = matchedUnit.id;
        await supabaseAdmin
          .from("conversations")
          .update({ unit_id: matchedUnit.id })
          .eq("id", conversationId);

        if (conv.contact_id) {
          await supabaseAdmin
            .from("contacts")
            .update({ unit_id: matchedUnit.id })
            .eq("id", conv.contact_id);
        }

        await supabaseAdmin.from("messages").insert({
          conversation_id: conversationId,
          sender_type: "agent",
          is_internal: true,
          content: `📍 Unidade definida pela IA: ${matchedUnit.name}`,
        });

        for (const call of toolCalls) {
          if (call.function?.name === "definir_unidade") {
            toolExecutionResults[call.id] = {
              status: "success",
              message: `Unidade vinculada com sucesso: '${matchedUnit.name}'.`,
            };
          }
        }
      }
    }

    if (updateClientNameData && conv.contact_id) {
      const cleanName = updateClientNameData.trim();
      const igUsername = (conv.contacts as any)?.instagram_username || null;
      if (cleanName.length >= 2 && !isPlaceholderOrUsername(cleanName, igUsername)) {
        await supabaseAdmin.from("contacts").update({ name: cleanName }).eq("id", conv.contact_id);

        // Atualiza também o título de oportunidades abertas que ainda estão com o número/telefone
        const { data: openOpps } = await supabaseAdmin
          .from("opportunities")
          .select("id, title")
          .eq("contact_id", conv.contact_id)
          .eq("status", "open");

        for (const opp of openOpps || []) {
          const t = String(opp.title || "").trim();
          if (
            !t ||
            /^[\d\s()+-]+$/.test(t) ||
            (rawDbName && t === rawDbName) ||
            isPlaceholderOrUsername(t, igUsername, contactPhone)
          ) {
            await supabaseAdmin
              .from("opportunities")
              .update({ title: cleanName })
              .eq("id", opp.id);
          }
        }

        for (const call of toolCalls) {
          if (call.function?.name === "atualizar_nome_cliente") {
            toolExecutionResults[call.id] = {
              status: "success",
              message: `Nome do cliente salvo no CRM como '${cleanName}'.`,
            };
          }
        }
      }
    }

    // 7.5 Executar Ferramentas de Consulta Sob Demanda (Catálogo e Playbook)
    if (toolCalls && toolCalls.length > 0) {
      for (const call of toolCalls) {
        const fnName = call.function?.name;
        let args: any = {};
        try {
          args =
            typeof call.function?.arguments === "string"
              ? JSON.parse(call.function.arguments)
              : call.function?.arguments || {};
        } catch (e) {
          console.error(`[ai-generator] Erro ao parsear args de query tool ${fnName}:`, e);
        }

        if (fnName === "buscar_servicos_combos") {
          hasQueryTools = true;
          const normalizeLocal = (s: string) =>
            s
              .toLowerCase()
              .normalize("NFD")
              .replace(/[\u0300-\u036f]/g, "")
              .trim();

          const inputAreas: string[] = Array.isArray(args.areas)
            ? args.areas.map((a: string) => normalizeLocal(String(a))).filter(Boolean)
            : [];
          const searchTerm = args.termo_busca ? normalizeLocal(String(args.termo_busca)) : null;

          let sQuery = supabaseAdmin
            .from("company_services_packages")
            .select(
              "id, name, type, areas, sessions_count, anchor_price, installment_text, installment_value, cash_price, payment_methods, bonus_gift, sales_pitch, strategic_role",
            )
            .eq("company_id", effectiveCompanyId)
            .eq("is_active", true)
            .order("order_index", { ascending: true });

          if (effectiveUnitId) {
            sQuery = sQuery.or(`unit_id.is.null,unit_id.eq.${effectiveUnitId}`);
          }

          const { data: pkgs, error: sErr } = await sQuery;
          if (sErr || !pkgs || pkgs.length === 0) {
            toolExecutionResults[call.id] = {
              encontrado: false,
              mensagem: "Nenhum pacote ativo encontrado no catálogo para os critérios informados.",
            };
          } else {
            const matched = pkgs.filter((p) => {
              const pName = normalizeLocal(p.name || "");
              const pAreas = (p.areas || []).map((a: string) => normalizeLocal(String(a)));

              if (
                searchTerm &&
                (pName.includes(searchTerm) || pAreas.some((a: string) => a.includes(searchTerm)))
              ) {
                return true;
              }
              if (inputAreas.length > 0) {
                return inputAreas.some(
                  (ia) =>
                    pName.includes(ia) ||
                    pAreas.some((pa: string) => pa.includes(ia) || ia.includes(pa)),
                );
              }
              return !searchTerm && inputAreas.length === 0;
            });

            const hasSpecificQuery = Boolean(searchTerm || inputAreas.length > 0);
            if (matched.length === 0 && hasSpecificQuery) {
              toolExecutionResults[call.id] = {
                encontrado: false,
                mensagem: `Nenhum pacote com valor fixo cadastrado no catálogo para "${searchTerm || inputAreas.join(", ")}". NUNCA informe valores de outros procedimentos (como depilação a laser) para este serviço! Explique com clareza que o valor depende de uma avaliação rápida na unidade (tamanho/área/protocolo) e convide o cliente para agendar a avaliação.`,
                pacotes_cadastrados_outros_servicos: pkgs.slice(0, 5).map((p) => p.name),
              };
              console.log(
                `[ai-generator] Tool buscar_servicos_combos sem match para "${searchTerm || inputAreas.join(", ")}" (evitou preço de serviço errado) para conv ${conv.id}`,
              );
            } else {
              const singleRequestedArea =
                inputAreas.length === 1 ? inputAreas[0] : searchTerm || null;

              const rawPool = matched.length > 0 ? matched : pkgs.slice(0, 5);
              // Se o cliente pediu 1 área específica, prioriza o pacote avulso exato ('single_area') no topo da lista
              const pool = singleRequestedArea
                ? [...rawPool].sort((a, b) => {
                    const aSingle =
                      a.type === "single_area" || (Array.isArray(a.areas) && a.areas.length === 1)
                        ? 0
                        : 1;
                    const bSingle =
                      b.type === "single_area" || (Array.isArray(b.areas) && b.areas.length === 1)
                        ? 0
                        : 1;
                    return aSingle - bSingle;
                  })
                : rawPool;

              const hasExactSingleAreaPackage =
                Boolean(singleRequestedArea) &&
                pool.some(
                  (p) =>
                    p.type === "single_area" || (Array.isArray(p.areas) && p.areas.length === 1),
                );
              const onlyCombosForSingleArea =
                Boolean(singleRequestedArea) &&
                !hasExactSingleAreaPackage &&
                pool.every((p) => Array.isArray(p.areas) && p.areas.length > 1);

              const formattedPackages = pool.map((p) => {
                const parcText =
                  p.installment_text ||
                  (p.installment_value
                    ? `12x de R$ ${Number(p.installment_value).toFixed(2)}`
                    : null);
                // Calcula automaticamente o valor total do pacote a partir de "12x de R$ 84,90" se cash_price estiver nulo
                let computedTotal: number | null = p.cash_price ? Number(p.cash_price) : null;
                if (!computedTotal && parcText) {
                  const m = parcText.match(/(\d+)\s*x\s*(?:de\s*)?R?\$?\s*([\d.,]+)/i);
                  if (m) {
                    const qty = Number(m[1]);
                    const unitVal = parseCurrencyValue(m[2]);
                    if (qty > 0 && unitVal > 0) {
                      computedTotal = Number((qty * unitVal).toFixed(2));
                    }
                  }
                }
                const totalFormatted = computedTotal
                  ? `R$ ${computedTotal.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                  : null;
                return {
                  nome: p.name,
                  tipo: p.type,
                  areas: p.areas,
                  sessoes: p.sessions_count,
                  parcelamento: parcText,
                  valor_total_pacote: totalFormatted,
                  valor_total_numerico: computedTotal,
                  a_vista: p.cash_price
                    ? `R$ ${Number(p.cash_price).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                    : totalFormatted
                      ? `${totalFormatted} (valor total do pacote; consulte condições de desconto à vista na unidade)`
                      : null,
                  bonus: p.bonus_gift,
                  dica_venda: p.sales_pitch,
                  papel_estrategico: p.strategic_role,
                };
              });

              toolExecutionResults[call.id] = {
                encontrado: true,
                total_encontrados: pool.length,
                pacote_avulso_encontrado: hasExactSingleAreaPackage,
                apenas_combos_multi_areas: onlyCombosForSingleArea,
                regra_critica_preco: onlyCombosForSingleArea
                  ? `ATENÇÃO CRÍTICA: NÃO existe pacote avulso cadastrado somente para "${singleRequestedArea}"! Os pacotes abaixo são COMBOS com MÚLTIPLAS ÁREAS. É TERMINANTEMENTE PROIBIDO dizer que o valor do combo é apenas para "${singleRequestedArea}"! Informe com clareza que o valor individual de "${singleRequestedArea}" é passado na avaliação/consultora e, ao apresentar qualquer combo, liste TODAS as áreas incluídas.`
                  : "ATENÇÃO: (1) O valor em 'parcelamento' (ex: 12x de R$ 84,90) é o valor de CADA PARCELA MENSAL, NUNCA o valor total à vista no Pix! (2) Ao informar o preço de qualquer combo, cite SEMPRE todas as áreas incluídas nele — NUNCA atribua o valor de um combo a apenas 1 área. (3) Se houver pacote avulso ('single_area') para a área que o cliente pediu, informe o valor avulso com transparência antes de sugerir combos maiores.",
                pacotes: formattedPackages,
              };

              // Garantia determinística de CRM: se o agente tem allow_opportunities e consultou preços do catálogo,
              // garante oportunidade aberta com valor real do pacote (sem duplicar se já existir!)
              const topPkg = formattedPackages[0];
              if (agent.allow_opportunities && conv.contact_id && topPkg) {
                if (crmOppCreateData) {
                  if (!crmOppCreateData.value && topPkg.valor_total_numerico) {
                    crmOppCreateData.value = topPkg.valor_total_numerico;
                  }
                } else {
                  const { data: existingOpenOpps } = await supabaseAdmin
                    .from("opportunities")
                    .select("id")
                    .eq("contact_id", conv.contact_id)
                    .eq("status", "open")
                    .limit(1);
                  if (!existingOpenOpps || existingOpenOpps.length === 0) {
                    crmOppCreateData = {
                      title: topPkg.nome || "Oportunidade Comercial IA",
                      value: topPkg.valor_total_numerico || 0,
                      stage: "Orçamento Gerado",
                      notes: `Oportunidade gerada automaticamente pela IA (${agent.name}) ao apresentar proposta do catálogo.`,
                    };
                    console.log(
                      `[ai-generator] Auto-oportunidade preparada: "${crmOppCreateData.title}" (R$ ${crmOppCreateData.value})`,
                    );
                  }
                }
              }

              // Sincroniza automaticamente sales_state para etapa de Proposta/Catálogo se o agente tem sales_process ativo
              if (knowledgeScopes.sales_process && salesFunnelSteps.length >= 2) {
                const proposalStep =
                  salesFunnelSteps.find((s) =>
                    /proposta|ancoragem|pre[çc]o|oferta/i.test(s.title),
                  ) || salesFunnelSteps[Math.min(3, salesFunnelSteps.length - 1)];
                const proposalIdx = salesFunnelSteps.findIndex((s) => s.id === proposalStep.id);
                const currentIdx = salesFunnelSteps.findIndex(
                  (s) => s.id === currentSalesState?.current_step_id,
                );
                if (proposalIdx > currentIdx) {
                  const autoState: ConversationSalesState = {
                    current_step_id: proposalStep.id,
                    completed_step_ids: salesFunnelSteps.slice(0, proposalIdx).map((s) => s.id),
                    completed_checklist_ids: currentSalesState?.completed_checklist_ids || [],
                    fast_track: Boolean(currentSalesState?.fast_track),
                    updated_at: new Date().toISOString(),
                    updated_by: "ai_agent",
                  };
                  currentSalesState = autoState;
                  await supabaseAdmin
                    .from("conversations")
                    .update({ sales_state: autoState as any })
                    .eq("id", conv.id);
                }
              }

              console.log(
                `[ai-generator] Tool buscar_servicos_combos retornou ${pool.length} pacotes para conv ${conv.id}`,
              );
            }
          }
        } else if (fnName === "consultar_playbook") {
          hasQueryTools = true;
          let pbQuery = supabaseAdmin
            .from("sales_playbook_procedures")
            .select("title, category, content, key_points, target_audience")
            .eq("company_id", effectiveCompanyId)
            .eq("is_active", true)
            .limit(4);

          if (args.categoria && args.categoria !== "all") {
            pbQuery = pbQuery.eq("category", args.categoria);
          }
          if (args.termo_busca && typeof args.termo_busca === "string" && args.termo_busca.trim()) {
            const term = args.termo_busca.trim();
            pbQuery = pbQuery.or(
              `title.ilike.%${term}%,content.ilike.%${term}%,key_points.ilike.%${term}%`,
            );
          }

          const { data: pbData, error: pbErr } = await pbQuery;
          if (pbErr || !pbData || pbData.length === 0) {
            toolExecutionResults[call.id] = {
              encontrado: false,
              mensagem:
                "Nenhuma instrução específica encontrada no playbook para os critérios informados.",
            };
          } else {
            toolExecutionResults[call.id] = {
              encontrado: true,
              procedimentos: pbData.map((d) => ({
                titulo: d.title,
                categoria: d.category,
                conteudo: d.content,
                pontos_chave: d.key_points,
              })),
            };
            console.log(
              `[ai-generator] Tool consultar_playbook retornou ${pbData.length} procedimentos para conv ${conv.id}`,
            );
          }
        } else if (fnName === "avancar_etapa_vendas" && knowledgeScopes.sales_process) {
          hasQueryTools = true;
          const validIds = new Set(salesFunnelSteps.map((s) => s.id));
          const requestedStepId =
            typeof args.proxima_etapa_id === "string" && validIds.has(args.proxima_etapa_id)
              ? args.proxima_etapa_id
              : currentSalesState?.current_step_id || salesFunnelSteps[0]?.id || "step_1";

          const targetIdx = salesFunnelSteps.findIndex((s) => s.id === requestedStepId);
          const completedStepIds = Array.from(
            new Set([
              ...(currentSalesState?.completed_step_ids || []),
              ...salesFunnelSteps.slice(0, Math.max(0, targetIdx)).map((s) => s.id),
            ]),
          );
          const incomingChecklist = Array.isArray(args.checklist_concluidos)
            ? args.checklist_concluidos.filter((x: any): x is string => typeof x === "string")
            : [];
          const completedChecklistIds = Array.from(
            new Set([...(currentSalesState?.completed_checklist_ids || []), ...incomingChecklist]),
          );

          const nextSalesState: ConversationSalesState = {
            current_step_id: requestedStepId,
            completed_step_ids: completedStepIds,
            completed_checklist_ids: completedChecklistIds,
            fast_track: Boolean(args.fast_track || currentSalesState?.fast_track),
            updated_at: new Date().toISOString(),
            updated_by: "ai_agent",
          };
          currentSalesState = nextSalesState;

          await supabaseAdmin
            .from("conversations")
            .update({ sales_state: nextSalesState as any })
            .eq("id", conv.id);

          const resolvedNameAfterTool = updateClientNameData?.trim() || rawClientName;
          const updatedStage = buildDynamicStagePrompt({
            mode: "autonomous_agent",
            steps: salesFunnelSteps,
            state: nextSalesState,
            fastTrackDetected: nextSalesState.fast_track,
            clientNameStatus: updateClientNameData
              ? "confirmed"
              : resolvedNameAfterTool
                ? "unverified_profile"
                : "missing",
            clientProfileName: resolvedNameAfterTool || undefined,
          });

          const rawSalesStrategy = (company.custom_variables as any)?.sales_strategy || null;
          const strategyText =
            updatedStage.shouldInjectStrategy && rawSalesStrategy
              ? formatSalesStrategyCompact(rawSalesStrategy)
              : "";

          toolExecutionResults[call.id] = {
            sucesso: true,
            etapa_atual: updatedStage.activeStep.title,
            instrucoes_nova_etapa: updatedStage.promptSection,
            ...(strategyText ? { estrategia_comercial: strategyText } : {}),
          };
          console.log(
            `[ai-generator] Tool avancar_etapa_vendas -> ${requestedStepId} (fast_track=${nextSalesState.fast_track}) para conv ${conv.id}`,
          );
        } else if (fnName === "consultar_conhecimento_empresa") {
          hasQueryTools = true;
          const queryText = typeof args.topico_ou_slug === "string" ? args.topico_ou_slug : "";
          const result = await queryCompanySkillOnDemand(
            effectiveCompanyId,
            agent.id,
            queryText,
            applyVars,
            knowledgeScopes,
          );
          toolExecutionResults[call.id] = result;
          console.log(
            `[ai-generator] Tool consultar_conhecimento_empresa("${queryText}") retornou ${result.total || 0} itens para conv ${conv.id}`,
          );
        }
      }
    }

    // Execução da Ferramenta: Chamar no WhatsApp pela Instância da Unidade
    if (chamarNoWhatsappData && conv.contact_id) {
      try {
        let rawPhone = String(chamarNoWhatsappData.telefone || "")
          .replace(/\D/g, "")
          .replace(/^0+/, ""); // Remove zeros à esquerda (ex: 027...)

        if (rawPhone.length >= 10 && rawPhone.length <= 11) {
          rawPhone = "55" + rawPhone;
        }

        if (rawPhone.length < 12) {
          console.warn(
            `[ai-generator] chamar_no_whatsapp: Telefone inválido (${chamarNoWhatsappData.telefone})`,
          );
          for (const call of toolCalls) {
            if (call.function?.name === "chamar_no_whatsapp") {
              toolExecutionResults[call.id] = {
                status: "error",
                error: "Número de telefone incompleto ou sem DDD. Peça o DDD para o cliente.",
              };
            }
          }
        } else {
          const normalizeStr = (s: string) =>
            s
              .toLowerCase()
              .normalize("NFD")
              .replace(/[\u0300-\u036f]/g, "")
              .trim();

          // 1. Resolver unidade de destino
          let targetUnitId = effectiveUnitId;
          let targetUnitName = unitName;

          if (chamarNoWhatsappData.unidade_nome && allCompanyUnits) {
            const searchNorm = normalizeStr(chamarNoWhatsappData.unidade_nome);
            const matched = allCompanyUnits.find((u) => {
              const uNorm = normalizeStr(u.name);
              return uNorm.includes(searchNorm) || searchNorm.includes(uNorm);
            });
            if (matched) {
              targetUnitId = matched.id;
              targetUnitName = matched.name;
            }
          }

          if (!targetUnitId && chamarNoWhatsappData.unidade_nome) {
            const { data: dbMatched } = await supabaseAdmin
              .from("units")
              .select("id, name")
              .eq("company_id", effectiveCompanyId)
              .ilike("name", `%${chamarNoWhatsappData.unidade_nome.trim()}%`)
              .limit(1)
              .maybeSingle();
            if (dbMatched) {
              targetUnitId = dbMatched.id;
              targetUnitName = dbMatched.name;
            }
          }

          if (!targetUnitId && fallbackUnitId) {
            targetUnitId = fallbackUnitId;
            const fallbackUnit = allCompanyUnits?.find((u) => u.id === fallbackUnitId);
            if (fallbackUnit) targetUnitName = fallbackUnit.name;
          }

          // 2. Atualizar o telefone, nome, unidade e origem no contato
          const contactUpdates: Record<string, any> = {
            phone: rawPhone,
            source: "Instagram Direct",
            source_details: "Instagram @esteticaelaser.rede",
          };
          if (targetUnitId) {
            contactUpdates.unit_id = targetUnitId;
          }
          const igUsername = (conv.contacts as any)?.instagram_username || null;
          if (
            chamarNoWhatsappData.nome_cliente &&
            !isPlaceholderOrUsername(chamarNoWhatsappData.nome_cliente, igUsername, rawPhone)
          ) {
            contactUpdates.name = chamarNoWhatsappData.nome_cliente.trim();
          }
          await supabaseAdmin.from("contacts").update(contactUpdates).eq("id", conv.contact_id);

          // Atualizar unidade na conversa do Instagram também
          if (targetUnitId && (!conv.unit_id || conv.unit_id !== targetUnitId)) {
            await supabaseAdmin
              .from("conversations")
              .update({ unit_id: targetUnitId })
              .eq("id", conversationId);
          }

          // 3. Buscar as instâncias de WhatsApp da empresa
          let targetInstanceId: string | null = null;
          let targetInstanceName: string | null = null;

          const { data: rawCompanyInstances } = await supabaseAdmin
            .from("whatsapp_instances")
            .select("id, name, instance_name, unit_id, provider, network, status")
            .eq("company_id", effectiveCompanyId);

          const companyInstances = (rawCompanyInstances || []).filter(
            (i) =>
              (i.network === "whatsapp" ||
                (!i.network && ["evogo", "stevo", "oficial"].includes(i.provider))) &&
              i.provider !== "instagram" &&
              i.provider !== "messenger" &&
              i.provider !== "zernio",
          );

          if (companyInstances && companyInstances.length > 0) {
            // Prioridade 1: instância de WhatsApp da unidade com status 'connected'
            let matchedInst = companyInstances.find(
              (i) => i.unit_id === targetUnitId && i.status === "connected",
            );
            // Prioridade 2: qualquer instância de WhatsApp da unidade
            if (!matchedInst) {
              matchedInst = companyInstances.find((i) => i.unit_id === targetUnitId);
            }
            // Prioridade 3: qualquer instância 'connected' de WhatsApp da empresa
            if (!matchedInst) {
              matchedInst = companyInstances.find((i) => i.status === "connected");
            }
            // Fallback: primeira instância de WhatsApp
            if (!matchedInst) {
              matchedInst = companyInstances[0];
            }

            targetInstanceId = matchedInst?.id || null;
            targetInstanceName = matchedInst?.name || matchedInst?.instance_name || null;
          }

          if (!targetInstanceId) {
            throw new Error("Nenhuma instância de WhatsApp disponível para envio.");
          }

          // 4. Resolver o Agente de Vendas do WhatsApp (especialista de WhatsApp, nunca a IA de triagem do Direct)
          let whatsAppAgentId: string | null = null;
          let whatsAppAgentName = "Helena";

          // Prioridade 1: Agente dedicado à instância de WhatsApp de destino (priorizando Vendas ou Principal)
          const { data: instAgents } = await supabaseAdmin
            .from("ai_agents")
            .select("id, name, ai_type, is_main_agent, active_by_default")
            .eq("company_id", effectiveCompanyId)
            .or(`instance_id.eq.${targetInstanceId},instance_ids.cs.{${targetInstanceId}}`)
            .eq("is_active", true)
            .neq("id", agent.id)
            .order("is_main_agent", { ascending: false })
            .order("active_by_default", { ascending: false })
            .limit(5);

          if (instAgents && instAgents.length > 0) {
            const preferredSales = instAgents.find((a: any) =>
              String(a.ai_type || "")
                .toLowerCase()
                .includes("vendas"),
            );
            const chosen = preferredSales || instAgents[0];
            whatsAppAgentId = chosen.id;
            whatsAppAgentName = chosen.name;
          }

          // Prioridade 2: Agente dedicado à unidade de destino (sem restrição de outro canal)
          if (!whatsAppAgentId && targetUnitId) {
            const { data: unitAgents } = await supabaseAdmin
              .from("ai_agents")
              .select("id, name")
              .eq("company_id", effectiveCompanyId)
              .eq("unit_id", targetUnitId)
              .is("instance_id", null)
              .eq("is_active", true)
              .neq("id", agent.id)
              .order("is_main_agent", { ascending: false })
              .limit(1);
            if (unitAgents && unitAgents.length > 0) {
              whatsAppAgentId = unitAgents[0].id;
              whatsAppAgentName = unitAgents[0].name;
            }
          }

          // Prioridade 3: Agente especialista em Vendas no WhatsApp (ex: "Helena - Consultora de Vendas")
          if (!whatsAppAgentId) {
            const { data: salesAgents } = await supabaseAdmin
              .from("ai_agents")
              .select("id, name")
              .eq("company_id", effectiveCompanyId)
              .neq("id", agent.id)
              .eq("is_active", true)
              .ilike("ai_type", "%Vendas%")
              .limit(1);
            if (salesAgents && salesAgents.length > 0) {
              whatsAppAgentId = salesAgents[0].id;
              whatsAppAgentName = salesAgents[0].name;
            }
          }

          // Prioridade 4: Agente principal global da empresa (excluindo o agente do Instagram)
          if (!whatsAppAgentId) {
            const { data: mainAgents } = await supabaseAdmin
              .from("ai_agents")
              .select("id, name")
              .eq("company_id", effectiveCompanyId)
              .neq("id", agent.id)
              .is("instance_id", null)
              .eq("is_active", true)
              .eq("is_main_agent", true)
              .limit(1);
            if (mainAgents && mainAgents.length > 0) {
              whatsAppAgentId = mainAgents[0].id;
              whatsAppAgentName = mainAgents[0].name;
            }
          }

          // Prioridade 5: Qualquer outro agente ativo diferente do Instagram
          if (!whatsAppAgentId) {
            const { data: fallbackAgent } = await supabaseAdmin
              .from("ai_agents")
              .select("id, name")
              .eq("company_id", effectiveCompanyId)
              .neq("id", agent.id)
              .eq("is_active", true)
              .limit(1)
              .maybeSingle();
            if (fallbackAgent) {
              whatsAppAgentId = fallbackAgent.id;
              whatsAppAgentName = fallbackAgent.name;
            }
          }

          // Se não houver nenhum outro agente cadastrado, mantém o agente atual como fallback extremo
          if (!whatsAppAgentId) {
            whatsAppAgentId = agent.id;
            whatsAppAgentName = agent.name;
          }

          // 5. Buscar ou criar conversa de WhatsApp para este contato
          let whatsappConvId: string | null = null;
          const { data: existingWaConvs } = await supabaseAdmin
            .from("conversations")
            .select("id, status, current_session_id")
            .eq("whatsapp_instance_id", targetInstanceId)
            .or(`contact_id.eq.${conv.contact_id},remote_id.eq.${rawPhone}`)
            .order("last_message_at", { ascending: false })
            .limit(1);

          if (existingWaConvs && existingWaConvs.length > 0) {
            whatsappConvId = existingWaConvs[0].id;
            const waUpdates: Record<string, any> = {
              status: "active",
              ai_active: true,
              ai_agent_id: whatsAppAgentId,
              unit_id: targetUnitId,
              contact_id: conv.contact_id,
              remote_id: rawPhone,
              last_message_at: new Date().toISOString(),
            };

            if (existingWaConvs[0].status === "resolved") {
              waUpdates.resolved_at = null;
              const { data: reSession } = await supabaseAdmin
                .from("conversation_sessions")
                .insert({
                  conversation_id: whatsappConvId,
                  started_at: new Date().toISOString(),
                })
                .select("id")
                .single();
              if (reSession) {
                waUpdates.current_session_id = reSession.id;
              }
            }

            await supabaseAdmin.from("conversations").update(waUpdates).eq("id", whatsappConvId);
          } else {
            const { data: newWaConv, error: newConvErr } = await supabaseAdmin
              .from("conversations")
              .insert({
                company_id: effectiveCompanyId,
                contact_id: conv.contact_id,
                whatsapp_instance_id: targetInstanceId,
                unit_id: targetUnitId,
                channel: "whatsapp",
                remote_id: rawPhone,
                status: "active",
                ai_active: true,
                ai_agent_id: whatsAppAgentId,
                started_at: new Date().toISOString(),
                last_message_at: new Date().toISOString(),
                last_message_preview: (
                  chamarNoWhatsappData.mensagem_whatsapp || "Atendimento iniciado"
                ).substring(0, 50),
              })
              .select("id")
              .single();

            if (newConvErr || !newWaConv) {
              throw new Error(`Erro ao criar conversa no WhatsApp: ${newConvErr?.message}`);
            }
            whatsappConvId = newWaConv.id;

            // Criar sessão correspondente em conversation_sessions
            const { data: newSession } = await supabaseAdmin
              .from("conversation_sessions")
              .insert({
                conversation_id: whatsappConvId,
                started_at: new Date().toISOString(),
              })
              .select("id")
              .single();

            if (newSession) {
              await supabaseAdmin
                .from("conversations")
                .update({ current_session_id: newSession.id })
                .eq("id", whatsappConvId);
            }
          }

          // 6. Preparar mensagem de abertura no WhatsApp (em nome da consultora especialista do WhatsApp)
          const cleanConsultantName = whatsAppAgentName.split(" - ")[0].trim();
          const igUser = (conv.contacts as any)?.instagram_username || null;
          const candidateName = (chamarNoWhatsappData.nome_cliente || "").trim();
          const validName =
            candidateName && !isPlaceholderOrUsername(candidateName, igUser, rawPhone)
              ? candidateName
              : clientFirstName || "";
          const firstName = validName ? validName.split(/\s+/)[0] : "";
          const interestText = chamarNoWhatsappData.procedimento_interesse
            ? ` sobre ${chamarNoWhatsappData.procedimento_interesse}`
            : "";

          const defaultWaMsg = `Olá${firstName ? `, ${firstName}` : ""}! Aqui é a ${cleanConsultantName}, consultora da Estética & Laser${targetUnitName ? ` de ${targetUnitName}` : ""} ✨ Nossa equipe me passou o seu contato do Instagram${interestText} e estou aqui para te passar as informações e condições especiais! Como posso te ajudar hoje?`;
          let finalWaMsg = (chamarNoWhatsappData.mensagem_whatsapp || defaultWaMsg).trim();

          // Sanitiza qualquer menção acidental ao handle do Instagram na mensagem do WhatsApp
          if (igUser) {
            const cleanIg = igUser.replace(/^@/, "").trim();
            if (cleanIg) {
              finalWaMsg = finalWaMsg.replace(new RegExp(`,?\\s*@?${cleanIg}\\b`, "gi"), "");
              finalWaMsg = finalWaMsg.replace(/\s{2,}/g, " ");
            }
          }

          // 7. Enviar a mensagem para o cliente no WhatsApp através da instância da filial
          console.log(
            `[ai-generator] Calling customer on WhatsApp (${rawPhone}) via instance ${targetInstanceName} (${targetUnitName}) with agent ${cleanConsultantName}...`,
          );
          await sendPlatformMessage({
            conversationId: whatsappConvId,
            text: `*${cleanConsultantName}*:\n${finalWaMsg}`,
            senderType: "agent",
            aiAgentId: whatsAppAgentId,
          });

          // 8. Inserir nota de transferência na conversa do WhatsApp
          await supabaseAdmin.from("messages").insert({
            conversation_id: whatsappConvId,
            sender_type: "system",
            content: `📱 Atendimento iniciado via transferência do Instagram Direct.\nLead qualificado com interesse${interestText || " em tratamentos a laser"} na unidade de ${targetUnitName || "Central"}.\nConsultora designada: ${cleanConsultantName} (${whatsAppAgentName}).`,
            is_internal: true,
            created_at: new Date().toISOString(),
          });

          // 9. Inserir nota de auditoria no histórico da conversa do Instagram
          await supabaseAdmin.from("messages").insert({
            conversation_id: conversationId,
            sender_type: "system",
            content: `📱 Atendimento migrado para o WhatsApp com sucesso!\nNúmero: +${rawPhone}\nUnidade: ${targetUnitName || "Central"}\nConsultora no WhatsApp: ${cleanConsultantName}\nInstância: ${targetInstanceName}`,
            is_internal: true,
            created_at: new Date().toISOString(),
          });

          // 10. Marcar a conversa do Instagram para encerramento automático, pois o atendimento continuará no WhatsApp
          isResolve = true;
          resolveNote = `Atendimento transferido para o WhatsApp da unidade de ${targetUnitName || "sua região"} com a consultora ${cleanConsultantName}.`;

          for (const call of toolCalls) {
            if (call.function?.name === "chamar_no_whatsapp") {
              toolExecutionResults[call.id] = {
                status: "success",
                message: `Lead transferido com sucesso para a consultora ${cleanConsultantName} no WhatsApp (+${rawPhone}) na filial de ${targetUnitName || "sua região"}. Avise a cliente no Instagram com simpatia que você já passou o atendimento para a consultora da unidade e que ela já vai chamar a cliente no WhatsApp agora mesmo!`,
              };
            }
          }
        }
      } catch (err: any) {
        console.error(`[ai-generator] Erro ao chamar no WhatsApp:`, err);
        for (const call of toolCalls) {
          if (call.function?.name === "chamar_no_whatsapp") {
            toolExecutionResults[call.id] = {
              status: "error",
              error: err.message || "Falha ao enviar mensagem no WhatsApp.",
            };
          }
        }
      }
    }

    // 8. Executar Ações de CRM (Tarefas, Criação e Atualização de Oportunidades)
    // A. Criar Tarefa no CRM
    if (crmTaskData && conv.contact_id) {
      const parsedDue = parseTaskDueDate(crmTaskData.dueDate);
      console.log(`[ai-generator] Creating task: "${crmTaskData.title}" for ${parsedDue}`);

      const { data: newTask, error: taskErr } = await supabaseAdmin
        .from("tasks")
        .insert({
          title: crmTaskData.title,
          description: crmTaskData.description || null,
          due_date: parsedDue,
          contact_id: conv.contact_id,
          unit_id: effectiveUnitId || fallbackUnitId,
          status: "pending",
          priority: "medium",
          task_type: "follow_up",
        })
        .select("id, title")
        .single();

      if (taskErr) {
        console.error(`[ai-generator] Failed to create task:`, taskErr);
        for (const call of toolCalls) {
          if (call.function?.name === "criar_tarefa") {
            toolExecutionResults[call.id] = { status: "error", error: taskErr.message };
          }
        }
      } else {
        await supabaseAdmin.from("messages").insert({
          conversation_id: conversationId,
          sender_type: "agent",
          is_internal: true,
          content: `📌 Tarefa criada pela IA: ${newTask.title} (Previsão: ${new Date(parsedDue).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })})`,
        });
        for (const call of toolCalls) {
          if (call.function?.name === "criar_tarefa") {
            toolExecutionResults[call.id] = {
              status: "success",
              message: `Tarefa '${newTask.title}' criada com sucesso no CRM para ${parsedDue}.`,
            };
          }
        }
      }
    }

    // B. Criar Oportunidade no CRM (Prevenção de Duplicidade - Padrão A Jornada)
    let processedOppId: string | null = null;
    let processedStageId: string | null = null;

    if (crmOppCreateData && conv.contact_id) {
      const resolvedStage = await resolveStageId(agent.pipeline_id, crmOppCreateData.stage);
      console.log(
        `[ai-generator] Processing opportunity for contact ${conv.contact_id}: "${crmOppCreateData.title}" (Value: ${crmOppCreateData.value}, Stage: ${resolvedStage})`,
      );

      // Prevenção de duplicidade: verificar se já existe oportunidade aberta para este contato
      const { data: existingOpps } = await supabaseAdmin
        .from("opportunities")
        .select("id, title, value, stage_id, notes")
        .eq("contact_id", conv.contact_id)
        .eq("status", "open")
        .order("created_at", { ascending: false })
        .limit(1);

      if (existingOpps && existingOpps.length > 0) {
        const existingOpp = existingOpps[0];
        console.log(
          `[ai-generator] Open opportunity already exists (${existingOpp.id}). Updating instead of creating duplicate.`,
        );

        const updatePayload: any = {};
        if (resolvedStage && resolvedStage !== existingOpp.stage_id) {
          updatePayload.stage_id = resolvedStage;
        }
        if (
          crmOppCreateData.value &&
          crmOppCreateData.value > 0 &&
          crmOppCreateData.value !== existingOpp.value
        ) {
          updatePayload.value = crmOppCreateData.value;
        }
        if (crmOppCreateData.notes && crmOppCreateData.notes !== existingOpp.notes) {
          updatePayload.notes = crmOppCreateData.notes;
        }

        if (Object.keys(updatePayload).length > 0) {
          await supabaseAdmin.from("opportunities").update(updatePayload).eq("id", existingOpp.id);

          await supabaseAdmin.from("messages").insert({
            conversation_id: conversationId,
            sender_type: "agent",
            is_internal: true,
            content: `🔄 Oportunidade vinculada pela IA: "${existingOpp.title}" mantida/atualizada (Valor: R$ ${(updatePayload.value ?? existingOpp.value ?? 0).toFixed(2)})`,
          });

          await supabaseAdmin.from("opportunity_history").insert({
            opportunity_id: existingOpp.id,
            action_type: "updated",
            description: `Oportunidade atualizada automaticamente pelo Agente de IA (${agent.name})${updatePayload.value ? ` | Novo valor: R$ ${Number(updatePayload.value).toFixed(2)}` : ""}`,
          });
        }

        processedOppId = existingOpp.id;
        processedStageId = updatePayload.stage_id || existingOpp.stage_id;

        for (const call of toolCalls) {
          if (call.function?.name === "criar_oportunidade") {
            toolExecutionResults[call.id] = {
              status: "success",
              message: `Oportunidade '${existingOpp.title}' mantida/atualizada no CRM.`,
            };
          }
        }
      } else {
        // Criação de nova oportunidade
        const { data: newOpp, error: oppErr } = await supabaseAdmin
          .from("opportunities")
          .insert({
            title: crmOppCreateData.title,
            value: crmOppCreateData.value,
            contact_id: conv.contact_id,
            unit_id: effectiveUnitId || fallbackUnitId,
            conversation_id: conversationId,
            stage_id: resolvedStage,
            owner_id: conv.assigned_agent_id || null,
            status: "open",
            notes: crmOppCreateData.notes || null,
          })
          .select("id, title, value")
          .single();

        if (oppErr) {
          console.error(`[ai-generator] Failed to create opportunity:`, oppErr);
          for (const call of toolCalls) {
            if (call.function?.name === "criar_oportunidade") {
              toolExecutionResults[call.id] = { status: "error", error: oppErr.message };
            }
          }
        } else {
          processedOppId = newOpp.id;
          processedStageId = resolvedStage;

          await supabaseAdmin.from("messages").insert({
            conversation_id: conversationId,
            sender_type: "agent",
            is_internal: true,
            content: `💰 Oportunidade criada pela IA: ${newOpp.title} (Valor: R$ ${newOpp.value.toFixed(2)})`,
          });

          await supabaseAdmin.from("opportunity_history").insert({
            opportunity_id: newOpp.id,
            action_type: "created",
            description: `Oportunidade criada automaticamente pelo Agente de IA (${agent.name})`,
          });

          for (const call of toolCalls) {
            if (call.function?.name === "criar_oportunidade") {
              toolExecutionResults[call.id] = {
                status: "success",
                message: `Oportunidade '${newOpp.title}' criada com sucesso no CRM (Valor: R$ ${newOpp.value.toFixed(2)}).`,
              };
            }
          }
        }
      }
    }

    // C. Atualizar Oportunidade no CRM
    if (crmOppUpdateData && conv.contact_id) {
      let targetOppId = crmOppUpdateData.oppId;

      if (!targetOppId) {
        if (processedOppId) {
          targetOppId = processedOppId;
        } else {
          const { data: existingOpp } = await supabaseAdmin
            .from("opportunities")
            .select("id, stage_id")
            .eq("contact_id", conv.contact_id)
            .eq("status", "open")
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          targetOppId = existingOpp?.id || null;
        }
      }

      if (targetOppId) {
        const resolvedStage = await resolveStageId(agent.pipeline_id, crmOppUpdateData.stage);

        let currentStageId = processedOppId === targetOppId ? processedStageId : null;
        if (!currentStageId) {
          const { data: curOpp } = await supabaseAdmin
            .from("opportunities")
            .select("stage_id")
            .eq("id", targetOppId)
            .single();
          currentStageId = curOpp?.stage_id || null;
        }

        // Prevenção de duplicidade: só atualiza e registra no histórico se a etapa for realmente diferente da atual!
        if (resolvedStage && resolvedStage !== currentStageId) {
          await supabaseAdmin
            .from("opportunities")
            .update({ stage_id: resolvedStage })
            .eq("id", targetOppId);

          const { data: stName } = await supabaseAdmin
            .from("pipeline_stages")
            .select("name, meta_event_name")
            .eq("id", resolvedStage)
            .single();

          await supabaseAdmin.from("messages").insert({
            conversation_id: conversationId,
            sender_type: "agent",
            is_internal: true,
            content: `🔄 Oportunidade atualizada pela IA (Movida para etapa: ${stName?.name || resolvedStage}).`,
          });

          await supabaseAdmin.from("opportunity_history").insert({
            opportunity_id: targetOppId,
            action_type: "stage_change",
            description: `Etapa alterada pelo Agente de IA (${agent.name}) para ${stName?.name || resolvedStage}`,
          });

          if (stName?.meta_event_name && conv.contact_id && effectiveCompanyId) {
            try {
              const { data: oppRow } = await supabaseAdmin
                .from("opportunities")
                .select("value")
                .eq("id", targetOppId)
                .single();

              sendMetaCapiEvent({
                companyId: effectiveCompanyId,
                contactId: conv.contact_id,
                opportunityId: targetOppId,
                eventName: stName.meta_event_name,
                value: oppRow?.value ? Number(oppRow.value) : undefined,
                currency: "BRL",
                actionSource: "chat",
              }).catch((capiErr) =>
                console.warn("[ai-generator] Falha ao disparar Meta CAPI para etapa:", capiErr),
              );
            } catch (err) {
              console.warn("[ai-generator] Erro ao preparar Meta CAPI:", err);
            }
          }

          for (const call of toolCalls) {
            if (call.function?.name === "atualizar_oportunidade") {
              toolExecutionResults[call.id] = {
                status: "success",
                message: `Oportunidade movida para a etapa '${stName?.name || resolvedStage}' com sucesso.`,
              };
            }
          }
        } else {
          for (const call of toolCalls) {
            if (call.function?.name === "atualizar_oportunidade") {
              toolExecutionResults[call.id] = {
                status: "success",
                message: `Oportunidade já se encontra na etapa informada. Nenhuma alteração redundante foi efetuada.`,
              };
            }
          }
        }
      }
    }

    // D. Agendar Mensagem Futura
    let shouldResolveForScheduledReturn = false;
    if (scheduledMessageData && scheduledMessageData.content && scheduledMessageData.dueDate) {
      const parsedDue = parseTaskDueDate(scheduledMessageData.dueDate);
      console.log(
        `[ai-generator] Scheduling message for contact ${conv.contact_id}: "${scheduledMessageData.content.slice(0, 40)}..." at ${parsedDue}`,
      );
      try {
        const scheduled = await scheduleMessage({
          companyId: effectiveCompanyId,
          conversationId,
          contactId: conv.contact_id,
          unitId: effectiveUnitId || fallbackUnitId,
          creatorType: "agent",
          aiAgentId: agent.id,
          content: scheduledMessageData.content,
          scheduledAt: parsedDue,
          metadata: {
            reason: scheduledMessageData.reason,
            agent_name: agent.name,
          },
        });

        const formattedDate = new Date(parsedDue).toLocaleString("pt-BR", {
          timeZone: "America/Sao_Paulo",
        });

        await supabaseAdmin.from("messages").insert({
          conversation_id: conversationId,
          sender_type: "agent",
          is_internal: true,
          content: `⏰ Mensagem futura agendada pela IA para ${formattedDate}: "${scheduledMessageData.content}"`,
        });

        shouldResolveForScheduledReturn = true;

        for (const call of toolCalls) {
          if (call.function?.name === "agendar_mensagem") {
            toolExecutionResults[call.id] = {
              status: "success",
              message: `Mensagem agendada com sucesso para ${formattedDate}. ID: ${scheduled.id}`,
            };
          }
        }
      } catch (err: any) {
        console.error(`[ai-generator] Erro ao agendar mensagem:`, err);
        for (const call of toolCalls) {
          if (call.function?.name === "agendar_mensagem") {
            toolExecutionResults[call.id] = { status: "error", error: err.message };
          }
        }
      }
    }

    // E. Abertura Autônoma de Chamado / Ticket
    if (openTicketData && effectiveCompanyId) {
      console.log(
        `[ai-generator] Opening ticket: "${openTicketData.subject}" (Contact: ${conv.contact_id})`,
      );

      // Resolução de departamento sugerido
      let matchedDeptId: string | null = null;
      if (openTicketData.department) {
        const { data: dept } = await supabaseAdmin
          .from("departments")
          .select("id, name")
          .eq("company_id", effectiveCompanyId)
          .ilike("name", `%${openTicketData.department.trim()}%`)
          .limit(1)
          .maybeSingle();
        if (dept) {
          matchedDeptId = dept.id;
        }
      }

      // Prevenção de duplicidade: verificar se já existe chamado aberto nas últimas 24h para este contato ou conversa
      const dedupCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      let dedupQuery = supabaseAdmin
        .from("tickets")
        .select("id, ticket_number, title, status")
        .eq("company_id", effectiveCompanyId)
        .not("status", "in", '("resolved","closed","cancelled")')
        .gte("created_at", dedupCutoff)
        .order("created_at", { ascending: false })
        .limit(1);

      if (conv.contact_id) {
        dedupQuery = dedupQuery.eq("requester_contact_id", conv.contact_id);
      } else {
        dedupQuery = dedupQuery.eq("conversation_id", conversationId);
      }

      const { data: existingTickets } = await dedupQuery;

      if (existingTickets && existingTickets.length > 0) {
        const existingTicket = existingTickets[0];
        console.log(
          `[ai-generator] Recent ticket #${existingTicket.ticket_number} already open. Appending note instead of creating duplicate.`,
        );

        // Anexar como nota interna no ticket existente
        await supabaseAdmin.from("ticket_messages").insert({
          ticket_id: existingTicket.id,
          is_internal_note: true,
          content: `🤖 O cliente voltou a relatar uma situação durante o atendimento com a IA (${agent.name}):\n\n*Assunto:* ${openTicketData.subject}\n*Descrição:* ${openTicketData.description}`,
        });

        // Registrar aviso no chat da conversa
        await supabaseAdmin.from("messages").insert({
          conversation_id: conversationId,
          sender_type: "agent",
          is_internal: true,
          content: `🎫 Chamado #${existingTicket.ticket_number} já estava aberto para este cliente. Nova atualização anexada internamente ao ticket pela IA.`,
        });

        for (const call of toolCalls) {
          if (call.function?.name === "abrir_ticket") {
            toolExecutionResults[call.id] = {
              status: "success",
              ticket_id: existingTicket.id,
              ticket_number: existingTicket.ticket_number,
              message: `Chamado #${existingTicket.ticket_number} já se encontra aberto para este cliente. Uma nota interna com os novos detalhes foi anexada ao chamado existente.`,
            };
          }
        }
      } else {
        let targetUnitId = effectiveUnitId || fallbackUnitId;
        if (!targetUnitId) {
          const { data: firstUnit } = await supabaseAdmin
            .from("units")
            .select("id")
            .eq("company_id", effectiveCompanyId)
            .limit(1)
            .maybeSingle();
          targetUnitId = firstUnit?.id || null;
        }

        if (!targetUnitId) {
          console.error(
            `[ai-generator] Não foi possível abrir ticket: nenhuma unidade encontrada para a empresa ${effectiveCompanyId}`,
          );
          for (const call of toolCalls) {
            if (call.function?.name === "abrir_ticket") {
              toolExecutionResults[call.id] = {
                status: "error",
                error: "Nenhuma unidade cadastrada encontrada para vincular o chamado.",
              };
            }
          }
        } else {
          const priorityToUse = (openTicketData.priority || "medium") as
            "low" | "medium" | "high" | "urgent";

          const cleanSubject = openTicketData.subject?.replace(/\.$/, "") || "Atendimento";
          const formattedTitle = openTicketData.subject?.startsWith("[IA")
            ? openTicketData.subject
            : `[IA · SUPORTE] ${conv.contact?.name ? `${conv.contact.name} — ` : ""}${cleanSubject}`;

          const { data: newTicket, error: ticketErr } = await supabaseAdmin
            .from("tickets")
            .insert({
              company_id: effectiveCompanyId,
              unit_id: targetUnitId,
              department_id: matchedDeptId,
              scope: "external",
              origin: "ai_agent",
              title: formattedTitle,
              description: openTicketData.description,
              status: "new",
              priority: priorityToUse,
              requester_contact_id: conv.contact_id || null,
              conversation_id: conversationId,
              tags: ["aberto-por-ia"],
            })
            .select("id, ticket_number, title")
            .single();

          if (ticketErr) {
            console.error(`[ai-generator] Erro ao criar ticket:`, ticketErr);
            for (const call of toolCalls) {
              if (call.function?.name === "abrir_ticket") {
                toolExecutionResults[call.id] = { status: "error", error: ticketErr.message };
              }
            }
          } else {
            const formattedCode = `IA-${String(newTicket.ticket_number).padStart(5, "0")}`;
            console.log(`[ai-generator] Ticket ${formattedCode} successfully created!`);

            // Mensagem interna no chat da conversa
            await supabaseAdmin.from("messages").insert({
              conversation_id: conversationId,
              sender_type: "agent",
              is_internal: true,
              content: `🎫 Chamado ${formattedCode} aberto pela IA (${agent.name}): ${newTicket.title} (Prioridade: ${priorityToUse})`,
            });

            // Disparar análise de IA do chamado em background
            analyzeTicketWithAI(newTicket.id, effectiveCompanyId).catch((aiErr) =>
              console.warn(
                `[ai-generator] Falha ao analisar ticket #${newTicket.ticket_number} com IA:`,
                aiErr,
              ),
            );

            for (const call of toolCalls) {
              if (call.function?.name === "abrir_ticket") {
                toolExecutionResults[call.id] = {
                  status: "success",
                  ticket_id: newTicket.id,
                  ticket_number: newTicket.ticket_number,
                  ticket_code: formattedCode,
                  message: `Chamado ${formattedCode} ('${newTicket.title}') aberto com sucesso na central de tickets da empresa.`,
                };
              }
            }
          }
        }
      }
    }

    // 9. Se o modelo chamou ferramentas de consulta (ReAct) ou CRM mas precisa formular a resposta ao cliente, executar Turn 2
    const hasTransferToWa = toolCalls?.some((tc) => tc.function?.name === "chamar_no_whatsapp");
    const shouldRunTurn2 =
      toolCalls &&
      toolCalls.length > 0 &&
      !isHandoff &&
      !transferAgentInput &&
      (!isResolve || hasTransferToWa) &&
      (hasQueryTools || !cleanResponse || cleanResponse.trim().length === 0);

    if (shouldRunTurn2) {
      console.log(
        `[ai-generator] Executing Turn 2 (hasQueryTools=${hasQueryTools}, cleanResponseEmpty=${!cleanResponse})...`,
      );
      const followUpMessages = [
        ...formattedMessages,
        {
          role: "assistant" as const,
          content: messageObj?.content || null,
          tool_calls: toolCalls,
        },
        ...toolCalls.map((tc) => ({
          role: "tool" as const,
          tool_call_id: tc.id,
          content: JSON.stringify(
            toolExecutionResults[tc.id] || {
              status: "success",
              message: "Ação de CRM concluída com sucesso.",
            },
          ),
        })),
      ];

      const turn2ToolNames = new Set([
        "transferir_atendimento",
        "delegar_para_outro_agente_ia",
        "encerrar_atendimento",
      ]);
      const turn2Tools = tools.filter((t) => turn2ToolNames.has(t?.function?.name));

      try {
        const turn2Body: any = {
          model: requestBody.model,
          messages: followUpMessages,
          temperature: 0.7,
          max_tokens: agent.max_tokens || 4096,
        };
        if (turn2Tools.length > 0) {
          turn2Body.tools = turn2Tools;
          turn2Body.tool_choice = "auto";
        }

        const followUpRes = await fetch(baseUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
            ...(provider === "openrouter" && {
              "HTTP-Referer": "https://atendi.app",
              "X-Title": "Atendi CRM",
            }),
          },
          body: JSON.stringify(turn2Body),
        });

        if (followUpRes.ok) {
          const followUpJson = await followUpRes.json();
          const followUpMsg = followUpJson.choices?.[0]?.message;
          const followUpRaw = followUpMsg?.content || "";
          const turn2ToolCalls: any[] = followUpMsg?.tool_calls || [];

          for (const tc of turn2ToolCalls) {
            const fnName = tc.function?.name;
            let args: any = {};
            try {
              args =
                typeof tc.function?.arguments === "string"
                  ? JSON.parse(tc.function.arguments)
                  : tc.function?.arguments || {};
            } catch {
              args = {};
            }

            if (fnName === "transferir_atendimento" && agent.allow_handoff) {
              isHandoff = true;
              handoffNote =
                args.motivo || "Cliente solicitou atendimento humano ou IA realizou transbordo.";
              handoffDeptInput = args.departamento_nome_ou_id || null;
              if (args.aviso) handoffCustomerAviso = sanitizeCustomerFacingText(args.aviso);
            } else if (fnName === "delegar_para_outro_agente_ia") {
              transferAgentInput = args.agente_nome_ou_id || null;
              if (args.aviso) transferAgentAviso = sanitizeCustomerFacingText(args.aviso);
              if (args.motivo) handoffNote = args.motivo;
            } else if (fnName === "encerrar_atendimento" && agent.allow_resolution) {
              isResolve = true;
              resolveNote = args.resumo || "Atendimento concluído com sucesso pela IA.";
              if (args.despedida) resolveFarewell = sanitizeCustomerFacingText(args.despedida);
            } else if (fnName === "atualizar_nome_cliente" && args.nome && conv.contact_id) {
              const cleanName = String(args.nome).trim();
              if (
                cleanName.length >= 2 &&
                !isPlaceholderOrUsername(cleanName, instagramUsername, contactPhone)
              ) {
                await supabaseAdmin
                  .from("contacts")
                  .update({ name: cleanName })
                  .eq("id", conv.contact_id);
              }
            }
          }

          cleanResponse = sanitizeCustomerFacingText(followUpRaw);
          if (!transferAgentInput) {
            const detectedColleague = detectColleagueTransferFromText(followUpRaw, colleagues);
            if (detectedColleague) {
              console.log(
                `[ai-generator] Turn 2 fallback detected transfer to colleague: ${detectedColleague}`,
              );
              transferAgentInput = detectedColleague;
            }
          }
          console.log(
            `[ai-generator] Turn 2 completed (toolCalls=${turn2ToolCalls.length}, isHandoff=${isHandoff}, transferAgent=${transferAgentInput || "none"}).`,
          );
        } else {
          const errBody = await followUpRes.text();
          console.error(`[ai-generator] Turn 2 API Error (${followUpRes.status}):`, errBody);
        }
      } catch (fErr) {
        console.error(`[ai-generator] Exception during Turn 2:`, fErr);
      }
    }

    // Se a ferramenta de transição trouxe um aviso/despedida amigável e o texto principal veio vazio, aproveita o texto da ferramenta
    if (!cleanResponse) {
      if (handoffCustomerAviso) cleanResponse = handoffCustomerAviso;
      else if (transferAgentAviso) cleanResponse = transferAgentAviso;
      else if (resolveFarewell) cleanResponse = resolveFarewell;
      else if (openTicketNotice) cleanResponse = openTicketNotice;
      else if (openTicketData) {
        cleanResponse =
          "Abri um chamado formal com a nossa equipe especializada para verificar essa questão com prioridade. Em breve entraremos em contato!";
      }
    }

    // Sanitização final rigorosa: NENHUMA tag ou comando em colchetes chega ao cliente
    cleanResponse = sanitizeCustomerFacingText(cleanResponse);

    // Substitui qualquer vazamento residual de username pelo nome real do cliente
    if (instagramUsername) {
      const cleanIg = instagramUsername.replace(/^@/, "").trim();
      if (cleanIg) {
        const replacementName = clientFirstName || "";
        cleanResponse = cleanResponse.replace(new RegExp(`@?${cleanIg}\\b`, "gi"), replacementName);
        cleanResponse = cleanResponse.replace(/\s{2,}/g, " ").replace(/,\s*,/g, ",");
      }
    }

    // 10. Enviar mensagem limpa para o cliente via Plataforma
    if (cleanResponse.length > 0) {
      const isWhatsapp = !channelRaw || channelRaw === "whatsapp";
      // No WhatsApp usamos *Nome*: para negrito nativo. Em outros canais (Instagram, Messenger) evitamos markdown que fica cru
      const finalMessageText = isWhatsapp
        ? `*${agent.name}*:\n${cleanResponse}`
        : `${agent.name}:\n${cleanResponse}`;
      console.log(`[ai-generator] Sending AI response via Platform Sender (${currentChannel})...`);
      await sendPlatformMessage({
        conversationId: conversationId,
        text: finalMessageText,
        senderType: "agent",
        aiAgentId: agent.id,
      });
      console.log(`[ai-generator] AI Response successfully sent to customer.`);
    }

    // 11. Executar Ações de Transição de Estado (Lifecycle)

    // A. Delegação Multi-Agente
    if (transferAgentInput) {
      const resolvedTargetAgentId = resolveColleagueAgentId(colleagues, transferAgentInput);

      if (!resolvedTargetAgentId) {
        console.warn(
          `[ai-generator] Could not resolve colleague agent from input: ${transferAgentInput}`,
        );
      } else {
        // Proteção contra loop infinito (máximo 3 transferências em 5 minutos)
        const { data: recentSystemMsgs } = await supabaseAdmin
          .from("messages")
          .select("content, created_at")
          .eq("conversation_id", conversationId)
          .eq("sender_type", "system")
          .order("created_at", { ascending: false })
          .limit(10);

        const fiveMinutesAgo = Date.now() - 5 * 60 * 1000;
        const transferCount =
          recentSystemMsgs?.filter(
            (m) =>
              m.content.includes("Atendimento transferido pela IA para o colega") &&
              new Date(m.created_at).getTime() > fiveMinutesAgo,
          ).length || 0;

        if (transferCount >= 3) {
          console.warn(
            `[ai-generator] Infinite loop between agents detected! Falling back to human queue.`,
          );
          isHandoff = true;
          handoffNote = "Loop entre IAs detectado. Transferido para equipe humana.";
        } else {
          const { data: targetAgent } = await supabaseAdmin
            .from("ai_agents")
            .select("name")
            .eq("id", resolvedTargetAgentId)
            .single();

          const targetName = targetAgent?.name || "Colega Especialista";
          console.log(
            `[ai-generator] Delegating from ${agent.name} to ${targetName} (${resolvedTargetAgentId})`,
          );

          await supabaseAdmin
            .from("conversations")
            .update({ ai_agent_id: resolvedTargetAgentId })
            .eq("id", conversationId);

          if (conv.current_session_id) {
            await supabaseAdmin.from("session_events").insert({
              session_id: conv.current_session_id,
              event_type: "transferred",
              metadata: {
                by_ai: true,
                targetType: "agent",
                targetId: resolvedTargetAgentId,
                targetName: targetName,
                ai_agent_id: agent.id,
                ai_agent_name: agent.name,
              },
            });
          }

          const systemMsg = `Atendimento transferido pela IA para o colega de equipe: ${targetName}`;
          const { data: insertedMsg } = await supabaseAdmin
            .from("messages")
            .insert({
              conversation_id: conversationId,
              sender_type: "system",
              content: systemMsg,
            })
            .select("id")
            .single();

          if (insertedMsg) {
            const { enqueueAiMessage } = await import("./ai-queue");
            await enqueueAiMessage(conversationId, insertedMsg.id, effectiveCompanyId);
          }
        }
      }
    }

    // B. Executar Transbordo Humano (Handoff)
    if (isHandoff) {
      console.log(`[ai-generator] Executing human handoff for conversation ${conversationId}`);

      let targetDeptId = agent.handoff_department_id || null;
      if (handoffDeptInput) {
        const customDeptId = await resolveDepartmentId(effectiveCompanyId, handoffDeptInput);
        if (customDeptId) targetDeptId = customDeptId;
      }

      const updatePayload: any = {
        ai_active: false,
        assigned_agent_id: null,
        status: "waiting",
      };

      let deptName = null;
      if (targetDeptId) {
        updatePayload.department_id = targetDeptId;
        const { data: dept } = await supabaseAdmin
          .from("departments")
          .select("name")
          .eq("id", targetDeptId)
          .single();
        if (dept) deptName = dept.name;

        // Distribuição Round-Robin respeitando estritamente a Unidade
        const { assignDepartmentRoundRobin } = await import("./routing");
        const roundRobinAgent = await assignDepartmentRoundRobin(
          effectiveCompanyId,
          targetDeptId,
          effectiveUnitId,
        );
        if (roundRobinAgent) {
          updatePayload.assigned_agent_id = roundRobinAgent;
        }
      }

      await supabaseAdmin.from("conversations").update(updatePayload).eq("id", conversationId);

      const { notifyTransferReceiver } = await import("./transfer-notifications");
      await notifyTransferReceiver({
        conversationId,
        receiverId: updatePayload.assigned_agent_id,
        actorLabel: agent.name ? `A IA ${agent.name}` : "A IA",
        departmentName: deptName,
      });

      const systemMsg = deptName
        ? `Atendimento transferido pela IA para o departamento: ${deptName}`
        : `Atendimento transferido pela IA para a fila de espera.`;

      await supabaseAdmin.from("messages").insert({
        conversation_id: conversationId,
        sender_type: "system",
        content: systemMsg,
      });

      await supabaseAdmin.from("messages").insert({
        conversation_id: conversationId,
        sender_type: "agent",
        is_internal: true,
        content: handoffNote,
        metadata: { ai_generated: true, ai_agent_id: agent.id, ai_agent_name: agent.name },
      });

      if (conv.current_session_id) {
        const sessionUpdate: any = { assigned_agent_id: updatePayload.assigned_agent_id || null };
        if (targetDeptId) sessionUpdate.department_id = targetDeptId;
        await supabaseAdmin
          .from("conversation_sessions")
          .update(sessionUpdate)
          .eq("id", conv.current_session_id);

        await supabaseAdmin.from("session_events").insert({
          session_id: conv.current_session_id,
          event_type: "transferred",
          metadata: {
            targetType: "department",
            targetId: targetDeptId || "queue",
            targetName: deptName || "Fila Geral",
            by_ai: true,
            observation: handoffNote,
          },
        });
      }
    } else if (isResolve) {
      // F. Encerramento Confiável do Atendimento
      console.log(
        `[ai-generator] Resolving conversation ${conversationId}. Reason: ${resolveNote}`,
      );

      const sessionId = conv.current_session_id;

      // Se foi encerramento por inatividade acionado pelo cron, inicializa a Cadência de Reengajamento (D+1)
      let cadenceNextAt: string | null = null;
      let cadenceStep = 0;

      if (isInactivityClose && (agent as any).allow_cadence !== false) {
        // Passo 1 da cadência em +23h (ajustado automaticamente para horário comercial de Brasília)
        const { getNextCadenceDateTime } = await import("./cadence");
        const nextDate = getNextCadenceDateTime(new Date(), 23);
        cadenceNextAt = nextDate.toISOString();
        cadenceStep = 0; // Passo 0 concluído (sessão finalizada); próximo passo é o 1 (23h)
        console.log(
          `[ai-generator] Inactivity closure: Cadence scheduled for 23h at ${cadenceNextAt}`,
        );
      }

      const defaultTransferReasonId = "9b1524ff-4f07-423f-b164-5077e9fa46cc"; // Transferido para Outro Setor / Canal
      const resolvedReasonId = isInactivityClose
        ? agent.followup_resolution_reason_id || agent.resolution_reason_id || null
        : agent.resolution_reason_id || (hasTransferToWa ? defaultTransferReasonId : null);

      await supabaseAdmin
        .from("conversations")
        .update({
          status: "resolved",
          resolved_at: new Date().toISOString(),
          current_session_id: null,
          resolution_reason_id: resolvedReasonId,
          resolution_observation: resolveNote,
          cadence_step: cadenceStep,
          cadence_next_at: cadenceNextAt,
        } as any)
        .eq("id", conversationId);

      if (sessionId) {
        await supabaseAdmin
          .from("conversation_sessions")
          .update({
            resolved_at: new Date().toISOString(),
            resolution_reason_id: resolvedReasonId,
            resolution_observation: resolveNote,
          })
          .eq("id", sessionId);

        await supabaseAdmin.from("session_events").insert({
          session_id: sessionId,
          event_type: "resolved",
          metadata: { by_ai: true, observation: resolveNote, isInactivityClose },
        });
      }
    } else if (shouldResolveForScheduledReturn) {
      // G. Retorno agendado: resolve a conversa após enviar a resposta da IA (mantendo ai_active e ai_agent_id)
      // para não ficar parada em "Em andamento" nem disparar follow-ups antes do horário agendado.
      await supabaseAdmin
        .from("conversations")
        .update({
          status: "resolved",
          resolved_at: new Date().toISOString(),
          ai_followup_count: 0,
          ai_last_followup_at: null,
        } as any)
        .eq("id", conversationId);
    }
  } catch (err) {
    console.error(`[ai-generator] Fatal error:`, err);
  }
}
