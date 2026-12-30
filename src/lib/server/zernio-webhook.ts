/**
 * Handler de recepção do Webhook da Zernio (WhatsApp e Instagram).
 *
 * Base de referência: ZERNIO-IMPLEMENTACAO.md (§7, §8, §11, §12)
 *
 * Regras essenciais:
 *  - Validação das duas trancas via conferirPorta (?k= e HMAC condicional)
 *  - Retorno 200 IMEDIATO para não estourar o timeout de 5s da Zernio
 *  - Processamento em background após envio do 200
 *  - Resolução da instância pelo zernio_account_id
 *  - Atualização obrigatória de provider_thread_id na conversa
 *  - Download de mídia assíncrono para o bucket do Supabase
 *  - Enfileiramento da IA quando ativa
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { conferirPorta } from "./webhook-auth";
import { interpretarEventoZernio, type EventoZernioTraduzido } from "../canais/zernio/interpretar";
import { downloadZernioMedia, ZernioClient } from "../canais/zernio/client";
import { enqueueAiMessage, scheduleAiMessage } from "./ai-queue";
import { handleAwayModeForIncomingMessage } from "./away-mode";
import { resolveAiAgentForConversation } from "./ai-generator";
import { getPhoneVariants } from "@/lib/utils";
import { persistirAvatarContatoNoStorage } from "../avatar-storage";
import { insertContactOrFindExisting } from "./whatsapp-lid";
import { drainInbox, processWithInbox } from "./webhook-inbox";

export async function handleZernioWebhook(request: Request): Promise<Response> {
  const url = new URL(request.url);

  // 1. Extrair companyId da URL (ex: /api/webhooks/zernio/:companyId) ou segredo ?k=
  const pathParts = url.pathname.split("/").filter(Boolean);
  let companyId = pathParts.length >= 4 ? pathParts[3] : null; // /api/webhooks/zernio/:companyId
  const urlSecret = url.searchParams.get("k");

  let company: any = null;

  if (companyId) {
    const { data } = await supabaseAdmin
      .from("companies")
      .select("id, zernio_api_key, zernio_base_url, zernio_webhook_secret, zernio_signature_secret")
      .eq("id", companyId)
      .maybeSingle();
    company = data;
  } else if (urlSecret) {
    // Buscar empresa pelo segredo da URL ?k=
    const { data } = await supabaseAdmin
      .from("companies")
      .select("id, zernio_api_key, zernio_base_url, zernio_webhook_secret, zernio_signature_secret")
      .eq("zernio_webhook_secret", urlSecret)
      .limit(1)
      .maybeSingle();
    company = data;
    if (company) {
      companyId = company.id;
    }
  }

  // 2. Conferir trancas da porta (URL e Assinatura)
  const porta = await conferirPorta(request, {
    provedor: "zernio",
    segredoDaUrl: company?.zernio_webhook_secret || null,
    segredoDaAssinatura: company?.zernio_signature_secret || null,
    exigirAssinatura: false, // Zernio às vezes entrega sem cabeçalho (§7.1)
  });

  if (!porta.ok) {
    return porta.resposta;
  }

  let body: any;
  try {
    body = JSON.parse(porta.corpoBruto);
  } catch (e) {
    console.error("[zernio:webhook] Erro ao fazer parse do JSON bruto:", e);
    return new Response(JSON.stringify({ ok: true, note: "invalid_json_ignored" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  // Sem empresa pela URL (/zernio/:companyId?k=) o evento é descartado. Antes a empresa era
  // procurada pelo accountId do corpo, mas aí a porta já tinha passado sem segredo: qualquer um
  // com a URL podia inserir mensagens falsas numa conta real. Os webhooks que nós registramos
  // na Zernio sempre trazem a empresa e o ?k= na URL.
  if (!company) {
    const accId = body?.account?.accountId || body?.account?.id || body?.accountId || null;
    console.warn(
      `[zernio:webhook] Evento descartado: empresa não identificada pela URL (accountId: ${accId}, rota: ${url.pathname})`,
    );
    return new Response(JSON.stringify({ ok: true, note: "unknown_company_ignored" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  // 3. Processar payload passando pela caixa de entrada (webhook_inbox) e fila serializada por chat
  try {
    const eventos = Array.isArray(body) ? body : [body];
    for (const item of eventos) {
      const traduzido = interpretarEventoZernio(item);
      if (traduzido.tipo === "descarte") continue;

      const externalId = "platformMessageId" in traduzido ? traduzido.platformMessageId : null;
      const chatTarget =
        "threadId" in traduzido
          ? traduzido.threadId
          : "accountId" in traduzido
            ? traduzido.accountId
            : null;
      const chatKey = chatTarget ? `zernio:${company.id}:${chatTarget}` : `zernio:${company.id}`;

      await processWithInbox(
        "zernio",
        item,
        {
          event: traduzido.tipo,
          instanceName: "accountId" in traduzido ? traduzido.accountId : company.id,
          externalId,
          chatKey,
        },
        async (payloadItem) => {
          await processarPayloadZernio(payloadItem, company, request);
        },
      );
    }
  } catch (err) {
    console.error("[zernio:webhook] Erro no processamento:", err);
  }

  // Drena itens pendentes ou em retry da fila zernio
  drainInbox("zernio", async (payloadItem) => {
    await processarPayloadZernio(payloadItem, company);
  }).catch((err) => console.warn("[zernio:webhook] Falha ao drenar itens pendentes:", err));

  return new Response(JSON.stringify({ ok: true, status: "received" }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Processamento completo do evento Zernio em background.
 */
