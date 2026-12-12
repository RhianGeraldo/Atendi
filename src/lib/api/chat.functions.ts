import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  assertCompanyAccess,
  assertCompanyUnitAccess,
  assertContactAccess,
  assertConversationAccess,
  assertMessageAccess,
} from "@/lib/server/access-control";
import { abrirCanal, destinatarioDe } from "@/lib/canais/motor";
import { garantirConexaoWhatsApp, explicarFalhaDeEnvio } from "@/lib/server/whatsapp-conexao";
import {
  erroDeDonoDaConversa,
  pegarConversaDeVolta,
  MENSAGEM_SEM_DONO_DA_CONVERSA,
} from "@/lib/server/instagram-thread";
import type { CanalAberto, Destinatario } from "@/lib/canais/tipos";
import {
  sendEvogoText,
  sendEvogoMedia,
  sendEvogoReaction,
  editEvogoMessage,
  deleteEvogoMessage,
  checkEvogoUser,
  getEvogoGroupInfo,
  updateEvogoGroupName,
  updateEvogoGroupDescription,
  updateEvogoGroupPhoto,
  getEvogoAvatar,
} from "../evogo";
import {
  sendStevoText,
  sendStevoMedia,
  sendStevoReaction,
  editStevoMessage,
  deleteStevoMessage,
  checkStevoUser,
  getStevoGroupInfo,
  updateStevoGroupName,
  updateStevoGroupDescription,
  updateStevoGroupPhoto,
  getStevoAvatar,
} from "../stevo";
import { getPhoneVariants } from "@/lib/utils";
import {
  isProvisionalPhone,
  promoteProvisionalContact,
  rememberLid,
} from "@/lib/server/whatsapp-lid";
import { getCompanyPlaybookSummary } from "./training.functions";
import { ZernioClient } from "../canais/zernio/client";
import { persistirAvatarContatoNoStorage } from "../avatar-storage";
import { generateAndSendAiResponse } from "@/lib/server/ai-generator";
import { dispatchBackgroundTask } from "@/lib/server/ai-queue";
import { triggerAudioTranscription } from "@/lib/server/evogo-webhook";
import {
  DEFAULT_SALES_FUNNEL_STEPS,
  buildDiscoveryChecklist,
  buildDynamicStagePrompt,
  buildIntentAndChecklistPrompt,
  detectConversationIntent,
  formatSalesStrategyCompact,
  INTENT_LABELS,
  normalizeSalesFunnelSteps,
  resolveCurrentSalesState,
  type ClientIntentId,
  type ConversationSalesState,
  type DiscoveryChecklistItem,
  type RequiredQuickMessageStatus,
  type SalesFunnelStepConfig,
} from "@/lib/sales-methodology";

const chatJidCache = new Map<string, { jid: string; expiresAt: number }>();

async function resolveWhatsAppChatJid({
  conversationId,
  channel,
  remoteId,
  rawPhone,
  messageMetadata,
  host,
  token,
  provider,
}: {
  conversationId: string;
  channel?: string | null;
  remoteId?: string | null;
  rawPhone?: string | null;
  messageMetadata?: any;
  host?: string | null;
  token?: string | null;
  provider?: string | null;
}): Promise<string> {
  // 1. Group checks: always use group JID
  const isGroup =
    channel === "whatsapp_group" ||
    Boolean(remoteId && remoteId.includes("@g.us")) ||
    Boolean(
      rawPhone &&
      (rawPhone.includes("@g.us") ||
        rawPhone.startsWith("120363") ||
        (rawPhone.includes("-") && rawPhone.length > 18)),
    );

  if (isGroup) {
    if (remoteId && remoteId.includes("@g.us")) return remoteId;
    if (rawPhone && rawPhone.includes("@g.us")) return rawPhone;
    if (rawPhone) {
      const cleanGroupPhone = rawPhone.replace(/[^\d-]/g, "");
      return `${cleanGroupPhone}@g.us`;
    }
    if (remoteId) return `${remoteId}@g.us`;
  }

  // Check in-memory cache for fast repeated sends (TTL 15 min)
  if (conversationId && !isGroup) {
    const cached = chatJidCache.get(conversationId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.jid;
    }
  }

  const cacheAndReturn = (jid: string): string => {
    if (conversationId && !isGroup && jid && jid.includes("@")) {
      chatJidCache.set(conversationId, { jid, expiresAt: Date.now() + 15 * 60 * 1000 });
    }
    return jid;
  };

  // 2. Direct metadata on the message being edited/deleted/reacted/quoted
  if (messageMetadata && typeof messageMetadata === "object" && messageMetadata.chat_jid) {
    return cacheAndReturn(String(messageMetadata.chat_jid));
  }

  // 3. If remoteId is already an explicit WhatsApp user JID or LID
  if (remoteId && (remoteId.includes("@s.whatsapp.net") || remoteId.includes("@lid"))) {
    return cacheAndReturn(remoteId.replace(/:\d+@/, "@"));
  }

  // 4. Query messages in the conversation for participant_jid from 'contact'
  // When contacts send messages, WhatsApp records their exact session JID (e.g. without 9th digit)
  const { data: contactMsg } = await supabaseAdmin
    .from("messages")
    .select("participant_jid")
    .eq("conversation_id", conversationId)
    .eq("sender_type", "contact")
    .not("participant_jid", "is", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (contactMsg?.participant_jid && !contactMsg.participant_jid.includes("-")) {
    return cacheAndReturn(contactMsg.participant_jid.replace(/:\d+@/, "@"));
  }

  // 5. Query any recent message in the conversation that has chat_jid in metadata
  const { data: metaMsgs } = await supabaseAdmin
    .from("messages")
    .select("metadata")
    .eq("conversation_id", conversationId)
    .not("metadata", "is", null)
    .order("created_at", { ascending: false })
    .limit(10);

  if (metaMsgs && metaMsgs.length > 0) {
    for (const m of metaMsgs) {
      if (m.metadata && typeof m.metadata === "object" && (m.metadata as any).chat_jid) {
        return cacheAndReturn(String((m.metadata as any).chat_jid));
      }
    }
  }

  // 6. Query WhatsApp servers via /user/check using EvoGo/Stevo
  const cleanPhone = (rawPhone || "").replace(/\D/g, "");
  if (host && token && cleanPhone) {
    try {
      const variants = getPhoneVariants(cleanPhone);
      const queryList = variants.length > 0 ? variants : [cleanPhone];
      let checkData: any = null;

      if (provider === "stevo") {
        checkData = await checkStevoUser({ host, token, numbers: queryList });
      } else {
        checkData = await checkEvogoUser({ host, token, numbers: queryList });
      }

      const users = checkData?.data?.Users;
      if (Array.isArray(users) && users.length > 0) {
        const found = users.find((u: any) => u.IsInWhatsapp && (u.JID || u.RemoteJID));
        if (found?.JID) return cacheAndReturn(String(found.JID).replace(/:\d+@/, "@"));
        if (found?.RemoteJID) return cacheAndReturn(String(found.RemoteJID).replace(/:\d+@/, "@"));
      }
    } catch (e) {
      console.warn("[resolveWhatsAppChatJid] /user/check failed, falling back to clean phone:", e);
    }
  }

  // 7. Fallback: clean phone + @s.whatsapp.net
  const fallback = cleanPhone ? `${cleanPhone}@s.whatsapp.net` : `${rawPhone}@s.whatsapp.net`;
  return cacheAndReturn(fallback);
}

export const sendMessageAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
      text: z.string().optional(),
      mediaType: z
        .enum(["text", "image", "video", "audio", "document", "sticker"])
        .optional()
        .default("text"),
      mediaBase64: z.string().optional(),
      quotedMessageId: z.string().optional(),
      quotedParticipant: z.string().optional(),
      quotedInternalId: z.string().optional(),
      quotedContent: z.string().optional(),
      isInternal: z.boolean().optional().default(false),
    }),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const targetConversationId = data.conversationId;

    // 1. Parallel fetch: conversation, user profile (signature), and quoted message (if replying)
    const convPromise = supabase
      .from("conversations")
      .select(
        "status, channel, whatsapp_instance_id, unit_id, contact_id, remote_id, assigned_agent_id, contacts(phone, whatsapp_lid, company_id, instagram_id, messenger_id)",
      )
      .eq("id", targetConversationId)
      .single();

    const profilePromise = supabase
      .from("profiles")
      .select("name, use_signature, role")
      .eq("id", userId)
      .single();

    const qMsgPromise = data.quotedInternalId
      ? supabaseAdmin
          .from("messages")
          .select("id, remote_msg_id, sender_type, participant_jid, content, media_type")
          .eq("id", data.quotedInternalId)
          .maybeSingle()
      : data.quotedMessageId
        ? supabaseAdmin
            .from("messages")
            .select("id, remote_msg_id, sender_type, participant_jid, content, media_type")
            .eq("remote_msg_id", data.quotedMessageId)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null });

    const [convRes, profileRes, qMsgRes] = await Promise.all([
      convPromise,
      profilePromise,
      qMsgPromise,
    ]);

    const conv = convRes.data;
    if (convRes.error || !conv) {
      throw new Error("Conversation not found or access denied.");
    }

    const userProfile = profileRes.data;
    const isAdmin = userProfile?.role === "admin_company" || userProfile?.role === "super_admin";

    const isGroupConv =
      conv.channel === "whatsapp_group" ||
      Boolean(conv.remote_id && conv.remote_id.includes("@g.us")) ||
      Boolean(
        conv.contacts?.phone &&
        (conv.contacts.phone.startsWith("120363") ||
          conv.contacts.phone.includes("@g.us") ||
          (conv.contacts.phone.includes("-") && conv.contacts.phone.length > 18)),
      );

    if (!data.isInternal && !isGroupConv) {
      if (conv.status === "active" && conv.assigned_agent_id && conv.assigned_agent_id !== userId) {
        throw new Error(
          "Esta conversa está em atendimento por outro atendente. Assuma o atendimento antes de enviar mensagens.",
        );
      }
    } else {
      // Se for nota interna em conversa já atribuída a outro atendente, apenas administradores ou o próprio atendente podem registrar
      if (conv.assigned_agent_id && conv.assigned_agent_id !== userId && !isAdmin) {
        throw new Error(
          "Apenas administradores ou o atendente responsável podem adicionar notas internas nesta conversa.",
        );
      }
    }

    // 2. O canal, e só então o destinatário.
    let canal: CanalAberto | null = null;
    let destino: Destinatario | null = null;

    if (!data.isInternal) {
      canal = await abrirCanal({
        id: targetConversationId,
        channel: conv.channel as string,
        unit_id: conv.unit_id,
        whatsapp_instance_id: conv.whatsapp_instance_id,
      });
      destino = destinatarioDe(canal, conv, conv.contacts);
    }

    const provider = canal?.provedor ?? "evogo";
    const host = canal?.host ?? null;
    const token = canal?.token ?? null;
    const instanceName = canal?.instanceName ?? null;
    const resolvedInstanceId = canal?.id ?? conv.whatsapp_instance_id;
    const phone = destino?.identificador ?? "";

    const phoneToSend =
      !data.isInternal && (provider === "evogo" || provider === "stevo")
        ? await resolveWhatsAppChatJid({
            conversationId: targetConversationId,
            channel: conv.channel,
            remoteId: conv.remote_id,
            rawPhone: phone,
            host,
            token,
            provider,
          })
        : phone;

    // Os provedores de sessão precisam dos três; os da Meta, de nenhum deles.
    if (
      canal &&
      (canal.provedor === "evogo" || canal.provedor === "stevo") &&
      (!host || !token || !instanceName)
    ) {
      throw new Error(
        `A conexão ${canal.provedor === "stevo" ? "Stevo" : "EvoGo"} desta conversa está incompleta: ` +
          "falta host, token ou o nome da instância.",
      );
    }

    // 3. User signature
    let textToSend = data.text || "";
    const shouldSign =
      !data.isInternal && userProfile?.use_signature !== false && !!userProfile?.name;
    if (shouldSign) {
      const signaturePrefix = `*${userProfile.name}*:`;
      if (!textToSend.startsWith(signaturePrefix)) {
        textToSend = textToSend.trim() ? `${signaturePrefix}\n${textToSend}` : signaturePrefix;
      }
    }

    // 4. Send message via EvoGo / Stevo
    let evogoResponse: any = null;
    let mediaUrlToSend = data.mediaBase64;
    let finalMessageId = data.quotedMessageId;
    let finalParticipant = data.quotedParticipant;
    let quotedContent = data.quotedContent;

    const qMsg = qMsgRes.data;
    let quotedSenderType = "contact";

    if (qMsg) {
      if (qMsg.remote_msg_id) {
        finalMessageId = qMsg.remote_msg_id;
      }
      if (qMsg.sender_type) {
        quotedSenderType = qMsg.sender_type;
      }
      if (!quotedContent) {
        quotedContent = qMsg.content || (qMsg.media_type ? `[${qMsg.media_type}]` : undefined);
      }
      if (!data.quotedInternalId) {
        data.quotedInternalId = qMsg.id;
      }
    }

    // 2. Determine correct participant JID for WhatsApp quote:
    // If quoting a message from a contact:
    // - In 1-on-1 chats: participant is ALWAYS the contact's canonical WhatsApp JID (phoneToSend, e.g. 554491529987@s.whatsapp.net)
    // - In group chats: participant is the specific member's JID (qMsg.participant_jid)
    if (quotedSenderType === "contact") {
      if (isGroupConv) {
        if (qMsg?.participant_jid && qMsg.participant_jid.includes("@")) {
          finalParticipant = qMsg.participant_jid.replace(/:\d+@/, "@");
        } else {
          finalParticipant = undefined;
        }
      } else {
        if (
          qMsg?.participant_jid &&
          qMsg.participant_jid.includes("@") &&
          !qMsg.participant_jid.includes("@s.whatsapp.net")
        ) {
          finalParticipant = qMsg.participant_jid.replace(/:\d+@/, "@");
        } else {
          finalParticipant = phoneToSend.includes("@")
            ? phoneToSend.replace(/:\d+@/, "@")
            : `${phoneToSend}@s.whatsapp.net`;
        }
      }
    } else {
      // If quoting an agent / company message (fromMe):
      // On WhatsApp 1-on-1 chats, quoting your own message does NOT take a participant field!
      finalParticipant = undefined;
    }

    const quoted = finalMessageId
      ? {
          messageId: finalMessageId,
          ...(finalParticipant && { participant: finalParticipant }),
        }
      : undefined;

    if (!data.isInternal) {
      if (data.mediaBase64 && data.mediaType && data.mediaType !== "text") {
        try {
          if (data.mediaBase64.startsWith("data:")) {
            const match = data.mediaBase64.match(
              /^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/,
            );
            if (match) {
              const mimeType = match[1];
              const base64Data = match[2];
              const buffer = Buffer.from(base64Data, "base64");
              const ext = mimeType.split("/")[1] || "bin";
              const fileName = `${targetConversationId}/${Date.now()}.${ext}`;

              const { data: uploadData, error: uploadError } = await supabaseAdmin.storage
                .from("media")
                .upload(fileName, buffer, {
                  contentType: mimeType,
                  upsert: false,
                  cacheControl: "31536000, must-revalidate",
                });

              if (!uploadError && uploadData) {
                const { data: publicUrlData } = supabaseAdmin.storage
                  .from("media")
                  .getPublicUrl(uploadData.path);
                mediaUrlToSend = publicUrlData.publicUrl;
              }
            }
          }
        } catch (e) {
          console.error("Failed to parse or upload base64 to Supabase", e);
        }
      }

      if (provider === "zernio") {
        const { enviarMensagemZernio } = await import("@/lib/canais/zernio/adaptador");

        let mediaBuffer: Buffer | undefined;
        let mimeType: string | undefined;
        let fileName: string | undefined;

        if (data.mediaBase64 && data.mediaType !== "text") {
          if (data.mediaBase64.startsWith("data:")) {
            const match = data.mediaBase64.match(
              /^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/,
            );
            if (match) {
              mimeType = match[1];
              mediaBuffer = Buffer.from(match[2], "base64");
              const ext = mimeType.split("/")[1] || "bin";
              fileName = `${targetConversationId}_${Date.now()}.${ext}`;
            }
          }
        }

        const { data: convThread } = await supabaseAdmin
          .from("conversations")
          .select("provider_thread_id")
          .eq("id", targetConversationId)
          .single();

        const resZernio = await enviarMensagemZernio({
          canal: canal!,
          destinatario: destino!,
          threadId: convThread?.provider_thread_id || null,
          texto: textToSend || "",
          mediaType: (data.mediaType as any) || "text",
          mediaBuffer,
          fileName,
          mimeType,
          quotedMessageId: finalMessageId,
        });

        evogoResponse = { id: resZernio.messageId };

        if (resZernio.threadId && resZernio.threadId !== convThread?.provider_thread_id) {
          await supabaseAdmin
            .from("conversations")
            .update({ provider_thread_id: resZernio.threadId })
            .eq("id", targetConversationId);
        }
      } else if (provider === "oficial") {
        const { sendCloudApiMessage } = await import("../server/whatsapp-cloud-api");
        try {
          const msgId = await sendCloudApiMessage(
            resolvedInstanceId!,
            phone,
            textToSend || "",
            data.mediaType,
            mediaUrlToSend,
            finalMessageId,
          );
          evogoResponse = { id: msgId };
        } catch (cloudErr: any) {
          console.error("[chat.functions] sendCloudApiMessage failed:", cloudErr);
          throw new Error(`Falha API Oficial: ${cloudErr.message || "Erro desconhecido"}`);
        }
      } else if (provider === "instagram") {
        // As credenciais vieram com o canal; esta consulta repetia a de `abrirCanal`.
        if (!canal?.contaId || !canal?.contaToken) {
          throw new Error("Instagram Account ID ou Token faltando");
        }
        const instance = {
          oficial_phone_number_id: canal.contaId,
          oficial_access_token: canal.contaToken,
          oficial_waba_id: canal.contaPaiId,
        };

        const payload: any = {
          recipient: { id: phone },
          messaging_type: "RESPONSE",
          message: {},
        };

        if (data.mediaBase64 && data.mediaType !== "text" && mediaUrlToSend) {
          let igMediaType = "image";
          if (data.mediaType === "video") igMediaType = "video";
          else if (data.mediaType === "audio") igMediaType = "audio";
          else if (data.mediaType === "document") igMediaType = "file";

          payload.message = {
            attachment: {
              type: igMediaType,
              payload: {
                url: mediaUrlToSend,
                is_reusable: false,
              },
            },
          };
        } else {
          payload.message = { text: textToSend || "" };
        }

        if (finalMessageId) {
          payload.reply_to = { mid: finalMessageId };
        }

        const isDirectToken = instance.oficial_access_token.startsWith("IGA");
        const pageId = instance.oficial_waba_id || "me";
        const endpoint = isDirectToken
          ? `https://graph.instagram.com/v20.0/${instance.oficial_phone_number_id}/messages?access_token=${instance.oficial_access_token}`
          : `https://graph.facebook.com/v20.0/${pageId}/messages?access_token=${instance.oficial_access_token}`;

        let igRes = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        let result = await igRes.json();

        // Se a API da Meta recusar o reply_to (ex: respondendo a menções de story, mensagens expiradas, etc), refaz sem o reply_to
        if (!igRes.ok && result.error?.code === 100 && payload.reply_to) {
          console.warn(
            "[chat.functions] Instagram rejected reply_to (possibly story mention or unsupported). Retrying without reply_to...",
          );
          delete payload.reply_to;

          igRes = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          result = await igRes.json();
        }

        // Outro app (ou a Caixa de entrada do Business Suite) está com a conversa:
        // pede de volta e reenvia uma vez.
        if (!igRes.ok && !isDirectToken && erroDeDonoDaConversa(result)) {
          const retomada = await pegarConversaDeVolta({
            pageId,
            token: instance.oficial_access_token,
            igsid: phone,
          });
          if (!retomada.ok) {
            console.error(
              "[chat.functions] Instagram: falha ao retomar a conversa:",
              retomada.erro,
            );
            throw new Error(MENSAGEM_SEM_DONO_DA_CONVERSA);
          }
          igRes = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          result = await igRes.json();
        }

        if (!igRes.ok) {
          console.error("[chat.functions] Instagram sending error:", result);
          if (erroDeDonoDaConversa(result)) throw new Error(MENSAGEM_SEM_DONO_DA_CONVERSA);
          throw new Error(`Instagram Error: ${result.error?.message || "Unknown error"}`);
        }

        evogoResponse = {
          id: result.message_id,
          isInstagram: true,
          participant: instance.oficial_phone_number_id,
        };
      } else if (provider === "messenger") {
        // `contaId` guarda o Page ID quando a rede é Messenger.
        if (!canal?.contaId || !canal?.contaToken) {
          throw new Error("Facebook Page ID ou Token faltando");
        }
        const instance = {
          oficial_phone_number_id: canal.contaId,
          oficial_access_token: canal.contaToken,
        };

        const payload: any = {
          recipient: { id: phone },
          messaging_type: "RESPONSE",
          message: {},
        };

        if (data.mediaBase64 && data.mediaType !== "text" && mediaUrlToSend) {
          let fbMediaType = "image";
          if (data.mediaType === "video") fbMediaType = "video";
          else if (data.mediaType === "audio") fbMediaType = "audio";
          else if (data.mediaType === "document") fbMediaType = "file";

          payload.message = {
            attachment: {
              type: fbMediaType,
              payload: {
                url: mediaUrlToSend,
                is_reusable: false,
              },
            },
          };
        } else {
          payload.message = { text: textToSend || "" };
        }

        if (finalMessageId) {
          payload.reply_to = { mid: finalMessageId };
        }

        // Messenger utiliza o Page ID diretamente (oficial_phone_number_id armazena o Page ID)
        let fbRes = await fetch(
          `https://graph.facebook.com/v20.0/${instance.oficial_phone_number_id}/messages?access_token=${instance.oficial_access_token}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
        );

        let result = await fbRes.json();

        // Se a API da Meta recusar o reply_to (ex: respondendo a mensagens expiradas), refaz sem o reply_to
        if (!fbRes.ok && result.error?.code === 100 && payload.reply_to) {
          console.warn(
            "[chat.functions] Messenger rejected reply_to. Retrying without reply_to...",
          );
          delete payload.reply_to;

          fbRes = await fetch(
            `https://graph.facebook.com/v20.0/${instance.oficial_phone_number_id}/messages?access_token=${instance.oficial_access_token}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            },
          );
          result = await fbRes.json();
        }

        if (!fbRes.ok) {
          console.error("[chat.functions] Messenger sending error:", result);
          throw new Error(`Messenger Error: ${result.error?.message || "Unknown error"}`);
        }

        evogoResponse = {
          id: result.message_id,
          isMessenger: true,
          participant: instance.oficial_phone_number_id,
        };
      } else {
        // EvoGo / Stevo: aparelho desconectado vira aviso claro, não timeout.
        await garantirConexaoWhatsApp(canal!);
        try {
          if (provider === "stevo") {
            if (data.mediaType === "sticker") {
              const { sendStevoSticker } = await import("@/lib/stevo");
              const { prepareStickerUrlForEvoGo } = await import("@/lib/server/sticker-helper");
              const preparedStickerUrl = await prepareStickerUrlForEvoGo(
                mediaUrlToSend || data.mediaBase64!,
                targetConversationId,
              );
              evogoResponse = await sendStevoSticker({
                host: host!,
                token: token!,
                instanceName: instanceName!,
                number: phoneToSend,
                sticker: preparedStickerUrl,
                quoted,
              });
            } else if (data.mediaBase64 && data.mediaType && data.mediaType !== "text") {
              evogoResponse = await sendStevoMedia({
                host: host!,
                token: token!,
                instanceName: instanceName!,
                number: phoneToSend,
                base64: mediaUrlToSend!,
                mediatype: data.mediaType as any,
                caption: textToSend,
                quoted,
              });
            } else {
              evogoResponse = await sendStevoText({
                host: host!,
                token: token!,
                instanceName: instanceName!,
                number: phoneToSend,
                text: textToSend,
                quoted,
              });
            }
          } else {
            if (data.mediaType === "sticker") {
              const { sendEvogoSticker } = await import("@/lib/evogo");
              const { prepareStickerUrlForEvoGo } = await import("@/lib/server/sticker-helper");
              const preparedStickerUrl = await prepareStickerUrlForEvoGo(
                mediaUrlToSend || data.mediaBase64!,
                targetConversationId,
              );
              evogoResponse = await sendEvogoSticker({
                host: host!,
                token: token!,
                instanceName: instanceName!,
                number: phoneToSend,
                sticker: preparedStickerUrl,
                quoted,
              });
            } else if (data.mediaBase64 && data.mediaType && data.mediaType !== "text") {
              evogoResponse = await sendEvogoMedia({
                host: host!,
                token: token!,
                instanceName: instanceName!,
                number: phoneToSend,
                base64: mediaUrlToSend!,
                mediatype: data.mediaType as any,
                caption: textToSend,
                quoted,
              });
            } else {
              evogoResponse = await sendEvogoText({
                host: host!,
                token: token!,
                instanceName: instanceName!,
                number: phoneToSend,
                text: textToSend,
                quoted,
              });
            }
          }
        } catch (envioErr) {
          throw await explicarFalhaDeEnvio(canal!, envioErr);
        }
      }
    }

    // Extract remote message id if available
    const remoteMsgId =
      evogoResponse?.data?.Info?.ID || evogoResponse?.key?.id || evogoResponse?.id || null;

    // 4. Save message in DB
    const insertPayload: any = {
      conversation_id: targetConversationId,
      sender_id: userId,
      sender_type: "agent",
      content: textToSend || null,
      media_type: data.mediaType || "text",
      media_url: mediaUrlToSend || null,
      is_internal: data.isInternal,
    };

    if (remoteMsgId && !data.isInternal) insertPayload.remote_msg_id = remoteMsgId;
    if (data.quotedInternalId) insertPayload.quoted_message_id = data.quotedInternalId;
    if (quotedContent) insertPayload.quoted_content = quotedContent;
    if (evogoResponse?.data?.Info?.Sender)
      insertPayload.participant_jid = evogoResponse.data.Info.Sender;
    if (evogoResponse?.isInstagram && evogoResponse?.participant)
      insertPayload.participant_jid = evogoResponse.participant;
    const evogoChatJid = evogoResponse?.data?.Info?.Chat;
    if (evogoChatJid) {
      insertPayload.metadata = { chat_jid: evogoChatJid };
    } else if (phoneToSend && phoneToSend.includes("@")) {
      insertPayload.metadata = { chat_jid: phoneToSend };
    }

    // 5. Save message in DB and update conversation in parallel
    const convUpdate: any = { last_message_at: new Date().toISOString() };
    if (!data.isInternal) {
      if (conv.status === "resolved") {
        convUpdate.status = "active";
        convUpdate.assigned_agent_id = userId;
        convUpdate.resolved_at = null;
      } else if (conv.status === "waiting") {
        convUpdate.status = "active";
        convUpdate.assigned_agent_id = userId;
      }
    }

    let [msgRes] = await Promise.all([
      supabase.from("messages").insert(insertPayload).select().single(),
      supabaseAdmin.from("conversations").update(convUpdate).eq("id", targetConversationId),
    ]);

    // Fallback: se o banco ainda não tiver o enum 'sticker' aplicado na migration, grava como image com flag is_sticker
    if (msgRes.error && insertPayload.media_type === "sticker") {
      console.warn(
        "Retrying message insert as image with is_sticker metadata fallback...",
        msgRes.error,
      );
      insertPayload.media_type = "image";
      insertPayload.metadata = { ...(insertPayload.metadata || {}), is_sticker: true };
      if (!insertPayload.content) insertPayload.content = "🖼️ Figurinha";
      msgRes = await supabase.from("messages").insert(insertPayload).select().single();
    }

    if (msgRes.error) {
      console.error("Failed to save message in DB:", msgRes.error);
      throw new Error("Message sent but failed to save in history.");
    }

    // Envio para contato: se a API devolveu LID ou número real, aprende o mapeamento
    const contatoConv = (conv as any)?.contacts;
    if (typeof evogoChatJid === "string" && contatoConv?.company_id && contatoConv.id) {
      if (
        evogoChatJid.endsWith("@s.whatsapp.net") &&
        isProvisionalPhone(contatoConv.phone, contatoConv.whatsapp_lid)
      ) {
        const realPhone = evogoChatJid.split("@")[0];
        const lid = contatoConv.whatsapp_lid || contatoConv.phone;
        await rememberLid(contatoConv.company_id, lid, realPhone, "send");
        await promoteProvisionalContact(contatoConv.company_id, lid, realPhone);
      } else if (
        evogoChatJid.endsWith("@lid") &&
        contatoConv.phone &&
        !isProvisionalPhone(contatoConv.phone, contatoConv.whatsapp_lid)
      ) {
        const lid = evogoChatJid.split("@")[0];
        await rememberLid(contatoConv.company_id, lid, contatoConv.phone, "send_outbound");
        if (contatoConv.whatsapp_lid !== lid) {
          await supabaseAdmin
            .from("contacts")
            .update({ whatsapp_lid: lid })
            .eq("id", contatoConv.id);
        }
      }
    }

    // Transcrição automática de áudios enviados pela equipe (em segundo plano para não atrasar o envio)
    if (
      data.mediaType === "audio" &&
      data.mediaBase64 &&
      msgRes.data?.id &&
      contatoConv?.company_id
    ) {
      let cleanAudioBase64 = data.mediaBase64;
      let audioFormat = "ogg";

      if (cleanAudioBase64.startsWith("data:")) {
        const mimeMatch = cleanAudioBase64.match(/^data:([^;,]+)/i);
        const mime = (mimeMatch?.[1] || "").toLowerCase();
        if (mime.includes("webm")) audioFormat = "webm";
        else if (mime.includes("mpeg") || mime.includes("mp3")) audioFormat = "mp3";
        else if (mime.includes("wav")) audioFormat = "wav";
        else if (mime.includes("mp4") || mime.includes("m4a")) audioFormat = "m4a";
        else if (mime.includes("ogg") || mime.includes("opus")) audioFormat = "ogg";

        const commaIdx = cleanAudioBase64.indexOf(",");
        if (commaIdx !== -1) {
          cleanAudioBase64 = cleanAudioBase64.slice(commaIdx + 1);
        }
      }

      dispatchBackgroundTask(
        triggerAudioTranscription(
          msgRes.data.id,
          cleanAudioBase64,
          contatoConv.company_id,
          audioFormat,
        ),
      );
    }

    return { success: true, message: msgRes.data };
  });

