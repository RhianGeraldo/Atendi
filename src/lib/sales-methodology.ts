/* eslint-disable @typescript-eslint/no-explicit-any */

export interface SalesStepChecklistItem {
  id: string;
  label: string;
  required?: boolean;
}

export interface SalesStepContextModules {
  inject_catalog: boolean;
  inject_strategy: boolean;
  inject_playbook: boolean;
}

export interface SalesFunnelStepConfig {
  id: string;
  title: string;
  description: string;
  sales_technique?: string;
  stage_prompt?: string;
  checklist?: SalesStepChecklistItem[];
  forbidden_actions?: string[];
  advance_criteria?: string;
  example_scripts?: string[];
  required_quick_messages?: string[];
  context_modules?: SalesStepContextModules;
}

export interface RequiredQuickMessageStatus {
  shortcut: string;
  name: string;
  content: string;
  sent: boolean;
  clientRepliedAfter: boolean;
}

export interface ConversationSalesState {
  current_step_id: string;
  completed_step_ids: string[];
  completed_checklist_ids: string[];
  fast_track?: boolean;
  updated_at?: string;
  updated_by?: "ai_agent" | "live_coach" | "manual";
}

export interface SalesStrategyConfig {
  campaign_active_name?: string;
  campaign_bonus_headline?: string;
  default_recurrent_installments?: number;
  allow_cross_sell_discount?: number;
  allow_downsell_automatically?: boolean;
  consultative_pitch_guidelines?: string;
  updated_at?: string;
}

