/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Sparkles,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Brain,
  TrendingUp,
  Clock,
  Headphones,
  Eye,
  Play,
  RefreshCw,
  Trash2,
  History,
  ShieldAlert,
  UserCheck,
  Target,
  FileBarChart2,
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
import {
  getCabinMetricsOverviewAction,
  listApplicatorCabinSessionsAction,
  auditSingleCabinSessionAction,
  consolidateApplicatorCoachReportAction,
  listCabinCoachReportsAction,
  deleteCabinCoachReportAction,
  type CabinSessionItem,
  type ApplicatorMetricsRow,
} from "@/lib/api/cabin-audit.functions";

interface CabinAuditTabProps {
  companyId: string;
  selectedUnitId: string | null;
  canDelete?: boolean;
}

function formatCurrency(val: number) {
  return (val || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatDuration(sec: number) {
  const m = Math.floor((sec || 0) / 60);
  const s = Math.floor((sec || 0) % 60);
  return `${m}m${s > 0 ? ` ${String(s).padStart(2, "0")}s` : ""}`;
}

function getAuditStatusBadge(status: string) {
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
    case "atencao":
      return (
        <Badge className="bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30">
          Atenção
        </Badge>
      );
    default:
      return (
        <Badge variant="outline" className="text-muted-foreground">
          Pendente
        </Badge>
      );
  }
}

function getCrmStatusBadge(status: string | null) {
  if (status === "won") {
    return (
      <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30">
        Ganho
      </Badge>
    );
  }
  if (status === "lost") {
    return (
      <Badge className="bg-rose-500/15 text-rose-700 dark:text-rose-400 border-rose-500/30">
        Perdido
      </Badge>
    );
  }
  if (status === "open") {
    return (
      <Badge className="bg-sky-500/15 text-sky-700 dark:text-sky-400 border-sky-500/30">
        Em Aberto
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-muted-foreground">
      Sem Card
    </Badge>
  );
}

export function CabinAuditTab({ companyId, selectedUnitId, canDelete = false }: CabinAuditTabProps) {
  const qc = useQueryClient();
  const [periodDays, setPeriodDays] = useState<number>(15);
  const [selectedApplicatorKey, setSelectedApplicatorKey] = useState<string>("all");
  const [auditingSessionId, setAuditingSessionId] = useState<string | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState({ current: 0, total: 0, label: "" });
  const [selectedSessionModal, setSelectedSessionModal] = useState<CabinSessionItem | null>(null);
  const [selectedReportModal, setSelectedReportModal] = useState<any | null>(null);

  const {
    data: overview,
    isLoading: loadingOverview,
    refetch: refetchOverview,
  } = useQuery({
    queryKey: ["cabin-audit-overview", companyId, selectedUnitId, periodDays],
    enabled: !!companyId,
    queryFn: () =>
      getCabinMetricsOverviewAction({
        data: { companyId, unitId: selectedUnitId, periodDays },
      }),
  });

  const {
    data: sessions,
    isLoading: loadingSessions,
    refetch: refetchSessions,
  } = useQuery({
    queryKey: ["cabin-audit-sessions", companyId, selectedUnitId, selectedApplicatorKey, periodDays],
    enabled: !!companyId,
    queryFn: () =>
      listApplicatorCabinSessionsAction({
        data: {
          companyId,
          unitId: selectedUnitId,
          applicatorKey: selectedApplicatorKey,
          periodDays,
        },
      }),
  });

  const { data: reports, refetch: refetchReports } = useQuery({
    queryKey: ["cabin-coach-reports", companyId, selectedUnitId],
    enabled: !!companyId,
    queryFn: () =>
      listCabinCoachReportsAction({
        data: { companyId, unitId: selectedUnitId },
      }),
  });

  const selectedApplicatorRow: ApplicatorMetricsRow | null = useMemo(() => {
    if (selectedApplicatorKey === "all" || !overview?.applicators) return null;
    return overview.applicators.find((a) => a.applicator_key === selectedApplicatorKey) || null;
  }, [overview, selectedApplicatorKey]);

  const refreshAll = () => {
    refetchOverview();
    refetchSessions();
    refetchReports();
  };

  const handleAuditSingle = async (session: CabinSessionItem) => {
    setAuditingSessionId(session.id);
    try {
      const updated = await auditSingleCabinSessionAction({
        data: { companyId, sessionId: session.id },
      });
      toast.success(`Sessão de ${session.client_name} auditada: nota ${updated.audit_score}/10`);
      qc.invalidateQueries({ queryKey: ["cabin-audit-overview"] });
      qc.invalidateQueries({ queryKey: ["cabin-audit-sessions"] });
      if (selectedSessionModal?.id === session.id) {
        setSelectedSessionModal(updated);
      }
    } catch (err: any) {
      toast.error("Erro ao auditar sessão", { description: err?.message });
    } finally {
      setAuditingSessionId(null);
    }
  };

  const handleAuditBatchAndConsolidate = async (consolidateAfter: boolean) => {
    const list = sessions || [];
    const toAudit = list.filter((s) => s.audit_score == null).slice(0, 15);
    const auditedIds = list.filter((s) => s.audit_score != null).map((s) => s.id);

    if (toAudit.length === 0 && !consolidateAfter) {
      toast.info("Todas as sessões listadas já foram auditadas.");
      return;
    }

    setBatchRunning(true);
    try {
      const newlyAuditedIds: string[] = [];
      for (let i = 0; i < toAudit.length; i++) {
        const s = toAudit[i];
        setBatchProgress({
          current: i + 1,
          total: toAudit.length,
          label: `Auditando ${s.client_name} (${i + 1}/${toAudit.length})...`,
        });
        try {
          await auditSingleCabinSessionAction({
            data: { companyId, sessionId: s.id },
          });
          newlyAuditedIds.push(s.id);
        } catch (err: any) {
          console.warn("[CabinAudit] Erro na sessão", s.id, err);
        }
      }

      const allAuditedIds = Array.from(new Set([...auditedIds, ...newlyAuditedIds]));

      if (consolidateAfter && selectedApplicatorRow && allAuditedIds.length > 0) {
        setBatchProgress({
          current: toAudit.length,
          total: toAudit.length,
          label: `Consolidando relatório de ${selectedApplicatorRow.applicator_name}...`,
        });
        const report = await consolidateApplicatorCoachReportAction({
          data: {
            companyId,
            unitId: selectedUnitId,
            applicatorUserId: selectedApplicatorRow.applicator_user_id,
            applicatorName: selectedApplicatorRow.applicator_name,
            applicatorBelleCode: selectedApplicatorRow.applicator_belle_code,
            periodDays,
            sessionIds: allAuditedIds,
          },
        });
        toast.success(`Relatório consolidado de ${selectedApplicatorRow.applicator_name} gerado!`);
        setSelectedReportModal(report);
      } else if (newlyAuditedIds.length > 0) {
        toast.success(`${newlyAuditedIds.length} sessão(ões) auditada(s) com sucesso!`);
      }

      refreshAll();
    } catch (err: any) {
      toast.error("Erro na auditoria em lote", { description: err?.message });
    } finally {
      setBatchRunning(false);
      setBatchProgress({ current: 0, total: 0, label: "" });
    }
  };

  const handleDeleteReport = async (reportId: string) => {
    if (!window.confirm("Excluir este relatório consolidado de cabine?")) return;
    try {
      await deleteCabinCoachReportAction({ data: { companyId, reportId } });
      toast.success("Relatório excluído.");
      refetchReports();
    } catch (err: any) {
      toast.error("Erro ao excluir", { description: err?.message });
    }
  };

  const totals = overview?.totals;

  return (
    <div className="space-y-6">
      {/* HEADER & CONTROLES */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-amber-500" />
            Auditoria IA & Revenda na Cabine (Belle Copilot)
          </h2>
          <p className="text-xs text-muted-foreground">
            Cruza o que o Live Sales Coach sugeriu na maca, a transcrição real do áudio e a conversão das oportunidades no CRM.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select value={String(periodDays)} onValueChange={(v) => setPeriodDays(Number(v))}>
            <SelectTrigger className="w-[140px] h-9 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7">Últimos 7 dias</SelectItem>
              <SelectItem value="15">Últimos 15 dias</SelectItem>
              <SelectItem value="30">Últimos 30 dias</SelectItem>
              <SelectItem value="60">Últimos 60 dias</SelectItem>
            </SelectContent>
          </Select>

          <Select value={selectedApplicatorKey} onValueChange={setSelectedApplicatorKey}>
            <SelectTrigger className="w-[210px] h-9 text-xs">
              <SelectValue placeholder="Todas as aplicadoras" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todas as aplicadoras</SelectItem>
              {(overview?.applicators || []).map((a) => (
                <SelectItem key={a.applicator_key} value={a.applicator_key}>
                  {a.applicator_name} ({a.sessions_total})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button variant="outline" size="sm" onClick={refreshAll} className="h-9 gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />
            Atualizar
          </Button>
        </div>
      </div>

      {/* KPI CARDS */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="text-xs">Sessões na Cabine</CardDescription>
            <CardTitle className="text-2xl">{totals?.sessions_total ?? 0}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground flex items-center gap-1">
            <Clock className="h-3.5 w-3.5" />
            Média {totals?.avg_duration_min ?? 0} min/sessão
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="text-xs">Orçamentos Lançados</CardDescription>
            <CardTitle className="text-2xl">{totals?.opportunities_launched ?? 0}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {totals?.launch_rate_pct ?? 0}% das sessões
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="text-xs">Vendas Ganhas (CRM)</CardDescription>
            <CardTitle className="text-2xl text-emerald-600 dark:text-emerald-400">
              {totals?.opportunities_won ?? 0}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Conversão: <strong>{totals?.conversion_pct ?? 0}%</strong> ({totals?.opportunities_open ?? 0} abertas)
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="text-xs">Receita Gerada</CardDescription>
            <CardTitle className="text-xl text-emerald-600 dark:text-emerald-400">
              {formatCurrency(totals?.revenue_won ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground truncate">
            Em aberto: {formatCurrency(totals?.revenue_pipeline ?? 0)}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="text-xs">Nota Média / Aderência IA</CardDescription>
            <CardTitle className="text-2xl flex items-baseline gap-2">
              <span>{totals?.avg_score != null ? totals.avg_score.toFixed(1) : "—"}</span>
              <span className="text-xs font-normal text-muted-foreground">
                {totals?.avg_coach_adherence_pct != null ? `• ${totals.avg_coach_adherence_pct}% IA` : ""}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {totals?.sessions_audited ?? 0} sessões auditadas
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="text-xs">Alertas Orçamento Fake</CardDescription>
            <CardTitle
              className={`text-2xl ${(totals?.fake_budget_count ?? 0) > 0 ? "text-rose-600 dark:text-rose-400" : ""}`}
            >
              {totals?.fake_budget_count ?? 0}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Orçamento sem evidência na fala
          </CardContent>
        </Card>
      </div>

      {/* RANKING POR APLICADORA */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <TrendingUp className="h-4 w-4 text-primary" />
            Ranking de Condução & Revenda por Aplicadora
          </CardTitle>
          <CardDescription className="text-xs">
            Cadastre o <strong>Código do Belle</strong> em Configurações → Usuários para vincular automaticamente cada aplicadora ao perfil do Atendi.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingOverview ? (
            <div className="flex items-center justify-center py-8 text-sm text-muted-foreground gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> Carregando métricas da cabine...
            </div>
          ) : !overview?.applicators?.length ? (
            <div className="text-center py-10 text-sm text-muted-foreground">
              Nenhuma sessão da cabine recebida neste período. Finalize atendimentos no Modo Cabine do Belle Copilot para popular este painel automaticamente.
            </div>
          ) : (
            <div className="rounded-md border overflow-x-auto">
              <table className="w-full text-xs sm:text-sm min-w-[820px]">
                <thead>
                  <tr className="border-b bg-muted/50 text-left">
                    <th className="p-3 font-medium">Aplicadora</th>
                    <th className="p-3 font-medium text-center">Sessões</th>
                    <th className="p-3 font-medium text-center">Orçamentos</th>
                    <th className="p-3 font-medium text-center">Ganhos / Conv.</th>
                    <th className="p-3 font-medium text-right">Receita Gerada</th>
                    <th className="p-3 font-medium text-center">Nota IA</th>
                    <th className="p-3 font-medium text-center">Aderência IA</th>
                    <th className="p-3 font-medium text-center">Alerta Fake</th>
                    <th className="p-3 font-medium text-right">Ação</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.applicators.map((a) => (
                    <tr
                      key={a.applicator_key}
                      className={`border-b last:border-0 hover:bg-muted/40 transition-colors ${
                        selectedApplicatorKey === a.applicator_key ? "bg-primary/5" : ""
                      }`}
                    >
                      <td className="p-3">
                        <div className="font-medium flex items-center gap-1.5">
                          <span>{a.applicator_name}</span>
                          {a.applicator_user_id && (
                            <span title="Vinculada a usuário do Atendi">
                              <UserCheck className="h-3.5 w-3.5 text-emerald-500" />
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-muted-foreground flex items-center gap-1.5 mt-0.5">
                          {a.applicator_belle_code && (
                            <span className="font-mono bg-amber-500/10 text-amber-700 dark:text-amber-400 px-1.5 rounded">
                              Belle: {a.applicator_belle_code}
                            </span>
                          )}
                          {a.unit_names.length > 0 && <span>• {a.unit_names.join(", ")}</span>}
                        </div>
                      </td>
                      <td className="p-3 text-center">
                        <div className="font-medium">{a.sessions_total}</div>
                        <div className="text-[10px] text-muted-foreground">
                          ~{a.avg_duration_min}m (meta {a.avg_target_min}m)
                        </div>
                      </td>
                      <td className="p-3 text-center font-medium">{a.opportunities_launched}</td>
                      <td className="p-3 text-center">
                        <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                          {a.opportunities_won}
                        </span>
                        <span className="text-muted-foreground"> ({a.conversion_pct}%)</span>
                      </td>
                      <td className="p-3 text-right font-semibold text-emerald-600 dark:text-emerald-400">
                        {formatCurrency(a.revenue_won)}
                      </td>
                      <td className="p-3 text-center font-semibold">
                        {a.avg_score != null ? `${a.avg_score.toFixed(1)}/10` : "—"}
                      </td>
                      <td className="p-3 text-center">
                        {a.avg_coach_adherence_pct != null ? `${a.avg_coach_adherence_pct}%` : "—"}
                      </td>
                      <td className="p-3 text-center">
                        {a.fake_budget_count > 0 ? (
                          <Badge className="bg-rose-500/15 text-rose-600 border-rose-500/30">
                            {a.fake_budget_count}
                          </Badge>
                        ) : (
                          <span className="text-muted-foreground">0</span>
                        )}
                      </td>
                      <td className="p-3 text-right">
                        <Button
                          size="sm"
                          variant={selectedApplicatorKey === a.applicator_key ? "default" : "outline"}
                          className="h-7 text-xs"
                          onClick={() => setSelectedApplicatorKey(a.applicator_key)}
                        >
                          Filtrar & Auditar
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* BARRA DE AUDITORIA EM LOTE */}
      <Card>
        <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <Brain className="h-4 w-4 text-primary" />
              Sessões da Cabine {selectedApplicatorRow ? `— ${selectedApplicatorRow.applicator_name}` : ""}
            </CardTitle>
            <CardDescription className="text-xs">
              Audite sessões individualmente ou em lote para verificar aderência às falas do Live Coach e gerar o plano de coaching.
            </CardDescription>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={batchRunning || !sessions?.length}
              onClick={() => handleAuditBatchAndConsolidate(false)}
              className="gap-1.5 text-xs"
            >
              {batchRunning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              Auditar Pendentes
            </Button>
            {selectedApplicatorRow && (
              <Button
                size="sm"
                disabled={batchRunning || !sessions?.length}
                onClick={() => handleAuditBatchAndConsolidate(true)}
                className="gap-1.5 text-xs"
              >
                {batchRunning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                Auditar & Gerar Relatório 1:1
              </Button>
            )}
          </div>
        </CardHeader>

        {batchRunning && (
          <div className="px-6 pb-3 space-y-1.5">
            <div className="text-xs text-muted-foreground flex items-center justify-between">
              <span>{batchProgress.label}</span>
              {batchProgress.total > 0 && (
                <span>{Math.round((batchProgress.current / batchProgress.total) * 100)}%</span>
              )}
            </div>
            <Progress
              value={batchProgress.total > 0 ? (batchProgress.current / batchProgress.total) * 100 : 100}
              className="h-2"
            />
          </div>
        )}

        <CardContent>
          {loadingSessions ? (
            <div className="flex items-center justify-center py-8 text-sm text-muted-foreground gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> Carregando sessões...
            </div>
          ) : !sessions?.length ? (
            <div className="text-center py-8 text-sm text-muted-foreground">
              Nenhuma sessão encontrada para o filtro atual.
            </div>
          ) : (
            <div className="rounded-md border overflow-x-auto">
              <table className="w-full text-xs sm:text-sm min-w-[860px]">
                <thead>
                  <tr className="border-b bg-muted/50 text-left">
                    <th className="p-3 font-medium">Data / Cliente</th>
                    <th className="p-3 font-medium">Aplicadora</th>
                    <th className="p-3 font-medium">Oferta CRM</th>
                    <th className="p-3 font-medium text-center">Status CRM</th>
                    <th className="p-3 font-medium text-center">Auditoria IA</th>
                    <th className="p-3 font-medium text-center">Aderência IA</th>
                    <th className="p-3 font-medium text-right">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.map((s) => (
                    <tr key={s.id} className="border-b last:border-0 hover:bg-muted/40">
                      <td className="p-3">
                        <div className="font-medium flex items-center gap-1.5">
                          <span>{s.client_name}</span>
                          {s.fake_budget_alert && (
                            <Badge className="bg-rose-500/15 text-rose-600 border-rose-500/30 text-[10px]">
                              <ShieldAlert className="h-3 w-3 mr-1" />
                              Orçamento Fake
                            </Badge>
                          )}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {new Date(s.finished_at).toLocaleString("pt-BR", {
                            day: "2-digit",
                            month: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}{" "}
                          • {formatDuration(s.duration_seconds)} (meta {s.target_minutes}m)
                          {s.unit_name ? ` • ${s.unit_name}` : ""}
                        </div>
                      </td>
                      <td className="p-3">{s.applicator_name}</td>
                      <td className="p-3">
                        <div className="font-medium truncate max-w-[200px]">
                          {s.launched_offer_title || "—"}
                        </div>
                        {s.launched_offer_value > 0 && (
                          <div className="text-[11px] text-muted-foreground">
                            {formatCurrency(s.launched_offer_value)}
                          </div>
                        )}
                      </td>
                      <td className="p-3 text-center">{getCrmStatusBadge(s.opportunity_status)}</td>
                      <td className="p-3 text-center">
                        <div className="flex flex-col items-center gap-1">
                          {getAuditStatusBadge(s.audit_status)}
                          {s.audit_score != null && (
                            <span className="text-[11px] font-semibold">{s.audit_score.toFixed(1)}/10</span>
                          )}
                        </div>
                      </td>
                      <td className="p-3 text-center font-medium">
                        {s.coach_adherence_pct != null ? `${s.coach_adherence_pct}%` : "—"}
                      </td>
                      <td className="p-3 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1.5">
                          {s.audio_drive_url && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-xs"
                              asChild
                              title="Ouvir áudio no Google Drive"
                            >
                              <a href={s.audio_drive_url} target="_blank" rel="noreferrer">
                                <Headphones className="h-3.5 w-3.5 text-primary" />
                              </a>
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs gap-1"
                            onClick={() => setSelectedSessionModal(s)}
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Ver
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-7 px-2 text-xs gap-1"
                            disabled={auditingSessionId === s.id || batchRunning}
                            onClick={() => handleAuditSingle(s)}
                          >
                            {auditingSessionId === s.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="h-3.5 w-3.5" />
                            )}
                            {s.audit_score != null ? "Reauditar" : "Auditar"}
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

      {/* HISTÓRICO DE RELATÓRIOS CONSOLIDADOS */}
      {reports && reports.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <History className="h-4 w-4 text-primary" />
              Relatórios Consolidados de Coaching (Aplicadoras)
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {reports.map((rep: any) => (
              <div
                key={rep.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-lg border bg-card hover:bg-muted/30 transition-colors"
              >
                <div className="space-y-0.5">
                  <div className="font-medium text-sm flex items-center gap-2 flex-wrap">
                    <span>{rep.applicator_name}</span>
                    {getAuditStatusBadge(rep.overall_status)}
                    <span className="text-xs font-semibold">{Number(rep.avg_score).toFixed(1)}/10</span>
                    <span className="text-xs text-muted-foreground">
                      • {rep.sessions_analyzed} sessões • {rep.coach_adherence_pct ?? 0}% IA • {rep.crm_conversion_pct ?? 0}% CRM
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground line-clamp-1">{rep.summary}</p>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs gap-1"
                    onClick={() => setSelectedReportModal(rep)}
                  >
                    <FileBarChart2 className="h-3.5 w-3.5" />
                    Abrir Relatório
                  </Button>
                  {canDelete && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-rose-600"
                      onClick={() => handleDeleteReport(rep.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* MODAL DETALHES DA SESSÃO (IA PEDIU x TRANSCRIÇÃO x AUDITORIA) */}
      <Dialog open={!!selectedSessionModal} onOpenChange={(o) => !o && setSelectedSessionModal(null)}>
        <DialogContent className="flex flex-col max-w-4xl w-[95vw] max-h-[90vh] p-0 gap-0 overflow-hidden">
          {selectedSessionModal && (
            <>
              <DialogHeader className="px-6 py-4 pr-12 border-b bg-muted/20 shrink-0 text-left">
                <DialogTitle className="flex items-center gap-2 flex-wrap">
                  <span>{selectedSessionModal.client_name}</span>
                  {getAuditStatusBadge(selectedSessionModal.audit_status)}
                  {getCrmStatusBadge(selectedSessionModal.opportunity_status)}
                </DialogTitle>
                <DialogDescription>
                  Aplicadora: {selectedSessionModal.applicator_name} •{" "}
                  {formatDuration(selectedSessionModal.duration_seconds)} (meta{" "}
                  {selectedSessionModal.target_minutes}m)
                </DialogDescription>
              </DialogHeader>

              <div className="flex-1 overflow-y-auto overflow-x-hidden px-6 py-5 space-y-4 text-sm min-w-0">
                {selectedSessionModal.audio_drive_url && (
                  <div className="flex items-center justify-between p-3 rounded-lg bg-primary/5 border border-primary/20">
                    <span className="text-xs font-medium flex items-center gap-2">
                      <Headphones className="h-4 w-4 text-primary" />
                      Gravação completa da cabine disponível no Google Drive
                    </span>
                    <Button size="sm" asChild className="h-7 text-xs">
                      <a href={selectedSessionModal.audio_drive_url} target="_blank" rel="noreferrer">
                        Ouvir Áudio
                      </a>
                    </Button>
                  </div>
                )}

                {selectedSessionModal.fake_budget_alert && (
                  <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                    <div>
                      <strong>Alerta de Orçamento Fake:</strong>{" "}
                      {selectedSessionModal.audit_data?.fake_budget_reason ||
                        "Não foi encontrada evidência na fala compatível com o orçamento lançado no CRM."}
                    </div>
                  </div>
                )}

                {/* DIAGNÓSTICO IA */}
                {selectedSessionModal.audit_data && (
                  <div className="space-y-3 p-3.5 rounded-lg border bg-muted/20">
                    <div className="flex items-center justify-between">
                      <h4 className="font-semibold text-xs uppercase tracking-wide text-muted-foreground">
                        Diagnóstico da Auditoria IA
                      </h4>
                      <span className="text-xs font-semibold">
                        Nota {selectedSessionModal.audit_score?.toFixed(1)}/10 • Aderência IA{" "}
                        {selectedSessionModal.coach_adherence_pct ?? 0}% • Playbook{" "}
                        {selectedSessionModal.playbook_adherence_pct ?? 0}%
                      </span>
                    </div>
                    <p className="text-xs">{selectedSessionModal.audit_data.summary}</p>

                    <div className="grid sm:grid-cols-2 gap-3 text-xs">
                      <div className="space-y-1">
                        <div className="font-semibold text-emerald-600 flex items-center gap-1">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Seguiu da IA / Pontos Fortes
                        </div>
                        <ul className="list-disc pl-4 space-y-0.5 text-muted-foreground">
                          {[
                            ...(selectedSessionModal.audit_data.followed_coach_suggestions || []),
                            ...(selectedSessionModal.audit_data.strengths || []),
                          ].map((item, i) => (
                            <li key={i}>{item}</li>
                          ))}
                        </ul>
                      </div>
                      <div className="space-y-1">
                        <div className="font-semibold text-rose-600 flex items-center gap-1">
                          <XCircle className="h-3.5 w-3.5" /> Ignorou da IA / Erros
                        </div>
                        <ul className="list-disc pl-4 space-y-0.5 text-muted-foreground">
                          {[
                            ...(selectedSessionModal.audit_data.ignored_coach_suggestions || []),
                            ...(selectedSessionModal.audit_data.mistakes || []),
                            ...(selectedSessionModal.audit_data.objections_missed || []),
                          ].map((item, i) => (
                            <li key={i}>{item}</li>
                          ))}
                        </ul>
                      </div>
                    </div>

                    {selectedSessionModal.audit_data.suggested_fix && (
                      <div className="p-2.5 rounded bg-amber-500/10 border border-amber-500/25 text-xs">
                        <strong>Orientação prática para o próximo atendimento:</strong>{" "}
                        {selectedSessionModal.audit_data.suggested_fix}
                      </div>
                    )}
                  </div>
                )}

                {/* COMPARAÇÃO LADO A LADO: IA SUGERIU x TRANSCRIÇÃO REAL */}
                <div className="grid md:grid-cols-2 gap-3">
                  <div className="rounded-lg border p-3 space-y-2">
                    <h4 className="text-xs font-semibold uppercase text-muted-foreground flex items-center gap-1.5">
                      <Target className="h-3.5 w-3.5 text-amber-500" /> O que a IA sugeriu na cabine
                    </h4>
                    {selectedSessionModal.coach_timeline?.length ? (
                      <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                        {selectedSessionModal.coach_timeline.map((step, idx) => (
                          <div key={idx} className="p-2 rounded bg-muted/40 text-xs space-y-0.5">
                            <div className="font-semibold text-[11px] text-primary">
                              #{idx + 1} • {step.etapa || "gancho"} ({step.ofertaTitulo || "Oferta"})
                            </div>
                            <p className="italic text-muted-foreground">"{step.fala}"</p>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground italic">
                        Nenhuma sugestão do Live Coach registrada.
                      </p>
                    )}
                  </div>

                  <div className="rounded-lg border p-3 space-y-2">
                    <h4 className="text-xs font-semibold uppercase text-muted-foreground">
                      Transcrição capturada na cabine
                    </h4>
                    <div className="max-h-60 overflow-y-auto text-xs text-muted-foreground whitespace-pre-wrap bg-muted/20 p-2 rounded">
                      {selectedSessionModal.transcript || "Nenhuma transcrição capturada nesta sessão."}
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* MODAL RELATÓRIO CONSOLIDADO */}
      <Dialog open={!!selectedReportModal} onOpenChange={(o) => !o && setSelectedReportModal(null)}>
        <DialogContent className="flex flex-col max-w-3xl w-[95vw] max-h-[90vh] p-0 gap-0 overflow-hidden">
          {selectedReportModal && (
            <>
              <DialogHeader className="px-6 py-4 pr-12 border-b bg-muted/20 shrink-0 text-left">
                <DialogTitle className="flex items-center gap-2 flex-wrap">
                  <span>Relatório 1:1 — {selectedReportModal.applicator_name}</span>
                  {getAuditStatusBadge(selectedReportModal.overall_status)}
                </DialogTitle>
                <DialogDescription>
                  {selectedReportModal.sessions_analyzed} sessões • Nota{" "}
                  {Number(selectedReportModal.avg_score).toFixed(1)}/10 • Aderência IA{" "}
                  {selectedReportModal.coach_adherence_pct ?? 0}% • Conversão CRM{" "}
                  {selectedReportModal.crm_conversion_pct ?? 0}%
                </DialogDescription>
              </DialogHeader>

              <div className="flex-1 overflow-y-auto overflow-x-hidden px-6 py-5 space-y-4 text-xs min-w-0">
                <p className="text-sm">{selectedReportModal.summary}</p>

                {selectedReportModal.report_data?.coach_adherence_analysis && (
                  <div className="p-3 rounded-lg border bg-muted/20 space-y-1">
                    <div className="font-semibold">Aderência ao Live Sales Coach</div>
                    <p className="text-muted-foreground">
                      {selectedReportModal.report_data.coach_adherence_analysis}
                    </p>
                  </div>
                )}

                {selectedReportModal.report_data?.why_not_selling?.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="font-semibold">Principais motivos de perda na revenda</div>
                    {selectedReportModal.report_data.why_not_selling.map((item: any, i: number) => (
                      <div key={i} className="p-2.5 rounded border bg-rose-500/5 border-rose-500/20">
                        <div className="font-semibold">
                          {item.title} <span className="font-normal text-muted-foreground">({item.frequency})</span>
                        </div>
                        <p className="text-muted-foreground mt-0.5">{item.detail}</p>
                      </div>
                    ))}
                  </div>
                )}

                {selectedReportModal.report_data?.coaching_action_plan?.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="font-semibold">Plano de Coaching 1:1</div>
                    {selectedReportModal.report_data.coaching_action_plan.map((act: any, i: number) => (
                      <div key={i} className="p-2.5 rounded border bg-emerald-500/5 border-emerald-500/20">
                        <div className="font-semibold">{act.title}</div>
                        <p className="text-muted-foreground mt-0.5">{act.action}</p>
                        {act.expected_impact && (
                          <p className="text-emerald-700 dark:text-emerald-400 mt-1">
                            Impacto esperado: {act.expected_impact}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
