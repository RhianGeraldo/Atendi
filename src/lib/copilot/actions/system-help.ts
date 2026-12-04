/* eslint-disable @typescript-eslint/no-explicit-any */
import type { CopilotAction, CopilotContext } from "../types";

interface HelpTopic {
  slug: string;
  title: string;
  menu?: string;
  keywords: string[];
  guide: string;
}

const SYSTEM_HELP_TOPICS: HelpTopic[] = [
  {
    slug: "conversas",
    title: "Atendimento e Conversas (WhatsApp, Instagram, Messenger)",
    menu: "conversations",
    keywords: [
      "conversa",
      "chat",
      "transferir",
      "encerrar",
      "assumir",
      "ia",
      "ligar ia",
      "desligar ia",
      "etiqueta",
      "nota interna",
      "audio",
      "mensagem rapida",
    ],
    guide: [
      "Menu: **Conversas** (`/conversations`)",
      "- **Assumir / Responder:** clique na conversa na fila (Aguardando / Em atendimento). Ao enviar uma resposta humana ou assumir, o atendimento fica atribuído a você.",
      "- **Ligar ou Desligar a IA na conversa:** use o botão/switch da IA no topo da conversa. Quando desligada, apenas humanos respondem.",
      "- **Transferir atendimento:** clique no ícone de transferência no topo do chat para passar para outro atendente, departamento ou unidade.",
      "- **Encerrar atendimento:** clique em Finalizar/Resolver e escolha o motivo de encerramento.",
      "- **Notas internas:** alterne o campo de digitação para *Nota Interna* (amarelo) para registrar recados visíveis só para a equipe.",
      "- **Mensagens rápidas:** digite `/` no campo de mensagem para buscar templates prontos.",
    ].join("\n"),
  },
  {
    slug: "ia-e-base",
    title: "Agentes de IA e Base Única da Empresa",
    menu: "settings",
    keywords: [
      "agente",
      "ia",
      "prompt",
      "base da empresa",
      "campanha",
      "skill",
      "triagem",
      "sofia",
      "helena",
      "alice",
      "flor",
      "osvaldo",
      "assumir novas",
    ],
    guide: [
      "Menu: **Configurações → Agentes de IA** (`/settings`)",
      "- **Sub-aba Base da Empresa:** edite em um único lugar o portfólio (o que fazemos e não fazemos), política oficial de pagamento, ética, links oficiais e **Campanhas Vigentes / Skills** (com data de expiração automática). Vale imediatamente para todas as IAs, Sales Coach e Copilot.",
      "- **Sub-aba Agentes de IA:** configure cada agente escolhendo o **Papel Pronto**, o canal vinculado (`instance_id`), os checkboxes de acesso à Base da Empresa e os colegas permitidos para delegação.",
      "- **Agente Principal (Triagem):** define qual IA recebe novas conversas naquele canal quando há mais de 1 IA no mesmo canal.",
      "- **Assumir novas conversas automaticamente:** se ligado, a IA já entra atendendo; se desligado, a conversa cai na fila humana e a IA só responde se ligada manualmente no chat.",
    ].join("\n"),
  },
  {
    slug: "pipeline-crm",
    title: "Funil de Vendas (Pipeline / CRM)",
    menu: "pipeline",
    keywords: ["funil", "pipeline", "crm", "oportunidade", "lead", "etapa", "ganho", "perdido"],
    guide: [
      "Menu: **Funil / Pipeline** (`/pipeline`)",
      "- Arraste cards entre etapas para atualizar o estágio comercial de cada lead.",
      "- Clique em **Nova Oportunidade** (ou peça ao Copilot) para vincular contato, valor, funil e etapa.",
      "- Marque como **Ganho** ou **Perdido** ao finalizar a negociação.",
    ].join("\n"),
  },
  {
    slug: "todoo",
    title: "Todoo (Fila do Dia, Cadastros e Metas)",
    menu: "todoo",
    keywords: ["todoo", "meta", "fila", "prospeccao", "indicacao", "ligacao", "meu dia"],
    guide: [
      "Menu: **Todoo** (`/todoo`)",
      "- Acompanhe sua **Fila do Dia** com atrasadas no topo, progresso de metas diárias/mensais e ligações/retornos agendados.",
      "- Registre contatos de prospecção e indicação direto pelo painel para contabilizar na meta.",
    ].join("\n"),
  },
  {
    slug: "tarefas",
    title: "Tarefas e Lembretes",
    menu: "tasks",
    keywords: ["tarefa", "lembrete", "retorno", "follow-up", "pendencia", "agenda"],
    guide: [
      "Menu: **Tarefas** (`/tasks`)",
      "- Crie lembretes com data/hora vinculados a um contato ou conversa (ou peça direto ao Copilot: *'Crie uma tarefa para retornar para fulano amanhã às 14h'*).",
    ].join("\n"),
  },
  {
    slug: "tickets",
    title: "Chamados / Tickets Internos",
    menu: "tickets",
    keywords: ["ticket", "chamado", "suporte", "financeiro", "anexo", "prioridade"],
    guide: [
      "Menu: **Chamados / Tickets** (`/tickets`)",
      "- Use para solicitações que exigem tratamento de outro setor (financeiro, técnica, pós-venda), acompanhando status, prioridade e anexos.",
    ].join("\n"),
  },
  {
    slug: "catalogo-e-playbook",
    title: "Catálogo de Serviços, Playbook e Sales Coach",
    menu: "training",
    keywords: [
      "catalogo",
      "servico",
      "pacote",
      "combo",
      "preco",
      "playbook",
      "treinamento",
      "sales coach",
      "copiloto de vendas",
    ],
    guide: [
      "- **Catálogo de Serviços/Combos:** em **Configurações → Serviços** (consultável pela IA, Sales Coach e Copilot).",
      "- **Playbook & Treinamento:** em **Treinamento** (`/training`), onde ficam procedimentos clínicos, scripts de objeção e auditoria do Sales Coach.",
      "- **Sales Coach ao vivo:** disponível dentro da tela de Conversas na aba de IA ao vivo, sugerindo o próximo passo e a mensagem pronta.",
    ].join("\n"),
  },
  {
    slug: "configuracoes-canais",
    title: "Canais (WhatsApp/Instagram), SLA, Etiquetas e Equipe",
    menu: "settings",
    keywords: [
      "canal",
      "whatsapp",
      "instagram",
      "qr",
      "conexao",
      "desconectado",
      "sla",
      "usuario",
      "permissao",
      "departamento",
      "mcp",
    ],
    guide: [
      "Menu: **Configurações** (`/settings`)",
      "- **Canais / Conexões:** conectar WhatsApp (EvoGo/Stevo/Oficial/Zernio) e Instagram, checar status de conexão e vincular unidade.",
      "- **SLA:** definir tempos máximos de primeira resposta e retorno.",
      "- **Etiquetas, Motivos de Encerramento e Mensagens Rápidas:** personalizar a operação da equipe.",
      "- **Usuários e Perfis:** gerenciar acessos por unidade e menus permitidos.",
    ].join("\n"),
  },
];

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

