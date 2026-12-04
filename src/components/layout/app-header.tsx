import { useEffect, useState } from "react";
import { useRouterState, Link, useNavigate } from "@tanstack/react-router";
import {
  Bell,
  BellRing,
  Menu,
  CheckSquare,
  Clock,
  Info,
  MessageSquare,
  Sparkles,
} from "lucide-react";
import { ChannelIcon } from "@/components/common/channel-icon";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth-context";
import { useActiveCompany } from "@/lib/active-company-context";
import { useCopilot } from "@/hooks/use-copilot";
import { CopilotMascot } from "@/components/copilot/copilot-mascot";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";

const titles: Record<string, string> = {
  "/dashboard": "Dashboard",
  "/conversations": "Atendimentos",
  "/calls": "Histórico de Ligações",
  "/contacts": "Contatos",
  "/pipeline": "Funil de Vendas",
  "/tasks": "Tarefas",
  "/tickets": "Tickets",
  "/radar": "Radar de Riscos",
  "/todoo": "Meu Todoo",
  "/campaigns": "Campanhas",
  "/marketing": "Tráfego Pago & ROI",
  "/reports": "Relatórios",
  "/training": "Treinamento & IA",
  "/units": "Gestão de Unidades",
  "/settings": "Configurações",
  "/companies": "Empresas Cadastradas",
};

