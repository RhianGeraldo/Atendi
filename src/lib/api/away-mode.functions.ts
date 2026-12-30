/* eslint-disable @typescript-eslint/no-explicit-any */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { DEFAULT_AWAY_MODE_SETTINGS, parseAwayModeSettings } from "@/lib/away-mode";
import { invalidateAwayModeCache } from "@/lib/server/away-mode";

async function assertCompanyAccess(userId: string, companyId: string, requireAdmin: boolean) {
  const { data: profile } = await supabaseAdmin
    .from("profiles")
    .select("company_id, role")
    .eq("id", userId)
    .single();

  const isSuperAdmin = profile?.role === "super_admin";
  if (!profile || (!isSuperAdmin && profile.company_id !== companyId)) {
    throw new Error("Sem permissão para acessar esta empresa.");
  }
  if (requireAdmin && !["super_admin", "admin_company", "manager"].includes(profile.role || "")) {
    throw new Error("Apenas administradores ou gerentes podem alterar o modo ausência.");
  }
}

export const getAwayModeSettingsAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      companyId: z.string().uuid(),
    }),
  )
  .handler(async ({ data, context }) => {
    await assertCompanyAccess(context.userId, data.companyId, false);

    const { data: company, error } = await supabaseAdmin
      .from("companies")
      .select("custom_variables")
      .eq("id", data.companyId)
      .single();

    if (error || !company) {
      return { ...DEFAULT_AWAY_MODE_SETTINGS };
    }

    const customVars = (company.custom_variables as Record<string, any>) || {};
    return parseAwayModeSettings(customVars.away_mode);
  });

export const saveAwayModeSettingsAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    z.object({
      companyId: z.string().uuid(),
      settings: z.object({
        enabled: z.boolean(),
        message: z.string().max(2000),
        until: z.string().nullable(),
        cooldown_hours: z.number().int().min(1).max(168),
        pause_ai: z.boolean(),
      }),
    }),
  )
  .handler(async ({ data, context }) => {
    const { companyId, settings } = data;
    await assertCompanyAccess(context.userId, companyId, true);

    if (settings.enabled && !settings.message.trim()) {
      throw new Error("Informe a mensagem automática antes de ativar o modo ausência.");
    }
    if (settings.until && Number.isNaN(Date.parse(settings.until))) {
      throw new Error("Data/hora de encerramento inválida.");
    }

    const { data: company, error: fetchErr } = await supabaseAdmin
      .from("companies")
      .select("custom_variables")
      .eq("id", companyId)
      .single();

    if (fetchErr) {
      throw new Error(`Erro ao buscar dados da empresa: ${fetchErr.message}`);
    }

    const currentVars = (company?.custom_variables as Record<string, any>) || {};
    const updatedVars = {
      ...currentVars,
      away_mode: {
        ...settings,
        message: settings.message.trim(),
        until: settings.until?.trim() || null,
      },
    };

    const { error: updateErr } = await supabaseAdmin
      .from("companies")
      .update({ custom_variables: updatedVars })
      .eq("id", companyId);

    if (updateErr) {
      throw new Error(`Erro ao salvar modo ausência: ${updateErr.message}`);
    }

    invalidateAwayModeCache(companyId);
    return { success: true };
  });