export const sendProactiveMessageAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      phone: z.string().min(10),
      text: z.string().optional(),
      instanceName: z.string().min(1),
      companyId: z.string().uuid(),
    }),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // 1. Get instance config
    const { data: instance, error: instanceErr } = await supabaseAdmin
      .from("whatsapp_instances")
      .select("id, instance_name, evogo_api_key, unit_id, provider, companies(evogo_host)")
      .eq("instance_name", data.instanceName)
      .eq("company_id", data.companyId)
      .single();

    if (instanceErr || !instance) {
      throw new Error("Instance not found or access denied.");
    }

    await assertCompanyUnitAccess(userId, data.companyId, instance.unit_id);

    const host = instance.companies?.evogo_host;
    const token = instance.evogo_api_key;
    const instanceName = instance.instance_name;
    const unitId = instance.unit_id || null;

    if (!host || !token) {
      throw new Error("EvoGo is not fully configured for this instance.");
    }

    // 2. Format phone
    let rawPhone = data.phone.replace(/\D/g, "");
    if (!rawPhone.startsWith("55")) rawPhone = "55" + rawPhone; // basic br fallback

    // 3. Get user profile for signature & role
    const { data: userProfile } = await supabaseAdmin
      .from("profiles")
      .select("name, use_signature, department_id, role")
      .eq("id", userId)
      .single();

    const isOpeningOnly = !data.text || data.text.trim() === "";
    const isAdminOrManager =
      userProfile?.role === "admin_company" ||
      userProfile?.role === "super_admin" ||
      userProfile?.role === "manager";

    let textToSend = data.text;
    const shouldSign = userProfile?.use_signature !== false && !!userProfile?.name;
    if (textToSend && shouldSign) {
      const signaturePrefix = `*${userProfile.name}*:`;
      if (!textToSend.startsWith(signaturePrefix)) {
        textToSend = textToSend.trim() ? `${signaturePrefix}\n${textToSend}` : signaturePrefix;
      }
    }

    // 4. Find or create Contact
    let contactIds: string[] = [];
    const phoneVariants = getPhoneVariants(rawPhone);
    const { data: existingContacts } = await supabaseAdmin
      .from("contacts")
      .select("id, merged_into_id")
      .eq("company_id", data.companyId)
      .in("phone", phoneVariants);

    if (existingContacts && existingContacts.length > 0) {
      contactIds = existingContacts.map((c) => c.merged_into_id || c.id);

      // Contato sem unidade herda a unidade da instância usada no envio
      if (instance.unit_id) {
        await supabaseAdmin
          .from("contacts")
          .update({ unit_id: instance.unit_id })
          .in("id", contactIds)
          .is("unit_id", null);
      }
    } else {
      const { data: newContact, error: contactErr } = await supabaseAdmin
        .from("contacts")
        .insert({
          company_id: data.companyId,
          unit_id: instance.unit_id || null,
          name: rawPhone, // They can edit later
          phone: rawPhone,
        })
        .select()
        .single();
      if (contactErr) throw new Error("Failed to create contact.");
      contactIds = [newContact.id];

      // Auto-sync profile picture (MUST await in Vercel)
      try {
        await syncContactProfile(newContact.id, instance.id);
      } catch (err) {
        console.error("[sendProactiveMessage] syncContactProfile failed:", err);
      }
    }

    const contactId = contactIds[0];

    // 5. Find or create Conversation
    let conversationId;
    const { data: latestConvs } = await supabaseAdmin
      .from("conversations")
      .select(
        "id, status, assigned_agent_id, assigned_agent:profiles!conversations_assigned_agent_id_fkey(name)",
      )
      .in("contact_id", contactIds)
      .eq("whatsapp_instance_id", instance.id)
      .order("started_at", { ascending: false })
      .limit(1);

    if (latestConvs && latestConvs.length > 0) {
      const conv = latestConvs[0];
      conversationId = conv.id;

      if (conv.status === "active") {
        const isWithAnotherAgent = Boolean(
          conv.assigned_agent_id && conv.assigned_agent_id !== userId,
        );

        if (isWithAnotherAgent && !isAdminOrManager) {
          if (isOpeningOnly) {
            throw new Error(
              `Este contato já está em andamento com o(a) atendente ${(conv as any).assigned_agent?.name || "outro(a) atendente"} nesta instância. Apenas administradores podem abrir atendimentos de outros atendentes.`,
            );
          } else {
            throw new Error(
              `Este contato já está em andamento com o(a) atendente ${(conv as any).assigned_agent?.name || "outro(a) atendente"} nesta instância. Peça a ele(a) para te transferir.`,
            );
          }
        }

        if (!isOpeningOnly) {
          const updatePayload: any = {
            last_message_at: new Date().toISOString(),
          };
          if (!conv.assigned_agent_id) {
            updatePayload.assigned_agent_id = userId;
            updatePayload.department_id = userProfile?.department_id || null;
          }
          await supabaseAdmin.from("conversations").update(updatePayload).eq("id", conversationId);
        }
        // Se isOpeningOnly e for admin, apenas retorna o conversationId para abrir
      } else {
        // waiting or resolved
        const isWithAnotherAgent = Boolean(
          conv.assigned_agent_id && conv.assigned_agent_id !== userId,
        );
        if (isWithAnotherAgent && !isAdminOrManager) {
          throw new Error(
            `Este contato já está atribuído ao(à) atendente ${(conv as any).assigned_agent?.name || "outro(a) atendente"}. Apenas administradores podem acessar.`,
          );
        }

        if (!isOpeningOnly) {
          // Se enviou mensagem e não tem ninguém com ela (ou é admin), reabre e atribui para o remetente
          const updatePayload: any = {
            last_message_at: new Date().toISOString(),
            status: "active",
            assigned_agent_id: userId,
            department_id: userProfile?.department_id || null,
            resolved_at: null,
          };

          const { data: convData } = await supabaseAdmin
            .from("conversations")
            .select("current_session_id")
            .eq("id", conversationId)
            .single();
          const currentSessionId = convData?.current_session_id;

          // Force new session if resolved, or if missing session
          if (conv.status === "resolved" || !currentSessionId) {
            const { data: newSession } = await supabaseAdmin
              .from("conversation_sessions")
              .insert({
                conversation_id: conversationId,
                contact_id: contactId,
                whatsapp_instance_id: instance.id,
                assigned_agent_id: userId,
                department_id: userProfile?.department_id || null,
                started_at: new Date().toISOString(),
              })
              .select()
              .single();

            if (newSession) {
              updatePayload.current_session_id = newSession.id;
              await supabaseAdmin.from("session_events").insert([
                { session_id: newSession.id, event_type: "started", actor_id: userId },
                {
                  session_id: newSession.id,
                  event_type: "assigned",
                  actor_id: userId,
                  metadata: { assigned_to: userId },
                },
              ]);
            }
          } else if (currentSessionId && conv.status === "waiting") {
            // Record assignment event for existing waiting session
            await supabaseAdmin.from("session_events").insert({
              session_id: currentSessionId,
              event_type: "assigned",
              actor_id: userId,
              metadata: { assigned_to: userId },
            });
          }

          await supabaseAdmin.from("conversations").update(updatePayload).eq("id", conversationId);
        }
      }
    } else {
      const { data: newConv, error: convErr } = await supabaseAdmin
        .from("conversations")
        .insert({
          unit_id: unitId,
          contact_id: contactId,
          channel: "whatsapp",
          status: "active",
          whatsapp_instance_id: instance.id,
          last_message_at: new Date().toISOString(),
          assigned_agent_id: userId,
          department_id: userProfile?.department_id || null,
        })
        .select()
        .single();
      if (convErr) throw new Error("Failed to create conversation.");
      conversationId = newConv.id;

      let sessionId = null;
      const { data: existingSession } = await supabaseAdmin
        .from("conversation_sessions")
        .select("id")
        .eq("conversation_id", conversationId)
        .is("resolved_at", null)
        .maybeSingle();
      if (existingSession) {
        sessionId = existingSession.id;
      } else {
        const { data: newSession } = await supabaseAdmin
          .from("conversation_sessions")
          .insert({
            conversation_id: conversationId,
            contact_id: contactId,
            whatsapp_instance_id: instance.id,
            assigned_agent_id: userId,
            department_id: userProfile?.department_id || null,
            started_at: new Date().toISOString(),
          })
          .select()
          .single();
        if (newSession) sessionId = newSession.id;
      }

      if (sessionId) {
        await supabaseAdmin
          .from("conversations")
          .update({ current_session_id: sessionId })
          .eq("id", conversationId);
        await supabaseAdmin
          .from("session_events")
          .insert({ session_id: sessionId, event_type: "started", actor_id: userId });
      }
    }

    // 6. Send message via EvoGo / Stevo and save in DB (only if text is provided and not just opening)
    if (!isOpeningOnly && textToSend) {
      if (instance.provider === "stevo") {
        await sendStevoText({
          host,
          token,
          instanceName,
          number: rawPhone,
          text: textToSend,
        });
      } else {
        await sendEvogoText({
          host,
          token,
          instanceName,
          number: rawPhone,
          text: textToSend,
        });
      }

      const { error: msgErr } = await supabase.from("messages").insert({
        conversation_id: conversationId,
        sender_type: "agent",
        sender_id: userId,
        content: textToSend,
        media_type: "text",
      });

      if (msgErr) {
        console.error("Failed to save message in DB:", msgErr);
      } else {
        await supabaseAdmin
          .from("conversations")
          .update({ last_message_at: new Date().toISOString(), status: "active" })
          .eq("id", conversationId);
      }
    }

    return { success: true, conversationId };
  });

export const fetchContactInfoAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      contactId: z.string().uuid(),
      unitId: z.string().uuid().optional().nullable(),
      whatsappInstanceId: z.string().uuid().optional().nullable(),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertContactAccess(context.userId, data.contactId);

    const { supabase } = context;

    let whatsappInstanceId = data.whatsappInstanceId;
    if (!whatsappInstanceId) {
      const { data: convData } = await supabaseAdmin
        .from("conversations")
        .select("whatsapp_instance_id")
        .eq("contact_id", data.contactId)
        .order("last_message_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (convData?.whatsapp_instance_id) whatsappInstanceId = convData.whatsapp_instance_id;
    }

    // Get contact phone
    const { data: contact } = await supabase
      .from("contacts")
      .select("phone")
      .eq("id", data.contactId)
      .single();
    if (!contact?.phone) return null;

    let host, token, instanceName;
    if (whatsappInstanceId) {
      const { data: instance } = await supabaseAdmin
        .from("whatsapp_instances")
        .select("instance_name, evogo_api_key, companies(evogo_host)")
        .eq("id", whatsappInstanceId)
        .single();

      if (instance) {
        host =
          instance.custom_host ||
          (instance.provider === "stevo"
            ? instance.companies?.stevo_host
            : instance.companies?.evogo_host);
        token = instance.provider === "stevo" ? instance.stevo_api_key : instance.evogo_api_key;
        instanceName = instance.instance_name;
      }
    } else {
      // Fallback for old conversations
      const { data: contactFull } = await supabase
        .from("contacts")
        .select("company_id")
        .eq("id", data.contactId)
        .single();
      if (contactFull?.company_id) {
        const { data: compInstance } = await supabaseAdmin
          .from("whatsapp_instances")
          .select("instance_name, evogo_api_key, companies(evogo_host)")
          .eq("company_id", contactFull.company_id)
          .limit(1)
          .maybeSingle();
        if (compInstance) {
          host = compInstance.companies?.evogo_host;
          token = compInstance.evogo_api_key;
          instanceName = compInstance.instance_name;
        }
      }
    }

    if (!host || !token) return null;

    try {
      const url = `${host}/user/avatar`;
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: token,
        },
        body: JSON.stringify({ number: contact.phone, preview: false }),
      });
      if (response.ok) {
        const json = await response.json();
        return json.url || json.profilePictureUrl || null;
      }
    } catch (e) {
      console.warn("Failed to fetch profile picture:", e);
    }
    return null;
  });

export const syncLabelsAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(z.object({ unitId: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    // Legacy endpoint: now labels are local, we just return success
    return { success: true, count: 0 };
  });

export const createLabelAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      unitId: z.string().uuid().optional().nullable(),
      companyId: z.string().uuid().optional().nullable(),
      name: z.string().min(1),
      color: z.string().optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    let targetCompanyId = data.companyId;

    if (!targetCompanyId && data.unitId) {
      const { data: unit } = await supabaseAdmin
        .from("units")
        .select("company_id")
        .eq("id", data.unitId)
        .maybeSingle();
      if (unit?.company_id) {
        targetCompanyId = unit.company_id;
      }
    }

    if (!targetCompanyId && data.unitId) {
      const { data: instance } = await supabaseAdmin
        .from("whatsapp_instances")
        .select("company_id")
        .eq("unit_id", data.unitId)
        .limit(1)
        .maybeSingle();
      if (instance?.company_id) {
        targetCompanyId = instance.company_id;
      }
    }

    if (!targetCompanyId) {
      const { data: userProfile } = await supabaseAdmin
        .from("profiles")
        .select("company_id")
        .eq("id", context.user.id)
        .maybeSingle();
      targetCompanyId = userProfile?.company_id;
    }

    if (!targetCompanyId) return { success: false, error: "Empresa não encontrada" };
    await assertCompanyAccess(context.userId, targetCompanyId);

    const randomColor = `#${Math.floor(Math.random() * 16777215)
      .toString(16)
      .padStart(6, "0")}`;
    const newLabel = {
      company_id: targetCompanyId,
      name: data.name.trim(),
      color: data.color || randomColor,
      external_id: crypto.randomUUID(), // using local UUID as external_id for consistency
    };

    const { data: label, error } = await supabaseAdmin
      .from("labels")
      .insert(newLabel)
      .select()
      .single();
    if (error) {
      console.error("Failed to create label:", error);
      return { success: false, error: "Falha ao criar etiqueta: " + error.message };
    }

    return { success: true, label };
  });

export const toggleContactLabelAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      unitId: z.string().uuid().optional().nullable(),
      contactId: z.string().uuid(),
      labelId: z.string().uuid(),
      action: z.enum(["add", "remove"]),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertContactAccess(context.userId, data.contactId);
    const { data: labelRow } = await supabaseAdmin
      .from("labels")
      .select("company_id")
      .eq("id", data.labelId)
      .maybeSingle();
    if (!labelRow) return { success: false, error: "Etiqueta não encontrada." };
    await assertCompanyAccess(context.userId, labelRow.company_id);

    // Local system labels management
    if (data.action === "add") {
      const { error } = await supabaseAdmin
        .from("contact_labels")
        .upsert(
          { contact_id: data.contactId, label_id: data.labelId },
          { onConflict: "contact_id, label_id" },
        );
      if (error) {
        console.error("Failed to insert contact_label locally:", error);
        return { success: false, error: error.message };
      }
      return { success: true };
    } else {
      const { error } = await supabaseAdmin
        .from("contact_labels")
        .delete()
        .eq("contact_id", data.contactId)
        .eq("label_id", data.labelId);
      if (error) {
        console.error("Failed to delete contact_label locally:", error);
        return { success: false, error: error.message };
      }
      return { success: true };
    }
  });

