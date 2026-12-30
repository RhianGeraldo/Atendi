import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { conferirPorta } from "./webhook-auth";
import { responderVerificacaoMeta } from "./meta-webhook-verify";

import { enqueueAiMessage, scheduleAiMessage } from "./ai-queue";
import { handleAwayModeForIncomingMessage } from "./away-mode";
import { resolveAiAgentForConversation } from "./ai-generator";

export async function handleInstagramWebhook(request: Request): Promise<Response> {
  const url = new URL(request.url);

  if (request.method === "GET") {
    return responderVerificacaoMeta(url, "Instagram");
  }

  if (request.method === "POST") {
    try {
      // A tranca do POST. O `GET` de verificação já existia; o corpo que traz as
      // mensagens entrava sem conferência nenhuma.
      const porta = await conferirPorta(request, {
        provedor: "instagram",
        segredoDaAssinatura: process.env.META_APP_SECRET,
        exigirAssinatura: !!process.env.META_APP_SECRET,
      });
      if (!porta.ok) return porta.resposta;

      const body = JSON.parse(porta.corpoBruto);
      await processInstagramWebhookBody(body);
      return new Response("EVENT_RECEIVED", { status: 200 });
    } catch (err) {
      console.error("[Instagram Webhook] Erro:", err);
      return new Response("ERROR", { status: 500 });
    }
  }

  return new Response("Method Not Allowed", { status: 405 });
}

async function processInstagramWebhookBody(body: any): Promise<void> {
  if (body.object === "instagram" || body.object === "page") {
    if (body.entry && body.entry.length > 0) {
      for (const entry of body.entry) {
        const accountId = entry.id; // Pode ser IG Account ID ou Facebook Page ID

        // Buscar a instância pelo ID da conta do Instagram. Não casa pelo ID da
        // Página (oficial_waba_id): um evento de Messenger dessa Página que caísse
        // aqui viraria conversa de Instagram.
        const { data: instance } = await supabaseAdmin
          .from("whatsapp_instances")
          .select("id, company_id, unit_id, provider, oficial_phone_number_id, oficial_waba_id")
          .eq("provider", "instagram")
          .eq("oficial_phone_number_id", accountId)
          .limit(1)
          .maybeSingle();

        if (!instance) {
          console.log(`[Instagram Webhook] Instância não encontrada para a conta: ${accountId}`);
          continue;
        }

        const instagramAccountId = instance.oficial_phone_number_id;

        for (const webhookEvent of entry.messaging || []) {
          const senderId = webhookEvent.sender?.id;
          const recipientId = webhookEvent.recipient?.id;
          const timestamp = webhookEvent.timestamp;

          if (!senderId || !recipientId) continue;

          // Se for is_echo ou o remetente for a própria conta IG ou Página, foi enviado por nós
          const isFromMe =
            webhookEvent.message?.is_echo ||
            senderId === instagramAccountId ||
            senderId === accountId;
          const contactIgsid = isFromMe ? recipientId : senderId;

          if (webhookEvent.reaction) {
            await updateMessageReaction(
              webhookEvent.reaction.mid,
              webhookEvent.reaction.action,
              webhookEvent.reaction.emoji,
            );
            continue;
          }

          if (webhookEvent.read) {
            await updateMessageReadStatus(webhookEvent.read.mid, timestamp);
            continue;
          }

          let messageId = null;
          let textContent = "";
          let mediaType = "text";
          let mediaUrl = null;
          let isDeleted = false;
          let quotedMessageId = null;

          if (webhookEvent.postback) {
            messageId = webhookEvent.postback.mid || `pb_${timestamp}`;
            textContent =
              webhookEvent.postback.title || webhookEvent.postback.payload || "Opção selecionada";
          } else if (webhookEvent.referral) {
            messageId = `ref_${timestamp}`;
            textContent = `[Referência] ${webhookEvent.referral.source}: ${webhookEvent.referral.ref || webhookEvent.referral.ad_id}`;
          } else if (webhookEvent.message) {
            messageId = webhookEvent.message.mid;
            textContent = webhookEvent.message.text || "";
            isDeleted = webhookEvent.message.is_deleted || false;

            if (webhookEvent.message.reply_to) {
              quotedMessageId = webhookEvent.message.reply_to.mid;
            }

            if (webhookEvent.message.is_unsupported) {
              textContent = "⚠️ Mensagem não suportada pelo Instagram";
              mediaType = "text";
            } else if (isDeleted) {
              textContent = "🚫 Mensagem apagada";
              mediaType = "text";
            } else if (
              webhookEvent.message.attachments &&
              webhookEvent.message.attachments.length > 0
            ) {
              const attachment = webhookEvent.message.attachments[0];
              const attType = attachment.type;
              mediaUrl = attachment.payload?.url;

              if (["image", "sticker"].includes(attType)) {
                mediaType = "image";
              } else if (attType === "story_mention") {
                mediaType = "image";
                const mentionText = isFromMe
                  ? "✨ Você mencionou o contato em um story"
                  : "✨ Mencionou você em um story";
                textContent = mentionText + (textContent ? `\n\n${textContent}` : "");
              } else if (attType === "ephemeral") {
                mediaType = "text";
                textContent = "📷 Mídia temporária (visualização única)";
              } else if (["video", "reel", "ig_reel"].includes(attType)) {
                mediaType = "video";
              } else if (attType === "audio") {
                mediaType = "audio";
              } else if (attType === "file") {
                mediaType = "document";
              } else if (["post", "ig_post", "fallback"].includes(attType)) {
                mediaType = "text";
                const attTitle = attachment.payload?.title || "";
                const attUrl = attachment.payload?.url || "";
                textContent = `${textContent}\n${attTitle} ${attUrl}`.trim();
              } else {
                mediaType = "text";
                textContent = `${textContent}\n[Anexo ${attType}]`.trim();
              }
            }
          }

          if (!messageId) continue;
          if (!textContent && mediaType === "text") continue;

          await processIncomingMessage({
            companyId: instance.company_id,
            unitId: instance.unit_id,
            instanceId: instance.id,
            contactIgsid,
            messageId,
            textContent,
            mediaType,
            mediaUrl,
            timestamp,
            isFromMe,
            isDeleted,
            quotedMessageId,
          });
        }
      }
    }
  }
}

