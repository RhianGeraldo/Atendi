/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { hashMcpToken } from "@/lib/mcp/auth";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-api-key, x-company-id",
  "Access-Control-Max-Age": "86400",
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function jsonResponse(data: any, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...CORS_HEADERS,
    },
  });
}

function isUuid(val: unknown): val is string {
  return typeof val === "string" && UUID_REGEX.test(val.trim());
}

type CabinAuthContext = {
  companyId: string;
  unitId: string | null;
  keyName: string;
};

async function authenticateCabinRequest(request: Request): Promise<CabinAuthContext | null> {
  const authHeader = request.headers.get("Authorization") || "";
  const apiKeyHeader = request.headers.get("x-api-key") || "";

  let token = "";
  if (authHeader.startsWith("Bearer ")) {
    token = authHeader.slice(7).trim();
  } else if (apiKeyHeader) {
    token = apiKeyHeader.trim();
  }
  if (!token) return null;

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

  const keyHash = hashMcpToken(token);
  const { data: keyRecord, error } = await (supabaseAdmin as any)
    .from("mcp_api_keys")
    .select("id, company_id, unit_id, name, is_active")
    .eq("key_hash", keyHash)
    .eq("is_active", true)
    .maybeSingle();

  if (error || !keyRecord?.company_id) return null;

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
 * Resolve o perfil do usuário (aplicadora) no Atendi usando `belle_user_code`
 * (ou fallback por nome exato caso o código ainda não esteja cadastrado).
 */
async function resolveApplicatorUser({
  companyId,
  belleCode,
  applicatorName,
}: {
  companyId: string;
  belleCode?: string | null;
  applicatorName?: string | null;
}): Promise<{ id: string; name: string | null } | null> {
  const cleanCode = String(belleCode || "").trim().toLowerCase();
  if (cleanCode) {
    const { data: byCode } = await (supabaseAdmin as any)
      .from("profiles")
      .select("id, name, belle_user_code")
      .eq("company_id", companyId)
      .not("belle_user_code", "is", null);

    const matched = (byCode || []).find(
      (p: any) => String(p.belle_user_code || "").trim().toLowerCase() === cleanCode,
    );
    if (matched?.id) {
      return { id: matched.id, name: matched.name || null };
    }
  }

  const cleanName = String(applicatorName || "").trim().toLowerCase();
  if (cleanName && cleanName.length >= 3) {
    const { data: byName } = await (supabaseAdmin as any)
      .from("profiles")
      .select("id, name")
      .eq("company_id", companyId)
      .ilike("name", cleanName)
      .limit(1)
      .maybeSingle();

    if (byName?.id) {
      return { id: byName.id, name: byName.name || null };
    }
  }

  return null;
}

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
}): Promise<{ id: string | null; name: string | null }> {
  if (isUuid(unitId)) {
    const { data } = await supabaseAdmin
      .from("units")
      .select("id, name")
      .eq("company_id", companyId)
      .eq("id", unitId.trim())
      .maybeSingle();
    if (data?.id) return { id: data.id, name: data.name || unitName || null };
  }

  if (unitName && unitName.trim()) {
    const { data } = await supabaseAdmin
      .from("units")
      .select("id, name")
      .eq("company_id", companyId)
      .ilike("name", `%${unitName.trim()}%`)
      .limit(1)
      .maybeSingle();
    if (data?.id) return { id: data.id, name: data.name || unitName };
  }

  return { id: fallbackUnitId || null, name: unitName || null };
}

