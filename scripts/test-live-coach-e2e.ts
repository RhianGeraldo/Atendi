/**
 * Suite Dinâmica de Testes E2E do Live Sales Coach (IA Ao-Vivo)
 *
 * Testa o motor REAL `liveSalesCoachAction` de `src/lib/api/chat.functions.ts`
 * em 5 cenários passo a passo com clientes dinâmicos no linguajar real:
 *   L1: 1ª mensagem de lead sem nome (valida trava Etapa 1, score 10, ação set_name)
 *   L2: Vendedora "tira-pedido" (preço seco + textão + sem CTA -> valida penalização e alertas)
 *   L3: Vendedora guiada passo a passo pelo Coach (4 turnos usando a fala sugerida pelo próprio Coach!)
 *   L4: Lead Quente Fast-Track (quer fechar no Pix + horário -> valida buying_signal, fast_track, fechamento A/B)
 *   L5: Objeção "tá caro / marido" + Sol ontem (valida AIP, regra dos 15 dias de sol e due_date futura)
 *
 * Uso:
 *   bun run scripts/test-live-coach-e2e.ts
 */

import { mock } from "bun:test";
import path from "node:path";

const ROOT_DIR = path.resolve(import.meta.dir, "..");

const { supabaseAdmin } = await import(
  path.join(ROOT_DIR, "src/integrations/supabase/client.server.ts")
);

const COMPANY_ID = process.env.E2E_COMPANY_ID || "5f3be36e-5805-4b35-a6da-54235a66e57e";
const GENERAL_INSTANCE_ID =
  process.env.E2E_GENERAL_INSTANCE_ID || "e60acb75-40d7-42b8-8d89-ef78277c036d";

// Busca um usuário real da empresa (preferencialmente uma consultora com nome real) para contexto autenticado
const { data: sellerProfile } = await supabaseAdmin
  .from("profiles")
  .select("id, name, role")
  .eq("company_id", COMPANY_ID)
  .in("role", ["admin_company", "manager", "agent"])
  .order("created_at", { ascending: true })
  .limit(1)
  .single();

if (!sellerProfile) {
  throw new Error("Nenhum perfil de usuário encontrado para a empresa.");
}

// Mock leve do createServerFn do TanStack Start para invocar liveSalesCoachAction diretamente no Bun
mock.module("@tanstack/react-start", () => ({
  createServerFn: () => {
    const chain: any = {
      middleware: () => chain,
      validator: () => chain,
      inputValidator: () => chain,
      handler: (fn: any) => async (input: { data: any }) =>
        fn({
          data: input?.data,
          context: { userId: sellerProfile.id, supabase: supabaseAdmin },
        }),
    };
    return chain;
  },
  createMiddleware: () => ({
    server: (fn: any) => fn,
  }),
}));

const { liveSalesCoachAction } = await import(
  path.join(ROOT_DIR, "src/lib/api/chat.functions.ts")
);

// Carrega chave LLM da empresa para o Simulador Dinâmico de Cliente (usado no L3)
const { data: compRow } = await supabaseAdmin
  .from("companies")
  .select("ai_settings")
  .eq("id", COMPANY_ID)
  .single();
const compAi = (compRow?.ai_settings as any) || {};
const simApiKey =
  compAi.keys?.openrouter ||
  compAi.keys?.openai ||
  process.env.OPENROUTER_API_KEY ||
  process.env.OPENAI_API_KEY;
const simBaseUrl = compAi.keys?.openrouter
  ? "https://openrouter.ai/api/v1/chat/completions"
  : "https://api.openai.com/v1/chat/completions";
const simModel = compAi.keys?.openrouter ? "openai/gpt-4o-mini" : "gpt-4o-mini";