export const reactToMessageAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
      messageId: z.string().uuid(),
      emoji: z.string(),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertConversationAccess(context.userId, data.conversationId);

    // 1. Get conversation and message
    const { data: conv } = await supabaseAdmin
      .from("conversations")
      .select(
        "id, whatsapp_instance_id, unit_id, contact_id, channel, remote_id, contacts(phone, whatsapp_lid, instagram_id, messenger_id)",
      )
      .eq("id", data.conversationId)
      .single();

    if (!conv) throw new Error("Conversa não encontrada.");

    const { data: msg } = await supabaseAdmin
      .from("messages")
      .select("id, remote_msg_id, sender_type, participant_jid, reactions, metadata, is_internal")
      .eq("id", data.messageId)
      .eq("conversation_id", data.conversationId)
      .single();

    if (!msg) throw new Error("Mensagem não encontrada.");

    // Internal notes don't have remote WhatsApp reactions
    if (msg.is_internal || !msg.remote_msg_id) {
      const newReactions = data.emoji.trim() ? { [data.emoji.trim()]: 1 } : {};
      await supabaseAdmin
        .from("messages")
        .update({ reactions: newReactions })
        .eq("id", data.messageId);
      return { success: true };
    }

    // 2. Open canal
    const canal = await abrirCanal({
      id: conv.id,
      channel: conv.channel as string,
      unit_id: conv.unit_id,
      whatsapp_instance_id: conv.whatsapp_instance_id,
    });

    const provider = canal.provedor;
    const host = canal.host;
    const token = canal.token;
    const instanceName = canal.instanceName;

    // 3. Send Reaction based on provider
    try {
      if (provider === "instagram" || provider === "messenger") {
        const destino = destinatarioDe(canal, conv, conv.contacts);
        const recipientId = destino.identificador;
        const pageToken = canal.contaToken;
        const pageId = canal.contaId;

        if (!pageToken || !pageId) throw new Error("Credenciais do canal incompletas.");

        const isDirectToken = pageToken.startsWith("IGA");
        const endpoint =
          provider === "instagram" && isDirectToken
            ? `https://graph.instagram.com/v20.0/${pageId}/messages?access_token=${pageToken}`
            : `https://graph.facebook.com/v20.0/me/messages?access_token=${pageToken}`;

        const emojiMap: Record<string, string> = {
          "❤️": "love",
          "👍": "like",
          "😢": "sad",
          "😠": "angry",
          "😡": "angry",
          "😮": "wow",
          "😲": "wow",
          "😂": "laugh",
          "😆": "laugh",
          "👍🏻": "like",
          "👍🏼": "like",
          "👍🏽": "like",
          "👍🏾": "like",
          "👍🏿": "like",
        };

        const payload: any = {
          recipient: { id: recipientId },
          sender_action: "react",
          payload: { message_id: msg.remote_msg_id },
        };

        if (data.emoji.trim()) {
          if (provider === "messenger") {
            payload.payload.reaction = emojiMap[data.emoji.trim()] || "like";
          } else {
            payload.payload.reaction = data.emoji.trim();
          }
        }

        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          console.error(`Meta API Reaction Error:`, await res.text());
        }
      } else if (provider === "oficial") {
        if (!canal.contaToken || !canal.contaId) throw new Error("Missing Meta tokens");
        const cleanPhone = (conv.contacts?.phone || "").replace(/\D/g, "");
        const endpoint = `https://graph.facebook.com/v20.0/${canal.contaId}/messages`;
        const payload = {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: cleanPhone,
          type: "reaction",
          reaction: {
            message_id: msg.remote_msg_id,
            emoji: data.emoji.trim(),
          },
        };

        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${canal.contaToken}`,
          },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          console.error(`Cloud API Reaction Error:`, await res.text());
        }
      } else {
        // EvoGo / Stevo
        if (!host || !token || !instanceName) {
          throw new Error("A conexão WhatsApp desta conversa não está configurada.");
        }

        const chatJid = await resolveWhatsAppChatJid({
          conversationId: conv.id,
          channel: conv.channel,
          remoteId: conv.remote_id,
          rawPhone: conv.contacts?.phone,
          messageMetadata: msg.metadata,
          host,
          token,
          provider,
        });

        const fromMe = msg.sender_type !== "contact";
        const isGroup =
          conv.channel === "whatsapp_group" || (conv.remote_id && conv.remote_id.includes("@g.us"));
        const participant = isGroup ? msg.participant_jid || undefined : undefined;
        // In WhatsApp protocol, clearing a reaction is sending a space " "
        const reactionText = data.emoji.trim() ? data.emoji.trim() : " ";

        if (provider === "stevo") {
          await sendStevoReaction({
            host,
            token,
            number: chatJid,
            remoteMsgId: msg.remote_msg_id,
            emoji: reactionText,
            fromMe,
            participant,
          });
        } else {
          await sendEvogoReaction({
            host,
            token,
            number: chatJid,
            remoteMsgId: msg.remote_msg_id,
            emoji: reactionText,
            fromMe,
            participant,
          });
        }
      }
    } catch (err: any) {
      console.error("Reaction API failed:", err);
      throw new Error(`Falha ao reagir à mensagem no WhatsApp: ${err.message || String(err)}`);
    }

    // 4. Update DB
    // No WhatsApp 1:1, a reação substitui a anterior
    const newReactions = data.emoji.trim() ? { [data.emoji.trim()]: 1 } : {};
    await supabaseAdmin
      .from("messages")
      .update({ reactions: newReactions })
      .eq("id", data.messageId);

    return { success: true };
  });

export const assignConversationAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertConversationAccess(context.userId, data.conversationId);

    const { supabase, userId } = context;

    // 1. Get current conversation to preserve existing department
    const { data: currentConv } = await supabaseAdmin
      .from("conversations")
      .select("department_id")
      .eq("id", data.conversationId)
      .maybeSingle();

    // 2. Get the user's main department
    const { data: userProfile } = await supabaseAdmin
      .from("profiles")
      .select("department_id")
      .eq("id", userId)
      .limit(1)
      .maybeSingle();

    const updateData: any = {
      assigned_agent_id: userId,
      status: "active",
      ai_active: false,
    };

    // Só preenche departamento caso a conversa ainda não tenha um atribuído
    if (!currentConv?.department_id && userProfile?.department_id) {
      updateData.department_id = userProfile.department_id;
    }

    const { error } = await supabaseAdmin
      .from("conversations")
      .update(updateData)
      .eq("id", data.conversationId);

    if (error) {
      console.error("Failed to assign conversation:", error);
      throw new Error("Falha ao puxar atendimento.");
    }

    // Atualiza a sessão e gera evento na jornada
    const { data: conv } = await supabaseAdmin
      .from("conversations")
      .select("current_session_id, contact_id, whatsapp_instance_id")
      .eq("id", data.conversationId)
      .single();
    if (conv?.current_session_id) {
      await supabaseAdmin
        .from("conversation_sessions")
        .update({
          assigned_agent_id: userId,
          department_id: userProfile?.department_id || null,
        })
        .eq("id", conv.current_session_id);
      await supabaseAdmin.from("session_events").insert({
        session_id: conv.current_session_id,
        event_type: "assigned",
        actor_id: userId,
      });
    } else if (conv) {
      // fallback caso a sessão não exista (retrocompatibilidade)
      let sessionId = null;
      const { data: existingSession } = await supabaseAdmin
        .from("conversation_sessions")
        .select("id")
        .eq("conversation_id", data.conversationId)
        .is("resolved_at", null)
        .maybeSingle();
      if (existingSession) {
        sessionId = existingSession.id;
      } else {
        const { data: newSession } = await supabaseAdmin
          .from("conversation_sessions")
          .insert({
            conversation_id: data.conversationId,
            contact_id: conv.contact_id,
            whatsapp_instance_id: conv.whatsapp_instance_id,
            assigned_agent_id: userId,
            department_id: userProfile?.department_id || null,
            started_at: new Date().toISOString(),
          })
          .select()
          .single();
        if (newSession) sessionId = newSession.id;
      }
      if (sessionId) {
        await supabaseAdmin
          .from("conversations")
          .update({ current_session_id: sessionId })
          .eq("id", data.conversationId);
        await supabaseAdmin
          .from("session_events")
          .insert({ session_id: sessionId, event_type: "assigned", actor_id: userId });
      }
    }

    return { success: true };
  });

export const toggleAiAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
      active: z.boolean(),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertConversationAccess(context.userId, data.conversationId);

    const updateData: any = {
      ai_active: data.active,
    };

    // Ao ligar a IA, remove a atribuição humana para que a IA assuma livremente
    if (data.active) {
      updateData.assigned_agent_id = null;
    }

    const { error: updateErr } = await supabaseAdmin
      .from("conversations")
      .update(updateData)
      .eq("id", data.conversationId);

    if (updateErr) {
      console.error("Failed to toggle AI:", updateErr);
      throw new Error(`Erro ao alterar status da IA: ${updateErr.message}`);
    }

    // Se estiver ativando a IA, inspeciona se o cliente está aguardando resposta
    let triggeredAi = false;
    if (data.active) {
      const { data: conv } = await supabaseAdmin
        .from("conversations")
        .select("id, company_id, contacts(company_id)")
        .eq("id", data.conversationId)
        .single();

      if (conv) {
        const effectiveCompanyId = conv.company_id || (conv.contacts as any)?.company_id;

        // Busca a última mensagem da conversa (ignorando notas internas)
        const { data: latestMsg } = await supabaseAdmin
          .from("messages")
          .select("id, sender_type, is_internal, created_at")
          .eq("conversation_id", data.conversationId)
          .eq("is_internal", false)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        // Se a última mensagem partiu do cliente, ele está aguardando resposta!
        if (latestMsg && latestMsg.sender_type === "contact") {
          triggeredAi = true;
          console.log(
            `[toggleAiAction] Contact is waiting for response in ${data.conversationId}. Triggering AI response now...`,
          );
          dispatchBackgroundTask(
            generateAndSendAiResponse(data.conversationId, effectiveCompanyId),
          );
        }
      }
    }

    return {
      success: true,
      active: data.active,
      triggeredAi,
    };
  });

export const transferConversationAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
      targetType: z.enum(["department", "agent"]),
      targetId: z.string().uuid(),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertConversationAccess(context.userId, data.conversationId);

    // O destino precisa ser da mesma empresa e ter acesso à conversa
    if (data.targetType === "agent") {
      await assertConversationAccess(data.targetId, data.conversationId).catch(() => {
        throw new Error("O atendente de destino não tem acesso a esta conversa.");
      });
    } else {
      const [{ data: targetDept }, { data: convScope }] = await Promise.all([
        supabaseAdmin
          .from("departments")
          .select("company_id")
          .eq("id", data.targetId)
          .maybeSingle(),
        supabaseAdmin
          .from("conversations")
          .select("company_id")
          .eq("id", data.conversationId)
          .maybeSingle(),
      ]);
      if (!targetDept || targetDept.company_id !== (convScope as any)?.company_id) {
        throw new Error("Departamento de destino inválido.");
      }
    }

    const { userId } = context;

    const updateData: any = {};

    if (data.targetType === "department") {
      updateData.department_id = data.targetId;
      updateData.status = "waiting";
      updateData.assigned_agent_id = null; // default to queue

      // Fetch company and unit info to check Round Robin
      const { data: convInfo } = await supabaseAdmin
        .from("conversations")
        .select("company_id, unit_id")
        .eq("id", data.conversationId)
        .limit(1)
        .maybeSingle();

      if (convInfo?.company_id) {
        const unitId = (convInfo as any).unit_id || null;
        const { assignDepartmentRoundRobin } = await import("../server/routing");
        const roundRobinAgent = await assignDepartmentRoundRobin(
          convInfo.company_id,
          data.targetId,
          unitId,
        );

        if (roundRobinAgent) {
          updateData.assigned_agent_id = roundRobinAgent;
        }
      }
    } else {
      updateData.assigned_agent_id = data.targetId;
      updateData.status = "waiting";

      // Atualizar o departamento para o departamento do agente que vai receber
      const { data: userProfile } = await supabaseAdmin
        .from("profiles")
        .select("department_id")
        .eq("id", data.targetId)
        .limit(1)
        .maybeSingle();

      if (userProfile?.department_id) {
        updateData.department_id = userProfile.department_id;
      }
    }

    const { error } = await supabaseAdmin
      .from("conversations")
      .update(updateData)
      .eq("id", data.conversationId);

    if (error) {
      console.error("Failed to transfer conversation:", error);
      throw new Error("Falha ao transferir atendimento.");
    }

    // Atualiza a sessão e gera evento na jornada
    const { data: conv } = await supabaseAdmin
      .from("conversations")
      .select("current_session_id, contact_id, whatsapp_instance_id")
      .eq("id", data.conversationId)
      .single();
    let targetName = null;
    if (data.targetType === "agent") {
      const { data: agent } = await supabaseAdmin
        .from("profiles")
        .select("name")
        .eq("id", data.targetId)
        .single();
      if (agent) targetName = agent.name;
    } else if (data.targetType === "department") {
      const { data: dept } = await supabaseAdmin
        .from("departments")
        .select("name")
        .eq("id", data.targetId)
        .single();
      if (dept) targetName = dept.name;
    }

    if (conv?.current_session_id) {
      await supabaseAdmin
        .from("conversation_sessions")
        .update({
          assigned_agent_id: updateData.assigned_agent_id || null,
          department_id: updateData.department_id || null,
        })
        .eq("id", conv.current_session_id);
      await supabaseAdmin.from("session_events").insert({
        session_id: conv.current_session_id,
        event_type: "transferred",
        actor_id: userId,
        metadata: { targetType: data.targetType, targetId: data.targetId, targetName },
      });
    } else if (conv) {
      let sessionId = null;
      const { data: existingSession } = await supabaseAdmin
        .from("conversation_sessions")
        .select("id")
        .eq("conversation_id", data.conversationId)
        .is("resolved_at", null)
        .maybeSingle();
      if (existingSession) {
        sessionId = existingSession.id;
      } else {
        const { data: newSession } = await supabaseAdmin
          .from("conversation_sessions")
          .insert({
            conversation_id: data.conversationId,
            contact_id: conv.contact_id,
            whatsapp_instance_id: conv.whatsapp_instance_id,
            assigned_agent_id: updateData.assigned_agent_id || null,
            department_id: updateData.department_id || null,
            started_at: new Date().toISOString(),
          })
          .select()
          .single();
        if (newSession) sessionId = newSession.id;
      }
      if (sessionId) {
        await supabaseAdmin
          .from("conversations")
          .update({ current_session_id: sessionId })
          .eq("id", data.conversationId);
        await supabaseAdmin.from("session_events").insert({
          session_id: sessionId,
          event_type: "transferred",
          actor_id: userId,
          metadata: { targetType: data.targetType, targetId: data.targetId, targetName },
        });
      }
    }

    // Notifica o atendente que recebeu (direto ou pela roleta do departamento)
    const { notifyTransferReceiver } = await import("../server/transfer-notifications");
    await notifyTransferReceiver({
      conversationId: data.conversationId,
      receiverId: updateData.assigned_agent_id,
      actorId: userId,
      departmentName: data.targetType === "department" ? targetName : null,
    });

    return { success: true };
  });

export async function syncContactProfile(contactId: string, whatsappInstanceId?: string | null) {
  try {
    let instanceId = whatsappInstanceId;
    let convData: any = null;

    if (instanceId) {
      const { data: conv } = await supabaseAdmin
        .from("conversations")
        .select("id, whatsapp_instance_id, provider_thread_id, channel")
        .eq("contact_id", contactId)
        .eq("whatsapp_instance_id", instanceId)
        .order("last_message_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      convData = conv;
    } else {
      const { data: conv } = await supabaseAdmin
        .from("conversations")
        .select("id, whatsapp_instance_id, provider_thread_id, channel")
        .eq("contact_id", contactId)
        .order("last_message_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      convData = conv;
      if (conv?.whatsapp_instance_id) instanceId = conv.whatsapp_instance_id;
    }

    const { data: contact, error: contactErr } = await supabaseAdmin
      .from("contacts")
      .select("id, name, phone, instagram_id, instagram_username, company_id, profile_picture_url")
      .eq("id", contactId)
      .maybeSingle();

    if (contactErr || !contact) {
      return { success: false, message: "Contato não encontrado (talvez tenha sido excluído)." };
    }

    let instance: any = null;
    if (instanceId) {
      const { data } = await supabaseAdmin
        .from("whatsapp_instances")
        .select(
          "id, instance_name, provider, network, zernio_account_id, evogo_api_key, stevo_api_key, custom_host, companies(id, zernio_api_key, zernio_base_url, evogo_host, stevo_host)",
        )
        .eq("id", instanceId)
        .maybeSingle();
      instance = data;
    } else if (contact.company_id) {
      // Prioriza instância conectada da empresa
      const { data: connectedInst } = await supabaseAdmin
        .from("whatsapp_instances")
        .select(
          "id, instance_name, provider, network, zernio_account_id, evogo_api_key, stevo_api_key, custom_host, companies(id, zernio_api_key, zernio_base_url, evogo_host, stevo_host)",
        )
        .eq("company_id", contact.company_id)
        .eq("status", "connected")
        .in("provider", ["evogo", "stevo", "zernio"])
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (connectedInst) {
        instance = connectedInst;
      } else {
        const { data: fallbackInst } = await supabaseAdmin
          .from("whatsapp_instances")
          .select(
            "id, instance_name, provider, network, zernio_account_id, evogo_api_key, stevo_api_key, custom_host, companies(id, zernio_api_key, zernio_base_url, evogo_host, stevo_host)",
          )
          .eq("company_id", contact.company_id)
          .limit(1)
          .maybeSingle();
        instance = fallbackInst;
      }
    }

    // Caso A: Instância conectada via Zernio (WhatsApp ou Instagram)
    if (instance && instance.provider === "zernio") {
      const apiKey = instance.companies?.zernio_api_key;
      const baseUrl = instance.companies?.zernio_base_url;

      if (!apiKey) {
        return { success: false, message: "Chave da Zernio não configurada na empresa." };
      }

      const zClient = new ZernioClient({ apiKey, baseUrl });
      const isInstagram =
        instance.network === "instagram" ||
        convData?.channel === "instagram" ||
        Boolean(contact.instagram_id || contact.instagram_username);

      if (isInstagram) {
        let cData: any = null;

        if (convData?.provider_thread_id) {
          cData = await zClient.getConversation(
            convData.provider_thread_id,
            instance.zernio_account_id,
          );
        }

        if (!cData) {
          const list = await zClient.listConversations({
            accountId: instance.zernio_account_id,
            limit: 50,
          });
          cData = list.find((c: any) => {
            const pid = String(c.participantId || c.id || "");
            const puser = String(c.participantUsername || "").toLowerCase();
            return (
              (contact.instagram_id && pid === String(contact.instagram_id)) ||
              (contact.instagram_username && puser === contact.instagram_username.toLowerCase())
            );
          });
        }

        if (cData) {
          const pic = cData.participantPicture || cData.participantProfilePicture;
          let permanentUrl: string | null = null;
          if (pic) {
            permanentUrl = await persistirAvatarContatoNoStorage(contactId, pic);
          }

          const updatePayload: Record<string, any> = {};
          if (permanentUrl || pic) {
            updatePayload.profile_picture_url = permanentUrl || pic;
          }
          if (
            cData.participantName &&
            (!contact.name ||
              contact.name.startsWith("Usuário Instagram") ||
              contact.name.startsWith("Instagram User") ||
              contact.name === `@${contact.instagram_username}`)
          ) {
            updatePayload.name = cData.participantName;
          }
          if (cData.participantUsername && !contact.instagram_username) {
            updatePayload.instagram_username = cData.participantUsername;
          }

          if (Object.keys(updatePayload).length > 0) {
            await supabaseAdmin.from("contacts").update(updatePayload).eq("id", contactId);
          }

          return {
            success: true,
            updatedName: updatePayload.name || contact.name || "Foto Encontrada",
            avatarFound: Boolean(permanentUrl || pic),
            message:
              permanentUrl || pic
                ? "Foto e perfil do Instagram sincronizados com sucesso!"
                : "Perfil do Instagram sincronizado.",
          };
        }

        return {
          success: false,
          message: "Nenhuma conversa do Instagram encontrada na Zernio para este perfil.",
        };
      }

      // WhatsApp na Zernio (Meta Cloud API)
      let cData: any = null;
      if (convData?.provider_thread_id) {
        cData = await zClient.getConversation(
          convData.provider_thread_id,
          instance.zernio_account_id,
        );
      }

      const pic = cData?.participantPicture || cData?.participantProfilePicture;
      if (pic) {
        const permanentUrl = await persistirAvatarContatoNoStorage(contactId, pic);
        await supabaseAdmin
          .from("contacts")
          .update({ profile_picture_url: permanentUrl || pic })
          .eq("id", contactId);

        return {
          success: true,
          updatedName: cData.participantName || "Foto Encontrada",
          avatarFound: true,
          message: "Foto de perfil do WhatsApp atualizada!",
        };
      }

      return {
        success: false,
        message:
          "A API Oficial do WhatsApp (Meta Cloud API) não disponibiliza foto de perfil de clientes por motivos de privacidade da Meta.",
      };
    }

    // Caso B: Instâncias WhatsApp via EvoGo ou Stevo
    if (!contact.phone) {
      return {
        success: false,
        message: "Contato sem número de telefone para consulta no WhatsApp.",
      };
    }

    const host =
      instance?.custom_host ||
      (instance?.provider === "stevo"
        ? instance?.companies?.stevo_host
        : instance?.companies?.evogo_host);
    const token =
      instance?.provider === "stevo" ? instance?.stevo_api_key : instance?.evogo_api_key;
    const instanceName = instance?.instance_name;

    if (!host || !token || !instanceName) {
      return {
        success: false,
        message: "Provedor WhatsApp não configurado para esta unidade/empresa.",
      };
    }

    let pushName = null;
    let avatarUrl = null;
    const cleanPhone = contact.phone.replace(/[^\d-]/g, "");
    const isGroupPhone =
      contact.phone.includes("@g.us") ||
      cleanPhone.startsWith("120363") ||
      (cleanPhone.includes("-") && cleanPhone.length > 14);
    const jid = isGroupPhone
      ? contact.phone.includes("@g.us")
        ? contact.phone
        : `${cleanPhone}@g.us`
      : contact.phone.includes("@")
        ? contact.phone
        : `${cleanPhone}@s.whatsapp.net`;

    if (isGroupPhone) {
      try {
        console.log(
          `[syncContactProfile] Fetching group info for ${jid} on ${host} (Instance: ${instanceName})`,
        );
        const resInfo = await fetch(`${host}/group/info`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: token,
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ groupJid: jid }),
          signal: AbortSignal.timeout(6000),
        });

        if (resInfo.ok) {
          const jsonInfo = await resInfo.json();
          pushName =
            jsonInfo?.data?.Name ||
            jsonInfo?.data?.name ||
            jsonInfo?.data?.subject ||
            jsonInfo?.name ||
            null;
        }
      } catch (e) {
        console.warn("[syncContactProfile] Failed to fetch group info:", e);
      }
    } else {
      try {
        console.log(
          `[syncContactProfile] Fetching info for ${jid} on ${host} (Instance: ${instanceName})`,
        );
        const resInfo = await fetch(`${host}/user/info`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: token,
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ number: [jid] }),
          signal: AbortSignal.timeout(5000),
        });

        if (resInfo.ok) {
          const jsonInfo = await resInfo.json();
          pushName =
            jsonInfo.name || jsonInfo.pushName || jsonInfo.pushname || jsonInfo.contactName || null;
        }
      } catch (e) {
        console.warn("[syncContactProfile] Failed to fetch user info:", e);
      }
    }

    try {
      console.log(`[syncContactProfile] Fetching avatar for ${jid} (Instance: ${instanceName})`);
      const resAvatar = await fetch(`${host}/user/avatar`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: token,
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ number: jid, preview: false }),
        signal: AbortSignal.timeout(10000),
      });

      if (resAvatar.ok) {
        const jsonAvatar = await resAvatar.json();
        let finalUrl =
          jsonAvatar?.data?.url ||
          jsonAvatar.url ||
          jsonAvatar.profilePictureUrl ||
          jsonAvatar.picture ||
          null;

        let base64str = jsonAvatar.avatar;
        if (base64str && !finalUrl) {
          if (!base64str.startsWith("data:")) {
            const mimeType = base64str.startsWith("iVBORw0KGgo") ? "image/png" : "image/jpeg";
            base64str = `data:${mimeType};base64,${base64str}`;
          }
          finalUrl = base64str;
        }

        avatarUrl = finalUrl;
      }
    } catch (e) {
      console.warn("[syncContactProfile] Failed to fetch avatar via /user/avatar:", e);
    }

    let permanentAvatarUrl: string | null = null;
    if (avatarUrl) {
      permanentAvatarUrl = await persistirAvatarContatoNoStorage(contactId, avatarUrl);
    }

    const updatePayload: any = {};
    if (pushName && pushName !== "null" && pushName !== "undefined" && pushName.trim().length > 0) {
      updatePayload.name = pushName.trim();
    }
    if (permanentAvatarUrl || avatarUrl) {
      updatePayload.profile_picture_url = permanentAvatarUrl || avatarUrl;
    }

    if (Object.keys(updatePayload).length > 0) {
      await supabaseAdmin.from("contacts").update(updatePayload).eq("id", contactId);
    }

    if (pushName) {
      return {
        success: true,
        updatedName: pushName,
        avatarFound: !!(permanentAvatarUrl || avatarUrl),
      };
    } else if (permanentAvatarUrl || avatarUrl) {
      return {
        success: true,
        updatedName: "Foto Encontrada",
        avatarFound: true,
        message: "Foto de perfil atualizada e salva permanentemente!",
      };
    } else {
      return { success: false, message: "Nenhum nome público ou foto encontrados no WhatsApp." };
    }
  } catch (error: any) {
    console.error("[syncContactProfile] Error:", error);
    return { success: false, message: error.message };
  }
}

export const updateContactFromWhatsappAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      contactId: z.string().uuid(),
      unitId: z.string().uuid().optional().nullable(),
      whatsappInstanceId: z.string().uuid().optional().nullable(),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertContactAccess(context.userId, data.contactId);

    const res = await syncContactProfile(data.contactId, data.whatsappInstanceId);
    if (!res.success) {
      throw new Error(res.message);
    }
    return res;
  });

export const editMessageAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
      messageId: z.string().uuid(),
      newContent: z.string().min(1),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertConversationAccess(context.userId, data.conversationId);

    const { userId } = context;

    // 1. Get conversation and message
    const { data: conv } = await supabaseAdmin
      .from("conversations")
      .select(
        "id, channel, whatsapp_instance_id, unit_id, contact_id, remote_id, assigned_agent_id, contacts(phone, whatsapp_lid)",
      )
      .eq("id", data.conversationId)
      .single();

    if (!conv) throw new Error("Conversa não encontrada.");

    // 1. Get message
    const { data: msg } = await supabaseAdmin
      .from("messages")
      .select(
        "id, remote_msg_id, sender_type, sender_id, media_type, metadata, is_internal, content, conversation_id",
      )
      .eq("id", data.messageId)
      .eq("conversation_id", data.conversationId)
      .single();

    if (!msg) throw new Error("Mensagem não encontrada.");
    if (msg.sender_type !== "agent")
      throw new Error("Você só pode editar mensagens enviadas por um atendente.");
    if (msg.media_type && msg.media_type !== "text")
      throw new Error("Apenas mensagens de texto podem ser editadas.");

    // Check user permission (author, admin/manager, or assigned agent for webhook messages)
    const { data: profile } = await supabaseAdmin
      .from("profiles")
      .select("role, name, use_signature")
      .eq("id", userId)
      .single();

    const isAdminOrManager = ["admin_company", "super_admin", "manager"].includes(
      profile?.role || "",
    );
    const isAssignedAgent = Boolean(conv?.assigned_agent_id && conv.assigned_agent_id === userId);

    const canEdit =
      isAdminOrManager ||
      msg.sender_id === userId ||
      (isAssignedAgent && (msg.sender_id === null || !msg.sender_id));

    if (!canEdit) {
      throw new Error("Você não tem permissão para editar esta mensagem.");
    }

    // 2. Format content with signature if enabled
    let textToSend = data.newContent;
    const shouldSign = !msg.is_internal && profile?.use_signature !== false && !!profile?.name;
    if (shouldSign) {
      const signaturePrefix = `*${profile.name}*:`;
      if (!textToSend.startsWith(signaturePrefix)) {
        textToSend = textToSend.trim() ? `${signaturePrefix}\n${textToSend}` : signaturePrefix;
      }
    }

    // 3. If internal note or non-remote message, update only in DB
    if (msg.is_internal || !msg.remote_msg_id) {
      const { error: updateErr } = await supabaseAdmin
        .from("messages")
        .update({
          content: textToSend,
          is_edited: true,
        })
        .eq("id", data.messageId);

      if (updateErr) {
        console.error("Failed to update note in DB:", updateErr);
        throw new Error("Falha ao salvar edição no banco de dados.");
      }
      return { success: true };
    }

    // 4. Resolve Canal and Credentials
    const canal = await abrirCanal({
      id: conv.id,
      channel: conv.channel as string,
      unit_id: conv.unit_id,
      whatsapp_instance_id: conv.whatsapp_instance_id,
    });

    const host = canal.host;
    const token = canal.token;
    const instanceName = canal.instanceName;
    const provider = canal.provedor;

    if (!canal.capacidades.edicao) {
      throw new Error(
        "Este canal não permite editar mensagens já enviadas (limitação da API oficial).",
      );
    }

    if (!host || !token || !instanceName) {
      throw new Error("A conexão WhatsApp desta conversa não está configurada corretamente.");
    }

    // Resolve canonical WhatsApp Chat JID
    const chatJid = await resolveWhatsAppChatJid({
      conversationId: conv.id,
      channel: conv.channel,
      remoteId: conv.remote_id,
      rawPhone: conv.contacts?.phone,
      messageMetadata: msg.metadata,
      host,
      token,
      provider,
    });

    // 5. Send Edit Request via WhatsApp API
    try {
      if (provider === "stevo") {
        await editStevoMessage({
          host,
          token,
          number: chatJid,
          remoteMsgId: msg.remote_msg_id,
          message: textToSend,
        });
      } else if (provider === "evogo") {
        await editEvogoMessage({
          host,
          token,
          number: chatJid,
          remoteMsgId: msg.remote_msg_id,
          message: textToSend,
        });
      } else {
        throw new Error("Este canal não permite editar mensagens já enviadas.");
      }
    } catch (err: any) {
      console.error("WhatsApp Edit failed:", err);
      throw new Error(`Falha ao editar mensagem no WhatsApp: ${err.message || String(err)}`);
    }

    // 6. Update DB with edited content and save chat_jid in metadata
    const updatedMetadata = {
      ...(typeof msg.metadata === "object" && msg.metadata !== null ? msg.metadata : {}),
      chat_jid: chatJid,
    };

    const { error: updateErr } = await supabaseAdmin
      .from("messages")
      .update({
        content: textToSend,
        is_edited: true,
        metadata: updatedMetadata,
      })
      .eq("id", data.messageId);

    if (updateErr) {
      console.error("Failed to update edited message in DB", updateErr);
    }

    return { success: true };
  });

export const deleteMessageAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      messageId: z.string().uuid(),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertMessageAccess(context.userId, data.messageId);

    const { userId } = context;

    // 1. Get message
    const { data: msg } = await supabaseAdmin
      .from("messages")
      .select("*, conversations(*, contacts(*))")
      .eq("id", data.messageId)
      .single();

    if (!msg) {
      throw new Error("Mensagem não encontrada.");
    }

    const conv = msg.conversations as any;
    if (!conv) {
      throw new Error("Conversa associada não encontrada.");
    }

    // Check permissions: sender, admin/manager, or assigned agent
    const { data: profile } = await supabaseAdmin
      .from("profiles")
      .select("role")
      .eq("id", userId)
      .single();

    const isAdminOrManager = ["admin_company", "super_admin", "manager"].includes(
      profile?.role || "",
    );
    const isAssignedAgent = Boolean(conv?.assigned_agent_id && conv.assigned_agent_id === userId);

    const canDelete =
      isAdminOrManager ||
      msg.sender_id === userId ||
      (isAssignedAgent && (msg.sender_id === null || !msg.sender_id));

    if (!canDelete) {
      throw new Error("Você não tem permissão para apagar esta mensagem.");
    }

    // 2. If internal note or non-remote message, update only in DB
    if (msg.is_internal || !msg.remote_msg_id) {
      const { error: updateErr } = await supabaseAdmin
        .from("messages")
        .update({
          is_deleted: true,
        })
        .eq("id", data.messageId);

      if (updateErr) {
        console.error("Failed to mark internal message as deleted:", updateErr);
        throw new Error("Falha ao apagar nota.");
      }
      return { success: true };
    }

    // 3. Resolve Canal and Credentials
    const canal = await abrirCanal({
      id: conv.id,
      channel: conv.channel as string,
      unit_id: conv.unit_id,
      whatsapp_instance_id: conv.whatsapp_instance_id,
    });

    const host = canal.host;
    const token = canal.token;
    const instanceName = canal.instanceName;
    const provider = canal.provedor;

    if (!canal.capacidades.exclusao) {
      throw new Error(
        "Este canal não permite apagar mensagens já enviadas (limitação da API oficial).",
      );
    }

    if (!host || !token || !instanceName) {
      throw new Error("A conexão WhatsApp desta conversa não está configurada.");
    }

    // Resolve canonical WhatsApp Chat JID
    const chatJid = await resolveWhatsAppChatJid({
      conversationId: conv.id,
      channel: conv.channel,
      remoteId: conv.remote_id,
      rawPhone: conv.contacts?.phone,
      messageMetadata: msg.metadata,
      host,
      token,
      provider,
    });

    // 4. Send Delete Request via WhatsApp API
    try {
      if (provider === "stevo") {
        await deleteStevoMessage({
          host,
          token,
          number: chatJid,
          remoteMsgId: msg.remote_msg_id,
        });
      } else if (provider === "evogo") {
        await deleteEvogoMessage({
          host,
          token,
          number: chatJid,
          remoteMsgId: msg.remote_msg_id,
        });
      } else {
        throw new Error("Este canal não permite apagar mensagens já enviadas.");
      }
    } catch (err: any) {
      console.error("WhatsApp Delete failed:", err);
      throw new Error(`Falha ao apagar mensagem no WhatsApp: ${err.message || String(err)}`);
    }

    // 5. Update DB
    const updatedMetadata = {
      ...(typeof msg.metadata === "object" && msg.metadata !== null ? msg.metadata : {}),
      chat_jid: chatJid,
    };

    const { error: updateErr } = await supabaseAdmin
      .from("messages")
      .update({
        is_deleted: true,
        metadata: updatedMetadata,
      })
      .eq("id", data.messageId);

    if (updateErr) {
      console.error("Failed to update deleted message in DB", updateErr);
    }

    return { success: true };
  });

export const transcribeAudioAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      messageId: z.string().uuid(),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertMessageAccess(context.userId, data.messageId);

    const { supabase, userId } = context;

    const { data: msg } = await supabaseAdmin
      .from("messages")
      .select("id, media_url, conversations(contacts(company_id))")
      .eq("id", data.messageId)
      .single();

    if (!msg || !msg.media_url) {
      throw new Error("Mensagem de áudio não encontrada.");
    }

    const companyId = msg.conversations?.contacts?.company_id;
    if (!companyId) throw new Error("ID da empresa não encontrado.");

    const { data: company } = await supabaseAdmin
      .from("companies")
      .select("ai_settings")
      .eq("id", companyId)
      .single();

    if (
      !company?.ai_settings?.engines?.transcription ||
      company.ai_settings.engines.transcription === "none"
    ) {
      throw new Error("Transcrição de IA não está habilitada.");
    }

    const provider = company.ai_settings.engines.transcription;
    const apiKey = company.ai_settings.keys?.[provider as keyof typeof company.ai_settings.keys];

    if (!apiKey) {
      throw new Error(`Nenhuma chave de API configurada para o provedor: ${provider}`);
    }

    // Detectar se é URL HTTP (gravação Wavoip) ou base64 inline (áudio WhatsApp)
    let base64Audio: string;
    let audioFormat = "ogg"; // padrão para WhatsApp

    if (msg.media_url.startsWith("http://") || msg.media_url.startsWith("https://")) {
      // URL HTTP direta — precisa fazer download (gravações Wavoip)
      const urlPath = new URL(msg.media_url).pathname.toLowerCase();
      audioFormat = urlPath.endsWith(".mp3")
        ? "mp3"
        : urlPath.endsWith(".wav")
          ? "wav"
          : urlPath.endsWith(".m4a")
            ? "m4a"
            : "mp3"; // fallback para Wavoip

      const audioRes = await fetch(msg.media_url);
      if (!audioRes.ok) throw new Error(`Falha ao baixar áudio: ${audioRes.status}`);
      const arrayBuffer = await audioRes.arrayBuffer();
      base64Audio = Buffer.from(arrayBuffer).toString("base64");
    } else {
      // Base64 inline — áudio do WhatsApp (data:audio/ogg;base64,...)
      const extracted = msg.media_url.split(",")[1];
      if (!extracted) throw new Error("Áudio não possui formato base64 válido.");
      base64Audio = extracted;
      audioFormat = "ogg";
    }

    const mimeType =
      audioFormat === "mp3"
        ? "audio/mpeg"
        : audioFormat === "wav"
          ? "audio/wav"
          : audioFormat === "m4a"
            ? "audio/mp4"
            : "audio/ogg";
    const fileName = `audio.${audioFormat}`;

    let response;

    if (provider === "openrouter") {
      response = await fetch("https://openrouter.ai/api/v1/audio/transcriptions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "openai/whisper-1",
          input_audio: {
            data: base64Audio,
            format: audioFormat,
          },
        }),
      });
    } else {
      const buffer = Buffer.from(base64Audio, "base64");
      const blob = new Blob([buffer], { type: mimeType });
      const formData = new FormData();
      formData.append("file", blob, fileName);

      let baseUrl = "";
      if (provider === "groq") {
        baseUrl = "https://api.groq.com/openai/v1/audio/transcriptions";
        formData.append("model", "whisper-large-v3-turbo");
      } else {
        baseUrl = "https://api.openai.com/v1/audio/transcriptions";
        formData.append("model", "whisper-1");
      }

      formData.append("language", "pt");
      formData.append("response_format", "json");

      response = await fetch(baseUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        body: formData as any,
      });
    }

    if (!response.ok) {
      const err = await response.text();
      console.error("[transcribeAudioAction] API Error:", response.status, err);
      throw new Error(`Falha na API de transcrição: ${response.status}`);
    }

    const apiData = await response.json();
    if (!apiData.text) {
      throw new Error("API retornou resposta sem texto.");
    }

    await supabaseAdmin
      .from("messages")
      .update({ transcription: apiData.text })
      .eq("id", data.messageId);

    return { success: true, text: apiData.text };
  });

export const fixMessageTextAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
      text: z.string().min(1),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertConversationAccess(context.userId, data.conversationId);

    const { userId } = context;

    const { data: conv } = await supabaseAdmin
      .from("conversations")
      .select("contacts(company_id)")
      .eq("id", data.conversationId)
      .single();

    const companyId = conv?.contacts?.company_id;
    if (!companyId) throw new Error("ID da empresa não encontrado.");

    const { data: company } = await supabaseAdmin
      .from("companies")
      .select("ai_settings")
      .eq("id", companyId)
      .single();

    const aiSettings = (company?.ai_settings as any) || {};

    // 1. Resolver o modelo desejado (personalizado > sales coach > chatbot ativo > fallback gpt-4o-mini)
    const resolvedModel = (
      aiSettings.text_correction_model ||
      aiSettings.sales_coach_model ||
      aiSettings.active_chatbot_model ||
      "openai/gpt-4o-mini"
    ).trim();

    // 2. Determinar o provedor configurado
    let configuredEngine = aiSettings.engines?.text;
    if (!configuredEngine || configuredEngine === "same_as_sales_coach") {
      // Usa o mesmo motor do chatbot/sales coach se configurado
      configuredEngine = aiSettings.engines?.chatbot;
    }

    // Lista ordenada de provedores a tentar com fallback automático
    const providerCandidates: ("openrouter" | "openai" | "groq")[] = [];

    if (
      configuredEngine &&
      configuredEngine !== "none" &&
      configuredEngine !== "same_as_sales_coach"
    ) {
      if (configuredEngine === "openrouter" && aiSettings.keys?.openrouter)
        providerCandidates.push("openrouter");
      if (configuredEngine === "openai" && aiSettings.keys?.openai)
        providerCandidates.push("openai");
      if (configuredEngine === "groq" && aiSettings.keys?.groq) providerCandidates.push("groq");
    }

    // Se o modelo especifica prefixo comum do OpenRouter ou se temos chave OpenRouter, colocar OpenRouter na lista
    if (aiSettings.keys?.openrouter && !providerCandidates.includes("openrouter")) {
      providerCandidates.push("openrouter");
    }
    if (aiSettings.keys?.openai && !providerCandidates.includes("openai")) {
      providerCandidates.push("openai");
    }
    if (aiSettings.keys?.groq && !providerCandidates.includes("groq")) {
      providerCandidates.push("groq");
    }

    if (providerCandidates.length === 0) {
      throw new Error("Nenhum provedor de IA com chave configurada para correção de texto.");
    }

    const systemPrompt =
      "Você é um revisor de texto de atendimento ao cliente. Reescreva o texto a seguir corrigindo erros gramaticais, de ortografia e de pontuação. Mantenha o texto amigável, profissional e com a mesma intenção original. Não adicione novas informações nem responda à mensagem, APENAS retorne o texto corrigido. Não coloque aspas no inicio e fim.";

    let correctedText = "";
    let lastError: any = null;

    for (const provider of providerCandidates) {
      try {
        const apiKey = aiSettings.keys?.[provider];
        if (!apiKey) continue;

        if (provider === "openrouter") {
          const modelName = resolvedModel.includes("/") ? resolvedModel : `openai/${resolvedModel}`;
          const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
              "HTTP-Referer": "https://atendi.app",
              "X-Title": "Atendi Chat",
            },
            body: JSON.stringify({
              model: modelName,
              messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: data.text },
              ],
              temperature: 0.2,
            }),
          });

          const json = await response.json();
          if (!response.ok) {
            throw new Error(json.error?.message || `OpenRouter erro HTTP ${response.status}`);
          }
          correctedText = json.choices?.[0]?.message?.content || "";
          if (correctedText) break;
        } else if (provider === "openai") {
          const directModel = resolvedModel.replace(/^openai\//, "");
          const response = await fetch("https://api.openai.com/v1/chat/completions", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: directModel || "gpt-4o-mini",
              messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: data.text },
              ],
              temperature: 0.2,
            }),
          });

          const json = await response.json();
          if (!response.ok) {
            throw new Error(json.error?.message || `OpenAI erro HTTP ${response.status}`);
          }
          correctedText = json.choices?.[0]?.message?.content || "";
          if (correctedText) break;
        } else if (provider === "groq") {
          const groqModel = resolvedModel.includes("llama") ? resolvedModel : "llama3-70b-8192";
          const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: groqModel,
              messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: data.text },
              ],
              temperature: 0.2,
            }),
          });

          const json = await response.json();
          if (!response.ok) {
            throw new Error(json.error?.message || `Groq erro HTTP ${response.status}`);
          }
          correctedText = json.choices?.[0]?.message?.content || "";
          if (correctedText) break;
        }
      } catch (err: any) {
        console.warn(`[fixMessageTextAction] Falha com provedor ${provider}:`, err.message);
        lastError = err;
      }
    }

    if (!correctedText) {
      throw new Error(
        lastError?.message ||
          "Não foi possível corrigir o texto com os provedores de IA configurados.",
      );
    }

    let clean = correctedText.trim();
    clean = clean.replace(/^["'«»“](.*)["'«»”]$/s, "$1").trim();

    return { text: clean || data.text };
  });

export const transcribeCallAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      callId: z.string().uuid(),
    }),
  )
  .handler(async ({ data, context }) => {
    // 1. Buscar o call_log com a recording_url e company_id
    const { data: callLog } = await supabaseAdmin
      .from("call_logs")
      .select("id, recording_url, company_id")
      .eq("id", data.callId)
      .single();

    if (!callLog?.recording_url) {
      throw new Error("Gravação não disponível para esta chamada.");
    }
    await assertCompanyAccess(context.userId, callLog.company_id);

    // 2. Buscar configurações de IA da empresa
    const { data: company } = await supabaseAdmin
      .from("companies")
      .select("ai_settings")
      .eq("id", callLog.company_id)
      .single();

    if (
      !company?.ai_settings?.engines?.transcription ||
      company.ai_settings.engines.transcription === "none"
    ) {
      throw new Error("Transcrição de IA não está habilitada. Configure nas Configurações > IA.");
    }

    const provider = company.ai_settings.engines.transcription;
    const apiKey = company.ai_settings.keys?.[provider as keyof typeof company.ai_settings.keys];

    if (!apiKey) {
      throw new Error(`Nenhuma chave de API configurada para o provedor: ${provider}`);
    }

    // 3. Detectar formato e fazer download
    const urlPath = new URL(callLog.recording_url).pathname.toLowerCase();
    const audioFormat = urlPath.endsWith(".mp3")
      ? "mp3"
      : urlPath.endsWith(".wav")
        ? "wav"
        : urlPath.endsWith(".m4a")
          ? "m4a"
          : "mp3";

    const audioRes = await fetch(callLog.recording_url);
    if (!audioRes.ok) throw new Error(`Falha ao baixar gravação: ${audioRes.status}`);
    const arrayBuffer = await audioRes.arrayBuffer();
    const base64Audio = Buffer.from(arrayBuffer).toString("base64");

    const mimeType =
      audioFormat === "mp3"
        ? "audio/mpeg"
        : audioFormat === "wav"
          ? "audio/wav"
          : audioFormat === "m4a"
            ? "audio/mp4"
            : "audio/ogg";
    const fileName = `audio.${audioFormat}`;

    // 4. Enviar para o Whisper
    let response;
    if (provider === "openrouter") {
      response = await fetch("https://openrouter.ai/api/v1/audio/transcriptions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "openai/whisper-1",
          input_audio: { data: base64Audio, format: audioFormat },
        }),
      });
    } else {
      const buffer = Buffer.from(base64Audio, "base64");
      const blob = new Blob([buffer], { type: mimeType });
      const formData = new FormData();
      formData.append("file", blob, fileName);

      let baseUrl = "";
      if (provider === "groq") {
        baseUrl = "https://api.groq.com/openai/v1/audio/transcriptions";
        formData.append("model", "whisper-large-v3-turbo");
      } else {
        baseUrl = "https://api.openai.com/v1/audio/transcriptions";
        formData.append("model", "whisper-1");
      }
      formData.append("language", "pt");
      formData.append("response_format", "json");

      response = await fetch(baseUrl, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: formData as any,
      });
    }

    if (!response.ok) {
      const err = await response.text();
      console.error("[transcribeCallAction] API Error:", response.status, err);
      throw new Error(`Falha na API de transcrição: ${response.status}`);
    }

    const apiData = await response.json();
    if (!apiData.text) throw new Error("API retornou resposta sem texto.");

    // 5. Salvar no call_log
    await supabaseAdmin
      .from("call_logs")
      .update({ transcription: apiData.text })
      .eq("id", data.callId);

    return { success: true, text: apiData.text };
  });

export const salesCoachAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertConversationAccess(context.userId, data.conversationId);

    const { userId } = context;

    // 1. Obter a empresa da conversa
    const { data: conv } = await supabaseAdmin
      .from("conversations")
      .select("contacts(company_id, name)")
      .eq("id", data.conversationId)
      .single();

    const companyId = conv?.contacts?.company_id;
    if (!companyId) throw new Error("ID da empresa não encontrado.");
    const contactName = conv?.contacts?.name || "Cliente";

    // 2. Obter configurações de IA
    const { data: company } = await supabaseAdmin
      .from("companies")
      .select("ai_settings")
      .eq("id", companyId)
      .single();

    const aiSettings = (company?.ai_settings as any) || {};
    let provider = aiSettings.engines?.chatbot || aiSettings.engines?.text;

    if (!provider || provider === "none") {
      if (aiSettings.keys?.openai) provider = "openai";
      else if (aiSettings.keys?.openrouter) provider = "openrouter";
      else if (aiSettings.keys?.groq) provider = "groq";
    }

    if (!provider || provider === "none") {
      throw new Error("Geração de IA não está habilitada.");
    }

    const apiKey = aiSettings.keys?.[provider];

    if (!apiKey) {
      throw new Error(`Nenhuma chave de API configurada para o provedor: ${provider}`);
    }

    // 3. Obter últimas mensagens
    const { data: messages } = await supabaseAdmin
      .from("messages")
      .select("content, sender_type, media_type")
      .eq("conversation_id", data.conversationId)
      .order("created_at", { ascending: false })
      .limit(15);

    if (!messages || messages.length === 0) {
      throw new Error("Nenhuma mensagem para analisar.");
    }

    const formattedHistory = messages
      .reverse()
      .map((m) => {
        const role = m.sender_type === "contact" ? contactName : "Vendedor";
        const text = m.media_type === "text" ? m.content : `[Mídia: ${m.media_type}]`;
        return `${role}: ${text}`;
      })
      .join("\n");

    const playbookSummary = await getCompanyPlaybookSummary(companyId);
    const { getCompanyKnowledgeSummaryForCoach } = await import("@/lib/server/ai-context-builder");
    const companyKnowledgeSummary = await getCompanyKnowledgeSummaryForCoach(companyId);

    let systemPrompt = aiSettings.sales_coach_prompt || "Você é um treinador de vendas de elite.";
    if (companyKnowledgeSummary) {
      systemPrompt += `\n\n=== BASE OFICIAL ÚNICA DA EMPRESA & CAMPANHAS VIGENTES ===\n${companyKnowledgeSummary}`;
    }
    if (playbookSummary) {
      systemPrompt += `\n\n${playbookSummary}\n\nIMPORTANTE: Avalie se o atendimento do vendedor seguiu os procedimentos, explicações e regras oficiais do Playbook da empresa acima. Identifique se o vendedor deixou de usar os argumentos e benefícios oficiais da empresa.`;
    }
    systemPrompt += `
    
Abaixo está o histórico recente da conversa. Analise o atendimento e gere uma tabela de análise estruturada em Markdown com exatamente as seguintes colunas: Item, Avaliação, e Trechos de Referência.
Avalie rigorosamente: 1. Abertura, 2. Descoberta de necessidades, 3. Comunicação, 4. Técnicas de vendas, 5. Oportunidades perdidas, 6. Erros encontrados.
Depois, adicione "7. Notas (0-10)" para: Empatia, Qualificação, Comunicação, Persuasão, Condução, e Nota Geral.
Por fim, adicione "8. Sugestões de melhoria" em bullet points e "9. Resumo executivo".
Responda APENAS com o texto da tabela em markdown e nada mais.`;

    systemPrompt += `\n\nHistórico:\n\n${formattedHistory}`;

    let suggestion = "";

    try {
      const customModel = aiSettings.sales_coach_model;
      if (provider === "openai") {
        const response = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: customModel || "gpt-4o-mini",
            messages: [{ role: "system", content: systemPrompt }],
          }),
        });
        if (!response.ok) throw new Error(`OpenAI Erro: ${response.status}`);
        const json = await response.json();
        suggestion = json.choices[0].message.content;
      } else if (provider === "groq") {
        const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: customModel || "llama3-70b-8192",
            messages: [{ role: "system", content: systemPrompt }],
          }),
        });
        if (!response.ok) throw new Error(`Groq Erro: ${response.status}`);
        const json = await response.json();
        suggestion = json.choices[0].message.content;
      } else if (provider === "openrouter") {
        const model = customModel || aiSettings.active_chatbot_model || "openai/gpt-oss-120b:free";
        const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: model,
            messages: [{ role: "system", content: systemPrompt }],
          }),
        });
        if (!response.ok) {
          const errText = await response.text();
          throw new Error(`OpenRouter Erro: ${response.status} - ${errText}`);
        }
        const json = await response.json();
        suggestion = json.choices[0].message.content;
      }
    } catch (e: any) {
      console.error("[salesCoachAction] Error:", e);
      throw new Error(`Falha ao gerar análise: ${e.message}`);
    }

    // 4. Salvar Análise no Banco
    const { error: insertError } = await supabaseAdmin.from("sales_coach_analyses").insert({
      conversation_id: data.conversationId,
      company_id: companyId,
      analysis_markdown: suggestion,
      created_by: userId,
    });

    if (insertError) {
      console.error("Erro ao salvar análise:", insertError);
    }

    return { success: true, suggestion: suggestion.trim() };
  });

export const salesCoachSuggestAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertConversationAccess(context.userId, data.conversationId);

    const { userId } = context;

    // 1. Obter a empresa e o último relatório
    const { data: conv } = await supabaseAdmin
      .from("conversations")
      .select("contacts(company_id, name)")
      .eq("id", data.conversationId)
      .single();

    const companyId = conv?.contacts?.company_id;
    if (!companyId) throw new Error("ID da empresa não encontrado.");
    const contactName = conv?.contacts?.name || "Cliente";

    const { data: latestAnalysis } = await supabaseAdmin
      .from("sales_coach_analyses")
      .select("analysis_markdown")
      .eq("conversation_id", data.conversationId)
      .order("created_at", { ascending: false })
      .limit(1)
      .single();

    if (!latestAnalysis) {
      throw new Error("Nenhuma análise encontrada. Gere a análise primeiro.");
    }

    // 2. Obter configurações de IA
    const { data: company } = await supabaseAdmin
      .from("companies")
      .select("ai_settings")
      .eq("id", companyId)
      .single();

    const aiSettings = (company?.ai_settings as any) || {};
    let provider = aiSettings.engines?.chatbot || aiSettings.engines?.text;

    if (!provider || provider === "none") {
      if (aiSettings.keys?.openai) provider = "openai";
      else if (aiSettings.keys?.openrouter) provider = "openrouter";
      else if (aiSettings.keys?.groq) provider = "groq";
    }

    if (!provider || provider === "none") {
      throw new Error("Geração de IA não está habilitada.");
    }

    const apiKey = aiSettings.keys?.[provider];
    if (!apiKey) throw new Error(`Nenhuma chave de API configurada para o provedor: ${provider}`);

    // 3. Obter últimas mensagens
    const { data: messages } = await supabaseAdmin
      .from("messages")
      .select("content, sender_type, media_type")
      .eq("conversation_id", data.conversationId)
      .order("created_at", { ascending: false })
      .limit(5);

    const formattedHistory = (messages || [])
      .reverse()
      .map((m) => {
        const role = m.sender_type === "contact" ? contactName : "Vendedor";
        const text = m.media_type === "text" ? m.content : `[Mídia: ${m.media_type}]`;
        return `${role}: ${text}`;
      })
      .join("\n");

    const playbookSummary = await getCompanyPlaybookSummary(companyId);

    let systemPrompt =
      "Você é um treinador de vendas tático. Baseado na análise do atendimento e nas últimas mensagens abaixo, dê uma instrução RÁPIDA, TÁTICA e DIRETA para o vendedor sobre o que ele deve fazer agora.\n\n";
    if (playbookSummary) {
      systemPrompt += `${playbookSummary}\n\nDIRETRIZ OBRIGATÓRIA: Em "💬 Sugestão de fala", utilize EXATAMENTE os nomes dos procedimentos, diferenciais, formas de pagamento e argumentos oficiais da empresa listados no Playbook acima.\n\n`;
    }
    systemPrompt +=
      'Sua resposta deve obrigatoriamente seguir este formato em Markdown:\n**🎯 Objetivo:** [Qual o objetivo da próxima mensagem]\n**💡 Estratégia:** [Qual técnica de vendas usar]\n**💬 Sugestão de fala:** "[Uma ou duas frases bem curtas e naturais para o vendedor enviar]"\n\nNão escreva NADA fora desse formato.\n\n';
    systemPrompt += `=== ANÁLISE ===\n${latestAnalysis.analysis_markdown}\n\n`;
    systemPrompt += `=== ÚLTIMAS MENSAGENS ===\n${formattedHistory}`;

    let suggestion = "";

    try {
      const customModel = aiSettings.sales_coach_model;
      if (provider === "openai") {
        const response = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: customModel || "gpt-4o-mini",
            messages: [{ role: "system", content: systemPrompt }],
          }),
        });
        if (!response.ok) throw new Error(`OpenAI Erro: ${response.status}`);
        const json = await response.json();
        suggestion = json.choices[0].message.content;
      } else if (provider === "groq") {
        const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: customModel || "llama3-70b-8192",
            messages: [{ role: "system", content: systemPrompt }],
          }),
        });
        if (!response.ok) throw new Error(`Groq Erro: ${response.status}`);
        const json = await response.json();
        suggestion = json.choices[0].message.content;
      } else if (provider === "openrouter") {
        const model = customModel || aiSettings.active_chatbot_model || "openai/gpt-oss-120b:free";
        const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: model,
            messages: [{ role: "system", content: systemPrompt }],
          }),
        });
        if (!response.ok) {
          const errText = await response.text();
          throw new Error(`OpenRouter Erro: ${response.status} - ${errText}`);
        }
        const json = await response.json();
        suggestion = json.choices[0].message.content;
      }
    } catch (e: any) {
      console.error("[salesCoachSuggestAction] Error:", e);
      throw new Error(`Falha ao gerar sugestão: ${e.message}`);
    }

    return { success: true, text: suggestion.trim() };
  });

// ============================================================================
// LIVE SALES COACH COPILOT (CO-PILOTO DE VENDAS AO VIVO EM TEMPO REAL)
// ============================================================================

export interface LiveSalesCoachData {
  score: number;
  score_breakdown: {
    empatia: number;
    investigacao: number;
    playbook: number;
    conducao: number;
  };
  funnel_steps: Array<{
    id: string;
    title: string;
    status: "completed" | "in_progress" | "pending";
    description?: string;
  }>;
  current_step_id?: string;
  current_stage_technique?: string;
  current_stage_checklist?: Array<{
    id: string;
    label: string;
    done: boolean;
    required?: boolean;
  }>;
  current_stage_forbidden?: string[];
  fast_track_active?: boolean;
  tactical_suggestion: {
    objective: string;
    strategy: string;
    suggested_speech: string;
  };
  suggested_quick_message?: {
    shortcut: string;
    name?: string | null;
    required?: boolean;
  } | null;
  live_corrections: Array<{
    severity: "warning" | "tip" | "danger";
    message: string;
  }>;
  system_actions: Array<{
    type: "set_name" | "set_source" | "set_unit" | "create_opportunity" | "create_task";
    label: string;
    description?: string;
    payload: Record<string, any>;
    applied?: boolean;
    needs_input?: boolean;
  }>;
  facts_memory: {
    conversation_summary?: string | null;
    procedures_interested: string[];
    client_pain_points: string[];
    budget_or_price_mentioned?: string | null;
    preferred_days_or_unit?: string | null;
    current_objection?: string | null;
  };
  buying_signal?: {
    detected: boolean;
    label?: string | null;
  };
  detected_intent?: {
    id: ClientIntentId;
    label: string;
    summary?: string | null;
    hours_since_last_message?: number;
  };
  discovery_checklist?: DiscoveryChecklistItem[];
  token_usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    model?: string;
  };
  last_analyzed_message_id?: string;
  awaiting_first_reply?: boolean;
}

export type SalesCoachFunnelStepConfig = SalesFunnelStepConfig;
export const DEFAULT_SALES_COACH_FUNNEL_STEPS: SalesFunnelStepConfig[] = DEFAULT_SALES_FUNNEL_STEPS;

function resolveSalesCoachFunnelSteps(aiSettings: any): SalesFunnelStepConfig[] {
  return normalizeSalesFunnelSteps(aiSettings?.sales_coach_funnel_steps);
}

function hasRealContactName(name?: string | null): boolean {
  if (!name) return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (["cliente", "lead", "desconhecido", "sem nome", "contato", "novo contato"].includes(lower)) {
    return false;
  }
  const lettersOnly = trimmed.replace(/[^a-zA-ZÀ-ÿ]/g, "");
  return lettersOnly.length >= 2;
}

function isGenericAgentName(name?: string | null): boolean {
  if (!name) return true;
  const lower = name.trim().toLowerCase();
  return [
    "admin",
    "administrador",
    "suporte",
    "atendimento",
    "vendedora",
    "vendedor",
    "equipe",
    "sistema",
    "teste",
  ].includes(lower);
}

function syncChecklistWithDbState(params: {
  actions: LiveSalesCoachData["system_actions"];
  contactHasRealName: boolean;
  hasSource: boolean;
  hasUnit: boolean;
  hasMultipleUnits: boolean;
  hasOpenOpp: boolean;
}): LiveSalesCoachData["system_actions"] {
  const { actions, contactHasRealName, hasSource, hasUnit, hasMultipleUnits, hasOpenOpp } = params;

  const synced = (actions || []).map((act) => {
    if (act.applied) return act;
    if (act.type === "set_name" && contactHasRealName) return { ...act, applied: true };
    if (act.type === "set_source" && hasSource) return { ...act, applied: true };
    if (act.type === "set_unit" && hasUnit) return { ...act, applied: true };
    if (act.type === "create_opportunity" && hasOpenOpp) return { ...act, applied: true };
    return act;
  });

  // Garante que pendências reais do cadastro sempre apareçam no checklist
  if (!contactHasRealName && !synced.some((a) => a.type === "set_name")) {
    synced.unshift({
      type: "set_name",
      label: "Perguntar e salvar nome",
      description: "Contato sem nome real cadastrado (apenas número ou emoji).",
      payload: {},
      needs_input: true,
      applied: false,
    });
  }

  if (!hasSource && !synced.some((a) => a.type === "set_source")) {
    synced.push({
      type: "set_source",
      label: "Preencher origem do lead",
      description: "Origem do lead ainda não informada no cadastro.",
      payload: {},
      needs_input: true,
      applied: false,
    });
  }

  if (hasMultipleUnits && !hasUnit && !synced.some((a) => a.type === "set_unit")) {
    synced.push({
      type: "set_unit",
      label: "Vincular unidade",
      description: "Contato ainda sem unidade definida.",
      payload: {},
      needs_input: true,
      applied: false,
    });
  }

  return synced;
}

const PT_STOPWORDS = new Set([
  "que",
  "para",
  "com",
  "uma",
  "por",
  "mais",
  "como",
  "esta",
  "esse",
  "essa",
  "isso",
  "aqui",
  "ola",
  "bom",
  "dia",
  "tarde",
  "noite",
  "tudo",
  "bem",
  "quero",
  "saber",
  "sobre",
  "gostaria",
  "pode",
  "voce",
  "voces",
  "tenho",
  "estou",
  "muito",
  "obrigada",
  "obrigado",
  "favor",
  "qual",
  "quais",
  "onde",
  "quando",
]);

function extractSearchTokens(text: string): string[] {
  if (!text) return [];
  const normalized = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ");
  const tokens = normalized.split(/\s+/).filter((w) => w.length >= 3 && !PT_STOPWORDS.has(w));
  return Array.from(new Set(tokens));
}

function normalizeForMatch(text: string): string {
  return (text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function buildFocusedPlaybookContext(
  procedures: any[],
  queryTokens: string[],
  includePricingAndObjections: boolean,
): string {
  if (!procedures || procedures.length === 0) return "";

  const scored = procedures.map((proc) => {
    const titleNorm = normalizeForMatch(proc.title || "");
    const keyPointsNorm = normalizeForMatch((proc.key_points || []).join(" "));
    const audienceNorm = normalizeForMatch(proc.target_audience || "");
    const contentNorm = normalizeForMatch(proc.content || "");

    let score = 0;
    for (const token of queryTokens) {
      if (titleNorm.includes(token)) score += 5;
      if (keyPointsNorm.includes(token) || audienceNorm.includes(token)) score += 3;
      if (contentNorm.includes(token)) score += 1;
    }

    if (proc.category === "policy") score += 1.5;
    if (
      includePricingAndObjections &&
      (proc.category === "pricing" || proc.category === "objection_script")
    ) {
      score += 2;
    }

    return { proc, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const topMatched = scored.filter((s) => s.score >= 1).slice(0, 5);

  if (topMatched.length === 0) {
    // Nenhum tema específico citado ainda: envia apenas o índice de títulos (economiza ~90% de tokens)
    const titles = procedures
      .slice(0, 12)
      .map((p) => p.title)
      .join(", ");
    return `Temas disponíveis no Playbook da empresa: ${titles}.`;
  }

  return topMatched
    .map(({ proc }) => {
      const content = String(proc.content || "").trim();
      const shortContent = content.length > 520 ? `${content.slice(0, 520)}...` : content;
      const kp =
        Array.isArray(proc.key_points) && proc.key_points.length > 0
          ? ` | Pontos-chave: ${proc.key_points.slice(0, 4).join("; ")}`
          : "";
      return `• [${proc.category || "procedure"}] ${proc.title}: ${shortContent}${kp}`;
    })
    .join("\n");
}

function buildFocusedCatalogContext(
  packages: any[],
  queryTokens: string[],
  showFullPricing: boolean,
): string {
  if (!packages || packages.length === 0) return "";

  const scored = packages.map((pkg) => {
    const nameNorm = normalizeForMatch(pkg.name || "");
    const areasNorm = normalizeForMatch((pkg.areas || []).join(" "));
    const catNorm = normalizeForMatch(pkg.category || "");
    let score = 0;
    for (const token of queryTokens) {
      if (nameNorm.includes(token)) score += 5;
      if (areasNorm.includes(token)) score += 4;
      if (catNorm.includes(token)) score += 2;
    }
    if (pkg.strategic_role === "intermediate") score += 0.5;
    return { pkg, score };
  });

  scored.sort((a, b) => b.score - a.score);

  if (!showFullPricing) {
    const names = scored
      .slice(0, 8)
      .map(({ pkg }) => pkg.name)
      .join(", ");
    return `Pacotes disponíveis (não cite preços ainda a menos que o cliente peça): ${names}.`;
  }

  return scored
    .slice(0, 6)
    .map(({ pkg }) => {
      const parts = [`- ${pkg.name}`];
      if (pkg.strategic_role) parts.push(`[${pkg.strategic_role}]`);
      if (pkg.installment_text) parts.push(`Parcelado: ${pkg.installment_text}`);
      else if (pkg.installment_value) {
        parts.push(`Parcelado: 12x R$ ${Number(pkg.installment_value).toFixed(2)}`);
      }
      if (pkg.cash_price) parts.push(`À vista: R$ ${Number(pkg.cash_price).toFixed(2)}`);
      if (pkg.bonus_gift) parts.push(`Bônus: ${pkg.bonus_gift}`);
      if (pkg.sales_pitch) parts.push(`Dica: ${pkg.sales_pitch}`);
      return parts.join(" | ");
    })
    .join("\n");
}

function normalizeQuickMessageText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[*_~`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function resolveQuickMessageTemplate(
  rawContent: string,
  vars: {
    clientName: string;
    hasRealClientName: boolean;
    agentName: string;
    companyName: string;
    unitName: string;
    phone: string;
  },
): string {
  const now = new Date();
  const hourBr = Number(
    new Intl.DateTimeFormat("pt-BR", {
      hour: "numeric",
      hour12: false,
      timeZone: "America/Sao_Paulo",
    }).format(now),
  );
  const saudacao = hourBr < 12 ? "bom dia" : hourBr < 18 ? "boa tarde" : "boa noite";
  const firstName = vars.hasRealClientName ? vars.clientName.trim().split(/\s+/)[0] : "";
  const fullName = vars.hasRealClientName ? vars.clientName.trim() : "";

  let resolved = rawContent;

  if (!vars.hasRealClientName) {
    // Remove prefixo "{{cliente}}, " ou "{{primeiro_nome}}, " com elegância e capitaliza a próxima palavra
    resolved = resolved.replace(
      /\{\{\s*(cliente|primeiro_nome)\s*\}\}\s*[,!.:;-]*\s*([a-zà-ÿ])/gi,
      (_, _varName, nextChar: string) => nextChar.toUpperCase(),
    );
  }

  const replacements: Record<string, string> = {
    cliente: fullName,
    primeiro_nome: firstName,
    atendente: vars.agentName,
    saudacao,
    empresa: vars.companyName,
    unidade: vars.unitName,
    telefone: vars.phone,
    data: now.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }),
    hora: now.toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "America/Sao_Paulo",
    }),
  };

  resolved = resolved.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) => {
    const val = replacements[key.toLowerCase()];
    return val !== undefined ? val : match;
  });

  return resolved.replace(/[ \t]{2,}/g, " ").trim();
}

