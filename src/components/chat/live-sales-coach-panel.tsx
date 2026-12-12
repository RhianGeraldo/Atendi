/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth-context";
import {
  Sparkles,
  Bot,
  RefreshCw,
  Copy,
  Check,
  ArrowDownLeft,
  AlertTriangle,
  Lightbulb,
  Building2,
  Tag,
  Target,
  Calendar,
  Loader2,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Trophy,
  CheckCircle2,
  Circle,
  MessageSquareText,
  Flame,
  User,
  ShieldAlert,
  Zap,
  Compass,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  liveSalesCoachAction,
  applyCoachSystemActionAction,
  type LiveSalesCoachData,
} from "@/lib/api/chat.functions";
import { ConvRow } from "./conversation-types";

interface LiveSalesCoachPanelProps {
  conv: ConvRow;
  onInsertMessage?: (text: string) => void;
  onOpenContactInfo?: () => void;
}

function ScoreRing({
  score,
  breakdown,
  awaitingFirstReply,
}: {
  score: number;
  breakdown?: LiveSalesCoachData["score_breakdown"];
  awaitingFirstReply?: boolean;
}) {
  if (awaitingFirstReply) {
    return (
      <div
        title="Aguardando sua 1ª resposta ao cliente para começar a pontuar o atendimento"
        className="relative h-9 w-9 shrink-0 flex items-center justify-center cursor-help rounded-full border-2 border-dashed border-muted-foreground/35 bg-muted/40"
      >
        <span className="text-[10px] font-bold text-muted-foreground">--</span>
      </div>
    );
  }

  const clamped = Math.max(0, Math.min(10, Number(score) || 0));
  const radius = 15;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (clamped / 10) * circumference;

  const strokeClass =
    clamped >= 8 ? "stroke-emerald-500" : clamped >= 6 ? "stroke-amber-500" : "stroke-rose-500";

  const textClass =
    clamped >= 8
      ? "text-emerald-600 dark:text-emerald-400"
      : clamped >= 6
        ? "text-amber-600 dark:text-amber-400"
        : "text-rose-600 dark:text-rose-400";

  const tooltip = breakdown
    ? `Nota ${clamped.toFixed(1)}/10 · Empatia ${breakdown.empatia} · Investigação ${breakdown.investigacao} · Playbook ${breakdown.playbook} · Condução ${breakdown.conducao}`
    : `Nota do atendimento: ${clamped.toFixed(1)}/10`;

  return (
    <div
      title={tooltip}
      className="relative h-9 w-9 shrink-0 flex items-center justify-center cursor-help"
    >
      <svg className="h-9 w-9 -rotate-90" viewBox="0 0 38 38">
        <circle cx="19" cy="19" r={radius} fill="none" strokeWidth="3.5" className="stroke-muted" />
        <circle
          cx="19"
          cy="19"
          r={radius}
          fill="none"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className={cn("transition-all duration-500 ease-out", strokeClass)}
        />
      </svg>
      <span className={cn("absolute text-[10px] font-extrabold tracking-tight", textClass)}>
        {clamped.toFixed(1)}
      </span>
    </div>
  );
}