export const systemHelpActions: CopilotAction[] = [
  {
    name: "consultar_ajuda_sistema",
    label: "Consultar Guia de Uso das Funções do Atendi",
    description:
      "Consulta o guia oficial passo a passo de como usar telas e recursos dentro do sistema Atendi (Conversas, Agentes de IA, Base da Empresa, Pipeline/CRM, Todoo, Tarefas, Tickets, Catálogo, Canais e SLA), filtrado pelas permissões do usuário.",
    minRole: "agent",
    parameters: {
      type: "object",
      properties: {
        assunto: {
          type: "string",
          description:
            "Tema ou dúvida sobre como usar o sistema (ex: 'transferir conversa', 'ligar IA', 'base da empresa', 'funil', 'todoo', 'sla'). Deixe vazio para ver o índice geral.",
        },
      },
    },
    execute: async (params: any, context: CopilotContext) => {
      const isAdmin = context.userRole === "admin_company" || context.userRole === "super_admin";

      const accessibleTopics = SYSTEM_HELP_TOPICS.filter(
        (t) => isAdmin || !t.menu || context.allowedMenus.includes(t.menu),
      );

      const query = typeof params.assunto === "string" ? normalizeText(params.assunto) : "";
      if (!query) {
        return {
          success: true,
          message: `${accessibleTopics.length} guias disponíveis para o seu perfil.`,
          data: accessibleTopics.map((t) => ({
            topico: t.slug,
            titulo: t.title,
            guia: t.guide,
          })),
        };
      }

      const tokens = query.split(/\s+/).filter((t) => t.length >= 2);
      const scored = accessibleTopics
        .map((topic) => {
          const hay = normalizeText(
            `${topic.slug} ${topic.title} ${topic.keywords.join(" ")} ${topic.guide}`,
          );
          let score = 0;
          if (hay.includes(query)) score += 10;
          for (const tok of tokens) {
            if (topic.keywords.some((k) => normalizeText(k).includes(tok))) score += 4;
            else if (hay.includes(tok)) score += 1;
          }
          return { topic, score };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3);

      const results = scored.length > 0 ? scored.map((s) => s.topic) : accessibleTopics.slice(0, 4);

      return {
        success: true,
        message: `${results.length} guia(s) encontrado(s) sobre "${params.assunto}".`,
        data: results.map((t) => ({
          topico: t.slug,
          titulo: t.title,
          guia: t.guide,
        })),
      };
    },
  },
];