function detectQuickMessageInHistory(
  qm: { shortcut: string; name?: string | null; content: string },
  chronologicalMessages: Array<{
    sender_type: string;
    media_type?: string | null;
    content?: string | null;
    transcription?: string | null;
  }>,
): { sent: boolean; clientRepliedAfter: boolean; sentAtIdx: number } {
  const templateLines = qm.content
    .split(/\r?\n/)
    .map((line) =>
      normalizeQuickMessageText(
        line
          .replace(/\{\{[^}]+\}\}/g, "")
          .replace(/^[-•*\d.)\s]+/, ""),
      ),
    )
    .filter((line) => line.length >= 12);

  const shortcutNorm = normalizeQuickMessageText(qm.shortcut);
  const isHealthQuestionnaire =
    shortcutNorm.includes("preavaliacao") ||
    shortcutNorm.includes("saude") ||
    shortcutNorm.includes("anamnese");
  const isRegistration =
    shortcutNorm.includes("cadastro") || shortcutNorm.includes("dados");

  let sentAtIdx = -1;

  for (let i = 0; i < chronologicalMessages.length; i++) {
    const msg = chronologicalMessages[i];
    if (msg.sender_type !== "agent") continue;
    const rawMsgText =
      msg.media_type === "text" || !msg.media_type
        ? msg.content || ""
        : msg.transcription || msg.content || "";
    const msgNorm = normalizeQuickMessageText(rawMsgText);
    if (!msgNorm) continue;

    let matched = false;
    if (templateLines.length > 0) {
      const hits = templateLines.filter((phrase) => msgNorm.includes(phrase)).length;
      const threshold = templateLines.length <= 3 ? Math.max(1, Math.ceil(templateLines.length * 0.5)) : 2;
      if (hits >= threshold) {
        matched = true;
      }
    }

    // Fallback semântico caso a vendedora tenha enviado levemente editado
    if (!matched && isHealthQuestionnaire) {
      const healthSignals = [
        "acompanhamento medico",
        "problemas hormonais",
        "ovario policistico",
        "doenca autoimune",
        "acido na pele",
        "gestante ou amamentando",
        "uso de algum medicamento",
        "pre-avaliacao",
      ].filter((sig) => msgNorm.includes(sig)).length;
      if (healthSignals >= 2) matched = true;
    }

    if (!matched && isRegistration) {
      const regSignals = [
        "nome completo",
        "cpf",
        "endereco completo",
        "cep",
        "data de nascimento",
        "forma de pagamento",
      ].filter((sig) => msgNorm.includes(sig)).length;
      if (regSignals >= 3) matched = true;
    }

    if (matched) {
      sentAtIdx = i;
      break;
    }
  }

  if (sentAtIdx === -1) {
    return { sent: false, clientRepliedAfter: false, sentAtIdx: -1 };
  }

  const clientRepliedAfter = chronologicalMessages
    .slice(sentAtIdx + 1)
    .some((m) => m.sender_type === "contact");

  return { sent: true, clientRepliedAfter, sentAtIdx };
}

