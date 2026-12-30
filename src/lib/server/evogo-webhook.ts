import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { conferirPorta } from "./webhook-auth";
import { atualizarStatusPeloWebhook } from "./whatsapp-conexao";
import { getPhoneVariants } from "@/lib/utils";
import { enqueueAiMessage, scheduleAiMessage } from "./ai-queue";
import { handleAwayModeForIncomingMessage } from "./away-mode";
import {
  isPlaceholderOrUsername,
  resolveAiAgentForConversation,
  sanitizeHumanName,
} from "./ai-generator";
import { syncContactProfile } from "@/lib/api/chat.functions";
import { extractExternalAdReply, processAndCacheAdPreview } from "./ad-preview-cache";
import { dispatchAutomationEvent } from "./automation-engine";
import { sendMetaCapiEvent } from "./meta-capi";
import { drainInbox, processWithInbox, type InboxProcessOptions } from "./webhook-inbox";
import {
  insertContactOrFindExisting,
  isProvisionalPhone,
  learnLidFromOwnMessage,
  promoteProvisionalContact,
  rememberLid,
  resolveLidPhone,
} from "./whatsapp-lid";
import { handlePollUpdate } from "./whatsapp-poll";

// Called by server.ts - reads body and processes in background, returns 200 immediately
export async function handleEvogoWebhook(request: Request): Promise<Response> {
  try {
    /**
     * A tranca. O Evogo não assina o corpo, então a única que serve é o
     * segredo na URL: `?k=<EVOGO_WEBHOOK_SECRET>`.
     *
     * Enquanto a variável não estiver definida a porta segue aberta, com um
     * aviso por processo — fechar antes de trocar a URL no painel do provedor
     * derrubaria o atendimento de todos os clientes de uma vez.
     */
    const porta = await conferirPorta(request, {
      provedor: "evogo",
      segredoDaUrl: process.env.EVOGO_WEBHOOK_SECRET,
    });
    if (!porta.ok) return porta.resposta;

    const body = JSON.parse(porta.corpoBruto);

    // In serverless environments like Vercel, we MUST await the processing
    // otherwise the function is killed the moment we return the Response.
    // Eventos com dados passam pela caixa de entrada (webhook_inbox): se o
    // processamento falhar, o payload fica salvo e é reprocessado depois.
    const instanceName = body.instanceName || body.instance || "";
    const info = body.data?.Info;
    const chatTarget =
      info?.Chat ||
      info?.Sender ||
      info?.SenderAlt ||
      body.data?.key?.remoteJid ||
      body.data?.message?.key?.remoteJid ||
      body.data?.JID ||
      "";
    const chatKey = chatTarget ? `${instanceName}:${chatTarget}` : instanceName || "global";

    if (INBOX_EVENTS.has(body?.event)) {
      await processWithInbox(
        "evogo",
        body,
        {
          event: body.event,
          instanceName: instanceName || null,
          externalId: body.data?.Info?.ID || body.data?.key?.id || null,
          chatKey,
          // Eventos com @lid ficam guardados para diagnóstico de contatos LID/número
          keepPayload: porta.corpoBruto.includes("@lid"),
        },
        processEvogoWebhookBody,
      );
    } else {
      await processEvogoWebhookBody(body).catch((err) => console.error("Webhook error:", err));
    }

    // Reprocessa "de carona" itens pendentes de falhas anteriores
    await drainInbox("evogo", processEvogoWebhookBody);

    return new Response("OK", { status: 200 });
  } catch (err) {
    console.error("Webhook parse/process error:", err);
    return new Response("OK", { status: 200 });
  }
}

import * as fs from "fs";

// Eventos que geram/alteram dados e por isso passam pela caixa de entrada
const INBOX_EVENTS = new Set([
  "Message",
  "SendMessage",
  "messages.upsert",
  "messages.update",
  "PushName",
]);

// Reprocessamento: não aciona a IA para mensagens mais antigas que isso
const RETRY_AI_MAX_AGE_MS = 10 * 60 * 1000;

