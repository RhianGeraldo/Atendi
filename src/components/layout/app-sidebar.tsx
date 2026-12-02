import { useEffect, useState } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { useActiveCompany } from "@/lib/active-company-context";
import { canAccessMenu } from "@/lib/permissions";
import {
  LayoutDashboard,
  MessageSquare,
  Users,
  KanbanSquare,
  CheckSquare,
  Ticket,
  Megaphone,
  BarChart3,
  Settings,
  ChevronLeft,
  ChevronRight,
  LogOut, Phone,
  KeyRound,
  Building2,
  Building,
  ChevronsUpDown,
  MapPin,
  GraduationCap,
  Target,
  TrendingUp,
  Radar,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth-context";
import { useUnit } from "@/lib/unit-context";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { initials } from "@/lib/format";
import { ChangePasswordDialog } from "./change-password-dialog";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

const items = [
  { key: "dashboard", to: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { key: "conversations", to: "/conversations", label: "Atendimentos", icon: MessageSquare },
  { key: "calls", to: "/calls", label: "Ligações", icon: Phone },
  { key: "contacts", to: "/contacts", label: "Contatos", icon: Users },
  { key: "pipeline", to: "/pipeline", label: "Funil de Vendas", icon: KanbanSquare },
  { key: "tasks", to: "/tasks", label: "Tarefas", icon: CheckSquare },
  { key: "tickets", to: "/tickets", label: "Tickets", icon: Ticket },
  { key: "radar", to: "/radar", label: "Radar de Riscos", icon: Radar },
  { key: "todoo", to: "/todoo", label: "Meu Todoo", icon: Target },
  { key: "campaigns", to: "/campaigns", label: "Campanhas", icon: Megaphone },
  { key: "marketing", to: "/marketing", label: "Tráfego Pago", icon: TrendingUp },
  { key: "reports", to: "/reports", label: "Relatórios", icon: BarChart3 },
  { key: "training", to: "/training", label: "Treinamento & IA", icon: GraduationCap },
  { key: "units", to: "/units", label: "Gestão de Unidades", icon: Building2, globalOnly: true },
  { key: "settings", to: "/settings", label: "Configurações", icon: Settings },
  { key: "companies", to: "/companies", label: "Empresas", icon: Building, superAdminOnly: true },
];

interface Props {
  collapsed: boolean;
  onToggle: () => void;
  mobileOpen?: boolean;
  onMobileClose?: () => void;
}

export function AppSidebar({ collapsed, onToggle, mobileOpen, onMobileClose }: Props) {
  const { profile, signOut } = useAuth();
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  useEffect(() => {
    setDropdownOpen(false);
    setHovered(false);
  }, [pathname]);

  const handleDropdownOpenChange = (open: boolean) => {
    setDropdownOpen(open);
  };

  // No modo recolhido (hover), expande ao passar o mouse ou enquanto algum dropdown estiver aberto
  const isHoverExpanded = collapsed && (hovered || dropdownOpen);
  const isCollapsed = collapsed && !isHoverExpanded && !mobileOpen;
  const isSuperAdmin = profile?.role === 'super_admin';
  const { activeCompanyId: selectedCompanyId, setActiveCompanyId } = useActiveCompany();
  const effectiveCompanyId = isSuperAdmin ? selectedCompanyId : profile?.company_id;

  const { data: companyName } = useQuery({
    queryKey: ["company-name", effectiveCompanyId],
    enabled: !!effectiveCompanyId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("companies")
        .select("name")
        .eq("id", effectiveCompanyId!)
        .maybeSingle();
      if (error || !data) return "Minha Empresa";
      return data.name || "Minha Empresa";
    }
  });

  const { data: departmentName } = useQuery({
    queryKey: ["department-name", profile?.department_id],
    enabled: !!profile?.department_id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("departments")
        .select("name")
        .eq("id", profile!.department_id!)
        .maybeSingle();
      if (error || !data) return null;
      return data.name || null;
    }
  });

  const { selectedUnitId, setSelectedUnitId } = useUnit();
  
  // Super admin: seletor de empresa via contexto global

  const handleSelectCompany = (id: string | null) => {
    setActiveCompanyId(id);
    setSelectedUnitId(null); // reset unit when company changes
  };

  // Todas as empresas (apenas super_admin)
  const { data: allCompanies } = useQuery({
    queryKey: ['all-companies-sidebar'],
    enabled: isSuperAdmin,
    queryFn: async () => {
      const { data } = await supabase.from('companies').select('id, name').order('name');
      return data ?? [];
    },
  });
  const selectedSuperCompany = allCompanies?.find(c => c.id === selectedCompanyId);

  // Para super_admin: unidades da empresa selecionada no sidebar

  const { data: units } = useQuery({
    queryKey: ["sidebar-units", effectiveCompanyId, profile?.id, isSuperAdmin],
    enabled: !!effectiveCompanyId,
    queryFn: async () => {
      const { data: allUnits } = await supabase
        .from("units")
        .select("id, name")
        .eq("company_id", effectiveCompanyId!)
        .order("created_at", { ascending: true });

      if (isSuperAdmin || profile!.role === 'admin_company') {
        return allUnits || [];
      }

      // Usuário comum: filtra pelas unidades vinculadas
      const { data: userUnits } = await supabase.from("user_units").select("unit_id").eq("user_id", profile!.id);
      const allowedIds = userUnits?.map(u => u.unit_id) || [];
      return (allUnits || []).filter(u => allowedIds.includes(u.id));
    }
  });

  useEffect(() => {
    if (!selectedUnitId && profile && profile.role !== 'admin_company' && profile.role !== 'super_admin' && units && units.length > 0) {
      setSelectedUnitId(units[0].id);
    }
  }, [selectedUnitId, profile?.role, units?.[0]?.id]);

  const selectedUnit = units?.find(u => u.id === selectedUnitId);

  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-background/80 backdrop-blur-sm md:hidden"
          onClick={onMobileClose}
        />
      )}

      {/* Espaçador fixo no desktop para o conteúdo nunca "sambar" quando o menu abre no hover */}
      <div
        className={cn(
          "hidden md:block shrink-0 transition-[width] duration-200 ease-in-out",
          collapsed ? "w-[64px]" : "w-[240px]",
        )}
      />

      <aside
        onMouseEnter={() => {
          if (collapsed) setHovered(true);
        }}
        onMouseLeave={() => {
          setHovered(false);
        }}
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex flex-col bg-sidebar text-sidebar-foreground border-r border-sidebar-border transition-all duration-200 ease-in-out md:translate-x-0",
          isCollapsed ? "md:w-[64px]" : "md:w-[240px]",
          isHoverExpanded && "md:shadow-2xl",
          mobileOpen ? "translate-x-0 w-[240px]" : "-translate-x-full w-[240px]",
        )}
      >
        {/* Botão para fixar aberto ou voltar ao modo hover (desktop) */}
        <button
          onClick={() => {
            onToggle();
            if (!collapsed) setHovered(false);
          }}
          className="hidden md:flex absolute -right-3 top-5 z-20 h-6 w-6 items-center justify-center rounded-full bg-primary text-primary-foreground border-2 border-background shadow-md transition-all hover:bg-primary/90 hover:scale-110 focus:outline-none cursor-pointer"
          title={collapsed ? "Fixar menu aberto" : "Ativar modo flutuante (hover)"}
        >
          {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronLeft className="h-3.5 w-3.5" />}
        </button>

      {/* Brand */}
      <div
        className={cn(
          "flex h-16 items-center gap-3 border-b border-sidebar-border px-4 shrink-0",
          isCollapsed && "justify-center px-0",
        )}
      >
        <div className={cn(
          "grid shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground transition-all",
          isCollapsed ? "h-8 w-8" : "h-9 w-9"
        )}>
          <MessageSquare className={cn("transition-all", isCollapsed ? "h-4 w-4" : "h-5 w-5")} />
        </div>
        {!isCollapsed && (
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">AtendiAI</div>
            <div className="truncate text-xs text-sidebar-foreground/60">
              Painel de Gestão
            </div>
          </div>
        )}
      </div>

      {/* Super Admin: Company selector */}
      {!isCollapsed && isSuperAdmin && (
        <div className="px-3 pt-4 shrink-0">
          <p className="text-[10px] font-semibold uppercase tracking-widest text-sidebar-foreground/40 mb-1.5 px-1">Empresa</p>
          <DropdownMenu onOpenChange={handleDropdownOpenChange}>
            <DropdownMenuTrigger asChild>
              <button className="flex w-full items-center justify-between gap-2 rounded-md border border-violet-500/30 bg-violet-500/10 px-3 py-2 text-left text-sm transition-colors hover:bg-violet-500/20">
                <div className="flex items-center gap-2 overflow-hidden">
                  <Building className="h-4 w-4 shrink-0 text-violet-400" />
                  <span className="font-medium truncate text-sidebar-foreground">
                    {selectedSuperCompany?.name ?? 'Selecionar Empresa'}
                  </span>
                </div>
                <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-[216px]" align="start" alignOffset={-12}>
              <DropdownMenuLabel className="text-xs text-muted-foreground">Todas as Empresas</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {allCompanies?.map(company => (
                <DropdownMenuItem
                  key={company.id}
                  onClick={() => handleSelectCompany(company.id)}
                  className={cn('cursor-pointer', selectedCompanyId === company.id && 'bg-accent text-accent-foreground')}
                >
                  <Building2 className="mr-2 h-4 w-4" />
                  <span className="truncate">{company.name}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      {/* Unit selector — para todos os usuários */}
      {!isCollapsed && effectiveCompanyId && (
        <div className="px-3 pt-2 shrink-0">
          {isSuperAdmin && <p className="text-[10px] font-semibold uppercase tracking-widest text-sidebar-foreground/40 mb-1.5 px-1">Unidade</p>}
          <DropdownMenu onOpenChange={handleDropdownOpenChange}>
            <DropdownMenuTrigger asChild>
              <button className="flex w-full items-center justify-between gap-2 rounded-md border border-sidebar-border bg-sidebar-accent/40 px-3 py-2 text-left text-sm transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground">
                <div className="flex items-center gap-2 overflow-hidden">
                  {selectedUnit ? <MapPin className="h-4 w-4 shrink-0" /> : <Building2 className="h-4 w-4 shrink-0" />}
                  <span className="font-medium truncate">
                    {selectedUnit ? selectedUnit.name : (companyName || 'Empresa Mãe')}
                  </span>
                </div>
                <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-[216px]" align="start" alignOffset={-12}>
              <DropdownMenuLabel className="text-xs text-muted-foreground">Alternar Contexto</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {(profile?.role === 'admin_company' || profile?.has_matriz_access || isSuperAdmin) && (
                <DropdownMenuItem
                  onClick={() => setSelectedUnitId(null)}
                  className={cn('cursor-pointer', !selectedUnitId && 'bg-accent text-accent-foreground')}
                >
                  <Building2 className="mr-2 h-4 w-4" />
                  <span className="truncate">
                    {isSuperAdmin ? (selectedSuperCompany?.name ?? 'Empresa') : (companyName || 'Empresa Mãe')} (Sede)
                  </span>
                </DropdownMenuItem>
              )}
              {units && units.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-xs text-muted-foreground">Unidades / Filiais</DropdownMenuLabel>
                  {units.map(unit => (
                    <DropdownMenuItem
                      key={unit.id}
                      onClick={() => setSelectedUnitId(unit.id)}
                      className={cn('cursor-pointer', selectedUnitId === unit.id && 'bg-accent text-accent-foreground')}
                    >
                      <MapPin className="mr-2 h-4 w-4" />
                      <span className="truncate">{unit.name}</span>
                    </DropdownMenuItem>
                  ))}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      {/* Fallback: unit selector sem empresa selecionada (usuários normais sem company_id) */}
      {!isCollapsed && !isSuperAdmin && !effectiveCompanyId && (
        <div className="px-3 pt-4 shrink-0">
          <DropdownMenu onOpenChange={handleDropdownOpenChange}>
            <DropdownMenuTrigger asChild>
              <button className="flex w-full items-center justify-between gap-2 rounded-md border border-sidebar-border bg-sidebar-accent/40 px-3 py-2 text-left text-sm transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground">
                <div className="flex items-center gap-2 overflow-hidden">
                  <Building2 className="h-4 w-4 shrink-0" />
                  <span className="font-medium truncate">{companyName || 'Empresa Mãe'}</span>
                </div>
                <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-[216px]" align="start" alignOffset={-12}>
              <DropdownMenuLabel className="text-xs text-muted-foreground">Sem unidades disponíveis</DropdownMenuLabel>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      {/* Nav */}
      <nav className="mt-4 flex-1 space-y-0.5 px-2 overflow-y-auto overflow-x-hidden">
        {items.filter(item => {
          if (item.superAdminOnly) return profile?.role === 'super_admin';
          if (item.globalOnly) return !selectedUnitId && canAccessMenu(item.key, profile);
          return canAccessMenu(item.key, profile);
        }).map((item) => {
          const active = pathname.startsWith(item.to);
          const Icon = item.icon;
          return (
            <Link
              key={item.to}
              to={item.to}
              onClick={() => {
                if (onMobileClose) onMobileClose();
                setHovered(false);
              }}
              className={cn(
                "group flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors",
                active
                  ? "bg-primary text-primary-foreground"
                  : "text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-foreground",
                isCollapsed && "justify-center px-0",
              )}
              title={isCollapsed ? item.label : undefined}
            >
              <Icon className="h-[18px] w-[18px] shrink-0" />
              {!isCollapsed && <span className="truncate">{item.label}</span>}
            </Link>
          );
        })}
      </nav>

      {/* User */}
      <div className="border-t border-sidebar-border p-3 shrink-0">
        <div
          className={cn(
            "flex items-center gap-3",
            isCollapsed && "flex-col justify-center gap-2",
          )}
        >
          <div className="relative">
            <Avatar className="h-8 w-8">
              <AvatarFallback className="bg-sidebar-accent text-xs text-sidebar-foreground">
                {initials(profile?.name)}
              </AvatarFallback>
            </Avatar>
            <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-sidebar bg-success" />
          </div>
          {!isCollapsed && (
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{profile?.name ?? "—"}</div>
              {departmentName ? (
                <div className="truncate text-xs text-sidebar-foreground/60">
                  {departmentName}
                </div>
              ) : profile?.email ? (
                <div className="truncate text-xs text-sidebar-foreground/60">
                  {profile.email}
                </div>
              ) : null}
            </div>
          )}
          {!isCollapsed && (
            <button
              onClick={() => setPasswordOpen(true)}
              className="rounded p-1 text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-foreground cursor-pointer transition-colors"
              title="Trocar senha"
            >
              <KeyRound className="h-4 w-4" />
            </button>
          )}
          <button
            onClick={() => signOut()}
            className="rounded p-1 text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-foreground cursor-pointer transition-colors"
            title="Sair"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
      </aside>
      <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} />
    </>
  );
}
