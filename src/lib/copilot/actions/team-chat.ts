/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { CopilotAction, CopilotContext } from "../types";

export const teamChatActions: CopilotAction[] = [
  {
    name: "listar_canais_equipe",
    label: "Listar Canais e Recados da Equipe",
    description:
      "Lista os canais do chat interno da equipe em que o usuário participa, com a última mensagem recebida.",
    minRole: "agent",
    parameters: {
      type: "object",
      properties: {
        limite: { type: "number", description: "Máximo de canais (padrão 10)." },
      },
    },
    execute: async (params: any, context: CopilotContext) => {
      const limit = Math.min(Math.max(Number(params.limite) || 10, 1), 25);
      const db = supabaseAdmin as any;
      const { data: memberships, error } = await db
        .from("internal_channel_members")
        .select(
          "channel_id, channel:internal_channels!inner(id, name, type, scope, last_message_preview, last_message_at, company_id)",
        )
        .eq("user_id", context.userId)
        .eq("channel.company_id", context.companyId)
        .limit(50);

      if (error) {
        return { success: false, message: `Erro ao listar canais da equipe: ${error.message}` };
      }

      const channels = ((memberships as any[]) || [])
        .map((m) => m.channel)
        .filter(Boolean)
        .sort(
          (a: any, b: any) =>
            new Date(b.last_message_at || 0).getTime() - new Date(a.last_message_at || 0).getTime(),
        )
        .slice(0, limit)
        .map((c: any) => ({
          id: c.id,
          nome: c.name || (c.type === "direct" ? "Mensagem Direta" : "Canal"),
          tipo: c.type,
          ultima_mensagem: c.last_message_preview,
          atualizado_em: c.last_message_at,
        }));

      return {
        success: true,
        message: `${channels.length} canal(is) interno(s) encontrado(s).`,
        data: channels,
      };
    },
  },
  {
    name: "enviar_recado_equipe",
    label: "Enviar Recado no Chat Interno da Equipe",
    description:
      "Envia um recado interno para um colega (buscando pelo nome) ou para um canal específico da equipe.",
    minRole: "agent",
    parameters: {
      type: "object",
      properties: {
        destinatario_nome: {
          type: "string",
          description:
            "Nome do colega/gerente para mandar mensagem direta (se não informar canal_id).",
        },
        canal_id: {
          type: "string",
          description: "UUID do canal interno (opcional se informar destinatario_nome).",
        },
        mensagem: { type: "string", description: "Texto do recado a enviar." },
      },
      required: ["mensagem"],
    },
    execute: async (params: any, context: CopilotContext) => {
      const db = supabaseAdmin as any;
      const content = String(params.mensagem || "").trim();
      if (!content) return { success: false, message: "Informe o texto da mensagem." };

      let channelId: string | null = params.canal_id || null;
      let targetLabel = "canal";

      if (!channelId && params.destinatario_nome) {
        const searchName = String(params.destinatario_nome).trim();
        const { data: people } = await db
          .from("profiles")
          .select("id, name")
          .eq("company_id", context.companyId)
          .ilike("name", `%${searchName}%`)
          .neq("id", context.userId)
          .limit(3);

        if (!people || people.length === 0) {
          return {
            success: false,
            message: `Não encontrei nenhum colega com nome "${searchName}" na empresa.`,
          };
        }

        const recipient = people[0];
        targetLabel = recipient.name;

        // Procura DM existente entre os dois usuários (type = "direct")
        const { data: myDms } = await db
          .from("internal_channel_members")
          .select("channel_id, channel:internal_channels!inner(id, type, company_id)")
          .eq("user_id", context.userId)
          .eq("channel.type", "direct")
          .eq("channel.company_id", context.companyId);

        const myDmIds = ((myDms as any[]) || []).map((m) => m.channel_id);
        if (myDmIds.length > 0) {
          const { data: shared } = await db
            .from("internal_channel_members")
            .select("channel_id")
            .eq("user_id", recipient.id)
            .in("channel_id", myDmIds)
            .limit(1)
            .maybeSingle();
          if (shared?.channel_id) channelId = shared.channel_id;
        }

        // Se ainda não existe DM, cria agora usando o mesmo padrão da tela (type='direct', scope='direct')
        if (!channelId) {
          const { data: newChan, error: chanErr } = await db
            .from("internal_channels")
            .insert({
              company_id: context.companyId,
              type: "direct",
              scope: "direct",
              created_by: context.userId,
            })
            .select("id")
            .single();

          if (chanErr || !newChan) {
            return {
              success: false,
              message: `Erro ao abrir conversa direta: ${chanErr?.message}`,
            };
          }
          channelId = newChan.id;
          const { error: memErr } = await db.from("internal_channel_members").insert([
            { channel_id: channelId, user_id: context.userId, role: "admin" },
            { channel_id: channelId, user_id: recipient.id, role: "member" },
          ]);
          if (memErr) {
            await db.from("internal_channels").delete().eq("id", channelId);
            return {
              success: false,
              message: `Erro ao adicionar participantes na DM: ${memErr.message}`,
            };
          }
        }
      } else if (channelId) {
        // Valida que o canal pertence à empresa e que o usuário é membro dele
        const { data: membership } = await db
          .from("internal_channel_members")
          .select("channel_id, channel:internal_channels!inner(id, name, company_id)")
          .eq("channel_id", channelId)
          .eq("user_id", context.userId)
          .eq("channel.company_id", context.companyId)
          .maybeSingle();

        if (!membership) {
          return {
            success: false,
            message: "Canal não encontrado ou você não tem permissão para enviar mensagens nele.",
          };
        }
        targetLabel = membership.channel?.name || "canal";
      }

      if (!channelId) {
        return {
          success: false,
          message: "Informe o nome do colega (destinatario_nome) ou o canal_id.",
        };
      }

      const nowIso = new Date().toISOString();
      const { data: msg, error: msgErr } = await db
        .from("internal_messages")
        .insert({
          channel_id: channelId,
          sender_id: context.userId,
          content,
        })
        .select("id, content, created_at")
        .single();

      if (msgErr) {
        return { success: false, message: `Erro ao enviar recado: ${msgErr.message}` };
      }

      await db
        .from("internal_channels")
        .update({
          last_message_preview: content.slice(0, 120),
          last_message_at: nowIso,
          updated_at: nowIso,
        })
        .eq("id", channelId);

      return {
        success: true,
        message: `Recado enviado para ${targetLabel} no chat interno da equipe!`,
        data: msg,
      };
    },
  },
];