export const DEFAULT_SALES_FUNNEL_STEPS: SalesFunnelStepConfig[] = [
  {
    id: "step_1",
    title: "Abordagem & Conexão",
    description: "Acolha o lead com energia, apresente-se e abra o diálogo de forma leve.",
    sales_technique: "Rapport + Espelhamento + Micro-compromisso",
    stage_prompt:
      "Seu único foco agora é criar conexão imediata e fazer o cliente responder. Reconheça o que ele escreveu (ou o anúncio/motivo do contato), apresente-se com simpatia e faça UMA pergunta simples e leve para abrir a conversa. Se o nome ainda for desconhecido, pergunte o nome primeiro.",
    checklist: [
      { id: "step_1_apresentacao", label: "Apresentar-se com nome e empresa", required: true },
      {
        id: "step_1_acolhimento",
        label: "Acolher o motivo/interesse inicial do cliente",
        required: true,
      },
      { id: "step_1_nome", label: "Saber o nome real do cliente", required: true },
    ],
    forbidden_actions: [
      "Jogar tabela de preços ou valores na 1ª mensagem sem o cliente pedir para fechar agora",
      "Fazer 2 ou mais perguntas na mesma mensagem",
      "Mandar textão institucional ou lista gigante de serviços",
    ],
    advance_criteria:
      "Avance para a Etapa 2 assim que o cliente responder, você souber o nome dele e o assunto inicial estiver acolhido.",
    example_scripts: [
      "Oi! Tudo bem? Aqui é [Nome] da [Empresa]. Que bom receber seu contato! Como posso te chamar?",
      "Olá, [Cliente]! Tudo ótimo? Aqui é [Nome] da [Empresa]. Vi que você chamou sobre [assunto] — me conta, já conhece nosso trabalho ou seria a primeira vez?",
    ],
    context_modules: {
      inject_catalog: false,
      inject_strategy: false,
      inject_playbook: false,
    },
  },
  {
    id: "step_2",
    title: "Descoberta & Qualificação",
    description:
      "Investigue a necessidade, dor, experiência anterior e unidade/preferência antes de ofertar.",
    sales_technique: "SPIN Selling (Situação → Problema → Implicação)",
    stage_prompt:
      "Agora você é um(a) consultor(a) curioso(a). Antes de falar de preços ou pacotes, faça perguntas abertas e curtas (UMA por mensagem) para descobrir exatamente: o que o cliente quer resolver, qual a maior dor/incômodo hoje, se já tentou antes e qual unidade/cidade prefere. Mostre que está ouvindo validando o que ele responder.",
    checklist: [
      {
        id: "step_2_interesse",
        label: "Identificar serviço/área exata de interesse",
        required: true,
      },
      { id: "step_2_dor", label: "Descobrir a dor, desejo ou motivação principal", required: true },
      { id: "step_2_historico", label: "Saber se já fez antes ou é primeira vez", required: false },
      {
        id: "step_2_unidade",
        label: "Confirmar cidade/unidade de preferência (se aplicável)",
        required: false,
      },
    ],
    forbidden_actions: [
      "Passar preço seco antes de entender a necessidade do cliente (se pedir preço cedo, acolha dizendo que já vai passar a melhor opção e faça 1 pergunta rápida de descoberta)",
      "Fazer interrogatório com 3 perguntas seguidas",
      "Falar mal de concorrentes",
    ],
    advance_criteria:
      "Avance para a Etapa 3 quando você souber claramente qual serviço/região o cliente busca e qual o principal objetivo ou incômodo dele.",
    example_scripts: [
      "Que legal, [Cliente]! Pra eu te indicar certinho a melhor opção, qual região/serviço você tem mais vontade de fazer primeiro?",
      "Entendi perfeitamente! E hoje o que mais te incomoda nisso que você quer resolver de vez?",
    ],
    context_modules: {
      inject_catalog: false,
      inject_strategy: false,
      inject_playbook: true,
    },
  },
  {
    id: "step_3",
    title: "Apresentação de Valor",
    description:
      "Conecte os diferenciais e benefícios do Playbook diretamente à dor que o cliente contou.",
    sales_technique: "Construção de Valor + Ancoragem Emocional (Value Stack)",
    stage_prompt:
      "Mostre por que a solução da empresa é perfeita para o que o cliente acabou de contar. Use os benefícios e diferenciais oficiais do Playbook conectados diretamente à dor dele (não fale características soltas — traduza em resultado). Termine validando se faz sentido para ele antes de abrir valores.",
    checklist: [
      {
        id: "step_3_conexao_dor",
        label: "Conectar a solução diretamente à dor/desejo citado",
        required: true,
      },
      {
        id: "step_3_diferenciais",
        label: "Apresentar 1 ou 2 diferenciais oficiais do Playbook",
        required: true,
      },
      {
        id: "step_3_validacao",
        label: "Validar interesse com pergunta de micro-compromisso",
        required: true,
      },
    ],
    forbidden_actions: [
      "Enviar palestra técnica longa (máximo 2 a 3 linhas curtas)",
      "Falar apenas de preço sem antes gerar desejo pelo resultado",
      "Inventar benefícios ou garantias fora do Playbook",
    ],
    advance_criteria:
      "Avance para a Etapa 4 assim que o cliente demonstrar que gostou/entendeu a solução ou perguntar como funciona o investimento/pacotes.",
    example_scripts: [
      "Pra isso que você me contou, o [Serviço] é perfeito porque [benefício ligado à dor], com [diferencial oficial]. Faz sentido pra você conhecer as condições especiais que estamos liberando hoje?",
    ],
    context_modules: {
      inject_catalog: false,
      inject_strategy: false,
      inject_playbook: true,
    },
  },
  {
    id: "step_4",
    title: "Proposta & Objeções",
    description:
      "Ancore o valor, apresente o pacote ideal com clareza e contorne objeções pelo Método AIP.",
    sales_technique: "Ancoragem de Preço + Método AIP (Acolher → Isolar → Pivotar)",
    stage_prompt:
      "Apresente a melhor opção do Catálogo Oficial destacando primeiro o valor/benefício + bônus/campanha ativa e depois a parcela acessível (ou valor à vista). Se surgir objeção ('tá caro', 'vou pensar', 'falar com marido/sócio'), aplique rigorosamente o Método AIP: 1) Acolha sem confrontar, 2) Isole a real dúvida, 3) Pivote para valor, parcelamento facilitado ou downsell do Catálogo — NUNCA dê desconto seco.",
    checklist: [
      {
        id: "step_4_ancoragem",
        label: "Apresentar valor/benefícios + bônus antes da parcela",
        required: true,
      },
      {
        id: "step_4_oferta",
        label: "Apresentar opção oficial do Catálogo com clareza",
        required: true,
      },
      {
        id: "step_4_objecoes",
        label: "Contornar objeções com Método AIP (se houver)",
        required: false,
      },
    ],
    forbidden_actions: [
      "Dar desconto seco sem contrapartida ou fora da política oficial",
      "Inventar valores ou condições que não estão no Catálogo",
      "Deixar a proposta sem uma pergunta de condução no final",
    ],
    advance_criteria:
      "Avance para a Etapa 5 quando o cliente aprovar a opção, demonstrar sinal de compra (Pix, cartão, agendamento, disponibilidade) ou aceitar seguir.",
    example_scripts: [
      "Pra você garantir o resultado completo, temos o [Pacote] que inclui [benefício/bônus] e fica super leve em [parcela] (ou [à vista] no Pix). O que você acha dessa condição?",
      "Super te entendo, [Cliente]! Só pra eu te ajudar melhor: o que pesou mais hoje foi o valor da parcela ou alguma dúvida sobre o resultado?",
    ],
    context_modules: {
      inject_catalog: true,
      inject_strategy: true,
      inject_playbook: true,
    },
  },
  {
    id: "step_5",
    title: "Fechamento da Venda",
    description:
      "Conduza para decisão final com fechamento alternativo (A ou B), pagamento ou agendamento.",
    sales_technique: "Fechamento Alternativo (A ou B) + Urgência Real",
    stage_prompt:
      "Hora de fechar com segurança e naturalidade! Não volte a explicar o que já foi aprovado. Conduza para a ação imediata oferecendo duas opções claras (Fechamento Alternativo A ou B: ex: Pix ou cartão; manhã ou tarde), reforce o bônus/condição vigente se houver e envie as instruções/link oficiais para confirmar.",
    checklist: [
      {
        id: "step_5_alternativo",
        label: "Fazer pergunta de fechamento alternativo (A ou B)",
        required: true,
      },
      {
        id: "step_5_pagamento_agenda",
        label: "Definir forma de pagamento ou horário/data",
        required: true,
      },
      {
        id: "step_5_confirmacao",
        label: "Confirmar próximos passos / link / reserva",
        required: true,
      },
    ],
    forbidden_actions: [
      "Ficar inseguro ou perguntar 'então vai querer?' (pergunta fechada de sim/não)",
      "Voltar a despejar informações técnicas depois que o cliente já decidiu comprar",
      "Deixar o cliente sem próximo passo claro",
    ],
    advance_criteria:
      "Venda concluída quando o pagamento, link confirmado ou agendamento/pedido estiver fechado.",
    example_scripts: [
      "Perfeito, [Cliente]! Pra gente já garantir sua vaga com [bônus/condição], fica melhor pra você fechar no Pix ou parcelado no cartão?",
    ],
    context_modules: {
      inject_catalog: true,
      inject_strategy: true,
      inject_playbook: true,
    },
  },
];

