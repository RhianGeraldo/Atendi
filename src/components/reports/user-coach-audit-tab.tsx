/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  Sparkles,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Target,
  Brain,
  ClipboardCheck,
  TrendingUp,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Trash2,
  History,
  UserCheck,
  ShieldAlert,
  Users,
  Eye,
  Play,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import {
  listUserConversationsForAuditAction,
  auditSingleConversationForUserAction,
  consolidateUserCoachReportAction,
  listUserCoachReportsAction,
  deleteUserCoachReportAction,
  getTeamAuditOverviewAction,
  type AuditedConversationItem,
  type ConsolidatedUserCoachReportData,
  type TeamAuditUserOverview,
} from "@/lib/api/user-coach-report.functions";

interface UserCoachAuditTabProps {
  companyId: string;
  selectedUnitId: string | null;
  canDelete?: boolean;
}

function getStatusBadge(status: string) {
  switch (status) {
    case "excelente":
      return (
        <Badge className="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30">
          Excelente
        </Badge>
      );
    case "bom":
      return (
        <Badge className="bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/30">
          Bom
        </Badge>
      );
    case "critico":
      return (
        <Badge className="bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30">
          Crítico
        </Badge>
      );
    default:
      return (
        <Badge className="bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30">
          Atenção
        </Badge>
      );
  }
}

function getOutcomeBadge(outcome: string) {
  switch (outcome) {
    case "fechou":
      return (
        <Badge variant="outline" className="border-emerald-500/40 text-emerald-600 bg-emerald-500/10 text-[10px]">
          Fechou
        </Badge>
      );
    case "avancou":
      return (
        <Badge variant="outline" className="border-blue-500/40 text-blue-600 bg-blue-500/10 text-[10px]">
          Avançou
        </Badge>
      );
    case "perdeu":
      return (
        <Badge variant="outline" className="border-rose-500/40 text-rose-600 bg-rose-500/10 text-[10px]">
          Perdeu
        </Badge>
      );
    default:
      return (
        <Badge variant="outline" className="border-amber-500/40 text-amber-600 bg-amber-500/10 text-[10px]">
          Travou
        </Badge>
      );
  }
}

function scoreColor(score: number) {
  if (score >= 8) return "text-emerald-600 dark:text-emerald-400";
  if (score >= 6.5) return "text-blue-600 dark:text-blue-400";
  if (score >= 4.5) return "text-amber-600 dark:text-amber-400";
  return "text-rose-600 dark:text-rose-400";
}

function pctColor(pct: number | null | undefined) {
  if (pct === null || pct === undefined) return "text-muted-foreground";
  if (pct >= 80) return "text-emerald-600 dark:text-emerald-400";
  if (pct >= 60) return "text-blue-600 dark:text-blue-400";
  if (pct >= 40) return "text-amber-600 dark:text-amber-400";
  return "text-rose-600 dark:text-rose-400";
}

