import { AsyncLocalStorage } from "node:async_hooks";
import { generateAndSendAiResponse } from "./ai-generator";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

// Janela de silêncio de 2 segundos para agrupar mensagens consecutivas do cliente
const BUFFER_MS = 2000;

const requestContextStorage = new AsyncLocalStorage<Request>();

/**
 * Executa um handler HTTP mantendo a referência ao `Request` (e seu `ctx.waitUntil`)
 * acessível via AsyncLocalStorage para qualquer `dispatchBackgroundTask` / `scheduleAiMessage`
 * disparado durante a requisição — mesmo em funções que não recebem `request` como parâmetro
 * (ex.: webhooks EvoGo, Stevo, Instagram, Messenger e server functions).
 */
export function runWithRequestContext<T>(request: Request, fn: () => T): T {
  return requestContextStorage.run(request, fn);
}

/**
 * Despacha uma tarefa assíncrona em background.
 * No Vercel/Nitro, registra em `waitUntil` (via request explícito, AsyncLocalStorage
 * ou contexto nativo `@vercel/request-context`) para impedir que a lambda seja congelada
 * após o retorno HTTP 200 — evitando atrasos de minutos nas respostas da IA.
 */
export function dispatchBackgroundTask(promise: Promise<unknown>, request?: Request | null) {
  const safePromise = promise.catch((err) => {
    console.error("[ai-queue] Erro não tratado em background:", err);
  });

  try {
    const activeRequest = request || requestContextStorage.getStore();

    const ctx = (activeRequest as any)?.ctx;
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(safePromise);
      return;
    }

    const vercelCtx = (activeRequest as any)?.runtime?.vercel?.context;
    if (vercelCtx && typeof vercelCtx.waitUntil === "function") {
      vercelCtx.waitUntil(safePromise);
      return;
    }

    if (activeRequest && typeof (activeRequest as any).waitUntil === "function") {
      (activeRequest as any).waitUntil(safePromise);
      return;
    }

    // Hook nativo do Vercel Functions (equivalente a `import { waitUntil } from "@vercel/functions"`)
    const vercelReqCtx = (globalThis as any)?.[Symbol.for("@vercel/request-context")]?.get?.();
    if (vercelReqCtx && typeof vercelReqCtx.waitUntil === "function") {
      vercelReqCtx.waitUntil(safePromise);
      return;
    }

    const globalWaitUntil = (globalThis as any)?.__wait_until__;
    if (typeof globalWaitUntil === "function") {
      globalWaitUntil(safePromise);
      return;
    }

    if (process.env.VERCEL) {
      console.warn(
        "[ai-queue] Nenhum waitUntil disponível na Vercel — tarefa em background pode ser congelada após HTTP 200.",
      );
    }
  } catch (e) {
    console.warn("[ai-queue] Erro ao registrar waitUntil:", e);
  }
}

/**
 * Executa o timer de silêncio (7 segundos) e, caso o cliente não tenha enviado
 * nenhuma mensagem mais nova, dispara a resposta unificada da IA.
 */
export async function enqueueAiMessage(
  conversationId: string,
  messageId: string,
  companyId: string,
) {
  console.log(
    `[ai-queue] AI response queued for conversation ${conversationId}. Waiting ${BUFFER_MS / 1000}s for silence...`,
  );

  // Aguarda a janela de silêncio (debounce)
  await new Promise((resolve) => setTimeout(resolve, BUFFER_MS));

  try {
    // 1. Buscar a mensagem disparadora para identificar se é um evento de sistema ou mensagem do cliente
    const { data: triggerMsg } = await supabaseAdmin
      .from("messages")
      .select("id, sender_type, is_internal, created_at")
      .eq("id", messageId)
      .single();

    // 2. Se for mensagem de sistema (ex: follow-up do cron, transbordo entre agentes IA)
    if (triggerMsg?.sender_type === "system") {
      // Verifica se o cliente enviou alguma mensagem mais recente enquanto o trigger aguardava
      const { data: newerContactMsg } = await supabaseAdmin
        .from("messages")
        .select("id")
        .eq("conversation_id", conversationId)
        .eq("sender_type", "contact")
        .gt("created_at", triggerMsg.created_at)
        .limit(1);

      if (newerContactMsg && newerContactMsg.length > 0) {
        console.log(
          `[ai-queue] Client replied after system trigger in ${conversationId}. Skipping system trigger.`,
        );
        return;
      }

      console.log(
        `[ai-queue] System trigger confirmed for conversation ${conversationId}. Triggering AI response...`,
      );
      await generateAndSendAiResponse(conversationId, companyId);
      return;
    }

    // 3. Se for mensagem normal de contato/cliente:
    // Após a janela de silêncio, verifica no banco se chegaram NOVAS mensagens de contato/atendimento (ignora notas internas)
    const { data: latestMsg } = await supabaseAdmin
      .from("messages")
      .select("id, is_internal")
      .eq("conversation_id", conversationId)
      .eq("is_internal", false)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .single();

    // Se a mensagem mais recente no banco AINDA FOR esta, significa que o cliente
    // parou de digitar. A IA pode responder!
    if (latestMsg && latestMsg.id === messageId) {
      console.log(
        `[ai-queue] Buffer of ${BUFFER_MS / 1000}s reached and no new messages. Triggering AI response...`,
      );
      await generateAndSendAiResponse(conversationId, companyId);
    } else {
      console.log(
        `[ai-queue] Newer message found in conversation ${conversationId}. Skipping this trigger.`,
      );
    }
  } catch (err) {
    console.error(
      `[ai-queue] Error generating AI response for conversation ${conversationId}:`,
      err,
    );
  }
}

/**
 * Helper que enfileira a IA e registra em background via waitUntil, permitindo
 * que o webhook retorne HTTP 200 imediatamente para a Meta/EvoGo/Stevo.
 */
export function scheduleAiMessage(
  conversationId: string,
  messageId: string,
  companyId: string,
  request?: Request | null,
) {
  const job = enqueueAiMessage(conversationId, messageId, companyId);
  dispatchBackgroundTask(job, request);
}