function detectSkippedRequiredQuickMessageWarning(
  statuses: RequiredQuickMessageStatus[],
  chronologicalMessages: Array<{
    sender_type: string;
    media_type?: string | null;
    content?: string | null;
    transcription?: string | null;
  }>,
): string | null {
  if (statuses.length === 0) return null;
  const firstPendingIdx = statuses.findIndex((s) => !s.sent);
  if (firstPendingIdx === -1) return null;

  const firstPending = statuses[firstPendingIdx];
  const anyLaterSent = statuses.slice(firstPendingIdx + 1).some((s) => s.sent);

  const agentSentPaymentOrClosingLink = chronologicalMessages.some((m) => {
    if (m.sender_type !== "agent") return false;
    const text = normalizeQuickMessageText(m.content || m.transcription || "");
    if (!text) return false;
    return /link\s+(de\s+pagamento|do\s+(seu\s+)?contrato|para\s+pagamento)|chave\s+pix|segue\s+o\s+(pix|link\s+para\s+fechar)|agenda\.esteticaelaser\.com\.br/i.test(
      text,
    );
  });

  if (anyLaterSent || agentSentPaymentOrClosingLink) {
    return `Aviso: a mensagem rápida obrigatória ${firstPending.shortcut} (${firstPending.name}) ainda não foi enviada nesta conversa. Lembre-se de enviá-la antes do cadastro/fechamento.`;
  }

  return null;
}

