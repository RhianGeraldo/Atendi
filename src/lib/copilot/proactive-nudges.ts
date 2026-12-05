/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";

export interface CopilotProactiveNudgeAction {
  label: string;
  type: "copilot_prompt" | "navigate";
  prompt?: string;
  route?: string;
}

export interface CopilotProactiveNudge {
  id: string;
  category: "sla" | "todoo" | "followup" | "opportunity" | "task";
  priority: number;
  title: string;
  message: string;
  conversationId?: string;
  contactName?: string;
  primaryAction: CopilotProactiveNudgeAction;
  secondaryAction?: CopilotProactiveNudgeAction;
}

function getBrasiliaDateParts(now = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const [year, month, day] = fmt.split("-").map(Number);
  const daysInMonth = new Date(year, month, 0).getDate();
  const daysLeftInMonth = Math.max(1, daysInMonth - day + 1);
  return {
    dateKey: fmt,
    monthKey: `${year}-${String(month).padStart(2, "0")}`,
    dayStartIso: new Date(`${fmt}T00:00:00-03:00`).toISOString(),
    dayEndIso: new Date(`${fmt}T23:59:59-03:00`).toISOString(),
    monthStartIso: new Date(
      `${year}-${String(month).padStart(2, "0")}-01T00:00:00-03:00`,
    ).toISOString(),
    daysLeftInMonth,
  };
}