/**
 * Normaliza as etapas salvas em ai_settings.sales_coach_funnel_steps garantindo
 * 100% de retrocompatibilidade com empresas que só tinham title + description.
 */
export function normalizeSalesFunnelSteps(rawSteps: any): SalesFunnelStepConfig[] {
  if (!Array.isArray(rawSteps) || rawSteps.length < 2) {
    return DEFAULT_SALES_FUNNEL_STEPS;
  }

  const valid = rawSteps
    .filter((s: any) => s && typeof s.title === "string" && s.title.trim().length > 0)
    .map((s: any, idx: number): SalesFunnelStepConfig => {
      const id = typeof s.id === "string" && s.id.trim() ? s.id.trim() : `step_${idx + 1}`;
      const titleClean = s.title.trim();
      const descClean = typeof s.description === "string" ? s.description.trim() : "";

      // Só herda defaults completos se a etapa for realmente equivalente ao padrão de fábrica
      // (evita colar checklist de "Fechamento" em uma etapa customizada de "Objeções" quando a empresa tem 6+ etapas!)
      const titleNorm = titleClean
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
      const matchingDefault = DEFAULT_SALES_FUNNEL_STEPS.find((d) => {
        const dNorm = d.title
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase();
        return d.id === id && (titleNorm === dNorm || !descClean);
      });

      const hasCustomChecklist = Array.isArray(s.checklist);
      const checklist: SalesStepChecklistItem[] = hasCustomChecklist
        ? s.checklist
            .filter((item: any) => item && typeof item.label === "string" && item.label.trim())
            .map((item: any, cIdx: number) => ({
              id:
                typeof item.id === "string" && item.id.trim()
                  ? item.id.trim()
                  : `${id}_item_${cIdx + 1}`,
              label: item.label.trim(),
              required: item.required !== false,
            }))
        : matchingDefault?.checklist || [];

      const forbidden_actions: string[] = Array.isArray(s.forbidden_actions)
        ? s.forbidden_actions.map((x: any) => String(x || "").trim()).filter(Boolean)
        : matchingDefault?.forbidden_actions || [];

      const example_scripts: string[] = Array.isArray(s.example_scripts)
        ? s.example_scripts.map((x: any) => String(x || "").trim()).filter(Boolean)
        : matchingDefault?.example_scripts || [];

      const required_quick_messages: string[] = Array.isArray(s.required_quick_messages)
        ? Array.from(
            new Set(
              s.required_quick_messages
                .map((x: any) => String(x || "").trim())
                .filter(Boolean)
                .map((sc: string) => (sc.startsWith("/") ? sc : `/${sc}`)),
            ),
          )
        : matchingDefault?.required_quick_messages || [];

      // Infere módulos de contexto pelo título ou posição no funil
      const isCommercialTitle =
        /proposta|ancoragem|pre[çc]o|oferta|obje|fechamento|pagamento|agenda/i.test(titleNorm);
      const isLateStage = idx >= Math.max(2, rawSteps.length - 2) || isCommercialTitle;
      const isFirstStage = idx === 0;
      const defaultModules: SalesStepContextModules = matchingDefault?.context_modules || {
        inject_catalog: isLateStage,
        inject_strategy: isLateStage,
        inject_playbook: !isFirstStage,
      };

      const context_modules: SalesStepContextModules =
        s.context_modules && typeof s.context_modules === "object"
          ? {
              inject_catalog: Boolean(s.context_modules.inject_catalog),
              inject_strategy: Boolean(s.context_modules.inject_strategy),
              inject_playbook: s.context_modules.inject_playbook !== false,
            }
          : defaultModules;

      return {
        id,
        title: titleClean,
        description: descClean,
        sales_technique:
          typeof s.sales_technique === "string" && s.sales_technique.trim()
            ? s.sales_technique.trim()
            : matchingDefault?.sales_technique || "",
        stage_prompt:
          typeof s.stage_prompt === "string" && s.stage_prompt.trim()
            ? s.stage_prompt.trim()
            : descClean || matchingDefault?.stage_prompt || "",
        checklist,
        forbidden_actions,
        advance_criteria:
          typeof s.advance_criteria === "string" && s.advance_criteria.trim()
            ? s.advance_criteria.trim()
            : matchingDefault?.advance_criteria || "",
        example_scripts,
        required_quick_messages,
        context_modules,
      };
    });

  return valid.length >= 2 ? valid : DEFAULT_SALES_FUNNEL_STEPS;
}

