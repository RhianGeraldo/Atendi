/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { CopilotAction, CopilotContext } from "../types";

export const salesCoachActions: CopilotAction[] = [
  {
    name: "consultar_objecoes_sales_coach",
    label: "Consultar Objeções e Dicas do Sales Coach",
    description:
      "Consulta análises recentes do Sales Coach da empresa para identificar objeções reais dos clientes e argumentos que mais convertem (ideal para treinar ou quebrar objeções no atendimento).",
    minRole: "agent",
    requiredMenu: "training",
    parameters: {
      type: "object",
      properties: {
        tema: {
          type: "string",
          description:
            "Tema ou objeção específica para filtrar (ex: 'preço', 'dor', 'marido', 'horário'). Opcional.",
        },
        limite: {
          type: "number",
          description: "Número de análises recentes a inspecionar (padrão 15).",
        },
      },
    },
    execute: async (params: any, context: CopilotContext) => {
      const limit = Math.min(Math.max(Number(params.limite) || 15, 1), 30);
      const { data, error } = await (supabaseAdmin.from("sales_coach_analyses") as any)
        .select("id, structured_data, analysis_markdown, created_at")
        .eq("company_id", context.companyId)
        .order("created_at", { ascending: false })
        .limit(limit);

      if (error) {
        return { success: false, message: `Erro ao consultar Sales Coach: ${error.message}` };
      }

      const rows = (data as any[]) || [];
      const tema = String(params.tema || "")
        .toLowerCase()
        .trim();
      const objections: Array<{ objecao: string; sugestao?: string }> = [];
      const painPoints: string[] = [];
      const scores: number[] = [];

      for (const r of rows) {
        const sd = r.structured_data || {};
        if (typeof sd.score === "number") scores.push(sd.score);

        // 1. Extrai objeção principal de facts_memory.current_objection (formato oficial do Sales Coach)
        const currentObj = sd.facts_memory?.current_objection;
        if (
          typeof currentObj === "string" &&
          currentObj.trim() &&
          currentObj.toLowerCase() !== "nenhuma"
        ) {
          if (!tema || currentObj.toLowerCase().includes(tema)) {
            objections.push({ objecao: currentObj.trim() });
          }
        }

        // 2. Extrai dores frequentes de facts_memory.client_pain_points
        if (Array.isArray(sd.facts_memory?.client_pain_points)) {
          for (const p of sd.facts_memory.client_pain_points) {
            if (typeof p === "string" && p.trim()) painPoints.push(p.trim());
          }
        }

        // 3. Fallback para formatos legados (sd.objections / sd.objecoes)
        const rawList = Array.isArray(sd.objections)
          ? sd.objections
          : Array.isArray(sd.objecoes)
            ? sd.objecoes
            : [];
        for (const item of rawList) {
          const text =
            typeof item === "string" ? item : item?.objection || item?.objecao || item?.title || "";
          const tip =
            typeof item === "object"
              ? item?.response || item?.rebuttal || item?.sugestao
              : undefined;
          if (!text) continue;
          if (
            !tema ||
            text.toLowerCase().includes(tema) ||
            (tip && tip.toLowerCase().includes(tema))
          ) {
            objections.push({ objecao: text, sugestao: tip });
          }
        }
      }

      const avgScore =
        scores.length > 0
          ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10
          : null;

      return {
        success: true,
        message: `${rows.length} análise(s) do Sales Coach consultadas (${objections.length} objeção(ões) e ${painPoints.length} dor(es) encontradas).`,
        data: {
          analises_consultadas: rows.length,
          nota_media: avgScore,
          objecoes: objections.slice(0, 15),
          dores_frequentes: Array.from(new Set(painPoints)).slice(0, 12),
        },
      };
    },
  },
];
