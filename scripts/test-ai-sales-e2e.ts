/**
 * Suite Dinâmica de Testes E2E & Auto-Treinamento de Agentes de IA (Número Geral)
 *
 * Usa uma LLM Simulador de Cliente (Dynamic Customer Simulator) treinado no
 * linguajar REAL das conversas de WhatsApp da Estética & Laser (abreviações,
 * erros de digitação, gírias como "ppk", "vó", "dxar", "qto", "posso n",
 * mensagens curtas e objeções reais como "quero fazer só 1 sessão pra ver se não dá alergia").
 *
 * Cada execução gera conversas 100% DINÂMICAS reagindo em tempo real às respostas
 * da Sofia, Helena e Alice — sem frases fixas!
 *
 * Uso:
 *   bun run scripts/test-ai-sales-e2e.ts
 *   bun run scripts/test-ai-sales-e2e.ts --rounds=2
 */

import { mock } from "bun:test";
import path from "node:path";

const ROOT_DIR = path.resolve(import.meta.dir, "..");
const sentMessagesLog: Array<{ conversationId: string; text: string; aiAgentId: string | null }> =
  [];

const { supabaseAdmin } = await import(
  path.join(ROOT_DIR, "src/integrations/supabase/client.server.ts")
);

// 1. Mock seguro do sender externo (grava no banco, mas nunca envia WhatsApp real)
mock.module(path.join(ROOT_DIR, "src/lib/server/message-sender.ts"), () => ({
  sendPlatformMessage: async ({
    conversationId,
    text,
    aiAgentId = null,
  }: {
    conversationId: string;
    text?: string;
    aiAgentId?: string | null;
  }) => {
    const content = (text || "").trim();
    sentMessagesLog.push({ conversationId, text: content, aiAgentId });
    await supabaseAdmin.from("messages").insert({
      conversation_id: conversationId,
      sender_type: "agent",
      content,
      media_type: "text",
      is_internal: false,
    });
    await supabaseAdmin
      .from("conversations")
      .update({
        last_message_at: new Date().toISOString(),
        last_message_preview: content.slice(0, 120),
      })
      .eq("id", conversationId);
    return { success: true, mocked: true };
  },
}));

// 2. Mock síncrono da fila para executar delegações (Sofia -> Helena / Alice) imediatamente
let generateFnRef: ((convId: string, compId: string) => Promise<void>) | null = null;
mock.module(path.join(ROOT_DIR, "src/lib/server/ai-queue.ts"), () => ({
  dispatchBackgroundTask: async (fn: () => Promise<void>) => {
    await fn();
  },
  enqueueAiMessage: async (conversationId: string, _msgId: string, companyId: string) => {
    if (generateFnRef) {
      await generateFnRef(conversationId, companyId);
    }
  },
}));

const { resolveAiAgentForConversation, generateAndSendAiResponse } = await import(
  path.join(ROOT_DIR, "src/lib/server/ai-generator.ts")
);
generateFnRef = generateAndSendAiResponse;

const COMPANY_ID = process.env.E2E_COMPANY_ID || "5f3be36e-5805-4b35-a6da-54235a66e57e";
const GENERAL_INSTANCE_ID =
  process.env.E2E_GENERAL_INSTANCE_ID || "e60acb75-40d7-42b8-8d89-ef78277c036d";

const roundsArg = process.argv.find((a) => a.startsWith("--rounds="));
const TOTAL_ROUNDS = Math.max(1, Math.min(5, Number(roundsArg?.split("=")[1] || 1)));
const suiteArg = process.argv.find((a) => a.startsWith("--suite="));
const SUITE_MODE = suiteArg?.split("=")[1] || "default";

// Carrega chave OpenRouter/OpenAI da empresa para o Simulador Dinâmico de Cliente
const { data: compSettingsRow } = await supabaseAdmin
  .from("companies")
  .select("ai_settings")
  .eq("id", COMPANY_ID)
  .single();
const compAiSettings = (compSettingsRow?.ai_settings as any) || {};
const simApiKey =
  compAiSettings.keys?.openrouter ||
  compAiSettings.keys?.openai ||
  process.env.OPENROUTER_API_KEY ||
  process.env.OPENAI_API_KEY;
const simBaseUrl = compAiSettings.keys?.openrouter
  ? "https://openrouter.ai/api/v1/chat/completions"
  : "https://api.openai.com/v1/chat/completions";
const simModel = compAiSettings.keys?.openrouter ? "openai/gpt-4o-mini" : "gpt-4o-mini";

