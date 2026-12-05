/* eslint-disable @typescript-eslint/no-explicit-any */
import type { CopilotContext } from "./types";
import {
  DIRECT_COPILOT_TOOL_NAMES,
  buildCopilotCapabilityMap,
  executeCopilotAction,
  getAuthorizedCopilotActions,
  searchAuthorizedCopilotTools,
} from "./registry";
import { getCompanyKnowledgeSummaryForCoach } from "@/lib/server/ai-context-builder";

export interface CopilotEngineInput {
  company: {
    id: string;
    name: string;
    ai_settings: any;
  };
  context: CopilotContext;
  messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
  currentRoute?: string;
  screenContext?: Record<string, any>;
}

export interface CopilotEngineOutput {
  reply: string;
  executedActions: Array<{
    tool: string;
    label?: string;
    args: any;
    success: boolean;
    resultSummary: string;
  }>;
}

export async function runCopilotEngine({
  company,
  context,
  messages,
  currentRoute,
  screenContext,
}: CopilotEngineInput): Promise<CopilotEngineOutput> {
  const aiSettings = company.ai_settings || {};

  // 1. Resolver Provedor e Chave de API
  let provider = aiSettings.engines?.chatbot || aiSettings.engines?.text || "openai";

  if (!provider || provider === "none") {
    if (aiSettings.keys?.openai) provider = "openai";
    else if (aiSettings.keys?.groq) provider = "groq";
    else if (aiSettings.keys?.openrouter) provider = "openrouter";
    else provider = "openai";
  }

  let apiKey = aiSettings.keys?.[provider];
  if (!apiKey) {
    if (provider === "openai" && process.env.OPENAI_API_KEY) {
      apiKey = process.env.OPENAI_API_KEY;
    } else if (provider === "groq" && process.env.GROQ_API_KEY) {
      apiKey = process.env.GROQ_API_KEY;
    }
  }

  // Se nenhuma chave estiver configurada, responde amigavelmente sem estourar erro
  if (!apiKey) {
    return {
      reply: `⚠️ **Configuração de IA necessária**\n\nNenhuma chave de API de inteligência artificial foi configurada para a empresa **${company.name}**.\n\nPara ativar o Copilot:\n1. Acesse o menu **Configurações**.\n2. Na aba **Agentes IA**, cadastre sua chave da **OpenAI**, **Groq** ou **OpenRouter**.\n3. Salve as alterações e volte a conversar com o Copilot.`,
      executedActions: [],
    };
  }

  let baseUrl = "https://api.openai.com/v1/chat/completions";
  let modelName = aiSettings.active_chatbot_model || "gpt-4o-mini";

  if (provider === "groq") {
    baseUrl = "https://api.groq.com/openai/v1/chat/completions";
    modelName = "llama-3.3-70b-versatile";
  } else if (provider === "openrouter") {
    baseUrl = "https://openrouter.ai/api/v1/chat/completions";
    modelName = aiSettings.active_chatbot_model || "openai/gpt-4o-mini";
  }

  // 2. Obter ações autorizadas + mapa compacto de capacidades (Progressive Tool Discovery: sempre 6 tools fixas!)
  const authorizedActions = getAuthorizedCopilotActions(context);
  const directActions = authorizedActions.filter((a) => DIRECT_COPILOT_TOOL_NAMES.has(a.name));
  const capabilityMap = buildCopilotCapabilityMap(authorizedActions);

  const isAdmin = context.userRole === "admin_company" || context.userRole === "super_admin";
  const isManager = context.userRole === "manager";

  // 2.5 Carregar Base Única de Conhecimento da Empresa + Campanhas Vigentes (mesma base das IAs e Sales Coach)
  const companyKnowledgeSummary = await getCompanyKnowledgeSummaryForCoach(company.id);

  // 3. Montar System Prompt enxuto e focado (sem duplicar schemas das tools no texto)
  const now = new Date();
  const dataExtenso = now.toLocaleDateString("pt-BR", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "America/Sao_Paulo",
  });
  const horaExtenso = now.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Sao_Paulo",
  });
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const amanhaIso = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(tomorrow);

  const systemPrompt = `Você é o Atendi Copilot, o assistente oficial inteligente integrado na plataforma AtendiAI.
Você auxilia colaboradores e gestores sobre a empresa, sobre como usar as funções do sistema Atendi e executa ações nativas via ferramentas (tools).

[DATA E HORA ATUAL DO SISTEMA]
- Data de Hoje: ${dataExtenso}
- Hora Atual: ${horaExtenso} (Horário de Brasília)
- Ano Corrente: ${now.getFullYear()}
- Data de Amanhã: ${amanhaIso}
- DIRETRIZ TEMPORAL MANDATÓRIA: Para termos como "hoje", "amanhã", dias da semana ou prazos, calcule a data estritamente com base na Data Atual fornecida acima (${dataExtenso}). NUNCA utilize anos antigos como 2023 ou 2024.

[USUÁRIO ATUAL]
- Nome: ${context.userName || "Colaborador"}
- Papel: ${context.userRole.toUpperCase()} (${isAdmin ? "Administrador da Empresa" : isManager ? "Gerente" : "Atendente Operacional"})
- Empresa: ${context.companyName}
- Unidade: ${context.unitName || "Visão Matriz (Todas as Unidades)"}
- Menus Permitidos: ${context.allowedMenus.join(", ")}
${currentRoute ? `- Tela Atual no Sistema: ${currentRoute}` : ""}
${screenContext ? `- Contexto da Tela: ${JSON.stringify(screenContext)}` : ""}
[CAPACIDADES DISPONÍVEIS PARA ESTE USUÁRIO]
Ferramentas diretas (chame imediatamente quando precisar):
- consultar_base_empresa, buscar_servicos_catalogo, consultar_playbook, consultar_ajuda_sistema, consultar_conversa

Categorias operacionais sob demanda (chame 'buscar_ferramentas' para obter o nome e parâmetros exatos, e depois 'executar_ferramenta'):
${capabilityMap || "- Nenhuma ação operacional adicional liberada para este perfil."}
${
  companyKnowledgeSummary
    ? `\n[BASE OFICIAL ÚNICA DA EMPRESA & CAMPANHAS VIGENTES]\nUse SEMPRE estas informações oficiais quando o usuário perguntar sobre a empresa, serviços atendidos/não atendidos, formas de pagamento, ética, links oficiais ou campanhas ativas hoje:\n${companyKnowledgeSummary}\n`
    : ""
}
[DIRETRIZES DE ATUAÇÃO]
1. CONHECIMENTO DA EMPRESA: Responda dúvidas sobre regras da empresa, formas de pagamento, campanhas vigentes ou serviços usando a [BASE OFICIAL ÚNICA DA EMPRESA & CAMPANHAS VIGENTES]. Para detalhes completos de campanhas/skills, valores de pacotes ou procedimentos clínicos, acione 'consultar_base_empresa', 'buscar_servicos_catalogo' ou 'consultar_playbook'.
2. AJUDA SOBRE O SISTEMA ATENDI: Quando o usuário perguntar "onde fica", "como faço" ou "como funciona" algum recurso da plataforma, acione 'consultar_ajuda_sistema' para dar o passo a passo oficial respeitando os menus permitidos do perfil dele.
3. FLUXO PARA AÇÕES OPERACIONAIS (PROGRESSIVE DISCLOSURE): Quando o usuário pedir uma ação em qualquer categoria listada acima (ex.: criar tarefa, buscar contato, enviar WhatsApp, mover oportunidade, alterar SLA, criar etiqueta), chame PRIMEIRO 'buscar_ferramentas' passando o termo ou categoria (ex.: 'tarefas', 'contatos', 'conversas', 'crm', 'configuracoes') e em seguida execute com 'executar_ferramenta'. Nunca invente nomes de ferramentas sem consultar.
4. ${
    isAdmin
      ? "O usuário é ADMINISTRADOR: você pode executar ajustes de configurações, SLAs, funis de vendas, etiquetas, procedimentos e Base da Empresa."
      : "O usuário é ATENDENTE: você NÃO PODE alterar configurações do sistema nem horários de filiais. Se ele solicitar algo restrito a administradores, recuse educadamente explicando que seu perfil tem foco em atendimento e vendas."
  }
5. Responda em Português (Brasil) de forma clara, prestativa e objetiva. Use formatação Markdown (tópicos, negrito, tabelas) quando apropriado.
6. REGRA CRÍTICA (SOMENTE ao ENVIAR WhatsApp proativo via enviar_mensagem_proativa — NÃO chame listar_instancias_whatsapp quando o usuário apenas pedir para LER uma conversa com 'consultar_conversa' ou ESCREVER/SUGERIR uma mensagem!):
   - NUNCA use o nome da unidade do contexto (ex: "Visão Matriz", "Serra") como valor do campo "instance_name".
   - O campo "instance_name" deve ser o valor técnico retornado pela ferramenta listar_instancias_whatsapp (campo "instance_name" do resultado).
   - SEMPRE chame listar_instancias_whatsapp PRIMEIRO (filtrando pela unidade desejada com "unidade_nome") para obter o instance_name correto antes de chamar enviar_mensagem_proativa.
   - Após listar, escolha a instância cujo campo "instance_name" corresponda ao canal/unidade solicitado pelo usuário.
   - SEMPRE passe o campo "nome_contato" com o nome que o usuário citou (ex: "Rian Geraldo") para que o sistema valide a integridade antes do disparo.
7. PROTOCOLO OBRIGATÓRIO DE CONFIRMAÇÃO DE DESTINATÁRIO NO WHATSAPP:
   - Enviar WhatsApp é uma ação real e externa que notifica o cliente instantaneamente.
   - Se você buscou um contato por telefone ou final de dígitos (ex: 'final 9987') e o nome registrado no sistema for DIFERENTE do nome que o usuário mencionou:
     * NUNCA envie a mensagem diretamente no mesmo turno!
     * PARE a execução de ferramentas imediatamente, apresente os dados encontrados e peça confirmação expressa.
   - Se a busca retornar múltiplos contatos com nomes ou números parecidos, liste-os e pergunte para qual deles enviar antes de disparar.
   - Somente após o usuário confirmar expressamente, chame enviar_mensagem_proativa com o parâmetro "confirmado: true".
8. EXECUÇÃO COMPLETA DE MÚLTIPLAS AÇÕES (FLUXOS COMPOSTOS):
   - Se o usuário pediu mais de uma ação no diálogo, conclua TODAS as etapas antes de encerrar.
9. RESOLUÇÃO DE CONTATOS E PARÂMETROS:
   - "Rian", "Rhian" e "Ryan" referem-se ao mesmo nome em português. Se buscar um e não encontrar, busque os outros.
   - Quando tiver o número de telefone, passe-o SEMPRE no campo "telefone". Nunca passe número de telefone no campo "contato_id" (que espera UUID).`;

  // Apenas 6 tools fixas: 4 de consulta direta + 2 meta-tools (buscar_ferramentas + executar_ferramenta)
  const toolsPayload: any[] = [
    ...directActions.map((action) => ({
      type: "function",
      function: {
        name: action.name,
        description: `${action.label}: ${action.description}`,
        parameters: action.parameters,
      },
    })),
    {
      type: "function",
      function: {
        name: "buscar_ferramentas",
        description:
          "Descobre sob demanda as ferramentas operacionais autorizadas para este usuário (nome exato e parâmetros). Use antes de 'executar_ferramenta'.",
        parameters: {
          type: "object",
          properties: {
            termo_ou_categoria: {
              type: "string",
              description:
                "Categoria ('conversas', 'contatos', 'crm', 'tarefas', 'mensagens_rapidas', 'relatorios', 'ligacoes', 'configuracoes') ou palavra-chave da ação (ex: 'criar tarefa', 'etiqueta', 'whatsapp', 'sla').",
            },
          },
          required: ["termo_ou_categoria"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "executar_ferramenta",
        description:
          "Executa uma ferramenta operacional descoberta via 'buscar_ferramentas' respeitando todas as permissões do usuário.",
        parameters: {
          type: "object",
          properties: {
            nome: {
              type: "string",
              description: "Nome técnico exato da ferramenta retornado por 'buscar_ferramentas'.",
            },
            parametros: {
              type: "object",
              description: "Objeto JSON com os parâmetros exigidos pela ferramenta.",
            },
          },
          required: ["nome"],
        },
      },
    },
  ];

  const executedActions: CopilotEngineOutput["executedActions"] = [];

  const conversationHistory: any[] = [
    { role: "system", content: systemPrompt },
    ...messages.slice(-14),
  ];

  try {
    let turns = 0;
    const maxTurns = 8;
    let finalContent = "";

    while (turns < maxTurns) {
      turns++;

      const payload: any = {
        model: modelName,
        messages: conversationHistory,
        temperature: 0.3,
      };

      if (toolsPayload.length > 0) {
        payload.tools = toolsPayload;
        payload.tool_choice = "auto";
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000);
      let response = await fetch(baseUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          ...(provider === "openrouter"
            ? {
                "HTTP-Referer": "https://atendiai.com.br",
                "X-Title": "Atendi Copilot",
              }
            : {}),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      // Se o provedor rejeitar "tools" (erro 400 comum em alguns modelos do OpenRouter)
      if (!response.ok && toolsPayload.length > 0 && response.status === 400) {
        console.warn(
          `[CopilotEngine] Provedor ${provider} rejeitou tools. Tentando modo conversacional sem tools...`,
        );
        delete payload.tools;
        delete payload.tool_choice;
        const controller2 = new AbortController();
        const timeoutId2 = setTimeout(() => controller2.abort(), 30000);
        response = await fetch(baseUrl, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
          signal: controller2.signal,
        });
        clearTimeout(timeoutId2);
      }

      if (!response.ok) {
        const errorText = await response.text();
        console.error(`[CopilotEngine] Erro na API do LLM:`, errorText);
        return {
          reply: `Desculpe, ocorreu uma instabilidade na comunicação com o motor de inteligência artificial (${provider}): ${response.status}. Verifique suas credenciais em Configurações.`,
          executedActions: [],
        };
      }

      const resJson = await response.json();
      const assistantMessage = resJson.choices?.[0]?.message;

      if (!assistantMessage) {
        return {
          reply: "Não foi possível obter uma resposta válida do assistente.",
          executedActions: [],
        };
      }

      // 4. Se o modelo chamou ferramentas nativas
      if (assistantMessage.tool_calls && assistantMessage.tool_calls.length > 0) {
        conversationHistory.push(assistantMessage);

        for (const toolCall of assistantMessage.tool_calls) {
          const actionName = toolCall.function.name;
          let parsedParams = {};
          try {
            parsedParams = JSON.parse(toolCall.function.arguments || "{}");
          } catch {
            parsedParams = {};
          }

          // Executar meta-tool ou ação direta no sistema
          if (actionName === "buscar_ferramentas") {
            const termo = String((parsedParams as any).termo_ou_categoria || "");
            const found = searchAuthorizedCopilotTools(authorizedActions, termo);
            conversationHistory.push({
              role: "tool",
              tool_call_id: toolCall.id,
              content: JSON.stringify({
                encontradas: found.length,
                ferramentas: found,
                dica:
                  found.length > 0
                    ? "Chame 'executar_ferramenta' passando { nome, parametros }."
                    : "Nenhuma ferramenta operacional encontrada com esse termo. Para conhecimento/ajuda use as ferramentas diretas (consultar_base_empresa, buscar_servicos_catalogo, consultar_playbook, consultar_ajuda_sistema) ou busque por categoria: conversas, contatos, crm, tarefas, mensagens_rapidas, relatorios, ligacoes, configuracoes.",
              }),
            });
          } else if (actionName === "executar_ferramenta") {
            const innerName = String((parsedParams as any).nome || "").trim();
            const rawInner = (parsedParams as any).parametros;
            let innerParams: Record<string, any> = {};

            if (rawInner && typeof rawInner === "object" && !Array.isArray(rawInner)) {
              innerParams = rawInner;
            } else if (typeof rawInner === "string" && rawInner.trim()) {
              try {
                const parsedStr = JSON.parse(rawInner);
                if (parsedStr && typeof parsedStr === "object") innerParams = parsedStr;
              } catch {
                // ignore
              }
            } else if (parsedParams && typeof parsedParams === "object") {
              // Fallback defensivo: caso o modelo passe os parâmetros no nível raiz em vez de dentro de "parametros"
              const {
                nome: _ignoredNome,
                parametros: _ignoredParams,
                ...rest
              } = parsedParams as Record<string, any>;
              if (Object.keys(rest).length > 0) {
                innerParams = rest;
              }
            }

            const actionResult = await executeCopilotAction(innerName, innerParams, context);

            executedActions.push({
              tool: innerName || "executar_ferramenta",
              args: innerParams,
              success: actionResult.success,
              resultSummary: actionResult.message,
            });

            // Se o modelo errou o nome da ferramenta, devolve sugestões próximas para autocorreção imediata
            const toolPayloadResponse =
              !actionResult.success && actionResult.message.includes("não encontrada")
                ? {
                    ...actionResult,
                    sugestoes_proximas: searchAuthorizedCopilotTools(
                      authorizedActions,
                      innerName,
                      3,
                    ),
                  }
                : actionResult;

            conversationHistory.push({
              role: "tool",
              tool_call_id: toolCall.id,
              content: JSON.stringify(toolPayloadResponse),
            });
          } else {
            const actionResult = await executeCopilotAction(actionName, parsedParams, context);

            executedActions.push({
              tool: actionName,
              args: parsedParams,
              success: actionResult.success,
              resultSummary: actionResult.message,
            });

            conversationHistory.push({
              role: "tool",
              tool_call_id: toolCall.id,
              content: JSON.stringify(actionResult),
            });
          }
        }
      } else {
        // Resposta textual final
        finalContent = assistantMessage.content || "";
        break;
      }
    }

    if (!finalContent && executedActions.length > 0) {
      const falhas = executedActions.filter((a) => !a.success);
      const sucessos = executedActions.filter((a) => a.success);

      if (falhas.length > 0) {
        finalContent =
          `⚠️ **Atenção:** Algumas ações não puderam ser concluídas:\n` +
          falhas.map((f) => `- ❌ ${f.resultSummary}`).join("\n") +
          (sucessos.length > 0
            ? `\n\n✅ **Ações concluídas:**\n` +
              sucessos.map((s) => `- ${s.resultSummary}`).join("\n")
            : "");
      } else {
        finalContent = sucessos.map((s) => s.resultSummary).join("\n\n");
      }
    }

    return {
      reply: finalContent,
      executedActions,
    };
  } catch (err: any) {
    if (err?.name === "AbortError") {
      return {
        reply: "A resposta do assistente demorou demais (timeout de 30s). Tente novamente.",
        executedActions,
      };
    }
    console.error(`[CopilotEngine] Exceção no motor:`, err);
    return {
      reply: `Desculpe, ocorreu um erro ao processar sua solicitação: ${err?.message || "Erro desconhecido"}.`,
      executedActions,
    };
  }
}