/**
 * Resolve o estado atual da conversa com segurança mesmo se a empresa editou/removeu etapas.
 */
export function resolveCurrentSalesState(
  rawState: any,
  steps: SalesFunnelStepConfig[],
): ConversationSalesState {
  const firstStepId = steps[0]?.id || "step_1";
  const validStepIds = new Set(steps.map((s) => s.id));

  if (!rawState || typeof rawState !== "object") {
    return {
      current_step_id: firstStepId,
      completed_step_ids: [],
      completed_checklist_ids: [],
      fast_track: false,
    };
  }

  const currentId =
    typeof rawState.current_step_id === "string" && validStepIds.has(rawState.current_step_id)
      ? rawState.current_step_id
      : firstStepId;

  const completedStepIds = Array.isArray(rawState.completed_step_ids)
    ? rawState.completed_step_ids.filter(
        (id: any) => typeof id === "string" && validStepIds.has(id),
      )
    : [];

  const completedChecklistIds = Array.isArray(rawState.completed_checklist_ids)
    ? Array.from(
        new Set(
          rawState.completed_checklist_ids.filter(
            (id: any): id is string => typeof id === "string" && id.trim().length > 0,
          ),
        ),
      )
    : [];

  return {
    current_step_id: currentId,
    completed_step_ids: completedStepIds,
    completed_checklist_ids: completedChecklistIds,
    fast_track: Boolean(rawState.fast_track),
    updated_at: typeof rawState.updated_at === "string" ? rawState.updated_at : undefined,
    updated_by: rawState.updated_by,
  };
}