async function processIncomingMessage(params: any) {
  const {
    companyId,
    unitId,
    instanceId,
    contactIgsid,
    messageId,
    textContent,
    mediaType,
    mediaUrl,
    timestamp,
    isFromMe,
    isDeleted,
    quotedMessageId,
  } = params;

  // Eco do que o próprio Atendi enviou: o envio só grava a mensagem depois que a
  // Meta responde, e o eco pode chegar antes disso. Se o webhook gravasse primeiro,
  // o insert do envio bateria no UNIQUE de remote_msg_id e perderia autor/IA.
  // Dá tempo ao envio e, se ele já gravou, ignora o eco.
  if (isFromMe) {
    await new Promise((r) => setTimeout(r, 3000));
    const { data: jaGravada } = await supabaseAdmin
      .from("messages")
      .select("id")
      .eq("remote_msg_id", messageId)
      .maybeSingle();
    if (jaGravada) return;
  }

  // 1. Encontrar ou criar o contato pelo IGSID (Instagram Scoped ID), gravado em
  // instagram_id. Contatos antigos deste webhook guardavam o IGSID em whatsapp_lid.
  let { data: contact } = await supabaseAdmin
    .from("contacts")
    .select("id, name, merged_into_id")
    .eq("company_id", companyId)
    .or(`instagram_id.eq.${contactIgsid},whatsapp_lid.eq.${contactIgsid}`)
    .limit(1)
    .maybeSingle();

  // O mesmo IGSID já conversou neste canal: o contato é o da conversa. Cobre o
  // contato reaproveitado da Zernio, cujo instagram_id é o ID de lá.
  if (!contact) {
    const { data: convAnterior } = await supabaseAdmin
      .from("conversations")
      .select("contact_id, contacts(id, name, merged_into_id)")
      .eq("whatsapp_instance_id", instanceId)
      .eq("remote_id", contactIgsid)
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const c = (convAnterior as any)?.contacts;
    if (c?.id) contact = { id: c.id, name: c.name, merged_into_id: c.merged_into_id };
  }

  if (!contact) {
    const perfil = await buscarPerfilInstagram(instanceId, contactIgsid);

    // O IGSID muda de um app para outro: quem já falou pela Zernio tem outro
    // instagram_id, mas o mesmo @. Reaproveita o contato em vez de duplicar, sem
    // trocar o instagram_id dele: o canal Zernio continua usando o ID de lá.
    if (perfil.username) {
      const { data: porUsername } = await supabaseAdmin
        .from("contacts")
        .select("id, name, merged_into_id, profile_picture_url, instagram_id")
        .eq("company_id", companyId)
        .in("instagram_username", [perfil.username, `@${perfil.username}`])
        .limit(1)
        .maybeSingle();

      if (porUsername) {
        const updates: Record<string, string> = {};
        if (!porUsername.instagram_id) updates.instagram_id = contactIgsid;
        if (perfil.pic && !porUsername.profile_picture_url)
          updates.profile_picture_url = perfil.pic;
        if (Object.keys(updates).length > 0) {
          await supabaseAdmin.from("contacts").update(updates).eq("id", porUsername.id);
        }
        contact = {
          id: porUsername.id,
          name: porUsername.name,
          merged_into_id: porUsername.merged_into_id,
        };
      }
    }

    if (!contact) {
      const profileName = perfil.name || perfil.username || `Instagram User (${contactIgsid})`;
      const { data: newContact, error: contactError } = await supabaseAdmin
        .from("contacts")
        .insert({
          company_id: companyId,
          unit_id: unitId,
          name: profileName,
          profile_picture_url: perfil.pic,
          instagram_username: perfil.username,
          instagram_id: contactIgsid,
          source: "Instagram",
        })
        .select("id")
        .single();

      if (contactError) {
        console.error("[Instagram Webhook] Erro ao criar contato:", contactError);
        return;
      }
      contact = { ...newContact, name: profileName, merged_into_id: null };
    }
  } else if (contact.name && contact.name.startsWith("Instagram User (")) {
    // Tenta atualizar o nome genérico se ele mandar mensagem novamente
    const perfil = await buscarPerfilInstagram(instanceId, contactIgsid);
    const newName = perfil.name || perfil.username;
    if (newName && newName !== contact.name) {
      await supabaseAdmin
        .from("contacts")
        .update({
          name: newName,
          profile_picture_url: perfil.pic,
          ...(perfil.username ? { instagram_username: perfil.username } : {}),
        })
        .eq("id", contact.id);
      contact.name = newName;
    }
  }

  // Se o contato estiver mesclado, usar o ID do contato pai
  if (contact.merged_into_id) {
    contact.id = contact.merged_into_id;
  }

  // 2. Encontrar conversa ativa na mesma instância (por contact_id ou remote_id)
  let { data: activeConv } = await supabaseAdmin
    .from("conversations")
    .select("id, status, assigned_agent_id, contact_id, ai_active")
    .eq("whatsapp_instance_id", instanceId)
    .or(`contact_id.eq.${contact.id},remote_id.eq.${contactIgsid}`)
    .in("status", ["waiting", "active"])
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!activeConv) {
    // Se não tem conversa ativa, verifica se tem alguma resolvida com esse remote_id para herdar o contact_id correto (mesclado)
    let { data: resolvedConv } = await supabaseAdmin
      .from("conversations")
      .select("contact_id")
      .eq("whatsapp_instance_id", instanceId)
      .eq("remote_id", contactIgsid)
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (resolvedConv && resolvedConv.contact_id !== contact.id) {
      contact.id = resolvedConv.contact_id;
    }
  } else if (activeConv.contact_id !== contact.id) {
    // Se encontrou conversa ativa pelo remote_id e o contact_id for diferente, usar o contact_id da conversa original!
    contact.id = activeConv.contact_id;
  }

  let conversationId;
  let aiActive = false;

  if (activeConv) {
    conversationId = activeConv.id;
    aiActive = activeConv.ai_active ?? false;
    await supabaseAdmin
      .from("conversations")
      .update({
        last_message_at: new Date(timestamp).toISOString(),
        last_message_preview: textContent?.substring(0, 50),
        remote_id: contactIgsid,
      })
      .eq("id", conversationId);
  } else {
    // Busca se existe uma conversa resolvida para reaproveitar (manter histórico da IA)
    let { data: resolvedConv } = await supabaseAdmin
      .from("conversations")
      .select("id, contact_id, assigned_agent_id, ai_active")
      .eq("contact_id", contact.id)
      .eq("whatsapp_instance_id", instanceId)
      .eq("status", "resolved")
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    // Resolução inteligente e hierárquica do agente de IA (nova sessão começa pelo agente de entrada)
    const resolution = await resolveAiAgentForConversation({
      companyId,
      instanceId,
      unitId,
      currentAgentId: null,
    });

    const defaultAgentId = resolution.agent?.id ?? null;
    const defaultAgentName = resolution.agent?.name ?? "IA";
    const isActiveByDefault = resolution.aiActive;

    if (resolvedConv) {
      conversationId = resolvedConv.id;
      aiActive = isActiveByDefault || (resolvedConv.ai_active ?? false);

      const updatePayload: any = {
        status: isFromMe ? "resolved" : isActiveByDefault ? "active" : "waiting",
        last_message_at: new Date(timestamp).toISOString(),
        last_message_preview: textContent?.substring(0, 50),
        remote_id: contactIgsid,
        resolved_at: isFromMe ? new Date(timestamp).toISOString() : null,
        ai_active: aiActive,
      };
      if (!isFromMe) updatePayload.ai_followup_count = 0;
      if (defaultAgentId) updatePayload.ai_agent_id = defaultAgentId;

      await supabaseAdmin.from("conversations").update(updatePayload).eq("id", conversationId);
    } else {
      if (isActiveByDefault) aiActive = true;
      // Cria nova conversa
      const { data: newConv, error: convError } = await supabaseAdmin
        .from("conversations")
        .insert({
          contact_id: contact.id,
          remote_id: contactIgsid,
          whatsapp_instance_id: instanceId,
          unit_id: unitId,
          status: isFromMe ? "resolved" : isActiveByDefault ? "active" : "waiting",
          started_at: new Date(timestamp).toISOString(),
          last_message_at: new Date(timestamp).toISOString(),
          last_message_preview: textContent?.substring(0, 50),
          channel: "instagram",
          ai_active: isActiveByDefault,
          ai_agent_id: defaultAgentId,
        })
        .select("id")
        .single();

      if (convError) {
        console.error("[Instagram Webhook] Erro ao criar conversa:", convError);
        return;
      }
      conversationId = newConv.id;
    }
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
          contact_id: contact.id,
          whatsapp_instance_id: instanceId,
          started_at: new Date(timestamp).toISOString(),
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
          console.error("[Instagram Webhook] Erro ao criar sessão:", sessionErr);
        }
      } else if (newSession) {
        sessionId = newSession.id;
        await supabaseAdmin
          .from("conversations")
          .update({ current_session_id: sessionId })
          .eq("id", conversationId);
      }
    }

    if (sessionId && !existingSession) {
      const events: any[] = [{ session_id: sessionId, event_type: "started" }];
      if (aiActive) {
        events.push({
          session_id: sessionId,
          event_type: "assigned",
          metadata: { by_ai: true, ai_agent_name: "IA" },
        });
      }
      await supabaseAdmin.from("session_events").insert(events);
    }
  }

  // 3. Verifica se a mensagem já existe
  const { data: existingMsg } = await supabaseAdmin
    .from("messages")
    .select("id")
    .eq("remote_msg_id", messageId)
    .maybeSingle();

  if (existingMsg) return; // Duplicada

  // 3.5 Resolver UUID da mensagem citada (pois o webhook manda o mid remoto)
  let internalQuotedId = null;
  let quotedContent = null;
  if (quotedMessageId) {
    const { data: qMsg } = await supabaseAdmin
      .from("messages")
      .select("id, content, media_type")
      .eq("remote_msg_id", quotedMessageId)
      .maybeSingle();

    if (qMsg) {
      internalQuotedId = qMsg.id;
      quotedContent = qMsg.content
        ? qMsg.content.substring(0, 200)
        : `[${qMsg.media_type || "Mídia"}]`;
    }
  }

  // 4. Inserir mensagem
  const { data: msgData, error: msgError } = await supabaseAdmin
    .from("messages")
    .insert({
      conversation_id: conversationId,
      sender_type: isFromMe ? "agent" : "contact",
      content: textContent || "",
      media_type: mediaType,
      media_url: mediaUrl,
      remote_msg_id: messageId,
      quoted_message_id: internalQuotedId,
      quoted_content: quotedContent,
      is_deleted: isDeleted,
      created_at: new Date(timestamp).toISOString(),
    })
    .select("id")
    .single();

  if (msgError) {
    console.error("[Instagram Webhook] Erro ao inserir mensagem:", msgError);
    return;
  }

  // Modo ausência e enfileiramento para IA se não for do dono da página
  const awayResult = await handleAwayModeForIncomingMessage({
    companyId,
    conversationId,
    messageId: msgData.id,
    isFromMe,
  });
  if (!awayResult.pauseAi && !isFromMe && aiActive) {
    scheduleAiMessage(conversationId, msgData.id, companyId);
  }
}