export async function processEvogoWebhookBody(
  body: any,
  opts: InboxProcessOptions = { isRetry: false },
): Promise<void> {
  // Horário original da mensagem no WhatsApp (usado no reprocessamento)
  const originalTimestamp: string | null = body?.data?.Info?.Timestamp || null;
  try {
    // Log webhook without base64 to avoid blocking Node.js with huge strings
    const logBody = JSON.parse(JSON.stringify(body));
    if (logBody?.data?.Message?.base64)
      logBody.data.Message.base64 = `[base64 ~${Math.round(logBody.data.Message.base64.length / 1024)}kB omitted]`;
    if (logBody?.data?.base64)
      logBody.data.base64 = `[base64 ~${Math.round(logBody.data.base64.length / 1024)}kB omitted]`;
    console.log(new Date().toISOString() + " WEBHOOK IN: " + JSON.stringify(logBody) + "\n");
    console.log("EvoGo Webhook received:", JSON.stringify(logBody, null, 2));

    // Dump to file for debugging
    try {
      // fs.writeFileSync('webhook-debug.json', JSON.stringify(logBody, null, 2));
    } catch (e) {
      console.error("Failed to write webhook-debug.json", e);
    }
    // --- Conexão (Connected / LoggedOut...): atualiza o status do canal ---
    if (await atualizarStatusPeloWebhook("evogo", body)) return;

    // --- Handle PushName (CTWA LID Resolution) ---
    if (body.event === "PushName") {
      const instanceName = body.instance || body.instanceName;
      const jid = body.data?.JID;
      const jidAlt = body.data?.JIDAlt;
      const newPushName = body.data?.NewPushName;

      if (
        instanceName &&
        jid &&
        jidAlt &&
        jid.includes("@lid") &&
        jidAlt.includes("@s.whatsapp.net")
      ) {
        const lidNumber = jid.split("@")[0];
        const realNumber = jidAlt.split("@")[0];

        const { data: instance } = await supabaseAdmin
          .from("whatsapp_instances")
          .select("company_id")
          .eq("instance_name", instanceName)
          .single();

        if (instance) {
          // Guarda o par mesmo sem contato: o PushName costuma chegar antes da 1ª mensagem
          await rememberLid(instance.company_id, lidNumber, realNumber, "pushname");

          const { data: contact } = await supabaseAdmin
            .from("contacts")
            .select("id, phone")
            .eq("company_id", instance.company_id)
            .or(`phone.eq.${lidNumber},whatsapp_lid.eq.${lidNumber}`)
            .maybeSingle();

          if (contact) {
            const updatePayload: any = {
              whatsapp_lid: lidNumber,
              phone: realNumber,
            };
            if (newPushName && newPushName !== "Desconhecido") {
              updatePayload.name = newPushName;
            }
            await supabaseAdmin.from("contacts").update(updatePayload).eq("id", contact.id);
            console.log(
              `[evogo-webhook] CTWA LID Unificado: LID ${lidNumber} -> Real ${realNumber}`,
            );
          }
        }
      }
      return;
    }

    // --- Handle Receipt (Confirmação de leitura do WhatsApp) para taxa de leitura das campanhas ---
    if (body.event === "Receipt" || body.event === "receipt") {
      const receiptType = String(body.data?.Type || body.state || "").toLowerCase();
      const isReadReceipt =
        receiptType === "read" || receiptType === "read-self" || receiptType === "played";

      if (isReadReceipt) {
        const rawIds =
          body.data?.MessageIDs ||
          body.data?.messageIds ||
          body.data?.MessageID ||
          body.data?.id ||
          body.data?.key?.id;

        const messageIds: string[] = Array.isArray(rawIds)
          ? rawIds
          : typeof rawIds === "string"
            ? [rawIds]
            : [];

        if (messageIds.length > 0) {
          const timestamp = body.data?.Timestamp || null;
          try {
            const { markCampaignRecipientsRead } = await import("./campaign-processor");
            await markCampaignRecipientsRead(messageIds, timestamp);
          } catch (e) {
            console.error("[evogo-webhook] Error updating campaign read receipts:", e);
          }
        }
      }
      return;
    }

    // Handle message.upsert (Baileys/Evolution API format) or Message/SendMessage (WhatsMeow/EvoGo format)
    if (
      body.event === "messages.upsert" ||
      body.event === "messages.update" ||
      body.event === "Message" ||
      body.event === "SendMessage"
    ) {
      const instanceName = body.instance || body.instanceName;

      let messageData;
      let isFromMe = false;
      let remoteJid = "";
      let pushName = "Desconhecido";
      let textContent = "";
      let phoneNumber: string | null = "";
      let mediaType = "text";
      let mediaUrl: string | null = null;
      let audioBase64: string | null = null;
      let remoteMsgId: string | null = null;
      let quotedStanzaId: string | null = null;
      let quotedContent: string | null = null;
      let actualGroupName: string | null = null;
      let extractedLid: string | null = null;

      const metadata: any = {};

      if (body.event === "Message" || body.event === "SendMessage") {
        // WhatsMeow / EvoGo native format
        const info = body.data?.Info;
        let msg = body.data?.Message;

        if (!info || !msg) return;

        // Se a mensagem foi enviada pelo celular físico, o WhatsApp Multi-Device encapsula em deviceSentMessage
        const deviceSent =
          msg?.deviceSentMessage ||
          body.data?.deviceSentMessage ||
          body.data?.message?.deviceSentMessage;

        const destinationJid: string | null =
          deviceSent?.destinationJid ||
          deviceSent?.destinationJID ||
          deviceSent?.DestinationJID ||
          null;

        if (deviceSent?.message) {
          msg = { ...deviceSent.message, ...msg };
        }

        // Ignorar status/broadcasts e newsletters
        if (
          info.Chat?.includes("@broadcast") ||
          info.Chat?.includes("@newsletter") ||
          info.RecipientAlt?.includes("@broadcast") ||
          info.RecipientAlt?.includes("@newsletter")
        ) {
          console.log(
            `[evogo-webhook] Ignorando mensagem de broadcast/newsletter (${info.Chat || info.Sender})`,
          );
          return;
        }

        isFromMe = info.IsFromMe;
        const isGroupMsg = Boolean(
          info.IsGroup || info.Chat?.includes("@g.us") || destinationJid?.includes("@g.us"),
        );

        const getPhone = (jids: (string | undefined)[]) => {
          if (isGroupMsg) {
            const groupJid = jids.find((j) => j && j.includes("@g.us"));
            if (groupJid) return groupJid.split("@")[0];
          }

          const real = jids.find((j) => j && j.includes("@s.whatsapp.net"));
          if (real) return real.split("@")[0];

          const fallback = jids.find(
            (j) =>
              j &&
              !j.includes("@lid") &&
              !j.includes("@g.us") &&
              !j.includes("@broadcast") &&
              !j.includes("@newsletter") &&
              j.trim() !== "",
          );
          if (fallback) return fallback.split("@")[0];
          return null;
        };

        const getLid = (jids: (string | undefined)[]) => {
          if (isGroupMsg) return null;
          const lid = jids.find((j) => j && j.includes("@lid"));
          if (lid) return lid.split("@")[0];
          return null;
        };

        if (isGroupMsg) {
          remoteJid = destinationJid || info.Chat;
          phoneNumber = remoteJid.split("@")[0];
          extractedLid = null;
        } else if (isFromMe) {
          // Quando a mensagem é enviada pelo celular físico (eco/deviceSentMessage):
          // 1. Se veio destinationJid, ele é o destinatário real (ex: cliente ou LID da cliente)
          // 2. Se info.Chat é o próprio número da instância (ou do remetente), prioriza RecipientAlt ou destinationJid
          const targetJid =
            destinationJid ||
            (info.RecipientAlt && !info.RecipientAlt.includes("@broadcast")
              ? info.RecipientAlt
              : null) ||
            info.Chat;

          remoteJid = targetJid || "";
          if (targetJid?.includes("@lid")) {
            extractedLid = targetJid.split("@")[0];
            phoneNumber = getPhone([destinationJid, info.RecipientAlt]);
          } else {
            phoneNumber = getPhone([destinationJid, info.RecipientAlt, info.Chat]);
            extractedLid = getLid([destinationJid, info.RecipientAlt, info.Chat]);
          }
        } else {
          remoteJid = info.Chat || info.Sender || info.SenderAlt;
          phoneNumber = getPhone([info.Chat, info.Sender, info.SenderAlt]);
          extractedLid = getLid([info.Chat, info.Sender, info.SenderAlt]);
        }
        pushName = info.PushName || "Desconhecido";
        remoteMsgId = info.ID;

        if (
          body.data?.groupData?.Name ||
          body.data?.groupName ||
          body.data?.chatName ||
          body.data?.name
        ) {
          actualGroupName =
            body.data?.groupData?.Name ||
            body.data?.groupName ||
            body.data?.chatName ||
            body.data?.name;
        }

        // Parse quoted messages and external ad reply
        const rawContextInfo =
          msg.extendedTextMessage?.contextInfo ||
          msg.imageMessage?.contextInfo ||
          msg.videoMessage?.contextInfo ||
          msg.audioMessage?.contextInfo ||
          msg.documentMessage?.contextInfo ||
          msg.stickerMessage?.contextInfo ||
          msg.ptvMessage?.contextInfo;

        if (body.data?.isQuoted && body.data?.quoted) {
          quotedStanzaId = body.data.quoted.stanzaID || body.data.quoted.stanzaId;
          const qm = body.data.quoted.quotedMessage;
          quotedContent =
            qm?.conversation ||
            qm?.extendedTextMessage?.text ||
            qm?.imageMessage?.caption ||
            (qm?.audioMessage
              ? "🎵 Áudio"
              : qm?.videoMessage || qm?.ptvMessage
                ? "🎥 Vídeo"
                : qm?.documentMessage
                  ? "📄 Documento"
                  : qm?.stickerMessage
                    ? "🖼️ Figurinha"
                    : null);
        } else if (rawContextInfo?.stanzaID || rawContextInfo?.stanzaId) {
          quotedStanzaId = rawContextInfo.stanzaID || rawContextInfo.stanzaId;
          const qm = rawContextInfo.quotedMessage;
          quotedContent =
            qm?.conversation ||
            qm?.extendedTextMessage?.text ||
            qm?.imageMessage?.caption ||
            (qm?.audioMessage
              ? "🎵 Áudio"
              : qm?.videoMessage || qm?.ptvMessage
                ? "🎥 Vídeo"
                : qm?.documentMessage
                  ? "📄 Documento"
                  : qm?.stickerMessage
                    ? "🖼️ Figurinha"
                    : null);
        }

        const ci = msg.extendedTextMessage?.contextInfo;
        if (ci) {
          if (ci.externalAdReply) metadata.externalAdReply = ci.externalAdReply;
          if (ci.conversionSource) metadata.conversionSource = ci.conversionSource;
          if (ci.conversionData) metadata.conversionData = ci.conversionData;
          if (ci.ctwaPayload) metadata.ctwaPayload = ci.ctwaPayload;
          if (ci.ctwaSignals) metadata.ctwaSignals = ci.ctwaSignals;
          if (ci.entryPointConversionApp)
            metadata.entryPointConversionApp = ci.entryPointConversionApp;
          if (ci.entryPointConversionSource)
            metadata.entryPointConversionSource = ci.entryPointConversionSource;
        }

        if (!metadata.externalAdReply) {
          const fallbackAd = extractExternalAdReply(msg, body.data);
          if (fallbackAd) metadata.externalAdReply = fallbackAd;
        }

        // 1. Handle Protocol Messages (Edit, Ephemeral, Revoke)
        if (msg.protocolMessage) {
          if (msg.protocolMessage.type === 14 || msg.protocolMessage.type === "MESSAGE_EDIT") {
            const targetId = msg.protocolMessage.key?.ID || msg.protocolMessage.key?.id;
            const editedMsg = msg.protocolMessage.editedMessage;
            const newText = editedMsg?.conversation || editedMsg?.extendedTextMessage?.text;

            if (targetId && newText) {
              console.log(
                `[evogo-webhook] Updating message ${targetId} with edited text: ${newText}`,
              );
              await supabaseAdmin
                .from("messages")
                .update({
                  content: `✏️ *Editado:* ${newText}`,
                  is_edited: true,
                })
                .eq("remote_msg_id", targetId);
            } else if (targetId) {
              console.log(
                `[evogo-webhook] Marking message ${targetId} as edited (protocolMessage without decrypted text)`,
              );
              await supabaseAdmin
                .from("messages")
                .update({ is_edited: true })
                .eq("remote_msg_id", targetId);
            }
            return;
          } else if (
            msg.protocolMessage.type === 3 ||
            msg.protocolMessage.type === "EPHEMERAL_SETTING"
          ) {
            textContent = "⏱️ *Aviso:* Configuração de mensagens temporárias alterada.";
          } else if (msg.protocolMessage.type === 0 || msg.protocolMessage.type === "REVOKE") {
            const targetId = msg.protocolMessage.key?.id || msg.protocolMessage.key?.ID;
            if (targetId) {
              console.log("[evogo-webhook] Revoking message ID:", targetId);
              const { error } = await supabaseAdmin
                .from("messages")
                .update({ is_deleted: true })
                .eq("remote_msg_id", targetId);
              if (error) console.error("[evogo-webhook] Error revoking message:", error);
            }
            return;
          } else {
            return;
          }
        }

        // 2. Handle secretEncryptedMessage / Edit events without decrypted text
        if (msg.secretEncryptedMessage || info?.Edit === "1" || body.data?.IsEdit) {
          const targetId =
            msg.secretEncryptedMessage?.targetMessageKey?.ID ||
            msg.secretEncryptedMessage?.targetMessageKey?.id;

          if (targetId) {
            console.log(
              `[evogo-webhook] Marking target message ${targetId} as edited (secretEncryptedMessage/Edit)`,
            );
            await supabaseAdmin
              .from("messages")
              .update({ is_edited: true })
              .eq("remote_msg_id", targetId);
          } else {
            console.log("[evogo-webhook] Ignoring secretEncryptedMessage without targetId");
          }
          return;
        }

        // 3. Handle Reactions
        if (info?.Type === "reaction" || msg.reactionMessage) {
          const targetId = msg.reactionMessage?.key?.ID || msg.reactionMessage?.key?.id;
          const emoji = msg.reactionMessage?.text || "";
          if (targetId) {
            return await handleReaction(targetId, emoji);
          }
          return;
        }

        // 3.1 Handle Poll Updates (votos em enquete)
        if (info?.Type === "poll" || msg.pollUpdateMessage) {
          const pollUpdate = msg.pollUpdateMessage || body.data?.Message?.pollUpdateMessage;
          if (pollUpdate) {
            await handlePollUpdate(pollUpdate, info, body.data, "evogo-webhook");
            return;
          }
        }

        // 4. Standard Message Types
        if (msg.conversation) {
          textContent = msg.conversation;
        } else if (msg.extendedTextMessage?.text) {
          textContent = msg.extendedTextMessage.text;
        } else if (msg.imageMessage) {
          mediaType = "image";
          textContent = msg.imageMessage.caption || "📷 Imagem";
          // EvoGo provides decrypted base64 - prefer it over thumbnail for full quality
          if (msg.base64) {
            mediaUrl = `data:${msg.imageMessage.mimetype || "image/jpeg"};base64,${msg.base64}`;
          } else if (msg.imageMessage.jpegThumbnail) {
            mediaUrl = `data:image/jpeg;base64,${msg.imageMessage.jpegThumbnail}`;
          }
        } else if (msg.videoMessage) {
          mediaType = "video";
          textContent = msg.videoMessage.caption || "🎥 Vídeo";
          if (msg.videoMessage.jpegThumbnail) {
            // Show thumbnail as image preview for videos
            mediaUrl = `data:image/jpeg;base64,${msg.videoMessage.jpegThumbnail}`;
          }
        } else if (msg.audioMessage) {
          mediaType = "audio";
          textContent = "🎵 Áudio";
          if (msg.base64) {
            audioBase64 = msg.base64;
            mediaUrl = `data:${msg.audioMessage.mimetype || "audio/ogg"};base64,${msg.base64}`;
          }
        } else if (msg.ptvMessage) {
          mediaType = "video";
          textContent = "🎥 Vídeo Instantâneo";
          metadata.is_ptv = true;
          if (msg.base64) {
            mediaUrl = `data:${msg.ptvMessage.mimetype || "video/mp4"};base64,${msg.base64}`;
          } else if (msg.ptvMessage.jpegThumbnail) {
            mediaUrl = `data:image/jpeg;base64,${msg.ptvMessage.jpegThumbnail}`;
          }
        } else if (msg.documentMessage) {
          mediaType = "document";
          textContent = msg.documentMessage.fileName || "📄 Documento";
          if (msg.base64) {
            mediaUrl = `data:${msg.documentMessage.mimetype || "application/pdf"};base64,${msg.base64}`;
          }
        } else if (msg.stickerMessage) {
          mediaType = "image";
          textContent = "🖼️ Figurinha";
          if (msg.base64) {
            mediaUrl = `data:${msg.stickerMessage.mimetype || "image/webp"};base64,${msg.base64}`;
          } else if (msg.stickerMessage.jpegThumbnail) {
            mediaUrl = `data:image/jpeg;base64,${msg.stickerMessage.jpegThumbnail}`;
          }
        } else if (msg.contactMessage || msg.contactsArrayMessage) {
          mediaType = "text";
          textContent = "👤 Contato(s) recebido(s)";

          let contactsList = [];
          if (msg.contactMessage) {
            contactsList.push(msg.contactMessage);
          } else if (msg.contactsArrayMessage?.contacts) {
            contactsList = msg.contactsArrayMessage.contacts;
          }

          const parsedContacts = [];
          for (const c of contactsList) {
            if (c.vcard) {
              const nameMatch = c.vcard.match(/FN:(.+)/);
              const waidMatch = c.vcard.match(/waid=(\d+)/);
              const phoneMatch = c.vcard.match(/TEL.*:(.+)/);
              const photoMatch = c.vcard.match(/PHOTO.*?BASE64:([^\n\r]+)/i);

              const name = nameMatch ? nameMatch[1].trim() : c.displayName;
              const waid = waidMatch ? waidMatch[1].trim() : null;
              const phone = phoneMatch ? phoneMatch[1].trim() : null;
              const photo = photoMatch ? photoMatch[1].trim() : null;

              if (name || waid || phone) {
                parsedContacts.push({ name, waid, phone, photo });
              }
            }
          }
          if (parsedContacts.length > 0) {
            metadata.contacts = parsedContacts;
          }
        } else if (msg.locationMessage || msg.liveLocationMessage) {
          mediaType = "text";
          textContent = "📍 Localização recebida";
          const locMsg = msg.locationMessage || msg.liveLocationMessage;
          if (locMsg.degreesLatitude && locMsg.degreesLongitude) {
            metadata.location = {
              lat: locMsg.degreesLatitude,
              lng: locMsg.degreesLongitude,
            };
            if (locMsg.name) metadata.location.name = locMsg.name;
            if (locMsg.address) metadata.location.address = locMsg.address;
            if (locMsg.jpegThumbnail || locMsg.JPEGThumbnail)
              metadata.location.thumbnail = locMsg.jpegThumbnail || locMsg.JPEGThumbnail;
          }
        } else if (
          msg.pollCreationMessage ||
          msg.pollCreationMessageV2 ||
          msg.pollCreationMessageV3
        ) {
          mediaType = "text";
          const pollObj =
            msg.pollCreationMessage || msg.pollCreationMessageV2 || msg.pollCreationMessageV3;
          textContent = "📊 Enquete: " + (pollObj?.name || "Votação");
          if (pollObj?.options) {
            metadata.poll = {
              name: pollObj.name || "Votação",
              options: pollObj.options.map((o: any) => o.optionName),
              messageSecret: msg.messageContextInfo?.messageSecret || null,
            };
          }
        } else if (msg.orderMessage) {
          mediaType = "text";
          const count = msg.orderMessage.itemCount || 1;
          const title = msg.orderMessage.orderTitle || "Pedido via catálogo";
          textContent = `🛍️ *Pedido feito via catálogo*\n• ${count} ${count > 1 ? "itens" : "item"}: ${title}`;
          metadata.order = {
            orderId: msg.orderMessage.orderID,
            orderTitle: msg.orderMessage.orderTitle,
            itemCount: msg.orderMessage.itemCount,
            sellerJid: msg.orderMessage.sellerJID,
            thumbnail: msg.orderMessage.thumbnail || null,
          };
        } else if (msg.pollUpdateMessage) {
          await handlePollUpdate(msg.pollUpdateMessage, info, body.data, "evogo-webhook");
          return;
        } else if (
          info?.Type === "call" ||
          msg.messageStubType === "CALL_MISSED_VOICE" ||
          msg.messageStubType === "CALL_MISSED_VIDEO" ||
          msg.messageStubType === 40 ||
          msg.messageStubType === 41
        ) {
          mediaType = "text";
          textContent = "📞 Chamada de voz/vídeo perdida";
        } else if (msg.albumMessage) {
          // albumMessage is just an album cover notification - images arrive as separate imageMessage events
          return;
        } else if (info?.Type === "text" && !msg.conversation && !msg.extendedTextMessage) {
          // Ignore empty text messages (like PushName or system events sent as messages)
          console.log("[evogo-webhook] Ignoring empty text message");
          return;
        }

        // Native decryption fallback if EvoGo did not send base64 but sent the encrypted URL and mediaKey
        if (!msg.base64 && mediaType !== "text") {
          const mediaObj =
            msg.ptvMessage ||
            msg.videoMessage ||
            msg.imageMessage ||
            msg.audioMessage ||
            msg.documentMessage ||
            msg.stickerMessage;
          if (mediaObj && mediaObj.URL && mediaObj.mediaKey) {
            try {
              const { decryptWhatsAppMedia } = await import("./whatsapp-decrypt");

              let typeKey = "document";
              if (msg.ptvMessage || msg.videoMessage) typeKey = "video";
              else if (msg.imageMessage || msg.stickerMessage) typeKey = "image";
              else if (msg.audioMessage) typeKey = "audio";

              console.log(`[webhook] Native decrypting ${typeKey} for ${remoteJid}...`);
              const decryptedBuf = await decryptWhatsAppMedia(
                mediaObj.URL,
                mediaObj.mediaKey,
                typeKey,
              );

              const mime =
                mediaObj.mimetype ||
                (typeKey === "video"
                  ? "video/mp4"
                  : typeKey === "image"
                    ? "image/jpeg"
                    : typeKey === "audio"
                      ? "audio/ogg"
                      : "application/pdf");
              mediaUrl = `data:${mime};base64,${decryptedBuf.toString("base64")}`;

              if (typeKey === "audio") {
                audioBase64 = decryptedBuf.toString("base64");
              }
              console.log(`[webhook] Native decryption successful (${decryptedBuf.length} bytes)`);
            } catch (err) {
              console.error("[webhook] Native decryption failed:", err);
            }
          }
        }
      } else {
        // Baileys format
        const messageData = body.data?.message || body.message || body;
        isFromMe = messageData.key?.fromMe || false;
        remoteJid = messageData.key?.remoteJid || "";
        pushName = messageData.pushName || "Desconhecido";

        const deviceSent =
          messageData?.message?.deviceSentMessage ||
          body.data?.message?.deviceSentMessage ||
          body.data?.deviceSentMessage;

        const destinationJid =
          deviceSent?.destinationJid ||
          deviceSent?.destinationJID ||
          deviceSent?.DestinationJID ||
          null;

        if (destinationJid && isFromMe) {
          remoteJid = destinationJid;
        }

        // Ignorar broadcasts e newsletters
        if (remoteJid.includes("@broadcast") || remoteJid.includes("@newsletter")) {
          console.log(`[evogo-webhook] Ignorando broadcast/newsletter (${remoteJid})`);
          return;
        }

        if (remoteJid.includes("@g.us")) {
          phoneNumber = remoteJid.split("@")[0];
          extractedLid = null;
        } else if (remoteJid.includes("@lid")) {
          extractedLid = remoteJid.split("@")[0];
          phoneNumber = null;
        } else {
          phoneNumber = remoteJid ? remoteJid.split("@")[0] : null;
        }
        remoteMsgId = messageData.key?.id || null;

        let msgType = messageData.message;
        if (deviceSent?.message) {
          msgType = { ...deviceSent.message, ...msgType };
        }
        const base64Content = body.base64 || messageData.base64;

        const rawContextInfo2 =
          msgType?.extendedTextMessage?.contextInfo ||
          msgType?.imageMessage?.contextInfo ||
          msgType?.videoMessage?.contextInfo ||
          msgType?.audioMessage?.contextInfo ||
          msgType?.documentMessage?.contextInfo ||
          msgType?.stickerMessage?.contextInfo ||
          msgType?.ptvMessage?.contextInfo;

        if (rawContextInfo2?.stanzaID || rawContextInfo2?.stanzaId) {
          quotedStanzaId = rawContextInfo2.stanzaID || rawContextInfo2.stanzaId;
          const qm = rawContextInfo2.quotedMessage;
          quotedContent =
            qm?.conversation ||
            qm?.extendedTextMessage?.text ||
            qm?.imageMessage?.caption ||
            (qm?.audioMessage
              ? "🎵 Áudio"
              : qm?.videoMessage || qm?.ptvMessage
                ? "🎥 Vídeo"
                : qm?.documentMessage
                  ? "📄 Documento"
                  : qm?.stickerMessage
                    ? "🖼️ Figurinha"
                    : null);
        }

        const ci2 = msgType?.extendedTextMessage?.contextInfo;
        if (ci2) {
          if (ci2.externalAdReply) metadata.externalAdReply = ci2.externalAdReply;
          if (ci2.conversionSource) metadata.conversionSource = ci2.conversionSource;
          if (ci2.conversionData) metadata.conversionData = ci2.conversionData;
          if (ci2.ctwaPayload) metadata.ctwaPayload = ci2.ctwaPayload;
          if (ci2.ctwaSignals) metadata.ctwaSignals = ci2.ctwaSignals;
          if (ci2.entryPointConversionApp)
            metadata.entryPointConversionApp = ci2.entryPointConversionApp;
          if (ci2.entryPointConversionSource)
            metadata.entryPointConversionSource = ci2.entryPointConversionSource;
        }

        if (!metadata.externalAdReply) {
          const fallbackAd = extractExternalAdReply(msgType, body.data);
          if (fallbackAd) metadata.externalAdReply = fallbackAd;
        }

        if (msgType) {
          if (msgType.conversation) {
            textContent = msgType.conversation;
          } else if (msgType.extendedTextMessage?.text) {
            textContent = msgType.extendedTextMessage.text;
          } else if (msgType.imageMessage) {
            mediaType = "image";
            textContent = msgType.imageMessage.caption || "📷 Imagem";
            if (base64Content) {
              mediaUrl = `data:${msgType.imageMessage.mimetype || "image/jpeg"};base64,${base64Content}`;
            } else if (msgType.imageMessage.jpegThumbnail) {
              mediaUrl = `data:image/jpeg;base64,${msgType.imageMessage.jpegThumbnail}`;
            }
          } else if (msgType.videoMessage) {
            mediaType = "video";
            textContent = msgType.videoMessage.caption || "🎥 Vídeo";
            if (base64Content) {
              mediaUrl = `data:${msgType.videoMessage.mimetype || "video/mp4"};base64,${base64Content}`;
            } else if (msgType.videoMessage.jpegThumbnail) {
              mediaUrl = `data:image/jpeg;base64,${msgType.videoMessage.jpegThumbnail}`;
            }
          } else if (msgType.audioMessage) {
            mediaType = "audio";
            textContent = "🎵 Áudio";
            if (base64Content) {
              audioBase64 = base64Content;
              mediaUrl = `data:${msgType.audioMessage.mimetype || "audio/ogg"};base64,${base64Content}`;
            }
          } else if (msgType.ptvMessage) {
            mediaType = "video";
            textContent = "🎥 Vídeo Instantâneo";
            metadata.is_ptv = true;
            if (base64Content) {
              mediaUrl = `data:${msgType.ptvMessage.mimetype || "video/mp4"};base64,${base64Content}`;
            } else if (msgType.ptvMessage.jpegThumbnail) {
              mediaUrl = `data:image/jpeg;base64,${msgType.ptvMessage.jpegThumbnail}`;
            }
          } else if (msgType.documentMessage) {
            mediaType = "document";
            textContent = msgType.documentMessage.fileName || "📄 Documento";
            if (base64Content) {
              mediaUrl = `data:${msgType.documentMessage.mimetype || "application/pdf"};base64,${base64Content}`;
            }
          } else if (msgType.stickerMessage) {
            mediaType = "image";
            textContent = "🖼️ Figurinha";
            if (base64Content) {
              mediaUrl = `data:${msgType.stickerMessage.mimetype || "image/webp"};base64,${base64Content}`;
            }
          }

          const base64ContentInner = body.base64 || messageData.base64;
          if (!base64ContentInner) {
            const mtObj =
              msgType.ptvMessage ||
              msgType.videoMessage ||
              msgType.imageMessage ||
              msgType.audioMessage ||
              msgType.documentMessage ||
              msgType.stickerMessage;
            if (mtObj && mtObj.URL && mtObj.mediaKey) {
              try {
                const { decryptWhatsAppMedia } = await import("./whatsapp-decrypt");

                let typeKey = "document";
                if (msgType.ptvMessage || msgType.videoMessage) typeKey = "video";
                else if (msgType.imageMessage || msgType.stickerMessage) typeKey = "image";
                else if (msgType.audioMessage) typeKey = "audio";

                console.log(`[webhook] Native decrypting (msgType) ${typeKey} for ${remoteJid}...`);
                const decryptedBuf = await decryptWhatsAppMedia(mtObj.URL, mtObj.mediaKey, typeKey);

                const mime =
                  mtObj.mimetype ||
                  (typeKey === "video"
                    ? "video/mp4"
                    : typeKey === "image"
                      ? "image/jpeg"
                      : typeKey === "audio"
                        ? "audio/ogg"
                        : "application/pdf");
                mediaUrl = `data:${mime};base64,${decryptedBuf.toString("base64")}`;

                if (typeKey === "audio") {
                  audioBase64 = decryptedBuf.toString("base64");
                }
              } catch (err) {
                console.error("[webhook] Native decryption (msgType) failed:", err);
              }
            }
          }

          if (msgType.locationMessage || msgType.liveLocationMessage) {
            mediaType = "text";
            textContent = "📍 Localização recebida";
            const locMsg = msgType.locationMessage || msgType.liveLocationMessage;
            if (locMsg.degreesLatitude && locMsg.degreesLongitude) {
              metadata.location = {
                lat: locMsg.degreesLatitude,
                lng: locMsg.degreesLongitude,
              };
              if (locMsg.name) metadata.location.name = locMsg.name;
              if (locMsg.address) metadata.location.address = locMsg.address;
              if (locMsg.jpegThumbnail || locMsg.JPEGThumbnail)
                metadata.location.thumbnail = locMsg.jpegThumbnail || locMsg.JPEGThumbnail;
            }
          } else if (msgType.contactMessage || msgType.contactsArrayMessage) {
            mediaType = "text";
            textContent = "👤 Contato(s) recebido(s)";

            let contactsList = [];
            if (msgType.contactMessage) {
              contactsList.push(msgType.contactMessage);
            } else if (msgType.contactsArrayMessage?.contacts) {
              contactsList = msgType.contactsArrayMessage.contacts;
            }

            const parsedContacts = [];
            for (const c of contactsList) {
              if (c.vcard) {
                const nameMatch = c.vcard.match(/FN:(.+)/);
                const waidMatch = c.vcard.match(/waid=(\d+)/);
                const phoneMatch = c.vcard.match(/TEL.*:(.+)/);
                const photoMatch = c.vcard.match(/PHOTO.*?BASE64:([^\n\r]+)/i);

                const name = nameMatch ? nameMatch[1].trim() : c.displayName;
                const waid = waidMatch ? waidMatch[1].trim() : null;
                const phone = phoneMatch ? phoneMatch[1].trim() : null;
                const photo = photoMatch ? photoMatch[1].trim() : null;

                if (name || waid || phone) {
                  parsedContacts.push({ name, waid, phone, photo });
                }
              }
            }
            if (parsedContacts.length > 0) {
              metadata.contacts = parsedContacts;
            }
          } else if (
            msgType.pollCreationMessage ||
            msgType.pollCreationMessageV2 ||
            msgType.pollCreationMessageV3
          ) {
            mediaType = "text";
            const pollObj =
              msgType.pollCreationMessage ||
              msgType.pollCreationMessageV2 ||
              msgType.pollCreationMessageV3;
            textContent = "📊 Enquete: " + (pollObj?.name || "Votação");
            if (pollObj?.options) {
              metadata.poll = {
                name: pollObj.name || "Votação",
                options: pollObj.options.map((o: any) => o.optionName),
                messageSecret: msgType.messageContextInfo?.messageSecret || null,
              };
            }
          } else if (msgType.orderMessage) {
            mediaType = "text";
            const count = msgType.orderMessage.itemCount || 1;
            const title = msgType.orderMessage.orderTitle || "Pedido via catálogo";
            textContent = `🛍️ *Pedido feito via catálogo*\n• ${count} ${count > 1 ? "itens" : "item"}: ${title}`;
            metadata.order = {
              orderId: msgType.orderMessage.orderID,
              orderTitle: msgType.orderMessage.orderTitle,
              itemCount: msgType.orderMessage.itemCount,
              sellerJid: msgType.orderMessage.sellerJID,
              thumbnail: msgType.orderMessage.thumbnail || null,
            };
          } else if (msgType.pollUpdateMessage) {
            const voterInfo = {
              Sender: messageData.key?.participant || messageData.participant || remoteJid,
              PushName: pushName,
            };
            await handlePollUpdate(
              msgType.pollUpdateMessage,
              voterInfo,
              messageData,
              "evogo-webhook",
            );
            return;
          } else if (msgType.reactionMessage) {
            const targetId = msgType.reactionMessage?.key?.id || msgType.reactionMessage?.key?.ID;
            const emoji = msgType.reactionMessage?.text || "";
            if (targetId) {
              return await handleReaction(targetId, emoji);
            }
          } else if (msgType.protocolMessage) {
            if (
              msgType.protocolMessage.type === 14 ||
              msgType.protocolMessage.type === "MESSAGE_EDIT"
            ) {
              const editedMsg = msgType.protocolMessage.editedMessage;
              if (editedMsg) {
                textContent =
                  editedMsg.conversation ||
                  editedMsg.extendedTextMessage?.text ||
                  "[Mensagem Editada]";
                textContent = `✏️ *Editado:* ${textContent}`;
              } else {
                return;
              }
            } else if (
              msgType.protocolMessage.type === 3 ||
              msgType.protocolMessage.type === "EPHEMERAL_SETTING"
            ) {
              textContent = "⏱️ *Aviso:* Configuração de mensagens temporárias alterada.";
            } else if (
              msgType.protocolMessage.type === 0 ||
              msgType.protocolMessage.type === "REVOKE"
            ) {
              const targetId = msgType.protocolMessage.key?.id || msgType.protocolMessage.key?.ID;
              if (targetId) {
                console.log("[evogo-webhook] Revoking message ID:", targetId);
                const { error } = await supabaseAdmin
                  .from("messages")
                  .update({ is_deleted: true })
                  .eq("remote_msg_id", targetId);
                if (error) console.error("[evogo-webhook] Error revoking message:", error);
              }
              return;
            } else {
              return;
            }
          } else if (msgType.secretEncryptedMessage) {
            console.log(
              "[evogo-webhook] Ignoring secretEncryptedMessage/Edit without decrypted content",
            );
            return;
          }
        }
      }

      if (!instanceName) {
        return;
      }

      // 1. Find the instance in the DB
      const { data: instance, error: instanceErr } = await supabaseAdmin
        .from("whatsapp_instances")
        .select("id, unit_id, company_id, department_id")
        .eq("instance_name", instanceName)
        .single();

      if (instanceErr || !instance) {
        console.error("Instance not found for webhook:", instanceName);
        return;
      }

      const {
        id: instance_id,
        company_id,
        unit_id,
        department_id: instanceDepartmentId,
      } = instance;

      const isGroup = remoteJid.includes("@g.us");

      // Prevenção precoce de eco: se a mensagem já foi gravada no banco pelo sistema (sendMessageAction)
      // para um contato direto (não-grupo), evita duplicatas/conversas fantasmas.
      // Em grupos (onde múltiplas instâncias da mesma empresa podem estar presentes), cada instância
      // precisa registrar sua cópia da mensagem em sua respectiva conversa.
      if (remoteMsgId && !isGroup) {
        const { data: existingMsg } = await supabaseAdmin
          .from("messages")
          .select(
            "id, conversation_id, conversations(id, contact_id, company_id, whatsapp_instance_id, contacts(id, phone, whatsapp_lid))",
          )
          .eq("remote_msg_id", remoteMsgId)
          .maybeSingle();

        if (
          existingMsg &&
          (existingMsg as any).conversations?.whatsapp_instance_id === instance_id
        ) {
          console.log(
            `[evogo-webhook] Mensagem ${remoteMsgId} já gravada nesta instância na conversa real ${existingMsg.conversation_id}. Ignorando duplicata/eco.`,
          );
          if (extractedLid && (existingMsg as any).conversations?.contacts) {
            const realContact = (existingMsg as any).conversations.contacts;
            if (
              realContact?.id &&
              realContact.phone &&
              !isProvisionalPhone(realContact.phone, extractedLid)
            ) {
              await rememberLid(
                company_id,
                extractedLid,
                realContact.phone,
                "webhook_echo_matched",
              );
              if (!realContact.whatsapp_lid || realContact.whatsapp_lid !== extractedLid) {
                await supabaseAdmin
                  .from("contacts")
                  .update({ whatsapp_lid: extractedLid })
                  .eq("id", realContact.id);
              }
            }
          }
          return;
        }
      }

      // Mensagem trouxe o par LID + número: guarda e corrige contato provisório (telefone = LID)
      if (extractedLid && phoneNumber && phoneNumber !== extractedLid) {
        await rememberLid(company_id, extractedLid, phoneNumber, "message");
        await promoteProvisionalContact(company_id, extractedLid, phoneNumber);
      }

      // Se phoneNumber for nulo mas houver extractedLid, resolve via contato existente na empresa
      if (!phoneNumber && extractedLid) {
        // Pode haver mais de um contato com o LID (provisório + real): prefere o número real
        const { data: contactsByLid } = await supabaseAdmin
          .from("contacts")
          .select("id, phone, name")
          .eq("company_id", company_id)
          .eq("whatsapp_lid", extractedLid)
          .limit(5);
        const contactByLid =
          (contactsByLid || []).find(
            (c) => c.phone && !isProvisionalPhone(c.phone, extractedLid),
          ) || (contactsByLid || [])[0];
        const knownPhone =
          contactByLid?.phone && !isProvisionalPhone(contactByLid.phone, extractedLid)
            ? contactByLid.phone
            : await resolveLidPhone(company_id, extractedLid);

        if (knownPhone) {
          phoneNumber = knownPhone;
          console.log(
            `[evogo-webhook] Telefone resolvido pelo whatsapp_lid ${extractedLid}: ${phoneNumber}`,
          );
          await promoteProvisionalContact(company_id, extractedLid, knownPhone);
        } else if (contactByLid?.phone && !isProvisionalPhone(contactByLid.phone, extractedLid)) {
          phoneNumber = contactByLid.phone;
          console.log(
            `[evogo-webhook] Telefone resolvido pelo whatsapp_lid ${extractedLid}: ${phoneNumber}`,
          );
        } else {
          // Se ainda não tem telefone cadastrado, usa o LID provisório como identificador para não perder a mensagem
          phoneNumber = extractedLid;
          console.log(
            `[evogo-webhook] Usando LID temporário como número de contato: ${extractedLid}`,
          );
        }
      }

      // Trava de segurança: status/broadcasts e canais/newsletters jamais abrem atendimento
      if (remoteJid.includes("@broadcast") || remoteJid.includes("@newsletter")) {
        console.log(
          `[evogo-webhook] Trava de segurança: ignorando broadcast/newsletter (${remoteJid || phoneNumber})`,
        );
        return;
      }

      if (!phoneNumber) {
        console.log(`[evogo-webhook] Mensagem ignorada: sem telefone nem LID (${remoteJid})`);
        return;
      }

      if (!textContent) {
        textContent = "[Mídia/Mensagem não suportada]";
      }

      if (isGroup && !isFromMe && textContent) {
        const senderDisplayName =
          (pushName && pushName !== "Desconhecido" ? pushName : null) ||
          (body.data?.Info?.Sender ? body.data.Info.Sender.split("@")[0] : null) ||
          (body.data?.message?.key?.participant
            ? body.data.message.key.participant.split("@")[0]
            : null) ||
          "Participante";
        if (!textContent.startsWith(`${senderDisplayName}:\n`)) {
          textContent = `${senderDisplayName}:\n${textContent}`;
        }
      }

      // 2. Find or create Contact
      let contactId;
      let activeConv = null;

      const phoneVariants = phoneNumber ? getPhoneVariants(phoneNumber) : [];
      const findExistingContacts = async () => {
        let contactQuery = supabaseAdmin
          .from("contacts")
          .select("id, name, phone, whatsapp_lid, merged_into_id, unit_id")
          .eq("company_id", company_id);

        if (extractedLid && phoneVariants.length > 0) {
          contactQuery = contactQuery.or(
            `phone.in.(${phoneVariants.join(",")}),whatsapp_lid.eq.${extractedLid}`,
          );
        } else if (phoneVariants.length > 0) {
          contactQuery = contactQuery.or(`phone.in.(${phoneVariants.join(",")})`);
        } else if (extractedLid) {
          contactQuery = contactQuery.eq("whatsapp_lid", extractedLid);
        }

        const { data } = await contactQuery;
        return data;
      };

      let existingContacts = await findExistingContacts();

      // Eco de mensagem enviada pelo sistema só com o número real (sem LID), e nenhum
      // contato com esse número: se a mensagem é de uma conversa de contato provisório
      // (telefone = LID), corrige esse contato em vez de criar um duplicado.
      if (
        (!existingContacts || existingContacts.length === 0) &&
        isFromMe &&
        remoteMsgId &&
        phoneNumber &&
        !extractedLid
      ) {
        const learned = await learnLidFromOwnMessage(company_id, remoteMsgId, phoneNumber);
        if (learned) existingContacts = await findExistingContacts();
      }

      if (existingContacts && existingContacts.length > 0) {
        // Ordena para que contatos reais tenham prioridade sobre contatos provisórios ou mesclados
        existingContacts.sort((a, b) => {
          if (a.merged_into_id && !b.merged_into_id) return 1;
          if (!a.merged_into_id && b.merged_into_id) return -1;
          const aProv = isProvisionalPhone(a.phone, extractedLid || undefined);
          const bProv = isProvisionalPhone(b.phone, extractedLid || undefined);
          if (aProv && !bProv) return 1;
          if (!aProv && bProv) return -1;
          return 0;
        });

        const realPrimaryContact =
          existingContacts.find(
            (c) => !c.merged_into_id && !isProvisionalPhone(c.phone, extractedLid || undefined),
          ) || existingContacts[0];

        // Find if ANY of these contacts has an active conversation
        const contactIds = existingContacts.map((c) => c.merged_into_id || c.id);
        const { data: convs } = await supabaseAdmin
          .from("conversations")
          .select("id, status, ai_active, ai_agent_id, contact_id, unread_count")
          .in("contact_id", contactIds)
          .eq("whatsapp_instance_id", instance_id)
          .in("status", ["waiting", "active"])
          .order("started_at", { ascending: false });

        let targetContact = realPrimaryContact;
        if (convs && convs.length > 0) {
          // Prioriza conversa pertencente diretamente ao contato real
          activeConv = convs.find((cv) => cv.contact_id === realPrimaryContact.id) || convs[0];
          targetContact =
            existingContacts.find((c) => (c.merged_into_id || c.id) === activeConv.contact_id) ||
            realPrimaryContact;
        }

        contactId = targetContact.id;

        const updates: any = {};

        // Update contact name
        if (remoteJid.includes("@g.us")) {
          // If it's a group and we got the actual name, update it if it differs
          if (actualGroupName && targetContact.name !== actualGroupName) {
            updates.name = actualGroupName;
          }
        } else {
          // It's a direct contact
          if (
            !isFromMe &&
            pushName &&
            pushName !== "Desconhecido" &&
            !isPlaceholderOrUsername(pushName, null, phoneNumber)
          ) {
            const currentName = targetContact.name;
            if (
              currentName === phoneNumber ||
              currentName === "Desconhecido" ||
              isPlaceholderOrUsername(currentName, null, phoneNumber)
            ) {
              const cleanedPush = sanitizeHumanName(pushName);
              if (cleanedPush.length >= 2) {
                updates.name = cleanedPush;
              }
            }
          }
        }

        // Lock in the LID if we discovered it
        if (extractedLid && targetContact.whatsapp_lid !== extractedLid) {
          updates.whatsapp_lid = extractedLid;
        }

        // Contato sem unidade herda a unidade da instância por onde a conversa chegou
        if (!targetContact.unit_id && unit_id) {
          updates.unit_id = unit_id;
        }

        if (Object.keys(updates).length > 0) {
          await supabaseAdmin.from("contacts").update(updates).eq("id", contactId);
        }

        if (targetContact.merged_into_id) {
          contactId = targetContact.merged_into_id;
        }
      } else {
        // Create new contact
        const groupDefaultName = actualGroupName || "Grupo do WhatsApp";
        let newContactName = pushName;
        if (remoteJid.includes("@g.us")) {
          newContactName = groupDefaultName;
        } else if (
          isFromMe ||
          !pushName ||
          pushName === "Desconhecido" ||
          isPlaceholderOrUsername(pushName, null, phoneNumber)
        ) {
          newContactName = phoneNumber || "Desconhecido";
        } else {
          const cleanedPush = sanitizeHumanName(pushName);
          newContactName = cleanedPush.length >= 2 ? cleanedPush : phoneNumber || "Desconhecido";
        }

        const newContact = await insertContactOrFindExisting(
          {
            company_id: company_id,
            unit_id: unit_id,
            name: newContactName,
            phone: phoneNumber,
            whatsapp_lid: extractedLid || null,
          },
          "id",
        );
        contactId = newContact.id;

        // Auto-sync profile picture and group details
        try {
          await syncContactProfile(contactId, instance_id);
        } catch (err) {
          console.error("[evogo-webhook] syncContactProfile failed:", err);
        }
      }

      // 3. Find latest conversation for this contact in THIS EXACT INSTANCE
      let conversationId;
      let convsData = activeConv ? [activeConv] : null;

      if (!activeConv) {
        const convQuery = supabaseAdmin
          .from("conversations")
          .select("id, status, ai_active, ai_agent_id, unread_count")
          .eq("contact_id", contactId)
          .eq("whatsapp_instance_id", instance_id)
          .order("started_at", { ascending: false })
          .limit(1);

        const { data } = await convQuery;
        convsData = data;
      }

      const latestConvs = convsData;

      console.log(
        `[evogo-webhook] Lookup conversation: instance_id=${instance_id}, contact_id=${contactId}, result=${JSON.stringify(latestConvs)}`,
      );

      let aiActive = false;

      if (latestConvs && latestConvs.length > 0) {
        const conv = latestConvs[0];
        conversationId = conv.id;
        if (conv.ai_active) {
          if (conv.ai_agent_id) {
            aiActive = true;
          } else {
            // Resolve agente respeitando o isolamento de canal/instância
            const resolution = await resolveAiAgentForConversation({
              companyId: company_id,
              instanceId: instance_id,
              unitId: unit_id,
            });

            if (resolution.agent) {
              aiActive = true;
              await supabaseAdmin
                .from("conversations")
                .update({ ai_agent_id: resolution.agent.id })
                .eq("id", conversationId);
            } else {
              aiActive = false;
              await supabaseAdmin
                .from("conversations")
                .update({ ai_active: false, ai_agent_id: null })
                .eq("id", conversationId);
            }
          }
        }

        // 3.5 Dedup: skip if we already have this remote_msg_id in the DB
        // This MUST happen before we process 'resolved' status, otherwise echoes will reopen tickets
        if (remoteMsgId && conversationId) {
          const { data: existingMsg } = await supabaseAdmin
            .from("messages")
            .select("id, metadata")
            .eq("remote_msg_id", remoteMsgId)
            .eq("conversation_id", conversationId)
            .maybeSingle();

          if (existingMsg) {
            // Already saved - just update conversation timestamp
            const existingUpdate: any = { last_message_at: new Date().toISOString() };
            if (!isFromMe) {
              existingUpdate.ai_followup_count = 0;
            }
            await supabaseAdmin
              .from("conversations")
              .update(existingUpdate)
              .eq("id", conversationId);

            // Update metadata if the new payload has metadata that might have been missing initially
            if (Object.keys(metadata).length > 0) {
              const currentMeta =
                typeof existingMsg.metadata === "object" && existingMsg.metadata !== null
                  ? existingMsg.metadata
                  : {};
              const newMetadata = { ...currentMeta, ...metadata };
              await supabaseAdmin
                .from("messages")
                .update({ metadata: newMetadata })
                .eq("id", existingMsg.id);
            }
            return;
          }
        }

        const updatePayload: any = {
          last_message_at: new Date().toISOString(),
          last_message_preview: textContent ? textContent.slice(0, 150) : null,
          remote_id: isGroup ? remoteJid : extractedLid || phoneNumber,
        };
        if (!isFromMe) {
          updatePayload.ai_followup_count = 0;
          updatePayload.cadence_step = 0;
          updatePayload.cadence_next_at = null;
          updatePayload.unread_count = (conv.unread_count || 0) + 1;
        }

        // Se a conversa estava resolvida e quem mandou mensagem foi o CLIENTE (!isFromMe),
        // reabre como 'waiting' (ou 'active' se a IA for atender). Mensagens nossas (disparos,
        // echo do WhatsApp ou envio pelo celular) NÃO devem reabrir conversa resolvida.
        if (!isFromMe && conv.status === "resolved") {
          console.log(`[evogo-webhook] Reopening resolved conversation: ${conversationId}`);

          // ✅ FIX: Preserve the ai_active and ai_agent_id from before resolution.
          // The user may have manually enabled/disabled AI — that preference must survive ticket close/reopen.
          const previouslyAiActive = conv.ai_active ?? false;
          let resolvedAgentId = conv.ai_agent_id ?? null;

          // Only look up default agent if there was no agent previously assigned
          if (!resolvedAgentId) {
            const resolution = await resolveAiAgentForConversation({
              companyId: company_id,
              instanceId: instance_id,
              unitId: unit_id,
            });
            resolvedAgentId = resolution.agent?.id ?? null;
          }

          if (isGroup) {
            updatePayload.status = "active";
            updatePayload.ai_active = false;
            updatePayload.ai_agent_id = null;
            aiActive = false;
          } else {
            updatePayload.status = previouslyAiActive ? "active" : "waiting";
            updatePayload.ai_active = previouslyAiActive;
            updatePayload.ai_agent_id = resolvedAgentId;
            aiActive = previouslyAiActive;
          }
          updatePayload.assigned_agent_id = null;
          updatePayload.resolved_at = null;
          updatePayload.unread_count = 1;

          // Abre um novo ticket (sessão)
          let sessionId = null;
          let { data: existingSession } = await supabaseAdmin
            .from("conversation_sessions")
            .select("id")
            .eq("conversation_id", conversationId)
            .is("resolved_at", null)
            .maybeSingle();

          if (existingSession) {
            sessionId = existingSession.id;
          } else {
            const { data: newSession, error: sessionErr } = await supabaseAdmin
              .from("conversation_sessions")
              .insert({
                conversation_id: conversationId,
                contact_id: contactId,
                whatsapp_instance_id: instance_id,
                started_at: new Date().toISOString(),
              })
              .select()
              .single();
            if (sessionErr) {
              if (sessionErr.code === "23505") {
                const { data: concSession } = await supabaseAdmin
                  .from("conversation_sessions")
                  .select("id")
                  .eq("conversation_id", conversationId)
                  .is("resolved_at", null)
                  .maybeSingle();
                if (concSession) sessionId = concSession.id;
                existingSession = concSession; // Mark as existing so we don't duplicate events
              } else {
                console.error("[evogo-webhook] Error creating session:", sessionErr);
              }
            } else if (newSession) {
              sessionId = newSession.id;
            }
          }

          if (sessionId) {
            updatePayload.current_session_id = sessionId;
            if (!existingSession) {
              const events: any[] = [{ session_id: sessionId, event_type: "started" }];
              if (aiActive && resolvedAgentId) {
                const { data: agentData } = await supabaseAdmin
                  .from("ai_agents")
                  .select("name")
                  .eq("id", resolvedAgentId)
                  .single();
                events.push({
                  session_id: sessionId,
                  event_type: "assigned",
                  metadata: {
                    by_ai: true,
                    ai_agent_id: resolvedAgentId,
                    ai_agent_name: agentData?.name || "IA",
                  },
                });
              }
              await supabaseAdmin.from("session_events").insert(events);
            }
          }
        } else {
          console.log(`[evogo-webhook] Found active/waiting conversation: ${conversationId}`);
        }

        await supabaseAdmin.from("conversations").update(updatePayload).eq("id", conversationId);
      } else {
        console.log(`[evogo-webhook] No existing conversation found. Creating new one.`);
        // Resolução inteligente e hierárquica do agente de IA
        const resolution = await resolveAiAgentForConversation({
          companyId: company_id,
          instanceId: instance_id,
          unitId: unit_id,
        });
        const defaultAgentId = resolution.agent?.id ?? null;
        const isActiveByDefault = resolution.aiActive;
        if (isActiveByDefault && !isGroup) aiActive = true;
        if (isGroup) aiActive = false;

        // Create new conversation
        const { data: newConv, error: convErr } = await supabaseAdmin
          .from("conversations")
          .insert({
            unit_id: unit_id,
            whatsapp_instance_id: instance_id,
            department_id: instanceDepartmentId || null,
            contact_id: contactId,
            channel: "whatsapp",
            remote_id: isGroup ? remoteJid : extractedLid || phoneNumber,
            status: isGroup
              ? "active"
              : isFromMe
                ? "resolved"
                : isActiveByDefault
                  ? "active"
                  : "waiting",
            last_message_at: new Date().toISOString(),
            last_message_preview: textContent ? textContent.slice(0, 150) : null,
            unread_count: isFromMe ? 0 : 1,
            resolved_at: isFromMe ? new Date().toISOString() : null,
            ai_active: isGroup ? false : isActiveByDefault,
            ai_agent_id: isGroup ? null : defaultAgentId,
          })
          .select()
          .single();

        if (convErr) {
          // Race condition: another webhook call may have created the conversation in parallel.
          // Re-query for an open conversation before giving up.
          console.warn(
            "[evogo-webhook] Conversation insert failed, checking for race condition:",
            convErr.message,
          );
          const { data: racedConv } = await supabaseAdmin
            .from("conversations")
            .select("id, status, ai_active, ai_agent_id")
            .eq("contact_id", contactId)
            .eq("whatsapp_instance_id", instance_id)
            .in("status", ["waiting", "active"])
            .order("started_at", { ascending: false })
            .limit(1)
            .maybeSingle();

          if (racedConv) {
            console.log(
              "[evogo-webhook] Found conversation created by parallel call:",
              racedConv.id,
            );
            conversationId = racedConv.id;
            aiActive = racedConv.ai_active ?? false;
            const racedUpdate: any = { last_message_at: new Date().toISOString() };
            if (!isFromMe) {
              racedUpdate.ai_followup_count = 0;
            }
            await supabaseAdmin.from("conversations").update(racedUpdate).eq("id", conversationId);
          } else {
            throw convErr;
          }
        } else {
          conversationId = newConv.id;
        }

        // Abre um novo ticket (sessão) se não for resolvido já na criação
        if (!isFromMe) {
          let sessionId = null;
          let { data: existingSession } = await supabaseAdmin
            .from("conversation_sessions")
            .select("id")
            .eq("conversation_id", conversationId)
            .is("resolved_at", null)
            .maybeSingle();

          if (existingSession) {
            sessionId = existingSession.id;
          } else {
            const { data: newSession, error: sessionErr } = await supabaseAdmin
              .from("conversation_sessions")
              .insert({
                conversation_id: conversationId,
                contact_id: contactId,
                whatsapp_instance_id: instance_id,
                started_at: new Date().toISOString(),
              })
              .select()
              .single();
            if (sessionErr) {
              if (sessionErr.code === "23505") {
                const { data: concSession } = await supabaseAdmin
                  .from("conversation_sessions")
                  .select("id")
                  .eq("conversation_id", conversationId)
                  .is("resolved_at", null)
                  .maybeSingle();
                if (concSession) sessionId = concSession.id;
                existingSession = concSession;
              } else {
                console.error("[evogo-webhook] Error creating session:", sessionErr);
              }
            } else if (newSession) {
              sessionId = newSession.id;
            }
          }

          if (sessionId) {
            await supabaseAdmin
              .from("conversations")
              .update({ current_session_id: sessionId })
              .eq("id", conversationId);
            if (!existingSession) {
              const events: any[] = [{ session_id: sessionId, event_type: "started" }];
              if (isActiveByDefault && defaultAgentId) {
                const { data: defaultAgentData } = await supabaseAdmin
                  .from("ai_agents")
                  .select("name")
                  .eq("id", defaultAgentId)
                  .single();
                events.push({
                  session_id: sessionId,
                  event_type: "assigned",
                  metadata: {
                    by_ai: true,
                    ai_agent_id: defaultAgentId,
                    ai_agent_name: defaultAgentData?.name || "IA",
                  },
                });
              }
              await supabaseAdmin.from("session_events").insert(events);
            }
          }
        }
      }

      // 4. Resolve quoted message internal ID
      let quotedInternalId = null;
      if (quotedStanzaId) {
        const { data: quotedMsg } = await supabaseAdmin
          .from("messages")
          .select("id, content, media_type")
          .eq("remote_msg_id", quotedStanzaId)
          .maybeSingle();
        if (quotedMsg) {
          quotedInternalId = quotedMsg.id;
          if (!quotedContent || quotedContent === "Anexo") {
            quotedContent =
              quotedMsg.content || (quotedMsg.media_type ? `[${quotedMsg.media_type}]` : "Anexo");
          }
        }
      }

      // 5.5 Check for externalAdReply and cache thumbnail (with deduplication)
      if (metadata.externalAdReply && !isFromMe) {
        await processAndCacheAdPreview({
          companyId: company_id,
          metadata,
        });
      }

      // 6. Deduplicação e Inserção da Mensagem
      let participantJid: string | null = null;
      if (isGroup) {
        participantJid =
          (isFromMe
            ? body.data?.message?.key?.participant ||
              messageData?.key?.participant ||
              body.data?.Info?.Sender
            : messageData?.key?.participant ||
              body.data?.Info?.Sender ||
              body.data?.Info?.SenderAlt) || null;
      } else if (isFromMe && body.data?.message?.key?.participant) {
        participantJid = body.data.message.key.participant;
      } else if (isFromMe && messageData?.key?.participant) {
        participantJid = messageData.key.participant;
      } else if (!isFromMe) {
        participantJid = remoteJid;
      }

      // Prevenção de duplicidade: se a mensagem foi enviada pelo próprio número (isFromMe),
      // verifica se ela já foi inserida no banco pelo envio do chat (sendMessageAction)
      if (isFromMe) {
        if (remoteMsgId) {
          const { data: existingMsg } = await supabaseAdmin
            .from("messages")
            .select("id")
            .eq("conversation_id", conversationId)
            .eq("remote_msg_id", remoteMsgId)
            .maybeSingle();

          if (existingMsg) {
            console.log(
              `[evogo-webhook] Mensagem ${remoteMsgId} já gravada no banco. Ignorando duplicata.`,
            );
            return;
          }
        }

        const thirtySecondsAgo = new Date(Date.now() - 30 * 1000).toISOString();
        const { data: recentSentMsgs } = await supabaseAdmin
          .from("messages")
          .select("id, remote_msg_id, content, media_url")
          .eq("conversation_id", conversationId)
          .eq("sender_type", "agent")
          .gte("created_at", thirtySecondsAgo)
          .order("created_at", { ascending: false })
          .limit(5);

        const matchedMsg = recentSentMsgs?.find((m) => {
          if (remoteMsgId && m.remote_msg_id === remoteMsgId) return true;
          if (!m.remote_msg_id) {
            if (textContent && m.content && m.content.trim() === textContent.trim()) return true;
            if (mediaUrl && m.media_url && m.media_url === mediaUrl) return true;
          }
          return false;
        });

        if (matchedMsg) {
          console.log(
            `[evogo-webhook] Eco de mensagem enviada detectado (ID local: ${matchedMsg.id}). Vinculando remote_msg_id ${remoteMsgId} sem duplicar.`,
          );
          if (remoteMsgId && !matchedMsg.remote_msg_id) {
            await supabaseAdmin
              .from("messages")
              .update({
                remote_msg_id: remoteMsgId,
                ...(participantJid ? { participant_jid: participantJid } : {}),
                ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
              })
              .eq("id", matchedMsg.id);
          }
          return;
        }
      }

      const insertPayload: any = {
        conversation_id: conversationId,
        sender_type: isFromMe ? "agent" : "contact",
        content: textContent,
        media_type: mediaType,
        media_url: mediaUrl,
        remote_msg_id: remoteMsgId,
        quoted_message_id: quotedInternalId,
        quoted_content: quotedContent,
        participant_jid: participantJid,
        metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
      };
      // No reprocessamento a mensagem entra no histórico no horário em que foi enviada
      if (opts.isRetry && originalTimestamp && !Number.isNaN(Date.parse(originalTimestamp))) {
        insertPayload.created_at = new Date(originalTimestamp).toISOString();
      }

      const { error: msgErr, data: newMessage } = await supabaseAdmin
        .from("messages")
        .insert(insertPayload)
        .select()
        .single();

      if (msgErr) {
        if (msgErr.code === "23505") {
          // Checa se a mensagem já existe NESTA mesma conversa
          const { data: existingInSameConv } = await supabaseAdmin
            .from("messages")
            .select("id, metadata")
            .eq("conversation_id", conversationId)
            .or(
              `remote_msg_id.eq.${remoteMsgId},remote_msg_id.eq.${remoteMsgId}_${conversationId.slice(0, 8)}`,
            )
            .maybeSingle();

          if (existingInSameConv) {
            console.log(
              `[evogo-webhook] Mensagem ${remoteMsgId} já gravada nesta mesma conversa. Atualizando metadados se necessário.`,
            );
            if (Object.keys(metadata).length > 0) {
              const currentMeta =
                typeof existingInSameConv.metadata === "object" &&
                existingInSameConv.metadata !== null
                  ? existingInSameConv.metadata
                  : {};
              const newMetadata = { ...currentMeta, ...metadata };
              await supabaseAdmin
                .from("messages")
                .update({ metadata: newMetadata })
                .eq("id", existingInSameConv.id);
            }
            return;
          }

          // Se caiu aqui, a mensagem já existe no banco em OUTRA conversa/instância (ex: 2 instâncias no mesmo grupo).
          // Para que esta conversa não fique sem a mensagem devido à constraint global de remote_msg_id:
          const fallbackRemoteId = `${remoteMsgId}_${conversationId.slice(0, 8)}`;
          const { error: retryErr, data: retryMsg } = await supabaseAdmin
            .from("messages")
            .insert({ ...insertPayload, remote_msg_id: fallbackRemoteId })
            .select()
            .single();

          if (retryErr) {
            console.error(
              "[evogo-webhook] Falha ao gravar mensagem para segunda instância:",
              retryErr,
            );
          } else {
            console.log(
              `[evogo-webhook] Mensagem de grupo gravada com sucesso para a 2ª instância com ID ${fallbackRemoteId}`,
            );
            if (retryMsg && mediaType === "audio" && audioBase64 && instance.company_id) {
              await triggerAudioTranscription(retryMsg.id, audioBase64, instance.company_id);
            }
          }
          return;
        }

        // Falha real ao gravar (timeout, lock, rede): relança para a caixa de entrada
        // reprocessar. O remote_msg_id único garante que não haverá duplicidade.
        console.error("[evogo-webhook] Falha ao gravar mensagem:", msgErr);
        throw msgErr;
      } else if (newMessage && mediaType === "audio" && audioBase64 && instance.company_id) {
        await triggerAudioTranscription(newMessage.id, audioBase64, instance.company_id);
      }

      // 6.5. Check for Ad Lead and save to ad_leads table
      if (Object.keys(metadata).length > 0 && metadata.externalAdReply && !isFromMe) {
        try {
          // Utiliza source_id do ad ou fallback para a URL
          const sourceId = metadata.externalAdReply.sourceID || metadata.externalAdReply.sourceURL;

          if (sourceId) {
            const { data: existingAdLead } = await supabaseAdmin
              .from("ad_leads")
              .select("id")
              .eq("contact_id", contactId)
              .eq("source_id", sourceId)
              .maybeSingle();

            if (!existingAdLead) {
              const adTitle =
                metadata.externalAdReply.title || metadata.externalAdReply.body || null;
              await supabaseAdmin
                .from("contacts")
                .update({
                  source: "Tráfego Pago",
                  source_details: adTitle || `Anúncio ID: ${sourceId}`,
                })
                .eq("id", contactId);

              await supabaseAdmin.from("ad_leads").insert({
                company_id: company_id,
                unit_id: unit_id || null,
                contact_id: contactId,
                ad_title: metadata.externalAdReply.title || null,
                ad_body: metadata.externalAdReply.body || null,
                source_url: metadata.externalAdReply.sourceURL || null,
                thumbnail_url:
                  metadata.externalAdReply.thumbnailURL ||
                  metadata.externalAdReply.originalImageURL ||
                  null,
                source_id: sourceId,
                ctwa_clid: metadata.externalAdReply.ctwaClid || null,
                conversion_source: metadata.conversionSource || null,
                conversion_data: metadata.conversionData || null,
                ctwa_payload: metadata.ctwaPayload || null,
                source_app:
                  metadata.externalAdReply.sourceApp || metadata.entryPointConversionApp || null,
                media_type: metadata.externalAdReply.mediaType || null,
              });
              console.log(
                `[evogo-webhook] Registered new ad lead for contact ${contactId} and ad ${sourceId}`,
              );

              // Dispara automações desacopladas (ManyChat / BotConversa style)
              dispatchAutomationEvent({
                companyId: company_id,
                unitId: unit_id || null,
                contactId: contactId,
                conversationId: conversationId || null,
                triggerType: "ad_lead_first_message",
                metadata: {
                  sourceId,
                  ad: metadata.externalAdReply,
                },
              }).catch((err) => console.error("[evogo-webhook] automation event error:", err));

              // Dispara evento CAPI da Meta para lead de anúncio (CTWA)
              if (metadata.externalAdReply.ctwaClid) {
                sendMetaCapiEvent({
                  companyId: company_id,
                  contactId: contactId,
                  eventName: "Lead",
                  ctwaClid: metadata.externalAdReply.ctwaClid,
                  actionSource: "chat",
                  contentName: metadata.externalAdReply.title || "Click to WhatsApp Ad Lead",
                }).catch((capiErr) => console.error("[evogo-webhook] Meta CAPI error:", capiErr));
              }
            }
          }
        } catch (e) {
          console.error("[evogo-webhook] Failed to register ad lead:", e);
        }
      }

      // Se a mensagem veio do cliente, verifica se responde a uma campanha recente
      if (!isFromMe && conversationId) {
        import("./campaign-processor")
          .then((m) => m.markCampaignRecipientReplied(conversationId))
          .catch((e) => console.error("[evogo-webhook] Error marking campaign replied:", e));

        // Radar de Conversas: Monitora riscos de cancelamento e incidentes em background
        if (textContent && !isGroup) {
          import("./radar-engine")
            .then((m) =>
              m.evaluateMessageForRadar({
                messageId: newMessage?.id,
                conversationId,
                contactId,
                companyId: instance.company_id,
                unitId: instance.unit_id || null,
                content: textContent,
                senderType: "contact",
              }),
            )
            .catch((e) => console.error("[evogo-webhook] Erro no radar de conversas:", e));
        }
      }

      // 7. Check away mode & whether we need to queue AI response
      const tooOldForAi =
        opts.isRetry &&
        !!originalTimestamp &&
        Date.now() - Date.parse(originalTimestamp) > RETRY_AI_MAX_AGE_MS;
      const awayResult = newMessage
        ? await handleAwayModeForIncomingMessage({
            companyId: instance.company_id,
            conversationId,
            messageId: newMessage.id,
            isGroup,
            isFromMe,
            isRetryTooOld: tooOldForAi,
          })
        : { active: false, pauseAi: false };
      if (!awayResult.pauseAi && aiActive && newMessage && !isFromMe && !tooOldForAi && !isGroup) {
        // Enqueue the AI message generator to allow for 7s buffer
        console.log(
          `[evogo-webhook] Queueing AI response for conversation ${conversationId}, message ${newMessage.id}`,
        );
        scheduleAiMessage(conversationId, newMessage.id, instance.company_id);
      }

      return;
    }

    // --- Handle Labels Webhooks ---
    if (
      body.event === "labels.edit" ||
      body.event === "labels.upsert" ||
      body.event === "labels.update"
    ) {
      const instanceName = body.instance || body.instanceName;
      if (!instanceName) return;

      const { data: instance } = await supabaseAdmin
        .from("whatsapp_instances")
        .select("company_id")
        .eq("instance_name", instanceName)
        .single();

      if (!instance) return;

      const labelsData = Array.isArray(body.data) ? body.data : [body.data];

      for (const label of labelsData) {
        if (!label.id || !label.name) continue;

        // Upsert label
        await supabaseAdmin
          .from("labels")
          .upsert(
            {
              external_id: label.id,
              company_id: instance.company_id,
              name: label.name,
              color: label.color ? String(label.color) : null,
            },
            { onConflict: "company_id, external_id" },
          )
          .select("id")
          .maybeSingle();
      }
      return;
    }

    if (body.event === "labels.association" || body.event === "labels.add") {
      const instanceName = body.instance || body.instanceName;
      if (!instanceName) return;

      const { data: instance } = await supabaseAdmin
        .from("whatsapp_instances")
        .select("company_id")
        .eq("instance_name", instanceName)
        .single();

      if (!instance) return;

      const association = body.data;
      if (!association?.labelId || !association?.number) return;

      const phone = association.number.split("@")[0];

      // 1. Find Label
      const { data: labelInfo } = await supabaseAdmin
        .from("labels")
        .select("id")
        .eq("external_id", association.labelId)
        .eq("company_id", instance.company_id)
        .maybeSingle();

      if (!labelInfo) return; // Label not sync'd yet

      // 2. Find Contact
      const phoneVariants = getPhoneVariants(phone);

      const { data: contactInfo } = await supabaseAdmin
        .from("contacts")
        .select("id, whatsapp_lid, name")
        .eq("company_id", instance.company_id)
        .or(`phone.in.(${phoneVariants.join(",")}),whatsapp_lid.eq.${phone}`)
        .limit(1)
        .maybeSingle();

      if (!contactInfo) return;

      // 3. Insert association
      if (association.action === "add" || body.event === "labels.association") {
        await supabaseAdmin.from("contact_labels").upsert(
          {
            contact_id: contactInfo.id,
            label_id: labelInfo.id,
          },
          { onConflict: "contact_id, label_id" },
        );
      } else if (association.action === "remove") {
        await supabaseAdmin
          .from("contact_labels")
          .delete()
          .eq("contact_id", contactInfo.id)
          .eq("label_id", labelInfo.id);
      }

      return;
    }

    if (body.event === "JoinedGroup") {
      console.log(
        `[evogo-webhook] Evento JoinedGroup ignorado para atendimento (grupos não abrem ticket no CRM).`,
      );
      return;
    }

    return;
  } catch (err) {
    console.log(new Date().toISOString() + " ERROR: " + String(err) + "\n");
    console.error("Webhook error:", err);
    // Relança para a caixa de entrada registrar a falha e reprocessar depois.
    // A rota continua respondendo 200 para a EvoGo (sem retentativas do provedor).
    throw err;
  }
}