export function LiveSalesCoachPanel({
  conv,
  onInsertMessage,
  onOpenContactInfo,
}: LiveSalesCoachPanelProps) {
  const qc = useQueryClient();
  const { profile } = useAuth();
  const sellerFirstName = profile?.name?.trim().split(/\s+/)[0] || "Você";

  const [copied, setCopied] = useState(false);
  const [speechInserted, setSpeechInserted] = useState(false);
  const [appliedActions, setAppliedActions] = useState<Record<string, boolean>>({});
  const [pendingActionKey, setPendingActionKey] = useState<string | null>(null);
  const [editingNameKey, setEditingNameKey] = useState<string | null>(null);
  const [quickNameInput, setQuickNameInput] = useState("");
  const [inspectedStepIdx, setInspectedStepIdx] = useState<number | null>(null);
  const [alertIdx, setAlertIdx] = useState(0);
  const [showDetails, setShowDetails] = useState(false);
  const [showAllActions, setShowAllActions] = useState(false);
  const lastSeenConvIdRef = useRef<string>(conv.id);
  const lastSeenMessageAtRef = useRef<string | undefined>(conv.last_message_at);

  const isResolved = conv.status === "resolved";

  // 1. Query para carregar a análise do Live Sales Coach (usa cache inteligente por last_message_id;
  // não dispara automaticamente em conversas encerradas para economizar tokens)
  const {
    data: coachResult,
    isLoading,
    isRefetching,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ["live-sales-coach", conv.id],
    queryFn: async () => {
      const res = await liveSalesCoachAction({
        data: { conversationId: conv.id, forceRefresh: false },
      });
      return res;
    },
    enabled: !!conv.id && !isResolved,
    staleTime: 5 * 60 * 1000, // 5 min em cache local (só revalida antes se chegar nova mensagem do cliente)
    refetchOnWindowFocus: false,
    retry: 1,
  });

  // 2. Mutation para forçar nova análise ao vivo
  const refreshMutation = useMutation({
    mutationFn: async () => {
      return await liveSalesCoachAction({
        data: { conversationId: conv.id, forceRefresh: true },
      });
    },
    onSuccess: (res) => {
      qc.setQueryData(["live-sales-coach", conv.id], res);
      setInspectedStepIdx(null);
      setAlertIdx(0);
      setSpeechInserted(false);
      toast.success("Orientações atualizadas!");
    },
    onError: (err: any) => {
      toast.error(err.message || "Falha ao atualizar orientações do coach.");
    },
  });

  const { reset: resetRefresh } = refreshMutation;

  // Limpa estados transitórios ao trocar de conversa
  useEffect(() => {
    resetRefresh();
    setAppliedActions({});
    setPendingActionKey(null);
    setEditingNameKey(null);
    setQuickNameInput("");
    setInspectedStepIdx(null);
    setAlertIdx(0);
    setSpeechInserted(false);
    setShowDetails(false);
    setShowAllActions(false);
  }, [conv.id, resetRefresh]);

  // Atualização automática AO VIVO apenas quando chegar nova mensagem do CLIENTE (debounce de 3s).
  // Não re-dispara quando a própria vendedora envia mensagens picadas nem em conversas encerradas.
  const lastMsgSender = conv.last_message?.[0]?.sender_type;
  useEffect(() => {
    if (lastSeenConvIdRef.current !== conv.id) {
      lastSeenConvIdRef.current = conv.id;
      lastSeenMessageAtRef.current = conv.last_message_at;
      return;
    }

    if (isResolved || !conv.last_message_at) return;
    if (lastSeenMessageAtRef.current === conv.last_message_at) return;

    lastSeenMessageAtRef.current = conv.last_message_at;
    setSpeechInserted(false);

    if (lastMsgSender === "agent" || lastMsgSender === "system") {
      return;
    }

    const timer = setTimeout(() => {
      refetch();
    }, 3000);

    return () => clearTimeout(timer);
  }, [conv.id, conv.last_message_at, lastMsgSender, isResolved, refetch]);

  // 3. Mutation para executar ações do checklist no sistema com 1 clique
  const applyActionMutation = useMutation({
    mutationFn: async ({
      actionType,
      payload,
      actionKey,
    }: {
      actionType: any;
      payload: any;
      actionKey: string;
    }) => {
      setPendingActionKey(actionKey);
      const res = await applyCoachSystemActionAction({
        data: {
          conversationId: conv.id,
          actionType,
          payload,
        },
      });
      return { res, actionKey, actionType };
    },
    onSuccess: ({ res, actionKey, actionType }) => {
      setAppliedActions((prev) => ({ ...prev, [actionKey]: true }));
      qc.setQueryData(["live-sales-coach", conv.id], (old: any) => {
        if (!old?.data?.system_actions) return old;
        return {
          ...old,
          data: {
            ...old.data,
            system_actions: old.data.system_actions.map((act: any) =>
              act.type === actionType ? { ...act, applied: true } : act,
            ),
          },
        };
      });
      toast.success(res.message || "Item concluído!");

      qc.invalidateQueries({ queryKey: ["conversations"] });
      qc.invalidateQueries({ queryKey: ["contact-opportunities"] });
      qc.invalidateQueries({ queryKey: ["contact-labels"] });
      qc.invalidateQueries({ queryKey: ["tasks"] });
    },
    onError: (err: any) => {
      toast.error(err.message || "Erro ao executar ação do checklist.");
    },
    onSettled: () => {
      setPendingActionKey(null);
    },
  });

  const coachData: LiveSalesCoachData | undefined = coachResult?.data;

  // Etapa ativa na trilha de vendas
  const activeStepIdx = useMemo(() => {
    const steps = coachData?.funnel_steps || [];
    if (steps.length === 0) return 0;
    const inProg = steps.findIndex((s) => s.status === "in_progress");
    if (inProg !== -1) return inProg;
    const firstPending = steps.findIndex((s) => s.status === "pending");
    if (firstPending !== -1) return firstPending;
    return steps.length - 1;
  }, [coachData?.funnel_steps]);

  const displayedStepIdx = inspectedStepIdx !== null ? inspectedStepIdx : activeStepIdx;
  const displayedStep = coachData?.funnel_steps?.[displayedStepIdx];

  // Memória de fatos compacta
  const memoryPills = useMemo(() => {
    const mem = coachData?.facts_memory;
    if (!mem) return [];
    const pills: Array<{ label: string; tone: "default" | "amber" | "danger" }> = [];
    mem.procedures_interested?.forEach((p) => {
      if (p) pills.push({ label: p, tone: "default" });
    });
    mem.client_pain_points?.forEach((pain) => {
      if (pain) pills.push({ label: pain, tone: "amber" });
    });
    if (mem.current_objection && mem.current_objection !== "null") {
      pills.push({ label: `Objeção: ${mem.current_objection}`, tone: "danger" });
    }
    if (mem.preferred_days_or_unit && mem.preferred_days_or_unit !== "null") {
      pills.push({ label: mem.preferred_days_or_unit, tone: "default" });
    }
    return pills;
  }, [coachData?.facts_memory]);

  const handleInsertSpeech = (speechText: string) => {
    if (!speechText) return;
    if (onInsertMessage) {
      onInsertMessage(speechText);
    } else {
      window.dispatchEvent(new CustomEvent("insert-chat-text", { detail: speechText }));
    }
    setSpeechInserted(true);
    toast.success("Fala inserida na caixa de mensagem!");
  };

  const handleCopySpeech = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    toast.success("Texto copiado!");
    setTimeout(() => setCopied(false), 2000);
  };

  const isBusy = isLoading || isRefetching || refreshMutation.isPending;
  const isGenerating = (isLoading && !coachData) || (refreshMutation.isPending && !coachData);
  const hasError = (isError || refreshMutation.isError) && !coachData;
  const errorMessage =
    (refreshMutation.error as any)?.message ||
    (error as any)?.message ||
    "Ocorreu um erro ao carregar a IA ao-vivo.";

  const handleRetry = async () => {
    const lowerErr = String(errorMessage).toLowerCase();
    if (
      lowerErr.includes("token") ||
      lowerErr.includes("unauthorized") ||
      lowerErr.includes("expired")
    ) {
      try {
        await supabase.auth.refreshSession();
      } catch {
        // segue para tentar mesmo assim
      }
    }
    refreshMutation.mutate();
  };

  const corrections = coachData?.live_corrections || [];
  const safeAlertIdx = corrections.length > 0 ? alertIdx % corrections.length : 0;
  const currentAlert = corrections[safeAlertIdx];

  // Estados de Loading / Erro / Vazio
  if (isGenerating) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3 text-muted-foreground">
        <div className="relative">
          <div className="h-14 w-14 rounded-2xl bg-amber-500/15 flex items-center justify-center">
            <Bot className="h-8 w-8 text-amber-500 animate-bounce" />
          </div>
          <Sparkles className="h-4 w-4 text-primary absolute -top-1 -right-1 animate-pulse" />
        </div>
        <div className="space-y-1">
          <p className="text-xs font-semibold text-foreground">
            Preparando o próximo passo para {sellerFirstName}...
          </p>
          <p className="text-[11px] max-w-[230px]">
            Analisando as mensagens e montando seu checklist ao vivo.
          </p>
        </div>
      </div>
    );
  }

  if (hasError) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3">
        <div className="p-3 bg-destructive/10 text-destructive rounded-2xl">
          <AlertTriangle className="h-6 w-6" />
        </div>
        <div className="space-y-1">
          <p className="text-xs font-semibold text-foreground">
            Não foi possível carregar as orientações
          </p>
          <p className="text-[11px] text-muted-foreground max-w-[250px] leading-relaxed">
            {errorMessage}
          </p>
        </div>
        <Button
          size="sm"
          onClick={handleRetry}
          disabled={isBusy}
          className="bg-primary hover:bg-primary/90 text-primary-foreground font-medium gap-1.5 text-xs h-8 cursor-pointer"
        >
          <RefreshCw className={cn("h-3.5 w-3.5", isBusy && "animate-spin")} />
          Tentar Novamente
        </Button>
      </div>
    );
  }

  if (!coachData) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3">
        <div className="p-3.5 bg-amber-500/15 text-amber-500 rounded-2xl">
          <Bot className="h-7 w-7" />
        </div>
        <div className="space-y-1">
          <p className="text-xs font-semibold text-foreground">
            {isResolved ? "Conversa encerrada" : `Pronto para guiar você, ${sellerFirstName}!`}
          </p>
          <p className="text-[11px] text-muted-foreground max-w-[230px]">
            {isResolved
              ? "Para economizar tokens, o Coach não analisa conversas encerradas automaticamente."
              : "Ative para receber o passo a passo e o checklist ao vivo até o fechamento."}
          </p>
        </div>
        <Button
          size="sm"
          onClick={() => refreshMutation.mutate()}
          disabled={isBusy}
          className="bg-amber-500 hover:bg-amber-600 text-amber-950 font-semibold gap-1.5 text-xs h-8 cursor-pointer"
        >
          <Sparkles className="h-3.5 w-3.5" />
          {isResolved ? "Analisar mesmo assim" : "Ativar Guia do Coach"}
        </Button>
      </div>
    );
  }

  const steps = coachData.funnel_steps || [];
  const systemActions = coachData.system_actions || [];
  const pendingSystemActions = systemActions
    .map((act, idx) => ({ act, idx, actionKey: `${act.type}_${idx}` }))
    .filter(({ act, actionKey }) => !(appliedActions[actionKey] || act.applied));

  const stageChecklist = coachData.current_stage_checklist || [];
  const stageChecklistDone = stageChecklist.filter((c) => c.done).length;
  const nextStageStepNumber = Math.min(stageChecklistDone + 1, Math.max(1, stageChecklist.length));
  const stageTechnique =
    coachData.tactical_suggestion?.strategy || coachData.current_stage_technique || "";
  const primaryForbidden = coachData.current_stage_forbidden?.[0] || "";
  const hasDetailsToInspect =
    stageChecklist.length > 0 || memoryPills.length > 0 || Boolean(stageTechnique);

  // Garante que o comando do Coach soe pessoal (sem nunca prefixar "Admin, " ou "Você, ")
  const isGenericSeller = [
    "admin",
    "administrador",
    "suporte",
    "atendimento",
    "vendedora",
    "vendedor",
    "equipe",
    "sistema",
    "você",
  ].includes(sellerFirstName.toLowerCase());
  const rawDirective = (coachData.tactical_suggestion?.objective || "")
    .replace(/^admin,?\s*/i, "")
    .trim();
  const directiveText = !rawDirective
    ? "Envie a mensagem abaixo para avançar a venda."
    : isGenericSeller || rawDirective.toLowerCase().startsWith(sellerFirstName.toLowerCase())
      ? rawDirective.charAt(0).toUpperCase() + rawDirective.slice(1)
      : `${sellerFirstName}, ${rawDirective.charAt(0).toLowerCase()}${rawDirective.slice(1)}`;

  return (
    <div className="flex h-full w-full min-w-0 flex-col bg-background/50 overflow-y-auto overflow-x-hidden">
      {/* 1. TOPO LÚDICO COMPACTO: Nota + Trilha + Nome da Etapa */}
      <div className="px-3 py-2.5 border-b border-border/60 bg-card/70 shrink-0 space-y-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <ScoreRing
            score={coachData.score || 0}
            breakdown={coachData.score_breakdown}
            awaitingFirstReply={coachData.awaiting_first_reply}
          />

          {/* Intenção Atual ou Trilha Horizontal (fallback para análises antigas) */}
          {coachData.detected_intent ? (
            <div className="flex-1 min-w-0 flex flex-col gap-0.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className={cn(
                    "inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full truncate max-w-full",
                    coachData.detected_intent.id === "objection"
                      ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                      : coachData.detected_intent.id === "closing_signal"
                        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        : coachData.detected_intent.id === "opening_need_name"
                          ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
                          : coachData.detected_intent.id === "price_or_proposal"
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
                            : "bg-sky-500/15 text-sky-700 dark:text-sky-400",
                  )}
                >
                  <Compass className="h-3 w-3 shrink-0" />
                  <span className="truncate">{coachData.detected_intent.label}</span>
                </span>
                {coachData.fast_track_active && coachData.detected_intent.id !== "objection" && (
                  <span
                    title="Cliente pronto para fechar: condução direta!"
                    className="inline-flex items-center gap-0.5 text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 shrink-0"
                  >
                    <Zap className="h-2.5 w-2.5" />
                    Rápido
                  </span>
                )}
              </div>
              {coachData.detected_intent.summary && (
                <span className="text-[10px] text-muted-foreground truncate px-0.5">
                  {coachData.detected_intent.summary}
                </span>
              )}
            </div>
          ) : (
            steps.length > 0 && (
              <div className="flex-1 min-w-0">
                <div className="relative flex items-center justify-between px-1">
                  <div className="pointer-events-none absolute left-3 right-3 top-1/2 -translate-y-1/2 h-1.5 bg-muted rounded-full overflow-hidden z-0">
                    <div
                      className="h-full bg-emerald-500 transition-all duration-500 rounded-full"
                      style={{
                        width:
                          steps.length > 1
                            ? `${Math.min(100, Math.max(0, (activeStepIdx / (steps.length - 1)) * 100))}%`
                            : "0%",
                      }}
                    />
                  </div>

                  {steps.map((step, idx) => {
                    const isCompleted = step.status === "completed";
                    const isCurrent = idx === activeStepIdx;
                    const isLast = idx === steps.length - 1;
                    const isSelected = idx === displayedStepIdx;

                    return (
                      <button
                        key={step.id || idx}
                        type="button"
                        onClick={() => setInspectedStepIdx(idx === activeStepIdx ? null : idx)}
                        title={`${idx + 1}. ${step.title}`}
                        className={cn(
                          "relative z-10 h-6 w-6 shrink-0 rounded-full flex items-center justify-center text-[10px] font-bold transition-all cursor-pointer",
                          isCompleted
                            ? "bg-emerald-500 text-white shadow-xs"
                            : isCurrent
                              ? "bg-amber-500 text-amber-950 ring-4 ring-amber-500/25 scale-110 shadow-sm"
                              : "bg-card border-2 border-border text-muted-foreground hover:border-primary/50",
                          isSelected && !isCurrent && "ring-2 ring-primary/50",
                        )}
                      >
                        {isCompleted ? (
                          <Check className="h-3.5 w-3.5 stroke-[3]" />
                        ) : isLast ? (
                          <Trophy className="h-3 w-3" />
                        ) : (
                          idx + 1
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )
          )}

          <Button
            variant="ghost"
            size="icon"
            disabled={isBusy}
            onClick={() => refreshMutation.mutate()}
            title="Reanalisar conversa agora"
            className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", isBusy && "animate-spin text-amber-500")} />
          </Button>
        </div>

        {/* Checklist de Descoberta (o que já sabemos vs. o que falta perguntar) */}
        {coachData.discovery_checklist && coachData.discovery_checklist.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1 px-0.5">
            {coachData.discovery_checklist.map((item) => {
              const shortLabels: Record<string, string> = {
                nome: "Nome",
                origem: "Origem",
                unidade: "Unidade",
                area: "Área",
                dor: "Dor",
                experiencia: "Experiência",
                proposta: "Proposta",
              };
              const shortLabel = shortLabels[item.id] || item.label;
              return (
                <span
                  key={item.id}
                  title={item.value ? `${item.label}: ${item.value}` : item.label}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium border",
                    item.done
                      ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-400"
                      : item.required
                        ? "bg-amber-500/10 border-amber-500/25 text-amber-700 dark:text-amber-400"
                        : "bg-muted/50 border-border text-muted-foreground",
                  )}
                >
                  {item.done ? (
                    <Check className="h-2.5 w-2.5 stroke-[3] shrink-0" />
                  ) : (
                    <Circle className="h-2 w-2 shrink-0" />
                  )}
                  <span>{shortLabel}</span>
                </span>
              );
            })}
          </div>
        ) : (
          displayedStep && (
            <div className="flex items-center justify-between gap-2 px-1 min-w-0">
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                <span className="text-[10px] font-bold text-amber-600 dark:text-amber-400 shrink-0">
                  Etapa {displayedStepIdx + 1}/{steps.length}
                </span>
                <span className="text-[11px] font-semibold text-foreground truncate min-w-0">
                  · {displayedStep.title}
                </span>
                {coachData.fast_track_active && displayedStepIdx === activeStepIdx && (
                  <span
                    title="Cliente pronto para fechar: condução direta!"
                    className="inline-flex items-center gap-0.5 text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 shrink-0"
                  >
                    <Zap className="h-2.5 w-2.5" />
                    Rápido
                  </span>
                )}
              </div>
              {inspectedStepIdx !== null && (
                <button
                  type="button"
                  onClick={() => setInspectedStepIdx(null)}
                  className="text-[10px] text-amber-600 dark:text-amber-400 hover:underline shrink-0 cursor-pointer font-medium"
                >
                  Voltar
                </button>
              )}
            </div>
          )
        )}

        {inspectedStepIdx !== null && displayedStep?.description && (
          <p className="text-[11px] text-muted-foreground bg-muted/50 rounded-lg px-2.5 py-1.5 leading-snug">
            {displayedStep.description}
          </p>
        )}
      </div>

      {/* 2. CHECKLIST DE AÇÕES RÁPIDAS NO TOPO (como antes, compacto) */}
      {pendingSystemActions.length > 0 && (
        <div className="px-3 py-2 border-b border-border/60 bg-primary/[0.03] shrink-0 space-y-1.5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
              Ações rápidas
            </span>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-400">
                {pendingSystemActions.length} pendente{pendingSystemActions.length > 1 ? "s" : ""}
              </span>
              {pendingSystemActions.length > 2 && (
                <button
                  type="button"
                  onClick={() => setShowAllActions((v) => !v)}
                  className="text-[10px] font-semibold text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                >
                  {showAllActions ? "Menos" : "Ver todas"}
                </button>
              )}
            </div>
          </div>

          <div className="space-y-1.5 min-w-0">
            {(showAllActions
              ? pendingSystemActions.slice(0, 4)
              : pendingSystemActions.slice(0, 2)
            ).map(({ act, actionKey }) => {
              const isRunningThis = pendingActionKey === actionKey;
              const needsInput = !!act.needs_input;

              const icon =
                act.type === "set_name" ? (
                  <User className="h-3.5 w-3.5 text-indigo-500" />
                ) : act.type === "set_source" ? (
                  <Tag className="h-3.5 w-3.5 text-sky-500" />
                ) : act.type === "set_unit" ? (
                  <Building2 className="h-3.5 w-3.5 text-amber-500" />
                ) : act.type === "create_opportunity" ? (
                  <Target className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <Calendar className="h-3.5 w-3.5 text-purple-500" />
                );

              if (editingNameKey === actionKey) {
                return (
                  <form
                    key={actionKey}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const trimmed = quickNameInput.trim();
                      if (!trimmed) return;
                      applyActionMutation.mutate(
                        {
                          actionType: "set_name",
                          payload: { name: trimmed },
                          actionKey,
                        },
                        {
                          onSuccess: () => {
                            setEditingNameKey(null);
                            setQuickNameInput("");
                          },
                        },
                      );
                    }}
                    className="w-full min-w-0 flex items-center gap-1.5 px-2 py-1.5 rounded-xl border border-primary/50 bg-card shadow-2xs"
                  >
                    <Input
                      autoFocus
                      value={quickNameInput}
                      onChange={(e) => setQuickNameInput(e.target.value)}
                      placeholder="Digite o nome do cliente..."
                      className="h-7 text-xs flex-1 min-w-0"
                      disabled={isRunningThis}
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={isRunningThis || quickNameInput.trim().length < 2}
                      className="h-7 px-2.5 text-[10px] font-bold bg-emerald-500 hover:bg-emerald-600 text-white shrink-0 cursor-pointer"
                    >
                      {isRunningThis ? <Loader2 className="h-3 w-3 animate-spin" /> : "Salvar"}
                    </Button>
                  </form>
                );
              }

              return (
                <button
                  key={actionKey}
                  type="button"
                  disabled={applyActionMutation.isPending}
                  onClick={() => {
                    if (needsInput) {
                      if (act.type === "set_name") {
                        setEditingNameKey(actionKey);
                        setQuickNameInput("");
                      } else if (onOpenContactInfo) {
                        onOpenContactInfo();
                      }
                      return;
                    }
                    applyActionMutation.mutate({
                      actionType: act.type,
                      payload: act.payload,
                      actionKey,
                    });
                  }}
                  title={act.description || act.label}
                  className="w-full min-w-0 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border border-border bg-card hover:bg-primary/5 hover:border-primary/50 text-left transition-all cursor-pointer shadow-2xs active:scale-[0.99]"
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span className="shrink-0">
                      {isRunningThis ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                      ) : (
                        icon
                      )}
                    </span>
                    <span className="text-[11px] font-medium text-foreground truncate min-w-0">
                      {act.label}
                    </span>
                  </div>
                  <span
                    className={cn(
                      "text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0",
                      needsInput
                        ? "bg-muted text-foreground border border-border"
                        : "bg-amber-500 text-amber-950",
                    )}
                  >
                    {needsInput ? "Preencher" : "Fazer"}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 3. CORPO PRINCIPAL: FOCO 100% NO QUE FAZER AGORA */}
      <div className="flex-1 min-w-0 w-full flex flex-col p-3 gap-2.5">
        {/* Alerta de correção (só aparece se houver erro real) */}
        {currentAlert && (
          <div
            className={cn(
              "px-2.5 py-2 rounded-xl border text-[11px] flex items-center gap-2 shrink-0 min-w-0",
              currentAlert.severity === "danger"
                ? "bg-destructive/10 border-destructive/30 text-destructive dark:text-red-400"
                : currentAlert.severity === "warning"
                  ? "bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-400"
                  : "bg-sky-500/10 border-sky-500/30 text-sky-700 dark:text-sky-400",
            )}
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span className="flex-1 min-w-0 leading-snug line-clamp-2 break-words font-medium">
              {currentAlert.message}
            </span>
            {corrections.length > 1 && (
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    setAlertIdx((prev) => (prev - 1 + corrections.length) % corrections.length)
                  }
                  className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
                >
                  <ChevronLeft className="h-3 w-3" />
                </button>
                <span className="text-[10px] font-semibold">
                  {safeAlertIdx + 1}/{corrections.length}
                </span>
                <button
                  type="button"
                  onClick={() => setAlertIdx((prev) => (prev + 1) % corrections.length)}
                  className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
                >
                  <ChevronRight className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* CARD HERO: A Missão de Agora + Balão de Fala Pronta */}
        {coachData.tactical_suggestion && (
          <div className="flex-1 min-h-[220px] min-w-0 w-full flex flex-col rounded-2xl border-2 border-amber-500/35 bg-gradient-to-b from-amber-500/10 via-amber-500/[0.03] to-card p-3.5 shadow-xs">
            {/* Cabeçalho lúdico da missão */}
            <div className="flex items-start gap-2.5 shrink-0 min-w-0">
              <div className="h-8 w-8 rounded-2xl bg-amber-500 text-amber-950 flex items-center justify-center shrink-0 shadow-xs">
                <Bot className="h-4 w-4" />
              </div>
              <div className="flex-1 min-w-0 space-y-0.5">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[10px] font-extrabold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                    Faça isso agora
                  </span>
                  {stageChecklist.length > 0 && (
                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300">
                      Passo {nextStageStepNumber}/{stageChecklist.length}
                    </span>
                  )}
                  {coachData.buying_signal?.detected && (
                    <span
                      title={coachData.buying_signal.label || "Sinal de compra detectado!"}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[9px] font-bold text-emerald-600 dark:text-emerald-400 animate-pulse"
                    >
                      <Flame className="h-2.5 w-2.5 shrink-0" />
                      Hora de fechar!
                    </span>
                  )}
                  {isRefetching && (
                    <span className="text-[9px] text-muted-foreground animate-pulse">
                      · atualizando...
                    </span>
                  )}
                </div>
                <p className="text-[13px] font-semibold text-foreground leading-snug break-words">
                  {directiveText}
                </p>
              </div>
            </div>

            {/* Balão limpo da mensagem pronta */}
            <div className="flex-1 min-h-[88px] min-w-0 overflow-y-auto overflow-x-hidden my-3 bg-background border border-amber-500/20 rounded-2xl p-3 text-[13px] leading-relaxed text-foreground select-text shadow-2xs break-words whitespace-pre-wrap">
              <div className="flex items-center justify-between gap-1.5 text-[10px] font-medium text-muted-foreground mb-1.5 flex-wrap">
                <div className="flex items-center gap-1">
                  <MessageSquareText className="h-3 w-3 text-amber-500 shrink-0" />
                  <span>
                    {coachData.suggested_quick_message
                      ? `Mensagem rápida (${coachData.suggested_quick_message.name || coachData.suggested_quick_message.shortcut}):`
                      : "Mande essa mensagem:"}
                  </span>
                </div>
                {coachData.suggested_quick_message && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-[9px] font-bold text-amber-700 dark:text-amber-300">
                    {coachData.suggested_quick_message.required ? "Obrigatório · " : ""}
                    {coachData.suggested_quick_message.shortcut}
                  </span>
                )}
              </div>
              {coachData.suggested_quick_message ? (
                coachData.tactical_suggestion.suggested_speech
              ) : (
                <>&ldquo;{coachData.tactical_suggestion.suggested_speech}&rdquo;</>
              )}
            </div>

            {/* Botão Principal grande e satisfatório */}
            <div className="flex items-center gap-2 shrink-0 min-w-0">
              <Button
                size="sm"
                onClick={() => handleInsertSpeech(coachData.tactical_suggestion.suggested_speech)}
                className={cn(
                  "flex-1 min-w-0 font-bold text-xs h-9 rounded-xl gap-1.5 shadow-xs cursor-pointer transition-all",
                  speechInserted
                    ? "bg-emerald-500 hover:bg-emerald-600 text-white"
                    : "bg-amber-500 hover:bg-amber-600 text-amber-950",
                )}
              >
                {speechInserted ? (
                  <>
                    <Check className="h-4 w-4 shrink-0" />
                    <span className="truncate">Inserida no Chat!</span>
                  </>
                ) : (
                  <>
                    <ArrowDownLeft className="h-4 w-4 shrink-0" />
                    <span className="truncate">Inserir no Chat</span>
                  </>
                )}
              </Button>
              <Button
                variant="outline"
                size="icon"
                onClick={() => handleCopySpeech(coachData.tactical_suggestion.suggested_speech)}
                className="h-9 w-9 rounded-xl shrink-0 bg-background/70 hover:bg-background cursor-pointer"
                title="Copiar texto"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </Button>
            </div>

            {/* Dica preventiva ultra-curta (1 linha discreta) */}
            {primaryForbidden && (
              <div className="flex items-center gap-1.5 mt-2.5 pt-2 border-t border-border/50 text-[10px] text-muted-foreground min-w-0">
                <ShieldAlert className="h-3 w-3 text-rose-500 shrink-0" />
                <span className="truncate" title={primaryForbidden}>
                  <strong className="text-rose-600 dark:text-rose-400">Evite:</strong>{" "}
                  {primaryForbidden}
                </span>
              </div>
            )}
          </div>
        )}

        {/* 4. GAVETA RECOLHÍVEL DE DETALHES (fechada por padrão para manter a tela super limpa) */}
        {hasDetailsToInspect && (
          <div className="shrink-0 min-w-0 pt-0.5">
            <button
              type="button"
              onClick={() => setShowDetails((v) => !v)}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-1.5">
                <Lightbulb className="h-3.5 w-3.5 text-amber-500" />
                Ver passos e resumo
                {stageChecklist.length > 0 && (
                  <span className="text-[10px] opacity-75">
                    ({stageChecklistDone}/{stageChecklist.length})
                  </span>
                )}
              </span>
              {showDetails ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>

            {showDetails && (
              <div className="mt-1.5 p-2.5 rounded-xl border border-border/60 bg-card/60 space-y-2.5 text-[11px]">
                {stageTechnique && (
                  <div className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400 font-medium">
                    <Compass className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">Técnica: {stageTechnique}</span>
                  </div>
                )}

                {stageChecklist.length > 0 && (
                  <div className="space-y-1">
                    {stageChecklist.map((item, idx) => {
                      const firstPendingIdx = stageChecklist.findIndex((c) => !c.done);
                      const isNextFocus = !item.done && idx === firstPendingIdx;
                      return (
                        <div
                          key={item.id || idx}
                          className={cn(
                            "flex items-start gap-1.5 text-[11px] leading-snug rounded px-1.5 py-0.5",
                            isNextFocus && "bg-amber-500/10 text-foreground font-semibold",
                            item.done && "text-muted-foreground line-through opacity-75",
                          )}
                        >
                          {item.done ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0 mt-0.5" />
                          ) : (
                            <Circle
                              className={cn(
                                "h-3.5 w-3.5 shrink-0 mt-0.5",
                                isNextFocus ? "text-amber-500" : "text-muted-foreground/50",
                              )}
                            />
                          )}
                          <span className="flex-1 min-w-0 break-words">{item.label}</span>
                        </div>
                      );
                    })}
                  </div>
                )}

                {memoryPills.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 pt-1.5 border-t border-border/50">
                    {memoryPills.map((pill, i) => (
                      <Badge
                        key={i}
                        variant={pill.tone === "danger" ? "destructive" : "secondary"}
                        title={pill.label}
                        className={cn(
                          "text-[10px] font-normal py-0 h-5 max-w-[160px] truncate block leading-5",
                          pill.tone === "amber" &&
                            "bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/30",
                          pill.tone === "danger" &&
                            "bg-destructive/15 text-destructive border border-destructive/20",
                        )}
                      >
                        {pill.label}
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