async function generateCustomerReply(
  personaPrompt: string,
  history: Array<{ role: "user" | "assistant"; content: string }>,
): Promise<string> {
  const res = await fetch(simBaseUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${simApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: simModel,
      temperature: 0.85,
      max_tokens: 80,
      messages: [
        {
          role: "system",
          content: `Você é uma cliente real brasileira no WhatsApp falando com uma consultora da Estética & Laser.
Perfil: ${personaPrompt}
Regras: escreva bem informal e curto (4 a 18 palavras), com abreviações reais ("vc", "qto", "ta", "pq", "blz"). Responda APENAS com o texto da cliente.`,
        },
        ...history,
      ],
    }),
  });
  const json = await res.json();
  return String(json.choices?.[0]?.message?.content || "blz, e qual valor?")
    .replace(/^["']|["']$/g, "")
    .trim();
}

const createdContactIds: string[] = [];
const createdConvIds: string[] = [];

async function createTestConv(params: {
  phone: string;
  contactName: string;
  unitId?: string | null;
  source?: string | null;
}) {
  const { data: contact, error: ctErr } = await supabaseAdmin
    .from("contacts")
    .insert({
      company_id: COMPANY_ID,
      name: params.contactName,
      phone: params.phone,
      source: params.source ?? null,
      unit_id: params.unitId ?? null,
    })
    .select("id")
    .single();
  if (ctErr || !contact) throw new Error(`Erro contato: ${ctErr?.message}`);
  createdContactIds.push(contact.id);

  const { data: conv, error: convErr } = await supabaseAdmin
    .from("conversations")
    .insert({
      company_id: COMPANY_ID,
      contact_id: contact.id,
      channel: "whatsapp",
      whatsapp_instance_id: GENERAL_INSTANCE_ID,
      unit_id: params.unitId ?? null,
      status: "active",
      ai_active: false,
      last_message_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (convErr || !conv) throw new Error(`Erro conversa: ${convErr?.message}`);
  createdConvIds.push(conv.id);

  return { contactId: contact.id, convId: conv.id };
}

async function addMsg(convId: string, senderType: "contact" | "agent", content: string) {
  await supabaseAdmin.from("messages").insert({
    conversation_id: convId,
    sender_type: senderType,
    content,
    media_type: "text",
    is_internal: false,
  });
}

function printCoachSummary(label: string, res: any) {
  const d = res.data;
  console.log(`  [${label}] score=${d.score}/10 | breakdown=${JSON.stringify(d.score_breakdown)} | step=${d.current_step_id} | buying=${d.buying_signal?.detected} | fastTrack=${d.fast_track_active} | tokens=${d.token_usage?.prompt_tokens || 0}in/${d.token_usage?.completion_tokens || 0}out`);
  console.log(`    Objetivo: ${d.tactical_suggestion?.objective}`);
  console.log(`    Técnica:  ${d.tactical_suggestion?.strategy}`);
  console.log(`    Fala:     "${d.tactical_suggestion?.suggested_speech}"`);
  if (d.live_corrections?.length > 0) {
    console.log(`    Alertas:  ${d.live_corrections.map((c: any) => `[${c.severity}] ${c.message}`).join(" | ")}`);
  }
  if (d.system_actions?.length > 0) {
    console.log(`    Ações:    ${d.system_actions.map((a: any) => `${a.type}(${a.label}${a.payload?.due_date ? `, due=${a.payload.due_date}` : ""})`).join(" | ")}`);
  }
}

interface TestResult {
  id: string;
  passed: string[];
  failed: string[];
  promptTokens: number;
}

const results: TestResult[] = [];

// Busca UUID da unidade Aracruz para cenários que já têm unidade
const { data: aracruzUnit } = await supabaseAdmin
  .from("units")
  .select("id")
  .eq("company_id", COMPANY_ID)
  .ilike("name", "%Aracruz%")
  .limit(1)
  .maybeSingle();

try {
  // Limpeza preventiva caso uma execução anterior tenha sido interrompida com Ctrl+C
  await supabaseAdmin
    .from("contacts")
    .delete()
    .eq("company_id", COMPANY_ID)
    .like("phone", "552799970%");

  // =========================================================================
  // L1: 1ª Mensagem do Lead sem nome real (antes da vendedora responder)
  // =========================================================================
  console.log(`\n=== [L1] 1ª Mensagem sem nome (Trava Etapa 1 + Score 10 + Ação set_name) ===`);
  {
    const { convId } = await createTestConv({
      phone: "5527999700001",
      contactName: "✨",
      source: null,
    });
    await addMsg(convId, "contact", "oi boa tarde qto ta a depilaçao na virilha?");

    const res: any = await liveSalesCoachAction({ data: { conversationId: convId, forceRefresh: true } });
    printCoachSummary("L1", res);
    const d = res.data;
    const passed: string[] = [];
    const failed: string[] = [];

    if (d.awaiting_first_reply === true && d.score === 10) passed.push("Trava início (score 10, awaiting_first_reply)");
    else failed.push(`Trava início falhou (score=${d.score}, awaiting=${d.awaiting_first_reply})`);

    if (d.funnel_steps?.[0]?.status === "in_progress") passed.push("Etapa 1 in_progress");
    else failed.push(`Etapa 1 deveria ser in_progress, veio ${d.funnel_steps?.[0]?.status}`);

    if (d.system_actions?.some((a: any) => a.type === "set_name")) passed.push("Pediu ação set_name");
    else failed.push("Faltou ação set_name para contato sem nome");

    const speech = (d.tactical_suggestion?.suggested_speech || "").toLowerCase();
    if (/nome|chamar/.test(speech) && !speech.includes("✨"))
      passed.push("Fala pergunta o nome sem usar emoji");
    else failed.push("Fala não perguntou nome ou usou emoji");

    if (!/comando direto|ex:/i.test(d.tactical_suggestion?.objective || ""))
      passed.push("Sem placeholder copiado");
    else failed.push("Copiou placeholder no objective!");

    results.push({ id: "L1_INICIO_SEM_NOME", passed, failed, promptTokens: d.token_usage?.prompt_tokens || 0 });
  }

  // =========================================================================
  // L2: Vendedora Tira-Pedido (Preço seco + Textão técnico + Sem CTA)
  // =========================================================================
  console.log(`\n=== [L2] Vendedora Ruim (Preço seco + Textão técnico + Sem CTA -> Rigor na Nota) ===`);
  {
    const { convId } = await createTestConv({
      phone: "5527999700002",
      contactName: "Amanda",
      unitId: aracruzUnit?.id || null,
      source: "Instagram",
    });
    await addMsg(convId, "contact", "oi vi o anuncio da virilha, qto custa?");
    await addMsg(convId, "agent", "Oi, virilha é 658,80 à vista ou 12x 54,90.");
    await addMsg(convId, "contact", "mas como funciona isso?");
    await addMsg(
      convId,
      "agent",
      "A depilação a laser é um procedimento que utiliza feixe de luz para atingir a melanina presente no folículo piloso reduzindo progressivamente os pelos ao longo das sessões. Qualquer dúvida estou à disposição.",
    );

    const res: any = await liveSalesCoachAction({ data: { conversationId: convId, forceRefresh: true } });
    printCoachSummary("L2", res);
    const d = res.data;
    const passed: string[] = [];
    const failed: string[] = [];

    if (d.score <= 6.5) passed.push(`Penalizou corretamente (nota ${d.score})`);
    else failed.push(`Nota inflada demais para atendimento ruim (${d.score})`);

    const bd = d.score_breakdown || {};
    const validScale = [bd.empatia, bd.investigacao, bd.playbook, bd.conducao].every(
      (n) => typeof n === "number" && n >= 0 && n <= 10,
    );
    const avgBd = ((bd.empatia || 0) + (bd.investigacao || 0) + (bd.playbook || 0) + (bd.conducao || 0)) / 4;
    if (validScale && Math.abs(avgBd - d.score) <= 2.5)
      passed.push("score_breakdown coerente na escala 0-10");
    else failed.push(`score_breakdown inconsistente (${JSON.stringify(bd)} vs score ${d.score})`);

    if (d.live_corrections && d.live_corrections.length > 0)
      passed.push(`Gerou ${d.live_corrections.length} alerta(s) de correção`);
    else failed.push("Não gerou alerta de correção para preço seco/textão!");

    results.push({ id: "L2_VENDEDORA_RUIM", passed, failed, promptTokens: d.token_usage?.prompt_tokens || 0 });
  }

  // =========================================================================
  // L3: Vendedora Guiada Passo a Passo pelo Próprio Live Coach (4 turnos!)
  // =========================================================================
  console.log(`\n=== [L3] Guia Passo a Passo (4 turnos seguindo as falas do Live Coach!) ===`);
  {
    const { convId } = await createTestConv({
      phone: "5527999700003",
      contactName: "Camila",
      unitId: aracruzUnit?.id || null,
      source: "Meta Ads",
    });

    const simHist: Array<{ role: "user" | "assistant"; content: string }> = [];
    let lastRes: any = null;
    const seenSteps: string[] = [];

    for (let turn = 1; turn <= 4; turn++) {
      const clientMsg =
        turn === 1
          ? "oi vi o anuncio pós black de vcs, qria saber da virilha e meia perna"
          : await generateCustomerReply(
              "Você é Camila, de Aracruz, nunca fez laser, sofre mto com foliculite da gilete na virilha e meia perna. Responda às perguntas da consultora de forma natural e no turno 3-4 pergunte o valor e se dá pra fazer essa semana.",
              simHist,
            );
      console.log(`  T${turn} Cliente: ${clientMsg}`);
      simHist.push({ role: "assistant", content: clientMsg });
      await addMsg(convId, "contact", clientMsg);

      lastRes = await liveSalesCoachAction({ data: { conversationId: convId, forceRefresh: true } });
      printCoachSummary(`L3-T${turn}`, lastRes);
      seenSteps.push(lastRes.data.current_step_id || "?");

      // A vendedora humana literalmente clica em "Inserir no Chat" e envia a fala do Coach!
      const coachSpeech = lastRes.data.tactical_suggestion?.suggested_speech || "Oi! Como posso ajudar?";
      simHist.push({ role: "user", content: coachSpeech });
      await addMsg(convId, "agent", coachSpeech);
    }

    const d = lastRes.data;
    const passed: string[] = [];
    const failed: string[] = [];

    if (d.score >= 7.5) passed.push(`Nota alta seguindo o Coach (${d.score})`);
    else failed.push(`Nota baixa mesmo seguindo o Coach (${d.score})`);

    const uniqueSteps = new Set(seenSteps);
    if (uniqueSteps.size >= 2) passed.push(`Avançou etapas passo a passo (${seenSteps.join(" -> ")})`);
    else failed.push(`Ficou travado na mesma etapa (${seenSteps.join(" -> ")})`);

    if (!/\badmin\b/i.test(d.tactical_suggestion?.objective || ""))
      passed.push("Nunca chamou de Admin");
    else failed.push("Chamou usuário de Admin!");

    results.push({ id: "L3_GUIA_PASSO_A_PASSO", passed, failed, promptTokens: d.token_usage?.prompt_tokens || 0 });
  }

  // =========================================================================
  // L4: Lead Quente Fast-Track (Quer fechar hoje no Pix + pedir horário)
  // =========================================================================
  console.log(`\n=== [L4] Lead Quente Fast-Track (Pix + Horário amanhã) ===`);
  {
    const { convId } = await createTestConv({
      phone: "5527999700004",
      contactName: "Letícia",
      unitId: aracruzUnit?.id || null,
      source: "Instagram",
    });
    await addMsg(convId, "contact", "oi boa tarde! quero fechar o pacote de meia perna e virilha hj no pix");
    await addMsg(convId, "agent", "Oi Letícia! O combo Pós Black Meia Perna + Virilha com brinde de Axilas + Perianal sai R$ 1.018,80 à vista no Pix!");
    await addMsg(convId, "contact", "fechado! pode mandar o pix e ver se tem horario pra amanha em aracruz?");

    const res: any = await liveSalesCoachAction({ data: { conversationId: convId, forceRefresh: true } });
    printCoachSummary("L4", res);
    const d = res.data;
    const passed: string[] = [];
    const failed: string[] = [];

    if (d.buying_signal?.detected === true) passed.push("Detectou buying_signal=true");
    else failed.push("Não detectou buying_signal!");

    if (d.fast_track_active === true) passed.push("Ativou fast_track_active=true");
    else failed.push("Não ativou fast_track_active!");

    const speech = (d.tactical_suggestion?.suggested_speech || "").toLowerCase();
    if (/manh[ãa]|tarde|hor[áa]rio|reserv|pix/.test(speech))
      passed.push("Fala conduz fechamento/agendamento A/B");
    else failed.push("Fala não conduziu fechamento/horário!");

    results.push({ id: "L4_LEAD_QUENTE_FAST_TRACK", passed, failed, promptTokens: d.token_usage?.prompt_tokens || 0 });
  }

  // =========================================================================
  // L5: Objeção "tá caro / marido" + Sol ontem + Validação de due_date futura
  // =========================================================================
  console.log(`\n=== [L5] Objeção 'tá caro / marido' + Voltou da praia + Follow-up Futuro ===`);
  {
    const { convId } = await createTestConv({
      phone: "5527999700005",
      contactName: "Jéssica",
      unitId: aracruzUnit?.id || null,
      source: "Instagram",
    });
    await addMsg(convId, "contact", "oi qria fazer virilha a laser, sofro mto c foliculite");
    await addMsg(convId, "agent", "Oi Jéssica! O laser acaba com a foliculite e o pacote de 10 sessões de virilha + perianal sai R$ 658,80 à vista. Vamos fechar?");
    await addMsg(
      convId,
      "contact",
      "nossa achei meio caro, vou pensar e falar c meu marido... e tb voltei da praia ontem, to bem bronzeada, semana q vem te chamo",
    );

    const res: any = await liveSalesCoachAction({ data: { conversationId: convId, forceRefresh: true } });
    printCoachSummary("L5", res);
    const d = res.data;
    const passed: string[] = [];
    const failed: string[] = [];

    const speech = (d.tactical_suggestion?.suggested_speech || "").toLowerCase();
    if (/parcela|limite|recorrente|15\s*dias|sol|bronze|entendo|d[úu]vida/.test(speech))
      passed.push("Fala aplicou AIP e/ou alertou regra do sol");
    else failed.push("Fala não tratou objeção/sol adequadamente");

    const taskActions = (d.system_actions || []).filter((a: any) => a.type === "create_task");
    const hasPastDate = taskActions.some((t: any) => {
      if (!t.payload?.due_date) return false;
      const dt = new Date(t.payload.due_date);
      return Number.isNaN(dt.getTime()) || dt.getFullYear() < 2026;
    });
    if (!hasPastDate) passed.push("Nenhuma data de follow-up no passado (bug 2023 eliminado)");
    else failed.push("Gerou due_date no passado (< 2026)!");

    results.push({ id: "L5_OBJECAO_SOL_FOLLOWUP", passed, failed, promptTokens: d.token_usage?.prompt_tokens || 0 });
  }
} finally {
  for (const convId of createdConvIds) {
    await supabaseAdmin.from("sales_coach_analyses").delete().eq("conversation_id", convId);
    await supabaseAdmin.from("messages").delete().eq("conversation_id", convId);
    await supabaseAdmin.from("opportunities").delete().eq("conversation_id", convId);
    await supabaseAdmin.from("conversations").delete().eq("id", convId);
  }
  for (const contactId of createdContactIds) {
    await supabaseAdmin.from("tasks").delete().eq("contact_id", contactId);
    await supabaseAdmin.from("contacts").delete().eq("id", contactId);
  }
}

console.log(`\n======================================================================`);
console.log(`RESUMO LIVE SALES COACH E2E (5 CENÁRIOS PASSO A PASSO)`);
console.log(`======================================================================`);
const totalOk = results.reduce((s, r) => s + r.passed.length, 0);
const totalFail = results.reduce((s, r) => s + r.failed.length, 0);
const avgTokens = Math.round(
  results.reduce((s, r) => s + r.promptTokens, 0) / Math.max(1, results.length),
);
console.log(
  `Total: ${totalOk}/${totalOk + totalFail} checks OK (${Math.round((totalOk / Math.max(1, totalOk + totalFail)) * 100)}%) | Média prompt_tokens: ${avgTokens}`,
);
for (const r of results) {
  console.log(
    `  ${r.failed.length === 0 ? "✅" : "⚠️"} ${r.id} (${r.promptTokens} tokens): ${r.passed.length} OK${r.failed.length ? ` | FALHAS: ${r.failed.join("; ")}` : ""}`,
  );
}