async function handleReaction(targetRemoteId: string, emoji: string): Promise<void> {
  const { data: msg } = await supabaseAdmin
    .from("messages")
    .select("id, reactions")
    .eq("remote_msg_id", targetRemoteId)
    .single();

  if (!msg) {
    return;
  }

  // No WhatsApp 1:1, cada mensagem só tem no máximo 1 reação.
  // Então podemos simplesmente substituir o objeto inteiro.
  const reactions = emoji ? { [emoji]: 1 } : {};

  await supabaseAdmin.from("messages").update({ reactions }).eq("id", msg.id);

  return;
}

export async function triggerAudioTranscription(
  messageId: string,
  base64Audio: string,
  companyId: string,
  audioFormat: string = "ogg",
) {
  try {
    const { data: company } = await supabaseAdmin
      .from("companies")
      .select("ai_settings")
      .eq("id", companyId)
      .single();

    if (
      !company?.ai_settings?.engines?.transcription ||
      company.ai_settings.engines.transcription === "none"
    ) {
      return;
    }

    const provider = company.ai_settings.engines.transcription;
    const apiKey = company.ai_settings.keys?.[provider as keyof typeof company.ai_settings.keys];

    if (!apiKey) {
      console.warn(`[transcribeAudio] No API key found for provider: ${provider}`);
      return;
    }

    const mimeType =
      audioFormat === "webm"
        ? "audio/webm"
        : audioFormat === "mp3"
          ? "audio/mpeg"
          : audioFormat === "wav"
            ? "audio/wav"
            : audioFormat === "m4a"
              ? "audio/mp4"
              : "audio/ogg";
    const fileName = `audio.${audioFormat}`;

    let response;

    if (provider === "openrouter") {
      console.log(
        `[transcribeAudio] Sending to OpenRouter for message ${messageId} (format: ${audioFormat})...`,
      );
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

      console.log(
        `[transcribeAudio] Sending to ${provider} for message ${messageId} (format: ${audioFormat})...`,
      );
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
      console.error("[transcribeAudio] API Error:", response.status, err);
      return;
    }

    const data = await response.json();
    if (data.text) {
      console.log(`[transcribeAudio] Success! Length: ${data.text.length}`);
      await supabaseAdmin.from("messages").update({ transcription: data.text }).eq("id", messageId);
    }
  } catch (error) {
    console.error("[transcribeAudio] Error:", error);
  }
}