function formatWaitDuration(isoDate: string): string {
  const diffMin = Math.max(1, Math.round((Date.now() - new Date(isoDate).getTime()) / 60000));
  if (diffMin < 60) return `${diffMin} min`;
  const hours = Math.floor(diffMin / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days} dia${days > 1 ? "s" : ""}`;
}

function isGroupConversation(conv: any): boolean {
  const remoteId = String(conv?.remote_id || "").toLowerCase();
  const phone = String(conv?.contacts?.phone || "").toLowerCase();
  const channel = String(conv?.channel || "").toLowerCase();
  return (
    remoteId.includes("@g.us") ||
    phone.includes("@g.us") ||
    channel === "group" ||
    Boolean(conv?.is_group)
  );
}

/**
 * Gera lembretes proativos reais para o usuário logado (100% SQL rápido, zero custo de LLM).
 * Cobre: SLA (cliente esperando), Meta do Todoo, Follow-up, Oportunidades e Tarefas.
 * Ignora conversas de grupos (@g.us) — somente chats individuais com contatos.
 */
export async function getCopilotProactiveNudges({
  companyId,
  userId,
  userName,
  userRole,
  unitId,
  allowedMenus,
}: {
  companyId: string;
  userId: string;
  userName: string;
  userRole: string;
  unitId: string | null;
  allowedMenus: string[];
}): Promise<{ nudges: CopilotProactiveNudge[]; totalPending: number }> {
  const firstName = userName?.trim().split(/\s+/)[0] || "Olá";
  const isAdmin = userRole === "admin_company" || userRole === "super_admin";
  const canSee = (menu: string) => isAdmin || allowedMenus.includes(menu);

  const br = getBrasiliaDateParts();
  const nowMs = Date.now();
  const tenMinAgoIso = new Date(nowMs - 10 * 60 * 1000).toISOString();
  const twoHoursAgoIso = new Date(nowMs - 2 * 60 * 60 * 1000).toISOString();
  const seventyTwoHoursAgoIso = new Date(nowMs - 72 * 60 * 60 * 1000).toISOString();
  const threeDaysAgoIso = new Date(nowMs - 3 * 24 * 60 * 60 * 1000).toISOString();

  const [
    todooGoalRes,
    todooMonthCapturesRes,
    tasksRes,
    waitingConvsRes,
    followupConvsRes,
    stalledOppsRes,
    activeConvsForOppRes,
  ] = await Promise.all([
    // 1. Meta do Todoo do usuário neste mês
    canSee("todoo")
      ? (supabaseAdmin.from("todoo_goals") as any)
          .select("target_contacts, contacts_period")
          .eq("company_id", companyId)
          .eq("user_id", userId)
          .eq("month_year", br.monthKey)
          .maybeSingle()
      : Promise.resolve({ data: null }),

    // 2. Cadastros do usuário no Todoo neste mês
    canSee("todoo")
      ? (supabaseAdmin.from("todoo_referrals") as any)
          .select("id, created_at")
          .eq("company_id", companyId)
          .eq("captured_by_user_id", userId)
          .gte("created_at", br.monthStartIso)
      : Promise.resolve({ data: [] }),

    // 3. Tarefas pendentes atrasadas ou vencendo hoje
    canSee("tasks")
      ? supabaseAdmin
          .from("tasks")
          .select("id, title, due_date, contact_id")
          .eq("company_id", companyId)
          .eq("assigned_to", userId)
          .neq("status", "completed")
          .lte("due_date", br.dayEndIso)
          .order("due_date", { ascending: true })
          .limit(5)
      : Promise.resolve({ data: [] }),

    // 4. Conversas atribuídas ao usuário com cliente esperando resposta há > 10 min (somente contatos, sem grupos)
    canSee("conversations")
      ? supabaseAdmin
          .from("conversations")
          .select(
            "id, remote_id, channel, last_message_at, unread_count, contact_id, contacts(name, phone)",
          )
          .eq("company_id", companyId)
          .eq("assigned_agent_id", userId)
          .in("status", ["active", "waiting"])
          .gt("unread_count", 0)
          .lte("last_message_at", tenMinAgoIso)
          .order("last_message_at", { ascending: true })
          .limit(8)
      : Promise.resolve({ data: [] }),

    // 5. Conversas ativas do usuário onde o cliente parou de responder (2h a 72h sem retorno, sem grupos)
    canSee("conversations")
      ? supabaseAdmin
          .from("conversations")
          .select(
            "id, remote_id, channel, last_message_at, unread_count, contact_id, contacts(name, phone)",
          )
          .eq("company_id", companyId)
          .eq("assigned_agent_id", userId)
          .eq("status", "active")
          .eq("unread_count", 0)
          .lte("last_message_at", twoHoursAgoIso)
          .gte("last_message_at", seventyTwoHoursAgoIso)
          .order("last_message_at", { ascending: true })
          .limit(10)
      : Promise.resolve({ data: [] }),

    // 6. Oportunidades abertas paradas há mais de 3 dias
    canSee("pipeline")
      ? (() => {
          let q = supabaseAdmin
            .from("opportunities")
            .select(
              "id, title, updated_at, contact_id, contacts(name, phone), pipeline_stages(name)",
            )
            .eq("company_id", companyId)
            .eq("status", "open")
            .lte("updated_at", threeDaysAgoIso)
            .order("updated_at", { ascending: true })
            .limit(5);
          if (!isAdmin && unitId) q = q.eq("unit_id", unitId);
          return q;
        })()
      : Promise.resolve({ data: [] }),

    // 7. Conversas ativas recentes do usuário para sugerir criação de oportunidade se ainda não existir (sem grupos)
    canSee("pipeline") && canSee("conversations")
      ? supabaseAdmin
          .from("conversations")
          .select("id, remote_id, channel, contact_id, last_message_at, contacts(name, phone)")
          .eq("company_id", companyId)
          .eq("assigned_agent_id", userId)
          .eq("status", "active")
          .gte("last_message_at", seventyTwoHoursAgoIso)
          .order("last_message_at", { ascending: false })
          .limit(10)
      : Promise.resolve({ data: [] }),
  ]);

  const nudges: CopilotProactiveNudge[] = [];

  // A. SLA: Cliente esperando resposta agora (Prioridade 1 — somente contatos, nunca grupos)
  const waitingConvs = ((waitingConvsRes.data as any[]) || []).filter(
    (c) => !isGroupConversation(c),
  );
  if (waitingConvs.length > 0) {
    const first = waitingConvs[0];
    const clientName = first.contacts?.name || first.contacts?.phone || "um cliente";
    const waitStr = first.last_message_at
      ? formatWaitDuration(first.last_message_at)
      : "alguns minutos";
    const extraCount = waitingConvs.length > 1 ? ` (+${waitingConvs.length - 1} aguardando)` : "";

    nudges.push({
      id: `sla_${first.id}`,
      category: "sla",
      priority: 1,
      title: "Cliente esperando sua resposta!",
      message: `${firstName}, ${clientName} está aguardando sua resposta há ${waitStr}${extraCount}. Vamos responder agora?`,
      conversationId: first.id,
      contactName: clientName,
      primaryAction: {
        label: "Abrir conversa",
        type: "navigate",
        route: `/conversations?c=${first.id}`,
      },
      secondaryAction: {
        label: "Sugerir resposta",
        type: "copilot_prompt",
        prompt: `Chame 'consultar_conversa' com conversa_id "${first.id}" para ler o histórico com ${clientName} e apenas redija (SEM enviar ainda) uma sugestão de resposta curta e acolhedora usando a Base da Empresa e as campanhas vigentes.`,
      },
    });
  }

  // B. Meta do Todoo hoje (Prioridade 2)
  const goal = todooGoalRes.data as any;
  if (goal && Number(goal.target_contacts) > 0) {
    const captures = (todooMonthCapturesRes.data as any[]) || [];
    const doneMonth = captures.length;
    const doneToday = captures.filter((c) => c.created_at >= br.dayStartIso).length;
    const targetContacts = Number(goal.target_contacts);
    const todayTarget =
      goal.contacts_period === "daily"
        ? targetContacts
        : Math.ceil(Math.max(0, targetContacts - (doneMonth - doneToday)) / br.daysLeftInMonth);
    const missingToday = Math.max(0, todayTarget - doneToday);

    if (missingToday > 0) {
      nudges.push({
        id: `todoo_goal_${br.dateKey}`,
        category: "todoo",
        priority: 2,
        title: "Meta do Todoo de hoje",
        message: `${firstName}, você ainda precisa cadastrar ${missingToday} contato${missingToday > 1 ? "s" : ""} no Todoo para bater sua meta de hoje (${doneToday}/${todayTarget})!`,
        primaryAction: {
          label: "Ir para o Todoo",
          type: "navigate",
          route: "/todoo",
        },
        secondaryAction: {
          label: "Cadastrar por aqui",
          type: "copilot_prompt",
          prompt:
            "Quero cadastrar um novo contato no Todoo agora (usando 'cadastrar_contato_todoo'). Me pergunte o nome, telefone e se é prospecção ou indicação para eu registrar na minha meta.",
        },
      });
    }
  }

  // C. Follow-up de quem parou de responder (Prioridade 3 — somente contatos, nunca grupos)
  const followupCandidates = ((followupConvsRes.data as any[]) || []).filter(
    (c) => !isGroupConversation(c),
  );
  if (followupCandidates.length > 0) {
    // Verifica na 1ª conversa candidata se a última mensagem real foi da equipe (cliente não respondeu)
    for (const conv of followupCandidates) {
      const { data: lastMsg } = await supabaseAdmin
        .from("messages")
        .select("sender_type, created_at")
        .eq("conversation_id", conv.id)
        .eq("is_internal", false)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (lastMsg && lastMsg.sender_type === "agent") {
        const clientName = conv.contacts?.name || conv.contacts?.phone || "a cliente";
        const sinceStr = formatWaitDuration(lastMsg.created_at);
        nudges.push({
          id: `followup_${conv.id}`,
          category: "followup",
          priority: 3,
          title: "Hora do follow-up!",
          message: `${firstName}, ${clientName} ainda não te respondeu (último envio há ${sinceStr}). Quer mandar um follow-up agora?`,
          conversationId: conv.id,
          contactName: clientName,
          primaryAction: {
            label: "Gerar follow-up",
            type: "copilot_prompt",
            prompt: `Chame 'consultar_conversa' com conversa_id "${conv.id}" para ler o histórico com ${clientName} e apenas escreva (SEM enviar ainda) uma sugestão curta de mensagem de follow-up para reengajar usando nossas campanhas vigentes, sem ser invasiva.`,
          },
          secondaryAction: {
            label: "Abrir conversa",
            type: "navigate",
            route: `/conversations?c=${conv.id}`,
          },
        });
        break;
      }
    }
  }

  // D. Oportunidade faltando em conversa ativa OU parada no funil (Prioridade 4 — somente contatos, nunca grupos)
  const activeConvs = ((activeConvsForOppRes.data as any[]) || []).filter(
    (c) => !isGroupConversation(c),
  );
  let addedOppNudge = false;
  if (activeConvs.length > 0) {
    const contactIds = [...new Set(activeConvs.map((c) => c.contact_id).filter(Boolean))];
    if (contactIds.length > 0) {
      const { data: existingOpps } = await supabaseAdmin
        .from("opportunities")
        .select("contact_id")
        .eq("company_id", companyId)
        .eq("status", "open")
        .in("contact_id", contactIds);

      const hasOppSet = new Set((existingOpps || []).map((o: any) => o.contact_id));
      const convWithoutOpp = activeConvs.find((c) => c.contact_id && !hasOppSet.has(c.contact_id));

      if (convWithoutOpp) {
        const clientName =
          convWithoutOpp.contacts?.name || convWithoutOpp.contacts?.phone || "essa cliente";
        nudges.push({
          id: `create_opp_${convWithoutOpp.contact_id}`,
          category: "opportunity",
          priority: 4,
          title: "Oportunidade ainda não aberta",
          message: `${firstName}, você está atendendo ${clientName}, mas ainda não tem oportunidade no funil. Quer que eu abra agora?`,
          primaryAction: {
            label: "Criar com IA",
            type: "copilot_prompt",
            prompt: `Chame 'consultar_conversa' com conversa_id "${convWithoutOpp.id}" para entender o interesse de ${clientName} e depois use 'buscar_ferramentas("crm")' + 'executar_ferramenta' para criar a oportunidade dela no funil de vendas.`,
          },
          secondaryAction: {
            label: "Abrir conversa",
            type: "navigate",
            route: `/conversations?c=${convWithoutOpp.id}`,
          },
        });
        addedOppNudge = true;
      }
    }
  }

  if (!addedOppNudge) {
    const stalledOpps = ((stalledOppsRes.data as any[]) || []).filter(
      (o) =>
        !String(o?.contacts?.phone || "")
          .toLowerCase()
          .includes("@g.us"),
    );
    if (stalledOpps.length > 0) {
      const opp = stalledOpps[0];
      const clientName = opp.contacts?.name || opp.title;
      const stageName = opp.pipeline_stages?.name || "no funil";
      const daysStr = formatWaitDuration(opp.updated_at);
      nudges.push({
        id: `stalled_opp_${opp.id}`,
        category: "opportunity",
        priority: 4,
        title: "Oportunidade parada no funil",
        message: `${firstName}, a oportunidade de ${clientName} está parada há ${daysStr} em "${stageName}". Vamos retomar?`,
        primaryAction: {
          label: "Ver no Funil",
          type: "navigate",
          route: "/pipeline",
        },
        secondaryAction: {
          label: "Pedir ajuda à IA",
          type: "copilot_prompt",
          prompt: `Me ajude a destravar a oportunidade "${opp.title}" (ID ${opp.id}) que está parada em "${stageName}". Sugira uma mensagem de retomada.`,
        },
      });
    }
  }

  // E. Tarefas atrasadas ou vencendo hoje (Prioridade 5)
  const pendingTasks = (tasksRes.data as any[]) || [];
  if (pendingTasks.length > 0) {
    const firstTask = pendingTasks[0];
    const overdueCount = pendingTasks.filter(
      (t) => t.due_date && new Date(t.due_date).getTime() < nowMs,
    ).length;
    nudges.push({
      id: `tasks_${br.dateKey}_${pendingTasks.length}`,
      category: "task",
      priority: 5,
      title: overdueCount > 0 ? "Tarefas atrasadas!" : "Tarefas para hoje",
      message:
        pendingTasks.length === 1
          ? `${firstName}, lembrete pendente: "${firstTask.title}". Quer resolver agora?`
          : `${firstName}, você tem ${pendingTasks.length} tarefas pendentes hoje (começando por "${firstTask.title}").`,
      primaryAction: {
        label: "Ver com Copilot",
        type: "copilot_prompt",
        prompt: "Liste minhas tarefas pendentes de hoje e me ajude a resolver a mais urgente.",
      },
      secondaryAction: {
        label: "Abrir Tarefas",
        type: "navigate",
        route: "/tasks",
      },
    });
  }

  nudges.sort((a, b) => a.priority - b.priority);
  return {
    nudges,
    totalPending: nudges.length,
  };
}
