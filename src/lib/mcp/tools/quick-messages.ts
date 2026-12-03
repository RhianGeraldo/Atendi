/* eslint-disable @typescript-eslint/no-explicit-any */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { McpContext, McpToolDefinition } from "../types";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_MEDIA_TYPES = new Set(["image", "video", "audio", "document"]);

function escapeIlikeExact(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

function validateMediaUrl(raw: string): string {
  const clean = raw.trim();
  if (!/^https?:\/\//i.test(clean)) {
    throw new Error("media_url inválida. Informe uma URL iniciando com http:// ou https://.");
  }
  return clean;
}

function normalizeShortcut(raw: unknown): string {
  let clean = String(raw || "")
    .trim()
    .replace(/\s+/g, "");
  if (!clean.startsWith("/")) {
    clean = "/" + clean;
  }
  if (clean.length <= 1) {
    throw new Error("Defina um atalho válido (ex: /saudacao).");
  }
  return clean;
}

async function validateFolderId(folderId: string, companyId: string): Promise<string> {
  const cleanId = folderId.trim();
  if (!UUID_REGEX.test(cleanId)) {
    throw new Error("pasta_id inválido. Informe um UUID válido ou deixe vazio para a raiz.");
  }

  const { data: folder, error } = await supabaseAdmin
    .from("quick_message_folders")
    .select("id")
    .eq("id", cleanId)
    .eq("company_id", companyId)
    .maybeSingle();

  if (error || !folder) {
    throw new Error("Pasta não encontrada nesta empresa.");
  }

  return folder.id;
}

async function ensureShortcutAvailable(
  shortcut: string,
  companyId: string,
  excludeId?: string,
): Promise<void> {
  let query = supabaseAdmin
    .from("quick_messages")
    .select("id, shortcut")
    .eq("company_id", companyId)
    .ilike("shortcut", escapeIlikeExact(shortcut));

  if (excludeId) {
    query = query.neq("id", excludeId);
  }

  const { data: existing, error } = await query.limit(1);
  if (error) {
    throw new Error(`Erro ao verificar duplicidade do atalho: ${error.message}`);
  }

  if (existing && existing.length > 0) {
    throw new Error(
      `Já existe uma mensagem rápida com o atalho "${existing[0].shortcut}" (ID: ${existing[0].id}). Escolha outro atalho ou atualize a existente.`,
    );
  }
}

async function findQuickMessageForMutation(
  idArg: unknown,
  shortcutArg: unknown,
  companyId: string,
): Promise<{
  id: string;
  shortcut: string;
  name: string | null;
  content: string;
  folder_id: string | null;
  media_url: string | null;
  media_type: string | null;
}> {
  if (idArg) {
    const cleanId = String(idArg).trim();
    if (!UUID_REGEX.test(cleanId)) {
      throw new Error(
        "ID inválido. Use listar_mensagens_rapidas para obter o UUID correto da mensagem rápida.",
      );
    }

    const { data, error } = await supabaseAdmin
      .from("quick_messages")
      .select("id, shortcut, name, content, folder_id, media_url, media_type")
      .eq("id", cleanId)
      .eq("company_id", companyId)
      .maybeSingle();

    if (error || !data) {
      throw new Error("Mensagem rápida não encontrada nesta empresa com o ID informado.");
    }
    return data;
  }

  if (shortcutArg) {
    const cleanShortcut = normalizeShortcut(shortcutArg);
    const { data, error } = await supabaseAdmin
      .from("quick_messages")
      .select("id, shortcut, name, content, folder_id, media_url, media_type")
      .eq("company_id", companyId)
      .ilike("shortcut", escapeIlikeExact(cleanShortcut));

    if (error) {
      throw new Error(`Erro ao localizar mensagem rápida: ${error.message}`);
    }
    if (!data || data.length === 0) {
      throw new Error(`Mensagem rápida "${cleanShortcut}" não encontrada nesta empresa.`);
    }
    if (data.length > 1) {
      const ids = data.map((m) => m.id).join(", ");
      throw new Error(
        `Existem ${data.length} mensagens rápidas com o atalho "${cleanShortcut}" (IDs: ${ids}). Informe o campo 'id' para identificar qual deseja alterar/excluir.`,
      );
    }
    return data[0];
  }

  throw new Error("Informe o 'id' ou o atalho da mensagem rápida.");
}

export const quickMessagesTools: McpToolDefinition[] = [
  {
    name: "listar_mensagens_rapidas",
    description:
      "Lista todas as mensagens rápidas e atalhos (/comando) cadastrados na empresa, com pastas e mídias anexadas.",
    security: {
      minRole: "agent",
    },
    inputSchema: {
      type: "object",
      properties: {
        busca: {
          type: "string",
          description: "Pesquisar por atalho (ex: /preco), nome ou texto da mensagem.",
        },
        pasta_id: {
          type: "string",
          description: "Filtrar atalhos de uma pasta específica.",
        },
      },
    },
    handler: async (args: any, context: McpContext) => {
      // 1. Buscar pastas
      const { data: folders } = await supabaseAdmin
        .from("quick_message_folders")
        .select("id, name")
        .eq("company_id", context.companyId)
        .order("name", { ascending: true });

      const folderMap = new Map((folders || []).map((f) => [f.id, f.name]));

      // 2. Buscar mensagens rápidas
      let query = supabaseAdmin
        .from("quick_messages")
        .select("id, name, shortcut, content, media_url, media_type, folder_id, created_at")
        .eq("company_id", context.companyId)
        .order("shortcut", { ascending: true });

      if (args?.pasta_id) {
        query = query.eq("folder_id", args.pasta_id);
      }

      if (args?.busca && typeof args.busca === "string" && args.busca.trim()) {
        const q = args.busca.trim();
        query = query.or(`shortcut.ilike.%${q}%,name.ilike.%${q}%,content.ilike.%${q}%`);
      }

      const { data: messages, error } = await query;
      if (error) {
        throw new Error(`Erro ao listar mensagens rápidas: ${error.message}`);
      }

      return {
        total_pastas: folders?.length || 0,
        pastas: folders || [],
        total_mensagens: messages?.length || 0,
        mensagens: (messages || []).map((m: any) => ({
          id: m.id,
          atalho: m.shortcut,
          nome: m.name,
          pasta: m.folder_id ? folderMap.get(m.folder_id) || "Sem Pasta" : "Raiz (Início)",
          conteudo: m.content,
          possui_midia: !!m.media_url,
          tipo_midia: m.media_type,
        })),
      };
    },
  },
  {
    name: "consultar_mensagem_rapida",
    description:
      "Recupera o texto exato e mídia de uma mensagem rápida a partir do atalho digitado (ex: /saudacao) ou pelo ID. Se fornecido contato_id ou conversa_id, retorna também o texto pronto com todas as variáveis (ex: {{cliente}}, {{primeiro_nome}}, {{empresa}}, {{unidade}}) já preenchidas.",
    security: {
      minRole: "agent",
    },
    inputSchema: {
      type: "object",
      properties: {
        atalho: {
          type: "string",
          description: "O comando do atalho (ex: '/saudacao', '/pix', '/endereco').",
        },
        id: {
          type: "string",
          description: "ID (UUID) da mensagem rápida caso conhecido.",
        },
        contato_id: {
          type: "string",
          description:
            "ID (UUID) do contato para pré-renderizar e substituir as variáveis {{cliente}}, {{primeiro_nome}}, {{telefone}}, etc.",
        },
        conversa_id: {
          type: "string",
          description:
            "ID (UUID) da conversa ativa para pré-renderizar variáveis de atendimento, protocolo e unidade.",
        },
      },
    },
    handler: async (args: any, context: McpContext) => {
      let query = supabaseAdmin
        .from("quick_messages")
        .select("id, name, shortcut, content, media_url, media_type, folder_id")
        .eq("company_id", context.companyId);

      if (args.id) {
        query = query.eq("id", args.id);
      } else if (args.atalho) {
        let clean = String(args.atalho).trim();
        if (!clean.startsWith("/")) clean = "/" + clean;
        query = query.ilike("shortcut", escapeIlikeExact(clean));
      } else {
        throw new Error("Informe 'atalho' ou 'id' para consultar a mensagem rápida.");
      }

      const { data: msg, error } = await query.maybeSingle();
      if (error || !msg) {
        throw new Error("Mensagem rápida não encontrada com os critérios fornecidos.");
      }

      let renderedContent: string | null = null;
      if (args.contato_id || args.conversa_id) {
        let contactData: any = null;
        let convData: any = null;
        let unitName = context.unitName || "";

        if (args.conversa_id) {
          const { data: c } = await supabaseAdmin
            .from("conversations")
            .select(
              "id, unit_id, contacts!inner(id, name, phone, email, company_id), units(name, custom_variables)",
            )
            .eq("id", args.conversa_id)
            .eq("contacts.company_id", context.companyId)
            .maybeSingle();

          if (c) {
            convData = c;
            contactData = c.contacts;
            if ((c.units as any)?.name) unitName = (c.units as any).name;
          }
        }

        if (!contactData && args.contato_id) {
          const { data: ct } = await supabaseAdmin
            .from("contacts")
            .select("id, name, phone, email, units(name)")
            .eq("id", args.contato_id)
            .eq("company_id", context.companyId)
            .maybeSingle();
          if (ct) {
            contactData = ct;
            if ((ct.units as any)?.name) unitName = (ct.units as any).name;
          }
        }

        const now = new Date();
        const currentHour = now.getHours();
        const saudacao =
          currentHour >= 5 && currentHour < 12
            ? "Bom dia"
            : currentHour >= 12 && currentHour < 18
              ? "Boa tarde"
              : "Boa noite";

        let text = msg.content || "";
        const clientFullName =
          contactData?.name && contactData.name !== "Desconhecido"
            ? String(contactData.name).trim()
            : "Cliente";
        const clientFirstName =
          clientFullName !== "Cliente" ? clientFullName.split(/\s+/)[0] : "Cliente";

        text = text.replace(/\{\{atendente\}\}/gi, context.keyName || "Atendente");
        text = text.replace(/\{\{cliente\}\}/gi, clientFullName);
        text = text.replace(/\{\{primeiro_nome\}\}/gi, clientFirstName);
        text = text.replace(/\{\{primeiro_nome_cliente\}\}/gi, clientFirstName);
        text = text.replace(/\{\{saudacao\}\}/gi, saudacao);
        text = text.replace(/\{\{telefone\}\}/gi, contactData?.phone || "");
        text = text.replace(
          /\{\{protocolo\}\}/gi,
          convData?.id
            ? convData.id.substring(0, 8).toUpperCase()
            : "PROT-" + Date.now().toString().slice(-6),
        );
        text = text.replace(/\{\{empresa\}\}/gi, context.companyName || "Empresa");
        text = text.replace(/\{\{unidade\}\}/gi, unitName || "Unidade");
        text = text.replace(/\{\{data\}\}/gi, now.toLocaleDateString("pt-BR"));
        text = text.replace(
          /\{\{hora\}\}/gi,
          now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }),
        );

        if (contactData?.email) {
          text = text.replace(/\{\{email\}\}/gi, contactData.email);
        }

        renderedContent = text;
      }

      return {
        id: msg.id,
        nome: msg.name,
        atalho: msg.shortcut,
        conteudo_original: msg.content,
        conteudo_renderizado: renderedContent || msg.content,
        media_url: msg.media_url,
        media_type: msg.media_type,
        variaveis_suportadas: [
          "{{cliente}}",
          "{{primeiro_nome}}",
          "{{atendente}}",
          "{{saudacao}}",
          "{{empresa}}",
          "{{unidade}}",
          "{{telefone}}",
          "{{protocolo}}",
          "{{data}}",
          "{{hora}}",
        ],
      };
    },
  },
  {
    name: "criar_mensagem_rapida",
    description:
      "Cadastra um novo atalho de mensagem rápida no sistema do Atendi para a equipe usar no chat.",
    security: {
      minRole: "manager",
      isWriteAction: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        atalho: {
          type: "string",
          description: "Comando de disparo que começa com barra (ex: /tabela-precos, /horarios).",
        },
        nome: {
          type: "string",
          description: "Título descritivo da mensagem rápida.",
        },
        conteudo: {
          type: "string",
          description:
            "Texto padrão da mensagem (suporta tags {{cliente}}, {{primeiro_nome}}, {{atendente}}, {{saudacao}}, {{empresa}}, {{unidade}}, {{telefone}}, {{protocolo}}, {{data}}, {{hora}}).",
        },
        pasta_id: {
          type: "string",
          description: "ID (UUID) da pasta para categorizar (opcional).",
        },
        media_url: {
          type: "string",
          description: "URL pública de mídia anexada à mensagem rápida (opcional).",
        },
        media_type: {
          type: "string",
          description: "Tipo da mídia anexada: image, video, audio ou document (opcional).",
          enum: ["image", "video", "audio", "document"],
        },
      },
      required: ["atalho", "conteudo"],
    },
    handler: async (args: any, context: McpContext) => {
      const cleanShortcut = normalizeShortcut(args.atalho);
      const cleanContent = String(args.conteudo || "").trim();
      if (!cleanContent) {
        throw new Error("O conteúdo da mensagem rápida não pode ficar vazio.");
      }

      await ensureShortcutAvailable(cleanShortcut, context.companyId);

      let validFolderId: string | null = null;
      if (args.pasta_id && typeof args.pasta_id === "string" && args.pasta_id.trim()) {
        validFolderId = await validateFolderId(args.pasta_id, context.companyId);
      }

      const cleanMediaUrl =
        typeof args.media_url === "string" && args.media_url.trim()
          ? validateMediaUrl(args.media_url)
          : null;
      let cleanMediaType: string | null = null;
      if (args.media_type !== undefined && String(args.media_type || "").trim() !== "") {
        if (!cleanMediaUrl) {
          throw new Error("Informe 'media_url' ao definir 'media_type'.");
        }
        const mt = String(args.media_type).trim().toLowerCase();
        if (!VALID_MEDIA_TYPES.has(mt)) {
          throw new Error("media_type inválido. Use: image, video, audio ou document.");
        }
        cleanMediaType = mt;
      }

      const { data, error } = await supabaseAdmin
        .from("quick_messages")
        .insert({
          company_id: context.companyId,
          shortcut: cleanShortcut,
          name: args.nome?.trim() || cleanShortcut,
          content: cleanContent,
          folder_id: validFolderId,
          media_url: cleanMediaUrl,
          media_type: cleanMediaType,
        })
        .select("id, shortcut, name, content, folder_id, media_url, media_type")
        .single();

      if (error) {
        throw new Error(`Erro ao criar mensagem rápida: ${error.message}`);
      }

      return {
        sucesso: true,
        mensagem: `Atalho ${data.shortcut} criado com sucesso!`,
        atalho: data,
      };
    },
  },
  {
    name: "atualizar_mensagem_rapida",
    description:
      "Edita uma mensagem rápida existente (atalho, nome, conteúdo, pasta ou mídia). Identifique pelo 'id' (UUID) ou pelo 'atalho_atual' (ex: /preco).",
    security: {
      minRole: "manager",
      isWriteAction: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description:
            "ID (UUID) da mensagem rápida a ser atualizada (opcional se atalho_atual for informado).",
        },
        atalho_atual: {
          type: "string",
          description:
            "Atalho atual da mensagem rápida (ex: /preco) para localizá-la caso o ID não seja informado.",
        },
        atalho: {
          type: "string",
          description:
            "Novo comando de atalho (ex: /tabela-2026). A barra '/' é adicionada automaticamente.",
        },
        nome: {
          type: "string",
          description: "Novo título descritivo da mensagem rápida.",
        },
        conteudo: {
          type: "string",
          description:
            "Novo texto padrão da mensagem (suporta variáveis {{cliente}}, {{primeiro_nome}}, {{atendente}}, {{saudacao}}, {{empresa}}, {{unidade}}, etc.).",
        },
        pasta_id: {
          type: "string",
          description:
            'Novo ID (UUID) da pasta. Envie string vazia "" para mover a mensagem para a raiz (sem pasta).',
        },
        media_url: {
          type: "string",
          description:
            'Nova URL pública da mídia anexada. Envie string vazia "" para remover a mídia atual.',
        },
        media_type: {
          type: "string",
          description: "Tipo da mídia anexada: image, video, audio ou document.",
          enum: ["image", "video", "audio", "document"],
        },
      },
    },
    handler: async (args: any, context: McpContext) => {
      const existing = await findQuickMessageForMutation(
        args.id,
        args.atalho_atual,
        context.companyId,
      );

      const updates: {
        shortcut?: string;
        name?: string;
        content?: string;
        folder_id?: string | null;
        media_url?: string | null;
        media_type?: string | null;
      } = {};

      if (args.atalho !== undefined) {
        const cleanShortcut = normalizeShortcut(args.atalho);
        if (cleanShortcut.toLowerCase() !== existing.shortcut.toLowerCase()) {
          await ensureShortcutAvailable(cleanShortcut, context.companyId, existing.id);
        }
        updates.shortcut = cleanShortcut;
      }

      if (args.nome !== undefined) {
        const cleanName = String(args.nome || "").trim();
        updates.name = cleanName || updates.shortcut || existing.shortcut;
      }

      if (args.conteudo !== undefined) {
        const cleanContent = String(args.conteudo || "").trim();
        if (!cleanContent) {
          throw new Error("O conteúdo da mensagem rápida não pode ficar vazio.");
        }
        updates.content = cleanContent;
      }

      if (args.pasta_id !== undefined) {
        if (args.pasta_id === null || String(args.pasta_id).trim() === "") {
          updates.folder_id = null;
        } else {
          updates.folder_id = await validateFolderId(String(args.pasta_id), context.companyId);
        }
      }

      let effectiveMediaUrl = existing.media_url;
      if (args.media_url !== undefined) {
        if (args.media_url === null || String(args.media_url).trim() === "") {
          updates.media_url = null;
          updates.media_type = null;
          effectiveMediaUrl = null;
        } else {
          const validUrl = validateMediaUrl(String(args.media_url));
          updates.media_url = validUrl;
          effectiveMediaUrl = validUrl;
        }
      }

      if (args.media_type !== undefined) {
        if (args.media_type === null || String(args.media_type).trim() === "") {
          updates.media_type = null;
        } else {
          if (!effectiveMediaUrl) {
            throw new Error("Não é possível definir 'media_type' sem uma 'media_url' válida.");
          }
          const mt = String(args.media_type).trim().toLowerCase();
          if (!VALID_MEDIA_TYPES.has(mt)) {
            throw new Error("media_type inválido. Use: image, video, audio ou document.");
          }
          updates.media_type = mt;
        }
      }

      if (Object.keys(updates).length === 0) {
        throw new Error(
          "Informe ao menos um campo para atualizar: atalho, nome, conteudo, pasta_id, media_url ou media_type.",
        );
      }

      const { data, error } = await supabaseAdmin
        .from("quick_messages")
        .update(updates)
        .eq("id", existing.id)
        .eq("company_id", context.companyId)
        .select("id, shortcut, name, content, folder_id, media_url, media_type")
        .single();

      if (error || !data) {
        throw new Error(`Erro ao atualizar mensagem rápida: ${error?.message || "Não encontrada"}`);
      }

      return {
        sucesso: true,
        mensagem: `Mensagem rápida ${data.shortcut} atualizada com sucesso!`,
        atalho: data,
      };
    },
  },
  {
    name: "excluir_mensagem_rapida",
    description:
      "Remove permanentemente uma mensagem rápida da empresa. Identifique pelo 'id' (UUID) ou pelo 'atalho' (ex: /preco).",
    security: {
      minRole: "manager",
      isWriteAction: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description:
            "ID (UUID) da mensagem rápida a ser excluída (opcional se atalho for informado).",
        },
        atalho: {
          type: "string",
          description:
            "Atalho da mensagem rápida (ex: /preco) para localizá-la caso o ID não seja informado.",
        },
      },
    },
    handler: async (args: any, context: McpContext) => {
      const existing = await findQuickMessageForMutation(args.id, args.atalho, context.companyId);

      const { data: deleted, error } = await supabaseAdmin
        .from("quick_messages")
        .delete()
        .eq("id", existing.id)
        .eq("company_id", context.companyId)
        .select("id, shortcut, name")
        .single();

      if (error || !deleted) {
        throw new Error(`Erro ao excluir mensagem rápida: ${error?.message || "Não encontrada"}`);
      }

      return {
        sucesso: true,
        mensagem: `Mensagem rápida ${deleted.shortcut} excluída com sucesso.`,
        mensagem_excluida: deleted,
      };
    },
  },
];
