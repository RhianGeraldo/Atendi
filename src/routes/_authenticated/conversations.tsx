import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useRef, useMemo, useCallback } from "react";
import {
  Filter,
  Search,
  Phone,
  Loader2,
  X,
  Bot,
  AlertTriangle,
  Mail,
  Tag,
  UserCheck,
} from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useMediaQuery } from "@/hooks/use-media-query";
import { ProviderIcon } from "@/components/common/provider-icon";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import { useAuth } from "@/lib/auth-context";
import { getUserDepartmentIds } from "@/lib/permissions";
import { useActiveCompany } from "@/lib/active-company-context";
import { cn } from "@/lib/utils";
import { useUnit } from "@/lib/unit-context";
import { fetchAllPages } from "@/lib/fetch-all-pages";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StartConversationDialog } from "@/components/chat/start-conversation-dialog";
import { AtendiCallsDialer } from "@/components/whatsapp/atendicalls-dialer";

import {
  ConvRow,
  MessageRow,
  Status,
  TabType,
  fetchConversationMessages,
  isGroupConversation,
} from "@/components/chat/conversation-types";
import { ConversationItem } from "@/components/chat/conversation-item";
import { ContactSidebar } from "@/components/chat/contact-sidebar";
import { ChatPanel } from "@/components/chat/chat-panel";
import { EmptyChat } from "@/components/chat/empty-chat";
import { useSlaSettings } from "@/lib/use-sla";
import { calculateConversationSla, buildSlaLastMessage, SLA_SENDER_TYPES } from "@/lib/sla";
import { ProtectedMenuRoute } from "@/components/auth/protected-menu-route";
import { useTeamChat } from "@/components/team-chat/use-team-chat";
import { TeamChannelsSidebar } from "@/components/team-chat/team-channels-sidebar";
import { TeamChatPanel } from "@/components/team-chat/team-chat-panel";
import { ChannelMembersSidebar } from "@/components/team-chat/channel-members-sidebar";
import { CreateChannelDialog } from "@/components/team-chat/create-channel-dialog";
import { NewDirectChatDialog } from "@/components/team-chat/new-direct-chat-dialog";
import { MessageSquare, Users } from "lucide-react";
import { toast } from "sonner";
import { syncMissingWhatsAppGroupsAction } from "@/lib/api/chat.functions";
import { useCopilot } from "@/hooks/use-copilot";

export type { ConvRow, MessageRow, Status, TabType };

export const Route = createFileRoute("/_authenticated/conversations")({
  validateSearch: (search: Record<string, unknown>) => {
    return {
      c: search.c as string | undefined,
      tab: search.tab as "waiting" | "active" | "resolved" | "groups" | undefined,
      mode: search.mode as "clients" | "team" | undefined,
      channelId: search.channelId as string | undefined,
    };
  },
  component: () => (
    <ProtectedMenuRoute menuKey="conversations">
      <ConversationsPage />
    </ProtectedMenuRoute>
  ),
});