export const liveSalesCoachAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
      forceRefresh: z.boolean().optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertConversationAccess(context.userId, data.conversationId);
    const { userId } = context;

    // 1. Obter conversa, contato e empresa
    const { data: conv, error: convErr } = await supabaseAdmin
      .from("conversations")
      .select(
        `
        id,
        status,
        unit_id,
        sales_state,
        whatsapp_instance_id,
        contacts(
          id,
          company_id,
          name,
          phone,
          source,
          source_details,
          unit_id,
          units(name)
        )
      `,
      )
      .eq("id", data.conversationId)
      .single();

    if (convErr || !conv) throw new Error("Conversa não encontrada.");

    const contact = (conv as any).contacts;
    const companyId = contact?.company_id;
    if (!companyId) throw new Error("ID da empresa não encontrado.");
    const contactName = contact?.name || "Cliente";

    // 2. Obter configurações de IA da empresa, perfil da vendedora e últimas mensagens em paralelo
    const [companyRes, messagesRes, sellerProfileRes] = await Promise.all([
      supabaseAdmin
        .from("companies")
        .select("id, name, ai_settings, custom_variables")
        .eq("id", companyId)
        .single(),
      supabaseAdmin
        .from("messages")
        .select("id, content, sender_type, media_type, created_at, is_internal, transcription")
        .eq("conversation_id", data.conversationId)
        .eq("is_internal", false)
        .neq("sender_type", "system")
        .order("created_at", { ascending: false })
        .limit(50),
      supabaseAdmin.from("profiles").select("name").eq("id", userId).maybeSingle(),
    ]);

    const company = companyRes.data;
    const aiSettings = (company?.ai_settings as any) || {};
    const configuredFunnelSteps = resolveSalesCoachFunnelSteps(aiSettings);
    const messages = messagesRes.data;
    const sellerFirstName = sellerProfileRes.data?.name?.trim().split(/\s+/)[0] || "Vendedora";
    const contactHasRealName = hasRealContactName(contact?.name);
    const safeContactGreetingName = contactHasRealName ? contactName : "";
    const sellerSelfIntro = isGenericAgentName(sellerFirstName)
      ? `da equipe ${company?.name || ""}`.trim()
      : `${sellerFirstName}${company?.name ? ` da ${company.name}` : ""}`;

    if (!messages || messages.length === 0) {
      // Conversa recém-criada sem mensagens: orienta como iniciar a venda usando as etapas configuradas
      const initialActions = syncChecklistWithDbState({
        actions: [],
        contactHasRealName,
        hasSource: !!contact?.source,
        hasUnit: !!(contact?.unit_id || conv.unit_id),
        hasMultipleUnits: false,
        hasOpenOpp: false,
      });

      const firstStep = configuredFunnelSteps[0];
      const initialGuidance: LiveSalesCoachData = {
        score: 10,
        score_breakdown: { empatia: 10, investigacao: 10, playbook: 10, conducao: 10 },
        funnel_steps: configuredFunnelSteps.map((step, idx) => ({
          id: step.id,
          title: step.title,
          status: idx === 0 ? "in_progress" : "pending",
          description: step.description,
        })),
        current_step_id: firstStep?.id || "step_1",
        current_stage_technique: firstStep?.sales_technique || "Rapport + Espelhamento",
        current_stage_checklist: (firstStep?.checklist || []).map((item) => ({
          id: item.id,
          label: item.label,
          done: item.id.includes("nome") ? contactHasRealName : false,
          required: item.required !== false,
        })),
        current_stage_forbidden: firstStep?.forbidden_actions || [],
        fast_track_active: false,
        tactical_suggestion: {
          objective: contactHasRealName
            ? `${sellerFirstName}, apresente-se e dê as boas-vindas para ${safeContactGreetingName}.`
            : `${sellerFirstName}, apresente-se, acolha o contato e pergunte o nome do cliente.`,
          strategy: firstStep?.sales_technique || "Apresentação + acolhimento + descoberta inicial",
          suggested_speech: contactHasRealName
            ? `Olá, ${safeContactGreetingName}! Tudo bem? Aqui é ${sellerSelfIntro}. Como posso te ajudar hoje?`
            : `Olá! Tudo bem? Aqui é ${sellerSelfIntro}. Qual é o seu nome e como posso te ajudar hoje?`,
        },
        live_corrections: [],
        system_actions: initialActions,
        facts_memory: {
          procedures_interested: [],
          client_pain_points: [],
          budget_or_price_mentioned: null,
          preferred_days_or_unit: null,
          current_objection: null,
        },
        awaiting_first_reply: true,
      };

      return {
        success: true,
        cached: false,
        data: initialGuidance,
        lastAnalyzedAt: new Date().toISOString(),
      };
    }

    const latestMessageId = messages[0].id;

    // 3. Obter última análise salva no banco de dados (Cache)
    const { data: latestAnalysis } = await supabaseAdmin
      .from("sales_coach_analyses")
      .select("id, structured_data, last_message_id, created_at")
      .eq("conversation_id", data.conversationId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    // CACHE INTELIGENTE: Se não for forçado e a última mensagem for idêntica, retorna cache instantâneo
    // sincronizando o status de conclusão e pendências reais dos checklists com o banco!
    if (
      !data.forceRefresh &&
      latestAnalysis?.structured_data &&
      latestAnalysis.last_message_id === latestMessageId
    ) {
      const cachedData = latestAnalysis.structured_data as LiveSalesCoachData;

      const [oppCheckRes, unitCountRes] = await Promise.all([
        contact?.id
          ? supabaseAdmin
              .from("opportunities")
              .select("id")
              .eq("contact_id", contact.id)
              .eq("status", "open")
              .limit(1)
          : Promise.resolve({ data: [] }),
        supabaseAdmin
          .from("units")
          .select("id", { count: "exact", head: true })
          .eq("company_id", companyId)
          .eq("active", true),
      ]);

      const hasOpenOpp = !!((oppCheckRes as any).data && (oppCheckRes as any).data.length > 0);
      const hasMultipleUnits = ((unitCountRes as any).count || 0) > 1;

      const syncedActions = syncChecklistWithDbState({
        actions: cachedData.system_actions || [],
        contactHasRealName,
        hasSource: !!contact?.source,
        hasUnit: !!(contact?.unit_id || conv.unit_id),
        hasMultipleUnits,
        hasOpenOpp,
      });

      // Hidrata campos do novo formato caso a análise em cache seja anterior à atualização (0 tokens)
      const cachedActiveIdx = (() => {
        const steps = cachedData.funnel_steps || [];
        const inProg = steps.findIndex((s) => s.status === "in_progress");
        if (inProg !== -1) return inProg;
        const firstPending = steps.findIndex((s) => s.status === "pending");
        if (firstPending !== -1) return firstPending;
        return Math.max(0, steps.length - 1);
      })();
      const cachedStepCfg = configuredFunnelSteps[cachedActiveIdx] || configuredFunnelSteps[0];
      const savedDoneSet = new Set(
        Array.isArray((conv as any).sales_state?.completed_checklist_ids)
          ? (conv as any).sales_state.completed_checklist_ids
          : [],
      );
      const hydratedChecklist =
        Array.isArray(cachedData.current_stage_checklist) &&
        cachedData.current_stage_checklist.length > 0
          ? cachedData.current_stage_checklist
          : (cachedStepCfg?.checklist || []).map((item) => ({
              id: item.id,
              label: item.label,
              required: item.required !== false,
              done: savedDoneSet.has(item.id),
            }));

      return {
        success: true,
        cached: true,
        data: {
          ...cachedData,
          current_step_id: cachedData.current_step_id || cachedStepCfg?.id,
          current_stage_technique:
            cachedData.current_stage_technique ||
            cachedStepCfg?.sales_technique ||
            cachedData.tactical_suggestion?.strategy,
          current_stage_checklist: hydratedChecklist,
          current_stage_forbidden:
            cachedData.current_stage_forbidden || cachedStepCfg?.forbidden_actions || [],
          system_actions: syncedActions,
        },
        lastAnalyzedAt: latestAnalysis.created_at,
      };
    }

    // 4. Resolver motor e chave de IA da empresa
    let provider =
      aiSettings.engines?.sales_coach || aiSettings.engines?.chatbot || aiSettings.engines?.text;
    let apiKey = provider && provider !== "none" ? aiSettings.keys?.[provider] : null;

    // Se o provedor primário não tem chave válida, busca qualquer provedor configurado
    if (!apiKey) {
      if (aiSettings.keys?.openai) {
        provider = "openai";
        apiKey = aiSettings.keys.openai;
      } else if (aiSettings.keys?.openrouter) {
        provider = "openrouter";
        apiKey = aiSettings.keys.openrouter;
      } else if (aiSettings.keys?.groq) {
        provider = "groq";
        apiKey = aiSettings.keys.groq;
      } else if (process.env.OPENAI_API_KEY) {
        provider = "openai";
        apiKey = process.env.OPENAI_API_KEY;
      } else if (process.env.OPENROUTER_API_KEY) {
        provider = "openrouter";
        apiKey = process.env.OPENROUTER_API_KEY;
      } else if (process.env.GROQ_API_KEY) {
        provider = "groq";
        apiKey = process.env.GROQ_API_KEY;
      }
    }

    if (!provider || !apiKey) {
      throw new Error(
        "Nenhuma chave de IA configurada. Configure OpenAI, OpenRouter ou Groq em Configurações > IA.",
      );
    }

    // 5. Coletar unidades e etapas do funil para sugestões automáticas precisas
    const { data: compPipelines } = await supabaseAdmin
      .from("pipelines")
      .select("id")
      .eq("company_id", companyId);
    const pipeIds = (compPipelines || []).map((p) => p.id);

    const configuredRequiredShortcuts = Array.from(
      new Set(
        configuredFunnelSteps.flatMap((s) => s.required_quick_messages || []),
      ),
    );

    const [
      unitsRes,
      stagesRes,
      existingOppsRes,
      packagesRes,
      playbookProcsRes,
      requiredQuickMessagesRes,
    ] = await Promise.all([
      supabaseAdmin
        .from("units")
        .select("id, name")
        .eq("company_id", companyId)
        .eq("active", true),
      pipeIds.length > 0
        ? supabaseAdmin
            .from("pipeline_stages")
            .select("id, name")
            .in("pipeline_id", pipeIds)
            .order("order", { ascending: true })
        : Promise.resolve({ data: [] }),
      contact?.id
        ? supabaseAdmin
            .from("opportunities")
            .select("id, title, value, status, stage_id, pipeline_stages(name)")
            .eq("contact_id", contact.id)
            .eq("status", "open")
            .limit(1)
        : Promise.resolve({ data: [] }),
      supabaseAdmin
        .from("company_services_packages")
        .select(
          "name, category, areas, strategic_role, sessions_count, anchor_price, installment_text, installment_value, cash_price, bonus_gift, sales_pitch",
        )
        .eq("company_id", companyId)
        .eq("is_active", true)
        .order("order_index", { ascending: true })
        .limit(30),
      supabaseAdmin
        .from("sales_playbook_procedures")
        .select("title, category, content, key_points, target_audience")
        .eq("company_id", companyId)
        .eq("is_active", true)
        .order("created_at", { ascending: true }),
      configuredRequiredShortcuts.length > 0
        ? supabaseAdmin
            .from("quick_messages")
            .select("id, name, shortcut, content")
            .eq("company_id", companyId)
            .limit(100)
        : Promise.resolve({ data: [] }),
    ]);

    const companyUnits = unitsRes.data || [];
    const pipelineStages = ((stagesRes as any).data || []).map((s: any) => ({
      id: s.id,
      name: s.name,
    }));
    const openOpp = (existingOppsRes as any).data?.[0];
    const activePackages = ((packagesRes as any).data || []) as any[];
    const activePlaybookProcs = ((playbookProcsRes as any).data || []) as any[];
    const quickMessagesMap = new Map<
      string,
      { id: string; name: string; shortcut: string; content: string }
    >(
      (((requiredQuickMessagesRes as any).data || []) as any[])
        .filter((qm) => qm && qm.shortcut && qm.content)
        .map((qm) => [
          String(qm.shortcut).trim().toLowerCase(),
          {
            id: qm.id,
            name: String(qm.name || qm.shortcut).trim(),
            shortcut: String(qm.shortcut).trim(),
            content: String(qm.content),
          },
        ]),
    );
    const salesStrategy = ((company as any)?.custom_variables as any)?.sales_strategy || null;

    // 6. Leitura COMPLETA da conversa (até 50 msgs compactadas) para julgamento real + condução dinâmica
    const contactMsgCount = messages.filter((m) => m.sender_type === "contact").length;
    const agentMsgCount = messages.filter((m) => m.sender_type === "agent").length;
    const sellerAddressName = isGenericAgentName(sellerFirstName) ? "" : sellerFirstName;

    const fullConversationChronological = [...messages].reverse();
    const totalMsgs = fullConversationChronological.length;
    const formattedHistory = fullConversationChronological
      .map((m, idx) => {
        const isRecent = idx >= totalMsgs - 10;
        const maxLen = m.media_type === "audio" ? (isRecent ? 420 : 320) : isRecent ? 320 : 180;
        const role = m.sender_type === "contact" ? contactName : sellerAddressName || "Atendente";
        const rawText =
          m.media_type === "text"
            ? (m.content || "").replace(/\s+/g, " ").trim()
            : m.transcription
              ? `[Áudio]: ${m.transcription.replace(/\s+/g, " ").trim()}`
              : `[Mídia: ${m.media_type}]`;
        const text = rawText.length > maxLen ? `${rawText.slice(0, maxLen)}...` : rawText;
        const timeTag = m.created_at
          ? new Date(m.created_at).toLocaleString("pt-BR", {
              timeZone: "America/Sao_Paulo",
              day: "2-digit",
              month: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
            })
          : "";
        const prefix = timeTag ? `[${timeTag}] ` : "";
        const isLast = idx === totalMsgs - 1;
        return isLast ? `>>> [ÚLTIMA] ${prefix}${role}: ${text}` : `${prefix}${role}: ${text}`;
      })
      .join("\n");

    const prevStructured = latestAnalysis?.structured_data as LiveSalesCoachData | undefined;
    const prevMemory = prevStructured?.facts_memory;

    const clientMessagesList = fullConversationChronological
      .filter((m) => m.sender_type === "contact")
      .map((m) => (m.media_type === "text" ? m.content || "" : m.transcription || ""))
      .filter((t) => t.trim().length > 0);
    const clientMessagesText = clientMessagesList.join(" ");
    const agentMessagesText = fullConversationChronological
      .filter((m) => m.sender_type === "agent")
      .map((m) => (m.media_type === "text" ? m.content || "" : m.transcription || ""))
      .join(" ");
    const allMessagesText = `${clientMessagesText} ${agentMessagesText}`;

    const recentClientMessages = clientMessagesList.slice(-3);
    const lastClientMsgText = clientMessagesList[clientMessagesList.length - 1] || "";
    const lastAnyMsg = fullConversationChronological[fullConversationChronological.length - 1];

    const detectedIntent = detectConversationIntent({
      recentClientMessages,
      lastMessageAt: lastAnyMsg?.created_at || conv.last_message_at,
      lastMessageSender: lastAnyMsg?.sender_type,
      hasRealClientName: contactHasRealName,
      agentMsgCount,
    });

    const resolvedUnitName =
      contact?.units?.name ||
      (conv.unit_id ? companyUnits.find((u: any) => u.id === conv.unit_id)?.name : null) ||
      null;

    const discoveryChecklist = buildDiscoveryChecklist({
      hasRealClientName: contactHasRealName,
      clientName: contactHasRealName ? safeContactGreetingName : null,
      source: contact?.source || null,
      unitName: resolvedUnitName,
      hasMultipleUnits: companyUnits.length > 1,
      allMessagesText,
      agentMessagesText,
      prevMemory,
    });

    const clientWantsPriceOrBuy =
      detectedIntent.id === "price_or_proposal" ||
      detectedIntent.id === "closing_signal" ||
      /valor|pre[çc]o|quanto|pacote|combo|pix|parcel|fechar|comprar|pagar|cart[ãa]o|boleto|promo[çc][ãa]o|desconto|or[çc]amento|hor[áa]rio|agenda/i.test(
        clientMessagesText,
      );
    const clientHasObjection =
      detectedIntent.isObjection ||
      /caro|pensar|marido|esposo|s[óo]cio|depois|sem dinheiro|apertad|outro lugar|concorrente|vou ver/i.test(
        clientMessagesText,
      );
    const fastTrackDetected = detectedIntent.isFastTrack;

    const closingAcceptanceDetected =
      !detectedIntent.isObjection &&
      (fastTrackDetected ||
        /(quero\s+sim|pode\s+(fechar|fazer|mandar|seguir)|vamos\s+fechar|vou\s+querer|fechado|pode\s+ser\s+(no\s+)?(pix|cart[ãa]o|cr[ée]dito|recorrente)|como\s+fa[çc]o\s+para\s+(fechar|pagar|come[çc]ar)|quero\s+come[çc]ar)/i.test(
          lastClientMsgText,
        ));

    // Resolver estado atual do funil (compartilhado com IA de Vendas em conversations.sales_state!)
    const inferredStateFromPrevAnalysis: Partial<ConversationSalesState> | null =
      prevStructured?.funnel_steps && prevStructured.funnel_steps.length > 0
        ? {
            current_step_id:
              prevStructured.current_step_id ||
              prevStructured.funnel_steps.find((s) => s.status === "in_progress")?.id ||
              prevStructured.funnel_steps.find((s) => s.status === "pending")?.id ||
              configuredFunnelSteps[0]?.id,
            completed_step_ids: prevStructured.funnel_steps
              .filter((s) => s.status === "completed")
              .map((s) => s.id),
            completed_checklist_ids: (prevStructured.current_stage_checklist || [])
              .filter((c) => c.done)
              .map((c) => c.id),
            fast_track: Boolean(prevStructured.fast_track_active),
          }
        : null;

    const currentSalesState: ConversationSalesState =
      agentMsgCount === 0
        ? {
            current_step_id: configuredFunnelSteps[0]?.id || "step_1",
            completed_step_ids: [],
            completed_checklist_ids: contactHasRealName ? ["step_1_nome"] : [],
            fast_track: fastTrackDetected,
          }
        : resolveCurrentSalesState(
            (conv as any).sales_state || inferredStateFromPrevAnalysis,
            configuredFunnelSteps,
          );

    // Calcular status determinístico das mensagens rápidas obrigatórias (ex: /preavaliacao, /cadastro)
    const activeStepCfgForQm =
      configuredFunnelSteps.find((s) => s.id === currentSalesState.current_step_id) ||
      configuredFunnelSteps[0];
    const activeStepIdxForQm = Math.max(
      0,
      configuredFunnelSteps.findIndex((s) => s.id === activeStepCfgForQm?.id),
    );
    const closingStepWithRequiredQm = [...configuredFunnelSteps]
      .reverse()
      .find((s) => (s.required_quick_messages || []).length > 0);

    // Avalia o status de todas as mensagens rápidas obrigatórias configuradas (usado para avisos e checklist)
    const allRequiredQmShortcuts =
      (activeStepCfgForQm?.required_quick_messages || []).length > 0
        ? activeStepCfgForQm!.required_quick_messages!
        : closingStepWithRequiredQm?.required_quick_messages || [];

    const allRequiredQmStatuses: RequiredQuickMessageStatus[] = allRequiredQmShortcuts
      .map((shortcut) => {
        const qm = quickMessagesMap.get(shortcut.trim().toLowerCase());
        if (!qm) return null;
        const resolvedContent = resolveQuickMessageTemplate(qm.content, {
          clientName: contactName,
          hasRealClientName: contactHasRealName,
          agentName: sellerAddressName || "Consultora",
          companyName: company?.name || "",
          unitName: contact?.units?.name || "",
          phone: contact?.phone || "",
        });
        const detected = detectQuickMessageInHistory(qm, fullConversationChronological);
        return {
          shortcut: qm.shortcut,
          name: qm.name,
          content: resolvedContent,
          sent: detected.sent,
          clientRepliedAfter: detected.clientRepliedAfter,
        };
      })
      .filter((x): x is RequiredQuickMessageStatus => x !== null);

    // Injeta as mensagens rápidas obrigatórias no prompt somente na etapa que as exige
    // ou quando o cliente já demonstra intenção de fechamento (Opção B: fase de fechamento)
    const isOnStageWithRequiredQm =
      (activeStepCfgForQm?.required_quick_messages || []).length > 0;
    const anyRequiredQmAlreadySent = allRequiredQmStatuses.some((s) => s.sent);
    const shouldInjectRequiredQuickMessages =
      allRequiredQmStatuses.length > 0 &&
      (isOnStageWithRequiredQm ||
        anyRequiredQmAlreadySent ||
        fastTrackDetected ||
        (closingAcceptanceDetected && activeStepIdxForQm >= 2));

    const activeRequiredQmStatuses = shouldInjectRequiredQuickMessages
      ? allRequiredQmStatuses
      : [];

    const intentGuide = buildIntentAndChecklistPrompt({
      mode: "live_coach",
      checklist: discoveryChecklist,
      detectedIntent,
      companyModules: configuredFunnelSteps,
      requiredQuickMessages: activeRequiredQmStatuses,
      sellerName: sellerAddressName || "a consultora",
    });

    const dynamicStage = buildDynamicStagePrompt({
      mode: "live_coach",
      steps: configuredFunnelSteps,
      state: {
        ...currentSalesState,
        current_step_id: intentGuide.suggestedStepId,
        fast_track: detectedIntent.isFastTrack,
      },
      fastTrackDetected,
      sellerName: sellerAddressName || "a consultora",
      requiredQuickMessages: activeRequiredQmStatuses,
    });

    // Contexto cirúrgico baseado na intenção real do momento (enxuto para ~2k tokens totais!)
    const queryTokens = extractSearchTokens(clientMessagesText);
    const allowFullPricing =
      intentGuide.shouldInjectCatalog || clientWantsPriceOrBuy || clientHasObjection;
    const allowStrategy =
      intentGuide.shouldInjectStrategy || clientWantsPriceOrBuy || clientHasObjection;
    const allowPlaybook =
      intentGuide.shouldInjectPlaybook || clientWantsPriceOrBuy || clientHasObjection;

    const playbookSummary = allowPlaybook
      ? buildFocusedPlaybookContext(activePlaybookProcs, queryTokens, allowFullPricing)
      : "";
    const catalogSummary = allowFullPricing
      ? buildFocusedCatalogContext(activePackages, queryTokens, true)
      : "";
    const formattedStrategy =
      allowStrategy && salesStrategy ? formatSalesStrategyCompact(salesStrategy) : "";

    // 7. System Prompt ENXUTO (~1.800-2.400 tokens) — sem placeholders literais no schema!
    const { getCompanyKnowledgeSummaryForCoach } = await import("@/lib/server/ai-context-builder");
    const rawCompanyKnowledge = await getCompanyKnowledgeSummaryForCoach(companyId, {
      includePaymentRules: allowFullPricing,
    });
    const companyKnowledgeSummary =
      rawCompanyKnowledge.length > 1200
        ? `${rawCompanyKnowledge.slice(0, 1200).trim()}...`
        : rawCompanyKnowledge;

    // Se o customPrompt da empresa for gigante (ex: 14k chars), mantém apenas os últimos 900 chars (regras mais recentes)
    const rawCustomPrompt = String(aiSettings.sales_coach_prompt || "").trim();
    const customPrompt =
      rawCustomPrompt.length > 900 ? `...${rawCustomPrompt.slice(-900).trim()}` : rawCustomPrompt;

    const funnelStepsCompactList = configuredFunnelSteps
      .map((s, idx) => `${idx + 1}. id="${s.id}" | ${s.title}: ${s.description.slice(0, 140)}`)
      .join("\n");

    const activeChecklistCompactList = (dynamicStage.activeStep.checklist || [])
      .map((c) => `- id="${c.id}" | ${c.label}`)
      .join("\n");

    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const tomorrowIso = new Date(nowDate.getTime() + 24 * 3600 * 1000).toISOString();
    const nowBr = nowDate.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });

    const stageAndScoringGuardrail =
      agentMsgCount === 0
        ? `INÍCIO DE ATENDIMENTO (0 respostas da equipe):
- Etapa 1 = "in_progress", demais = "pending", score = 10.0, live_corrections = [].
- 1ª resposta: apresente-se como "${sellerSelfIntro}", acolha como o cliente chegou (anúncio/indicação/dúvida) e ${!contactHasRealName ? `pergunte o NOME (NUNCA use "${contact.name || ""}" como nome).` : `chame por ${safeContactGreetingName} com 1 pergunta leve de conexão.`}`
        : `AVALIAÇÃO RIGOROSA DA CONVERSA INTEIRA (${contactMsgCount} msgs cliente / ${agentMsgCount} msgs equipe):
- Identifique dinamicamente como o cliente chegou (Tráfego/Promoção, Indicação, Orgânico/Curioso, Retorno ou Pronto para Agendar/Fechar) e adapte o próximo passo à REALIDADE da conversa — nunca engesse nem retroceda se o cliente já quer agendar/fechar!
- Régua real de nota (NÃO infle a nota!):
  * 9.0–10.0: investigou dor/área antes do preço, gerou valor sem textão, ancorou preço, usou fechamento A/B e terminou com CTA.
  * 7.0–8.5: boa condução com deslizes leves.
  * 5.0–6.5: atendimento reativo/mediano (jogou combos/preço sem descobrir dor, mandou textão técnico, usou pergunta fraca "ficou alguma dúvida?"/"vamos garantir?", deixou sem CTA ou disse "vou olhar a agenda e te falo" sem dar opções de horário).
  * < 5.0: frio, desconto seco sem defender valor ou deixou lead quente esfriar.
- Marque cada etapa em "funnel_steps" com o status REAL ("completed" só se realmente foi cumprida; "in_progress" na etapa que a vendedora deve executar AGORA; "pending" nas futuras).
${!contactHasRealName ? `- Nome real do cliente ainda desconhecido ("${contact.name || "vazio"}"). NUNCA use emoji/telefone como nome.` : ""}`;

    const compactFunnelJsonStub = JSON.stringify(
      configuredFunnelSteps.map((s) => ({
        id: s.id,
        status: "completed | in_progress | pending",
      })),
    );

    const systemPrompt = `Você é o Diretor Comercial e Sales Coach AO VIVO da "${company?.name || "Empresa"}".
DATA/HORA ATUAL (BRASÍLIA): ${nowBr} (ISO: ${nowIso}). Para follow-up ("create_task"), use SEMPRE data futura (ex: ${tomorrowIso}), nunca anos anteriores.

${stageAndScoringGuardrail}

ETAPAS OFICIAIS DO FUNIL DA EMPRESA:
${funnelStepsCompactList}

${intentGuide.promptSection}

REGRAS DE FALA (WhatsApp/Instagram):
- "tactical_suggestion.objective": 1 frase direta e prática do que fazer AGORA${sellerAddressName ? ` chamando ${sellerAddressName} pelo nome` : " em 2ª pessoa (nunca escreva 'Admin')"}.
- "tactical_suggestion.strategy": nome curto da técnica usada agora.
- "tactical_suggestion.suggested_speech": mensagem pronta, natural, máx. 2–3 linhas curtas, 1 pergunta no final (micro-compromisso ou fechamento A/B) — EXCETO quando for enviar uma Mensagem Rápida Obrigatória (neste caso preencha "suggested_quick_message_shortcut" com o atalho exato e o sistema preencherá o texto integral oficial automaticamente).
- Se o cliente perguntou sobre horário, Pix, parcelamento ou fechamento, marque "buying_signal.detected = true" e dê 2 opções concretas (ex: manhã ou tarde / Pix ou cartão).${
      activeRequiredQmStatuses.length > 0
        ? `\n- MENSAGENS RÁPIDAS OBRIGATÓRIAS NO FECHAMENTO: siga a ordem exata (${activeRequiredQmStatuses.map((q) => q.shortcut).join(" → ")}). Quando for o momento de enviar uma delas, preencha "suggested_quick_message_shortcut" com o atalho exato (ex: "${activeRequiredQmStatuses[0].shortcut}"). Se a vendedora pulou uma mensagem rápida obrigatória anterior (ex: pediu cadastro ou enviou link de pagamento sem enviar ${activeRequiredQmStatuses[0].shortcut} antes), emita um aviso ("severity": "warning") em "live_corrections", MAS NÃO PENALIZE a nota ("score") por isso.`
        : ""
    }

DADOS DO ATENDIMENTO:
- Apresentar-se como: "${sellerSelfIntro}" | Cliente: ${contactHasRealName ? safeContactGreetingName : "DESCONHECIDO"}
- Origem: ${contact.source || "Vazia"} | Unidade: ${contact.units?.name || "Vazia"} | Oportunidade CRM: ${openOpp ? `"${openOpp.title}" (${(openOpp as any).pipeline_stages?.name || ""})` : "Nenhuma"}${
      !contact.unit_id && !conv.unit_id && companyUnits.length > 0
        ? `\n- Unidades disponíveis: ${companyUnits
            .slice(0, 12)
            .map((u) => `${u.name}=${u.id}`)
            .join("; ")}`
        : ""
    }${
      !openOpp && pipelineStages.length > 0
        ? `\n- Etapas CRM (use apenas se precisar criar oportunidade): ${pipelineStages
            .slice(0, 8)
            .map((s) => `${s.name}=${s.id}`)
            .join("; ")}`
        : ""
    }
${catalogSummary ? `\nCATÁLOGO OFICIAL:\n${catalogSummary}` : ""}
${formattedStrategy ? `\nESTRATÉGIA COMERCIAL:\n${formattedStrategy}` : ""}
${companyKnowledgeSummary ? `\nBASE DA EMPRESA:\n${companyKnowledgeSummary}` : ""}
${playbookSummary ? `\nPLAYBOOK:\n${playbookSummary}` : ""}
${
  activeRequiredQmStatuses.length > 0
    ? `\nTEXTOS OFICIAIS DAS MENSAGENS RÁPIDAS OBRIGATÓRIAS:\n${activeRequiredQmStatuses
        .map(
          (q) =>
            `[${q.shortcut} - ${q.name}] (${q.sent ? (q.clientRepliedAfter ? "JÁ ENVIADA E RESPONDIDA" : "JÁ ENVIADA - AGUARDANDO RESPOSTA") : "PENDENTE"}):\n${q.content}`,
        )
        .join("\n\n")}`
    : ""
}
${customPrompt ? `\nREGRAS RECENTES DA EMPRESA:\n${customPrompt}` : ""}
${activeChecklistCompactList ? `\nCHECKLIST DA ETAPA ATUAL (use estes IDs em current_stage_checklist):\n${activeChecklistCompactList}` : ""}

RESPONDA APENAS COM JSON VÁLIDO (sem markdown; preencha valores reais; "score" e CADA item de "score_breakdown" são notas independentes de 0 a 10; retorne TODAS as ${configuredFunnelSteps.length} etapas em "funnel_steps" marcando exatamente 1 etapa como "in_progress"):
{
  "score": 0.0,
  "score_breakdown": { "empatia": 0, "investigacao": 0, "playbook": 0, "conducao": 0 },
  "buying_signal": { "detected": false, "label": null },
  "detected_intent": { "id": "${detectedIntent.id}", "label": "${detectedIntent.label}", "summary": "1 frase curta do momento atual do cliente" },
  "funnel_steps": ${compactFunnelJsonStub},
  "current_stage_checklist": [{ "id": "...", "label": "...", "done": false, "required": true }],
  "tactical_suggestion": { "objective": "...", "strategy": "...", "suggested_speech": "..." },
  "suggested_quick_message_shortcut": null,
  "live_corrections": [{ "severity": "warning", "message": "..." }],
  "system_actions": [],
  "facts_memory": { "conversation_summary": "...", "procedures_interested": [], "client_pain_points": [], "budget_or_price_mentioned": null, "preferred_days_or_unit": null, "current_objection": null }
}
Ações válidas em "system_actions" (só inclua se realmente faltar no CRM): set_name {name}, set_source {source,source_details}, set_unit {unit_id}, create_opportunity {title,value,stage_id}, create_task {title,due_date}.`;

    let rawOutput = "";
    let usedModel = "";
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;
    const customModel = aiSettings.sales_coach_model;

    try {
      if (provider === "openai") {
        let openaiModel = "gpt-4o-mini";
        if (customModel) {
          if (!customModel.includes("/")) {
            openaiModel = customModel;
          } else if (customModel.startsWith("openai/")) {
            openaiModel = customModel.replace("openai/", "");
          }
        }
        usedModel = openaiModel;
        const response = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: openaiModel,
            temperature: 0.3,
            max_tokens: 1600,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: systemPrompt },
              {
                role: "user",
                content: `Analise o histórico da conversa abaixo e gere o JSON do Live Sales Coach:\n\n${formattedHistory}`,
              },
            ],
          }),
        });
        if (!response.ok) {
          const errText = await response.text();
          throw new Error(`OpenAI Erro ${response.status}: ${errText}`);
        }
        const json = await response.json();
        rawOutput = json.choices[0].message.content;
        promptTokens = json.usage?.prompt_tokens;
        completionTokens = json.usage?.completion_tokens;
      } else if (provider === "groq") {
        const groqModel =
          customModel &&
          !customModel.startsWith("openai/") &&
          !customModel.startsWith("anthropic/") &&
          !customModel.startsWith("google/")
            ? customModel
            : "llama-3.3-70b-versatile";
        usedModel = groqModel;
        const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: groqModel,
            temperature: 0.3,
            max_tokens: 1600,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: systemPrompt },
              {
                role: "user",
                content: `Analise o histórico da conversa abaixo e gere o JSON do Live Sales Coach:\n\n${formattedHistory}`,
              },
            ],
          }),
        });
        if (!response.ok) {
          const errText = await response.text();
          throw new Error(`Groq Erro ${response.status}: ${errText}`);
        }
        const json = await response.json();
        rawOutput = json.choices[0].message.content;
        promptTokens = json.usage?.prompt_tokens;
        completionTokens = json.usage?.completion_tokens;
      } else if (provider === "openrouter") {
        const model = customModel || aiSettings.active_chatbot_model || "openai/gpt-4o-mini";
        usedModel = model;
        let response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: model,
            temperature: 0.3,
            max_tokens: 1600,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: systemPrompt },
              {
                role: "user",
                content: `Analise o histórico da conversa abaixo e gere o JSON do Live Sales Coach:\n\n${formattedHistory}`,
              },
            ],
          }),
        });

        // Caso o modelo do OpenRouter recuse o parâmetro response_format (ex: erro 400), tenta sem ele
        if (!response.ok && response.status === 400) {
          response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: model,
              temperature: 0.3,
              max_tokens: 1600,
              messages: [
                { role: "system", content: systemPrompt },
                {
                  role: "user",
                  content: `Analise o histórico da conversa abaixo e gere o JSON do Live Sales Coach:\n\n${formattedHistory}`,
                },
              ],
            }),
          });
        }

        if (!response.ok) {
          const errText = await response.text();
          throw new Error(`OpenRouter Erro ${response.status}: ${errText}`);
        }
        const json = await response.json();
        rawOutput = json.choices[0].message.content;
        promptTokens = json.usage?.prompt_tokens;
        completionTokens = json.usage?.completion_tokens;
      } else {
        throw new Error(`Provedor de IA não suportado pelo Live Sales Coach: ${provider}`);
      }
    } catch (e: any) {
      console.error("[liveSalesCoachAction] Error in LLM call:", e);
      throw new Error(`Falha no motor de IA do Live Sales: ${e.message}`);
    }

    // 8. Fazer o parse resiliente do JSON gerado
    let structuredData: LiveSalesCoachData;
    try {
      const cleanJson = rawOutput
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();

      try {
        structuredData = JSON.parse(cleanJson);
      } catch {
        // Fallback: extrai do primeiro '{' até o último '}'
        const firstBrace = rawOutput.indexOf("{");
        const lastBrace = rawOutput.lastIndexOf("}");
        if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
          structuredData = JSON.parse(rawOutput.substring(firstBrace, lastBrace + 1));
        } else {
          throw new Error("Formato inválido");
        }
      }
      structuredData.last_analyzed_message_id = latestMessageId;

      // Trava determinística: se a vendedora ainda não enviou nenhuma mensagem,
      // o atendimento está na Fase 1 aguardando a 1ª resposta (nunca na Fase 2 com nota 5.0!)
      if (agentMsgCount === 0) {
        structuredData.awaiting_first_reply = true;
        structuredData.buying_signal = { detected: false, label: null };
        structuredData.score = 10;
        structuredData.score_breakdown = {
          empatia: 10,
          investigacao: 10,
          playbook: 10,
          conducao: 10,
        };
        structuredData.funnel_steps = configuredFunnelSteps.map((step, idx) => ({
          id: step.id,
          title: step.title,
          status: idx === 0 ? "in_progress" : "pending",
          description: structuredData.funnel_steps?.[idx]?.description || step.description,
        }));
        structuredData.live_corrections = (structuredData.live_corrections || []).filter(
          (c) => c.severity === "tip",
        );
      } else {
        structuredData.awaiting_first_reply = false;
        // Re-hidrata todas as etapas configuradas preservando title/description oficiais da empresa
        const aiStepStatusMap = new Map(
          (structuredData.funnel_steps || []).map((s) => [s.id, s.status]),
        );
        structuredData.funnel_steps = configuredFunnelSteps.map((step, idx) => {
          const aiStatus = aiStepStatusMap.get(step.id);
          const validStatus: "completed" | "in_progress" | "pending" =
            aiStatus === "completed" || aiStatus === "in_progress" || aiStatus === "pending"
              ? aiStatus
              : idx === 0
                ? "in_progress"
                : "pending";
          return {
            id: step.id,
            title: step.title,
            status: validStatus,
            description: step.description,
          };
        });
      }

      // Enriquecer dados da etapa ativa (técnica, proibições, checklist e telemetria)
      const resolvedActiveStepIdx = (() => {
        const steps = structuredData.funnel_steps || [];
        const inProg = steps.findIndex((s) => s.status === "in_progress");
        if (inProg !== -1) return inProg;
        const firstPending = steps.findIndex((s) => s.status === "pending");
        if (firstPending !== -1) return firstPending;
        return Math.max(0, steps.length - 1);
      })();
      const resolvedActiveConfig =
        configuredFunnelSteps[resolvedActiveStepIdx] || dynamicStage.activeStep;

      structuredData.current_step_id = resolvedActiveConfig.id;
      structuredData.current_stage_technique =
        resolvedActiveConfig.sales_technique || structuredData.tactical_suggestion?.strategy || "";
      structuredData.current_stage_forbidden = resolvedActiveConfig.forbidden_actions || [];
      structuredData.fast_track_active = detectedIntent.isObjection
        ? false
        : Boolean(detectedIntent.isFastTrack || structuredData.buying_signal?.detected);

      const aiIntent = (structuredData as any).detected_intent;
      const validIntentIds = new Set<string>(Object.keys(INTENT_LABELS));
      const finalIntentId: ClientIntentId = detectedIntent.isObjection
        ? "objection"
        : aiIntent?.id && validIntentIds.has(aiIntent.id)
          ? (aiIntent.id as ClientIntentId)
          : detectedIntent.id;
      structuredData.detected_intent = {
        id: finalIntentId,
        label:
          typeof aiIntent?.label === "string" && aiIntent.label.trim() && !detectedIntent.isObjection
            ? aiIntent.label.trim()
            : INTENT_LABELS[finalIntentId],
        summary:
          typeof aiIntent?.summary === "string" && aiIntent.summary.trim()
            ? aiIntent.summary.trim()
            : detectedIntent.reason,
        hours_since_last_message: Math.round(detectedIntent.hoursSinceLastMessage * 10) / 10,
      };
      structuredData.discovery_checklist = discoveryChecklist;

      structuredData.token_usage = {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        model: usedModel,
      };

      // Se a IA retornou checklist da etapa, normaliza; senão preenche com os itens da etapa ativa
      const rawChecklist = Array.isArray(structuredData.current_stage_checklist)
        ? structuredData.current_stage_checklist
        : [];
      const expectedChecklist = resolvedActiveConfig.checklist || [];
      if (expectedChecklist.length > 0) {
        const aiDoneMap = new Map(rawChecklist.map((c) => [c.id, Boolean(c.done)]));
        const prevDoneSet = new Set(currentSalesState.completed_checklist_ids || []);
        structuredData.current_stage_checklist = expectedChecklist.map((item) => {
          const itemTextNorm = normalizeQuickMessageText(`${item.id} ${item.label}`);
          const linkedQm = allRequiredQmStatuses.find((qm) => {
            const scNoSlash = normalizeQuickMessageText(qm.shortcut.replace(/^\//, ""));
            return scNoSlash.length >= 4 && itemTextNorm.includes(scNoSlash);
          });
          let done = Boolean(aiDoneMap.get(item.id) || prevDoneSet.has(item.id));
          if (linkedQm) {
            const requiresReply = /aguardar\s+respost|respondid/i.test(item.label);
            done = requiresReply ? linkedQm.sent && linkedQm.clientRepliedAfter : linkedQm.sent;
          }
          return {
            id: item.id,
            label: item.label,
            required: item.required !== false,
            done,
          };
        });
      }

      // Hidratação determinística de Mensagem Rápida Obrigatória (garante texto integral oficial sem cortes do LLM)
      const rawSuggestedShortcut = String(
        (structuredData as any).suggested_quick_message_shortcut || "",
      ).trim();
      delete (structuredData as any).suggested_quick_message_shortcut;

      let matchedSuggestedQm: RequiredQuickMessageStatus | undefined;
      if (rawSuggestedShortcut) {
        const normShortcut = rawSuggestedShortcut.startsWith("/")
          ? rawSuggestedShortcut.toLowerCase()
          : `/${rawSuggestedShortcut.toLowerCase()}`;
        matchedSuggestedQm = allRequiredQmStatuses.find(
          (q) => q.shortcut.toLowerCase() === normShortcut,
        );
      }

      // Se a IA citou o atalho na diretiva ou fala mas esqueceu de preencher suggested_quick_message_shortcut
      if (!matchedSuggestedQm && allRequiredQmStatuses.length > 0) {
        const directiveAndSpeech = `${structuredData.tactical_suggestion?.objective || ""} ${structuredData.tactical_suggestion?.suggested_speech || ""}`.toLowerCase();
        matchedSuggestedQm = allRequiredQmStatuses.find(
          (q) => !q.sent && directiveAndSpeech.includes(q.shortcut.toLowerCase()),
        );
      }

      // Garante ordem estrita: não sugere uma mensagem rápida posterior (ex: /cadastro)
      // se uma anterior obrigatória (ex: /preavaliacao) ainda não foi enviada ou ainda aguarda resposta
      if (matchedSuggestedQm && !matchedSuggestedQm.sent) {
        const matchedIdx = allRequiredQmStatuses.findIndex(
          (q) => q.shortcut.toLowerCase() === matchedSuggestedQm!.shortcut.toLowerCase(),
        );
        const earlierUnfinished =
          matchedIdx > 0
            ? allRequiredQmStatuses
                .slice(0, matchedIdx)
                .find((q) => !q.sent || !q.clientRepliedAfter)
            : undefined;

        if (earlierUnfinished) {
          // Se a anterior ainda nem foi enviada, prioriza enviar a anterior primeiro;
          // se já foi enviada e aguarda resposta do cliente, não atropela sugerindo a próxima
          matchedSuggestedQm = !earlierUnfinished.sent ? earlierUnfinished : undefined;
        }
      }

      if (matchedSuggestedQm && !matchedSuggestedQm.sent) {
        structuredData.suggested_quick_message = {
          shortcut: matchedSuggestedQm.shortcut,
          name: matchedSuggestedQm.name,
          required: true,
        };
        if (structuredData.tactical_suggestion) {
          structuredData.tactical_suggestion.suggested_speech = matchedSuggestedQm.content;
        }
      } else {
        structuredData.suggested_quick_message = null;
      }

      // Aviso determinístico (sem penalizar nota!) se a vendedora pulou mensagem rápida obrigatória antes do cadastro/fechamento
      const skippedQmWarning = detectSkippedRequiredQuickMessageWarning(
        allRequiredQmStatuses,
        fullConversationChronological,
      );
      if (skippedQmWarning) {
        const firstPending = allRequiredQmStatuses.find((s) => !s.sent);
        const alreadyMentioned = (structuredData.live_corrections || []).some((c) => {
          const msgNorm = normalizeQuickMessageText(c.message || "");
          return (
            (firstPending && msgNorm.includes(normalizeQuickMessageText(firstPending.shortcut.replace(/^\//, "")))) ||
            msgNorm.includes("questionario de saude") ||
            msgNorm.includes("pre-avaliacao")
          );
        });
        if (!alreadyMentioned) {
          structuredData.live_corrections = [
            { severity: "warning", message: skippedQmWarning },
            ...(structuredData.live_corrections || []),
          ];
        }
      }

      // Garante que pendências reais de cadastro (nome, origem, unidade) sempre apareçam no checklist
      structuredData.system_actions = syncChecklistWithDbState({
        actions: structuredData.system_actions || [],
        contactHasRealName,
        hasSource: !!contact?.source,
        hasUnit: !!(contact?.unit_id || conv.unit_id),
        hasMultipleUnits: companyUnits.length > 1,
        hasOpenOpp: !!openOpp,
      });

      // Persistir estado compartilhado em conversations.sales_state (sincronizado com IA de Vendas!)
      const nextSalesState: ConversationSalesState = {
        current_step_id: resolvedActiveConfig.id,
        completed_step_ids: (structuredData.funnel_steps || [])
          .filter((s) => s.status === "completed")
          .map((s) => s.id),
        completed_checklist_ids: Array.from(
          new Set([
            ...(currentSalesState.completed_checklist_ids || []),
            ...rawChecklist.filter((c) => c && c.done && typeof c.id === "string").map((c) => c.id),
            ...(structuredData.current_stage_checklist || [])
              .filter((c) => c.done)
              .map((c) => c.id),
          ]),
        ),
        fast_track: structuredData.fast_track_active,
        updated_at: new Date().toISOString(),
        updated_by: "live_coach",
      };

      await supabaseAdmin
        .from("conversations")
        .update({ sales_state: nextSalesState as any })
        .eq("id", data.conversationId);
    } catch (err: any) {
      console.error("[liveSalesCoachAction] Failed to parse JSON:", rawOutput);
      throw new Error("A IA gerou uma resposta em formato inválido. Tente novamente.");
    }

    // 9. Salvar no banco de dados na tabela sales_coach_analyses (com telemetria de tokens)
    const summaryMarkdown = `## Live Sales Coach Score: ${structuredData.score}/10\n\n**Próximo Passo:** ${structuredData.tactical_suggestion?.objective || ""}\n**Sugestão:** "${structuredData.tactical_suggestion?.suggested_speech || ""}"`;

    await supabaseAdmin.from("sales_coach_analyses").insert({
      conversation_id: data.conversationId,
      company_id: companyId,
      analysis_markdown: summaryMarkdown,
      structured_data: structuredData as any,
      last_message_id: latestMessageId,
      prompt_tokens: promptTokens ?? null,
      completion_tokens: completionTokens ?? null,
      model_used: usedModel || null,
      created_by: userId,
    });

    return {
      success: true,
      cached: false,
      data: structuredData,
      lastAnalyzedAt: new Date().toISOString(),
    };
  });

export const applyCoachSystemActionAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
      actionType: z.enum([
        "set_name",
        "set_source",
        "set_unit",
        "create_opportunity",
        "create_task",
      ]),
      payload: z.record(z.any()),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertConversationAccess(context.userId, data.conversationId);
    const { userId } = context;

    const { data: conv } = await supabaseAdmin
      .from("conversations")
      .select("id, unit_id, contacts(id, company_id, unit_id, name)")
      .eq("id", data.conversationId)
      .single();

    if (!conv) throw new Error("Conversa não encontrada.");
    const contact = (conv as any).contacts;
    const companyId = contact?.company_id;
    const contactId = contact?.id;

    if (!companyId || !contactId) throw new Error("Contato ou empresa não identificados.");

    const markCoachActionApplied = async (actionType: string) => {
      try {
        const { data: latest } = await supabaseAdmin
          .from("sales_coach_analyses")
          .select("id, structured_data")
          .eq("conversation_id", data.conversationId)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (!latest?.id || !latest.structured_data) return;
        const struct = latest.structured_data as any;
        if (!Array.isArray(struct.system_actions)) return;

        const updatedActions = struct.system_actions.map((act: any) =>
          act.type === actionType ? { ...act, applied: true } : act,
        );

        await supabaseAdmin
          .from("sales_coach_analyses")
          .update({
            structured_data: {
              ...struct,
              system_actions: updatedActions,
            },
          })
          .eq("id", latest.id);
      } catch (e) {
        console.warn("[applyCoachSystemActionAction] Falha ao persistir status do checklist:", e);
      }
    };

    if (data.actionType === "set_name") {
      const name = typeof data.payload.name === "string" ? data.payload.name.trim() : "";
      if (!hasRealContactName(name)) {
        throw new Error("Informe um nome válido para o cliente.");
      }
      const { error } = await supabaseAdmin.from("contacts").update({ name }).eq("id", contactId);

      if (error) throw new Error(`Erro ao salvar nome: ${error.message}`);
      await markCoachActionApplied("set_name");
      return { success: true, message: `Nome "${name}" salvo com sucesso!` };
    }

    if (data.actionType === "set_source") {
      const source = typeof data.payload.source === "string" ? data.payload.source.trim() : "";
      if (!source) throw new Error("Origem não informada.");
      const sourceDetails = data.payload.source_details || null;
      const { error } = await supabaseAdmin
        .from("contacts")
        .update({ source, source_details: sourceDetails })
        .eq("id", contactId);

      if (error) throw new Error(`Erro ao definir origem: ${error.message}`);
      await markCoachActionApplied("set_source");
      return { success: true, message: `Origem "${source}" definida com sucesso!` };
    }

    const isValidUuid = (val: unknown): val is string =>
      typeof val === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim());

    if (data.actionType === "set_unit") {
      const rawUnitId = typeof data.payload.unit_id === "string" ? data.payload.unit_id.trim() : "";
      const rawUnitName =
        typeof data.payload.unit_name === "string"
          ? data.payload.unit_name.trim().toLowerCase()
          : "";

      const { data: compUnits } = await supabaseAdmin
        .from("units")
        .select("id, name")
        .eq("company_id", companyId)
        .eq("active", true);

      const unitsList = compUnits || [];
      let resolvedUnit = isValidUuid(rawUnitId)
        ? unitsList.find((u) => u.id === rawUnitId)
        : undefined;

      // Recupera caso a IA tenha truncado 1 caractere do UUID
      if (!resolvedUnit && rawUnitId.length >= 8) {
        const prefix = rawUnitId.slice(0, 8).toLowerCase();
        resolvedUnit = unitsList.find((u) => u.id.toLowerCase().startsWith(prefix));
      }
      if (!resolvedUnit && rawUnitName) {
        resolvedUnit = unitsList.find((u) => u.name.toLowerCase().includes(rawUnitName));
      }

      if (!resolvedUnit) {
        throw new Error("Unidade não encontrada para esta empresa.");
      }

      const [cErr, convErr] = await Promise.all([
        supabaseAdmin.from("contacts").update({ unit_id: resolvedUnit.id }).eq("id", contactId),
        supabaseAdmin
          .from("conversations")
          .update({ unit_id: resolvedUnit.id })
          .eq("id", data.conversationId),
      ]);

      if (cErr.error || convErr.error) {
        throw new Error("Erro ao vincular unidade.");
      }
      await markCoachActionApplied("set_unit");
      return { success: true, message: `Unidade "${resolvedUnit.name}" vinculada com sucesso!` };
    }

    if (data.actionType === "create_opportunity") {
      const title = data.payload.title || "Oportunidade Live Coach";
      const value = Number(data.payload.value) || 0;
      const rawStageId =
        typeof data.payload.stage_id === "string" ? data.payload.stage_id.trim() : "";

      // Carrega as etapas reais dos pipelines da empresa para validar/recuperar o stage_id com segurança
      const { data: pips } = await supabaseAdmin
        .from("pipelines")
        .select("id")
        .eq("company_id", companyId)
        .order("created_at", { ascending: true });

      const pipeIds = (pips || []).map((p) => p.id);
      let stagesList: Array<{ id: string; name: string }> = [];

      if (pipeIds.length > 0) {
        const { data: fetchedStages } = await supabaseAdmin
          .from("pipeline_stages")
          .select("id, name")
          .in("pipeline_id", pipeIds)
          .order("order", { ascending: true });
        stagesList = fetchedStages || [];
      }

      let stageId: string | undefined;

      if (isValidUuid(rawStageId)) {
        stageId = stagesList.find((s) => s.id === rawStageId)?.id;
      }

      // Recupera caso a IA tenha corrompido/truncado 1 dígito do UUID (ex: 7f3 em vez de 87f3)
      if (!stageId && rawStageId.length >= 8) {
        const prefix = rawStageId.slice(0, 8).toLowerCase();
        stageId = stagesList.find((s) => s.id.toLowerCase().startsWith(prefix))?.id;
      }

      // Fallback seguro: primeira etapa do funil da empresa
      if (!stageId) {
        stageId = stagesList[0]?.id;
      }

      if (!stageId) throw new Error("Nenhuma etapa de funil encontrada.");

      const unitId = conv.unit_id || contact.unit_id || null;

      const { data: opp, error } = await supabaseAdmin
        .from("opportunities")
        .insert({
          company_id: companyId,
          contact_id: contactId,
          unit_id: unitId,
          conversation_id: data.conversationId,
          stage_id: stageId,
          title,
          value,
          status: "open",
        })
        .select("id")
        .single();

      if (error) throw new Error(`Erro ao criar oportunidade: ${error.message}`);
      await markCoachActionApplied("create_opportunity");
      return { success: true, message: `Oportunidade "${title}" criada com sucesso!`, data: opp };
    }

    if (data.actionType === "create_task") {
      const title = data.payload.title || "Follow-up Live Coach";
      const description = data.payload.description || "Acompanhamento sugerido pelo Sales Coach.";
      const parsedDate = data.payload.due_date ? new Date(data.payload.due_date) : null;
      const nowMs = Date.now();
      // Blindagem: nunca permite agendar no passado (ex: alucinação de ano 2023 pela LLM)
      const isValidFutureDate =
        parsedDate &&
        !Number.isNaN(parsedDate.getTime()) &&
        parsedDate.getTime() > nowMs + 5 * 60 * 1000;
      const dueDate = isValidFutureDate
        ? parsedDate.toISOString()
        : new Date(nowMs + 24 * 3600 * 1000).toISOString();
      const unitId = conv.unit_id || contact.unit_id || null;

      const { data: task, error } = await supabaseAdmin
        .from("tasks")
        .insert({
          company_id: companyId,
          contact_id: contactId,
          unit_id: unitId,
          title,
          description,
          due_date: dueDate,
          status: "pending",
          priority: "medium",
          task_type: "follow_up",
          assigned_to: userId,
        })
        .select("id")
        .single();

      if (error) throw new Error(`Erro ao criar tarefa: ${error.message}`);
      await markCoachActionApplied("create_task");
      return { success: true, message: `Tarefa agendada com sucesso!`, data: task };
    }

    throw new Error("Tipo de ação desconhecido.");
  });

