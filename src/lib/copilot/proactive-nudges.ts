/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";

export interface CopilotProactiveNudgeAction {
  label: string;
  type: "copilot_prompt" | "navigate";
  prompt?: string;
  route?: string;
}

export type CopilotNudgeCategory =
  "sla" | "todoo" | "followup" | "opportunity" | "task" | "radar" | "ticket";

export interface CopilotProactiveNudge {
  id: string;
  category: CopilotNudgeCategory;
  priority: number;
  title: string;
  message: string;
  conversationId?: string;
  contactName?: string;
  primaryAction: CopilotProactiveNudgeAction;
  secondaryAction?: CopilotProactiveNudgeAction;
}

export interface CopilotDailyChecklistItem {
  id: string;
  category: CopilotNudgeCategory;
  title: string;
  subtitle: string;
  completed: boolean;
  progressText?: string;
  conversationId?: string;
  contactName?: string;
  action?: CopilotProactiveNudgeAction;
}

export interface CopilotUserDream {
  title: string;
  targetValue?: number | null;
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
}): Promise<{
  nudges: CopilotProactiveNudge[];
  dailyChecklist: CopilotDailyChecklistItem[];
  totalPending: number;
  userDream: CopilotUserDream | null;
}> {
  const firstName = userName?.trim().split(/\s+/)[0] || "Olá";
  const isAdmin = userRole === "admin_company" || userRole === "super_admin";
  const isManagerOrAdmin = isAdmin || userRole === "manager";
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
    todooLeadsRes,
    tasksRes,
    completedTasksTodayRes,
    waitingConvsRes,
    unitWaitingConvsRes,
    followupConvsRes,
    stalledOppsRes,
    activeConvsForOppRes,
    radarAlertsRes,
    assignedTicketsRes,
    userDreamRes,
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

    // 2b. Leads do "Meu Dia" no Todoo atribuídos ao usuário (campanhas ativas)
    canSee("todoo")
      ? (supabaseAdmin.from("todoo_leads") as any)
          .select(
            "id, contact_name, status, last_interaction_at, campaign:todoo_campaigns!inner(title, status)",
          )
          .eq("company_id", companyId)
          .eq("assigned_user_id", userId)
          .eq("campaign.status", "active")
          .or(
            `status.in.(pending,contacted,quoted,callback),last_interaction_at.gte.${br.dayStartIso}`,
          )
          .order("last_interaction_at", { ascending: false, nullsFirst: false })
          .limit(500)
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
          .limit(10)
      : Promise.resolve({ data: [] }),

    // 3b. Tarefas de hoje já concluídas pelo usuário (para manter o item marcado como feito no checklist)
    canSee("tasks")
      ? supabaseAdmin
          .from("tasks")
          .select("id")
          .eq("company_id", companyId)
          .eq("assigned_to", userId)
          .eq("status", "completed")
          .gte("due_date", br.dayStartIso)
          .lte("due_date", br.dayEndIso)
          .limit(20)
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

    // 4b. Conversas na fila de espera da unidade sem atendente atribuído (para atendentes de unidade)
    canSee("conversations") && unitId
      ? supabaseAdmin
          .from("conversations")
          .select(
            "id, remote_id, channel, last_message_at, unread_count, contact_id, contacts(name, phone)",
          )
          .eq("company_id", companyId)
          .eq("unit_id", unitId)
          .is("assigned_agent_id", null)
          .eq("status", "waiting")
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

    // 8. Alertas críticos/altos abertos no Radar de Riscos (para gerentes e admins)
    canSee("radar") && isManagerOrAdmin
      ? (() => {
          let q = (supabaseAdmin.from("conversation_radar_alerts") as any)
            .select("id, conversation_id, category, severity, ai_summary, contacts(name, phone)")
            .eq("company_id", companyId)
            .eq("status", "open")
            .in("severity", ["critical", "high"])
            .order("created_at", { ascending: false })
            .limit(5);
          if (!isAdmin && unitId) q = q.eq("unit_id", unitId);
          return q;
        })()
      : Promise.resolve({ data: [] }),

    // 9. Chamados/Tickets atribuídos ao usuário ainda abertos
    canSee("tickets")
      ? (supabaseAdmin.from("tickets" as any) as any)
          .select("id, ticket_number, title, priority, status")
          .eq("company_id", companyId)
          .eq("assigned_to_user_id", userId)
          .in("status", ["open", "in_progress", "waiting"])
          .order("created_at", { ascending: true })
          .limit(8)
      : Promise.resolve({ data: [] }),

    // 10. Sonho em destaque no Quadro dos Sonhos do Todoo (para motivação ao concluir o dia)
    canSee("todoo")
      ? (supabaseAdmin.from("todoo_dreams") as any)
          .select("title, target_value")
          .eq("company_id", companyId)
          .eq("user_id", userId)
          .neq("status", "completed")
          .order("is_featured", { ascending: false })
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const nudges: CopilotProactiveNudge[] = [];
  const dailyChecklist: CopilotDailyChecklistItem[] = [];

  // A. SLA: Cliente esperando resposta agora (Prioridade 1 — somente contatos, nunca grupos)
  const seenWaitingIds = new Set<string>();
  const waitingConvs = [
    ...((waitingConvsRes.data as any[]) || []),
    ...((unitWaitingConvsRes.data as any[]) || []),
  ]
    .filter((c) => {
      if (!c?.id || seenWaitingIds.has(c.id) || isGroupConversation(c)) return false;
      seenWaitingIds.add(c.id);
      return true;
    })
    .sort(
      (a, b) =>
        new Date(a.last_message_at || 0).getTime() - new Date(b.last_message_at || 0).getTime(),
    );

  if (canSee("conversations")) {
    if (waitingConvs.length > 0) {
      const first = waitingConvs[0];
      const clientName = first.contacts?.name || first.contacts?.phone || "um cliente";
      const waitStr = first.last_message_at
        ? formatWaitDuration(first.last_message_at)
        : "alguns minutos";
      const extraCount = waitingConvs.length > 1 ? ` (+${waitingConvs.length - 1} aguardando)` : "";

      const openConvAction: CopilotProactiveNudgeAction = {
        label: "Abrir conversa",
        type: "navigate",
        route: `/conversations?c=${first.id}`,
      };

      nudges.push({
        id: `sla_${first.id}`,
        category: "sla",
        priority: 1,
        title: "Cliente esperando sua resposta!",
        message: `${firstName}, ${clientName} está aguardando sua resposta há ${waitStr}${extraCount}. Vamos responder agora?`,
        conversationId: first.id,
        contactName: clientName,
        primaryAction: openConvAction,
        secondaryAction: {
          label: "Sugerir resposta",
          type: "copilot_prompt",
          prompt: `Chame 'consultar_conversa' com conversa_id "${first.id}" para ler o histórico com ${clientName} e apenas redija (SEM enviar ainda) uma sugestão de resposta curta e acolhedora usando a Base da Empresa e as campanhas vigentes.`,
        },
      });

      dailyChecklist.push({
        id: "chk_sla",
        category: "sla",
        title: "Responder clientes aguardando",
        subtitle: `${clientName} há ${waitStr}${extraCount}`,
        completed: false,
        progressText: `${waitingConvs.length} na fila`,
        conversationId: first.id,
        contactName: clientName,
        action: {
          label: "Atender",
          type: "navigate",
          route: `/conversations?c=${first.id}`,
        },
      });
    } else {
      dailyChecklist.push({
        id: "chk_sla",
        category: "sla",
        title: "Atendimentos em dia",
        subtitle: "Nenhum cliente aguardando resposta agora",
        completed: true,
      });
    }
  }

  // B1. Leads do "Meu Dia" no Todoo (Prioridade 2)
  const todooLeads = (todooLeadsRes.data as any[]) || [];
  if (canSee("todoo") && todooLeads.length > 0) {
    const doneTodayLeads = todooLeads.filter(
      (l) => l.last_interaction_at && l.last_interaction_at >= br.dayStartIso,
    );
    const pendingTodayLeads = todooLeads.filter(
      (l) =>
        ["pending", "contacted", "quoted", "callback"].includes(l.status) &&
        (!l.last_interaction_at || l.last_interaction_at < br.dayStartIso),
    );
    const totalDayLeads = doneTodayLeads.length + pendingTodayLeads.length;

    if (totalDayLeads > 0) {
      if (pendingTodayLeads.length > 0) {
        const firstLead = pendingTodayLeads[0];
        const leadName = firstLead.contact_name || "um lead";
        dailyChecklist.push({
          id: "chk_todoo_leads",
          category: "todoo",
          title: "Meu Dia no Todoo",
          subtitle: `${pendingTodayLeads.length} lead${pendingTodayLeads.length > 1 ? "s" : ""} pendente${pendingTodayLeads.length > 1 ? "s" : ""} (ex: ${leadName})`,
          completed: false,
          progressText: `${doneTodayLeads.length}/${totalDayLeads}`,
          action: {
            label: "Ir ao Todoo",
            type: "navigate",
            route: "/todoo",
          },
        });

        nudges.push({
          id: `todoo_leads_${br.dateKey}`,
          category: "todoo",
          priority: 2,
          title: "Leads pendentes no Meu Dia",
          message: `${firstName}, você tem ${pendingTodayLeads.length} lead${pendingTodayLeads.length > 1 ? "s" : ""} no Meu Dia do Todoo aguardando contato hoje (${doneTodayLeads.length}/${totalDayLeads} trabalhados).`,
          primaryAction: {
            label: "Abrir Meu Dia",
            type: "navigate",
            route: "/todoo",
          },
        });
      } else {
        dailyChecklist.push({
          id: "chk_todoo_leads",
          category: "todoo",
          title: "Meu Dia no Todoo",
          subtitle: `${doneTodayLeads.length} lead${doneTodayLeads.length > 1 ? "s" : ""} trabalhado${doneTodayLeads.length > 1 ? "s" : ""} hoje!`,
          completed: true,
          progressText: `${doneTodayLeads.length}/${totalDayLeads}`,
        });
      }
    }
  }

  // B2. Meta de cadastros do Todoo hoje (Prioridade 2)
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

      dailyChecklist.push({
        id: "chk_todoo_goal",
        category: "todoo",
        title: "Meta de cadastros no Todoo",
        subtitle: `Faltam ${missingToday} cadastro${missingToday > 1 ? "s" : ""} hoje`,
        completed: false,
        progressText: `${doneToday}/${todayTarget}`,
        action: {
          label: "Cadastrar",
          type: "copilot_prompt",
          prompt:
            "Quero cadastrar um novo contato no Todoo agora (usando 'cadastrar_contato_todoo'). Me pergunte o nome, telefone e se é prospecção ou indicação para eu registrar na minha meta.",
        },
      });
    } else {
      dailyChecklist.push({
        id: "chk_todoo_goal",
        category: "todoo",
        title: "Meta de cadastros no Todoo",
        subtitle: "Meta de hoje batida!",
        completed: true,
        progressText: `${doneToday}/${todayTarget}`,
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
        const followupPrompt = `Chame 'consultar_conversa' com conversa_id "${conv.id}" para ler o histórico com ${clientName} e apenas escreva (SEM enviar ainda) uma sugestão curta de mensagem de follow-up para reengajar usando nossas campanhas vigentes, sem ser invasiva.`;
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
            prompt: followupPrompt,
          },
          secondaryAction: {
            label: "Abrir conversa",
            type: "navigate",
            route: `/conversations?c=${conv.id}`,
          },
        });

        dailyChecklist.push({
          id: `chk_followup_${conv.id}`,
          category: "followup",
          title: `Follow-up com ${clientName}`,
          subtitle: `Sem resposta há ${sinceStr}`,
          completed: false,
          conversationId: conv.id,
          contactName: clientName,
          action: {
            label: "Gerar msg",
            type: "copilot_prompt",
            prompt: followupPrompt,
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
        const createOppPrompt = `Chame 'consultar_conversa' com conversa_id "${convWithoutOpp.id}" para entender o interesse de ${clientName} e depois use 'buscar_ferramentas("crm")' + 'executar_ferramenta' para criar a oportunidade dela no funil de vendas.`;
        nudges.push({
          id: `create_opp_${convWithoutOpp.contact_id}`,
          category: "opportunity",
          priority: 4,
          title: "Oportunidade ainda não aberta",
          message: `${firstName}, você está atendendo ${clientName}, mas ainda não tem oportunidade no funil. Quer que eu abra agora?`,
          primaryAction: {
            label: "Criar com IA",
            type: "copilot_prompt",
            prompt: createOppPrompt,
          },
          secondaryAction: {
            label: "Abrir conversa",
            type: "navigate",
            route: `/conversations?c=${convWithoutOpp.id}`,
          },
        });

        dailyChecklist.push({
          id: `chk_opp_${convWithoutOpp.contact_id}`,
          category: "opportunity",
          title: `Abrir oportunidade: ${clientName}`,
          subtitle: "Conversa ativa ainda sem card no funil",
          completed: false,
          action: {
            label: "Criar com IA",
            type: "copilot_prompt",
            prompt: createOppPrompt,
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

      dailyChecklist.push({
        id: `chk_stalled_opp_${opp.id}`,
        category: "opportunity",
        title: `Retomar oportunidade: ${clientName}`,
        subtitle: `Parada há ${daysStr} em "${stageName}"`,
        completed: false,
        action: {
          label: "Ver funil",
          type: "navigate",
          route: "/pipeline",
        },
      });
    }
  }

  // E. Tarefas atrasadas ou vencendo hoje (Prioridade 5)
  const pendingTasks = (tasksRes.data as any[]) || [];
  const completedTasksTodayCount = ((completedTasksTodayRes.data as any[]) || []).length;
  if (pendingTasks.length > 0) {
    const firstTask = pendingTasks[0];
    const overdueCount = pendingTasks.filter(
      (t) => t.due_date && new Date(t.due_date).getTime() < nowMs,
    ).length;
    const totalDayTasks = completedTasksTodayCount + pendingTasks.length;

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

    dailyChecklist.push({
      id: "chk_tasks",
      category: "task",
      title: overdueCount > 0 ? "Tarefas atrasadas / de hoje" : "Tarefas de hoje",
      subtitle:
        pendingTasks.length === 1
          ? firstTask.title
          : `${pendingTasks.length} pendentes — ${firstTask.title}`,
      completed: false,
      progressText: `${completedTasksTodayCount}/${totalDayTasks}`,
      action: {
        label: "Ver tarefas",
        type: "navigate",
        route: "/tasks",
      },
    });
  } else if (completedTasksTodayCount > 0) {
    dailyChecklist.push({
      id: "chk_tasks",
      category: "task",
      title: "Tarefas de hoje",
      subtitle: `${completedTasksTodayCount} tarefa${completedTasksTodayCount > 1 ? "s" : ""} concluída${completedTasksTodayCount > 1 ? "s" : ""} hoje!`,
      completed: true,
      progressText: `${completedTasksTodayCount}/${completedTasksTodayCount}`,
    });
  }

  // F. Alertas críticos/altos no Radar de Riscos (Prioridade 1 para gestores)
  const radarAlerts = (radarAlertsRes.data as any[]) || [];
  if (radarAlerts.length > 0) {
    const firstAlert = radarAlerts[0];
    const clientName = firstAlert.contacts?.name || firstAlert.contacts?.phone || "um cliente";
    nudges.push({
      id: `radar_${firstAlert.id}`,
      category: "radar",
      priority: 1,
      title: "Alerta crítico no Radar de Riscos!",
      message: `${firstName}, ${radarAlerts.length} alerta${radarAlerts.length > 1 ? "s" : ""} de risco aberto${radarAlerts.length > 1 ? "s" : ""} (${clientName}: ${firstAlert.category}). Vamos verificar?`,
      conversationId: firstAlert.conversation_id || undefined,
      contactName: clientName,
      primaryAction: {
        label: "Abrir Radar",
        type: "navigate",
        route: "/radar",
      },
      secondaryAction: {
        label: "Resumir com IA",
        type: "copilot_prompt",
        prompt:
          "Liste e resuma os alertas críticos abertos no Radar de Riscos e sugira a melhor ação para cada um.",
      },
    });

    dailyChecklist.push({
      id: "chk_radar",
      category: "radar",
      title: "Tratar alertas do Radar de Riscos",
      subtitle: `${clientName} — ${firstAlert.category}`,
      completed: false,
      progressText: `${radarAlerts.length} aberto${radarAlerts.length > 1 ? "s" : ""}`,
      action: {
        label: "Ver Radar",
        type: "navigate",
        route: "/radar",
      },
    });
  }

  // G. Chamados / Tickets atribuídos ao usuário (Prioridade 4)
  const assignedTickets = (assignedTicketsRes.data as any[]) || [];
  if (assignedTickets.length > 0) {
    const firstTicket = assignedTickets[0];
    const num = firstTicket.ticket_number ? `#${firstTicket.ticket_number} ` : "";
    dailyChecklist.push({
      id: "chk_tickets",
      category: "ticket",
      title: "Chamados atribuídos a você",
      subtitle: `${num}${firstTicket.title}`,
      completed: false,
      progressText: `${assignedTickets.length} aberto${assignedTickets.length > 1 ? "s" : ""}`,
      action: {
        label: "Ver tickets",
        type: "navigate",
        route: "/tickets",
      },
    });
  }

  // Pendentes primeiro, concluídos embaixo para dar sensação clara de progresso
  dailyChecklist.sort((a, b) => Number(a.completed) - Number(b.completed));
  nudges.sort((a, b) => a.priority - b.priority);

  const totalPending = dailyChecklist.filter((i) => !i.completed).length;
  const dreamRow = userDreamRes.data as any;
  const userDream: CopilotUserDream | null = dreamRow?.title
    ? {
        title: dreamRow.title,
        targetValue: dreamRow.target_value ?? null,
      }
    : null;

  return {
    nudges,
    dailyChecklist,
    totalPending,
    userDream,
  };
}