async function handleCreateCabinSession(auth: CabinAuthContext, request: Request): Promise<Response> {
  let body: any = null;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Body JSON inválido." }, 400);
  }

  const applicatorName = String(body?.applicator_name || "Aplicadora").trim();
  const applicatorBelleCode = body?.applicator_belle_code
    ? String(body.applicator_belle_code).trim()
    : null;
  const clientName = String(body?.client_name || "Cliente").trim();

  const [resolvedUser, resolvedUnit] = await Promise.all([
    resolveApplicatorUser({
      companyId: auth.companyId,
      belleCode: applicatorBelleCode,
      applicatorName,
    }),
    resolveUnitId({
      companyId: auth.companyId,
      unitId: body?.unit_id,
      unitName: body?.unit_name,
      fallbackUnitId: auth.unitId,
    }),
  ]);

  let validOpportunityId: string | null = null;
  if (isUuid(body?.opportunity_id)) {
    const { data: opp } = await supabaseAdmin
      .from("opportunities")
      .select("id")
      .eq("id", body.opportunity_id.trim())
      .maybeSingle();
    if (opp?.id) validOpportunityId = opp.id;
  }

  let validContactId: string | null = null;
  if (isUuid(body?.contact_id)) {
    const { data: contact } = await supabaseAdmin
      .from("contacts")
      .select("id")
      .eq("id", body.contact_id.trim())
      .maybeSingle();
    if (contact?.id) validContactId = contact.id;
  }

  const rawAppointmentIds = Array.isArray(body?.belle_appointment_ids)
    ? body.belle_appointment_ids.map((x: any) => String(x || "").trim()).filter(Boolean)
    : [];

  const durationSeconds = Math.max(0, Math.round(Number(body?.duration_seconds || 0)));
  const targetMinutes = Math.max(1, Math.round(Number(body?.target_minutes || 15)));
  const launchedOfferValue = Number(body?.launched_offer_value || 0);

  const insertPayload = {
    company_id: auth.companyId,
    unit_id: resolvedUnit.id,
    unit_name: resolvedUnit.name || body?.unit_name || null,
    applicator_user_id: resolvedUser?.id || null,
    applicator_name: resolvedUser?.name || applicatorName,
    applicator_belle_code: applicatorBelleCode,
    client_name: clientName,
    client_phone: body?.client_phone ? String(body.client_phone).trim() : null,
    client_belle_id: body?.client_belle_id ? String(body.client_belle_id).trim() : null,
    belle_appointment_ids: rawAppointmentIds,
    room_name: body?.room_name ? String(body.room_name).trim() : null,
    session_status: ["finalizado", "abandonado", "avaliacao"].includes(body?.session_status)
      ? body.session_status
      : "finalizado",
    started_at: body?.started_at || null,
    finished_at: body?.finished_at || new Date().toISOString(),
    duration_seconds: durationSeconds,
    target_minutes: targetMinutes,
    areas_planned: Array.isArray(body?.areas_planned) ? body.areas_planned : [],
    areas_done: Array.isArray(body?.areas_done) ? body.areas_done : [],
    had_evolution_warning: Boolean(body?.had_evolution_warning),
    cycle_phase: body?.cycle_phase ? String(body.cycle_phase).trim() : null,
    ai_suggested_offer: body?.ai_suggested_offer ?? null,
    coach_timeline: Array.isArray(body?.coach_timeline) ? body.coach_timeline : [],
    transcript: typeof body?.transcript === "string" ? body.transcript.trim() : null,
    audio_drive_url: body?.audio_drive_url ? String(body.audio_drive_url).trim() : null,
    audio_drive_file_id: body?.audio_drive_file_id ? String(body.audio_drive_file_id).trim() : null,
    opportunity_id: validOpportunityId,
    contact_id: validContactId,
    launched_offer_title: body?.launched_offer_title ? String(body.launched_offer_title).trim() : null,
    launched_offer_value: Number.isFinite(launchedOfferValue) ? launchedOfferValue : 0,
    launched_offer_summary: body?.launched_offer_summary ? String(body.launched_offer_summary).trim() : null,
  };

  const { data, error } = await (supabaseAdmin as any)
    .from("cabin_sessions")
    .insert(insertPayload)
    .select("id, applicator_user_id, applicator_name, unit_id, opportunity_id")
    .single();

  if (error) {
    console.error("[Cabin API] Erro ao inserir cabin_session:", error);
    return jsonResponse({ error: error.message || "Erro ao salvar sessão da cabine." }, 500);
  }

  return jsonResponse({ ok: true, session: data, id: data.id }, 201);
}

async function handlePatchCabinSession(
  auth: CabinAuthContext,
  sessionId: string,
  request: Request,
): Promise<Response> {
  if (!isUuid(sessionId)) {
    return jsonResponse({ error: "sessionId inválido." }, 400);
  }

  let body: any = null;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Body JSON inválido." }, 400);
  }

  const updates: Record<string, any> = { updated_at: new Date().toISOString() };
  if (typeof body?.audio_drive_url === "string" && body.audio_drive_url.trim()) {
    updates.audio_drive_url = body.audio_drive_url.trim();
  }
  if (typeof body?.audio_drive_file_id === "string" && body.audio_drive_file_id.trim()) {
    updates.audio_drive_file_id = body.audio_drive_file_id.trim();
  }
  if (typeof body?.transcript === "string" && body.transcript.trim()) {
    updates.transcript = body.transcript.trim();
  }
  if (isUuid(body?.opportunity_id)) {
    updates.opportunity_id = body.opportunity_id.trim();
  }

  const { data, error } = await (supabaseAdmin as any)
    .from("cabin_sessions")
    .update(updates)
    .eq("id", sessionId)
    .eq("company_id", auth.companyId)
    .select("id, audio_drive_url, audio_drive_file_id")
    .maybeSingle();

  if (error) {
    return jsonResponse({ error: error.message }, 500);
  }
  if (!data) {
    return jsonResponse({ error: "Sessão da cabine não encontrada." }, 404);
  }

  return jsonResponse({ ok: true, session: data }, 200);
}

async function handleListCabinSessions(auth: CabinAuthContext, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") || 30)));
  const { data, error } = await (supabaseAdmin as any)
    .from("cabin_sessions")
    .select("id, unit_name, applicator_name, applicator_belle_code, applicator_user_id, client_name, duration_seconds, target_minutes, opportunity_id, launched_offer_title, launched_offer_value, audit_status, audit_score, finished_at")
    .eq("company_id", auth.companyId)
    .order("finished_at", { ascending: false })
    .limit(limit);

  if (error) {
    return jsonResponse({ error: error.message }, 500);
  }
  return jsonResponse({ ok: true, sessions: data || [] }, 200);
}

export async function handleCabinApi(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const auth = await authenticateCabinRequest(request);
  if (!auth) {
    return jsonResponse({ error: "Não autorizado. Informe Authorization: Bearer <API_KEY>." }, 401);
  }

  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/+$/, "");

  if (pathname === "/api/cabin/sessions" && request.method === "POST") {
    return handleCreateCabinSession(auth, request);
  }

  if (pathname === "/api/cabin/sessions" && request.method === "GET") {
    return handleListCabinSessions(auth, request);
  }

  const patchMatch = pathname.match(/^\/api\/cabin\/sessions\/([^/]+)$/);
  if (patchMatch && request.method === "PATCH") {
    return handlePatchCabinSession(auth, patchMatch[1], request);
  }

  return jsonResponse({
    error: "Rota não encontrada.",
    endpoints: [
      "GET /api/cabin/sessions",
      "POST /api/cabin/sessions",
      "PATCH /api/cabin/sessions/:id",
    ],
  }, 404);
}