// --- Shared Resolve Logic ---
export async function internalResolveConversation(
  conversationId: string,
  userId: string,
  reasonId?: string | null,
  observation?: string | null,
) {
  const resolvedAt = new Date().toISOString();

  // 1. Fetch conversation details to build a fallback session if needed
  const { data: conv } = await supabaseAdmin
    .from("conversations")
    .select("id, contact_id, whatsapp_instance_id, started_at, assigned_agent_id, department_id")
    .eq("id", conversationId)
    .single();

  if (!conv) return { success: false, error: "Conversation not found" };

  // 2. Update conversation status
  const { error: convErr } = await supabaseAdmin
    .from("conversations")
    .update({
      status: "resolved",
      resolved_at: resolvedAt,
      current_session_id: null,
      assigned_agent_id: null,
    } as any)
    .eq("id", conversationId);

  if (convErr) throw convErr;

  // 3. Atualiza sessões em andamento
  const { data: openSessions } = await supabaseAdmin
    .from("conversation_sessions")
    .select("id")
    .eq("conversation_id", conversationId)
    .is("resolved_at", null);

  if (openSessions && openSessions.length > 0) {
    for (const session of openSessions) {
      await supabaseAdmin
        .from("conversation_sessions")
        .update({
          resolved_at: resolvedAt,
          resolution_reason_id: reasonId || null,
          resolution_observation: observation?.trim() || null,
        })
        .eq("id", session.id);

      await supabaseAdmin.from("session_events").insert({
        session_id: session.id,
        event_type: "resolved",
        actor_id: userId,
      });
    }
  } else {
    // Fallback retrocompatibilidade para conversas sem sessão
    const { data: newSession, error: err } = await supabaseAdmin
      .from("conversation_sessions")
      .insert({
        conversation_id: conv.id,
        contact_id: conv.contact_id,
        whatsapp_instance_id: conv.whatsapp_instance_id,
        started_at: conv.started_at || new Date().toISOString(),
        resolved_at: resolvedAt,
        assigned_agent_id: conv.assigned_agent_id,
        department_id: conv.department_id,
        resolution_reason_id: reasonId || null,
        resolution_observation: observation?.trim() || null,
      })
      .select()
      .single();

    if (newSession && !err) {
      await supabaseAdmin.from("session_events").insert({
        session_id: newSession.id,
        event_type: "resolved",
        actor_id: userId,
      });
    }
  }

  return { success: true };
}

export const resolveConversationAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
      reasonId: z.string().optional().nullable(),
      observation: z.string().optional().nullable(),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertConversationAccess(context.userId, data.conversationId);

    try {
      await internalResolveConversation(
        data.conversationId,
        context.userId,
        data.reasonId,
        data.observation,
      );
      return { success: true };
    } catch (e: any) {
      console.error("[resolveConversationAction] Error:", e);
      throw new Error("Falha ao encerrar atendimento.");
    }
  });