export function UserCoachAuditTab({
  companyId,
  selectedUnitId,
  canDelete = false,
}: UserCoachAuditTabProps) {
  const qc = useQueryClient();

  const [selectedUserId, setSelectedUserId] = useState<string>("");
  const [periodDays, setPeriodDays] = useState<string>("7");
  const [sampleLimit, setSampleLimit] = useState<string>("8");
  const [activeReportId, setActiveReportId] = useState<string | null>(null);
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);
  const [expandedConvId, setExpandedConvId] = useState<string | null>(null);
  const [complianceFilter, setComplianceFilter] = useState<
    "all" | "not_doing" | "pending_audit" | "doing_well" | "no_activity"
  >("all");

  const openReportModal = (reportId: string | null) => {
    if (!reportId) return;
    setActiveReportId(reportId);
    setExpandedConvId(null);
    setIsReportModalOpen(true);
  };

  // Estado da execução ao vivo (passo a passo sem timeout)
  const [isRunning, setIsRunning] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [progressLabel, setProgressLabel] = useState("");

  // 1. Usuários da empresa
  const { data: users } = useQuery({
    queryKey: ["audit-company-users", companyId],
    enabled: !!companyId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select("id, name, email, role, active")
        .eq("company_id", companyId)
        .eq("active", true)
        .order("name");
      if (error) throw error;
      return data || [];
    },
  });

  // 2. Histórico de relatórios salvos
  const { data: reports, isLoading: isLoadingReports } = useQuery({
    queryKey: ["user-coach-reports", companyId],
    enabled: !!companyId,
    queryFn: async () => {
      return await listUserCoachReportsAction({
        data: { companyId, limit: 40 },
      });
    },
  });

  // 3. Visão geral da equipe: nota, quem está fazendo e quem não está fazendo
  const { data: teamOverview, isLoading: isLoadingOverview } = useQuery({
    queryKey: ["user-coach-team-overview", companyId, periodDays, selectedUnitId],
    enabled: !!companyId,
    queryFn: async () => {
      return await getTeamAuditOverviewAction({
        data: {
          companyId,
          periodDays: Number(periodDays),
          unitId: selectedUnitId && selectedUnitId !== "all" ? selectedUnitId : null,
        },
      });
    },
  });

  const filteredTeamUsers = useMemo(() => {
    const list: TeamAuditUserOverview[] = teamOverview?.users || [];
    if (complianceFilter === "all") return list;
    return list.filter((u) => u.compliance_status === complianceFilter);
  }, [teamOverview, complianceFilter]);

  const activeReport = useMemo(() => {
    if (!reports || reports.length === 0) return null;
    if (activeReportId) {
      return reports.find((r: any) => r.id === activeReportId) || reports[0];
    }
    return reports[0];
  }, [reports, activeReportId]);

  const runAuditForSingleUser = async (
    targetUserId: string,
    targetName: string,
    prefixLabel = "",
  ): Promise<any | null> => {
    setProgressLabel(`${prefixLabel}Buscando conversas reais de ${targetName}...`);

    const listRes = await listUserConversationsForAuditAction({
      data: {
        companyId,
        targetUserId,
        periodDays: Number(periodDays),
        limit: Number(sampleLimit),
        unitId: selectedUnitId && selectedUnitId !== "all" ? selectedUnitId : null,
      },
    });

    const convs = listRes.conversations || [];
    if (convs.length === 0) {
      return null;
    }

    const auditedItems: AuditedConversationItem[] = [];
    for (let i = 0; i < convs.length; i++) {
      const c = convs[i];
      if (!prefixLabel) {
        const pct = Math.round(10 + ((i + 0.5) / convs.length) * 75);
        setProgressPct(pct);
      }
      setProgressLabel(
        `${prefixLabel}Analisando ${targetName} (${i + 1}/${convs.length}): ${c.contact_name}...`,
      );

      try {
        const item = await auditSingleConversationForUserAction({
          data: {
            companyId,
            targetUserId,
            targetUserName: targetName,
            conversationId: c.conversation_id,
          },
        });
        auditedItems.push(item);
      } catch (convErr: any) {
        console.warn(`Falha ao auditar conversa ${c.conversation_id}:`, convErr);
      }
    }

    if (auditedItems.length === 0) {
      return null;
    }

    if (!prefixLabel) setProgressPct(90);
    setProgressLabel(`${prefixLabel}Consolidando diagnóstico de vendas de ${targetName}...`);

    const saved = await consolidateUserCoachReportAction({
      data: {
        companyId,
        unitId: selectedUnitId && selectedUnitId !== "all" ? selectedUnitId : null,
        targetUserId,
        targetUserName: targetName,
        periodDays: Number(periodDays),
        periodStart: listRes.periodStart,
        periodEnd: listRes.periodEnd,
        items: auditedItems,
      },
    });

    return saved;
  };

  const handleRunAudit = async (overrideUserId?: string, overrideUserName?: string) => {
    const uid = overrideUserId || selectedUserId;
    if (!uid) {
      toast.error("Selecione um usuário para auditar.");
      return;
    }
    const targetUser = users?.find((u) => u.id === uid);
    const targetName = overrideUserName || targetUser?.name || targetUser?.email || "Usuário";
    if (overrideUserId) setSelectedUserId(overrideUserId);

    setIsRunning(true);
    setProgressPct(5);

    try {
      const saved = await runAuditForSingleUser(uid, targetName);
      if (!saved) {
        toast.info(
          `Nenhuma conversa com interação real de ${targetName} encontrada nos últimos ${periodDays} dias.`,
        );
        return;
      }

      setProgressPct(100);
      openReportModal(saved.id);
      qc.invalidateQueries({ queryKey: ["user-coach-reports", companyId] });
      qc.invalidateQueries({ queryKey: ["user-coach-team-overview", companyId] });
      toast.success(
        `Auditoria IA de ${targetName} concluída (${saved.conversations_analyzed} conversas)!`,
      );
    } catch (err: any) {
      toast.error("Erro ao gerar auditoria IA", { description: err?.message || String(err) });
    } finally {
      setIsRunning(false);
      setProgressLabel("");
      setProgressPct(0);
    }
  };

  const handleAuditAllActiveTeam = async () => {
    const candidates = (teamOverview?.users || []).filter((u) => u.handled_conversations > 0);
    if (candidates.length === 0) {
      toast.info(`Nenhum usuário com conversas atendidas nos últimos ${periodDays} dias.`);
      return;
    }

    setIsRunning(true);
    setProgressPct(2);
    let completed = 0;
    let lastSavedId: string | null = null;

    try {
      for (let i = 0; i < candidates.length; i++) {
        const u = candidates[i];
        setProgressPct(Math.round(((i + 0.2) / candidates.length) * 95));
        try {
          const saved = await runAuditForSingleUser(
            u.user_id,
            u.name,
            `[${i + 1}/${candidates.length}] `,
          );
          if (saved) {
            completed++;
            lastSavedId = saved.id;
          }
        } catch (err) {
          console.warn(`Erro ao auditar ${u.name}:`, err);
        }
      }

      setProgressPct(100);
      if (lastSavedId) setActiveReportId(lastSavedId);
      qc.invalidateQueries({ queryKey: ["user-coach-reports", companyId] });
      qc.invalidateQueries({ queryKey: ["user-coach-team-overview", companyId] });
      toast.success(`Auditoria em lote concluída: ${completed} usuário(s) auditado(s)!`);
    } finally {
      setIsRunning(false);
      setProgressLabel("");
      setProgressPct(0);
    }
  };

  const handleDeleteReport = async (reportId: string) => {
    if (!confirm("Excluir este relatório de auditoria?")) return;
    try {
      await deleteUserCoachReportAction({ data: { companyId, reportId } });
      if (activeReportId === reportId) {
        setActiveReportId(null);
        setIsReportModalOpen(false);
      }
      qc.invalidateQueries({ queryKey: ["user-coach-reports", companyId] });
      qc.invalidateQueries({ queryKey: ["user-coach-team-overview", companyId] });
      toast.success("Relatório excluído.");
    } catch (err: any) {
      toast.error("Erro ao excluir", { description: err?.message });
    }
  };

  const reportData: ConsolidatedUserCoachReportData | null = activeReport?.report_data || null;
  const conversationItems: AuditedConversationItem[] = Array.isArray(
    activeReport?.conversation_items,
  )
    ? activeReport.conversation_items
    : [];

  // Deduplica e normaliza etapas do funil (inclusive para relatórios já salvos antes do ajuste)
  const normalizedStageAverages = useMemo(() => {
    const raw = reportData?.stage_averages || [];
    const map = new Map<string, { label: string; sum: number; count: number }>();
    for (const st of raw) {
      const cleaned = String(st.etapa || "")
        .trim()
        .replace(/^(?:etapa|fase)\s*\d+\s*[:\-–]\s*/i, "")
        .trim();
      if (!cleaned) continue;
      const key = cleaned
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
      const prev = map.get(key);
      if (prev) {
        prev.sum += Number(st.avg_score || 0);
        prev.count += 1;
      } else {
        map.set(key, { label: cleaned, sum: Number(st.avg_score || 0), count: 1 });
      }
    }
    return Array.from(map.values()).map((v) => ({
      etapa: v.label,
      avg_score: Math.round((v.sum / v.count) * 10) / 10,
    }));
  }, [reportData]);

  return (
    <div className="space-y-6">
      {/* Barra de Disparo de Auditoria */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            Auditoria IA por Usuário (Condução, Playbook & IA ao-vivo)
          </CardTitle>
          <CardDescription className="text-xs">
            Analisa conversa por conversa de um vendedor/atendente, mede se ele está seguindo o
            Playbook, o Catálogo e as orientações do IA ao-vivo, e diagnostica exatamente por que
            não está convertendo.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">
                Usuário / Vendedor
              </label>
              <Select value={selectedUserId} onValueChange={setSelectedUserId} disabled={isRunning}>
                <SelectTrigger className="h-9">
                  <SelectValue placeholder="Selecione um usuário..." />
                </SelectTrigger>
                <SelectContent>
                  {users?.map((u) => (
                    <SelectItem key={u.id} value={u.id}>
                      {u.name || u.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Período</label>
              <Select value={periodDays} onValueChange={setPeriodDays} disabled={isRunning}>
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="7">Últimos 7 dias</SelectItem>
                  <SelectItem value="15">Últimos 15 dias</SelectItem>
                  <SelectItem value="30">Últimos 30 dias</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">
                Conversas a analisar
              </label>
              <Select value={sampleLimit} onValueChange={setSampleLimit} disabled={isRunning}>
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="5">Últimas 5 conversas</SelectItem>
                  <SelectItem value="8">Últimas 8 conversas</SelectItem>
                  <SelectItem value="12">Últimas 12 conversas</SelectItem>
                  <SelectItem value="15">Últimas 15 conversas</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <Button
              type="button"
              onClick={() => handleRunAudit()}
              disabled={isRunning || !selectedUserId}
              className="h-9 gap-2 cursor-pointer"
            >
              {isRunning ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Auditando...
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  Gerar Auditoria IA
                </>
              )}
            </Button>
          </div>

          {isRunning && (
            <div className="space-y-2 rounded-lg border bg-primary/5 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-primary flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {progressLabel}
                </span>
                <span className="font-mono text-muted-foreground">{progressPct}%</span>
              </div>
              <Progress value={progressPct} className="h-2" />
            </div>
          )}
        </CardContent>
      </Card>

      {/* PAINEL DA EQUIPE: NOTA, QUEM ESTÁ FAZENDO E QUEM NÃO ESTÁ FAZENDO */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                <Users className="h-4 w-4 text-primary" />
                Ranking da Equipe: Quem Está Fazendo vs. Quem Não Está Fazendo
              </CardTitle>
              <CardDescription className="text-xs">
                Cruza a última Auditoria IA, o uso e notas do IA ao-vivo e os atendimentos reais dos
                últimos {periodDays} dias.
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleAuditAllActiveTeam}
              disabled={
                isRunning ||
                isLoadingOverview ||
                !(teamOverview?.users || []).some((u: TeamAuditUserOverview) => u.handled_conversations > 0)
              }
              className="gap-1.5 cursor-pointer"
            >
              <Play className="h-3.5 w-3.5 text-primary" />
              Auditar Toda a Equipe Ativa
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* 4 Cards Resumo */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-lg border p-3 bg-muted/20">
              <p className="text-[11px] text-muted-foreground font-medium">Nota Média da Equipe</p>
              <p
                className={`text-2xl font-bold mt-0.5 ${
                  teamOverview?.summary?.team_avg_score !== null &&
                  teamOverview?.summary?.team_avg_score !== undefined
                    ? scoreColor(teamOverview.summary.team_avg_score)
                    : "text-muted-foreground"
                }`}
              >
                {teamOverview?.summary?.team_avg_score !== null &&
                teamOverview?.summary?.team_avg_score !== undefined
                  ? `${teamOverview.summary.team_avg_score.toFixed(1)}/10`
                  : "—"}
              </p>
              <p className="text-[10px] text-muted-foreground">
                {teamOverview?.summary?.audited_count ?? 0} auditado(s)
              </p>
            </div>

            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3">
              <p className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium flex items-center gap-1">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Estão Fazendo Certo
              </p>
              <p className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-0.5">
                {teamOverview?.summary?.doing_well_count ?? 0}
              </p>
              <p className="text-[10px] text-muted-foreground">
                Comprovado na auditoria (Nota ≥ 7 e segue IA)
              </p>
            </div>

            <div className="rounded-lg border border-rose-500/30 bg-rose-500/5 p-3">
              <p className="text-[11px] text-rose-700 dark:text-rose-400 font-medium flex items-center gap-1">
                <XCircle className="h-3.5 w-3.5" />
                Não Estão Fazendo
              </p>
              <p className="text-2xl font-bold text-rose-600 dark:text-rose-400 mt-0.5">
                {teamOverview?.summary?.not_doing_count ?? 0}
              </p>
              <p className="text-[10px] text-muted-foreground">
                Ignora IA/Playbook, nota baixa ou sem IA
              </p>
            </div>

            <div className="rounded-lg border border-blue-500/30 bg-blue-500/5 p-3">
              <p className="text-[11px] text-blue-700 dark:text-blue-400 font-medium flex items-center gap-1">
                <Brain className="h-3.5 w-3.5" />
                Aguardando Auditoria
              </p>
              <p className="text-2xl font-bold text-blue-600 dark:text-blue-400 mt-0.5">
                {teamOverview?.summary?.pending_audit_count ?? 0}
              </p>
              <p className="text-[10px] text-muted-foreground">
                Painel IA rodou — falta auditar execução
              </p>
            </div>
          </div>

          {/* Filtros rápidos */}
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                {
                  key: "all",
                  label: `Todos (${teamOverview?.summary?.total_users ?? 0})`,
                },
                {
                  key: "not_doing",
                  label: `Não estão fazendo (${teamOverview?.summary?.not_doing_count ?? 0})`,
                },
                {
                  key: "pending_audit",
                  label: `Aguardando auditoria (${teamOverview?.summary?.pending_audit_count ?? 0})`,
                },
                {
                  key: "doing_well",
                  label: `Fazendo certo (${teamOverview?.summary?.doing_well_count ?? 0})`,
                },
                {
                  key: "no_activity",
                  label: `Sem atividade (${teamOverview?.summary?.no_activity_count ?? 0})`,
                },
              ] as const
            ).map((f) => (
              <Button
                key={f.key}
                type="button"
                size="sm"
                variant={complianceFilter === f.key ? "default" : "outline"}
                onClick={() => setComplianceFilter(f.key)}
                className="h-7 text-xs cursor-pointer"
              >
                {f.label}
              </Button>
            ))}
          </div>

          {/* Tabela da Equipe */}
          {isLoadingOverview ? (
            <div className="flex items-center justify-center py-8 text-xs text-muted-foreground gap-2">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              Carregando aderência da equipe...
            </div>
          ) : filteredTeamUsers.length === 0 ? (
            <div className="text-center py-6 text-xs text-muted-foreground">
              Nenhum usuário neste filtro.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-xs">
                <thead className="bg-muted/40 border-b text-muted-foreground">
                  <tr>
                    <th className="text-left font-medium px-3 py-2">Atendente</th>
                    <th className="text-left font-medium px-3 py-2">Situação</th>
                    <th className="text-center font-medium px-3 py-2">Nota</th>
                    <th className="text-center font-medium px-3 py-2">Playbook</th>
                    <th className="text-center font-medium px-3 py-2">Seguiu IA</th>
                    <th className="text-center font-medium px-3 py-2">CRM</th>
                    <th className="text-center font-medium px-3 py-2">Atend. / Orientações IA</th>
                    <th className="text-right font-medium px-3 py-2">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {filteredTeamUsers.map((u) => (
                    <tr
                      key={u.user_id}
                      className={`hover:bg-muted/30 transition-colors ${
                        u.latest_audit_id && activeReport?.id === u.latest_audit_id
                          ? "bg-primary/5"
                          : ""
                      }`}
                    >
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-foreground">{u.name}</div>
                        <div className="text-[10px] text-muted-foreground">{u.role}</div>
                      </td>

                      <td className="px-3 py-2.5 max-w-[260px]">
                        <div className="flex items-center gap-1.5">
                          {u.compliance_status === "doing_well" ? (
                            <Badge className="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 text-[10px]">
                              Fazendo certo
                            </Badge>
                          ) : u.compliance_status === "not_doing" ? (
                            <Badge className="bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30 text-[10px]">
                              Não está fazendo
                            </Badge>
                          ) : u.compliance_status === "pending_audit" ? (
                            <Badge className="bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/30 text-[10px]">
                              Aguardando auditoria
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-[10px] text-muted-foreground">
                              Sem atividade
                            </Badge>
                          )}
                        </div>
                        <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug">
                          {u.compliance_reason}
                        </p>
                      </td>

                      <td className="px-3 py-2.5 text-center">
                        {u.effective_score !== null ? (
                          <div>
                            <span
                              className={`text-sm font-bold ${scoreColor(u.effective_score)}`}
                            >
                              {u.effective_score.toFixed(1)}
                            </span>
                            <div className="text-[9px] text-muted-foreground">
                              {u.score_source === "audit" ? "Auditoria" : "IA ao-vivo"}
                            </div>
                          </div>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>

                      <td className="px-3 py-2.5 text-center font-medium">
                        <span className={pctColor(u.playbook_adherence_pct)}>
                          {u.playbook_adherence_pct !== null ? `${u.playbook_adherence_pct}%` : "—"}
                        </span>
                      </td>

                      <td className="px-3 py-2.5 text-center font-medium">
                        <span className={pctColor(u.coach_adherence_pct)}>
                          {u.coach_adherence_pct !== null ? `${u.coach_adherence_pct}%` : "—"}
                        </span>
                      </td>

                      <td className="px-3 py-2.5 text-center font-medium">
                        <span className={pctColor(u.crm_discipline_pct)}>
                          {u.crm_discipline_pct !== null ? `${u.crm_discipline_pct}%` : "—"}
                        </span>
                      </td>

                      <td className="px-3 py-2.5 text-center">
                        <div className="font-medium">{u.handled_conversations} conv.</div>
                        <div className="text-[10px] text-muted-foreground">
                          {u.live_coach_uses > 0 ? (
                            <span className="text-blue-600 dark:text-blue-400">
                              {u.live_coach_uses} orient. IA
                            </span>
                          ) : (
                            <span className="text-rose-500">Sem IA</span>
                          )}
                        </div>
                      </td>

                      <td className="px-3 py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {u.latest_audit_id && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => openReportModal(u.latest_audit_id)}
                              className="h-7 px-2 text-[11px] gap-1 cursor-pointer"
                            >
                              <Eye className="h-3 w-3" />
                              Ver
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant={u.latest_audit_id ? "ghost" : "default"}
                            disabled={isRunning}
                            onClick={() => handleRunAudit(u.user_id, u.name)}
                            className="h-7 px-2 text-[11px] gap-1 cursor-pointer"
                          >
                            <Sparkles className="h-3 w-3" />
                            Auditar
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Modal do Relatório Detalhado */}
      <Dialog
        open={isReportModalOpen && !!activeReport && !!reportData}
        onOpenChange={setIsReportModalOpen}
      >
        <DialogContent className="flex flex-col max-w-5xl w-[95vw] max-h-[90vh] p-0 gap-0 overflow-hidden">
          {activeReport && reportData && (
            <>
              <DialogHeader className="px-6 py-4 pr-12 border-b bg-muted/20 shrink-0 text-left">
                <DialogTitle className="flex items-center gap-2 flex-wrap text-base sm:text-lg font-bold">
                  <span className="truncate">{activeReport.target_user?.name || "Usuário"}</span>
                  {getStatusBadge(activeReport.overall_status)}
                  <Badge variant="outline" className="text-xs font-normal">
                    Últimos {activeReport.period_days} dias · {activeReport.conversations_analyzed}{" "}
                    conversas
                  </Badge>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  Gerado em{" "}
                  {new Date(activeReport.created_at).toLocaleString("pt-BR", {
                    timeZone: "America/Sao_Paulo",
                  })}
                  {activeReport.model_used ? ` · Modelo: ${activeReport.model_used}` : ""}
                </DialogDescription>
              </DialogHeader>

              <div className="flex-1 overflow-y-auto overflow-x-hidden px-6 py-5 space-y-5 min-w-0">

          {/* 4 KPIs Principais */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Card className="p-4">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Nota Geral de Condução</span>
                <TrendingUp className="h-4 w-4 text-primary" />
              </div>
              <div className={`text-2xl font-bold mt-2 ${scoreColor(Number(activeReport.avg_score))}`}>
                {Number(activeReport.avg_score).toFixed(1)}
                <span className="text-sm font-normal text-muted-foreground">/10</span>
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                {reportData.metrics?.outcomes?.fechou || 0} fechou ·{" "}
                {reportData.metrics?.outcomes?.avancou || 0} avançou ·{" "}
                {reportData.metrics?.outcomes?.travou || 0} travou ·{" "}
                {reportData.metrics?.outcomes?.perdeu || 0} perdeu
              </p>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Aderência ao Playbook</span>
                <Target className="h-4 w-4 text-blue-500" />
              </div>
              <div className={`text-2xl font-bold mt-2 ${pctColor(activeReport.playbook_adherence_pct)}`}>
                {activeReport.playbook_adherence_pct}%
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                Catálogo, pagamento e condução
              </p>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Aderência ao IA ao-vivo</span>
                <Brain className="h-4 w-4 text-purple-500" />
              </div>
              <div className={`text-2xl font-bold mt-2 ${pctColor(activeReport.coach_adherence_pct)}`}>
                {activeReport.coach_adherence_pct !== null &&
                activeReport.coach_adherence_pct !== undefined
                  ? `${activeReport.coach_adherence_pct}%`
                  : "N/A"}
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                {reportData.metrics?.with_live_coach
                  ? `Medido em ${reportData.metrics.with_live_coach} conversa(s)`
                  : "IA ao-vivo não foi usado nessas conversas"}
              </p>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Disciplina de CRM</span>
                <ClipboardCheck className="h-4 w-4 text-emerald-500" />
              </div>
              <div className={`text-2xl font-bold mt-2 ${pctColor(activeReport.crm_discipline_pct)}`}>
                {activeReport.crm_discipline_pct}%
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                Nome, unidade, origem e card no CRM
              </p>
            </Card>
          </div>

          {/* Resumo Executivo + Desempenho por Etapa */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card className="lg:col-span-2">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-semibold">Resumo Executivo</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4 text-sm">
                <p className="leading-relaxed text-foreground/90">{activeReport.summary}</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t">
                  <div className="space-y-1">
                    <div className="text-xs font-semibold text-purple-600 dark:text-purple-400 flex items-center gap-1.5">
                      <Brain className="h-3.5 w-3.5" />
                      Uso & Aderência ao IA ao-vivo
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      {reportData.coach_adherence_analysis || "Sem dados suficientes."}
                    </p>
                  </div>
                  <div className="space-y-1">
                    <div className="text-xs font-semibold text-blue-600 dark:text-blue-400 flex items-center gap-1.5">
                      <Target className="h-3.5 w-3.5" />
                      Aderência ao Playbook & Catálogo
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      {reportData.playbook_adherence_analysis || "Sem dados suficientes."}
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-semibold">Nota por Etapa do Funil</CardTitle>
                <CardDescription className="text-xs">Onde o vendedor mais trava</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {normalizedStageAverages.length > 0 ? (
                  normalizedStageAverages.map((st) => (
                    <div key={st.etapa} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="truncate font-medium">{st.etapa}</span>
                        <span className={`font-bold ${scoreColor(st.avg_score)}`}>
                          {st.avg_score.toFixed(1)}
                        </span>
                      </div>
                      <Progress value={st.avg_score * 10} className="h-1.5" />
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-muted-foreground">Sem notas por etapa.</p>
                )}
              </CardContent>
            </Card>
          </div>

          {/* Por que não está vendendo */}
          {reportData.why_not_selling && reportData.why_not_selling.length > 0 && (
            <Card className="border-rose-500/20">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-semibold flex items-center gap-2 text-rose-600 dark:text-rose-400">
                  <ShieldAlert className="h-4 w-4" />
                  Por que não está vendendo (Principais Gargalos)
                </CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {reportData.why_not_selling.map((g, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg border bg-rose-500/5 border-rose-500/20 p-3 space-y-1.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <span className="font-semibold text-xs leading-snug break-words flex-1 min-w-[140px]">
                        {g.title}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {g.frequency && (
                          <Badge variant="outline" className="text-[10px]">
                            {g.frequency}
                          </Badge>
                        )}
                        <Badge
                          variant="outline"
                          className={`text-[10px] ${
                            g.impact === "alto"
                              ? "border-rose-500/40 text-rose-600 bg-rose-500/10"
                              : "border-amber-500/40 text-amber-600 bg-amber-500/10"
                          }`}
                        >
                          Impacto {g.impact}
                        </Badge>
                      </div>
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">{g.detail}</p>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {/* Pontos Fortes, Erros Recorrentes e Plano de Coaching 1:1 */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-semibold flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" />
                  Pontos Fortes
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="space-y-1.5 text-xs text-muted-foreground">
                  {reportData.strengths?.map((s, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <span className="text-emerald-500 mt-0.5">•</span>
                      <span>{s}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-semibold flex items-center gap-1.5 text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="h-4 w-4" />
                  Erros Recorrentes
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="space-y-1.5 text-xs text-muted-foreground">
                  {reportData.recurring_mistakes?.map((m, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <span className="text-amber-500 mt-0.5">•</span>
                      <span>{m}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-semibold flex items-center gap-1.5 text-primary">
                  <UserCheck className="h-4 w-4" />
                  Plano de Coaching 1:1
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2.5">
                {reportData.coaching_action_plan?.map((p, i) => (
                  <div key={i} className="rounded-md border p-2.5 bg-muted/20 space-y-1">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <span className="text-xs font-semibold leading-snug break-words flex-1 min-w-[120px]">
                        {p.title}
                      </span>
                      <Badge
                        variant="outline"
                        className={`text-[10px] shrink-0 ${
                          p.priority === "alta"
                            ? "border-rose-500/40 text-rose-600"
                            : "border-blue-500/40 text-blue-600"
                        }`}
                      >
                        {p.priority}
                      </Badge>
                    </div>
                    <p className="text-[11px] text-muted-foreground">{p.action}</p>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>

          {/* Auditoria Conversa por Conversa */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold">
                Detalhamento Conversa por Conversa ({conversationItems.length})
              </CardTitle>
              <CardDescription className="text-xs">
                Clique em uma conversa para ver o diagnóstico detalhado, o que foi seguido ou
                ignorado do IA ao-vivo e o que deveria ter sido feito.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {conversationItems.map((item) => {
                const isOpen = expandedConvId === item.conversation_id;
                return (
                  <div
                    key={item.conversation_id}
                    className="rounded-lg border bg-card overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedConvId(isOpen ? null : item.conversation_id)
                      }
                      className="w-full flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 text-left hover:bg-muted/40 transition-colors cursor-pointer"
                    >
                      <div className="flex items-start sm:items-center gap-3 flex-1 min-w-0">
                        <span
                          className={`text-sm font-bold w-10 shrink-0 ${scoreColor(item.score)}`}
                        >
                          {item.score.toFixed(1)}
                        </span>
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-medium truncate">
                            {item.contact_name}
                            {item.unit_name ? (
                              <span className="text-xs text-muted-foreground font-normal">
                                {" "}
                                · {item.unit_name}
                              </span>
                            ) : null}
                          </div>
                          <div className="text-[11px] text-muted-foreground line-clamp-2 sm:truncate">
                            Parou em: <strong>{item.stage_stopped}</strong>
                            {item.why_not_sold ? ` · ${item.why_not_sold}` : ""}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {getOutcomeBadge(item.outcome)}
                        <Badge variant="outline" className="text-[10px]">
                          Playbook {item.playbook_adherence_pct}%
                        </Badge>
                        {item.coach_adherence_pct !== null && (
                          <Badge
                            variant="outline"
                            className="text-[10px] border-purple-500/30 text-purple-600"
                          >
                            IA ao-vivo {item.coach_adherence_pct}%
                          </Badge>
                        )}
                        <Badge variant="outline" className="text-[10px]">
                          CRM {item.crm_discipline_pct}%
                        </Badge>
                        {isOpen ? (
                          <ChevronUp className="h-4 w-4 text-muted-foreground" />
                        ) : (
                          <ChevronDown className="h-4 w-4 text-muted-foreground" />
                        )}
                      </div>
                    </button>

                    {isOpen && (
                      <div className="border-t bg-muted/20 p-3.5 space-y-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-foreground/90">
                            <strong>Diagnóstico:</strong> {item.why_not_sold}
                          </p>
                          <Link
                            to="/conversations"
                            search={{ c: item.conversation_id }}
                            className="inline-flex items-center gap-1 text-primary hover:underline font-medium shrink-0"
                          >
                            Abrir conversa <ExternalLink className="h-3 w-3" />
                          </Link>
                        </div>

                        {item.suggested_fix && (
                          <div className="rounded-md bg-primary/5 border border-primary/20 p-2.5">
                            <span className="font-semibold text-primary">
                              O que deveria ter feito:{" "}
                            </span>
                            <span>{item.suggested_fix}</span>
                          </div>
                        )}

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          {item.mistakes.length > 0 && (
                            <div className="space-y-1">
                              <div className="font-semibold text-rose-600 flex items-center gap-1">
                                <XCircle className="h-3.5 w-3.5" /> Erros nesta conversa
                              </div>
                              <ul className="space-y-1 text-muted-foreground">
                                {item.mistakes.map((m, idx) => (
                                  <li key={idx}>• {m}</li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {item.strengths.length > 0 && (
                            <div className="space-y-1">
                              <div className="font-semibold text-emerald-600 flex items-center gap-1">
                                <CheckCircle2 className="h-3.5 w-3.5" /> Acertos nesta conversa
                              </div>
                              <ul className="space-y-1 text-muted-foreground">
                                {item.strengths.map((s, idx) => (
                                  <li key={idx}>• {s}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>

                        {item.had_live_coach &&
                          (item.followed_coach_suggestions.length > 0 ||
                            item.ignored_coach_suggestions.length > 0) && (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t">
                              <div>
                                <div className="font-semibold text-emerald-600 mb-1">
                                  Seguiu do IA ao-vivo:
                                </div>
                                <ul className="space-y-0.5 text-muted-foreground">
                                  {item.followed_coach_suggestions.length > 0 ? (
                                    item.followed_coach_suggestions.map((f, idx) => (
                                      <li key={idx}>✓ {f}</li>
                                    ))
                                  ) : (
                                    <li>Nenhuma orientação seguida.</li>
                                  )}
                                </ul>
                              </div>
                              <div>
                                <div className="font-semibold text-rose-600 mb-1">
                                  Ignorou do IA ao-vivo:
                                </div>
                                <ul className="space-y-0.5 text-muted-foreground">
                                  {item.ignored_coach_suggestions.length > 0 ? (
                                    item.ignored_coach_suggestions.map((ig, idx) => (
                                      <li key={idx}>✗ {ig}</li>
                                    ))
                                  ) : (
                                    <li>Nenhuma orientação ignorada.</li>
                                  )}
                                </ul>
                              </div>
                            </div>
                          )}
                      </div>
                    )}
                  </div>
                );
              })}
            </CardContent>
          </Card>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Histórico / Comparativo da Equipe */}
      {reports && reports.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <History className="h-4 w-4 text-primary" />
              Histórico de Auditorias da Equipe ({reports.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b text-muted-foreground text-left">
                    <th className="py-2 pr-3">Usuário</th>
                    <th className="py-2 px-2">Data</th>
                    <th className="py-2 px-2">Conversas</th>
                    <th className="py-2 px-2">Nota</th>
                    <th className="py-2 px-2">Playbook</th>
                    <th className="py-2 px-2">IA ao-vivo</th>
                    <th className="py-2 px-2">CRM</th>
                    <th className="py-2 px-2">Status</th>
                    <th className="py-2 pl-2 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {reports.map((r: any) => {
                    const isSelected = activeReport?.id === r.id;
                    return (
                      <tr
                        key={r.id}
                        className={`border-b last:border-0 hover:bg-muted/40 cursor-pointer ${
                          isSelected ? "bg-primary/5" : ""
                        }`}
                        onClick={() => openReportModal(r.id)}
                      >
                        <td className="py-2.5 pr-3 font-medium">
                          {r.target_user?.name || "Usuário"}
                        </td>
                        <td className="py-2.5 px-2 text-muted-foreground">
                          {new Date(r.created_at).toLocaleDateString("pt-BR")}
                        </td>
                        <td className="py-2.5 px-2">{r.conversations_analyzed}</td>
                        <td className={`py-2.5 px-2 font-bold ${scoreColor(Number(r.avg_score))}`}>
                          {Number(r.avg_score).toFixed(1)}
                        </td>
                        <td className="py-2.5 px-2">{r.playbook_adherence_pct}%</td>
                        <td className="py-2.5 px-2">
                          {r.coach_adherence_pct !== null && r.coach_adherence_pct !== undefined
                            ? `${r.coach_adherence_pct}%`
                            : "—"}
                        </td>
                        <td className="py-2.5 px-2">{r.crm_discipline_pct}%</td>
                        <td className="py-2.5 px-2">{getStatusBadge(r.overall_status)}</td>
                        <td
                          className="py-2.5 pl-2 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {canDelete && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-muted-foreground hover:text-destructive"
                              onClick={() => handleDeleteReport(r.id)}
                              title="Excluir relatório"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