export function AppHeader({ onMobileMenuToggle }: { onMobileMenuToggle?: () => void }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const title = Object.entries(titles).find(([k]) => pathname.startsWith(k))?.[1] ?? "AtendiAI";

  const { profile } = useAuth();
  const { activeCompanyId } = useActiveCompany();
  const { toggleOpen } = useCopilot();
  const [copilotHovered, setCopilotHovered] = useState(false);

  const { data: tasks } = useQuery({
    queryKey: ["pending-tasks-notifications", activeCompanyId, profile?.id],
    enabled: !!profile?.id && !!activeCompanyId,
    queryFn: async () => {
      let query = supabase
        .from("tasks")
        .select(`*`)
        .eq("status", "pending")
        .order("due_date", { ascending: true })
        .limit(5);

      if (
        profile?.role !== "admin_company" &&
        profile?.role !== "super_admin" &&
        profile?.role !== "manager"
      ) {
        query = query.eq("assigned_to", profile!.id);
      }

      const { data, error } = await query;
      if (error) throw error;
      return data || [];
    },
  });

  const { data: systemNotifications, refetch: refetchNotifications } = useQuery({
    queryKey: ["system-notifications", activeCompanyId, profile?.id],
    enabled: !!profile?.id && !!activeCompanyId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("notifications" as any)
        .select(`*`)
        .eq("user_id", profile!.id)
        .eq("company_id", activeCompanyId)
        .eq("is_read", false)
        .order("created_at", { ascending: false })
        .limit(10);

      if (error) {
        console.warn("Notifications table might not exist yet", error);
        return [];
      }
      return data || [];
    },
  });

  // Escutar notificações em tempo real
  useEffect(() => {
    if (!profile?.id || !activeCompanyId) return;

    const channel = supabase
      .channel(`user-notifications-${profile.id}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "notifications",
          filter: `user_id=eq.${profile.id}`,
        },
        () => {
          refetchNotifications();
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [profile?.id, activeCompanyId, refetchNotifications]);

  const markAsRead = async (id: string, link: string | null) => {
    await supabase
      .from("notifications" as any)
      .update({ is_read: true })
      .eq("id", id);
    refetchNotifications();
    if (link) {
      if (link.startsWith("/conversations?c=")) {
        navigate({ to: "/conversations", search: { c: link.split("=")[1] } });
      } else if (link.startsWith("/conversations?id=")) {
        navigate({ to: "/conversations", search: { c: link.split("=")[1] } });
      } else {
        window.location.href = link;
      }
    }
  };

  const pendingTasksCount = tasks?.length || 0;
  const sysNotificationsCount = systemNotifications?.length || 0;
  const totalNotifications = pendingTasksCount + sysNotificationsCount;

  // Estado e permissão de Notificações do Navegador
  const [browserPermission, setBrowserPermission] = useState<NotificationPermission>(() => {
    if (typeof window !== "undefined" && "Notification" in window) {
      return Notification.permission;
    }
    return "granted";
  });

  const requestBrowserPermission = async () => {
    if (typeof window !== "undefined" && "Notification" in window) {
      try {
        const res = await Notification.requestPermission();
        setBrowserPermission(res);
        if (res === "granted") {
          toast.success("Notificações de mensagens ativadas no navegador!");
        } else if (res === "denied") {
          toast.error("Notificações bloqueadas nas permissões do seu navegador.");
        }
      } catch (err) {
        console.warn("Erro ao solicitar permissão:", err);
      }
    }
  };

  return (
    <header className="flex h-16 shrink-0 items-center justify-between border-b border-border bg-card px-4 md:px-6">
      <div className="flex items-center gap-3">
        {onMobileMenuToggle && (
          <button
            onClick={onMobileMenuToggle}
            className="md:hidden p-2 -ml-2 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Menu className="h-5 w-5" />
          </button>
        )}
        <h1 className="text-base font-semibold">{title}</h1>
      </div>
      <div className="flex items-center gap-2 md:gap-3">
        {/* Botão de Ativação de Notificações no Navegador se pendente */}
        {browserPermission === "default" && (
          <button
            onClick={requestBrowserPermission}
            className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-full bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/30 transition-colors animate-pulse cursor-pointer shadow-xs"
            title="Clique para ativar alertas sonoros e notificações de mensagens no seu computador"
          >
            <BellRing className="h-3.5 w-3.5 shrink-0" />
            <span className="font-medium">Ativar Notificações</span>
          </button>
        )}

        {/* Botão Mascote Copilot IA */}
        <button
          onClick={toggleOpen}
          onMouseEnter={() => setCopilotHovered(true)}
          onMouseLeave={() => setCopilotHovered(false)}
          title="Atendi Copilot IA — Tire dúvidas da empresa ou execute ações (Ctrl + J)"
          className="relative flex items-center gap-2 rounded-full pl-1.5 pr-3 py-1 text-xs font-medium bg-gradient-to-r from-indigo-500/15 via-primary/15 to-emerald-500/15 text-foreground border border-primary/30 hover:border-primary/60 hover:from-indigo-500/25 hover:to-emerald-500/25 transition-all shadow-sm hover:shadow-md cursor-pointer group"
        >
          <span className="relative flex items-center justify-center">
            <CopilotMascot
              size="xs"
              mood={copilotHovered ? "happy" : "idle"}
              waving={copilotHovered}
              className="group-hover:scale-110 transition-transform"
            />
            <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-card" />
          </span>
          <span className="hidden sm:inline font-semibold bg-gradient-to-r from-indigo-600 to-emerald-600 dark:from-indigo-400 dark:to-emerald-400 bg-clip-text text-transparent">
            Copilot IA
          </span>
          <span className="hidden md:inline text-[10px] bg-background/80 border border-border/60 px-1.5 py-0.5 rounded-full text-muted-foreground font-mono">
            Ctrl+J
          </span>
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className="relative rounded-md p-2 text-muted-foreground hover:bg-accent hover:text-foreground outline-none">
              <Bell className="h-4 w-4" />
              {totalNotifications > 0 && (
                <span className="absolute right-1.5 top-1.5 flex h-2.5 w-2.5 items-center justify-center rounded-full bg-destructive text-[9px] font-bold text-destructive-foreground"></span>
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-80">
            <DropdownMenuLabel>Notificações</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <ScrollArea className="max-h-[300px]">
              {totalNotifications === 0 ? (
                <div className="p-4 text-center text-sm text-muted-foreground">
                  Nenhuma notificação no momento.
                </div>
              ) : (
                <div className="flex flex-col gap-1 p-1">
                  {systemNotifications?.map((notif: any) => {
                    const isTransfer = notif.type.startsWith("transfer");
                    const channel = isTransfer ? notif.type.split("_")[1] || "whatsapp" : null;

                    return (
                      <DropdownMenuItem
                        key={`notif-${notif.id}`}
                        className="cursor-pointer p-0"
                        onSelect={() => markAsRead(notif.id, notif.link)}
                      >
                        <div className="flex flex-col gap-1 items-start w-full px-2 py-1.5">
                          <div className="flex items-center gap-2 font-medium w-full">
                            {isTransfer ? (
                              <ChannelIcon channel={channel as any} className="h-5 w-5 shrink-0" />
                            ) : (
                              <Info className="h-5 w-5 text-primary shrink-0" />
                            )}
                            <span className="truncate">{notif.title}</span>
                          </div>
                          <div className="text-xs text-muted-foreground pl-7 line-clamp-2">
                            {notif.message}
                          </div>
                        </div>
                      </DropdownMenuItem>
                    );
                  })}

                  {tasks?.map((task: any) => {
                    const isOverdue = task.due_date && new Date(task.due_date) < new Date();
                    return (
                      <DropdownMenuItem key={`task-${task.id}`} asChild className="cursor-pointer">
                        <Link to="/tasks" className="flex flex-col gap-1 items-start">
                          <div className="flex items-center gap-2 font-medium w-full">
                            <CheckSquare className="h-4 w-4 text-primary shrink-0" />
                            <span className="truncate">{task.title}</span>
                          </div>
                          {task.due_date && (
                            <div className="flex items-center gap-1 text-xs text-muted-foreground pl-6">
                              <Clock className={`h-3 w-3 ${isOverdue ? "text-destructive" : ""}`} />
                              <span className={isOverdue ? "text-destructive font-medium" : ""}>
                                {format(new Date(task.due_date), "dd/MM 'às' HH:mm", {
                                  locale: ptBR,
                                })}
                              </span>
                            </div>
                          )}
                        </Link>
                      </DropdownMenuItem>
                    );
                  })}
                </div>
              )}
            </ScrollArea>
            {totalNotifications > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  asChild
                  className="cursor-pointer justify-center text-primary font-medium"
                >
                  <Link to="/tasks">Ver todas as tarefas</Link>
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