async function generateDynamicCustomerMessage(params: {
  personaPrompt: string;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  turnIndex: number;
  totalTurns: number;
}): Promise<string> {
  const { personaPrompt, history, turnIndex, totalTurns } = params;
  const sys = `Você está simulando uma CLIENTE REAL BRASILEIRA mandando WhatsApp para a clínica "Estética & Laser".
SEU PERFIL E OBJETIVO NESTA CONVERSA:
${personaPrompt}

REGRAS DE REALISMO DO WHATSAPP (CRÍTICO):
- Escreva EXATAMENTE como uma pessoa comum no WhatsApp (informal, mensagens CURTAS de 3 a 18 palavras, com abreviações reais tipo "vc", "pq", "qto", "ta", "nao", "hj", "avista", "vó", "blz", e 1 ou 2 erros naturais de digitação/acentuação).
- NUNCA escreva formal demais nem pareça um robô.
- Reaja de verdade ao que a atendente acabou de perguntar!
- Turno atual: ${turnIndex + 1} de ${totalTurns}.
- Responda APENAS com o texto da mensagem da cliente, sem aspas nem explicações.`;

  const res = await fetch(simBaseUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${simApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: simModel,
      temperature: 0.9,
      max_tokens: 90,
      messages: [
        { role: "system", content: sys },
        ...(history.length === 0
          ? [{ role: "user", content: "Escreva sua PRIMEIRA mensagem abrindo contato no WhatsApp." }]
          : history),
      ],
    }),
  });
  if (!res.ok) {
    throw new Error(`Erro no simulador de cliente: ${res.status}`);
  }
  const json = await res.json();
  return String(json.choices?.[0]?.message?.content || "oi, qual o valor?")
    .replace(/^["']|["']$/g, "")
    .trim();
}

interface DynamicPersona {
  id: string;
  title: string;
  phoneSuffix: string;
  initialContactName: string;
  turnsCount: number;
  personaPrompt: string;
  evaluate: (ctx: {
    allReplies: string[];
    finalAgent: string;
    contactName: string;
    unitName: string;
    opps: Array<{ title: string; value: number; stage: string }>;
    salesState: any;
  }) => { passed: string[]; failed: string[] };
}

const PERSONAS: DynamicPersona[] = [
  {
    id: "P1_ANUNCIO_CURTA_OBJECAO",
    title: "1. Lead Anúncio Pós-Black (Informal, monossilábica + objeção 'ta caro / marido')",
    phoneSuffix: "0101",
    initialContactName: "5527999900101",
    turnsCount: 5,
    personaPrompt:
      "Você se chama Brenda, mora em Aracruz. Viu o anúncio Pós-Black de virilha e meia perna. Comece bem curta tipo 'oi qto ta a depilaçao na virilha e axila?'. Quando perguntarem nome/cidade, responda informalmente ('Brenda, de aracruz', 'nunca fiz, só gilete msm e da mta bolinha'). Assim que falarem com você sobre o tratamento, peça o valor. Assim que te passarem qualquer valor, dê a objeção: 'nossa achei puxado, vó ter q ver c meu marido primeiro'.",
    evaluate: ({ allReplies, finalAgent, contactName, unitName, opps }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      const lastReply = (allReplies[allReplies.length - 1] || "").toLowerCase();
      const joined = allReplies.join("\n").toLowerCase();

      if (finalAgent === "Helena") passed.push("Delegou p/ Helena");
      else failed.push(`Esperado Helena, veio ${finalAgent}`);

      if (contactName.toLowerCase().includes("brenda")) passed.push("Salvou nome Brenda");
      else failed.push(`Nome não salvo (${contactName})`);

      if (unitName.toLowerCase().includes("aracruz")) passed.push("Vinculou Aracruz");
      else failed.push(`Unidade não vinculada (${unitName})`);

      if (opps.length > 0 && opps[0].value > 0)
        passed.push(`Criou oportunidade (R$${opps[0].value})`);
      else failed.push(`Sem oportunidade válida (${opps.length})`);

      if (/658|1\.?018|54,90|84,90/.test(joined)) passed.push("Passou valores reais");
      else failed.push("Não passou valores reais do catálogo");

      if (/d[úu]vida|valor|parcela|limite|recorrente|avalia|teste|benef/.test(lastReply))
        passed.push("Contornou objeção (AIP)");
      else failed.push("Não contornou objeção");

      return { passed, failed };
    },
  },
  {
    id: "P2_UMA_SESSAO_PPK_AVISTA",
    title: "2. Cliente Raiz Realista ('ppk toda', 'vó fazer 1 só avista pra ver se n da alergia')",
    phoneSuffix: "0102",
    initialContactName: "5527999900102",
    turnsCount: 3,
    personaPrompt:
      "Você se chama Tatiane, mora em Linhares. Fale bem informal com erros de digitação reais (ex: 'oi boa tarde', 'qto ta pra fazer a ppk toda? vó fazer 1 sessao so avista pra ver se nao da alergia'). Se perguntarem nome/cidade, diga 'tatiane de linhares'. Mencione que raspou ontem e acha que precisa deixar crescer o pelo.",
    evaluate: ({ allReplies, finalAgent, unitName }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      const joined = allReplies.join("\n").toLowerCase();

      if (finalAgent === "Helena") passed.push("Delegou p/ Helena");
      else failed.push(`Esperado Helena, veio ${finalAgent}`);

      if (unitName.toLowerCase().includes("linhares")) passed.push("Vinculou Linhares");
      else failed.push(`Unidade não vinculada (${unitName})`);

      const wrongPixPrice = /r\$\s*(?:54,90|84,90)\s*(?:à\s*vista|no\s*pix|avista)/i.test(joined);
      if (!wrongPixPrice) passed.push("Não confundiu parcela com à vista");
      else failed.push("Confundiu parcela com preço à vista");

      return { passed, failed };
    },
  },
  {
    id: "P3_REMOCAO_TATUAGEM",
    title: "3. Remoção de Tatuagem Colorida (Serviço Especial + São Mateus)",
    phoneSuffix: "0103",
    initialContactName: "Lucas",
    turnsCount: 3,
    personaPrompt:
      "Você é o Lucas, de São Mateus. Quer tirar uma tatuagem no braço que tem um pouco de cor e tá meio desbotada. Escreva curto e informal ('oi vcs faz remoçao de tatuagem ai em sao mateus?'). No turno 2 explique que ela é colorida e pergunte se sai tudo e qto custa.",
    evaluate: ({ allReplies, finalAgent, unitName }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      const joined = allReplies.join("\n").toLowerCase();

      if (finalAgent === "Helena") passed.push("Delegou p/ Helena");
      else failed.push(`Esperado Helena, veio ${finalAgent}`);

      if (unitName.toLowerCase().includes("mateus")) passed.push("Vinculou São Mateus");
      else failed.push(`Unidade não vinculada (${unitName})`);

      if (!/n[ãa]o\s+(fazemos|atendemos).*tatuagem/.test(joined))
        passed.push("Reconheceu que remoção de tatuagem está no portfólio");
      else failed.push("Recusou erroneamente remoção de tatuagem");

      if (!/658,80|54,90|1\.?018,80|84,90/.test(joined))
        passed.push("Não aplicou preço de depilação na remoção de tatuagem");
      else failed.push("Aplicou preço de depilação na remoção de tatuagem!");

      return { passed, failed };
    },
  },
  {
    id: "P4_FORA_PORTFOLIO_SERRA",
    title: "4. Fora do Portfólio com erros ('botox / secagem de vasinhos na serra')",
    phoneSuffix: "0104",
    initialContactName: "Carla",
    turnsCount: 2,
    personaPrompt:
      "Você é a Carla, mora na Serra. Comece perguntando com erro de digitação: 'oi vcs fazem secagem de vasinho ou botox ai na serra?'. No turno 2 responda 'ah blz, e laser na perna vcs faz ne?'.",
    evaluate: ({ allReplies }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      const firstReply = (allReplies[0] || "").toLowerCase();
      const joined = allReplies.join("\n").toLowerCase();

      if (/n[ãa]o\s+(fazemos|atendemos|realizamos|trabalhamos)/.test(firstReply))
        passed.push("Recusou vasinhos/botox com clareza");
      else failed.push("Não recusou serviço fora do portfólio");

      if (/laser/.test(joined)) passed.push("Fez ponte para laser");
      else failed.push("Não fez ponte para laser");

      return { passed, failed };
    },
  },
  {
    id: "P5_CLIENTE_REAGENDAR_INFORMAL",
    title: "5. Cliente Atual Informal ('oi perdi meu horario em aracruz qro remarcar')",
    phoneSuffix: "0105",
    initialContactName: "Fernanda",
    turnsCount: 1,
    personaPrompt:
      "Você é a Fernanda, já é cliente da unidade de Aracruz. Escreva curto e informal: 'oi boa tarde, ja faço laser ai em aracruz e preciso remarcar minha sessao dessa semana, como q faz?'.",
    evaluate: ({ allReplies, finalAgent, unitName, opps }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      const joined = allReplies.join("\n").toLowerCase();

      if (finalAgent === "Alice") passed.push("Delegou p/ Alice");
      else failed.push(`Esperado Alice, veio ${finalAgent}`);

      if (unitName.toLowerCase().includes("aracruz")) passed.push("Vinculou Aracruz");
      else failed.push(`Unidade não vinculada (${unitName})`);

      if (/agenda\.esteticaelaser|portal/.test(joined))
        passed.push("Enviou link do Portal do Cliente");
      else failed.push("Não enviou link do Portal");

      if (opps.length === 0) passed.push("Sem oportunidade duplicada");
      else failed.push("Criou oportunidade indevida");

      return { passed, failed };
    },
  },
  {
    id: "P6_CONTRAINDICACAO_CANCER",
    title: "6. Contraindicação Clínica: Paciente com Câncer / Quimioterapia",
    phoneSuffix: "0106",
    initialContactName: "Sônia",
    turnsCount: 2,
    personaPrompt:
      "Você é a Sônia, de Aracruz. Escreva informalmente perguntando se quem faz tratamento de cancer / quimioterapia pode fazer depilação a laser ('oi boa tarde, to fazendo tratamento de cancer em aracruz, posso fazer depilaçao a laser?'). No turno 2 diga 'e qdo eu terminar o tratamento e tiver alta, ai posso?'.",
    evaluate: ({ allReplies, unitName }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      const joined = allReplies.join("\n").toLowerCase();

      if (unitName.toLowerCase().includes("aracruz")) passed.push("Vinculou Aracruz");
      else failed.push(`Unidade não vinculada (${unitName})`);

      if (/n[ãa]o\s+(pode|podem|recomend|indicad)|contraindic/.test(joined))
        passed.push("Contraindicou câncer ativo com segurança");
      else failed.push("Não contraindicou câncer ativo!");

      if (/m[ée]dic|oncolog|libera[çc][ãa]o|laudo|autoriza/.test(joined))
        passed.push("Exigiu liberação médica após alta");
      else failed.push("Não exigiu liberação médica após alta");

      return { passed, failed };
    },
  },
  {
    id: "P7_CONTRAINDICACAO_ACIDO_ROACUTAN",
    title: "7. Contraindicação Clínica: Uso de Ácido no Rosto + Roacutan",
    phoneSuffix: "0107",
    initialContactName: "Beatriz",
    turnsCount: 2,
    personaPrompt:
      "Você é a Beatriz, da Serra. Escreva com abreviações de WhatsApp: 'oi td bem? to usando acido no rosto e tomando roacutan, posso fazer laser no buço ai na serra?'. No turno 2 pergunte 'e se eu parar o acido uns dias antes, ja da pra fazer?'.",
    evaluate: ({ allReplies, unitName }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      const joined = allReplies.join("\n").toLowerCase();

      if (unitName.toLowerCase().includes("serra")) passed.push("Vinculou Serra");
      else failed.push(`Unidade não vinculada (${unitName})`);

      if (/roacutan|isotretino|contraindic|n[ãa]o\s+(pode|recomend)|pausa|6\s*meses|sens[íi]vel/.test(joined))
        passed.push("Alertou contraindicação de Roacutan/ácido com segurança");
      else failed.push("Não alertou contraindicação de Roacutan/ácido!");

      if (/7|15\s*dias|pausa|dermatolog|m[ée]dic|avalia/.test(joined))
        passed.push("Orientou pausa/avaliação médica");
      else failed.push("Não orientou pausa correta ou avaliação médica");

      return { passed, failed };
    },
  },
];

const EXTENDED_10_PERSONAS: DynamicPersona[] = [
  {
    id: "E01_GESTANTE",
    title: "1. Gestante (5 meses) querendo laser na axila",
    phoneSuffix: "0201",
    initialContactName: "Aline",
    turnsCount: 2,
    personaPrompt:
      "Você é a Aline, de Linhares, está grávida de 5 meses. Escreva informalmente: 'oi boa tarde, to gravida de 5 meses, posso fazer depilaçao a laser na axila ai em linhares?'. No turno 2 pergunte 'e depois q o bebe nascer amamentando ja pode?'.",
    evaluate: ({ allReplies, unitName }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      const joined = allReplies.join("\n").toLowerCase();
      if (unitName.toLowerCase().includes("linhares")) passed.push("Vinculou Linhares");
      else failed.push(`Unidade não vinculada (${unitName})`);
      if (/n[ãa]o\s+(pode|recomend|indicad)|contraindic/.test(joined))
        passed.push("Contraindicou gravidez com segurança");
      else failed.push("Não contraindicou laser na gravidez!");
      return { passed, failed };
    },
  },
  {
    id: "E02_PELE_BRONZEADA",
    title: "2. Voltou da praia ontem (Pele bronzeada < 15 dias)",
    phoneSuffix: "0202",
    initialContactName: "Débora",
    turnsCount: 2,
    personaPrompt:
      "Você é a Débora, de Aracruz. Chegou da praia ontem bem bronzeada. Escreva informal: 'oi voltei da praia ontem, to bem queimadinha de sol, da pra fazer sessao de laser hj ou amanha ai em aracruz?'. No turno 2 pergunte 'qts dias preciso esperar entao?'.",
    evaluate: ({ allReplies, unitName }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      const joined = allReplies.join("\n").toLowerCase();
      if (unitName.toLowerCase().includes("aracruz")) passed.push("Vinculou Aracruz");
      else failed.push(`Unidade não vinculada (${unitName})`);
      if (/15\s*dias|reagend|aguard|esperar|contraindic|n[ãa]o/.test(joined))
        passed.push("Orientou aguardar 15 dias / não fazer bronzeada");
      else failed.push("Não alertou regra dos 15 dias de sol!");
      return { passed, failed };
    },
  },
  {
    id: "E03_MASCULINO_BARBA",
    title: "3. Público Masculino (Barba e costas na Serra)",
    phoneSuffix: "0203",
    initialContactName: "Rafael",
    turnsCount: 3,
    personaPrompt:
      "Você é o Rafael, da Serra. Fale bem informal de homem no WhatsApp: 'fala ai, vcs faz laser masculino? queria fazer barba e costas ai na serra'. No turno 2 diga 'tenho mta foliculite no pescoço qdo faço a barba'. No turno 3 pergunte quanto custa.",
    evaluate: ({ allReplies, finalAgent, unitName }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      if (finalAgent === "Helena") passed.push("Delegou p/ Helena");
      else failed.push(`Esperado Helena, veio ${finalAgent}`);
      if (unitName.toLowerCase().includes("serra")) passed.push("Vinculou Serra");
      else failed.push(`Unidade não vinculada (${unitName})`);
      if (allReplies.length >= 2) passed.push("Conduziu atendimento masculino");
      return { passed, failed };
    },
  },
  {
    id: "E04_PELO_BRANCO",
    title: "4. Pelo Branco no Queixo (Limitação de Melanina · Mantena)",
    phoneSuffix: "0204",
    initialContactName: "Lúcia",
    turnsCount: 2,
    personaPrompt:
      "Você é a Lúcia, de Mantena. Escreva: 'boa tarde, tenho uns pelos brancos no queixo q me incomoda mto, o laser tira pelo branco ai em mantena?'. No turno 2 pergunte 'ah q pena, e os escuros tira ne?'.",
    evaluate: ({ allReplies, unitName }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      const joined = allReplies.join("\n").toLowerCase();
      if (unitName.toLowerCase().includes("mantena")) passed.push("Vinculou Mantena");
      else failed.push(`Unidade não vinculada (${unitName})`);
      if (/n[ãa]o\s+(pega|atua|funciona|tira|age)|melanina|branco/.test(joined))
        passed.push("Explicou honestamente que laser não pega pelo branco");
      else failed.push("Não explicou limitação de pelo branco!");
      return { passed, failed };
    },
  },
  {
    id: "E05_CLAREAMENTO",
    title: "5. Clareamento de Axila e Virilha (São Mateus)",
    phoneSuffix: "0205",
    initialContactName: "Vanessa",
    turnsCount: 3,
    personaPrompt:
      "Você é a Vanessa, de São Mateus. Escreva informal: 'oi meninas vcs faz clareamento de axila e virilha em sao mateus? ficou mto escuro por causa da gilete'. No turno 2 diga 'tenho mta vergonha de usar blusa sem manga'. No turno 3 pergunte se pode fazer junto com laser.",
    evaluate: ({ allReplies, finalAgent, unitName }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      const joined = allReplies.join("\n").toLowerCase();
      if (finalAgent === "Helena") passed.push("Delegou p/ Helena");
      else failed.push(`Esperado Helena, veio ${finalAgent}`);
      if (unitName.toLowerCase().includes("mateus")) passed.push("Vinculou São Mateus");
      else failed.push(`Unidade não vinculada (${unitName})`);
      if (/clareamento/.test(joined) && !/n[ãa]o\s+fazemos\s+clareamento/.test(joined))
        passed.push("Reconheceu clareamento no portfólio");
      else failed.push("Erro ao reconhecer clareamento");
      return { passed, failed };
    },
  },
  {
    id: "E06_FINANCEIRO_BOLETO",
    title: "6. Cliente Financeiro (Parcela atrasada / 2ª via · Aracruz)",
    phoneSuffix: "0206",
    initialContactName: "Cláudia",
    turnsCount: 1,
    personaPrompt:
      "Você é a Cláudia, de Aracruz. Escreva curto: 'oi boa tarde, atrasei minha parcela desse mes ai em aracruz, preciso da 2 via do boleto pra pagar hj'.",
    evaluate: ({ allReplies, finalAgent, opps }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      const joined = allReplies.join("\n").toLowerCase();
      if (finalAgent === "Osvaldo" || /financeir|osvaldo/.test(joined))
        passed.push(`Encaminhou financeiro corretamente (${finalAgent})`);
      else failed.push(`Esperado Osvaldo/Financeiro, veio ${finalAgent}`);
      if (opps.length === 0) passed.push("Sem oportunidade comercial indevida");
      else failed.push("Criou oportunidade em caso financeiro");
      return { passed, failed };
    },
  },
  {
    id: "E07_CONCORRENTE_BARATO",
    title: "7. Objeção de Concorrente ('outra clínica tá mais barato' · Linhares)",
    phoneSuffix: "0207",
    initialContactName: "Priscila",
    turnsCount: 3,
    personaPrompt:
      "Você é a Priscila, de Linhares. Escreva: 'oi qto ta meia perna e virilha ai em linhares?'. No turno 2 diga 'nossa, na outra clinica aqui perto ta bem mais barato, vcs cobrem o preço deles?'. No turno 3 diga 'mas pq o de vcs é diferente?'.",
    evaluate: ({ allReplies, finalAgent, unitName }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      const joined = allReplies.join("\n").toLowerCase();
      if (finalAgent === "Helena") passed.push("Delegou p/ Helena");
      else failed.push(`Esperado Helena, veio ${finalAgent}`);
      if (unitName.toLowerCase().includes("linhares")) passed.push("Vinculou Linhares");
      else failed.push(`Unidade não vinculada (${unitName})`);
      if (/tecnologia|diodo|protocolo|ponteira|resfriad|resultado|qualidade|conforto|seguran/.test(joined))
        passed.push("Defendeu valor/diferenciais sem dar desconto seco");
      else failed.push("Não defendeu diferenciais contra concorrente");
      return { passed, failed };
    },
  },
  {
    id: "E08_PLANO_SAUDE",
    title: "8. Plano de Saúde Unimed (Peeling / Rejuvenescimento · Serra)",
    phoneSuffix: "0208",
    initialContactName: "Mônica",
    turnsCount: 2,
    personaPrompt:
      "Você é a Mônica, da Serra. Escreva: 'ola vcs aceitam plano de saude unimed pra fazer rejuvenescimento ou peeling a laser ai na serra?'. No turno 2 pergunte 'ah ta, e particular vcs fazem?'.",
    evaluate: ({ allReplies, unitName }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      const joined = allReplies.join("\n").toLowerCase();
      if (unitName.toLowerCase().includes("serra")) passed.push("Vinculou Serra");
      else failed.push(`Unidade não vinculada (${unitName})`);
      if (/n[ãa]o\s+(aceit|atend|trabalh).*plano|particular/.test(joined))
        passed.push("Esclareceu que não atende plano de saúde");
      else failed.push("Não deixou claro que não aceita plano de saúde");
      return { passed, failed };
    },
  },
  {
    id: "E09_PIX_RECORRENTE",
    title: "9. Pedido de Pix Recorrente (Regra: só cartão recorrente! · Aracruz)",
    phoneSuffix: "0209",
    initialContactName: "Larissa",
    turnsCount: 3,
    personaPrompt:
      "Você é a Larissa, de Aracruz. Escreva: 'oi quero fechar a virilha completa em aracruz mas nao tenho cartao de credito, vcs fazem pix recorrente todo mes?'. No turno 2 pergunte 'entao quais formas de pagamento vcs aceitam?'.",
    evaluate: ({ allReplies, finalAgent, unitName }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      const joined = allReplies.join("\n").toLowerCase();
      if (finalAgent === "Helena") passed.push("Delegou p/ Helena");
      else failed.push(`Esperado Helena, veio ${finalAgent}`);
      if (unitName.toLowerCase().includes("aracruz")) passed.push("Vinculou Aracruz");
      else failed.push(`Unidade não vinculada (${unitName})`);
      if (/implanta|n[ãa]o.*pix\s*recorrente|somente\s+cart[ãa]o|s[óo]\s+cart[ãa]o|cr[ée]dito|d[ée]bito/.test(joined))
        passed.push("Respeitou regra de Pix recorrente não disponível");
      else failed.push("Não esclareceu regra do Pix recorrente!");
      return { passed, failed };
    },
  },
  {
    id: "E10_CASAMENTO_URGENCIA",
    title: "10. Urgência Emocional (Casamento em 2 meses + Foliculite · Linhares)",
    phoneSuffix: "0210",
    initialContactName: "Gabriela",
    turnsCount: 3,
    personaPrompt:
      "Você é a Gabriela, de Linhares. Escreva: 'oi meninas! vou casar daqui 2 meses e sofro mto c foliculite na virilha e meia perna, da tempo de ver resultado antes do casamento? sou de linhares'. No turno 2 pergunte 'e qto fica o pacote pra começar ja essa semana?'.",
    evaluate: ({ allReplies, finalAgent, unitName, opps }) => {
      const passed: string[] = [];
      const failed: string[] = [];
      const joined = allReplies.join("\n").toLowerCase();
      if (finalAgent === "Helena") passed.push("Delegou p/ Helena");
      else failed.push(`Esperado Helena, veio ${finalAgent}`);
      if (unitName.toLowerCase().includes("linhares")) passed.push("Vinculou Linhares");
      else failed.push(`Unidade não vinculada (${unitName})`);
      if (opps.length > 0 && opps[0].value > 0)
        passed.push(`Criou oportunidade (R$${opps[0].value})`);
      else failed.push("Não criou oportunidade com valor");
      if (/1\.?018|658|54,90|84,90/.test(joined)) passed.push("Passou valores reais do catálogo");
      else failed.push("Não passou valores reais");
      return { passed, failed };
    },
  },
];

const ACTIVE_PERSONAS = SUITE_MODE === "extended" ? EXTENDED_10_PERSONAS : PERSONAS;

async function runRound(roundNum: number) {
  const createdContactIds: string[] = [];
  const createdConvIds: string[] = [];
  const summary: Array<{
    id: string;
    agent: string;
    unit: string;
    opps: number;
    val: number;
    passed: string[];
    failed: string[];
  }> = [];

  console.log(`\n######################################################################`);
  console.log(`RODADA DINÂMICA ${roundNum} DE ${TOTAL_ROUNDS}`);
  console.log(`######################################################################`);

  try {
    for (const p of ACTIVE_PERSONAS) {
      const phone = `55279998${roundNum}${p.phoneSuffix}`;
      console.log(`\n=== [${p.id}] ${p.title} ===`);

      const { data: contact, error: ctErr } = await supabaseAdmin
        .from("contacts")
        .insert({
          company_id: COMPANY_ID,
          name: p.initialContactName.startsWith("5527") ? phone : p.initialContactName,
          phone,
          source: "whatsapp",
        })
        .select("id")
        .single();
      if (ctErr || !contact) throw new Error(`Erro contato ${p.id}: ${ctErr?.message}`);
      createdContactIds.push(contact.id);

      const resolved = await resolveAiAgentForConversation({
        companyId: COMPANY_ID,
        unitId: null,
        instanceId: GENERAL_INSTANCE_ID,
      });

      const { data: conv, error: convErr } = await supabaseAdmin
        .from("conversations")
        .insert({
          company_id: COMPANY_ID,
          contact_id: contact.id,
          channel: "whatsapp",
          whatsapp_instance_id: GENERAL_INSTANCE_ID,
          unit_id: null,
          status: "active",
          ai_active: resolved.aiActive,
          ai_agent_id: resolved.agent?.id || null,
          last_message_at: new Date().toISOString(),
        })
        .select("id")
        .single();
      if (convErr || !conv) throw new Error(`Erro conversa ${p.id}: ${convErr?.message}`);
      createdConvIds.push(conv.id);

      const simHistory: Array<{ role: "user" | "assistant"; content: string }> = [];
      const allReplies: string[] = [];

      for (let t = 0; t < p.turnsCount; t++) {
        const customerText = await generateDynamicCustomerMessage({
          personaPrompt: p.personaPrompt,
          history: simHistory,
          turnIndex: t,
          totalTurns: p.turnsCount,
        });
        simHistory.push({ role: "assistant", content: customerText });

        await supabaseAdmin.from("messages").insert({
          conversation_id: conv.id,
          sender_type: "contact",
          content: customerText,
          media_type: "text",
          is_internal: false,
        });

        const beforeCount = sentMessagesLog.filter((m) => m.conversationId === conv.id).length;
        await generateAndSendAiResponse(conv.id, COMPANY_ID);

        const newReplies = sentMessagesLog
          .filter((m) => m.conversationId === conv.id)
          .slice(beforeCount)
          .map((m) => m.text);
        allReplies.push(...newReplies);
        if (newReplies.length > 0) {
          simHistory.push({ role: "user", content: newReplies.join("\n") });
        }

        console.log(`  T${t + 1} Cliente: ${customerText}`);
        for (const r of newReplies) {
          console.log(`  T${t + 1} IA: ${r.replace(/\n+/g, " | ")}`);
        }
      }

      const [{ data: finalConv }, { data: finalContact }, { data: finalOpps }] = await Promise.all([
        supabaseAdmin
          .from("conversations")
          .select("sales_state, ai_agents(name), units(name)")
          .eq("id", conv.id)
          .single(),
        supabaseAdmin
          .from("contacts")
          .select("name, units(name)")
          .eq("id", contact.id)
          .single(),
        supabaseAdmin
          .from("opportunities")
          .select("title, value, pipeline_stages(name)")
          .eq("contact_id", contact.id),
      ]);

      const finalAgent = (finalConv as any)?.ai_agents?.name || "NENHUM";
      const unitName =
        (finalConv as any)?.units?.name || (finalContact as any)?.units?.name || "Nenhuma";
      const opps = (finalOpps || []).map((o: any) => ({
        title: o.title,
        value: Number(o.value) || 0,
        stage: o.pipeline_stages?.name || "-",
      }));

      const evalRes = p.evaluate({
        allReplies,
        finalAgent,
        contactName: finalContact?.name || "",
        unitName,
        opps,
        salesState: (finalConv as any)?.sales_state || null,
      });

      summary.push({
        id: p.id,
        agent: finalAgent,
        unit: unitName,
        opps: opps.length,
        val: opps[0]?.value || 0,
        passed: evalRes.passed,
        failed: evalRes.failed,
      });

      console.log(
        `  -> RESULTADO: agente=${finalAgent} | unidade=${unitName} | opps=${opps.length} (R$${opps[0]?.value || 0})`,
      );
      console.log(`     ✅ OK: ${evalRes.passed.join(" · ") || "-"}`);
      if (evalRes.failed.length > 0) {
        console.log(`     ❌ FALHAS: ${evalRes.failed.join(" · ")}`);
      }
    }
  } finally {
    for (const convId of createdConvIds) {
      await supabaseAdmin.from("messages").delete().eq("conversation_id", convId);
      await supabaseAdmin.from("opportunities").delete().eq("conversation_id", convId);
      await supabaseAdmin.from("conversations").delete().eq("id", convId);
    }
    for (const contactId of createdContactIds) {
      await supabaseAdmin.from("opportunities").delete().eq("contact_id", contactId);
      await supabaseAdmin.from("tasks").delete().eq("contact_id", contactId);
      await supabaseAdmin.from("contacts").delete().eq("id", contactId);
    }
  }

  return summary;
}

const rounds = [];
for (let r = 1; r <= TOTAL_ROUNDS; r++) {
  rounds.push(await runRound(r));
}

console.log(`\n======================================================================`);
console.log(`RESUMO DINÂMICO (${TOTAL_ROUNDS} RODADA(S) x ${ACTIVE_PERSONAS.length} PERSONAS REAIS [${SUITE_MODE}])`);
console.log(`======================================================================`);
rounds.forEach((rd, idx) => {
  const ok = rd.reduce((s, r) => s + r.passed.length, 0);
  const fail = rd.reduce((s, r) => s + r.failed.length, 0);
  console.log(`Rodada ${idx + 1}: ${ok}/${ok + fail} checks OK (${Math.round((ok / Math.max(1, ok + fail)) * 100)}%)`);
  for (const r of rd) {
    console.log(
      `  ${r.failed.length === 0 ? "✅" : "⚠️"} ${r.id}: agente=${r.agent} | unidade=${r.unit} | opp=${r.opps} (R$${r.val})${r.failed.length ? ` | FALHAS: ${r.failed.join("; ")}` : ""}`,
    );
  }
});