function ConversationsPage() {
  const {
    c: searchConvId,
    tab: searchTab,
    mode: searchMode,
    channelId: searchChannelId,
  } = Route.useSearch();
  const navigate = Route.useNavigate();
  const qc = useQueryClient();
  const { setScreenContext } = useCopilot();
  const isDesktop = useMediaQuery("(min-width: 768px)");
  const [tab, setTab] = useState<TabType>(searchTab || "waiting");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(searchConvId || null);

  const handleCloseChat = () => {
    setSelectedId(null);
    setLastSelectedConv(null);
    navigate({ search: (prev: any) => ({ ...prev, c: undefined }) });
  };

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(search);
    }, 400);
    return () => clearTimeout(handler);
  }, [search]);

  const [showSidebar, setShowSidebar] = useState(() => {
    if (typeof window !== "undefined") {
      return window.innerWidth >= 768;
    }
    return true;
  });

  // Garante que o Live Sales Coach abra a sidebar lateral automaticamente quando acionado
  useEffect(() => {
    const handleOpenLiveSales = () => {
      setShowSidebar(true);
    };
    window.addEventListener("open-live-sales", handleOpenLiveSales);
    return () => window.removeEventListener("open-live-sales", handleOpenLiveSales);
  }, []);

  const [showTeamSidebar, setShowTeamSidebar] = useState(false);
  const { selectedUnitId } = useUnit();
  const [instanceFilter, setInstanceFilter] = useState<string>("all");
  const [lastSelectedConv, setLastSelectedConv] = useState<ConvRow | null>(null);

  const { profile } = useAuth();
  const { activeCompanyId } = useActiveCompany();
  const isAdmin = profile?.role === "admin_company" || profile?.role === "super_admin";
  const [dialerOpen, setDialerOpen] = useState(false);
  const [departmentFilter, setDepartmentFilter] = useState<string>("all");
  const [agentFilter, setAgentFilter] = useState<string>("all");
  const { slaSettings } = useSlaSettings();
  const [slaFilter, setSlaFilter] = useState<"all" | "breached" | "warning" | "ok">("all");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [aiFilter, setAiFilter] = useState<"all" | "active" | "human">("all");
  const [channelFilter, setChannelFilter] = useState<"all" | "whatsapp" | "instagram" | "messenger">(
    "all",
  );
  const [tagFilter, setTagFilter] = useState<string>("all");
  const [contactTypeFilter, setContactTypeFilter] = useState<"all" | "lead" | "client">("all");
  const [radarOnly, setRadarOnly] = useState(false);
  const [filtersPopoverOpen, setFiltersPopoverOpen] = useState(false);

  // Persistência dos filtros por usuário + empresa (permanecem até serem limpos)
  const filterStorageKey =
    profile?.id && activeCompanyId
      ? `atendi_conv_filters_${profile.id}_${activeCompanyId}`
      : null;
  const loadedFilterKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!filterStorageKey || typeof window === "undefined") return;
    if (loadedFilterKeyRef.current === filterStorageKey) return;
    loadedFilterKeyRef.current = filterStorageKey;

    try {
      const raw = localStorage.getItem(filterStorageKey);
      if (!raw) {
        setInstanceFilter("all");
        setDepartmentFilter("all");
        setAgentFilter("all");
        setSlaFilter("all");
        setUnreadOnly(false);
        setAiFilter("all");
        setChannelFilter("all");
        setTagFilter("all");
        setContactTypeFilter("all");
        setRadarOnly(false);
        return;
      }
      const saved = JSON.parse(raw);
      if (typeof saved.instanceFilter === "string") setInstanceFilter(saved.instanceFilter);
      if (typeof saved.departmentFilter === "string") setDepartmentFilter(saved.departmentFilter);
      if (typeof saved.agentFilter === "string") setAgentFilter(saved.agentFilter);
      if (["all", "breached", "warning", "ok"].includes(saved.slaFilter)) {
        setSlaFilter(saved.slaFilter);
      }
      if (typeof saved.unreadOnly === "boolean") setUnreadOnly(saved.unreadOnly);
      if (["all", "active", "human"].includes(saved.aiFilter)) setAiFilter(saved.aiFilter);
      if (["all", "whatsapp", "instagram", "messenger"].includes(saved.channelFilter)) {
        setChannelFilter(saved.channelFilter);
      }
      if (typeof saved.tagFilter === "string") setTagFilter(saved.tagFilter);
      if (["all", "lead", "client"].includes(saved.contactTypeFilter)) {
        setContactTypeFilter(saved.contactTypeFilter);
      }
      if (typeof saved.radarOnly === "boolean") setRadarOnly(saved.radarOnly);
      if (
        !searchTab &&
        ["waiting", "active", "resolved", "groups"].includes(saved.tab)
      ) {
        setTab(saved.tab);
      }
    } catch {
      // ignora JSON corrompido
    }
  }, [filterStorageKey, searchTab]);

  useEffect(() => {
    if (!filterStorageKey || typeof window === "undefined") return;
    if (loadedFilterKeyRef.current !== filterStorageKey) return;

    try {
      localStorage.setItem(
        filterStorageKey,
        JSON.stringify({
          instanceFilter,
          departmentFilter,
          agentFilter,
          slaFilter,
          unreadOnly,
          aiFilter,
          channelFilter,
          tagFilter,
          contactTypeFilter,
          radarOnly,
          tab,
        }),
      );
    } catch {
      // ignora erro de quota
    }
  }, [
    filterStorageKey,
    instanceFilter,
    departmentFilter,
    agentFilter,
    slaFilter,
    unreadOnly,
    aiFilter,
    channelFilter,
    tagFilter,
    contactTypeFilter,
    radarOnly,
    tab,
  ]);

  const clearAllFilters = useCallback(() => {
    setInstanceFilter("all");
    setDepartmentFilter("all");
    setAgentFilter("all");
    setSlaFilter("all");
    setUnreadOnly(false);
    setAiFilter("all");
    setChannelFilter("all");
    setTagFilter("all");
    setContactTypeFilter("all");
    setRadarOnly(false);
  }, []);

  // Ciclo de atualização de 30s para re-calcular SLA ao vivo
  const [slaTick, setSlaTick] = useState(0);
  useEffect(() => {
    if (!slaSettings?.enabled) return;
    const interval = setInterval(() => {
      setSlaTick((t) => t + 1);
    }, 30000);
    return () => clearInterval(interval);
  }, [slaSettings?.enabled]);

  // Estados do Chat da Equipe (Multiunidades)
  const [chatMode, setChatMode] = useState<"clients" | "team">(
    searchMode === "team" || searchChannelId ? "team" : "clients",
  );
  const [selectedTeamChannelId, setSelectedTeamChannelId] = useState<string | null>(
    searchChannelId || null,
  );
  const [createChannelOpen, setCreateChannelOpen] = useState(false);
  const [newDirectChatOpen, setNewDirectChatOpen] = useState(false);

  // Sincroniza o modo de chat e canal quando a URL mudar (ex: clique em notificações de clientes ou equipe)
  useEffect(() => {
    if (searchMode === "team" || searchChannelId) {
      setChatMode("team");
      if (searchChannelId && searchChannelId !== selectedTeamChannelId) {
        setSelectedTeamChannelId(searchChannelId);
      }
    } else if (searchMode === "clients" || searchConvId) {
      setChatMode("clients");
    }
  }, [searchMode, searchChannelId, searchConvId, selectedTeamChannelId]);

  const teamChat = useTeamChat(selectedTeamChannelId, {
    onSelectChannel: (cid) => {
      setChatMode("team");
      setSelectedTeamChannelId(cid);
      navigate({
        search: (prev: any) => ({ ...prev, mode: "team", channelId: cid, c: undefined }),
      });
    },
  });

  // Seleciona o primeiro canal por padrão no desktop ao entrar no modo equipe
  useEffect(() => {
    if (
      isDesktop &&
      chatMode === "team" &&
      !selectedTeamChannelId &&
      teamChat.channels.length > 0
    ) {
      const firstChannelId = teamChat.channels[0].id;
      setSelectedTeamChannelId(firstChannelId);
      navigate({
        search: (prev: any) => ({ ...prev, mode: "team", channelId: firstChannelId }),
      });
    }
  }, [isDesktop, chatMode, selectedTeamChannelId, teamChat.channels, navigate]);

  // Marca canal como lido ao selecionar
  useEffect(() => {
    if (selectedTeamChannelId) {
      teamChat.markAsRead(selectedTeamChannelId);
    }
  }, [selectedTeamChannelId, teamChat.markAsRead]);

  const currentTeamChannel = useMemo(() => {
    return teamChat.channels.find((c) => c.id === selectedTeamChannelId) || null;
  }, [teamChat.channels, selectedTeamChannelId]);

  const { data: myUnits } = useQuery({
    queryKey: ["my_units_filter", profile?.id],
    queryFn: async () => {
      if (!profile?.id) return [];
      const { data } = await supabase
        .from("user_units")
        .select("unit_id")
        .eq("user_id", profile.id);
      return data?.map((u: any) => u.unit_id) || [];
    },
    enabled: !!profile?.id && !isAdmin,
  });

  // Escopo de unidade para não-admins: suas unidades + a Rede (unit_id nulo) se tiver acesso à Matriz/Rede
  const applyUnitScope = <Q extends { in: any; or: any; eq: any }>(query: Q): Q => {
    if (isAdmin) return query;
    const allowedUnitIds = myUnits || [];
    if (profile?.has_matriz_access) {
      const parts = ["unit_id.is.null"];
      if (allowedUnitIds.length > 0) parts.push(`unit_id.in.(${allowedUnitIds.join(",")})`);
      return query.or(parts.join(","));
    }
    if (allowedUnitIds.length > 0) return query.in("unit_id", allowedUnitIds);
    return query.eq("unit_id", "00000000-0000-0000-0000-000000000000");
  };

  // Mesma regra do RLS: conversa de unidade exige vínculo; conversa da Rede exige acesso à Matriz/Rede
  const canAccessConvScope = (unitId: string | null | undefined) => {
    if (isAdmin) return true;
    if (!unitId) return Boolean(profile?.has_matriz_access);
    return (myUnits || []).includes(unitId);
  };

  const { data: instances } = useQuery({
    queryKey: [
      "whatsapp_instances_filter",
      activeCompanyId,
      selectedUnitId,
      profile?.id,
      profile?.role,
      profile?.department_id,
      profile?.department_ids?.join(",") || "",
      myUnits?.join(","),
    ],
    queryFn: async () => {
      if (!activeCompanyId) return [];
      let query = supabase
        .from("whatsapp_instances")
        .select(
          "id, name, instance_name, provider, network, unit_id, department_id, units(id, name, color), departments(id, name)",
        )
        .eq("company_id", activeCompanyId);

      if (selectedUnitId && selectedUnitId !== "all") {
        query = query.eq("unit_id", selectedUnitId);
      } else {
        query = applyUnitScope(query);
      }

      // Se não for super admin nem admin da empresa, restringe aos departamentos do usuário ou gerais
      if (!isAdmin) {
        const userDeptIds = getUserDepartmentIds(profile);
        if (userDeptIds.length > 0) {
          query = query.or(`department_id.in.(${userDeptIds.join(",")}),department_id.is.null`);
        } else {
          query = query.is("department_id", null);
        }
      }

      const { data, error } = await query;
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!activeCompanyId,
  });

  const { data: departments } = useQuery({
    queryKey: ["departments_filter", activeCompanyId],
    queryFn: async () => {
      if (!activeCompanyId) return [];
      const { data, error } = await supabase
        .from("departments")
        .select("id, name")
        .eq("company_id", activeCompanyId)
        .order("name", { ascending: true });
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!activeCompanyId,
  });

  const { data: agents } = useQuery({
    queryKey: ["agents_filter", activeCompanyId, selectedUnitId],
    queryFn: async () => {
      if (!activeCompanyId) return [];
      const { data, error } = await supabase
        .from("profiles")
        .select("id, name, active, role, has_matriz_access, user_units(unit_id)")
        .eq("company_id", activeCompanyId)
        .eq("active", true)
        .order("name", { ascending: true });

      if (error) throw error;

      let list = (data ?? []) as any[];
      if (selectedUnitId && selectedUnitId !== "all") {
        list = list.filter(
          (a: any) =>
            a.role === "admin_company" ||
            a.role === "super_admin" ||
            (selectedUnitId === "matriz"
              ? a.has_matriz_access
              : a.user_units?.some((uu: any) => uu.unit_id === selectedUnitId)),
        );
      }
      return list;
    },
    enabled: !!activeCompanyId,
  });

  const { data: companyLabels = [] } = useQuery({
    queryKey: ["labels_filter", activeCompanyId],
    queryFn: async () => {
      if (!activeCompanyId) return [];
      const { data, error } = await supabase
        .from("labels")
        .select("id, name, color")
        .eq("company_id", activeCompanyId)
        .order("name", { ascending: true });
      if (error) throw error;
      return (data ?? []) as Array<{ id: string; name: string; color: string | null }>;
    },
    enabled: !!activeCompanyId,
  });

  const PAGE_SIZE = 20;

  type ConversationsQueryFilters = {
    companyId: string | null | undefined;
    tab: TabType;
    unitId: string | null | undefined;
    userId: string | undefined;
    role: string | undefined;
    departmentId: string | null | undefined;
    departmentIds: string;
    search: string;
    instanceFilter: string;
    departmentFilter: string;
    agentFilter: string;
    unreadOnly: boolean;
    aiFilter: "all" | "active" | "human";
    channelFilter: "all" | "whatsapp" | "instagram" | "messenger";
    tagFilter: string;
    contactTypeFilter: "all" | "lead" | "client";
    radarOnly: boolean;
    instancesKey: string | undefined;
    myUnitsKey: string | undefined;
  };

  const conversationsFilters: ConversationsQueryFilters = useMemo(
    () => ({
      companyId: activeCompanyId,
      tab,
      unitId: selectedUnitId,
      userId: profile?.id,
      role: profile?.role,
      departmentId: profile?.department_id,
      departmentIds: profile?.department_ids?.join(",") || "",
      search: debouncedSearch,
      instanceFilter,
      departmentFilter,
      agentFilter,
      unreadOnly,
      aiFilter,
      channelFilter,
      tagFilter,
      contactTypeFilter,
      radarOnly,
      instancesKey: instances?.map((i: any) => i.id).join(","),
      myUnitsKey: myUnits?.join(","),
    }),
    [
      activeCompanyId,
      tab,
      selectedUnitId,
      profile?.id,
      profile?.role,
      profile?.department_id,
      profile?.department_ids,
      debouncedSearch,
      instanceFilter,
      departmentFilter,
      agentFilter,
      unreadOnly,
      aiFilter,
      channelFilter,
      tagFilter,
      contactTypeFilter,
      radarOnly,
      instances,
      myUnits,
    ],
  );

  const {
    data: conversationsData,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetching: isConvFetching,
  } = useInfiniteQuery({
    queryKey: ["conversations", conversationsFilters] as const,
    initialPageParam: 0,
    queryFn: async ({ pageParam = 0 }) => {
      const from = pageParam as number;
      const to = from + PAGE_SIZE - 1;

      const selectString =
        "id, channel, remote_id, status, last_message_at, started_at, tags, unread_count, last_message_preview, department_id, assigned_agent_id, unit_id, whatsapp_instance_id, current_session_id, ai_active, ai_agent_id, radar_status, radar_last_alert_at, contact:contacts!inner(id,name,phone,email,avatar_url:profile_picture_url,tags,instagram_username,whatsapp_lid,instagram_id,company_id,is_blocked,source,source_details,unit_id,contact_type,became_client_at), department:departments(name), assigned_agent:profiles!conversations_assigned_agent_id_fkey(name), ai_agent:ai_agents(name), unit:units(name,color,custom_variables), whatsapp_instance:whatsapp_instances(name)";

      // Mesmos filtros para a página e para as conversas esperando resposta
      const buildQuery = () => {
        let query = supabase.from("conversations").select(selectString);

        if (activeCompanyId) {
          query = query.eq("contact.company_id", activeCompanyId);
        }
        query = query.not("contact.is_blocked", "is", true);

        if (selectedUnitId === "matriz") {
          query = query.is("unit_id", null);
        } else if (selectedUnitId && selectedUnitId !== "all") {
          query = query.eq("unit_id", selectedUnitId);
        } else {
          query = applyUnitScope(query);
        }

        if (instanceFilter && instanceFilter !== "all") {
          query = query.eq("whatsapp_instance_id", instanceFilter);
        }

        if (departmentFilter && departmentFilter !== "all") {
          query = query.eq("department_id", departmentFilter);
        }

        if (agentFilter && agentFilter !== "all") {
          if (agentFilter === "unassigned") {
            query = query.is("assigned_agent_id", null);
          } else {
            query = query.eq("assigned_agent_id", agentFilter);
          }
        }

        if (unreadOnly) {
          query = query.gt("unread_count", 0);
        }

        if (aiFilter === "active") {
          query = query.eq("ai_active", true);
        } else if (aiFilter === "human") {
          query = query.not("ai_active", "is", true);
        }

        if (channelFilter && channelFilter !== "all") {
          query = query.eq("channel", channelFilter);
        }

        if (tagFilter && tagFilter !== "all") {
          query = query.contains("contact.tags", [tagFilter]);
        }

        if (contactTypeFilter && contactTypeFilter !== "all") {
          query = query.eq("contact.contact_type", contactTypeFilter);
        }

        if (radarOnly) {
          query = query.eq("radar_status", "active");
        }

        if (debouncedSearch) {
          query = query.or(
            `name.ilike.%${debouncedSearch}%,phone.ilike.%${debouncedSearch}%,whatsapp_lid.ilike.%${debouncedSearch}%`,
            {
              foreignTable: "contact",
            },
          );
        }

        if (tab === "groups") {
          query = query.or("phone.like.120363%,phone.like.%-%,phone.like.%@g.us%", {
            foreignTable: "contact",
          });
        } else {
          // Exclui grupos já no SQL para que grupos não consumam slots da paginação de 20 itens
          query = query.or("remote_id.is.null,remote_id.not.like.%@g.us%");
          query = query.or(
            "phone.is.null,and(phone.not.like.120363%,phone.not.like.%@g.us%)",
            { foreignTable: "contact" },
          );
        }

        // Server-side status filter for non-group tabs
        const userDeptIds = getUserDepartmentIds(profile);
        const deptInFilter = userDeptIds.length > 0 ? `department_id.in.(${userDeptIds.join(",")})` : null;

        if (tab === "waiting") {
          query = query.eq("status", "waiting");
          if (profile?.role !== "admin_company" && profile?.role !== "super_admin") {
            if (deptInFilter) {
              query = query.or(
                `assigned_agent_id.eq.${profile?.id},and(assigned_agent_id.is.null,or(${deptInFilter},department_id.is.null))`,
              );
            } else {
              query = query.or(
                `assigned_agent_id.eq.${profile?.id},and(assigned_agent_id.is.null,department_id.is.null)`,
              );
            }
          }
        } else if (tab === "active" || tab === "resolved") {
          query = query.eq("status", tab);
          if (profile?.role === "manager") {
            if (tab === "active") {
              if (deptInFilter) {
                query = query.or(
                  `${deptInFilter},department_id.is.null,assigned_agent_id.eq.${profile.id}`,
                );
              } else {
                query = query.or(`assigned_agent_id.eq.${profile.id},department_id.is.null`);
              }
            } else {
              if (deptInFilter) {
                query = query.or(`${deptInFilter},assigned_agent_id.eq.${profile.id}`);
              } else {
                query = query.or(`assigned_agent_id.eq.${profile.id},department_id.is.null`);
              }
            }
          } else if (profile?.role !== "admin_company" && profile?.role !== "super_admin") {
            if (tab === "active") {
              // Em andamento: atendente vê conversas atribuídas a ele OU sem atendente (ex: disparos/outbound) do seu depto/geral
              if (deptInFilter) {
                query = query.or(
                  `assigned_agent_id.eq.${profile?.id},and(assigned_agent_id.is.null,or(${deptInFilter},department_id.is.null))`,
                );
              } else {
                query = query.or(
                  `assigned_agent_id.eq.${profile?.id},and(assigned_agent_id.is.null,department_id.is.null)`,
                );
              }
            } else {
              query = query.eq("assigned_agent_id", profile?.id ?? "");
            }
          }
        }

        return query;
      };

      const { data, error } = await buildQuery()
        .order("last_message_at", { ascending: false })
        .range(from, to);
      if (error) throw error;

      let rows = (data ?? []) as unknown as ConvRow[];

      // Prioridade de atendimento: traz na primeira página as conversas mais críticas que aguardam resposta
      // Filtra em lotes via buildQuery() antes de aplicar o teto de 30, para que grupos ou conversas
      // de outra aba/atendente não consumam o limite e escondam atendimentos prioritários da aba atual.
      if (from === 0 && activeCompanyId && tab !== "groups" && tab !== "resolved") {
        const { data: awaiting, error: awaitingErr } = await (supabase as any).rpc(
          "conversations_awaiting_reply",
          {
            p_company_id: activeCompanyId,
            p_unit_id:
              selectedUnitId && selectedUnitId !== "all" && selectedUnitId !== "matriz"
                ? selectedUnitId
                : null,
          },
        );
        if (awaitingErr) {
          console.warn("[conversations] Erro ao buscar conversas esperando resposta:", awaitingErr);
        } else {
          const pageIds = new Set(rows.map((c) => c.id));
          const awaitingSorted = (
            (awaiting ?? []) as {
              conversation_id: string;
              last_contact_message_at?: string;
            }[]
          ).sort((a, b) => {
            const ta = a.last_contact_message_at
              ? new Date(a.last_contact_message_at).getTime()
              : 0;
            const tb = b.last_contact_message_at
              ? new Date(b.last_contact_message_at).getTime()
              : 0;
            return ta - tb; // Quem aguarda há mais tempo primeiro
          });

          const allMissing = awaitingSorted
            .map((a) => a.conversation_id)
            .filter((id) => !pageIds.has(id));

          const collectedExtra: ConvRow[] = [];
          const PRIORITY_LIMIT = 30;
          const CHUNK_SIZE = 100;
          const MAX_SCAN = 500;

          for (
            let i = 0;
            i < Math.min(allMissing.length, MAX_SCAN) && collectedExtra.length < PRIORITY_LIMIT;
            i += CHUNK_SIZE
          ) {
            const chunk = allMissing.slice(i, i + CHUNK_SIZE);
            const { data: extra, error: extraErr } = await buildQuery().in("id", chunk);
            if (!extraErr && extra && extra.length > 0) {
              const filteredExtra = (extra as unknown as ConvRow[]).filter(
                (c) => !isGroupConversation(c),
              );
              for (const item of filteredExtra) {
                collectedExtra.push(item);
                if (collectedExtra.length >= PRIORITY_LIMIT) break;
              }
            }
          }

          if (collectedExtra.length > 0) {
            rows = rows.concat(collectedExtra);
          }
        }
      }

      // Client-side: separate groups from regular convs
      if (tab === "groups") {
        rows = rows.filter(isGroupConversation);
      } else {
        // Exclude groups from all other tabs
        rows = rows.filter((c) => !isGroupConversation(c));
      }

      // Deduplicate by contact (phone or id) + instance to ensure no duplicate cards appear
      const seen = new Set<string>();
      rows = rows.filter((c) => {
        const contactIdentifier = c.contact?.phone || c.contact?.id || "no-contact";
        const key = `${contactIdentifier}__${c.whatsapp_instance_id ?? "no-instance"}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      // Carrega a última mensagem externa em lote (1 única requisição rápida em vez de N requisições)
      if (rows.length > 0) {
        const convIds = rows.map((c) => c.id);
        const { data: recentMsgs } = await supabase
          .from("messages")
          .select("conversation_id, sender_type, created_at, is_internal")
          .in("conversation_id", convIds)
          .eq("is_internal", false)
          .in("sender_type", [...SLA_SENDER_TYPES])
          .order("created_at", { ascending: false })
          .limit(convIds.length * 15);

        // Agrupa mensagens por conversa para identificar o turno contínuo sem resposta
        const msgsByConv = new Map<string, Array<{ sender_type: string; created_at: string }>>();
        if (recentMsgs) {
          for (const msg of recentMsgs) {
            if (!msg.conversation_id) continue;
            const arr = msgsByConv.get(msg.conversation_id);
            if (!arr) {
              msgsByConv.set(msg.conversation_id, [
                { sender_type: msg.sender_type, created_at: msg.created_at },
              ]);
            } else if (arr.length < 5) {
              arr.push({ sender_type: msg.sender_type, created_at: msg.created_at });
            }
          }
        }

        // O limite do lote é dividido entre as conversas: uma muito movimentada pode deixar outras
        // sem nenhuma mensagem carregada. Essas são buscadas em uma única requisição agrupada.
        const missingIds = convIds.filter((id) => !msgsByConv.has(id));
        if (missingIds.length > 0) {
          const { data: extraMsgs } = await supabase
            .from("messages")
            .select("conversation_id, sender_type, created_at")
            .in("conversation_id", missingIds)
            .eq("is_internal", false)
            .in("sender_type", [...SLA_SENDER_TYPES])
            .order("created_at", { ascending: false })
            .limit(missingIds.length * 10);

          if (extraMsgs) {
            for (const m of extraMsgs) {
              if (!m.conversation_id) continue;
              const arr = msgsByConv.get(m.conversation_id);
              if (!arr) {
                msgsByConv.set(m.conversation_id, [
                  { sender_type: m.sender_type, created_at: m.created_at },
                ]);
              } else if (arr.length < 5) {
                arr.push({ sender_type: m.sender_type, created_at: m.created_at });
              }
            }
          }
        }

        rows = rows.map((c) => {
          const slaLast = buildSlaLastMessage(msgsByConv.get(c.id));
          return { ...c, last_message: slaLast ? [slaLast] : [] };
        });
      }

      return { rows, rawCount: (data ?? []).length };
    },
    getNextPageParam: (lastPage, allPages) =>
      lastPage.rawCount === PAGE_SIZE ? allPages.length * PAGE_SIZE : undefined,
    enabled: !!profile && (isAdmin || instances !== undefined),
  });

  const conversations = useMemo(() => {
    // A primeira página já traz quem espera resposta: a mesma conversa pode vir de novo depois
    const seen = new Set<string>();
    return (
      conversationsData?.pages.flatMap((p) => {
        const rows = Array.isArray(p) ? p : p?.rows;
        return (rows ?? []).filter((c) => {
          if (!c || seen.has(c.id)) return false;
          seen.add(c.id);
          return true;
        });
      }) ?? []
    );
  }, [conversationsData]);

  const handleTabChange = useCallback(
    (newTab: TabType) => {
      setTab(newTab);
      navigate({ search: (prev: any) => ({ ...prev, tab: newTab }) });
    },
    [navigate],
  );

  useEffect(() => {
    if (searchTab && searchTab !== tab) {
      setTab(searchTab as TabType);
    }
  }, [searchTab]);

  useEffect(() => {
    if (searchConvId && searchConvId !== selectedId) {
      setSelectedId(searchConvId);
      supabase
        .from("notifications" as any)
        .update({ is_read: true })
        .in("link", [`/conversations?c=${searchConvId}`, `/conversations?id=${searchConvId}`])
        .eq("is_read", false)
        .then(() => {});
    }
  }, [searchConvId, selectedId]);

  // Consulta direta da conversa selecionada caso ela não esteja na primeira página ou aba atual da lista
  const { data: directSelectedConv, isLoading: isLoadingDirectConv } = useQuery({
    queryKey: ["direct-conversation", selectedId, myUnits?.join(",")],
    enabled: !!selectedId && !!profile && (isAdmin || myUnits !== undefined),
    queryFn: async () => {
      if (!selectedId) return null;
      const selectString =
        "id, channel, remote_id, status, last_message_at, started_at, tags, unread_count, last_message_preview, department_id, assigned_agent_id, unit_id, whatsapp_instance_id, current_session_id, ai_active, ai_agent_id, radar_status, radar_last_alert_at, contact:contacts!inner(id,name,phone,email,avatar_url:profile_picture_url,tags,instagram_username,whatsapp_lid,instagram_id,company_id,is_blocked,source,source_details,unit_id,contact_type,became_client_at), department:departments(name), assigned_agent:profiles!conversations_assigned_agent_id_fkey(name), ai_agent:ai_agents(name), unit:units(name,color,custom_variables), whatsapp_instance:whatsapp_instances(name)";
      const { data, error } = await supabase
        .from("conversations")
        .select(selectString)
        .eq("id", selectedId)
        .maybeSingle();

      if (error || !data) return null;
      if (!canAccessConvScope((data as any).unit_id)) return null;

      const { data: recentDirectMsgs } = await supabase
        .from("messages")
        .select("sender_type, created_at, is_internal")
        .eq("conversation_id", selectedId)
        .eq("is_internal", false)
        .in("sender_type", [...SLA_SENDER_TYPES])
        .order("created_at", { ascending: false })
        .limit(5);

      // Mesma regra da lista
      const lastMsgFormatted = buildSlaLastMessage(recentDirectMsgs);

      return {
        ...data,
        last_message: lastMsgFormatted ? [lastMsgFormatted] : [],
      } as unknown as ConvRow;
    },
    staleTime: 30 * 1000,
  });

  // Sincroniza a aba apenas na carga inicial se o usuário abriu a página diretamente via link com parâmetro "c" e sem "tab"
  useEffect(() => {
    if (directSelectedConv && selectedId === directSelectedConv.id) {
      const isGroup = isGroupConversation(directSelectedConv);
      const convTab = isGroup ? "groups" : (directSelectedConv.status as TabType);
      if (convTab && searchConvId && !searchTab) {
        setTab(convTab);
      }
    }
  }, [directSelectedConv?.id, selectedId, searchConvId, searchTab]);

  type UnreadCountsQueryFilters = {
    companyId: string | null | undefined;
    unitId: string | null | undefined;
    userId: string | undefined;
    departmentId: string | null | undefined;
    departmentIds: string;
    instanceFilter: string;
    search: string;
    departmentFilter: string;
    agentFilter: string;
    slaFilter: "all" | "breached" | "warning" | "ok";
    slaTick: number;
    unreadOnly: boolean;
    aiFilter: "all" | "active" | "human";
    channelFilter: "all" | "whatsapp" | "instagram" | "messenger";
    tagFilter: string;
    contactTypeFilter: "all" | "lead" | "client";
    radarOnly: boolean;
    instancesKey: string | undefined;
    myUnitsKey: string | undefined;
  };

  const unreadCountsFilters: UnreadCountsQueryFilters = useMemo(
    () => ({
      companyId: activeCompanyId,
      unitId: selectedUnitId,
      userId: profile?.id,
      departmentId: profile?.department_id,
      departmentIds: profile?.department_ids?.join(",") || "",
      instanceFilter,
      search: debouncedSearch,
      departmentFilter,
      agentFilter,
      slaFilter,
      slaTick: slaFilter !== "all" ? slaTick : 0,
      unreadOnly,
      aiFilter,
      channelFilter,
      tagFilter,
      contactTypeFilter,
      radarOnly,
      instancesKey: instances?.map((i: any) => i.id).join(","),
      myUnitsKey: myUnits?.join(","),
    }),
    [
      activeCompanyId,
      selectedUnitId,
      profile?.id,
      profile?.department_id,
      profile?.department_ids,
      instanceFilter,
      debouncedSearch,
      departmentFilter,
      agentFilter,
      slaFilter,
      slaTick,
      unreadOnly,
      aiFilter,
      channelFilter,
      tagFilter,
      contactTypeFilter,
      radarOnly,
      instances,
      myUnits,
    ],
  );

  const unreadCountsQueryKey = useMemo(
    () => ["unread-counts", unreadCountsFilters] as const,
    [unreadCountsFilters],
  );

  const { data: unreadCounts } = useQuery({
    queryKey: unreadCountsQueryKey,
    staleTime: 60 * 1000,
    refetchOnWindowFocus: false,
    placeholderData: (previousData) => previousData,
    queryFn: async () => {
      const counts = {
        waiting: { total: 0, unread: 0 },
        active: { total: 0, unread: 0 },
        resolved: { total: 0, unread: 0 },
        groups: { total: 0, unread: 0 },
      };

      if (!activeCompanyId) return counts;

      const hasExtendedFilters =
        slaFilter !== "all" ||
        unreadOnly ||
        aiFilter !== "all" ||
        channelFilter !== "all" ||
        tagFilter !== "all" ||
        contactTypeFilter !== "all" ||
        radarOnly;

      // 1. Tenta consulta agregada rápida (RPC) no banco quando não há filtros estendidos ativos
      if (!hasExtendedFilters) {
        try {
          const effectiveUnitUuid =
            selectedUnitId && selectedUnitId !== "all" && selectedUnitId !== "matriz"
              ? selectedUnitId
              : null;
          const { data: rpcData, error: rpcErr } = await (supabase as any).rpc(
            "get_conversation_tab_counts",
            {
              p_company_id: activeCompanyId,
              p_unit_id: effectiveUnitUuid,
              p_instance_id: instanceFilter && instanceFilter !== "all" ? instanceFilter : null,
              p_department_id:
                departmentFilter && departmentFilter !== "all" ? departmentFilter : null,
              p_agent_id: agentFilter && agentFilter !== "all" ? agentFilter : null,
              p_search: debouncedSearch ? debouncedSearch.trim() : null,
              p_user_id: !isAdmin ? profile?.id : null,
            },
          );
          if (!rpcErr && rpcData && typeof rpcData === "object" && "waiting" in rpcData) {
            return rpcData as typeof counts;
          }
        } catch (e) {
          console.warn(
            "[Conversations] Falha na RPC get_conversation_tab_counts, fallback manual:",
            e,
          );
        }
      }

      // Quando há filtro de SLA ativo, busca via RPC rápida apenas as conversas que estão aguardando resposta
      const awaitingSlaMap = new Map<string, string>();
      if (slaFilter !== "all") {
        const { data: awaiting } = await (supabase as any).rpc("conversations_awaiting_reply", {
          p_company_id: activeCompanyId,
          p_unit_id: selectedUnitId && selectedUnitId !== "all" ? selectedUnitId : null,
        });
        for (const row of (awaiting ?? []) as Array<{
          conversation_id: string;
          last_contact_message_at?: string;
        }>) {
          if (row.conversation_id) {
            awaitingSlaMap.set(row.conversation_id, row.last_contact_message_at || "");
          }
        }
        if (awaitingSlaMap.size === 0) {
          return counts;
        }
      }

      let selectString =
        "id, channel, remote_id, status, unread_count, started_at, last_message_at, last_message_preview, department_id, assigned_agent_id, whatsapp_instance_id, contact:contacts!inner(id, phone, name, company_id, is_blocked), unit_id";

      if (debouncedSearch) {
        selectString = selectString.replace("contact:contacts(", "contact:contacts!inner(");
      }

      // A empresa passa de 1.000 conversas (limite por consulta do banco): sem as páginas, só
      // as mais recentes eram contadas e as antigas em Aguardando ficavam fora do número da aba
      const build = () => {
        let query = supabase
          .from("conversations")
          .select(selectString)
          // Ordem fixa entre as páginas: por last_message_at, uma conversa que recebe mensagem
          // no meio da leitura muda de página e podia ficar fora da contagem
          .order("id", { ascending: true });

        if (activeCompanyId) {
          query = query.eq("contact.company_id", activeCompanyId);
        }
        query = query.not("contact.is_blocked", "is", true);

        if (selectedUnitId === "matriz") {
          query = query.is("unit_id", null);
        } else if (selectedUnitId && selectedUnitId !== "all") {
          query = query.eq("unit_id", selectedUnitId);
        } else {
          query = applyUnitScope(query);
        }

        if (instanceFilter && instanceFilter !== "all") {
          query = query.eq("whatsapp_instance_id", instanceFilter);
        }

        if (departmentFilter && departmentFilter !== "all") {
          query = query.eq("department_id", departmentFilter);
        }

        if (agentFilter && agentFilter !== "all") {
          if (agentFilter === "unassigned") {
            query = query.is("assigned_agent_id", null);
          } else {
            query = query.eq("assigned_agent_id", agentFilter);
          }
        }

        if (unreadOnly) {
          query = query.gt("unread_count", 0);
        }

        if (aiFilter === "active") {
          query = query.eq("ai_active", true);
        } else if (aiFilter === "human") {
          query = query.not("ai_active", "is", true);
        }

        if (channelFilter && channelFilter !== "all") {
          query = query.eq("channel", channelFilter);
        }

        if (tagFilter && tagFilter !== "all") {
          query = query.contains("contact.tags", [tagFilter]);
        }

        if (contactTypeFilter && contactTypeFilter !== "all") {
          query = query.eq("contact.contact_type", contactTypeFilter);
        }

        if (radarOnly) {
          query = query.eq("radar_status", "active");
        }

        if (slaFilter !== "all") {
          query = query
            .in("status", ["waiting", "active"])
            .in("id", Array.from(awaitingSlaMap.keys()));
        }

        if (debouncedSearch) {
          query = query.or(
            `name.ilike.%${debouncedSearch}%,phone.ilike.%${debouncedSearch}%,whatsapp_lid.ilike.%${debouncedSearch}%`,
            {
              foreignTable: "contact",
            },
          );
        }
        return query;
      };

      try {
        const { data, error } = await fetchAllPages(build);
        if (error) {
          console.warn("[Conversations] unread-counts query warning:", error);
          const cached = qc.getQueryData<typeof counts>(unreadCountsQueryKey);
          return cached || counts;
        }

        const waitingSeen = new Set<string>();
        const activeSeen = new Set<string>();
        const resolvedSeen = new Set<string>();
        const groupsSeen = new Set<string>();

        (data || []).forEach((c) => {
          if (
            instanceFilter &&
            instanceFilter !== "all" &&
            c.whatsapp_instance_id !== instanceFilter
          ) {
            return;
          }

          if (slaFilter !== "all") {
            const waitingAt = awaitingSlaMap.get(c.id) || c.last_message_at || c.started_at;
            const sla = calculateConversationSla(c as unknown as ConvRow, slaSettings, {
              sender_type: "contact",
              created_at: waitingAt,
              waiting_since: waitingAt,
              is_internal: false,
            });
            if (!sla.isWaiting || sla.status !== slaFilter) {
              return;
            }
          }

          const contactIdentifier =
            (c.contact as any)?.phone || (c.contact as any)?.id || "no-contact";
          const dedupKey = `${contactIdentifier}__${c.whatsapp_instance_id ?? "no-instance"}`;

          const isGroup = isGroupConversation(c);
          if (isGroup) {
            if (!groupsSeen.has(dedupKey)) {
              groupsSeen.add(dedupKey);
              counts.groups.total++;
              counts.groups.unread += c.unread_count || 0;
            }
          } else {
            const isManager = profile?.role === "manager";
            const userDeptIds = getUserDepartmentIds(profile);
            const isMyDept = Boolean(c.department_id && userDeptIds.includes(c.department_id));
            const isGeneral = !c.department_id;
            const isAssignedToMe = c.assigned_agent_id === profile?.id;

            if (c.status === "waiting") {
              const canSeeWaiting =
                isAdmin ||
                isAssignedToMe ||
                (!c.assigned_agent_id && (isGeneral || isMyDept));
              if (canSeeWaiting && !waitingSeen.has(dedupKey)) {
                waitingSeen.add(dedupKey);
                counts.waiting.total++;
                counts.waiting.unread += c.unread_count || 0;
              }
            }
            if (c.status === "active") {
              const canSeeActive =
                isAdmin ||
                (isManager && (isMyDept || isGeneral)) ||
                isAssignedToMe ||
                (!c.assigned_agent_id && (isMyDept || isGeneral));
              if (canSeeActive && !activeSeen.has(dedupKey)) {
                activeSeen.add(dedupKey);
                counts.active.total++;
                counts.active.unread += c.unread_count || 0;
              }
            }
            if (c.status === "resolved") {
              const canSeeResolved =
                isAdmin ||
                (isManager && (isMyDept || (userDeptIds.length === 0 && isGeneral))) ||
                isAssignedToMe;
              if (canSeeResolved && !resolvedSeen.has(dedupKey)) {
                resolvedSeen.add(dedupKey);
                counts.resolved.total++;
                counts.resolved.unread += c.unread_count || 0;
              }
            }
          }
        });

        return counts;
      } catch (err) {
        console.warn("[Conversations] unread-counts query error:", err);
        return counts;
      }
    },
    enabled: !!profile && (isAdmin || instances !== undefined),
  });

  const checkConversationMatchesQuery = useCallback(
    (conv: ConvRow, queryKey: unknown[]): boolean => {
      if (!conv || !queryKey || queryKey[0] !== "conversations") return false;

      const filters = queryKey[1] as ConversationsQueryFilters | undefined;
      if (!filters || typeof filters !== "object") return false;

      const queryCompanyId = filters.companyId;
      const queryTab = filters.tab;
      const queryUnitId = filters.unitId;
      const querySearch = filters.search;
      const queryInstanceFilter = filters.instanceFilter;
      const queryDepartmentFilter = filters.departmentFilter;
      const queryAgentFilter = filters.agentFilter;

      // 1. Empresa e contato bloqueado
      if (conv.contact?.is_blocked) {
        return false;
      }
      if (
        queryCompanyId &&
        conv.contact?.company_id &&
        conv.contact.company_id !== queryCompanyId
      ) {
        return false;
      }

      // 2. Tab / Grupo / Status
      const isGroup = isGroupConversation(conv);

      if (queryTab === "groups") {
        if (!isGroup) return false;
      } else {
        if (isGroup) return false;
        if (conv.status !== queryTab) return false;
      }

      // 3. Unidade e escopo
      if (queryUnitId === "matriz") {
        if (conv.unit_id) return false;
      } else if (queryUnitId && queryUnitId !== "all") {
        if (conv.unit_id !== queryUnitId) return false;
      } else if (!canAccessConvScope(conv.unit_id)) {
        return false;
      }

      // 4. Instância (filtro do usuário)
      if (queryInstanceFilter && queryInstanceFilter !== "all") {
        if (conv.whatsapp_instance_id !== queryInstanceFilter) return false;
      }

      // 5. Departamento (filtro do usuário)
      if (queryDepartmentFilter && queryDepartmentFilter !== "all") {
        if (conv.department_id !== queryDepartmentFilter) return false;
      }

      // 6. Atendente (filtro do usuário)
      if (queryAgentFilter && queryAgentFilter !== "all") {
        if (queryAgentFilter === "unassigned") {
          if (conv.assigned_agent_id) return false;
        } else {
          if (conv.assigned_agent_id !== queryAgentFilter) return false;
        }
      }

      // 7. Filtros estendidos (não lidas, IA, canal, etiqueta, tipo de contato, radar)
      if (filters.unreadOnly && !(conv.unread_count && conv.unread_count > 0)) {
        return false;
      }
      if (filters.aiFilter === "active" && !conv.ai_active) {
        return false;
      }
      if (filters.aiFilter === "human" && conv.ai_active) {
        return false;
      }
      if (filters.channelFilter && filters.channelFilter !== "all") {
        if (conv.channel !== filters.channelFilter) return false;
      }
      if (filters.tagFilter && filters.tagFilter !== "all") {
        const contactTags = Array.isArray(conv.contact?.tags) ? conv.contact.tags : [];
        if (!contactTags.includes(filters.tagFilter)) return false;
      }
      if (filters.contactTypeFilter && filters.contactTypeFilter !== "all") {
        if (conv.contact?.contact_type !== filters.contactTypeFilter) return false;
      }
      if (filters.radarOnly && conv.radar_status !== "active") {
        return false;
      }

      // 8. Busca (filtro do usuário)
      if (querySearch && querySearch.trim()) {
        const term = querySearch.toLowerCase().trim();
        const name = conv.contact?.name?.toLowerCase() || "";
        const phone = conv.contact?.phone?.toLowerCase() || "";
        const lid = conv.contact?.whatsapp_lid?.toLowerCase() || "";
        if (!name.includes(term) && !phone.includes(term) && !lid.includes(term)) return false;
      }

      // 9. Permissões de não-admin (suporta múltiplos departamentos via getUserDepartmentIds)
      if (!isAdmin && profile && queryTab !== "groups") {
        const isManager = profile.role === "manager";
        const userDeptIds = getUserDepartmentIds(profile);
        const isAssignedToMe = conv.assigned_agent_id === profile.id;
        const isMyDept = Boolean(conv.department_id && userDeptIds.includes(conv.department_id));
        const isGeneral = !conv.department_id;

        if (isManager) {
          if (queryTab === "active") {
            if (userDeptIds.length > 0 && !isMyDept && !isGeneral && !isAssignedToMe) {
              return false;
            }
          } else if (queryTab === "waiting") {
            if (!isAssignedToMe && !(!conv.assigned_agent_id && (isGeneral || isMyDept))) {
              return false;
            }
          } else if (queryTab === "resolved") {
            if (userDeptIds.length > 0 && !isMyDept && !isAssignedToMe) {
              return false;
            }
            if (userDeptIds.length === 0 && !isGeneral && !isAssignedToMe) {
              return false;
            }
          }
        } else {
          if (queryTab === "waiting") {
            if (!isAssignedToMe && !(!conv.assigned_agent_id && (isGeneral || isMyDept))) {
              return false;
            }
          } else if (queryTab === "active") {
            if (!isAssignedToMe && !(!conv.assigned_agent_id && (isMyDept || isGeneral))) {
              return false;
            }
          } else if (queryTab === "resolved") {
            if (!isAssignedToMe) return false;
          }
        }
      }

      return true;
    },
    [isAdmin, profile, myUnits],
  );

  const updateConversationInCache = useCallback(
    (
      convId: string,
      updates: Partial<ConvRow>,
      options?: { moveToTop?: boolean; status?: TabType },
    ) => {
      const moveToTop = options?.moveToTop ?? false;
      const targetStatus = options?.status;

      const queries = qc.getQueriesData({ queryKey: ["conversations"] });

      // 1. Encontra a conversa base (caso já exista em qualquer aba do cache)
      let existingBaseConv: ConvRow | null = null;
      for (const [, oldData] of queries as [
        unknown,
        { pages?: { rows?: ConvRow[] }[] } | undefined,
      ][]) {
        if (oldData?.pages) {
          for (const page of oldData.pages) {
            const found = page.rows?.find((c) => c.id === convId);
            if (found) {
              existingBaseConv = found;
              break;
            }
          }
        }
        if (existingBaseConv) break;
      }

      let effectiveConv: ConvRow | null = existingBaseConv
        ? ({ ...existingBaseConv, ...updates } as ConvRow)
        : updates.id && updates.contact
          ? (updates as ConvRow)
          : null;

      if (!effectiveConv) {
        return;
      }

      if (targetStatus && targetStatus !== "groups") {
        effectiveConv = { ...effectiveConv, status: targetStatus };
      }

      queries.forEach(
        ([queryKey, oldData]: [
          unknown,
          { pages?: { rows?: ConvRow[]; rawCount?: number }[] } | undefined,
        ]) => {
          if (!oldData || !oldData.pages) return;

          const belongsToThisQuery = checkConversationMatchesQuery(
            effectiveConv!,
            queryKey as unknown[],
          );

          let foundInThisQuery = false;

          const updatedPages = oldData.pages.map((page) => {
            if (!page || !page.rows) return page;

            // Se pertence a esta query e é moveToTop, remove da posição anterior para recolocar no topo
            // Se NÃO pertence a esta query (filtros não batem ou migrou de status), remove desta query
            if (moveToTop || !belongsToThisQuery) {
              const filteredRows = page.rows.filter((c: ConvRow) => {
                if (c.id === convId) {
                  foundInThisQuery = true;
                  return false;
                }
                return true;
              });
              return { ...page, rows: filteredRows };
            } else {
              // Atualiza em posição se pertencer a esta query e não for moveToTop
              const updatedRows = page.rows.map((c: ConvRow) => {
                if (c.id === convId) {
                  foundInThisQuery = true;
                  return effectiveConv!;
                }
                return c;
              });
              return { ...page, rows: updatedRows };
            }
          });

          let nextData = oldData;

          if (belongsToThisQuery) {
            if (moveToTop || !foundInThisQuery) {
              // Adiciona ao topo da primeira página desta query filtrada!
              if (updatedPages.length > 0 && updatedPages[0]) {
                const firstPage = updatedPages[0];
                const updatedFirstPage = {
                  ...firstPage,
                  rows: [
                    effectiveConv!,
                    ...(firstPage.rows || []).filter((r: ConvRow) => r.id !== convId),
                  ],
                };
                nextData = {
                  ...oldData,
                  pages: [updatedFirstPage, ...updatedPages.slice(1)],
                };
              } else {
                nextData = {
                  ...oldData,
                  pages: [{ rows: [effectiveConv!], rawCount: 1 }],
                };
              }
            } else {
              nextData = { ...oldData, pages: updatedPages };
            }
          } else {
            // Não pertence a esta query: apenas garante que foi removido se estava aqui
            nextData = { ...oldData, pages: updatedPages };
          }

          qc.setQueryData(queryKey, nextData);
        },
      );
    },
    [qc, checkConversationMatchesQuery],
  );

  const fetchAndInjectConversation = useCallback(
    async (convId: string, preferredStatus?: TabType) => {
      try {
        const selectString =
          "id, channel, remote_id, status, last_message_at, started_at, tags, unread_count, last_message_preview, department_id, assigned_agent_id, unit_id, whatsapp_instance_id, current_session_id, ai_active, ai_agent_id, radar_status, radar_last_alert_at, contact:contacts!inner(id,name,phone,email,avatar_url:profile_picture_url,tags,instagram_username,whatsapp_lid,instagram_id,company_id,is_blocked,source,source_details,unit_id,contact_type,became_client_at), department:departments(name), assigned_agent:profiles!conversations_assigned_agent_id_fkey(name), ai_agent:ai_agents(name), unit:units(name,color,custom_variables), whatsapp_instance:whatsapp_instances(name)";

        const { data, error } = await supabase
          .from("conversations")
          .select(selectString)
          .eq("id", convId)
          .maybeSingle();

        if (error || !data) return null;

        if ((data as any).contact?.is_blocked) {
          return null;
        }

        if (
          activeCompanyId &&
          (data as any).contact?.company_id &&
          (data as any).contact.company_id !== activeCompanyId
        ) {
          return null;
        }

        // Permissão por unidade / Rede
        if (!canAccessConvScope((data as any).unit_id)) {
          return null;
        }

        // Permissão por departamento e atribuição (suporta múltiplos departamentos)
        const isGroupRow = isGroupConversation(data as any);
        if (!isAdmin && !isGroupRow) {
          const convDeptId = (data as any).department_id;
          const assignedId = (data as any).assigned_agent_id;
          const userDeptIds = getUserDepartmentIds(profile);
          const isAssignedToMe = assignedId === profile?.id;
          const isMyDept = Boolean(convDeptId && userDeptIds.includes(convDeptId));
          const isGeneral = !convDeptId;

          const isManager = profile?.role === "manager";
          const status = (data as any).status || "waiting";
          if (isManager) {
            if (status === "active") {
              if (userDeptIds.length > 0 && !isMyDept && !isGeneral && !isAssignedToMe) {
                return null;
              }
            } else if (status === "waiting") {
              if (!isAssignedToMe && !(!assignedId && (isGeneral || isMyDept))) {
                return null;
              }
            } else if (status === "resolved") {
              if (userDeptIds.length > 0 && !isMyDept && !isAssignedToMe) return null;
              if (userDeptIds.length === 0 && !isGeneral && !isAssignedToMe) return null;
            }
          } else {
            if (status === "waiting") {
              if (!isAssignedToMe && !(!assignedId && (isGeneral || isMyDept))) return null;
            } else if (status === "active") {
              if (!isAssignedToMe && !(!assignedId && (isMyDept || isGeneral))) return null;
            } else if (status === "resolved") {
              if (!isAssignedToMe) return null;
            }
          }
        }

        const { data: recentMsgs } = await supabase
          .from("messages")
          .select("sender_type, created_at")
          .eq("conversation_id", convId)
          .eq("is_internal", false)
          .in("sender_type", [...SLA_SENDER_TYPES])
          .order("created_at", { ascending: false })
          .limit(5);
        const slaLast = buildSlaLastMessage(recentMsgs);

        const fullConv: ConvRow = {
          ...(data as unknown as ConvRow),
          last_message: slaLast ? [slaLast] : [],
        };

        const isGroup = isGroupConversation(fullConv);
        let targetStatus: TabType = "waiting";
        if (isGroup) {
          targetStatus = "groups";
        } else if (fullConv.status === "resolved" && preferredStatus === "waiting") {
          targetStatus = "waiting";
        } else {
          targetStatus = (fullConv.status as TabType) || preferredStatus || "waiting";
        }

        updateConversationInCache(
          convId,
          {
            ...fullConv,
            status: targetStatus === "groups" ? fullConv.status : (targetStatus as any),
          },
          {
            moveToTop: true,
            status: targetStatus,
          },
        );

        return fullConv;
      } catch (err) {
        console.warn("[Conversations] Erro ao carregar e injetar conversa:", err);
        return null;
      }
    },
    [updateConversationInCache, activeCompanyId, isAdmin, instances, profile, myUnits],
  );

  const updateUnreadCountsInCache = useCallback(
    (
      tabKey: "waiting" | "active" | "resolved" | "groups",
      totalDiff: number,
      unreadDiff: number,
      matchingConv?: ConvRow | null,
    ) => {
      const queries = qc.getQueriesData({ queryKey: ["unread-counts"] });
      queries.forEach(([queryKey, oldData]: [unknown, any]) => {
        if (!oldData) return;

        // Se uma conversa foi especificada, valida se ela realmente pertence aos filtros ativos desta query específica
        const filters = Array.isArray(queryKey)
          ? (queryKey[1] as UnreadCountsQueryFilters | undefined)
          : undefined;
        if (matchingConv && filters && typeof filters === "object") {
          const qUnit = filters.unitId;
          const qInstance = filters.instanceFilter;
          const qSearch = filters.search;
          const qDept = filters.departmentFilter;
          const qAgent = filters.agentFilter;

          if (qUnit === "matriz") {
            if (matchingConv.unit_id) return;
          } else if (qUnit && qUnit !== "all" && matchingConv.unit_id !== qUnit) {
            return;
          }
          if (
            qInstance &&
            qInstance !== "all" &&
            matchingConv.whatsapp_instance_id !== qInstance
          ) {
            return;
          }
          if (qSearch && qSearch.trim()) {
            const term = qSearch.toLowerCase().trim();
            const name = matchingConv.contact?.name?.toLowerCase() || "";
            const phone = matchingConv.contact?.phone?.toLowerCase() || "";
            const lid = matchingConv.contact?.whatsapp_lid?.toLowerCase() || "";
            if (!name.includes(term) && !phone.includes(term) && !lid.includes(term)) {
              return;
            }
          }
          if (qDept && qDept !== "all" && matchingConv.department_id !== qDept) {
            return;
          }
          if (qAgent && qAgent !== "all") {
            if (qAgent === "unassigned") {
              if (matchingConv.assigned_agent_id) return;
            } else if (matchingConv.assigned_agent_id !== qAgent) {
              return;
            }
          }
          if (filters.aiFilter === "active" && !matchingConv.ai_active) return;
          if (filters.aiFilter === "human" && matchingConv.ai_active) return;
          if (
            filters.channelFilter &&
            filters.channelFilter !== "all" &&
            matchingConv.channel !== filters.channelFilter
          ) {
            return;
          }
          if (filters.tagFilter && filters.tagFilter !== "all") {
            const contactTags = Array.isArray(matchingConv.contact?.tags)
              ? matchingConv.contact.tags
              : [];
            if (!contactTags.includes(filters.tagFilter)) return;
          }
          if (
            filters.contactTypeFilter &&
            filters.contactTypeFilter !== "all" &&
            matchingConv.contact?.contact_type !== filters.contactTypeFilter
          ) {
            return;
          }
          if (filters.radarOnly && matchingConv.radar_status !== "active") return;
        }

        const newData = { ...oldData };
        if (newData[tabKey]) {
          newData[tabKey] = {
            total: Math.max(0, newData[tabKey].total + totalDiff),
            unread: Math.max(0, newData[tabKey].unread + unreadDiff),
          };
        }
        qc.setQueryData(queryKey as any, newData);
      });
    },
    [qc],
  );

  const handleConversationStatusChangeInCache = useCallback(
    (
      conv: ConvRow,
      oldStatus: "waiting" | "active" | "resolved",
      newStatus: "waiting" | "active" | "resolved",
    ) => {
      const isGroup = isGroupConversation(conv);
      if (isGroup) return;

      updateUnreadCountsInCache(oldStatus, -1, -(conv.unread_count || 0), conv);
      updateUnreadCountsInCache(newStatus, 1, conv.unread_count || 0, conv);
    },
    [updateUnreadCountsInCache],
  );

  const selectedIdRef = useRef(selectedId);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  const [, setRealtimeConnected] = useState<boolean>(true);
  const reconnectTimerRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    let isMounted = true;
    let ch: any = null;

    const connectRealtime = () => {
      if (!isMounted) return;
      if (ch) {
        try {
          supabase.removeChannel(ch);
        } catch (_e) {
          /* ignore */
        }
        ch = null;
      }

      const channelId = `conversations-rt-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
      ch = supabase
        .channel(channelId)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "conversations" },
          (payload) => {
            if (payload.eventType === "UPDATE") {
              const updatedConv = payload.new as ConvRow;
              const convId = updatedConv.id;

              let oldConv: ConvRow | null = null;
              qc.getQueriesData({ queryKey: ["conversations"] }).forEach(([key, oldData]: any) => {
                if (oldData?.pages) {
                  for (const page of oldData.pages) {
                    const found = page.rows?.find((c: any) => c.id === convId);
                    if (found) {
                      oldConv = found;
                      break;
                    }
                  }
                }
              });

              if (oldConv) {
                const isGroup = isGroupConversation(oldConv as ConvRow);
                const targetStatus = isGroup ? "groups" : updatedConv.status || "active";
                const isMovingToWaiting =
                  updatedConv.status === "waiting" && (oldConv as ConvRow).status !== "waiting";
                updateConversationInCache(convId, updatedConv, {
                  moveToTop: isMovingToWaiting,
                  status: targetStatus,
                });

                if (
                  updatedConv.assigned_agent_id !== (oldConv as ConvRow).assigned_agent_id ||
                  updatedConv.department_id !== (oldConv as ConvRow).department_id ||
                  updatedConv.whatsapp_instance_id !== (oldConv as ConvRow).whatsapp_instance_id
                ) {
                  supabase
                    .from("conversations")
                    .select(
                      "assigned_agent:profiles!conversations_assigned_agent_id_fkey(name), department:departments(name), whatsapp_instance:whatsapp_instances(name)",
                    )
                    .eq("id", convId)
                    .single()
                    .then(({ data, error }) => {
                      if (data && !error && isMounted) {
                        updateConversationInCache(convId, data as any);
                      }
                    });
                }

                const mergedConv = { ...(oldConv as ConvRow), ...updatedConv };
                const oldStatus = (oldConv as ConvRow).status;
                const newStatus = updatedConv.status;
                if (oldStatus !== newStatus) {
                  if (!isGroup) {
                    updateUnreadCountsInCache(
                      oldStatus,
                      -1,
                      -((oldConv as ConvRow).unread_count || 0),
                      oldConv as ConvRow,
                    );
                    updateUnreadCountsInCache(
                      newStatus,
                      1,
                      updatedConv.unread_count || 0,
                      mergedConv,
                    );
                  }
                } else {
                  const unreadDiff =
                    (updatedConv.unread_count || 0) - ((oldConv as ConvRow).unread_count || 0);
                  if (unreadDiff !== 0) {
                    const tabKey = isGroup ? "groups" : updatedConv.status || "active";
                    updateUnreadCountsInCache(tabKey, 0, unreadDiff, mergedConv);
                  }
                }
              } else {
                // Conversa não estava no cache: busca de forma atômica e posiciona no topo
                fetchAndInjectConversation(convId, updatedConv.status);
              }
            } else if (payload.eventType === "INSERT") {
              const newConv = payload.new as ConvRow;
              if (newConv?.id) {
                fetchAndInjectConversation(newConv.id, newConv.status || "waiting").then(
                  (injected) => {
                    if (injected) {
                      const tabKey = isGroupConversation(injected)
                        ? "groups"
                        : injected.status || "waiting";
                      updateUnreadCountsInCache(
                        tabKey,
                        1,
                        injected.unread_count || 0,
                        injected,
                      );
                    }
                  },
                );
              } else {
                qc.invalidateQueries({ queryKey: ["conversations"] });
                qc.invalidateQueries({ queryKey: ["unread-counts"] });
              }
            }
          },
        )
        .on(
          "postgres_changes",
          { event: "UPDATE", schema: "public", table: "contacts" },
          (payload) => {
            const updatedContact = payload.new as any;
            if (!updatedContact?.id) return;

            qc.setQueriesData({ queryKey: ["conversations"] }, (oldData: any) => {
              if (!oldData?.pages) return oldData;
              let changed = false;
              const newPages = oldData.pages.map((page: any) => {
                if (!page?.rows) return page;
                let pageChanged = false;
                const newRows: any[] = [];
                for (const c of page.rows) {
                  const cid = c.contact?.id || c.contact_id;
                  if (cid !== updatedContact.id) {
                    newRows.push(c);
                    continue;
                  }
                  pageChanged = true;
                  changed = true;
                  if (updatedContact.is_blocked === true) {
                    continue;
                  }
                  newRows.push({
                    ...c,
                    contact: {
                      ...(c.contact || {}),
                      name: updatedContact.name ?? c.contact?.name,
                      phone: updatedContact.phone ?? c.contact?.phone,
                      avatar_url:
                        updatedContact.profile_picture_url ?? c.contact?.avatar_url,
                      tags: updatedContact.tags ?? c.contact?.tags,
                      is_blocked: updatedContact.is_blocked ?? c.contact?.is_blocked,
                      contact_type: updatedContact.contact_type ?? c.contact?.contact_type,
                    },
                  });
                }
                return pageChanged ? { ...page, rows: newRows } : page;
              });
              return changed ? { ...oldData, pages: newPages } : oldData;
            });
          },
        )
        .on("postgres_changes", { event: "*", schema: "public", table: "messages" }, (payload) => {
          if (payload.eventType === "INSERT") {
            const newMsg = payload.new as any;
            const convId = newMsg.conversation_id;

            qc.setQueryData(["messages", convId], (old: any) => {
              if (!old) return [newMsg];
              if (old.some((m: any) => m.id === newMsg.id)) return old;

              const optIndex = old.findIndex(
                (m: any) =>
                  m.isOptimistic &&
                  m.sender_type === newMsg.sender_type &&
                  m.content === newMsg.content,
              );
              if (optIndex !== -1) {
                const copy = [...old];
                copy[optIndex] = newMsg;
                return copy;
              }

              return [...old, newMsg];
            });

            if (selectedIdRef.current === convId) {
              qc.invalidateQueries({ queryKey: ["messages", convId] });
            }

            let previewText = newMsg.content || "";
            if (newMsg.media_type === "image") previewText = "📷 Foto";
            else if (newMsg.media_type === "video") previewText = "🎥 Vídeo";
            else if (newMsg.media_type === "audio") previewText = "🎵 Áudio";
            else if (newMsg.media_type === "document") previewText = "📄 Documento";

            const isFromContact = newMsg.sender_type === "contact";
            const isNotOpened = selectedIdRef.current !== convId;
            const unreadIncrement = isFromContact && isNotOpened ? 1 : 0;

            let existingConv: ConvRow | null = null;
            qc.getQueriesData({ queryKey: ["conversations"] }).forEach(([key, oldData]: any) => {
              if (oldData?.pages) {
                for (const page of oldData.pages) {
                  const found = page.rows?.find((c: any) => c.id === convId);
                  if (found) {
                    existingConv = found;
                    break;
                  }
                }
              }
            });

            if (existingConv) {
              const nextUnread = ((existingConv as ConvRow).unread_count || 0) + unreadIncrement;
              const isGroup = isGroupConversation(existingConv as ConvRow);

              // Se a mensagem veio do contato e a conversa estava resolvida, seu novo status é 'waiting'!
              let targetStatus = isGroup ? "groups" : (existingConv as ConvRow).status || "active";
              if (!isGroup && isFromContact && (existingConv as ConvRow).status === "resolved") {
                targetStatus = "waiting";
                handleConversationStatusChangeInCache(
                  existingConv as ConvRow,
                  "resolved",
                  "waiting",
                );
              }

              let currentWaitingSince = newMsg.created_at;
              if (isFromContact) {
                const prevLast = (existingConv as ConvRow).last_message?.[0];
                // Cliente já aguardando: mantém o início do turno; senão a espera começa nesta mensagem
                if (prevLast && prevLast.sender_type === "contact") {
                  currentWaitingSince = prevLast.waiting_since || prevLast.created_at;
                }
              }

              updateConversationInCache(
                convId,
                {
                  last_message_preview: previewText,
                  last_message_at: newMsg.created_at,
                  unread_count: nextUnread,
                  status:
                    targetStatus === "groups" ? (existingConv as ConvRow).status : targetStatus,
                  // Nota interna e aviso do sistema não respondem nem fazem o cliente esperar:
                  // mantêm a última mensagem que conta para o SLA
                  last_message:
                    newMsg.is_internal ||
                    (newMsg.sender_type !== "contact" && newMsg.sender_type !== "agent")
                      ? (existingConv as ConvRow).last_message
                      : [
                          {
                            sender_type: newMsg.sender_type,
                            created_at: newMsg.created_at,
                            is_internal: newMsg.is_internal,
                            waiting_since: isFromContact ? currentWaitingSince : undefined,
                          },
                        ],
                },
                { moveToTop: true, status: targetStatus },
              );

              if (unreadIncrement > 0) {
                const tabKey = isGroup ? "groups" : targetStatus;
                updateUnreadCountsInCache(tabKey, 0, unreadIncrement, existingConv as ConvRow);
              }
            } else {
              // Conversa não estava carregada no cache: busca e injeta de forma atômica no topo de 'waiting'
              fetchAndInjectConversation(convId, isFromContact ? "waiting" : undefined);
            }
          } else if (payload.eventType === "UPDATE") {
            const updatedMsg = payload.new as any;
            const convId = updatedMsg.conversation_id;

            qc.setQueryData(["messages", convId], (old: any) => {
              if (!old) return old;
              return old.map((m: any) => (m.id === updatedMsg.id ? { ...m, ...updatedMsg } : m));
            });

            if (selectedIdRef.current === convId) {
              qc.invalidateQueries({ queryKey: ["messages", convId] });
            }
          } else if (payload.eventType === "DELETE") {
            const oldMsg = payload.old as any;
            const convId = oldMsg.conversation_id;

            qc.setQueryData(["messages", convId], (old: any) => {
              if (!old) return old;
              return old.filter((m: any) => m.id !== oldMsg.id);
            });
          }
        })
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "internal_messages" },
          (payload) => {
            const newMsg = payload.new as any;
            // Invalida dados dos canais para atualizar contador de não lidas e prévia
            qc.invalidateQueries({ queryKey: ["internal-channels"] });
            if (newMsg?.channel_id) {
              qc.invalidateQueries({ queryKey: ["internal-messages", newMsg.channel_id] });
            }
          },
        )
        .subscribe((status) => {
          if (!isMounted) return;

          if (status === "SUBSCRIBED") {
            setRealtimeConnected(true);
            if (reconnectTimerRef.current) {
              clearTimeout(reconnectTimerRef.current);
              reconnectTimerRef.current = null;
            }
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            setRealtimeConnected(false);
            if (!reconnectTimerRef.current) {
              reconnectTimerRef.current = setTimeout(() => {
                reconnectTimerRef.current = null;
                if (isMounted) {
                  connectRealtime();
                }
              }, 4000);
            }
          }
        });
    };

    connectRealtime();

    let lastHidden = 0;
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        lastHidden = Date.now();
      } else if (document.visibilityState === "visible") {
        const timeAway = Date.now() - lastHidden;
        const isChannelDown = !ch || ch.state !== "joined";
        if (isChannelDown || timeAway > 45000) {
          if (isChannelDown) {
            connectRealtime();
          }
          qc.invalidateQueries({ queryKey: ["conversations"] });
          qc.invalidateQueries({ queryKey: ["unread-counts"] });
        }
        if (selectedIdRef.current && (isChannelDown || timeAway > 15000)) {
          qc.invalidateQueries({ queryKey: ["messages", selectedIdRef.current] });
        }
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      isMounted = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (ch) {
        try {
          supabase.removeChannel(ch);
        } catch (_e) {
          /* ignore */
        }
      }
    };
  }, [
    qc,
    activeCompanyId,
    updateConversationInCache,
    fetchAndInjectConversation,
    updateUnreadCountsInCache,
    handleConversationStatusChangeInCache,
  ]);

  const filtered = useMemo(() => {
    let list = conversations.filter((c) => !!c?.id);

    // Filtro de Instância
    if (instanceFilter && instanceFilter !== "all") {
      list = list.filter((c) => c.whatsapp_instance_id === instanceFilter);
    }

    // Filtro de Departamento
    if (departmentFilter && departmentFilter !== "all") {
      list = list.filter((c) => c.department_id === departmentFilter);
    }

    // Filtro de Atendente
    if (agentFilter && agentFilter !== "all") {
      if (agentFilter === "unassigned") {
        list = list.filter((c) => !c.assigned_agent_id);
      } else {
        list = list.filter((c) => c.assigned_agent_id === agentFilter);
      }
    }

    // Filtro de Busca
    if (debouncedSearch && debouncedSearch.trim()) {
      const term = debouncedSearch.toLowerCase().trim();
      list = list.filter((c) => {
        const name = c.contact?.name?.toLowerCase() || "";
        const phone = c.contact?.phone?.toLowerCase() || "";
        const lid = c.contact?.whatsapp_lid?.toLowerCase() || "";
        return name.includes(term) || phone.includes(term) || lid.includes(term);
      });
    }

    if (!isAdmin && tab !== "groups") {
      const userDeptIds = getUserDepartmentIds(profile);
      const isManager = profile?.role === "manager";

      list = list.filter((c) => {
        const isAssignedToMe = c.assigned_agent_id === profile?.id;
        const isMyDept = Boolean(c.department_id && userDeptIds.includes(c.department_id));
        const isGeneral = !c.department_id;

        if (isManager) {
          if (tab === "active") {
            if (userDeptIds.length > 0 && !isMyDept && !isGeneral && !isAssignedToMe) return false;
            return true;
          }
          if (tab === "waiting") {
            return isAssignedToMe || (!c.assigned_agent_id && (isGeneral || isMyDept));
          }
          if (tab === "resolved") {
            if (userDeptIds.length > 0 && !isMyDept && !isAssignedToMe) return false;
            if (userDeptIds.length === 0 && !isGeneral && !isAssignedToMe) return false;
            return true;
          }
          return true;
        }

        // Atendente
        if (tab === "waiting") {
          return isAssignedToMe || (!c.assigned_agent_id && (isGeneral || isMyDept));
        } else if (tab === "active") {
          return isAssignedToMe || (!c.assigned_agent_id && (isMyDept || isGeneral));
        } else if (tab === "resolved") {
          return isAssignedToMe;
        }
        return true;
      });
    }

    if (slaFilter !== "all") {
      list = list.filter((c) => {
        const sla = calculateConversationSla(c, slaSettings);
        if (!sla.isWaiting) return false;
        return sla.status === slaFilter;
      });
    }

    // SLA mais antigo primeiro: quem aguarda resposta há mais tempo sobe para o topo.
    // As demais (respondidas, resolvidas, grupos) mantêm a ordem por última mensagem.
    const waitingSinceOf = new Map<string, number>();
    for (const c of list) {
      const sla = calculateConversationSla(c, slaSettings);
      if (sla.isWaiting && sla.waitingSince) waitingSinceOf.set(c.id, sla.waitingSince.getTime());
    }
    return [...list].sort((a, b) => {
      const wa = waitingSinceOf.get(a.id);
      const wb = waitingSinceOf.get(b.id);
      if (wa === undefined && wb === undefined) return 0;
      if (wa === undefined) return 1;
      if (wb === undefined) return -1;
      return wa - wb;
    });
  }, [
    conversations,
    instanceFilter,
    departmentFilter,
    agentFilter,
    debouncedSearch,
    slaFilter,
    slaSettings,
    slaTick,
    isAdmin,
    instances,
    profile?.department_id,
    profile?.department_ids,
    profile?.id,
    profile?.role,
    tab,
  ]);

  useEffect(() => {
    const current =
      filtered.find((c) => c.id === selectedId) ||
      (directSelectedConv?.id === selectedId ? directSelectedConv : null);
    if (current) setLastSelectedConv(current);
  }, [filtered, selectedId, directSelectedConv]);

  const selected = useMemo(() => {
    const current = filtered.find((c) => c.id === selectedId);
    if (current) return current;
    if (directSelectedConv && directSelectedConv.id === selectedId) {
      return directSelectedConv;
    }
    if (selectedId && lastSelectedConv?.id === selectedId) {
      return lastSelectedConv;
    }
    return null;
  }, [filtered, directSelectedConv, selectedId, lastSelectedConv]);

  // Alimenta o contexto do Copilot Global com os dados da conversa ativa
  useEffect(() => {
    if (selected) {
      setScreenContext({
        screen: "conversations",
        conversationId: selected.id,
        contactId: selected.contact?.id,
        contactName: selected.contact?.name,
        contactPhone: selected.contact?.phone,
        source: selected.contact?.source,
        unitId: selected.unit_id || selected.contact?.unit_id,
      });
    } else {
      setScreenContext({ screen: "conversations" });
    }
  }, [selected, setScreenContext]);

  const handleSelectConversation = useCallback(
    (c: ConvRow) => {
      setSelectedId(c.id);
      setLastSelectedConv(c);
      navigate({ search: (prev: any) => ({ ...prev, c: c.id, tab }) });
    },
    [tab, navigate],
  );

  const handlePrefetchConversation = useCallback(
    (convId: string) => {
      qc.prefetchQuery({
        queryKey: ["messages", convId],
        queryFn: () => fetchConversationMessages(convId),
        staleTime: 1000 * 60 * 5,
      });
    },
    [qc],
  );

  const attemptedSyncGroupsRef = useRef<Set<string>>(new Set());

  // Auto-sync discreto em background para grupos sem foto ou sem nome real quando o usuário estiver na aba de grupos
  useEffect(() => {
    if (tab !== "groups" || !filtered || filtered.length === 0) return;

    const pendingGroups = filtered.filter((c) => {
      if (attemptedSyncGroupsRef.current.has(c.id)) return false;
      const isGrp = isGroupConversation(c);
      if (!isGrp) return false;
      const hasPic = Boolean(c.contact?.avatar_url);
      const rawName = c.contact?.name?.trim();
      const hasRealName =
        rawName &&
        rawName !== "Desconhecido" &&
        rawName !== "Grupo do WhatsApp" &&
        !rawName.startsWith("120363");
      return !hasPic || !hasRealName;
    });

    if (pendingGroups.length === 0) return;

    // Registra imediatamente os IDs para evitar loop caso o grupo no WhatsApp não possua foto cadastrada
    pendingGroups.forEach((g) => attemptedSyncGroupsRef.current.add(g.id));

    const timer = setTimeout(async () => {
      try {
        const ids = pendingGroups.map((g) => g.id);
        const res = await syncMissingWhatsAppGroupsAction({
          data: { conversationIds: ids },
        });
        if (res?.updatedCount && res.updatedCount > 0) {
          qc.invalidateQueries({ queryKey: ["conversations"] });
        }
      } catch (err) {
        console.warn("[conversations] Falha no auto-sync de grupos:", err);
      }
    }, 1500);

    return () => clearTimeout(timer);
  }, [tab, filtered, qc]);

  return (
    <div className="flex h-full overflow-hidden">
      {/* List */}
      <aside
        className={cn(
          "flex w-full md:w-[360px] shrink-0 flex-col border-r border-border bg-card",
          (chatMode === "clients" ? selectedId : selectedTeamChannelId) ? "hidden md:flex" : "flex",
        )}
      >
        {/* Alternador de Modo: Clientes vs Equipe */}
        <div className="p-2 border-b border-border bg-card">
          <div className="grid grid-cols-2 gap-1 p-0.5 bg-muted/60 rounded-lg">
            <button
              onClick={() => {
                setChatMode("clients");
                navigate({
                  search: (prev: any) => ({ ...prev, mode: "clients", channelId: undefined }),
                });
              }}
              className={cn(
                "flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md text-xs font-medium transition-all cursor-pointer",
                chatMode === "clients"
                  ? "bg-background text-foreground shadow-2xs font-semibold"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Users className="h-3.5 w-3.5" />
              <span>Clientes</span>
            </button>
            <button
              onClick={() => {
                setChatMode("team");
                navigate({
                  search: (prev: any) => ({ ...prev, mode: "team", c: undefined }),
                });
              }}
              className={cn(
                "flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md text-xs font-medium transition-all relative cursor-pointer",
                chatMode === "team"
                  ? "bg-background text-foreground shadow-2xs font-semibold"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>Equipe</span>
              {teamChat.totalTeamUnread > 0 && (
                <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-bold text-primary-foreground shadow-2xs">
                  {teamChat.totalTeamUnread > 99 ? "99+" : teamChat.totalTeamUnread}
                </span>
              )}
            </button>
          </div>
        </div>

        {chatMode === "team" ? (
          <TeamChannelsSidebar
            channels={teamChat.channels}
            selectedChannelId={selectedTeamChannelId}
            onSelectChannel={(cid) => {
              setSelectedTeamChannelId(cid);
              navigate({
                search: (prev: any) => ({ ...prev, mode: "team", channelId: cid, c: undefined }),
              });
            }}
            onOpenCreateChannel={() => setCreateChannelOpen(true)}
            onOpenNewDirectChat={() => setNewDirectChatOpen(true)}
            onlineUserIds={teamChat.onlineUserIds}
            notificationPermission={teamChat.notificationPermission}
            onRequestNotificationPermission={teamChat.requestNotificationPermission}
          />
        ) : (
          <>
            {/* Loading bar */}
            <div className="relative h-0.5 w-full overflow-hidden bg-transparent">
              {isConvFetching && (
                <div
                  className="absolute inset-0 bg-primary"
                  style={{
                    animation: "conv-loading-bar 1.2s ease-in-out infinite",
                  }}
                />
              )}
            </div>
            <style>{`
              @keyframes conv-loading-bar {
                0%   { transform: translateX(-100%); }
                50%  { transform: translateX(0%); }
                100% { transform: translateX(100%); }
              }
            `}</style>
            <div className="border-b border-border p-3">
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    placeholder="Buscar nome ou número"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className={cn("h-9 pl-8", search && "pr-8")}
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch("")}
                      aria-label="Limpar busca"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                {(() => {
                  const activeCount =
                    (instanceFilter !== "all" ? 1 : 0) +
                    (departmentFilter !== "all" ? 1 : 0) +
                    (agentFilter !== "all" ? 1 : 0) +
                    (slaFilter !== "all" ? 1 : 0) +
                    (unreadOnly ? 1 : 0) +
                    (aiFilter !== "all" ? 1 : 0) +
                    (channelFilter !== "all" ? 1 : 0) +
                    (tagFilter !== "all" ? 1 : 0) +
                    (contactTypeFilter !== "all" ? 1 : 0) +
                    (radarOnly ? 1 : 0);

                  return (
                    <Popover open={filtersPopoverOpen} onOpenChange={setFiltersPopoverOpen}>
                      <PopoverTrigger asChild>
                        <Button
                          size="icon"
                          variant={activeCount > 0 ? "default" : "outline"}
                          title={
                            activeCount > 0
                              ? `${activeCount} filtro(s) ativo(s)`
                              : "Filtrar conversas"
                          }
                          className="relative h-9 w-9 shrink-0"
                        >
                          <Filter className="h-4 w-4" />
                          {activeCount > 0 && (
                            <span className="absolute -top-1.5 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-bold text-white ring-2 ring-background">
                              {activeCount}
                            </span>
                          )}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent
                        align="end"
                        className="w-[330px] p-0 overflow-hidden shadow-xl"
                      >
                        <div className="flex items-center justify-between border-b px-3.5 py-2.5 bg-muted/30">
                          <div className="flex items-center gap-1.5">
                            <Filter className="h-3.5 w-3.5 text-primary" />
                            <span className="text-xs font-semibold">Filtros de Atendimento</span>
                            {activeCount > 0 && (
                              <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                                {activeCount}
                              </Badge>
                            )}
                          </div>
                          {activeCount > 0 && (
                            <button
                              type="button"
                              onClick={clearAllFilters}
                              className="text-[11px] font-medium text-destructive hover:underline cursor-pointer"
                            >
                              Limpar tudo
                            </button>
                          )}
                        </div>

                        <ScrollArea className="max-h-[70vh]">
                          <div className="space-y-3.5 p-3.5 text-xs">
                            {/* Atalhos rápidos (toggles) */}
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                onClick={() => setUnreadOnly((v) => !v)}
                                className={cn(
                                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                                  unreadOnly
                                    ? "border-primary bg-primary text-primary-foreground"
                                    : "border-border bg-background text-foreground hover:bg-muted",
                                )}
                              >
                                <Mail className="h-3 w-3" />
                                Não lidas
                              </button>
                              <button
                                type="button"
                                onClick={() => setRadarOnly((v) => !v)}
                                className={cn(
                                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                                  radarOnly
                                    ? "border-destructive bg-destructive text-destructive-foreground"
                                    : "border-border bg-background text-foreground hover:bg-muted",
                                )}
                              >
                                <AlertTriangle className="h-3 w-3" />
                                Alerta no Radar
                              </button>
                            </div>

                            {/* Atendente (atalhos + select) */}
                            <div className="space-y-1.5">
                              <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1">
                                <UserCheck className="h-3 w-3" /> Atendente
                              </label>
                              <div className="grid grid-cols-3 gap-1">
                                {[
                                  { id: "all", label: "Todos", disabled: false },
                                  {
                                    id: profile?.id || "",
                                    label: "Meus",
                                    disabled: !profile?.id,
                                  },
                                  { id: "unassigned", label: "Fila Geral", disabled: false },
                                ].map((opt) => (
                                  <button
                                    key={opt.label}
                                    type="button"
                                    disabled={opt.disabled}
                                    onClick={() => opt.id && setAgentFilter(opt.id)}
                                    className={cn(
                                      "rounded-md border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer truncate disabled:opacity-40",
                                      agentFilter === opt.id
                                        ? "border-primary bg-primary/10 text-primary"
                                        : "border-border bg-background text-muted-foreground hover:text-foreground hover:bg-muted/50",
                                    )}
                                  >
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                              <Select value={agentFilter} onValueChange={setAgentFilter}>
                                <SelectTrigger className="h-8 text-xs">
                                  <SelectValue placeholder="Escolher atendente" />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="all">Todos os atendentes</SelectItem>
                                  <SelectItem value="unassigned">
                                    Sem Atendente (Fila Geral)
                                  </SelectItem>
                                  {agents?.map((agent: any) => (
                                    <SelectItem key={agent.id} value={agent.id}>
                                      {agent.name}
                                      {agent.id === profile?.id ? " (Você)" : ""}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>

                            {/* Atendimento por IA */}
                            <div className="space-y-1.5">
                              <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1">
                                <Bot className="h-3 w-3" /> Atendimento IA
                              </label>
                              <div className="grid grid-cols-3 gap-1">
                                {(
                                  [
                                    { id: "all", label: "Todas" },
                                    { id: "active", label: "Com IA" },
                                    { id: "human", label: "Humano" },
                                  ] as const
                                ).map((opt) => (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => setAiFilter(opt.id)}
                                    className={cn(
                                      "rounded-md border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                                      aiFilter === opt.id
                                        ? "border-primary bg-primary/10 text-primary"
                                        : "border-border bg-background text-muted-foreground hover:text-foreground hover:bg-muted/50",
                                    )}
                                  >
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                            </div>

                            {/* Status SLA */}
                            <div className="space-y-1.5">
                              <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">
                                Status SLA
                              </label>
                              <div className="grid grid-cols-2 gap-1">
                                {(
                                  [
                                    { id: "all", label: "Todos", dot: "" },
                                    { id: "breached", label: "Estourados", dot: "bg-destructive" },
                                    { id: "warning", label: "Atenção", dot: "bg-amber-500" },
                                    { id: "ok", label: "No Prazo", dot: "bg-emerald-500" },
                                  ] as const
                                ).map((opt) => (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => setSlaFilter(opt.id)}
                                    className={cn(
                                      "flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                                      slaFilter === opt.id
                                        ? "border-primary bg-primary/10 text-primary"
                                        : "border-border bg-background text-muted-foreground hover:text-foreground hover:bg-muted/50",
                                    )}
                                  >
                                    {opt.dot && (
                                      <span className={cn("h-2 w-2 rounded-full shrink-0", opt.dot)} />
                                    )}
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                            </div>

                            {/* Instância / Canal */}
                            <div className="grid grid-cols-2 gap-2">
                              <div className="space-y-1">
                                <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">
                                  Instância
                                </label>
                                <Select value={instanceFilter} onValueChange={setInstanceFilter}>
                                  <SelectTrigger className="h-8 text-xs">
                                    <SelectValue placeholder="Todas" />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="all">Todas as instâncias</SelectItem>
                                    {instances?.map((inst: any) => {
                                      const unitName =
                                        inst.units?.name || (!inst.unit_id ? "Sede" : "");
                                      return (
                                        <SelectItem key={inst.id} value={inst.id}>
                                          <div className="flex items-center gap-1.5">
                                            <ProviderIcon
                                              provider={inst.provider}
                                              network={inst.network}
                                              className="h-3.5 w-3.5 shrink-0"
                                            />
                                            <span className="truncate">
                                              {inst.name || inst.instance_name}
                                              {unitName ? ` (${unitName})` : ""}
                                            </span>
                                          </div>
                                        </SelectItem>
                                      );
                                    })}
                                  </SelectContent>
                                </Select>
                              </div>

                              <div className="space-y-1">
                                <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">
                                  Canal
                                </label>
                                <Select
                                  value={channelFilter}
                                  onValueChange={(v) => setChannelFilter(v as any)}
                                >
                                  <SelectTrigger className="h-8 text-xs">
                                    <SelectValue placeholder="Todos" />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="all">Todos os canais</SelectItem>
                                    <SelectItem value="whatsapp">WhatsApp</SelectItem>
                                    <SelectItem value="instagram">Instagram</SelectItem>
                                    <SelectItem value="messenger">Messenger</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                            </div>

                            {/* Departamento e Tipo de Contato */}
                            <div className="grid grid-cols-2 gap-2">
                              <div className="space-y-1">
                                <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">
                                  Departamento
                                </label>
                                <Select
                                  value={departmentFilter}
                                  onValueChange={setDepartmentFilter}
                                >
                                  <SelectTrigger className="h-8 text-xs">
                                    <SelectValue placeholder="Todos" />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="all">Todos</SelectItem>
                                    {departments?.map((dept) => (
                                      <SelectItem key={dept.id} value={dept.id}>
                                        {dept.name}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>

                              <div className="space-y-1">
                                <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">
                                  Tipo de Contato
                                </label>
                                <Select
                                  value={contactTypeFilter}
                                  onValueChange={(v) => setContactTypeFilter(v as any)}
                                >
                                  <SelectTrigger className="h-8 text-xs">
                                    <SelectValue placeholder="Todos" />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="all">Todos</SelectItem>
                                    <SelectItem value="lead">Leads</SelectItem>
                                    <SelectItem value="client">Clientes</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                            </div>

                            {/* Etiqueta (Tag) */}
                            {companyLabels.length > 0 && (
                              <div className="space-y-1">
                                <label className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1">
                                  <Tag className="h-3 w-3" /> Etiqueta
                                </label>
                                <Select value={tagFilter} onValueChange={setTagFilter}>
                                  <SelectTrigger className="h-8 text-xs">
                                    <SelectValue placeholder="Todas as etiquetas" />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="all">Todas as etiquetas</SelectItem>
                                    {companyLabels.map((lbl) => (
                                      <SelectItem key={lbl.id} value={lbl.name}>
                                        <span className="flex items-center gap-1.5">
                                          <span
                                            className="h-2 w-2 rounded-full shrink-0"
                                            style={{ backgroundColor: lbl.color || "#6b7280" }}
                                          />
                                          {lbl.name}
                                        </span>
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                            )}
                          </div>
                        </ScrollArea>

                        <div className="flex items-center justify-between border-t bg-muted/20 px-3.5 py-2">
                          <span className="text-[10px] text-muted-foreground">
                            Filtros permanecem salvos até limpar
                          </span>
                          <Button
                            size="sm"
                            className="h-7 px-3 text-xs"
                            onClick={() => setFiltersPopoverOpen(false)}
                          >
                            Concluir
                          </Button>
                        </div>
                      </PopoverContent>
                    </Popover>
                  );
                })()}
                <StartConversationDialog
                  onCreated={(id) => {
                    setTab("active");
                    setSelectedId(id);
                    navigate({ search: (prev: any) => ({ ...prev, c: id, tab: "active" }) });
                  }}
                />
                <Button
                  size="icon"
                  variant="outline"
                  className="h-9 w-9 shrink-0"
                  title="Discar / Ligar para novo número"
                  onClick={() => setDialerOpen(true)}
                >
                  <Phone className="h-4 w-4" />
                </Button>
                <AtendiCallsDialer open={dialerOpen} onOpenChange={setDialerOpen} />
              </div>

              {(() => {
                const chips: Array<{ key: string; label: string; onClear: () => void }> = [];
                if (unreadOnly) {
                  chips.push({
                    key: "unread",
                    label: "Não lidas",
                    onClear: () => setUnreadOnly(false),
                  });
                }
                if (radarOnly) {
                  chips.push({
                    key: "radar",
                    label: "Alerta Radar",
                    onClear: () => setRadarOnly(false),
                  });
                }
                if (agentFilter !== "all") {
                  const agentLabel =
                    agentFilter === "unassigned"
                      ? "Fila Geral"
                      : agentFilter === profile?.id
                        ? "Meus"
                        : agents?.find((a: any) => a.id === agentFilter)?.name || "Atendente";
                  chips.push({
                    key: "agent",
                    label: `Atendente: ${agentLabel}`,
                    onClear: () => setAgentFilter("all"),
                  });
                }
                if (aiFilter !== "all") {
                  chips.push({
                    key: "ai",
                    label: aiFilter === "active" ? "Com IA" : "Humano",
                    onClear: () => setAiFilter("all"),
                  });
                }
                if (slaFilter !== "all") {
                  const slaLabels = {
                    breached: "SLA Estourado",
                    warning: "SLA Atenção",
                    ok: "SLA No Prazo",
                  } as const;
                  chips.push({
                    key: "sla",
                    label: slaLabels[slaFilter],
                    onClear: () => setSlaFilter("all"),
                  });
                }
                if (instanceFilter !== "all") {
                  const inst = instances?.find((i: any) => i.id === instanceFilter);
                  chips.push({
                    key: "instance",
                    label: `Instância: ${inst?.name || inst?.instance_name || "Selecionada"}`,
                    onClear: () => setInstanceFilter("all"),
                  });
                }
                if (channelFilter !== "all") {
                  chips.push({
                    key: "channel",
                    label: `Canal: ${channelFilter}`,
                    onClear: () => setChannelFilter("all"),
                  });
                }
                if (departmentFilter !== "all") {
                  const deptName =
                    departments?.find((d) => d.id === departmentFilter)?.name || "Departamento";
                  chips.push({
                    key: "dept",
                    label: `Depto: ${deptName}`,
                    onClear: () => setDepartmentFilter("all"),
                  });
                }
                if (contactTypeFilter !== "all") {
                  chips.push({
                    key: "contactType",
                    label: contactTypeFilter === "lead" ? "Leads" : "Clientes",
                    onClear: () => setContactTypeFilter("all"),
                  });
                }
                if (tagFilter !== "all") {
                  chips.push({
                    key: "tag",
                    label: `Tag: ${tagFilter}`,
                    onClear: () => setTagFilter("all"),
                  });
                }

                if (chips.length === 0) return null;

                return (
                  <div className="mt-2 flex flex-wrap items-center gap-1">
                    {chips.map((chip) => (
                      <button
                        key={chip.key}
                        type="button"
                        onClick={chip.onClear}
                        title="Clique para remover filtro"
                        className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/25 transition-colors cursor-pointer max-w-[160px]"
                      >
                        <span className="truncate">{chip.label}</span>
                        <X className="h-2.5 w-2.5 shrink-0" />
                      </button>
                    ))}
                    {chips.length > 1 && (
                      <button
                        type="button"
                        onClick={clearAllFilters}
                        className="text-[10px] font-medium text-destructive hover:underline px-1 cursor-pointer"
                      >
                        Limpar tudo
                      </button>
                    )}
                  </div>
                );
              })()}

              <Tabs
                value={tab}
                onValueChange={(v) => handleTabChange(v as TabType)}
                className="mt-3"
              >
                <TabsList className="grid w-full grid-cols-4 h-auto p-1 gap-1">
                  <TabsTrigger
                    value="waiting"
                    className="group relative flex flex-col items-center justify-center py-1.5 px-1 rounded-md transition-all gap-0.5"
                  >
                    <span className="text-sm font-semibold leading-none group-data-[state=active]:text-primary text-foreground/80">
                      {unreadCounts?.waiting?.total || 0}
                    </span>
                    <span className="text-[11px] leading-tight text-muted-foreground group-data-[state=active]:text-foreground group-data-[state=active]:font-medium">
                      Aguardando
                    </span>
                    {unreadCounts && unreadCounts.waiting?.unread > 0 && (
                      <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-success px-1 text-[9px] font-bold text-white shadow-xs">
                        {unreadCounts.waiting.unread > 99 ? "99+" : unreadCounts.waiting.unread}
                      </span>
                    )}
                  </TabsTrigger>
                  <TabsTrigger
                    value="active"
                    className="group relative flex flex-col items-center justify-center py-1.5 px-1 rounded-md transition-all gap-0.5"
                  >
                    <span className="text-sm font-semibold leading-none group-data-[state=active]:text-primary text-foreground/80">
                      {unreadCounts?.active?.total || 0}
                    </span>
                    <span className="text-[11px] leading-tight text-muted-foreground group-data-[state=active]:text-foreground group-data-[state=active]:font-medium">
                      Andamento
                    </span>
                    {unreadCounts && unreadCounts.active?.unread > 0 && (
                      <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-success px-1 text-[9px] font-bold text-white shadow-xs">
                        {unreadCounts.active.unread > 99 ? "99+" : unreadCounts.active.unread}
                      </span>
                    )}
                  </TabsTrigger>
                  <TabsTrigger
                    value="resolved"
                    className="group relative flex flex-col items-center justify-center py-1.5 px-1 rounded-md transition-all gap-0.5"
                  >
                    <span className="text-sm font-semibold leading-none group-data-[state=active]:text-primary text-foreground/80">
                      {unreadCounts?.resolved?.total || 0}
                    </span>
                    <span className="text-[11px] leading-tight text-muted-foreground group-data-[state=active]:text-foreground group-data-[state=active]:font-medium">
                      Resolvido
                    </span>
                    {unreadCounts && unreadCounts.resolved?.unread > 0 && (
                      <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-success px-1 text-[9px] font-bold text-white shadow-xs">
                        {unreadCounts.resolved.unread > 99 ? "99+" : unreadCounts.resolved.unread}
                      </span>
                    )}
                  </TabsTrigger>
                  <TabsTrigger
                    value="groups"
                    className="group relative flex flex-col items-center justify-center py-1.5 px-1 rounded-md transition-all gap-0.5"
                  >
                    <span className="text-sm font-semibold leading-none group-data-[state=active]:text-primary text-foreground/80">
                      {unreadCounts?.groups?.total || 0}
                    </span>
                    <span className="text-[11px] leading-tight text-muted-foreground group-data-[state=active]:text-foreground group-data-[state=active]:font-medium">
                      Grupos
                    </span>
                    {unreadCounts && unreadCounts.groups?.unread > 0 && (
                      <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-success px-1 text-[9px] font-bold text-white shadow-xs">
                        {unreadCounts.groups.unread > 99 ? "99+" : unreadCounts.groups.unread}
                      </span>
                    )}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </div>
            <div className="flex-1 overflow-y-auto">
              {filtered.map((c) => (
                <ConversationItem
                  key={c.id}
                  conv={c}
                  selected={selectedId === c.id}
                  onSelect={handleSelectConversation}
                  onPrefetch={handlePrefetchConversation}
                  currentUserId={profile?.id}
                  showUnitInfo={!selectedUnitId}
                  slaSettings={slaSettings}
                  slaTick={slaTick}
                />
              ))}
              {!filtered.length && !isConvFetching && (() => {
                const hasAnyFilter =
                  instanceFilter !== "all" ||
                  departmentFilter !== "all" ||
                  agentFilter !== "all" ||
                  slaFilter !== "all" ||
                  unreadOnly ||
                  aiFilter !== "all" ||
                  channelFilter !== "all" ||
                  tagFilter !== "all" ||
                  contactTypeFilter !== "all" ||
                  radarOnly ||
                  Boolean(debouncedSearch);

                return (
                  <div className="p-6 text-center text-sm text-muted-foreground space-y-2.5">
                    {hasAnyFilter ? (
                      <>
                        <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
                          <Filter className="h-4 w-4" />
                        </div>
                        <p className="text-xs leading-relaxed">
                          Nenhuma conversa encontrada com os filtros atuais.
                        </p>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          onClick={() => {
                            clearAllFilters();
                            setSearch("");
                          }}
                        >
                          Limpar filtros
                        </Button>
                      </>
                    ) : (
                      <span>Nada por aqui ainda.</span>
                    )}
                  </div>
                );
              })()}
              {isFetchingNextPage && (
                <>
                  {[1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="flex items-start gap-3 px-3 py-3 border-b border-border animate-pulse"
                    >
                      <div className="h-10 w-10 rounded-full bg-muted shrink-0" />
                      <div className="flex-1 space-y-2">
                        <div className="flex justify-between">
                          <div className="h-3 w-32 rounded bg-muted" />
                          <div className="h-3 w-16 rounded bg-muted" />
                        </div>
                        <div className="h-3 w-full rounded bg-muted" />
                        <div className="flex gap-1">
                          <div className="h-4 w-14 rounded-full bg-muted" />
                          <div className="h-4 w-14 rounded-full bg-muted" />
                        </div>
                      </div>
                    </div>
                  ))}
                </>
              )}
              {hasNextPage && !isFetchingNextPage && (
                <div className="flex justify-center p-3">
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => fetchNextPage()}
                  >
                    Carregar mais
                  </Button>
                </div>
              )}
            </div>
          </>
        )}
      </aside>

      {/* Chat */}
      <section
        className={cn(
          "flex min-w-0 flex-1 flex-col bg-background h-full min-h-0 overflow-hidden",
          !(chatMode === "clients" ? selectedId : selectedTeamChannelId)
            ? "hidden md:flex"
            : "flex",
        )}
      >
        {chatMode === "team" ? (
          currentTeamChannel ? (
            <TeamChatPanel
              key={currentTeamChannel.id}
              channel={currentTeamChannel}
              messages={teamChat.messages}
              isLoadingMessages={teamChat.isLoadingMessages}
              onSendMessage={teamChat.sendMessage.mutate}
              onUploadFile={teamChat.uploadFile}
              onToggleReaction={teamChat.toggleReaction.mutate}
              teamMembers={teamChat.teamMembers}
              isSending={teamChat.sendMessage.isPending}
              onBack={() => {
                setSelectedTeamChannelId(null);
                navigate({
                  search: (prev: any) => ({ ...prev, channelId: undefined }),
                });
              }}
              onlineUserIds={teamChat.onlineUserIds}
              typingUsers={teamChat.typingUserNames}
              onTyping={teamChat.sendTyping}
              onStopTyping={teamChat.sendStopTyping}
              onTogglePinMessage={teamChat.togglePinMessage.mutate}
              onEditMessage={teamChat.editMessage.mutate}
              onDeleteMessage={teamChat.deleteMessage.mutate}
              showSidebar={showTeamSidebar}
              onToggleSidebar={() => setShowTeamSidebar(!showTeamSidebar)}
              onAddMembers={teamChat.addChannelMembers}
              onRemoveMember={teamChat.removeChannelMember}
              onUpdateMemberRole={teamChat.updateMemberRole}
              onLeaveChannel={teamChat.leaveChannel}
              onUpdateChannel={teamChat.updateChannel}
            />
          ) : (
            <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-3 p-8 text-center">
              <div className="p-4 rounded-full bg-primary/10 text-primary">
                <MessageSquare className="h-10 w-10" />
              </div>
              <h3 className="text-base font-semibold text-foreground">Chat da Equipe</h3>
              <p className="text-xs max-w-sm">
                Selecione um canal da empresa, da sua unidade ou converse diretamente com um colega
                de trabalho.
              </p>
              <div className="flex gap-2 mt-2">
                <Button size="sm" variant="outline" onClick={() => setNewDirectChatOpen(true)}>
                  Conversar com Colega
                </Button>
                <Button size="sm" onClick={() => setCreateChannelOpen(true)}>
                  Criar Canal
                </Button>
              </div>
            </div>
          )
        ) : selected ? (
          <ChatPanel
            key={selected.id}
            conv={selected}
            showSidebar={showSidebar}
            onToggleSidebar={() => setShowSidebar(!showSidebar)}
            onAssigned={() => {
              setTab("active");
              if (selectedId) {
                setLastSelectedConv((prev) =>
                  prev
                    ? {
                        ...prev,
                        status: "active",
                        assigned_agent_id: profile?.id,
                        ai_active: false,
                        assigned_agent: profile
                          ? ({
                              id: profile.id,
                              name: profile.name,
                              avatar_url: profile.avatar_url,
                            } as any)
                          : prev.assigned_agent,
                      }
                    : null,
                );
              }
            }}
            onBack={handleCloseChat}
            onClose={handleCloseChat}
          />
        ) : selectedId && isLoadingDirectConv ? (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-3">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <p className="text-sm font-medium">Carregando conversa...</p>
          </div>
        ) : (
          <EmptyChat />
        )}
      </section>

      {/* Contact Info Sidebar - Desktop (Apenas Clientes) */}
      {chatMode === "clients" && selected && showSidebar && (
        <aside className="hidden w-[320px] shrink-0 flex-col border-l border-border bg-card md:flex xl:w-[380px] 2xl:w-[420px] overflow-hidden">
          <ContactSidebar conv={selected} onClose={() => setShowSidebar(false)} />
        </aside>
      )}

      {/* Contact Info Sidebar - Mobile (Apenas Clientes) */}
      {chatMode === "clients" && selected && !isDesktop && (
        <Sheet open={showSidebar} onOpenChange={setShowSidebar}>
          <SheetContent className="w-full sm:w-[400px] p-0 flex flex-col md:hidden">
            <SheetTitle className="sr-only">Informações do Contato</SheetTitle>
            <SheetDescription className="sr-only">
              Detalhes e histórico do contato selecionado
            </SheetDescription>
            <ContactSidebar conv={selected} onClose={() => setShowSidebar(false)} />
          </SheetContent>
        </Sheet>
      )}

      {/* Team Channel Info Sidebar - Desktop (Apenas Equipe) */}
      {chatMode === "team" && currentTeamChannel && showTeamSidebar && (
        <aside className="hidden w-[320px] shrink-0 flex-col border-l border-border bg-card md:flex xl:w-[380px] 2xl:w-[420px] overflow-hidden">
          <ChannelMembersSidebar
            channel={currentTeamChannel}
            messages={teamChat.messages}
            teamMembers={teamChat.teamMembers}
            onlineUserIds={teamChat.onlineUserIds}
            currentUserId={profile?.id}
            isCurrentUserAdminOrManager={
              profile?.role === "admin_company" ||
              profile?.role === "super_admin" ||
              profile?.role === "manager"
            }
            onAddMembers={teamChat.addChannelMembers}
            onRemoveMember={teamChat.removeChannelMember}
            onUpdateMemberRole={teamChat.updateMemberRole}
            onLeaveChannel={teamChat.leaveChannel}
            onUpdateChannel={teamChat.updateChannel}
            onToggleMuteChannel={teamChat.toggleMuteChannel}
            onClose={() => setShowTeamSidebar(false)}
          />
        </aside>
      )}

      {/* Team Channel Info Sidebar - Mobile (Apenas Equipe) */}
      {chatMode === "team" && currentTeamChannel && !isDesktop && (
        <Sheet open={showTeamSidebar} onOpenChange={setShowTeamSidebar}>
          <SheetContent className="w-full sm:w-[400px] p-0 flex flex-col md:hidden [&>button]:hidden">
            <SheetTitle className="sr-only">Dados do Grupo</SheetTitle>
            <SheetDescription className="sr-only">
              Participantes, mídias e opções do grupo da equipe
            </SheetDescription>
            <ChannelMembersSidebar
              channel={currentTeamChannel}
              messages={teamChat.messages}
              teamMembers={teamChat.teamMembers}
              onlineUserIds={teamChat.onlineUserIds}
              currentUserId={profile?.id}
              isCurrentUserAdminOrManager={
                profile?.role === "admin_company" ||
                profile?.role === "super_admin" ||
                profile?.role === "manager"
              }
              onAddMembers={teamChat.addChannelMembers}
              onRemoveMember={teamChat.removeChannelMember}
              onUpdateMemberRole={teamChat.updateMemberRole}
              onLeaveChannel={teamChat.leaveChannel}
              onUpdateChannel={teamChat.updateChannel}
              onToggleMuteChannel={teamChat.toggleMuteChannel}
              onClose={() => setShowTeamSidebar(false)}
            />
          </SheetContent>
        </Sheet>
      )}

      {/* Modais do Chat da Equipe */}
      <CreateChannelDialog
        open={createChannelOpen}
        onOpenChange={setCreateChannelOpen}
        teamMembers={teamChat.teamMembers}
        onCreateChannel={async (data) => {
          const cid = await teamChat.createChannel(data);
          if (cid) {
            setSelectedTeamChannelId(cid);
            setChatMode("team");
            navigate({
              search: (prev: any) => ({ ...prev, mode: "team", channelId: cid, c: undefined }),
            });
          }
        }}
      />
      <NewDirectChatDialog
        open={newDirectChatOpen}
        onOpenChange={setNewDirectChatOpen}
        teamMembers={teamChat.teamMembers}
        onSelectMember={async (uid) => {
          try {
            const cid = await teamChat.getOrCreateDirectChannel(uid);
            if (cid) {
              setSelectedTeamChannelId(cid);
              setChatMode("team");
              navigate({
                search: (prev: any) => ({ ...prev, mode: "team", channelId: cid, c: undefined }),
              });
            }
          } catch (err: any) {
            console.error("Erro ao abrir chat direto:", err);
            toast.error(err?.message || "Não foi possível abrir conversa com o colega.");
          }
        }}
      />
    </div>
  );
}