export async function processarPayloadZernio(payload: any, company: any, request?: Request) {
  const eventos = Array.isArray(payload) ? payload : [payload];

  for (const item of eventos) {
    const traduzido = interpretarEventoZernio(item);

    if (traduzido.tipo === "descarte") {
      continue;
    }

    if (traduzido.tipo === "reacao") {
      await processarReacao(traduzido);
      continue;
    }

    if (traduzido.tipo === "recibo") {
      await processarRecibo(traduzido);
      continue;
    }

    if (traduzido.tipo === "mensagem") {
      await processarMensagem(traduzido, company, request);
      continue;
    }
  }
}

/**
 * Processa reação com emoji.
 */
async function processarReacao(evento: Extract<EventoZernioTraduzido, { tipo: "reacao" }>) {
  try {
    const { data: msg } = await supabaseAdmin
      .from("messages")
      .select("id, reactions")
      .eq("remote_msg_id", evento.platformMessageId)
      .maybeSingle();

    if (!msg) return;

    const reactions: Record<string, number> = msg.reactions || {};
    if (evento.emoji) {
      reactions[evento.emoji] = (reactions[evento.emoji] || 0) + 1;
    }

    await supabaseAdmin.from("messages").update({ reactions }).eq("id", msg.id);
  } catch (err) {
    console.error("[zernio:reacao] Erro ao atualizar reação:", err);
  }
}

/**
 * Processa recibo de entrega/leitura.
 */
async function processarRecibo(evento: Extract<EventoZernioTraduzido, { tipo: "recibo" }>) {
  try {
    const updateData: any = {};
    if (evento.status === "lida") {
      updateData.read_at = new Date().toISOString();
    }
    if (evento.status === "falhou" && evento.detalhe) {
      updateData.metadata = { error: evento.detalhe };
    }

    if (Object.keys(updateData).length > 0) {
      await supabaseAdmin
        .from("messages")
        .update(updateData)
        .eq("remote_msg_id", evento.platformMessageId);
    }
  } catch (err) {
    console.error("[zernio:recibo] Erro ao atualizar recibo:", err);
  }
}

/**
 * Ingestão completa de mensagem (WhatsApp ou Instagram).
 */
