import dns from "node:dns";
try {
  dns.setDefaultResultOrder("ipv4first");
} catch {}

import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

import { handleEvogoWebhook } from "./lib/server/evogo-webhook";
import { handleWavoipWebhook } from "./lib/server/wavoip-webhook";
import { handleCronFollowUps, runCronFollowUps } from "./lib/server/cron";
import { runWithRequestContext } from "./lib/server/ai-queue";

// Auto-trigger cron jobs every 1 minute while server is running.
// Só em produção: o `npm run dev` usa o banco de produção e mandaria follow-ups reais para
// clientes. Para testar o cron localmente, rode com RUN_CRON_LOCALLY=1.
const isDevServer = import.meta.env?.DEV || process.env.NODE_ENV === 'development';
const cronEnabled = !isDevServer || process.env.RUN_CRON_LOCALLY === '1';
let cronIntervalStarted = false;
if (typeof global !== 'undefined' && !cronEnabled) {
  console.log('[cron] Intervalo desligado no servidor de desenvolvimento (RUN_CRON_LOCALLY=1 liga).');
}
if (typeof global !== 'undefined' && cronEnabled) {
  if (!(global as any).__cronStarted) {
    (global as any).__cronStarted = true;
    console.log('[cron] Auto-trigger interval started (every 1 minute)');
    setInterval(() => {
      // Chamada interna: roda o trabalho direto, sem passar pela autenticação da rota
      runCronFollowUps().catch(err => console.error('[cron] Auto-trigger error:', err));
    }, 60 * 1000);
  }
}

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!body.includes('"unhandled":true') || !body.includes('"message":"HTTPError"')) {
    return response;
  }

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    if (ctx) {
      (request as any).ctx = ctx;
      if (typeof (ctx as any).waitUntil === "function") {
        (request as any).waitUntil = (promise: Promise<unknown>) => (ctx as any).waitUntil(promise);
      }
    }
    return runWithRequestContext(request, async () => {
    try {
      const url = new URL(request.url);
      
      // API de Tickets / SAC e Integrações Externas
      if (url.pathname.startsWith('/api/tickets') || url.pathname.startsWith('/api/sac/tickets')) {
        const { handleTicketsApi } = await import('./lib/server/tickets-api');
        return await handleTicketsApi(request);
      }

      // API REST do CRM (Funis, Etapas e Cards/Oportunidades para integrações externas)
      if (url.pathname === '/api/crm' || url.pathname.startsWith('/api/crm/')) {
        const { handleCrmApi } = await import('./lib/server/crm-api');
        return await handleCrmApi(request);
      }

      // API REST da Cabine (Telemetria, Transcrição e Auditoria de Aplicadoras via Belle Copilot)
      if (url.pathname === '/api/cabin' || url.pathname.startsWith('/api/cabin/')) {
        const { handleCabinApi } = await import('./lib/server/cabin-api');
        return await handleCabinApi(request);
      }

      // Webhooks padronizados
      if (url.pathname === '/api/webhooks/evogo' && request.method === 'POST') {
        return await handleEvogoWebhook(request);
      }
      
      // Retrocompatibilidade para quem já configurou o webhook na Evogo
      if (url.pathname === '/api/evogo/webhook' && request.method === 'POST') {
        return await handleEvogoWebhook(request);
      }

      if (url.pathname === '/api/webhooks/whatsapp' && (request.method === 'POST' || request.method === 'GET')) {
        const { handleWhatsappCloudWebhook } = await import('./lib/server/whatsapp-cloud-webhook');
        return await handleWhatsappCloudWebhook(request);
      }

      if (url.pathname === '/api/webhooks/facebook' && (request.method === 'POST' || request.method === 'GET')) {
        const { handleFacebookWebhook } = await import('./lib/server/facebook-webhook');
        return await handleFacebookWebhook(request);
      }

      if (url.pathname === '/api/webhooks/instagram' && (request.method === 'POST' || request.method === 'GET')) {
        const { handleInstagramWebhook } = await import('./lib/server/instagram-webhook');
        return await handleInstagramWebhook(request);
      }

      if (url.pathname === '/api/webhooks/messenger' && (request.method === 'POST' || request.method === 'GET')) {
        const { handleMessengerWebhook } = await import('./lib/server/messenger-webhook');
        return await handleMessengerWebhook(request);
      }

      if ((url.pathname === '/api/webhooks/stevochat' || url.pathname === '/api/webhooks/stevo') && request.method === 'POST') {
        const { handleStevoWebhook } = await import('./lib/server/stevo-webhook');
        return await handleStevoWebhook(request);
      }

      if (url.pathname.startsWith('/api/webhooks/zernio') && request.method === 'POST') {
        const { handleZernioWebhook } = await import('./lib/server/zernio-webhook');
        return await handleZernioWebhook(request);
      }

      // Outros webhooks
      if (url.pathname === '/api/wavoip/webhook' && request.method === 'POST') {
        return await handleWavoipWebhook(request);
      }
      if ((url.pathname === '/api/webhooks/calls' || url.pathname === '/api/calls/webhook') && request.method === 'POST') {
        const { handleAtendiCallsWebhook } = await import('./lib/server/atendicalls-webhook');
        return await handleAtendiCallsWebhook(request);
      }

      // Proxy de áudio das gravações do AtendiCalls
      if (url.pathname.startsWith('/api/calls/') && url.pathname.endsWith('/audio') && request.method === 'GET') {
        const parts = url.pathname.split('/');
        const callId = parts[3];
        if (callId) {
          const { resolveAtendiCallsConfig, fetchAtendiCallsAudioStream } = await import('./lib/server/atendicalls-api');
          const config = await resolveAtendiCallsConfig();
          const upstream = await fetchAtendiCallsAudioStream(callId, config);
          return new Response(upstream.body, {
            status: upstream.status,
            headers: {
              'Content-Type': upstream.headers.get('Content-Type') || 'audio/wav',
              'Cache-Control': 'public, max-age=86400',
            },
          });
        }
      }
      if (url.pathname === '/api/cron/follow-ups') {
        return await handleCronFollowUps(request);
      }

      // Envio automático do Todoo (pg_cron do Supabase chama a cada minuto com Authorization: Bearer $CRON_SECRET)
      if (url.pathname === '/api/cron/todoo-auto') {
        const cronSecret = process.env.CRON_SECRET;
        if (!cronSecret || request.headers.get('Authorization') !== `Bearer ${cronSecret}`) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const { runTodooAutoSend } = await import('./lib/server/todoo-auto');
        const result = await runTodooAutoSend();
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // Reprocessa a caixa de entrada de webhooks (Vercel Cron envia Authorization: Bearer $CRON_SECRET)
      if (url.pathname === '/api/cron/webhook-inbox') {
        const cronSecret = process.env.CRON_SECRET;
        if (!cronSecret || request.headers.get('Authorization') !== `Bearer ${cronSecret}`) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        const { drainInbox } = await import('./lib/server/webhook-inbox');
        const { processEvogoWebhookBody } = await import('./lib/server/evogo-webhook');
        const reprocessed = await drainInbox('evogo', processEvogoWebhookBody, 20);
        return new Response(JSON.stringify({ reprocessed }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // Descoberta de Recursos Protegidos OAuth 2.0 (RFC 9728) para Claude.ai / MCP
      if (url.pathname === '/.well-known/oauth-protected-resource' || url.pathname === '/.well-known/oauth-protected-resource/mcp') {
        const { getOauthProtectedResourceMetadata } = await import('./lib/mcp/oauth');
        return new Response(JSON.stringify(getOauthProtectedResourceMetadata(url.origin)), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }

      // Descoberta do Servidor de Autorização OAuth 2.0 / OIDC (RFC 8414)
      if (url.pathname === '/.well-known/oauth-authorization-server' || url.pathname === '/.well-known/openid-configuration') {
        const { getOauthAuthorizationServerMetadata } = await import('./lib/mcp/oauth');
        return new Response(JSON.stringify(getOauthAuthorizationServerMetadata(url.origin)), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }

      // Registro Dinâmico de Clientes OAuth 2.0 (RFC 7591)
      if (url.pathname === '/api/oauth/register') {
        const { handleOauthRegister } = await import('./lib/mcp/oauth');
        return await handleOauthRegister(request);
      }

      // Troca de Token OAuth 2.1 (RFC 6749 / PKCE)
      if (url.pathname === '/api/oauth/token') {
        const { handleOauthToken } = await import('./lib/mcp/oauth');
        return await handleOauthToken(request);
      }

      // Tela de Login e Consentimento OAuth 2.1
      if (url.pathname === '/oauth/authorize') {
        const { handleOauthAuthorize } = await import('./lib/mcp/oauth');
        return await handleOauthAuthorize(request);
      }

      // Endpoint oficial do Model Context Protocol (MCP)
      if (url.pathname === '/api/mcp' || url.pathname === '/mcp') {
        const { handleMcpRequest } = await import('./lib/mcp/handler');
        return await handleMcpRequest(request);
      }

      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      return await normalizeCatastrophicSsrResponse(response);
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    });
  },
};
