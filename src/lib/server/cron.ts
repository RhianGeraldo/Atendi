/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { timingSafeEqual } from "node:crypto";
import { enqueueAiMessage } from "./ai-queue";
import { isCompanyAwayAndPausingAi } from "./away-mode";
import { generateAndSendAiResponse } from "./ai-generator";

function cronJson(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Compara o segredo sem vazar, pelo tempo de resposta, quantos caracteres bateram. */
function secretMatches(received: string | null, expected: string): boolean {
  if (!received) return false;
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Rota /api/cron/follow-ups: só com o CRON_SECRET do ambiente, sem valor padrão.
 * Aceita "Authorization: Bearer <segredo>" (Vercel Cron, pg_cron) ou ?secret=<segredo>.
 */
export async function handleCronFollowUps(request: Request): Promise<Response> {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    console.error("[cron] CRON_SECRET não configurado: rota de cron recusada.");
    return cronJson({ error: "Cron não configurado" }, 503);
  }

  const authHeader = request.headers.get("Authorization");
  const bearer = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  const querySecret = new URL(request.url).searchParams.get("secret");
  if (!secretMatches(bearer, cronSecret) && !secretMatches(querySecret, cronSecret)) {
    return cronJson({ error: "Unauthorized" }, 401);
  }

  return runCronFollowUps();
}

let isCronFollowUpsRunning = false;

/** O trabalho do cron, sem autenticação: chamado pela rota acima e pelo intervalo do server.ts. */
export async function runCronFollowUps(): Promise<Response> {
  if (isCronFollowUpsRunning) {
    console.log("[cron] Follow-up scan already in progress. Skipping concurrent run.");
    return new Response(JSON.stringify({ status: "skipped", reason: "already_running" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  isCronFollowUpsRunning = true;

  try {
    // Auto-expire calls stuck in ACTIVE or RINGING for more than 5 minutes
    try {
      const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      const { data: cleanedCalls, error: cleanupErr } = await supabaseAdmin
        .from("call_logs")
        .update({
          status: "FAILED",
          ended_at: new Date().toISOString(),
        })
        .in("status", ["ACTIVE", "RINGING"])
        .lt("started_at", fiveMinutesAgo)
        .select("id");

      if (cleanupErr) {
        console.error("[cron] Error cleaning up stuck calls:", cleanupErr);
      } else if (cleanedCalls && cleanedCalls.length > 0) {
        console.log(`[cron] Cleaned up ${cleanedCalls.length} stuck call logs.`);
      }
    } catch (cleanupEx) {
      console.error("[cron] Exception during stuck calls cleanup:", cleanupEx);
    }

    // Auto-rotate breached SLA active conversations to online agents
    try {
      await handleCronSlaActiveRotation();
    } catch (slaEx) {
      console.error("[cron] Exception during SLA active rotation:", slaEx);
    }

    // Todoo: quarentena vencida volta para A contatar e atrasos marcados (a cada 15 min)
    try {
      await handleCronTodooCadence();
    } catch (todooEx) {
      console.error("[cron] Exception during Todoo cadence:", todooEx);
    }

    // Todoo: envio automático da cadência (a fila e o intervalo de cada unidade ficam no banco)
    try {
      const { runTodooAutoSend } = await import("./todoo-auto");
      await runTodooAutoSend();
    } catch (autoEx) {
      console.error("[cron] Exception during Todoo auto send:", autoEx);
    }

    // Processamento de Mensagens Agendadas (Usuários Humanos e IA)
    try {
      const { processScheduledMessages } = await import("./scheduled-messages");
      await processScheduledMessages();
    } catch (schedEx) {
      console.error("[cron] Exception during processScheduledMessages:", schedEx);
    }

    // Processamento da Cadência de Reengajamento a Longo Prazo (D+1, D+3, D+7, D+15, D+30)
    try {
      const { processCadenceQueue } = await import("./cadence");
      await processCadenceQueue();
    } catch (cadenceEx) {
      console.error("[cron] Exception during processCadenceQueue:", cadenceEx);
    }

    // Processamento do Motor de Campanhas de Disparos em Massa (Mass Broadcast)
    try {
      const { processCampaignsQueue } = await import("./campaign-processor");
      await processCampaignsQueue();
    } catch (campaignEx) {
      console.error("[cron] Exception during processCampaignsQueue:", campaignEx);
    }

    console.log("[cron] Starting follow-up scan...");

    // Find active conversations that are handled by AI
    const { data: conversations, error } = await supabaseAdmin
      .from("conversations")
      .select(
        "id, last_message_at, ai_followup_count, ai_last_followup_at, ai_agent_id, contacts(company_id)",
      )
      .eq("ai_active", true)
      .in("status", ["active", "waiting"]);

    if (error) {
      console.error("[cron] Error fetching conversations:", error);
      return new Response(JSON.stringify({ error: "Database error" }), { status: 500 });
    }

    if (!conversations || conversations.length === 0) {
      return new Response(
        JSON.stringify({ status: "success", message: "No active AI conversations found." }),
        { status: 200 },
      );
    }

    const now = new Date().getTime();
    let processedCount = 0;

    for (const conv of conversations) {
      if (!conv.ai_agent_id) continue;

      const convCompanyId = (conv.contacts as any)?.company_id;
      if (convCompanyId && (await isCompanyAwayAndPausingAi(convCompanyId))) {
        continue;
      }

      // Fetch dynamic settings for this agent
      const { data: agent } = await supabaseAdmin
        .from("ai_agents")
        .select("allow_followup, followup_interval_minutes, followup_max_attempts")
        .eq("id", conv.ai_agent_id)
        .single();

      if (!agent || !agent.allow_followup) continue;

      // Se já existe uma mensagem futura agendada (pendente) para esta conversa, não disparar follow-up
      const { data: pendingSched } = await supabaseAdmin
        .from("scheduled_messages")
        .select("id")
        .eq("conversation_id", conv.id)
        .eq("status", "pending")
        .limit(1);
      if (pendingSched && pendingSched.length > 0) continue;

      const timeoutMs = (agent.followup_interval_minutes || 15) * 60 * 1000;
      const maxAttempts = agent.followup_max_attempts || 2;

      // ✅ FIX: measure inactivity from the last CLIENT message, not conversation.last_message_at
      // When AI sends a follow-up, it updates last_message_at but the client still hasn't replied.
      const { data: lastContactMsg } = await supabaseAdmin
        .from("messages")
        .select("created_at, sender_type")
        .eq("conversation_id", conv.id)
        .eq("sender_type", "contact")
        .order("created_at", { ascending: false })
        .limit(1)
        .single();

      // Also fetch the last message overall to check who sent it
      const { data: lastMsg } = await supabaseAdmin
        .from("messages")
        .select("sender_type")
        .eq("conversation_id", conv.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .single();

      // Only follow up if client was the last to NOT send (i.e., AI or system sent last)
      if (!lastMsg || lastMsg.sender_type === "contact") continue;

      // Buscar a última mensagem externa enviada pelo atendente/IA para o cliente
      const { data: lastAgentMsg } = await supabaseAdmin
        .from("messages")
        .select("created_at")
        .eq("conversation_id", conv.id)
        .eq("sender_type", "agent")
        .eq("is_internal", false)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      const lastAgentAt = lastAgentMsg ? new Date(lastAgentMsg.created_at).getTime() : 0;
      const lastContactAt = lastContactMsg ? new Date(lastContactMsg.created_at).getTime() : 0;

      // O tempo de inatividade deve contar a partir da última interação real (pergunta feita pela IA ao cliente ou mensagem do cliente)
      const baselineTime = Math.max(lastAgentAt, lastContactAt, new Date(conv.started_at || 0).getTime());
      const timeSinceInactivity = now - baselineTime;

      if (timeSinceInactivity >= timeoutMs) {
        const lastFollowupAt = (conv as any).ai_last_followup_at
          ? new Date((conv as any).ai_last_followup_at).getTime()
          : null;
        const lastContactAt = lastContactMsg ? new Date(lastContactMsg.created_at).getTime() : 0;

        // Se o cliente respondeu APÓS o último follow-up enviado, o contador de follow-up DEVE ser zerado!
        let currentCount = conv.ai_followup_count || 0;
        if (lastFollowupAt && lastContactAt > lastFollowupAt) {
          currentCount = 0;
          await supabaseAdmin
            .from("conversations")
            .update({ ai_followup_count: 0, ai_last_followup_at: null } as any)
            .eq("id", conv.id);
        }

        // ✅ FIX 2: Also enforce interval between follow-up attempts.
        // After sending follow-up 1, the next cron run (1 min later) must NOT immediately
        // fire follow-up 2 — it should wait another full interval since the last follow-up sent.
        if (lastFollowupAt && now - lastFollowupAt < timeoutMs && currentCount > 0) {
          console.log(
            `[cron] Skipping conv ${conv.id} — waiting for next interval (${Math.round((timeoutMs - (now - lastFollowupAt)) / 60000)}min remaining)`,
          );
          continue;
        }

        // Prevenção estrita contra duplicidade de disparos de sistema concorrentes
        const { data: recentSystemMsg } = await supabaseAdmin
          .from("messages")
          .select("id")
          .eq("conversation_id", conv.id)
          .eq("sender_type", "system")
          .gte("created_at", new Date(now - 3 * 60 * 1000).toISOString())
          .ilike("content", "%SYSTEM_%")
          .limit(1);

        if (recentSystemMsg && recentSystemMsg.length > 0) {
          console.log(
            `[cron] System message already dispatched recently for conv ${conv.id}. Skipping duplicate.`,
          );
          continue;
        }

        let systemInstruction = null;

        if (currentCount >= maxAttempts) {
          systemInstruction = "SYSTEM_RESOLVE_INACTIVE";
          await supabaseAdmin
            .from("conversations")
            .update({
              ai_followup_count: currentCount + 1,
              ai_last_followup_at: new Date().toISOString(),
            } as any)
            .eq("id", conv.id);
        } else if (currentCount === 0) {
          systemInstruction = "SYSTEM_FOLLOW_UP_1";
          await supabaseAdmin
            .from("conversations")
            .update({ ai_followup_count: 1, ai_last_followup_at: new Date().toISOString() } as any)
            .eq("id", conv.id);
        } else if (currentCount === 1) {
          systemInstruction = "SYSTEM_FOLLOW_UP_2";
          await supabaseAdmin
            .from("conversations")
            .update({
              ai_followup_count: 2,
              ai_last_followup_at: new Date().toISOString(),
            } as any)
            .eq("id", conv.id);
        } else if (currentCount === 2) {
          systemInstruction = "SYSTEM_FOLLOW_UP_3";
          await supabaseAdmin
            .from("conversations")
            .update({
              ai_followup_count: 3,
              ai_last_followup_at: new Date().toISOString(),
            } as any)
            .eq("id", conv.id);
        }

        if (systemInstruction) {
          console.log(
            `[cron] Triggering ${systemInstruction} for conversation ${conv.id} (count=${currentCount}, timeSinceInactivity=${Math.round(timeSinceInactivity / 60000)}min)`,
          );

          // Insert the invisible system message
          const { data: insertedMsg } = await supabaseAdmin
            .from("messages")
            .insert({
              conversation_id: conv.id,
              sender_type: "system",
              content: `[SISTEMA]: ${systemInstruction}`,
              is_internal: true,
            })
            .select("id")
            .single();

          const targetCompanyId = conv.contacts?.company_id || (conv as any).company_id;
          if (insertedMsg && targetCompanyId) {
            try {
              // Dispara a IA diretamente para gerar e enviar a mensagem de follow-up imediatamente
              await generateAndSendAiResponse(conv.id, targetCompanyId);
              processedCount++;
            } catch (aiErr) {
              console.error(`[cron] Error executing AI response for conv ${conv.id}:`, aiErr);
            }
          }
        }
      }
    }

    return new Response(JSON.stringify({ status: "success", processed: processedCount }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("[cron] Fatal error:", err);
    return new Response(JSON.stringify({ error: "Internal error" }), { status: 500 });
  } finally {
    isCronFollowUpsRunning = false;
  }
}

/**
 * Realiza a varredura de conversas em andamento ('active') que excederam o SLA
 * de retorno do cliente (ex: 8 minutos) e rotaciona para outro atendente ONLINE.
 */
const TODOO_CADENCE_EVERY_MS = 15 * 60 * 1000;
let todooCadenceLastRun = 0;

/** Roda a cadência do Todoo em todas as empresas que usam o funil (todoo_refresh_cadence_all). */
export async function handleCronTodooCadence(): Promise<void> {
  if (Date.now() - todooCadenceLastRun < TODOO_CADENCE_EVERY_MS) return;
  todooCadenceLastRun = Date.now();

  const { data, error } = await (supabaseAdmin.rpc as any)("todoo_refresh_cadence_all");
  if (error) {
    console.error("[cron] Todoo cadence error:", error.message);
    return;
  }
  if (data && (data.recycled > 0 || data.breached > 0)) {
    console.log(
      `[cron] Todoo cadence: ${data.recycled} reciclados, ${data.breached} atrasados (${data.companies} empresas)`,
    );
  }
}

export async function handleCronSlaActiveRotation(): Promise<{ rotatedCount: number }> {
  try {
    // 1. Buscar empresas com SLA ativo e com auto_rotate_active_breached = true
    const { data: companies, error: compErr } = await supabaseAdmin
      .from("companies")
      .select("id, name, custom_variables")
      .not("custom_variables", "is", null);

    if (compErr || !companies || companies.length === 0) {
      return { rotatedCount: 0 };
    }

    let totalRotated = 0;
    const nowMs = Date.now();

    for (const comp of companies) {
      const customVars = (comp.custom_variables as Record<string, any>) || {};
      const sla = customVars.sla;

      if (!sla || sla.enabled === false || !sla.auto_rotate_active_breached) {
        continue;
      }

      const timeoutMinutes = Number(sla.auto_rotate_active_timeout_minutes) || 8;
      const timeoutMs = timeoutMinutes * 60 * 1000;
      const cutoffIso = new Date(nowMs - timeoutMs).toISOString();

      // 2. Buscar conversas em andamento ('active') com consultor atribuído
      const { data: activeConvs, error: convsErr } = await supabaseAdmin
        .from("conversations")
        .select(
          "id, company_id, department_id, assigned_agent_id, last_message_at, current_session_id, whatsapp_instances(unit_id)",
        )
        .eq("company_id", comp.id)
        .eq("status", "active")
        .eq("ai_active", false)
        .not("assigned_agent_id", "is", null)
        .lt("last_message_at", cutoffIso);

      if (convsErr || !activeConvs || activeConvs.length === 0) {
        continue;
      }

      for (const conv of activeConvs) {
        if (!conv.assigned_agent_id) continue;

        // 3. Confirmar se a última mensagem da conversa foi enviada pelo cliente (não interna)
        const { data: lastMsg } = await supabaseAdmin
          .from("messages")
          .select("sender_type, created_at, is_internal")
          .eq("conversation_id", conv.id)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        // Se a última mensagem foi enviada pelo atendente/sistema, o cliente NÃO está aguardando
        if (!lastMsg || lastMsg.sender_type !== "contact") {
          continue;
        }

        let baselineTime = new Date(lastMsg.created_at).getTime();

        // 4. Verificar se a conversa foi atribuída ou rotacionada recentemente para a consultora atual
        // Para garantir que ela tenha seus próprios minutos completos
        if (conv.current_session_id) {
          const { data: lastAssignEvent } = await supabaseAdmin
            .from("session_events")
            .select("created_at")
            .eq("session_id", conv.current_session_id)
            .in("event_type", ["assigned", "transferred"])
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();

          if (lastAssignEvent) {
            const assignTime = new Date(lastAssignEvent.created_at).getTime();
            if (assignTime > baselineTime) {
              baselineTime = assignTime;
            }
          }
        }

        // Se o tempo desde a mensagem do cliente (ou desde que a consultora assumiu) ainda não atingiu o timeout
        if (nowMs - baselineTime < timeoutMs) {
          continue;
        }

        // 5. Rotacionar via Roleta Round Robin para usuário online
        const unitId =
          (conv.whatsapp_instances as any)?.[0]?.unit_id ||
          (conv.whatsapp_instances as any)?.unit_id ||
          null;

        const { rotateActiveConversationRoundRobin } = await import("./routing");
        const rotResult = await rotateActiveConversationRoundRobin({
          companyId: comp.id,
          conversationId: conv.id,
          currentAgentId: conv.assigned_agent_id,
          departmentId: conv.department_id,
          unitId,
          timeoutMinutes,
        });

        if (rotResult.success) {
          totalRotated++;
        }
      }
    }

    if (totalRotated > 0) {
      console.log(
        `[cron] SLA Active Rotation completed: ${totalRotated} conversation(s) rotated to online agents.`,
      );
    }

    return { rotatedCount: totalRotated };
  } catch (error) {
    console.error("[cron] Error during SLA Active Rotation:", error);
    return { rotatedCount: 0 };
  }
}