async function buscarPerfilInstagram(
  instanceId: string,
  igsid: string,
): Promise<{ name: string | null; username: string | null; pic: string | null }> {
  const vazio = { name: null, username: null, pic: null };
  try {
    const { data: instance } = await supabaseAdmin
      .from("whatsapp_instances")
      .select("oficial_access_token")
      .eq("id", instanceId)
      .single();

    const token = instance?.oficial_access_token;
    if (!token) return vazio;

    const base = token.startsWith("IGA")
      ? "https://graph.instagram.com/v20.0"
      : "https://graph.facebook.com/v20.0";
    const profileRes = await fetch(
      `${base}/${igsid}?fields=name,username,profile_pic&access_token=${token}`,
    );
    if (!profileRes.ok) {
      console.error(
        "[Instagram Webhook] Erro na API do Graph ao buscar perfil:",
        await profileRes.text(),
      );
      return vazio;
    }
    const profileData = await profileRes.json();
    return {
      name: profileData.name || null,
      username: profileData.username || null,
      pic: profileData.profile_pic || null,
    };
  } catch (e) {
    console.error("[Instagram Webhook] Erro ao buscar perfil:", e);
    return vazio;
  }
}

async function updateMessageReaction(messageId: string, action: string, emoji?: string) {
  try {
    const { data: msg } = await supabaseAdmin
      .from("messages")
      .select("id, reactions")
      .eq("remote_msg_id", messageId)
      .maybeSingle();
    if (!msg) return;

    let reactions: Record<string, number> = msg.reactions || {};
    if (action === "react" && emoji) {
      reactions[emoji] = (reactions[emoji] || 0) + 1;
    } else if (action === "unreact" && emoji) {
      if (reactions[emoji]) reactions[emoji] -= 1;
      if (reactions[emoji] <= 0) delete reactions[emoji];
    }

    await supabaseAdmin.from("messages").update({ reactions }).eq("id", msg.id);
  } catch (e) {
    console.error("[Instagram Webhook] Erro ao atualizar reação:", e);
  }
}

async function updateMessageReadStatus(messageId: string, timestamp: number) {
  try {
    await supabaseAdmin
      .from("messages")
      .update({ read_at: new Date(timestamp).toISOString() })
      .eq("remote_msg_id", messageId);
  } catch (e) {
    console.error("[Instagram Webhook] Erro ao atualizar status de leitura:", e);
  }
}