/**
 * Detecta intenção clara de compra/fechamento imediato (Lead Quente / Fast-Track).
 */
export function detectFastTrackBuyingIntent(text: string): boolean {
  if (!text) return false;
  return /(quero\s+(fechar|comprar|contratar|pagar|agendar\s+hoje)|manda\s+o\s+(pix|link)|como\s+fa[çc]o\s+pra\s+(fechar|pagar|comprar)|pode\s+mandar\s+o\s+(pix|link)|j[áa]\s+quero\s+fechar|aceita\s+(pix|cart[ãa]o|parcelamento))/i.test(
    text,
  );
}

/**
 * Formata a estratégia comercial (sales_strategy) de forma compacta e legível para LLMs
 * (muito menor e mais clara do que JSON.stringify).
 */
export function formatSalesStrategyCompact(
  strategy: SalesStrategyConfig | null | undefined,
): string {
  if (!strategy || typeof strategy !== "object") return "";

  const lines: string[] = [];
  if (strategy.campaign_active_name?.trim()) {
    lines.push(`- Campanha Ativa: ${strategy.campaign_active_name.trim()}`);
  }
  if (strategy.campaign_bonus_headline?.trim()) {
    lines.push(`- Bônus/Brinde de Fechamento: ${strategy.campaign_bonus_headline.trim()}`);
  }
  if (strategy.default_recurrent_installments) {
    lines.push(`- Parcelamento Padrão: até ${strategy.default_recurrent_installments}x`);
  }
  if (typeof strategy.allow_cross_sell_discount === "number") {
    lines.push(`- Desconto Cross-Sell Permitido: até ${strategy.allow_cross_sell_discount}%`);
  }
  if (typeof strategy.allow_downsell_automatically === "boolean") {
    lines.push(
      `- Downsell Automático: ${strategy.allow_downsell_automatically ? "Permitido se houver objeção de orçamento" : "Não oferecer downsell sem aprovação"}`,
    );
  }
  if (strategy.consultative_pitch_guidelines?.trim()) {
    const pitch = strategy.consultative_pitch_guidelines.trim();
    lines.push(
      `- Diretrizes de Pitch: ${pitch.length > 420 ? `${pitch.slice(0, 420)}...` : pitch}`,
    );
  }

  return lines.join("\n");
}

export interface DynamicStagePromptResult {
  promptSection: string;
  activeStep: SalesFunnelStepConfig;
  nextStep: SalesFunnelStepConfig | null;
  activeStepIdx: number;
  shouldInjectCatalog: boolean;
  shouldInjectStrategy: boolean;
  shouldInjectPlaybook: boolean;
}

/**
 * Compila o Prompt Dinâmico da Etapa Atual (State-Machine Prompting).
 * Envia APENAS o mapa ultra-curto do funil + as instruções completas da ETAPA ATUAL,
 * economizando tokens e maximizando obediência às técnicas de vendas.
 *
 * Usado pela MESMA fonte da verdade tanto pelos Agentes de IA de Vendas ("autonomous_agent")
 * quanto pelo Live Sales Coach ("live_coach").
 */
