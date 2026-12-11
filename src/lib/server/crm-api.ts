/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { hashMcpToken } from "@/lib/mcp/auth";
import { getPhoneVariants } from "@/lib/utils";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-api-key, x-company-id",
  "Access-Control-Max-Age": "86400",
};

function jsonResponse(data: any, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...CORS_HEADERS,
    },
  });
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

function normalizeBrazilPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}`;
  }
  return digits;
}

function buildPhoneLookupVariants(raw: string): string[] {
  const normalized = normalizeBrazilPhone(raw);
  if (!normalized) return [];
  const base = [normalized, ...getPhoneVariants(normalized)].filter(Boolean);
  const withoutDdi = base
    .filter((v) => v.startsWith("55") && v.length >= 12)
    .map((v) => v.slice(2));
  return Array.from(new Set([...base, ...withoutDdi]));
}

/**
 * Busca a conversa mais recente do contato para vincular automaticamente ao card.
 * Prioridade: WhatsApp na mesma unidade → WhatsApp mais recente → qualquer canal mais recente.
 */
async function resolveLatestConversationId({
  contactId,
  unitId,
}: {
  contactId: string;
  unitId: string | null;
}): Promise<string | null> {
  const { data: convs } = await supabaseAdmin
    .from("conversations")
    .select("id, channel, unit_id, last_message_at")
    .eq("contact_id", contactId)
    .order("last_message_at", { ascending: false })
    .limit(10);

  if (!convs || convs.length === 0) return null;

  if (unitId) {
    const waSameUnit = convs.find((c) => c.channel === "whatsapp" && c.unit_id === unitId);
    if (waSameUnit) return waSameUnit.id;
  }

  const anyWa = convs.find((c) => c.channel === "whatsapp");
  if (anyWa) return anyWa.id;

  return convs[0].id;
}

type CrmAuthContext = {
  companyId: string;
  unitId: string | null;
  keyName: string;
};

/**
 * Autentica requisições B2B para /api/crm/*.
 * Aceita `Authorization: Bearer <API_KEY>` ou `x-api-key: <API_KEY>`.
 * Usa a mesma chave gerada em Configurações → API / MCP (`mcp_api_keys`).
 */
async function authenticateCrmRequest(request: Request): Promise<CrmAuthContext | null> {
  const authHeader = request.headers.get("Authorization") || "";
  const apiKeyHeader = request.headers.get("x-api-key") || "";

  let token = "";
  if (authHeader.startsWith("Bearer ")) {
    token = authHeader.slice(7).trim();
  } else if (apiKeyHeader) {
    token = apiKeyHeader.trim();
  }

  if (!token) return null;

  // 1. Service Role Key interna (exige x-company-id ou ?company_id=)
  const serviceRoleKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SERVICE_ROLE_KEY ||
    process.env.SERVICE_ROLE;
  if (serviceRoleKey && token === serviceRoleKey) {
    const url = new URL(request.url);
    const companyId = request.headers.get("x-company-id") || url.searchParams.get("company_id");
    if (companyId) {
      return { companyId, unitId: null, keyName: "service_role" };
    }
  }

  // 2. Chave de API estática cadastrada em mcp_api_keys (SHA-256 em key_hash)
  const keyHash = hashMcpToken(token);
  const { data: keyRecord, error } = await (supabaseAdmin as any)
    .from("mcp_api_keys")
    .select("id, company_id, unit_id, name, is_active")
    .eq("key_hash", keyHash)
    .eq("is_active", true)
    .maybeSingle();

  if (error || !keyRecord?.company_id) return null;

  // Atualiza last_used_at sem travar a resposta
  (supabaseAdmin as any)
    .from("mcp_api_keys")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", keyRecord.id)
    .then(() => {})
    .catch(() => {});

  return {
    companyId: keyRecord.company_id,
    unitId: keyRecord.unit_id || null,
    keyName: keyRecord.name || "api_key",
  };
}

/**
 * Resolve o funil e a etapa dentro da empresa, aceitando IDs ou nomes.
 */
async function resolvePipelineAndStage({
  companyId,
  pipelineId,
  pipelineName,
  stageId,
  stageName,
}: {
  companyId: string;
  pipelineId?: string | null;
  pipelineName?: string | null;
  stageId?: string | null;
  stageName?: string | null;
}): Promise<{
  pipeline: { id: string; name: string };
  stage: { id: string; name: string; order: number; pipeline_id: string };
}> {
  const { data: pipelines, error: pipeErr } = await supabaseAdmin
    .from("pipelines")
    .select("id, name")
    .eq("company_id", companyId)
    .order("created_at", { ascending: true });

  if (pipeErr) throw new Error(`Erro ao consultar funis: ${pipeErr.message}`);
  if (!pipelines || pipelines.length === 0) {
    throw new Error("Nenhum funil cadastrado nesta empresa.");
  }

  const pipelineIds = pipelines.map((p) => p.id);
  const { data: allStages, error: stageErr } = await supabaseAdmin
    .from("pipeline_stages")
    .select("id, name, order, pipeline_id")
    .in("pipeline_id", pipelineIds)
    .order("order", { ascending: true });

  if (stageErr) throw new Error(`Erro ao consultar etapas: ${stageErr.message}`);
  const stages = (allStages || []) as Array<{
    id: string;
    name: string;
    order: number;
    pipeline_id: string;
  }>;

  // Se stage_id foi informado diretamente sem pipeline_id/pipeline_name, resolve ambos por ele
  if (stageId && !pipelineId && !pipelineName) {
    const foundStage = stages.find((s) => s.id === stageId);
    if (!foundStage) {
      throw new Error(`Etapa "${stageId}" não encontrada nesta empresa.`);
    }
    const foundPipeline = pipelines.find((p) => p.id === foundStage.pipeline_id);
    if (!foundPipeline) {
      throw new Error(`Funil da etapa "${stageId}" não encontrado.`);
    }
    return { pipeline: foundPipeline, stage: foundStage };
  }

  // Resolver funil
  let targetPipeline = pipelineId
    ? pipelines.find((p) => p.id === pipelineId)
    : pipelineName
      ? pipelines.find((p) => normalizeText(p.name) === normalizeText(pipelineName)) ||
        pipelines.find((p) => normalizeText(p.name).includes(normalizeText(pipelineName)))
      : pipelines[0];

  if (!targetPipeline) {
    throw new Error(
      `Funil "${pipelineId || pipelineName}" não encontrado. Use GET /api/crm/pipelines para listar os funis disponíveis.`,
    );
  }

  const pipelineStages = stages.filter((s) => s.pipeline_id === targetPipeline!.id);
  if (pipelineStages.length === 0) {
    throw new Error(`O funil "${targetPipeline.name}" não possui etapas cadastradas.`);
  }

  // Resolver etapa dentro do funil
  let targetStage = stageId
    ? pipelineStages.find((s) => s.id === stageId)
    : stageName
      ? pipelineStages.find((s) => normalizeText(s.name) === normalizeText(stageName)) ||
        pipelineStages.find((s) => normalizeText(s.name).includes(normalizeText(stageName)))
      : pipelineStages[0];

  if (!targetStage) {
    throw new Error(
      `Etapa "${stageId || stageName}" não encontrada no funil "${targetPipeline.name}". Etapas disponíveis: ${pipelineStages.map((s) => `${s.name} (${s.id})`).join(", ")}.`,
    );
  }

  return { pipeline: targetPipeline, stage: targetStage };
}

/**
 * Resolve unidade por ID ou nome dentro da empresa.
 */
async function resolveUnitId({
  companyId,
  unitId,
  unitName,
  fallbackUnitId,
}: {
  companyId: string;
  unitId?: string | null;
  unitName?: string | null;
  fallbackUnitId?: string | null;
}): Promise<string | null> {
  if (unitId) {
    const { data } = await supabaseAdmin
      .from("units")
      .select("id")
      .eq("company_id", companyId)
      .eq("id", unitId)
      .maybeSingle();
    if (data?.id) return data.id;
  }

  if (unitName) {
    const { data: units } = await supabaseAdmin
      .from("units")
      .select("id, name")
      .eq("company_id", companyId)
      .eq("active", true);
    const norm = normalizeText(unitName);
    const matched =
      (units || []).find((u) => normalizeText(u.name) === norm) ||
      (units || []).find((u) => normalizeText(u.name).includes(norm));
    if (matched?.id) return matched.id;
  }

  return fallbackUnitId || null;
}

/**
 * Busca contato existente por ID ou telefone (com variantes de 9º dígito) ou cria um novo.
 */
async function resolveOrCreateContact({
  companyId,
  unitId,
  contactId,
  name,
  phone,
  email,
  source,
  sourceDetails,
  tags,
}: {
  companyId: string;
  unitId: string | null;
  contactId?: string | null;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  source?: string | null;
  sourceDetails?: string | null;
  tags?: string[] | null;
}): Promise<{ id: string; name: string; phone: string; unit_id: string | null }> {
  if (contactId) {
    const { data: existing } = await supabaseAdmin
      .from("contacts")
      .select("id, name, phone, unit_id, tags")
      .eq("company_id", companyId)
      .eq("id", contactId)
      .maybeSingle();
    if (!existing) {
      throw new Error(`Contato "${contactId}" não encontrado nesta empresa.`);
    }
    return existing;
  }

  const normalizedPhone = phone ? normalizeBrazilPhone(phone) : "";
  if (!normalizedPhone) {
    throw new Error(
      "Informe `contact_id` ou o telefone do contato (`phone` ou `contact.phone`) para criar o card.",
    );
  }

  const variants = buildPhoneLookupVariants(normalizedPhone);

  const { data: foundContacts } = await supabaseAdmin
    .from("contacts")
    .select("id, name, phone, unit_id, tags, merged_into_id")
    .eq("company_id", companyId)
    .in("phone", variants)
    .order("created_at", { ascending: true });

  const existingContact =
    (foundContacts || []).find((c: any) => !c.merged_into_id) || foundContacts?.[0];

  if (existingContact) {
    const updates: Record<string, any> = {};
    if (name && name.trim() && (!existingContact.name || /^\d+$/.test(existingContact.name))) {
      updates.name = name.trim();
    }
    if (email && email.trim()) {
      updates.email = email.trim();
    }
    if (unitId && !existingContact.unit_id) {
      updates.unit_id = unitId;
    }
    if (Array.isArray(tags) && tags.length > 0) {
      const mergedTags = Array.from(
        new Set([...(existingContact.tags || []), ...tags.map((t) => String(t).trim()).filter(Boolean)]),
      );
      updates.tags = mergedTags;
    }

    if (Object.keys(updates).length > 0) {
      await supabaseAdmin.from("contacts").update(updates).eq("id", existingContact.id);
    }

    return {
      id: existingContact.id,
      name: updates.name || existingContact.name,
      phone: existingContact.phone,
      unit_id: updates.unit_id || existingContact.unit_id,
    };
  }

  const cleanTags = Array.isArray(tags)
    ? Array.from(new Set(tags.map((t) => String(t).trim()).filter(Boolean)))
    : [];

  const { data: created, error: createErr } = await supabaseAdmin
    .from("contacts")
    .insert({
      company_id: companyId,
      unit_id: unitId,
      name: (name && name.trim()) || normalizedPhone,
      phone: normalizedPhone,
      email: email?.trim() || null,
      source: source?.trim() || "API Externa",
      source_details: sourceDetails?.trim() || null,
      tags: cleanTags,
    } as any)
    .select("id, name, phone, unit_id")
    .single();

  if (createErr || !created) {
    throw new Error(`Erro ao criar contato: ${createErr?.message || "desconhecido"}`);
  }

  return created;
}

/**
 * GET /api/crm/pipelines — lista funis e etapas da empresa
 */
async function handleListPipelines(companyId: string): Promise<Response> {
  const { data: pipelines, error } = await supabaseAdmin
    .from("pipelines")
    .select("id, name, created_at, stages:pipeline_stages(id, name, order, color, unit_id)")
    .eq("company_id", companyId)
    .order("created_at", { ascending: true });

  if (error) {
    return jsonResponse({ error: "Database error", message: error.message }, 500);
  }

  const formatted = (pipelines || []).map((p: any) => ({
    id: p.id,
    name: p.name,
    stages: [...(p.stages || [])].sort((a: any, b: any) => (a.order ?? 0) - (b.order ?? 0)),
  }));

  return jsonResponse({
    success: true,
    total: formatted.length,
    pipelines: formatted,
  });
}

/**
 * GET /api/crm/opportunities — lista/filtra cards do CRM
 */
async function handleListOpportunities(companyId: string, url: URL): Promise<Response> {
  const pipelineId = url.searchParams.get("pipeline_id");
  const stageId = url.searchParams.get("stage_id");
  const status = url.searchParams.get("status");
  const contactId = url.searchParams.get("contact_id");
  const phone = url.searchParams.get("phone");
  const unitId = url.searchParams.get("unit_id");
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 50), 1), 200);

  let stageIdsFilter: string[] | null = null;
  if (pipelineId && !stageId) {
    const { data: stgs } = await supabaseAdmin
      .from("pipeline_stages")
      .select("id")
      .eq("pipeline_id", pipelineId);
    stageIdsFilter = (stgs || []).map((s) => s.id);
    if (stageIdsFilter.length === 0) {
      return jsonResponse({ success: true, total: 0, opportunities: [] });
    }
  }

  let contactIdsFilter: string[] | null = null;
  if (phone && !contactId) {
    const variants = buildPhoneLookupVariants(phone);
    if (variants.length === 0) {
      return jsonResponse({ success: true, total: 0, opportunities: [] });
    }
    const { data: cts } = await supabaseAdmin
      .from("contacts")
      .select("id")
      .eq("company_id", companyId)
      .in("phone", variants);
    contactIdsFilter = (cts || []).map((c) => c.id);
    if (contactIdsFilter.length === 0) {
      return jsonResponse({ success: true, total: 0, opportunities: [] });
    }
  }

  let query = (supabaseAdmin as any)
    .from("opportunities")
    .select(
      "id, title, value, status, notes, stage_id, unit_id, contact_id, owner_id, expected_close_date, stage_entered_at, created_at, contact:contacts(id, name, phone, email), stage:pipeline_stages(id, name, order, pipeline_id)",
    )
    .eq("company_id", companyId)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (stageId) query = query.eq("stage_id", stageId);
  else if (stageIdsFilter) query = query.in("stage_id", stageIdsFilter);
  if (status) query = query.eq("status", status);
  if (contactId) query = query.eq("contact_id", contactId);
  else if (contactIdsFilter) query = query.in("contact_id", contactIdsFilter);
  if (unitId) query = query.eq("unit_id", unitId);

  const { data, error } = await query;
  if (error) {
    return jsonResponse({ error: "Database error", message: error.message }, 500);
  }

  return jsonResponse({
    success: true,
    total: data?.length || 0,
    opportunities: data || [],
  });
}

async function resolveOwnerId({
  companyId,
  ownerId,
  ownerBelleCode,
  ownerName,
}: {
  companyId: string;
  ownerId?: string | null;
  ownerBelleCode?: string | null;
  ownerName?: string | null;
}): Promise<{ id: string | null; name: string | null }> {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (typeof ownerId === "string" && uuidRegex.test(ownerId.trim())) {
    const { data } = await supabaseAdmin
      .from("profiles")
      .select("id, name")
      .eq("company_id", companyId)
      .eq("id", ownerId.trim())
      .maybeSingle();
    if (data?.id) return { id: data.id, name: data.name || null };
  }

  const cleanCode = String(ownerBelleCode || "").trim().toLowerCase();
  if (cleanCode) {
    const { data: byCode } = await (supabaseAdmin as any)
      .from("profiles")
      .select("id, name, belle_user_code")
      .eq("company_id", companyId)
      .not("belle_user_code", "is", null);

    const matched = (byCode || []).find(
      (p: any) => String(p.belle_user_code || "").trim().toLowerCase() === cleanCode,
    );
    if (matched?.id) return { id: matched.id, name: matched.name || null };
  }

  const cleanName = String(ownerName || "").trim();
  if (cleanName.length >= 3) {
    const { data: byName } = await supabaseAdmin
      .from("profiles")
      .select("id, name")
      .eq("company_id", companyId)
      .ilike("name", cleanName)
      .limit(1)
      .maybeSingle();
    if (byName?.id) return { id: byName.id, name: byName.name || null };
  }

  return { id: null, name: cleanName || null };
}

/**
 * POST /api/crm/opportunities (alias /api/crm/cards) — cria um card no funil/etapa
 */
async function handleCreateOpportunity(
  auth: CrmAuthContext,
  request: Request,
): Promise<Response> {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return jsonResponse({ error: "Bad Request", message: "Corpo JSON inválido." }, 400);
  }

  try {
    // 1. Resolver funil e etapa
    const { pipeline, stage } = await resolvePipelineAndStage({
      companyId: auth.companyId,
      pipelineId: body.pipeline_id,
      pipelineName: body.pipeline_name,
      stageId: body.stage_id,
      stageName: body.stage_name,
    });

    // 2. Resolver unidade
    const resolvedUnitId = await resolveUnitId({
      companyId: auth.companyId,
      unitId: body.unit_id,
      unitName: body.unit_name,
      fallbackUnitId: auth.unitId,
    });

    // 3. Resolver ou criar contato
    const contactPayload = body.contact && typeof body.contact === "object" ? body.contact : {};
    const contact = await resolveOrCreateContact({
      companyId: auth.companyId,
      unitId: resolvedUnitId,
      contactId: body.contact_id || contactPayload.id,
      name: contactPayload.name || body.contact_name || body.name,
      phone: contactPayload.phone || body.phone,
      email: contactPayload.email || body.email,
      source: contactPayload.source || body.source,
      sourceDetails: contactPayload.source_details || body.source_details,
      tags: contactPayload.tags || body.tags,
    });

    const finalUnitId = resolvedUnitId || contact.unit_id || null;
    const resolvedOwner = await resolveOwnerId({
      companyId: auth.companyId,
      ownerId: body.owner_id,
      ownerBelleCode: body.owner_belle_code || body.applicator_belle_code,
      ownerName: body.owner_name || body.applicator_name,
    });
    const resolvedConversationId =
      body.conversation_id ||
      (await resolveLatestConversationId({
        contactId: contact.id,
        unitId: finalUnitId,
      }));
    const numericValue =
      body.value !== undefined && body.value !== null && !Number.isNaN(Number(body.value))
        ? Number(body.value)
        : 0;
    const cardTitle = String(body.title || contact.name || contact.phone).trim();

    // 4. Deduplicação opcional (evita criar card duplicado aberto no mesmo funil)
    if (body.avoid_duplicate === true || body.update_if_duplicate === true) {
      const { data: pipelineStages } = await supabaseAdmin
        .from("pipeline_stages")
        .select("id")
        .eq("pipeline_id", pipeline.id);
      const stageIds = (pipelineStages || []).map((s) => s.id);

      if (stageIds.length > 0) {
        const { data: existingOpp } = await (supabaseAdmin as any)
          .from("opportunities")
          .select(
            "id, title, value, status, stage_id, notes, unit_id, contact_id, conversation_id, created_at",
          )
          .eq("company_id", auth.companyId)
          .eq("contact_id", contact.id)
          .eq("status", "open")
          .in("stage_id", stageIds)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (existingOpp) {
          if (body.update_if_duplicate === true) {
            const updates: Record<string, any> = {
              stage_id: stage.id,
              stage_entered_at: new Date().toISOString(),
            };
            if (body.title) updates.title = cardTitle;
            if (body.value !== undefined) updates.value = numericValue;
            if (body.notes !== undefined) updates.notes = body.notes;
            if (finalUnitId) updates.unit_id = finalUnitId;
            if (resolvedOwner.id) updates.owner_id = resolvedOwner.id;
            if (resolvedConversationId && !existingOpp.conversation_id) {
              updates.conversation_id = resolvedConversationId;
            }

            const { data: updatedOpp, error: updErr } = await (supabaseAdmin as any)
              .from("opportunities")
              .update(updates)
              .eq("id", existingOpp.id)
              .select("*")
              .single();

            if (updErr) throw new Error(`Erro ao atualizar card existente: ${updErr.message}`);

            await (supabaseAdmin as any)
              .from("opportunity_history")
              .insert({
                opportunity_id: updatedOpp.id,
                action_type: "updated",
                description: `Card atualizado via API externa (${auth.keyName}) no funil "${pipeline.name}", etapa "${stage.name}".`,
              })
              .then(() => {})
              .catch(() => {});

            return jsonResponse({
              success: true,
              created: false,
              updated: true,
              opportunity: updatedOpp,
              contact,
              pipeline,
              stage,
            });
          }

          return jsonResponse({
            success: true,
            created: false,
            duplicate: true,
            opportunity: existingOpp,
            contact,
            pipeline,
            stage,
          });
        }
      }
    }

    // 5. Criar oportunidade/card
    const nowIso = new Date().toISOString();
    const { data: opportunity, error: insertErr } = await (supabaseAdmin as any)
      .from("opportunities")
      .insert({
        company_id: auth.companyId,
        contact_id: contact.id,
        stage_id: stage.id,
        unit_id: finalUnitId,
        title: cardTitle,
        value: numericValue,
        status: "open",
        notes: body.notes ? String(body.notes) : null,
        owner_id: resolvedOwner.id,
        expected_close_date: body.expected_close_date || null,
        conversation_id: resolvedConversationId,
        stage_entered_at: nowIso,
      })
      .select("*")
      .single();

    if (insertErr || !opportunity) {
      throw new Error(`Erro ao criar card no CRM: ${insertErr?.message || "desconhecido"}`);
    }

    // 6. Registrar histórico
    await (supabaseAdmin as any)
      .from("opportunity_history")
      .insert({
        opportunity_id: opportunity.id,
        action_type: "created",
        description: `Card criado via API externa (${auth.keyName}) no funil "${pipeline.name}", etapa "${stage.name}"${resolvedOwner.name ? ` • Responsável: ${resolvedOwner.name}` : ""}.`,
      })
      .then(() => {})
      .catch(() => {});

    return jsonResponse(
      {
        success: true,
        created: true,
        opportunity,
        contact,
        pipeline,
        stage,
      },
      201,
    );
  } catch (err: any) {
    return jsonResponse(
      { error: "ValidationError", message: err?.message || "Erro ao criar card no CRM." },
      400,
    );
  }
}

/**
 * PATCH /api/crm/opportunities/:id (alias /api/crm/cards/:id) — move etapa ou atualiza card
 */
async function handleUpdateOpportunity(
  auth: CrmAuthContext,
  opportunityId: string,
  request: Request,
): Promise<Response> {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return jsonResponse({ error: "Bad Request", message: "Corpo JSON inválido." }, 400);
  }

  const { data: existing, error: fetchErr } = await (supabaseAdmin as any)
    .from("opportunities")
    .select("id, company_id, stage_id, status, title, value, notes, unit_id")
    .eq("id", opportunityId)
    .eq("company_id", auth.companyId)
    .maybeSingle();

  if (fetchErr || !existing) {
    return jsonResponse({ error: "Not Found", message: "Card não encontrado nesta empresa." }, 404);
  }

  try {
    const updates: Record<string, any> = {};
    let movedStageLabel: string | null = null;

    if (body.stage_id || body.stage_name || body.pipeline_id || body.pipeline_name) {
      let pipelineId = body.pipeline_id;
      if (!pipelineId && !body.pipeline_name && !body.stage_id && existing.stage_id) {
        const { data: curStage } = await supabaseAdmin
          .from("pipeline_stages")
          .select("pipeline_id")
          .eq("id", existing.stage_id)
          .maybeSingle();
        pipelineId = curStage?.pipeline_id;
      }

      const { pipeline, stage } = await resolvePipelineAndStage({
        companyId: auth.companyId,
        pipelineId,
        pipelineName: body.pipeline_name,
        stageId: body.stage_id,
        stageName: body.stage_name,
      });

      if (stage.id !== existing.stage_id) {
        updates.stage_id = stage.id;
        updates.stage_entered_at = new Date().toISOString();
        movedStageLabel = `${pipeline.name} → ${stage.name}`;
      }
    }

    if (body.title !== undefined) updates.title = String(body.title).trim();
    if (body.value !== undefined && !Number.isNaN(Number(body.value))) {
      updates.value = Number(body.value);
    }
    if (body.notes !== undefined) updates.notes = body.notes ? String(body.notes) : null;
    if (body.owner_id !== undefined) updates.owner_id = body.owner_id || null;
    if (body.expected_close_date !== undefined) {
      updates.expected_close_date = body.expected_close_date || null;
    }
    if (body.status && ["open", "won", "lost"].includes(String(body.status))) {
      updates.status = String(body.status);
    }
    if (body.unit_id || body.unit_name) {
      const resolvedUnitId = await resolveUnitId({
        companyId: auth.companyId,
        unitId: body.unit_id,
        unitName: body.unit_name,
        fallbackUnitId: existing.unit_id,
      });
      if (resolvedUnitId) updates.unit_id = resolvedUnitId;
    }

    if (Object.keys(updates).length === 0) {
      return jsonResponse({ success: true, opportunity: existing, unchanged: true });
    }

    const { data: updated, error: updErr } = await (supabaseAdmin as any)
      .from("opportunities")
      .update(updates)
      .eq("id", opportunityId)
      .select("*")
      .single();

    if (updErr) {
      return jsonResponse({ error: "Database error", message: updErr.message }, 500);
    }

    if (movedStageLabel) {
      await (supabaseAdmin as any)
        .from("opportunity_history")
        .insert({
          opportunity_id: opportunityId,
          action_type: "stage_change",
          description: `Card movido via API externa (${auth.keyName}) para ${movedStageLabel}.`,
        })
        .then(() => {})
        .catch(() => {});
    }

    return jsonResponse({ success: true, opportunity: updated });
  } catch (err: any) {
    return jsonResponse(
      { error: "ValidationError", message: err?.message || "Erro ao atualizar card." },
      400,
    );
  }
}

/**
 * Roteador principal para /api/crm/*
 */
export async function handleCrmApi(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const auth = await authenticateCrmRequest(request);
  if (!auth) {
    return jsonResponse(
      {
        error: "Unauthorized",
        message:
          "Credencial inválida ou ausente. Envie `Authorization: Bearer <API_KEY>` ou `x-api-key: <API_KEY>` (chave gerada em Configurações → API / MCP).",
      },
      401,
    );
  }

  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/+$/, "");

  // GET /api/crm/pipelines
  if (pathname === "/api/crm/pipelines" && request.method === "GET") {
    return await handleListPipelines(auth.companyId);
  }

  // GET /api/crm/opportunities | /api/crm/cards
  if (
    (pathname === "/api/crm/opportunities" || pathname === "/api/crm/cards") &&
    request.method === "GET"
  ) {
    return await handleListOpportunities(auth.companyId, url);
  }

  // POST /api/crm/opportunities | /api/crm/cards
  if (
    (pathname === "/api/crm/opportunities" || pathname === "/api/crm/cards") &&
    request.method === "POST"
  ) {
    return await handleCreateOpportunity(auth, request);
  }

  // PATCH /api/crm/opportunities/:id | /api/crm/cards/:id
  const patchMatch = pathname.match(/^\/api\/crm\/(?:opportunities|cards)\/([0-9a-f-]{36})$/i);
  if (patchMatch && request.method === "PATCH") {
    return await handleUpdateOpportunity(auth, patchMatch[1], request);
  }

  return jsonResponse(
    {
      error: "Not Found",
      message: "Endpoint não encontrado.",
      available_endpoints: [
        "GET /api/crm/pipelines",
        "GET /api/crm/opportunities",
        "POST /api/crm/opportunities (alias: POST /api/crm/cards)",
        "PATCH /api/crm/opportunities/:id (alias: PATCH /api/crm/cards/:id)",
      ],
    },
    404,
  );
}