export const blockContactAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      contactId: z.string().uuid(),
      reason: z.string().min(1, "O motivo é obrigatório"),
    }),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // Atualiza o contato marcando como bloqueado
    const { error } = await supabase
      .from("contacts")
      .update({ is_blocked: true, block_reason: data.reason })
      .eq("id", data.contactId);

    if (error) {
      console.error("Failed to block contact:", error);
      throw new Error("Não foi possível bloquear o contato.");
    }

    // Busca conversas ativas do contato
    const { data: activeConvs } = await supabaseAdmin
      .from("conversations")
      .select("id")
      .eq("contact_id", data.contactId)
      .neq("status", "resolved");

    if (activeConvs) {
      for (const conv of activeConvs) {
        // Encerra cada conversa formalmente usando a lógica centralizada
        await internalResolveConversation(conv.id, userId, null, data.reason);
      }
    }

    return { success: true };
  });

export const unblockContactAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      contactId: z.string().uuid(),
    }),
  )
  .handler(async ({ data, context }) => {
    const { supabase } = context;

    const { error } = await supabase
      .from("contacts")
      .update({ is_blocked: false, block_reason: null })
      .eq("id", data.contactId);

    if (error) {
      console.error("Failed to unblock contact:", error);
      throw new Error("Não foi possível desbloquear o contato.");
    }

    return { success: true };
  });

export interface WhatsAppGroupParticipant {
  jid: string;
  lid: string;
  phone: string;
  name: string;
  pushName: string | null;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  inBase: boolean;
  contactId: string | null;
  avatarUrl: string | null;
}

export interface WhatsAppGroupDetailsResponse {
  success: boolean;
  groupJid: string;
  name: string;
  topic: string;
  avatarUrl: string | null;
  participantCount: number;
  isAnnounce: boolean;
  isLocked: boolean;
  participants: WhatsAppGroupParticipant[];
}

export const getWhatsAppGroupDetailsAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
    }),
  )
  .handler(async ({ data, context }): Promise<WhatsAppGroupDetailsResponse> => {
    const { userId } = context;

    // 1. Fetch conversation and contact
    const { data: conv, error: convError } = await supabaseAdmin
      .from("conversations")
      .select(
        `
        id,
        company_id,
        unit_id,
        channel,
        whatsapp_instance_id,
        contact_id,
        remote_id,
        contacts (
          id,
          name,
          phone,
          profile_picture_url
        )
      `,
      )
      .eq("id", data.conversationId)
      .single();

    if (convError || !conv) {
      throw new Error("Conversa não encontrada.");
    }

    if (conv.company_id) {
      await assertCompanyAccess(userId, conv.company_id);
    }

    // Determine group JID
    let groupJid = "";
    if (conv.remote_id) {
      groupJid = conv.remote_id.includes("@g.us")
        ? conv.remote_id
        : `${conv.remote_id.replace(/[^\d-]/g, "")}@g.us`;
    } else if (conv.contacts?.phone) {
      if (conv.contacts.phone.includes("@g.us")) {
        groupJid = conv.contacts.phone;
      } else {
        const clean = conv.contacts.phone.replace(/[^\d-]/g, "");
        if (clean.startsWith("120363") || clean.includes("-") || clean.length > 15) {
          groupJid = `${clean}@g.us`;
        }
      }
    }

    if (!groupJid || !groupJid.includes("@g.us")) {
      throw new Error("Esta conversa não possui um JID de grupo do WhatsApp válido.");
    }

    // 2. Open canal to get credentials
    const canal = await abrirCanal({
      id: conv.id,
      channel: conv.channel || "whatsapp",
      unit_id: conv.unit_id,
      whatsapp_instance_id: conv.whatsapp_instance_id,
    });

    if (!canal || !canal.host || !canal.token) {
      throw new Error("Instância do WhatsApp não configurada ou sem conexão.");
    }

    // 3. Fetch group info from EvoGo / Stevo
    let rawGroupData: any = null;
    try {
      if (canal.provedor === "stevo") {
        const res = await getStevoGroupInfo({
          host: canal.host,
          token: canal.token,
          groupJid,
        });
        rawGroupData = res?.data || res;
      } else {
        const res = await getEvogoGroupInfo({
          host: canal.host,
          token: canal.token,
          groupJid,
        });
        rawGroupData = res?.data || res;
      }
    } catch (apiErr: any) {
      console.error(
        "[getWhatsAppGroupDetailsAction] Falha ao consultar info do grupo na API:",
        apiErr,
      );
      throw new Error(apiErr.message || "Erro ao consultar informações do grupo no WhatsApp.");
    }

    // 4. Extract group details with fallbacks for multiple provider payload formats
    const groupName =
      rawGroupData?.Name ||
      rawGroupData?.name ||
      rawGroupData?.subject ||
      conv.contacts?.name ||
      "Grupo do WhatsApp";
    const groupTopic = rawGroupData?.Topic || rawGroupData?.topic || rawGroupData?.desc || "";
    const ownerPn = rawGroupData?.OwnerPN || rawGroupData?.owner || "";
    const ownerJid = rawGroupData?.OwnerJID || rawGroupData?.ownerJid || "";
    const isAnnounce = Boolean(rawGroupData?.IsAnnounce || rawGroupData?.announce);
    const isLocked = Boolean(rawGroupData?.IsLocked || rawGroupData?.restrict);
    const rawParticipants: any[] = Array.isArray(rawGroupData?.Participants)
      ? rawGroupData.Participants
      : Array.isArray(rawGroupData?.participants)
        ? rawGroupData.participants
        : [];

    // 5. Gather push names from recent messages in this group
    const { data: recentMsgs } = await supabaseAdmin
      .from("messages")
      .select("sender_id, raw_payload")
      .eq("conversation_id", conv.id)
      .order("created_at", { ascending: false })
      .limit(80);

    const pushNameByPhone = new Map<string, string>();
    const pushNameByLid = new Map<string, string>();

    if (recentMsgs) {
      for (const m of recentMsgs) {
        const payload = m.raw_payload as any;
        if (!payload) continue;
        const pushName =
          payload.PushName ||
          payload.pushName ||
          payload.data?.Info?.PushName ||
          payload.data?.PushName ||
          payload.Info?.PushName;
        if (!pushName || typeof pushName !== "string") continue;

        const sender =
          payload.Sender ||
          payload.sender ||
          payload.RawSender ||
          payload.data?.Info?.Sender ||
          payload.data?.Info?.RawSender ||
          m.sender_id;
        const senderAlt =
          payload.SenderAlt ||
          payload.senderAlt ||
          payload.RawSenderAlt ||
          payload.data?.Info?.SenderAlt;

        if (sender && typeof sender === "string") {
          const clean = sender.replace(/[^\d]/g, "");
          if (clean && !pushNameByPhone.has(clean)) {
            pushNameByPhone.set(clean, pushName.trim());
          }
        }
        if (senderAlt && typeof senderAlt === "string") {
          const cleanAlt = senderAlt.replace(/[^\d]/g, "");
          if (cleanAlt && !pushNameByLid.has(cleanAlt)) {
            pushNameByLid.set(cleanAlt, pushName.trim());
          }
        }
      }
    }

    // 6. Gather all phone numbers and LIDs to resolve and check against contacts table
    const participantsPhones = new Set<string>();
    const lidsToResolve = new Set<string>();

    for (const p of rawParticipants) {
      const jid = p.JID || p.id || p.jid || "";
      const pRaw = p.PhoneNumber || p.phoneNumber || (jid.includes("@s.whatsapp.net") ? jid : "");
      const clean = pRaw ? pRaw.replace(/[^\d]/g, "") : "";
      if (clean) {
        participantsPhones.add(clean);
      } else {
        const lidRaw = p.LID || p.lid || (jid.includes("@lid") ? jid : "");
        const cleanLid = lidRaw ? lidRaw.replace(/[^\d]/g, "") : "";
        if (cleanLid) lidsToResolve.add(cleanLid);
      }
    }

    // Resolve known LIDs to real phones via whatsapp_lid_map
    const lidToPhoneMap = new Map<string, string>();
    if (lidsToResolve.size > 0 && conv.company_id) {
      try {
        const { data: lidRows } = await (supabaseAdmin.from("whatsapp_lid_map" as any) as any)
          .select("lid, phone")
          .eq("company_id", conv.company_id)
          .in("lid", Array.from(lidsToResolve));
        if (lidRows) {
          for (const row of lidRows) {
            if (row.lid && row.phone) {
              const cleanP = row.phone.replace(/[^\d]/g, "");
              if (cleanP) {
                lidToPhoneMap.set(row.lid, cleanP);
                participantsPhones.add(cleanP);
              }
            }
          }
        }
      } catch (lidErr) {
        console.warn(
          "[getWhatsAppGroupDetailsAction] Falha ao consultar whatsapp_lid_map:",
          lidErr,
        );
      }
    }

    const phoneVariantToClean = new Map<string, string>();
    for (const phone of participantsPhones) {
      const variants = getPhoneVariants(phone);
      for (const v of variants) {
        phoneVariantToClean.set(v, phone);
      }
    }

    const allSearchVariants = Array.from(phoneVariantToClean.keys());
    let dbContacts: {
      id: string;
      name: string;
      phone: string;
      profile_picture_url: string | null;
    }[] = [];

    if (allSearchVariants.length > 0 && conv.company_id) {
      const { data: contacts } = await supabaseAdmin
        .from("contacts")
        .select("id, name, phone, profile_picture_url")
        .eq("company_id", conv.company_id)
        .in("phone", allSearchVariants);
      if (contacts) {
        dbContacts = contacts;
      }
    }

    const matchedContactByPhone = new Map<string, (typeof dbContacts)[0]>();
    for (const c of dbContacts) {
      if (!c.phone) continue;
      const cleanDb = c.phone.replace(/[^\d]/g, "");
      const targetPhone = phoneVariantToClean.get(cleanDb) || cleanDb;
      matchedContactByPhone.set(targetPhone, c);
    }

    // 7. Format normalized participants list
    const participants: WhatsAppGroupParticipant[] = rawParticipants.map((p) => {
      const jid = p.JID || p.id || p.jid || "";
      const lid = p.LID || p.lid || (jid.includes("@lid") ? jid : "");
      const cleanLid = lid ? lid.replace(/[^\d]/g, "") : "";
      const pRaw = p.PhoneNumber || p.phoneNumber || (jid.includes("@s.whatsapp.net") ? jid : "");
      let cleanPhone = pRaw ? pRaw.replace(/[^\d]/g, "") : "";

      // Fallback: resolved phone from whatsapp_lid_map
      if (!cleanPhone && cleanLid && lidToPhoneMap.has(cleanLid)) {
        cleanPhone = lidToPhoneMap.get(cleanLid)!;
      }

      const isAdmin = Boolean(p.IsAdmin || p.isAdmin || p.admin);
      const isSuperAdmin =
        Boolean(p.IsSuperAdmin || p.isSuperAdmin || p.isCreator) ||
        (Boolean(ownerPn) && cleanPhone ? ownerPn.includes(cleanPhone) : false) ||
        (Boolean(ownerJid) && jid === ownerJid);

      const dbMatch = cleanPhone ? matchedContactByPhone.get(cleanPhone) : null;
      const inBase = Boolean(dbMatch);

      const pushName =
        p.DisplayName ||
        p.displayName ||
        (cleanPhone ? pushNameByPhone.get(cleanPhone) : null) ||
        (cleanLid ? pushNameByLid.get(cleanLid) : null) ||
        null;

      const name = dbMatch?.name || pushName || "";
      const avatarUrl = dbMatch?.profile_picture_url || null;

      return {
        jid,
        lid,
        phone: cleanPhone,
        name,
        pushName,
        isAdmin,
        isSuperAdmin,
        inBase,
        contactId: dbMatch?.id || null,
        avatarUrl,
      };
    });

    // Sort participants: Creator first, then Admins, then by Name / Phone
    participants.sort((a, b) => {
      if (a.isSuperAdmin && !b.isSuperAdmin) return -1;
      if (!a.isSuperAdmin && b.isSuperAdmin) return 1;
      if (a.isAdmin && !b.isAdmin) return -1;
      if (!a.isAdmin && b.isAdmin) return 1;
      return (a.name || a.phone || "").localeCompare(b.name || b.phone || "");
    });

    // 8. Fetch live group avatar and synchronize group metadata into contacts table
    let groupAvatarUrl = conv.contacts?.profile_picture_url || null;
    try {
      if (canal.provedor === "stevo") {
        const resAv = await getStevoAvatar({
          host: canal.host,
          token: canal.token,
          number: groupJid,
        });
        const found = resAv?.data?.url || resAv?.url || resAv?.profilePictureUrl;
        if (found) groupAvatarUrl = found;
      } else {
        const resAv = await getEvogoAvatar({
          host: canal.host,
          token: canal.token,
          number: groupJid,
        });
        const found = resAv?.data?.url || resAv?.url || resAv?.profilePictureUrl;
        if (found) groupAvatarUrl = found;
      }
    } catch (avErr) {
      console.warn("[getWhatsAppGroupDetailsAction] Falha ao consultar avatar do grupo:", avErr);
    }

    if (conv.contact_id) {
      const contactUpdates: any = {};
      if (
        groupName &&
        groupName !== "Grupo do WhatsApp" &&
        groupName !== "Desconhecido" &&
        conv.contacts?.name !== groupName
      ) {
        contactUpdates.name = groupName;
      }
      if (groupAvatarUrl && conv.contacts?.profile_picture_url !== groupAvatarUrl) {
        contactUpdates.profile_picture_url = groupAvatarUrl;
      }
      if (Object.keys(contactUpdates).length > 0) {
        await supabaseAdmin.from("contacts").update(contactUpdates).eq("id", conv.contact_id);
      }
    }

    return {
      success: true,
      groupJid,
      name: groupName,
      topic: groupTopic,
      avatarUrl: groupAvatarUrl,
      participantCount: rawGroupData?.ParticipantCount || participants.length,
      isAnnounce,
      isLocked,
      participants,
    };
  });

export const updateWhatsAppGroupNameAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
      name: z.string().min(1).max(100),
    }),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    const { data: conv, error: convError } = await supabaseAdmin
      .from("conversations")
      .select(
        `
        id, company_id, unit_id, channel, whatsapp_instance_id, contact_id, remote_id,
        contacts ( id, name, phone )
      `,
      )
      .eq("id", data.conversationId)
      .single();

    if (convError || !conv) throw new Error("Conversa não encontrada.");
    if (conv.company_id) await assertCompanyAccess(userId, conv.company_id);

    let groupJid = "";
    if (conv.remote_id) {
      groupJid = conv.remote_id.includes("@g.us")
        ? conv.remote_id
        : `${conv.remote_id.replace(/[^\d-]/g, "")}@g.us`;
    } else if (conv.contacts?.phone) {
      if (conv.contacts.phone.includes("@g.us")) {
        groupJid = conv.contacts.phone;
      } else {
        const clean = conv.contacts.phone.replace(/[^\d-]/g, "");
        if (clean.startsWith("120363") || clean.includes("-") || clean.length > 15) {
          groupJid = `${clean}@g.us`;
        }
      }
    }

    if (!groupJid || !groupJid.includes("@g.us")) {
      throw new Error("Esta conversa não possui um JID de grupo do WhatsApp válido.");
    }

    const canal = await abrirCanal({
      id: conv.id,
      channel: conv.channel || "whatsapp",
      unit_id: conv.unit_id,
      whatsapp_instance_id: conv.whatsapp_instance_id,
    });

    if (!canal || !canal.host || !canal.token) {
      throw new Error("Instância do WhatsApp desconectada.");
    }

    if (canal.provedor === "stevo") {
      await updateStevoGroupName({
        host: canal.host,
        token: canal.token,
        groupJid,
        name: data.name,
      });
    } else {
      await updateEvogoGroupName({
        host: canal.host,
        token: canal.token,
        groupJid,
        name: data.name,
      });
    }

    if (conv.contact_id) {
      await supabaseAdmin.from("contacts").update({ name: data.name }).eq("id", conv.contact_id);
    }

    return { success: true, name: data.name };
  });

export const updateWhatsAppGroupDescriptionAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
      description: z.string(),
    }),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    const { data: conv, error: convError } = await supabaseAdmin
      .from("conversations")
      .select(
        `
        id, company_id, unit_id, channel, whatsapp_instance_id, contact_id, remote_id,
        contacts ( id, name, phone )
      `,
      )
      .eq("id", data.conversationId)
      .single();

    if (convError || !conv) throw new Error("Conversa não encontrada.");
    if (conv.company_id) await assertCompanyAccess(userId, conv.company_id);

    let groupJid = "";
    if (conv.remote_id) {
      groupJid = conv.remote_id.includes("@g.us")
        ? conv.remote_id
        : `${conv.remote_id.replace(/[^\d-]/g, "")}@g.us`;
    } else if (conv.contacts?.phone) {
      if (conv.contacts.phone.includes("@g.us")) {
        groupJid = conv.contacts.phone;
      } else {
        const clean = conv.contacts.phone.replace(/[^\d-]/g, "");
        if (clean.startsWith("120363") || clean.includes("-") || clean.length > 15) {
          groupJid = `${clean}@g.us`;
        }
      }
    }

    if (!groupJid || !groupJid.includes("@g.us")) {
      throw new Error("Esta conversa não possui um JID de grupo do WhatsApp válido.");
    }

    const canal = await abrirCanal({
      id: conv.id,
      channel: conv.channel || "whatsapp",
      unit_id: conv.unit_id,
      whatsapp_instance_id: conv.whatsapp_instance_id,
    });

    if (!canal || !canal.host || !canal.token) {
      throw new Error("Instância do WhatsApp desconectada.");
    }

    if (canal.provedor === "stevo") {
      await updateStevoGroupDescription({
        host: canal.host,
        token: canal.token,
        groupJid,
        description: data.description,
      });
    } else {
      await updateEvogoGroupDescription({
        host: canal.host,
        token: canal.token,
        groupJid,
        description: data.description,
      });
    }

    return { success: true, description: data.description };
  });

export const syncWhatsAppGroupPhotoAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
    }),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    const { data: conv, error: convError } = await supabaseAdmin
      .from("conversations")
      .select(
        `
        id, company_id, unit_id, channel, whatsapp_instance_id, contact_id, remote_id,
        contacts ( id, name, phone, profile_picture_url )
      `,
      )
      .eq("id", data.conversationId)
      .single();

    if (convError || !conv) throw new Error("Conversa não encontrada.");
    if (conv.company_id) await assertCompanyAccess(userId, conv.company_id);

    let groupJid = "";
    if (conv.remote_id) {
      groupJid = conv.remote_id.includes("@g.us")
        ? conv.remote_id
        : `${conv.remote_id.replace(/[^\d-]/g, "")}@g.us`;
    } else if (conv.contacts?.phone) {
      if (conv.contacts.phone.includes("@g.us")) {
        groupJid = conv.contacts.phone;
      } else {
        const clean = conv.contacts.phone.replace(/[^\d-]/g, "");
        if (clean.startsWith("120363") || clean.includes("-") || clean.length > 15) {
          groupJid = `${clean}@g.us`;
        }
      }
    }

    if (!groupJid || !groupJid.includes("@g.us")) {
      throw new Error("Esta conversa não possui um JID de grupo do WhatsApp válido.");
    }

    const canal = await abrirCanal({
      id: conv.id,
      channel: conv.channel || "whatsapp",
      unit_id: conv.unit_id,
      whatsapp_instance_id: conv.whatsapp_instance_id,
    });

    if (!canal || !canal.host || !canal.token) {
      throw new Error("Instância do WhatsApp desconectada.");
    }

    let liveAvatarUrl: string | null = null;
    try {
      if (canal.provedor === "stevo") {
        const resAv = await getStevoAvatar({
          host: canal.host,
          token: canal.token,
          number: groupJid,
        });
        liveAvatarUrl = resAv?.data?.url || resAv?.url || resAv?.profilePictureUrl || null;
      } else {
        const resAv = await getEvogoAvatar({
          host: canal.host,
          token: canal.token,
          number: groupJid,
        });
        liveAvatarUrl = resAv?.data?.url || resAv?.url || resAv?.profilePictureUrl || null;
      }
    } catch (e: any) {
      throw new Error("Não foi possível buscar a foto do grupo no WhatsApp.");
    }

    if (!liveAvatarUrl) {
      throw new Error("Este grupo não possui foto de perfil configurada no WhatsApp.");
    }

    let permanentUrl = liveAvatarUrl;
    if (conv.contact_id) {
      try {
        permanentUrl =
          (await persistirAvatarContatoNoStorage(conv.contact_id, liveAvatarUrl)) || liveAvatarUrl;
      } catch {
        // fallback
      }
      await supabaseAdmin
        .from("contacts")
        .update({ profile_picture_url: permanentUrl })
        .eq("id", conv.contact_id);
    }

    return { success: true, avatarUrl: permanentUrl };
  });

export const syncMissingWhatsAppGroupsAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationIds: z.array(z.string().uuid()).optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;

    let convsQuery = supabaseAdmin.from("conversations").select(`
        id, company_id, unit_id, channel, whatsapp_instance_id, contact_id, remote_id,
        contacts ( id, name, phone, profile_picture_url )
      `);

    if (data.conversationIds && data.conversationIds.length > 0) {
      convsQuery = convsQuery.in("id", data.conversationIds.slice(0, 20));
    } else {
      convsQuery = convsQuery.limit(20);
    }

    const { data: convs, error } = await convsQuery;
    if (error || !convs) return { success: false, updatedCount: 0 };

    let updatedCount = 0;
    for (const conv of convs) {
      const contact = (Array.isArray(conv.contacts) ? conv.contacts[0] : conv.contacts) as any;
      if (!contact || !conv.contact_id) continue;

      if (conv.company_id) {
        try {
          await assertCompanyAccess(userId, conv.company_id);
        } catch {
          continue;
        }
      }

      const cleanPhone = contact.phone ? contact.phone.replace(/[^\d-]/g, "") : "";
      const isGroup =
        conv.channel === "whatsapp_group" ||
        conv.remote_id?.includes("@g.us") ||
        contact.phone?.includes("@g.us") ||
        cleanPhone.startsWith("120363") ||
        (cleanPhone.includes("-") && cleanPhone.length > 14);

      if (!isGroup) continue;

      // Se já tem foto permanente no Supabase Storage e tem nome válido (não é JID/Desconhecido), pula
      const hasValidName =
        contact.name &&
        contact.name !== "Desconhecido" &&
        contact.name !== "Grupo do WhatsApp" &&
        !contact.name.startsWith("120363");
      const hasPermanentPic =
        contact.profile_picture_url && contact.profile_picture_url.includes("supabase.co/storage");

      if (hasValidName && hasPermanentPic) continue;

      try {
        const syncRes = await syncContactProfile(conv.contact_id, conv.whatsapp_instance_id);
        if (syncRes.success) {
          updatedCount++;
        }
      } catch (e) {
        console.warn(`[syncMissingWhatsAppGroupsAction] Falha ao sincronizar grupo ${conv.id}:`, e);
      }
    }

    return { success: true, updatedCount };
  });

export const scheduleChatMessageAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
      text: z.string().min(1),
      scheduledAt: z.string(), // ISO string
      mediaType: z.enum(["image", "video", "audio", "document"]).optional(),
      mediaBase64: z.string().optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    await assertConversationAccess(userId, data.conversationId);

    const { scheduleMessage } = await import("@/lib/server/scheduled-messages");

    let mediaUrlToSend: string | null = null;
    if (data.mediaBase64 && data.mediaType) {
      if (data.mediaBase64.startsWith("data:")) {
        const match = data.mediaBase64.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/);
        if (match) {
          const mimeType = match[1];
          const base64Data = match[2];
          const buffer = Buffer.from(base64Data, "base64");
          const ext = mimeType.split("/")[1] || "bin";
          const fileName = `${data.conversationId}/${Date.now()}.${ext}`;

          const { data: uploadData, error: uploadError } = await supabaseAdmin.storage
            .from("media")
            .upload(fileName, buffer, {
              contentType: mimeType,
              upsert: false,
              cacheControl: "31536000, must-revalidate",
            });

          if (!uploadError && uploadData) {
            const { data: publicUrlData } = supabaseAdmin.storage
              .from("media")
              .getPublicUrl(uploadData.path);
            mediaUrlToSend = publicUrlData.publicUrl;
          }
        }
      } else if (data.mediaBase64.startsWith("http")) {
        mediaUrlToSend = data.mediaBase64;
      }
    }

    const scheduled = await scheduleMessage({
      companyId: "", // Será resolvido automaticamente pela conversa
      conversationId: data.conversationId,
      creatorType: "user",
      userId,
      content: data.text,
      mediaType: data.mediaType || null,
      mediaUrl: mediaUrlToSend,
      scheduledAt: data.scheduledAt,
    });

    return { success: true, scheduled };
  });

export const listScheduledMessagesAction = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      conversationId: z.string().uuid(),
    }),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    await assertConversationAccess(userId, data.conversationId);

    const { listPendingScheduledMessages } = await import("@/lib/server/scheduled-messages");
    const list = await listPendingScheduledMessages(data.conversationId);
    return { success: true, list };
  });

export const cancelScheduledMessageAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      scheduledId: z.string().uuid(),
      reason: z.string().optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    const { cancelScheduledMessageById } = await import("@/lib/server/scheduled-messages");
    const result = await cancelScheduledMessageById(
      data.scheduledId,
      data.reason || "Cancelado pelo usuário",
    );
    return { success: true, result };
  });