async function processarMensagem(
  evento: Extract<EventoZernioTraduzido, { tipo: "mensagem" }>,
  company: any,
  request?: Request,
) {
  // 1. Encontrar instância pelo zernio_account_id
  const { data: instance, error: instErr } = await supabaseAdmin
    .from("whatsapp_instances")
    .select("id, company_id, unit_id, provider, network, name, status")
    .eq("zernio_account_id", evento.accountId)
    .maybeSingle();

  if (instErr || !instance) {
    console.warn(
      `[zernio:webhook] Instância não encontrada para accountId: ${evento.accountId} (empresa da URL: ${company?.id ?? "?"}, rede: ${evento.rede}, remetente: ${evento.remetente?.username || evento.remetente?.identificador || "?"})`,
    );
    return;
  }

  // Canal desativado (ex.: a conta migrou para a Graph direta): não abre conversa
  // em dobro com o canal novo.
  if (instance.status === "disconnected") {
    console.log(
      `[zernio:webhook] Canal ${instance.name} desativado; evento de ${evento.accountId} ignorado`,
    );
    return;
  }

  // A conta tem que ser da empresa da URL: o ?k= de uma empresa não vale para a conta de outra
  if (company?.id && instance.company_id !== company.id) {
    console.warn(
      `[zernio:webhook] accountId ${evento.accountId} é de outra empresa (URL: ${company.id}); evento descartado`,
    );
    return;
  }

  const companyId = instance.company_id;
  const unitId = instance.unit_id;

  // Se company não foi fornecida (ex: reprocessamento da fila ou worker), busca agora
  if (!company && companyId) {
    const { data: compData } = await supabaseAdmin
      .from("companies")
      .select("id, zernio_api_key, zernio_base_url, zernio_webhook_secret, zernio_signature_secret")
      .eq("id", companyId)
      .maybeSingle();
    company = compData;
  }

  const isFromMe = evento.direcao === "saida";
  const contactIdOrPhone = evento.remetente.identificador;
  const redeFinal: "whatsapp" | "instagram" =
    instance.network === "instagram" || evento.rede === "instagram" ? "instagram" : "whatsapp";

  // 2. Localizar ou criar Contato
  let contact: any = null;

  if (redeFinal === "instagram") {
    // Busca por instagram_id ou username
    let query = supabaseAdmin.from("contacts").select("*").eq("company_id", companyId);
    if (evento.remetente.username) {
      query = query.or(
        `instagram_id.eq.${contactIdOrPhone},instagram_username.eq.${evento.remetente.username}`,
      );
    } else {
      query = query.eq("instagram_id", contactIdOrPhone);
    }

    const { data: foundContact } = await query.limit(1).maybeSingle();
    contact = foundContact;

    if (!contact) {
      const { data: newContact, error: createErr } = await supabaseAdmin
        .from("contacts")
        .insert({
          company_id: companyId,
          unit_id: unitId,
          name:
            evento.remetente.nome ||
            (evento.remetente.username ? `@${evento.remetente.username}` : "Usuário Instagram"),
          instagram_id: contactIdOrPhone,
          instagram_username: evento.remetente.username || null,
          source: "instagram",
          source_details: "zernio",
          profile_picture_url: evento.remetente.fotoPerfil || null,
        })
        .select()
        .single();

      if (createErr) {
        console.error("[zernio:webhook] Erro ao criar contato Instagram:", createErr);
        return;
      }
      contact = newContact;
    } else {
      const updates: Record<string, any> = {};
      if (evento.remetente.username && !contact.instagram_username) {
        updates.instagram_username = evento.remetente.username;
      }
      if (
        evento.remetente.nome &&
        (!contact.name ||
          contact.name.startsWith("Usuário Instagram") ||
          contact.name.startsWith("Instagram User") ||
          contact.name === `@${contact.instagram_username}`)
      ) {
        updates.name = evento.remetente.nome;
      }
      if (
        evento.remetente.fotoPerfil &&
        (!contact.profile_picture_url ||
          contact.profile_picture_url.includes("cdninstagram.com") ||
          contact.profile_picture_url.includes("fbcdn.net"))
      ) {
        updates.profile_picture_url = evento.remetente.fotoPerfil;
      }
      if (Object.keys(updates).length > 0) {
        await supabaseAdmin.from("contacts").update(updates).eq("id", contact.id);
        contact = { ...contact, ...updates };
      }
    }
  } else {
    // WhatsApp: busca por variantes de telefone
    const variants = getPhoneVariants(contactIdOrPhone);
    const { data: foundContacts } = await supabaseAdmin
      .from("contacts")
      .select("*")
      .eq("company_id", companyId)
      .in("phone", variants)
      .limit(1);

    contact = foundContacts?.[0];

    if (!contact) {
      try {
        contact = await insertContactOrFindExisting(
          {
            company_id: companyId,
            unit_id: unitId,
            name: evento.remetente.nome || contactIdOrPhone,
            phone: contactIdOrPhone,
            whatsapp_lid: evento.remetente.bsuid || null,
            source: "whatsapp",
            source_details: "zernio",
            profile_picture_url: evento.remetente.fotoPerfil || null,
          },
          "*",
        );
      } catch (createErr) {
        console.error("[zernio:webhook] Erro ao criar contato WhatsApp:", createErr);
        return;
      }
    } else {
      const updates: Record<string, any> = {};
      if (evento.remetente.bsuid && !contact.whatsapp_lid) {
        updates.whatsapp_lid = evento.remetente.bsuid;
      }
      if (evento.remetente.nome && (!contact.name || contact.name === contactIdOrPhone)) {
        updates.name = evento.remetente.nome;
      }
      if (
        evento.remetente.fotoPerfil &&
        (!contact.profile_picture_url ||
          contact.profile_picture_url.includes("whatsapp.net") ||
          contact.profile_picture_url.includes("fbcdn.net"))
      ) {
        updates.profile_picture_url = evento.remetente.fotoPerfil;
      }
      if (Object.keys(updates).length > 0) {
        await supabaseAdmin.from("contacts").update(updates).eq("id", contact.id);
        contact = { ...contact, ...updates };
      }
    }
  }

  if (contact.merged_into_id) {
    contact.id = contact.merged_into_id;
  }

  // Persistência assíncrona do avatar em storage permanente (sem travar o webhook)
  const targetPhoto = evento.remetente.fotoPerfil || contact.profile_picture_url;
  if (targetPhoto && !targetPhoto.includes("supabase.co/storage")) {
    persistirAvatarContatoNoStorage(contact.id, targetPhoto).catch((err) => {
      console.warn("[zernio:webhook] Falha ao persistir avatar no storage:", err);
    });
  } else if (
    !contact.profile_picture_url &&
    redeFinal === "instagram" &&
    company?.zernio_api_key &&
    evento.threadId
  ) {
    // Se o contato do Instagram não possui foto, tenta buscar na conversa da Zernio em background
    const zClient = new ZernioClient({
      apiKey: company.zernio_api_key,
      baseUrl: company.zernio_base_url,
    });
    zClient
      .getConversation(evento.threadId, evento.accountId)
      .then(async (cData) => {
        const pic = cData?.participantPicture || cData?.participantProfilePicture;
        if (pic) {
          await persistirAvatarContatoNoStorage(contact.id, pic);
        }
      })
      .catch(() => {});
  }

  // 3. Localizar conversa ativa ou criar nova
  // Busca conversa pela instância e pelo contact_id OU pelo provider_thread_id
  let activeConv: any = null;

  if (evento.threadId) {
    const { data: convByThread } = await supabaseAdmin
      .from("conversations")
      .select(
        "id, status, assigned_agent_id, contact_id, ai_active, ai_agent_id, unread_count, provider_thread_id",
      )
      .eq("whatsapp_instance_id", instance.id)
      .eq("provider_thread_id", evento.threadId)
      .maybeSingle();

    if (convByThread) {
      activeConv = convByThread;
    }
  }

  if (!activeConv) {
    const { data: convByContact } = await supabaseAdmin
      .from("conversations")
      .select(
        "id, status, assigned_agent_id, contact_id, ai_active, ai_agent_id, unread_count, provider_thread_id",
      )
      .eq("whatsapp_instance_id", instance.id)
      .eq("contact_id", contact.id)
      .in("status", ["waiting", "active"])
      .order("started_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    activeConv = convByContact;
  }

  let conversationId: string;
  let aiActive = false;
  const nowIso = new Date().toISOString();
  const windowExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  const isSticker = evento.anexo?.tipo === "sticker";
  const validMediaType: "text" | "image" | "video" | "audio" | "document" = isSticker
    ? "image"
    : evento.anexo?.tipo === "image"
      ? "image"
      : evento.anexo?.tipo === "video"
        ? "video"
        : evento.anexo?.tipo === "audio"
          ? "audio"
          : evento.anexo
            ? "document"
            : "text";

  const messageDefaultLabel = isSticker
    ? "🖼️ Figurinha"
    : evento.anexo?.tipo === "image"
      ? "📷 Imagem"
      : evento.anexo?.tipo === "video"
        ? "🎥 Vídeo"
        : evento.anexo?.tipo === "audio"
          ? "🎵 Áudio"
          : evento.anexo
            ? "📄 Documento"
            : "";

  const messageContent = evento.texto || messageDefaultLabel;
  const previewText = (evento.texto || messageDefaultLabel || "Mensagem").substring(0, 50);

  // Mensagem repetida (reentrega da Zernio, eco do envio) sai antes de mexer na conversa:
  // senão um eco reabriria a conversa resolvida
  const { data: existingMsg } = await supabaseAdmin
    .from("messages")
    .select("id")
    .eq("remote_msg_id", evento.platformMessageId)
    .maybeSingle();

  if (existingMsg) {
    // Mensagem duplicada
    return;
  }

  if (activeConv) {
    conversationId = activeConv.id;
    const previouslyAiActive = activeConv.ai_active ?? false;
    aiActive = previouslyAiActive;

    // Atualização obrigatória da thread e da janela de 24h (§4.3, §4.4)
    const updatePayload: Record<string, any> = {
      last_message_at: nowIso,
      last_message_preview: previewText,
      provider_thread_id: evento.threadId || activeConv.provider_thread_id,
      remote_id: contactIdOrPhone,
      channel: redeFinal,
      has_window: true,
      window_expires_at: windowExpiry,
    };

    if (!isFromMe) {
      updatePayload.ai_followup_count = 0;
      updatePayload.unread_count = (activeConv.unread_count || 0) + 1;
    }

    // Resolução inteligente e hierárquica do Agente de IA para a instância/conversa
    // Ao reabrir uma conversa resolvida, reinicia pelo agente de entrada da instância (ex: SDR)
    const isReopeningResolved = activeConv.status === "resolved" && !isFromMe;
    const resolution = await resolveAiAgentForConversation({
      companyId,
      instanceId: instance.id,
      unitId,
      currentAgentId: isReopeningResolved ? null : activeConv.ai_agent_id,
    });
    const resolvedAgentId = resolution.agent?.id ?? null;

    // Se a conversa já estava com IA ativa, preserva o estado ativo
    if (previouslyAiActive) {
      aiActive = true;
    } else if (activeConv.assigned_agent_id) {
      // Se possui atendente humano ativo atribuído, não força a IA
      aiActive = false;
    } else {
      aiActive = resolution.aiActive;
    }

    // A conversa é achada pela thread do Instagram mesmo resolvida: mensagem da cliente reabre
    // como "aguardando" (ou "em atendimento" se a IA estava atendendo), igual ao WhatsApp
    if (activeConv.status === "resolved" && !isFromMe) {
      Object.assign(updatePayload, {
        status: aiActive ? "active" : "waiting",
        ai_active: aiActive,
        ai_agent_id: resolvedAgentId,
        assigned_agent_id: null,
        resolved_at: null,
        unread_count: 1,
      });
      const sessionId = await abrirSessao(
        conversationId,
        contact.id,
        instance.id,
        aiActive,
        resolvedAgentId,
      );
      if (sessionId) updatePayload.current_session_id = sessionId;
    } else {
      // Se a conversa já estava aberta mas não tinha agente ou o agente da instância é diferente:
      if (
        resolvedAgentId &&
        (!activeConv.ai_agent_id || activeConv.ai_agent_id !== resolvedAgentId)
      ) {
        updatePayload.ai_agent_id = resolvedAgentId;
      }
      if (previouslyAiActive) {
        updatePayload.ai_active = true;
      }
    }

    await supabaseAdmin.from("conversations").update(updatePayload).eq("id", conversationId);
  } else {
    // Resolução inteligente do Agente de IA para nova conversa nesta instância
    const resolution = await resolveAiAgentForConversation({
      companyId,
      instanceId: instance.id,
      unitId,
    });
    const defaultAgent = resolution.agent;
    aiActive = resolution.aiActive;

    const { data: newConv, error: newConvErr } = await supabaseAdmin
      .from("conversations")
      .insert({
        contact_id: contact.id,
        whatsapp_instance_id: instance.id,
        unit_id: unitId,
        channel: redeFinal,
        status: isFromMe ? "resolved" : aiActive ? "active" : "waiting",
        started_at: nowIso,
        last_message_at: nowIso,
        last_message_preview: previewText,
        remote_id: contactIdOrPhone,
        provider_thread_id: evento.threadId || null,
        has_window: true,
        window_expires_at: windowExpiry,
        ai_active: aiActive,
        ai_agent_id: aiActive ? defaultAgent?.id : null,
      })
      .select("id")
      .single();

    if (newConvErr || !newConv) {
      if (newConvErr?.code === "23505") {
        console.warn(
          "[zernio:webhook] Race condition ao criar conversa, buscando conversa criada em paralelo.",
        );
        const { data: racedConv } = await supabaseAdmin
          .from("conversations")
          .select(
            "id, status, assigned_agent_id, contact_id, ai_active, ai_agent_id, unread_count, provider_thread_id",
          )
          .eq("whatsapp_instance_id", instance.id)
          .eq("contact_id", contact.id)
          .in("status", ["waiting", "active"])
          .order("started_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (racedConv) {
          conversationId = racedConv.id;
          aiActive = racedConv.ai_active ?? false;
        } else {
          console.error(
            "[zernio:webhook] Erro ao recuperar conversa da race condition:",
            newConvErr,
          );
          return;
        }
      } else {
        console.error("[zernio:webhook] Erro ao criar conversa:", newConvErr);
        return;
      }
    } else {
      conversationId = newConv.id;
    }

    if (!isFromMe) {
      const sessionId = await abrirSessao(
        conversationId,
        contact.id,
        instance.id,
        aiActive,
        aiActive ? (defaultAgent?.id ?? null) : null,
      );
      if (sessionId) {
        await supabaseAdmin
          .from("conversations")
          .update({ current_session_id: sessionId })
          .eq("id", conversationId);
      }
    }
  }

  const { data: insertedMsg, error: msgErr } = await supabaseAdmin
    .from("messages")
    .insert({
      conversation_id: conversationId,
      sender_type: isFromMe ? "agent" : "contact",
      content: messageContent,
      media_type: validMediaType,
      media_url: evento.anexo?.url || null,
      remote_msg_id: evento.platformMessageId,
      metadata: {
        zernio: true,
        is_sticker: isSticker,
        threadId: evento.threadId,
        referral: evento.anuncioReferral || null,
        attachments: evento.anexo ? [evento.anexo] : [],
      },
      created_at: nowIso,
    })
    .select("id")
    .single();

  if (msgErr || !insertedMsg) {
    console.error("[zernio:webhook] Erro ao inserir mensagem:", msgErr);
    return;
  }

  // 5. Download de Mídia em Background (§11)
  if (evento.anexo?.url) {
    let keyToUse = company?.zernio_api_key;
    if (!keyToUse && companyId) {
      const { data: c } = await supabaseAdmin
        .from("companies")
        .select("zernio_api_key")
        .eq("id", companyId)
        .maybeSingle();
      keyToUse = c?.zernio_api_key;
    }

    baixarEArmazenarMidiaZernio({
      messageId: insertedMsg.id,
      conversationId,
      mediaUrl: evento.anexo.url,
      isWhatsApp: redeFinal === "whatsapp",
      apiKey: keyToUse,
      accountId: evento.accountId,
    }).catch((err) => {
      console.error("[zernio:midia] Erro no download de mídia:", err);
    });
  }

  // Radar de Conversas: Monitora riscos de cancelamento e incidentes em background
  if (!isFromMe && evento.texto) {
    import("./radar-engine")
      .then((m) =>
        m.evaluateMessageForRadar({
          messageId: insertedMsg.id,
          conversationId,
          contactId,
          companyId,
          unitId: canal.unit_id || null,
          content: evento.texto,
          senderType: "contact",
        }),
      )
      .catch((e) => console.error("[zernio:webhook] Erro no radar de conversas:", e));
  }

  // 6. Modo ausência e enfileiramento da IA se conversa ativa e recebida do cliente
  const awayResult = await handleAwayModeForIncomingMessage({
    companyId,
    conversationId,
    messageId: insertedMsg.id,
    isFromMe,
    request,
  });
  if (!awayResult.pauseAi && !isFromMe && aiActive) {
    scheduleAiMessage(conversationId, insertedMsg.id, companyId, request);
  }
}

/**
 * Baixa mídia do Zernio/Meta e sobe para o bucket do Supabase.
 */
async function baixarEArmazenarMidiaZernio(params: {
  messageId: string;
  conversationId: string;
  mediaUrl: string;
  isWhatsApp: boolean;
  apiKey?: string;
  accountId?: string;
}) {
  const { messageId, conversationId, mediaUrl, isWhatsApp, apiKey, accountId } = params;

  const result = await downloadZernioMedia({
    mediaUrl,
    isWhatsApp,
    apiKey,
    accountId,
  });

  if (!result) return;

  const { buffer, mimeType, fileName } = result;
  const storagePath = `zernio_${conversationId}/${Date.now()}_${fileName}`;

  let uploadData = null;
  let uploadErr = null;

  const uploadRes1 = await supabaseAdmin.storage.from("media").upload(storagePath, buffer, {
    contentType: mimeType,
    upsert: true,
    cacheControl: "31536000, must-revalidate",
  });

  uploadData = uploadRes1.data;
  uploadErr = uploadRes1.error;

  if (uploadErr && uploadErr.message?.includes("Bucket not found")) {
    await supabaseAdmin.storage.createBucket("media", { public: true });
    const uploadRes2 = await supabaseAdmin.storage.from("media").upload(storagePath, buffer, {
      contentType: mimeType,
      upsert: true,
      cacheControl: "31536000, must-revalidate",
    });
    uploadData = uploadRes2.data;
    uploadErr = uploadRes2.error;
  }

  if (uploadErr) {
    console.error("[zernio:storage] Erro ao subir arquivo para o Storage:", uploadErr);
    return;
  }

  if (uploadData) {
    const { data: publicUrlData } = supabaseAdmin.storage
      .from("media")
      .getPublicUrl(uploadData.path);

    await supabaseAdmin
      .from("messages")
      .update({ media_url: publicUrlData.publicUrl })
      .eq("id", messageId);
  }
}

/**
 * Abre o atendimento (sessão) da conversa, como no webhook do WhatsApp: reaproveita a sessão
 * aberta ou cria uma nova com os eventos "started" e, se a IA atende, "assigned".
 */
async function abrirSessao(
  conversationId: string,
  contactId: string,
  instanceId: string,
  aiActive: boolean,
  agentId: string | null,
): Promise<string | null> {
  const { data: existing } = await supabaseAdmin
    .from("conversation_sessions")
    .select("id")
    .eq("conversation_id", conversationId)
    .is("resolved_at", null)
    .maybeSingle();
  if (existing) return existing.id;

  const { data: created, error } = await supabaseAdmin
    .from("conversation_sessions")
    .insert({
      conversation_id: conversationId,
      contact_id: contactId,
      whatsapp_instance_id: instanceId,
      started_at: new Date().toISOString(),
    })
    .select("id")
    .single();

  if (error) {
    // Duas mensagens juntas: a outra entrega já abriu a sessão
    if (error.code === "23505") {
      const { data: concurrent } = await supabaseAdmin
        .from("conversation_sessions")
        .select("id")
        .eq("conversation_id", conversationId)
        .is("resolved_at", null)
        .maybeSingle();
      return concurrent?.id ?? null;
    }
    console.error("[zernio:webhook] Erro ao abrir sessão:", error);
    return null;
  }

  const events: any[] = [{ session_id: created.id, event_type: "started" }];
  if (aiActive && agentId) {
    const { data: agent } = await supabaseAdmin
      .from("ai_agents")
      .select("name")
      .eq("id", agentId)
      .maybeSingle();
    events.push({
      session_id: created.id,
      event_type: "assigned",
      metadata: { by_ai: true, ai_agent_id: agentId, ai_agent_name: agent?.name || "IA" },
    });
  }
  await supabaseAdmin.from("session_events").insert(events);
  return created.id;
}