export function buildDynamicStagePrompt(params: {
  mode: "autonomous_agent" | "live_coach";
  steps: SalesFunnelStepConfig[];
  state: ConversationSalesState;
  fastTrackDetected?: boolean;
  sellerName?: string;
  requiredQuickMessages?: RequiredQuickMessageStatus[];
  clientNameStatus?: "missing" | "unverified_profile" | "confirmed";
  clientProfileName?: string;
}): DynamicStagePromptResult {
  const {
    mode,
    steps,
    state,
    fastTrackDetected = false,
    sellerName = "Vendedora",
    requiredQuickMessages = [],
    clientNameStatus,
    clientProfileName,
  } = params;

  const currentIdxRaw = steps.findIndex((s) => s.id === state.current_step_id);
  const activeStepIdx = currentIdxRaw >= 0 ? currentIdxRaw : 0;
  const activeStep = steps[activeStepIdx] || DEFAULT_SALES_FUNNEL_STEPS[0];
  const nextStep = activeStepIdx + 1 < steps.length ? steps[activeStepIdx + 1] : null;

  const completedStepsSet = new Set(state.completed_step_ids || []);
  const completedChecklistSet = new Set(state.completed_checklist_ids || []);

  // 1. Mapa ultra-curto (1 linha por etapa)
  const mapLines = steps.map((s, idx) => {
    const marker =
      idx === activeStepIdx
        ? "👉 ATUAL"
        : completedStepsSet.has(s.id) || idx < activeStepIdx
          ? "✅"
          : "⬜";
    return `${idx + 1}. [${marker}] ${s.title} (id: ${s.id})`;
  });

  // 2. Micro-passos da etapa atual
  const baseChecklist = activeStep.checklist || [];
  const hasNameChecklistItem = baseChecklist.some((item) =>
    /nome/i.test(item.label || "") || /nome/i.test(item.id || ""),
  );
  const needsNameGate =
    mode === "autonomous_agent" &&
    (clientNameStatus === "missing" || clientNameStatus === "unverified_profile");

  // Garante que na Etapa 1 o passo de saber o nome real apareça como #1 obrigatório mesmo quando a empresa customizou a etapa sem checklist
  const checklist: SalesStepChecklistItem[] =
    mode === "autonomous_agent" &&
    activeStepIdx === 0 &&
    clientNameStatus === "missing" &&
    !hasNameChecklistItem
      ? [
          {
            id: `${activeStep.id}_nome_real`,
            label: "Perguntar o nome real do cliente e salvar com atualizar_nome_cliente",
            required: true,
          },
          ...baseChecklist,
        ]
      : baseChecklist;

  const checklistLines = checklist.map((item, i) => {
    const done = completedChecklistSet.has(item.id);
    const reqTag = item.required !== false ? " [OBRIGATÓRIO]" : " [opcional]";
    return `  ${i + 1}. [${done ? "✅ FEITO" : "⬜ PENDENTE"}] ${item.label} (id: ${item.id})${reqTag}`;
  });

  const nextPendingItem = checklist.find((item) => !completedChecklistSet.has(item.id));

  // 3. Proibições
  const forbiddenLines = (activeStep.forbidden_actions || []).map((f) => `  - ❌ ${f}`);

  // 4. Scripts de exemplo
  const scriptLines = (activeStep.example_scripts || []).slice(0, 2).map((sc) => `  - "${sc}"`);

  // 5. Decisão de módulos de contexto desta etapa (ou liberados por Fast-Track)
  const isFastTrack = Boolean(fastTrackDetected || state.fast_track);
  const modules = activeStep.context_modules || {
    inject_catalog: activeStepIdx >= Math.max(2, steps.length - 2),
    inject_strategy: activeStepIdx >= Math.max(2, steps.length - 2),
    inject_playbook: activeStepIdx > 0,
  };

  const shouldInjectCatalog = Boolean(modules.inject_catalog || isFastTrack);
  const shouldInjectStrategy = Boolean(modules.inject_strategy || isFastTrack);
  const shouldInjectPlaybook = Boolean(modules.inject_playbook || isFastTrack);

  const namePriorityBlock =
    mode === "autonomous_agent" && clientNameStatus === "missing"
      ? `🚨 PRIORIDADE MÁXIMA #1 (OBRIGATÓRIA ANTES DE QUALQUER OUTRA PERGUNTA DA ETAPA):
- O nome real do cliente ainda NÃO foi coletado no cadastro.
- Sua resposta AGORA deve acolher brevemente o motivo do contato e PERGUNTAR OBRIGATORIAMENTE o nome real do cliente (ex: "Olá! Que alegria receber seu contato ✨ Como posso te chamar?").
- PROIBIDO pular direto para perguntas de diagnóstico (ex: se já fez laser/cera, qual a dor) ou avançar para a Etapa 2 sem antes perguntar o nome!
- Assim que o cliente responder o nome, acione IMEDIATAMENTE a ferramenta nativa 'atualizar_nome_cliente' e só então siga para a próxima pergunta da etapa.`
      : mode === "autonomous_agent" &&
          clientNameStatus === "unverified_profile" &&
          clientProfileName
        ? `🔎 VERIFICAÇÃO OBRIGATÓRIA DE NOME (#1 ANTES DE AVANÇAR A ETAPA):
- O cadastro atual tem "${clientProfileName}" (vindo do perfil do WhatsApp).
- Se "${clientProfileName}" NÃO for claramente um nome próprio real de pessoa (ex: apelido, objeto, frase, brincadeira como "Massinha de modelar", nome de empresa/loja ou abreviação), NUNCA chame o cliente por esse apelido: trate como nome ausente, pergunte o nome real AGORA como sua ÚNICA pergunta antes de diagnóstico/laser e salve via 'atualizar_nome_cliente' assim que responder.
- Só pule a pergunta do nome e siga direto para a próxima pergunta da etapa se "${clientProfileName}" for claramente um nome próprio humano real.`
        : "";

  const blocks: string[] = [
    `<processo_de_vendas_ativo>`,
    `MAPA DO FUNIL (${activeStepIdx + 1}/${steps.length}):`,
    mapLines.join("\n"),
    ``,
    `>>> VOCÊ ESTÁ NA ETAPA ${activeStepIdx + 1}: "${activeStep.title}" (id: ${activeStep.id}) <<<`,
    namePriorityBlock,
    activeStep.sales_technique
      ? `TÉCNICA DE VENDAS DESTA ETAPA: ${activeStep.sales_technique}`
      : "",
    activeStep.stage_prompt
      ? `INSTRUÇÃO PRINCIPAL DESTA ETAPA:\n${activeStep.stage_prompt}`
      : activeStep.description
        ? `OBJETIVO DESTA ETAPA: ${activeStep.description}`
        : "",
    checklistLines.length > 0
      ? `PASSO A PASSO DESTA ETAPA (siga na ordem — foque no próximo item PENDENTE):\n${checklistLines.join("\n")}${
          nextPendingItem ? `\n→ FOCO IMEDIATO AGORA: concluir "${nextPendingItem.label}".` : ""
        }`
      : "",
    forbiddenLines.length > 0
      ? `PROIBIDO NESTA ETAPA (NUNCA FAÇA ISSO):\n${forbiddenLines.join("\n")}`
      : "",
    activeStep.advance_criteria
      ? `CRITÉRIO PARA AVANÇAR PARA A PRÓXIMA ETAPA${nextStep ? ` ("${nextStep.title}")` : ""}:\n${activeStep.advance_criteria}`
      : "",
    scriptLines.length > 0 ? `EXEMPLOS DE FALA NO TOM DA EMPRESA:\n${scriptLines.join("\n")}` : "",
    nextStep
      ? `PRÓXIMA ETAPA APÓS CONCLUIR ESTA: ${activeStepIdx + 2}. ${nextStep.title} — ${nextStep.description}`
      : "",
  ].filter(Boolean);

  blocks.push(
    `GATILHOS DE PERSUASÃO & ALTA CONVERSÃO (aplique com naturalidade na fala):`,
    `- RESULTADO EMOCIONAL > TÉCNICA: traduza benefícios em liberdade, conforto, autoestima e alívio da dor do cliente (evite jargão frio ou textão enciclopédico).`,
    `- PERSONALIZAÇÃO REAL: cite naturalmente o nome do cliente, a cidade/unidade, a região/pacote escolhido e os brindes/condições já mencionados.`,
    `- AUTORIDADE & QUEBRA DE MEDO: para 1ª vez, transmita segurança/conforto usando diferenciais reais do Playbook e prova social ética ("a maioria das clientes que vem pela primeira vez..."), sem inventar números.`,
    `- AVERSÃO À PERDA + POSSE (FECHAMENTO ASSUNTIVO): quando houver interesse/horário/preço, reforce o ganho/brinde real e feche com 2 opções concretas + posse ("Fica melhor manhã ou tarde pra eu já deixar seu horário reservado?"). Nunca ofereça teste/cortesia para quem já quer comprar!`,
  );

  if (mode === "autonomous_agent") {
    blocks.push(
      `REGRAS DE TRANSIÇÃO DE ETAPA (IA DE VENDAS):`,
      `- Conduza o cliente passo a passo pelos itens PENDENTES desta etapa, UMA pergunta curta por mensagem.`,
      needsNameGate
        ? `- BLOQUEIO DE NOME NA ETAPA 1: Não avance para a Etapa 2 enquanto o nome real do cliente não tiver sido confirmado/salvo com 'atualizar_nome_cliente' (exceto em Fast-Track explícito de fechamento imediato).`
        : ``,
      `- Assim que você cumprir os itens obrigatórios desta etapa ou o cliente responder o critério de avanço, ACIONE a ferramenta nativa 'avancar_etapa_vendas' informando os IDs de checklist concluídos e o 'proxima_etapa_id'.`,
      `- FAST-TRACK (LEAD QUENTE): Se o cliente pedir explicitamente para comprar, pagar no Pix/cartão ou fechar um pacote específico AGORA, NÃO trave na burocracia — acione 'avancar_etapa_vendas' com fast_track=true pulando para a etapa de Proposta/Fechamento e conduza direto para a venda.`,
    );
  } else {
    blocks.push(
      `REGRAS DE ORIENTAÇÃO AO VIVO PARA ${sellerName.toUpperCase()}:`,
      `- Guie ${sellerName} como um passo a passo mastigado focado no próximo micro-passo PENDENTE da Etapa ${activeStepIdx + 1}.`,
      `- Se ${sellerName} violou alguma regra de "PROIBIDO NESTA ETAPA", gere um alerta construtivo em "live_corrections".`,
      `- Preencha "current_stage_checklist" indicando o status real (done: true/false) de cada micro-passo desta etapa com base nas mensagens.`,
      `- Só marque esta etapa como "completed" em "funnel_steps" se o critério de avanço foi realmente cumprido nas mensagens (ou se o cliente entrou em FAST-TRACK pedindo para fechar agora).`,
    );
  }

  if (requiredQuickMessages.length > 0) {
    const qmLines = requiredQuickMessages.map((qm, idx) => {
      const statusLabel = qm.sent
        ? qm.clientRepliedAfter
          ? "✅ ENVIADA E RESPONDIDA"
          : "⏳ ENVIADA (aguardando resposta do cliente)"
        : "⬜ PENDENTE (OBRIGATÓRIO ENVIAR)";
      return `  ${idx + 1}. [${statusLabel}] ${qm.shortcut} (${qm.name})`;
    });
    const nextPendingQm = requiredQuickMessages.find((qm) => !qm.sent);
    const waitingReplyQm = requiredQuickMessages.find((qm) => qm.sent && !qm.clientRepliedAfter);
    blocks.push(
      `MENSAGENS RÁPIDAS OBRIGATÓRIAS NO FECHAMENTO (SIGA NA ORDEM EXATA — NUNCA PULE NEM NO FAST-TRACK):`,
      qmLines.join("\n"),
      nextPendingQm
        ? `→ PRÓXIMA MENSAGEM RÁPIDA OBRIGATÓRIA PENDENTE: ${nextPendingQm.shortcut} (${nextPendingQm.name}).${
            waitingReplyQm
              ? ` Antes de enviar ${nextPendingQm.shortcut}, aguarde o cliente responder "${waitingReplyQm.shortcut}" (${waitingReplyQm.name}).`
              : ` Quando o cliente aceitar/demonstrar intenção de fechar, indique enviar ${nextPendingQm.shortcut} preenchendo "suggested_quick_message_shortcut": "${nextPendingQm.shortcut}" com o texto oficial integral.`
          }`
        : `→ Todas as mensagens rápidas obrigatórias já foram enviadas nesta conversa.`,
    );
  }

  if (isFastTrack) {
    blocks.push(
      requiredQuickMessages.some((qm) => !qm.sent)
        ? `⚡ MODO FAST-TRACK DETECTADO: O cliente deu sinal forte de compra/fechamento agora! Conduza direto para o fechamento, MAS NUNCA pule as MENSAGENS RÁPIDAS OBRIGATÓRIAS listadas acima.`
        : `⚡ MODO FAST-TRACK DETECTADO: O cliente deu sinal forte de compra/fechamento agora! Não trave com perguntas burocráticas — acolha, peça o nome de forma leve (se faltar) e conduza diretamente para a proposta/fechamento.`,
    );
  }

  blocks.push(`</processo_de_vendas_ativo>`);

  return {
    promptSection: blocks.join("\n"),
    activeStep,
    nextStep,
    activeStepIdx,
    shouldInjectCatalog,
    shouldInjectStrategy,
    shouldInjectPlaybook,
  };
}
