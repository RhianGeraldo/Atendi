/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  isAwayModeActive,
  parseAwayModeSettings,
  type AwayModeSettings,
} from "@/lib/away-mode";
import { dispatchBackgroundTask } from "./ai-queue";
import { sendPlatformMessage } from "./message-sender";

const CACHE_TTL_MS = 15_000;
const DEBOUNCE_MS = 2_000;
const IN_MEMORY_DEDUPE_MS = 60_000;
const settingsCache = new Map<string, { value: AwayModeSettings; expiresAt: number }>();
const recentAwaySent = new Map<string, number>();

export function invalidateAwayModeCache(companyId: string) {
  settingsCache.delete(companyId);
}

export async function getCompanyAwayMode(companyId: string): Promise<AwayModeSettings> {
  const now = Date.now();
  const cached = settingsCache.get(companyId);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const { data } = await supabaseAdmin
    .from("companies")
    .select("custom_variables")
    .eq("id", companyId)
    .single();

  const customVars = (data?.custom_variables as Record<string, any>) || {};
  const parsed = parseAwayModeSettings(customVars.away_mode);
  settingsCache.set(companyId, { value: parsed, expiresAt: now + CACHE_TTL_MS });
  return parsed;
}

export async function isCompanyAwayAndPausingAi(companyId: string): Promise<boolean> {
  if (!companyId) return false;
  const settings = await getCompanyAwayMode(companyId);
  return isAwayModeActive(settings) && settings.pause_ai;
}

/**
 * Intercepta mensagens recebidas de clientes quando o modo ausência está ativo.
 * Envia a mensagem automática em background respeitando cooldown por conversa
 * e informa ao webhook se a IA deve ser pausada.
 */
export async function handleAwayModeForIncomingMessage(params: {
  companyId: string;
  conversationId: string;
  messageId?: string;
  isGroup?: boolean;
  isFromMe?: boolean;
  isRetryTooOld?: boolean;
  request?: Request | null;
}): Promise<{ active: boolean; pauseAi: boolean }> {
  const { companyId, conversationId, messageId, isGroup, isFromMe, isRetryTooOld, request } =
    params;

  if (!companyId || !conversationId || isGroup || isFromMe || isRetryTooOld) {
    return { active: false, pauseAi: false };
  }

  try {
    const settings = await getCompanyAwayMode(companyId);
    if (!isAwayModeActive(settings)) {
      return { active: false, pauseAi: false };
    }

    const messageText = settings.message.trim();
    const cooldownMs = settings.cooldown_hours * 60 * 60 * 1000;

    // shortcut: debounce de 2s + cooldown no banco; sem tabela de lock distribuído dedicada
    dispatchBackgroundTask(
      (async () => {
        try {
          // Aguarda janela curta de silêncio para agrupar rajadas ("Oi" / "Tudo bem?" / "Abrem?")
          if (messageId) {
            await new Promise((resolve) => setTimeout(resolve, DEBOUNCE_MS));
            const { data: latestContactMsg } = await supabaseAdmin
              .from("messages")
              .select("id")
              .eq("conversation_id", conversationId)
              .eq("sender_type", "contact")
              .eq("is_internal", false)
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle();

            if (latestContactMsg && latestContactMsg.id !== messageId) {
              return;
            }
          }

          const nowMs = Date.now();
          const lastInMemory = recentAwaySent.get(conversationId);
          if (lastInMemory && nowMs - lastInMemory < IN_MEMORY_DEDUPE_MS) {
            return;
          }
          recentAwaySent.set(conversationId, nowMs);

          const cutoffIso = new Date(Date.now() - cooldownMs).toISOString();
          const { data: recentAway } = await supabaseAdmin
            .from("messages")
            .select("id")
            .eq("conversation_id", conversationId)
            .gte("created_at", cutoffIso)
            .eq("metadata->>away_mode", "true")
            .limit(1);

          if (recentAway && recentAway.length > 0) {
            return;
          }

          await sendPlatformMessage({
            conversationId,
            text: messageText,
            senderType: "agent",
            keepStatus: true,
            metadata: { away_mode: true },
          });
          console.log(`[away-mode] Mensagem de ausência enviada na conversa ${conversationId}`);
        } catch (err) {
          recentAwaySent.delete(conversationId);
          console.error(
            `[away-mode] Erro ao enviar mensagem de ausência para ${conversationId}:`,
            err,
          );
        }
      })(),
      request,
    );

    return { active: true, pauseAi: settings.pause_ai };
  } catch (err) {
    console.error("[away-mode] Erro ao verificar modo ausência:", err);
    return { active: false, pauseAi: false };
  }
}
