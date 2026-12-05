/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { CopilotAction, CopilotContext } from "../types";

export const marketingActions: CopilotAction[] = [
  {
    name: "listar_campanhas_disparo",
    label: "Listar Campanhas de Disparo em Massa",
    description:
      "Lista campanhas de disparo em massa da empresa/unidade com status (rascunho, agendada, enviando, concluída) e métricas de envio.",
    minRole: "manager",
    requiredMenu: "campaigns",
    parameters: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["all", "draft", "scheduled", "running", "completed", "paused", "cancelled"],
          description: "Filtrar por status da campanha. Padrão: 'all'.",
        },
        limite: { type: "number", description: "Máximo de campanhas (padrão 10)." },
      },
    },
    execute: async (params: any, context: CopilotContext) => {
      const limit = Math.min(Math.max(Number(params.limite) || 10, 1), 25);
      let query = (supabaseAdmin.from("campaigns") as any)
        .select("id, name, status, scheduled_at, started_at, completed_at, stats, created_at")
        .eq("company_id", context.companyId)
        .order("created_at", { ascending: false })
        .limit(limit);

      if (params.status && params.status !== "all") {
        query = query.eq("status", params.status);
      }
      if (!context.hasMatrizAccess && context.unitId) {
        query = query.eq("unit_id", context.unitId);
      }

      const { data, error } = await query;
      if (error) {
        return { success: false, message: `Erro ao listar campanhas: ${error.message}` };
      }

      const list = (data as any[]) || [];
      return {
        success: true,
        message: `${list.length} campanha(s) de disparo encontrada(s).`,
        data: list,
      };
    },
  },
  {
    name: "resumo_leads_anuncios_meta",
    label: "Resumo de Leads de Tráfego Pago (Meta Ads)",
    description:
      "Resume quantos leads chegaram de anúncios pagos (Instagram/Facebook/WhatsApp Ads) nos últimos dias, agrupados por anúncio.",
    minRole: "manager",
    requiredMenu: "marketing",
    parameters: {
      type: "object",
      properties: {
        dias: {
          type: "number",
          description: "Período em dias para analisar (padrão 7, máximo 60).",
        },
      },
    },
    execute: async (params: any, context: CopilotContext) => {
      const days = Math.min(Math.max(Number(params.dias) || 7, 1), 60);
      const sinceIso = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

      let query = (supabaseAdmin.from("ad_leads") as any)
        .select("id, ad_title, source_app, conversion_source, created_at")
        .eq("company_id", context.companyId)
        .gte("created_at", sinceIso)
        .order("created_at", { ascending: false })
        .limit(500);

      if (!context.hasMatrizAccess && context.unitId) {
        query = query.eq("unit_id", context.unitId);
      }

      const { data, error } = await query;
      if (error) {
        return { success: false, message: `Erro ao consultar leads de anúncios: ${error.message}` };
      }

      const rows = (data as any[]) || [];
      const byAd = new Map<string, { anuncio: string; canal: string; leads: number }>();
      for (const r of rows) {
        const title = r.ad_title || "Anúncio sem título";
        const app = r.source_app || r.conversion_source || "Meta Ads";
        const key = `${title}__${app}`;
        const cur = byAd.get(key) || { anuncio: title, canal: app, leads: 0 };
        cur.leads += 1;
        byAd.set(key, cur);
      }

      const ranking = Array.from(byAd.values())
        .sort((a, b) => b.leads - a.leads)
        .slice(0, 15);
      return {
        success: true,
        message: `${rows.length} lead(s) de tráfego pago nos últimos ${days} dias.`,
        data: {
          periodo_dias: days,
          total_leads: rows.length,
          top_anuncios: ranking,
        },
      };
    },
  },
];
