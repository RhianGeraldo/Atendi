/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { useState, useEffect, useRef, useMemo } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Sparkles,
  Bot,
  Send,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Copy,
  Check,
  Loader2,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
  X,
  Building,
  Minus,
  Maximize2,
  Minimize2,
  Mic,
  MicOff,
  Square,
  Clock,
  Target,
  MessageSquare,
  TrendingUp,
  CheckSquare,
  ArrowUpRight,
  Trophy,
  Circle,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import TextareaAutosize from "react-textarea-autosize";
import { cn } from "@/lib/utils";
import { useCopilot } from "@/hooks/use-copilot";
import { CopilotMascot, type CopilotMascotMood } from "./copilot-mascot";
import { useAuth } from "@/lib/auth-context";
import { useActiveCompany } from "@/lib/active-company-context";
import { useUnit } from "@/lib/unit-context";
import {
  copilotSendMessageAction,
  copilotGetSuggestionsAction,
  copilotTranscribeAudioAction,
  copilotGetProactiveNudgesAction,
} from "@/lib/api/copilot.functions";
import type {
  CopilotProactiveNudge,
  CopilotProactiveNudgeAction,
  CopilotDailyChecklistItem,
} from "@/lib/copilot/proactive-nudges";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  nudge?: CopilotProactiveNudge;
  nudgeStatus?: "pending" | "acted" | "dismissed";
  nudgeActionLabel?: string;
  executedActions?: Array<{
    tool: string;
    args: any;
    success: boolean;
    resultSummary: string;
  }>;
  createdAt: number;
}

const NUDGE_CATEGORY_STYLE: Record<
  CopilotProactiveNudge["category"],
  {
    badge: string;
    stripeClass: string;
    badgeClass: string;
    iconBgClass: string;
    Icon: typeof Clock;
  }
> = {
  sla: {
    badge: "Urgente",
    stripeClass: "border-l-rose-500 border-rose-500/30 bg-rose-500/[0.04]",
    badgeClass: "bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30",
    iconBgClass: "bg-rose-500/15 text-rose-600 dark:text-rose-400",
    Icon: Clock,
  },
  todoo: {
    badge: "Meta do Dia",
    stripeClass: "border-l-indigo-500 border-indigo-500/30 bg-indigo-500/[0.04]",
    badgeClass: "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 border-indigo-500/30",
    iconBgClass: "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400",
    Icon: Target,
  },
  followup: {
    badge: "Follow-up",
    stripeClass: "border-l-amber-500 border-amber-500/30 bg-amber-500/[0.04]",
    badgeClass: "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30",
    iconBgClass: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
    Icon: MessageSquare,
  },
  opportunity: {
    badge: "Oportunidade",
    stripeClass: "border-l-emerald-500 border-emerald-500/30 bg-emerald-500/[0.04]",
    badgeClass: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30",
    iconBgClass: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
    Icon: TrendingUp,
  },
  task: {
    badge: "Lembrete",
    stripeClass: "border-l-sky-500 border-sky-500/30 bg-sky-500/[0.04]",
    badgeClass: "bg-sky-500/15 text-sky-700 dark:text-sky-400 border-sky-500/30",
    iconBgClass: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
    Icon: CheckSquare,
  },
  radar: {
    badge: "Radar de Risco",
    stripeClass: "border-l-red-500 border-red-500/35 bg-red-500/[0.05]",
    badgeClass: "bg-red-500/15 text-red-700 dark:text-red-400 border-red-500/35",
    iconBgClass: "bg-red-500/15 text-red-600 dark:text-red-400",
    Icon: AlertTriangle,
  },
  ticket: {
    badge: "Chamado",
    stripeClass: "border-l-violet-500 border-violet-500/30 bg-violet-500/[0.04]",
    badgeClass: "bg-violet-500/15 text-violet-700 dark:text-violet-400 border-violet-500/30",
    iconBgClass: "bg-violet-500/15 text-violet-600 dark:text-violet-400",
    Icon: ShieldCheck,
  },
};

function formatBubbleTime(ts: number): string {
  const diffMin = Math.floor((Date.now() - ts) / 60000);
  if (diffMin < 1) return "Agora";
  return new Date(ts).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function CopilotFloatingChat() {
  const { isOpen, setIsOpen, screenContext, initialPrompt } = useCopilot();
  const { profile } = useAuth();
  const firstName = profile?.name?.trim().split(/\s+/)[0] || "";
  const { activeCompanyId } = useActiveCompany();
  const { selectedUnitId } = useUnit();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const currentRoute = useRouterState({ select: (s) => s.location.pathname });

  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedActions, setExpandedActions] = useState<Record<string, boolean>>({});
  const [isExpanded, setIsExpanded] = useState(false);
  const [launcherHovered, setLauncherHovered] = useState(false);
  const [launcherHidden, setLauncherHidden] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return localStorage.getItem("atendi_copilot_fab_hidden") === "true";
  });
  const [activeNudge, setActiveNudge] = useState<CopilotProactiveNudge | null>(null);
  const [dismissedNudges, setDismissedNudges] = useState<Record<string, number>>(() => {
    if (typeof window === "undefined") return {};
    try {
      return JSON.parse(localStorage.getItem("atendi_copilot_nudge_dismissed") || "{}");
    } catch {
      return {};
    }
  });
  const [targetConvCtx, setTargetConvCtx] = useState<{
    id: string;
    name?: string;
  } | null>(null);
  const [loadingHintIdx, setLoadingHintIdx] = useState(0);
  const [checklistCollapsed, setChecklistCollapsed] = useState(false);

  const LOADING_HINTS = [
    "Analisando suas informações...",
    "Consultando a Base da Empresa...",
    "Preparando a melhor resposta...",
  ];

  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const hasShownInitialNudgeRef = useRef(false);
  const prevChecklistPendingRef = useRef<number | null>(null);

  // Estados e referências para gravação e transcrição de áudio
  const [isRecording, setIsRecording] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [isTranscribing, setIsTranscribing] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Limpeza de stream de áudio e timers no unmount
  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }
    };
  }, []);

  const formatDuration = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  };

  const startRecording = async () => {
    if (isRecording || isTranscribing) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      let mimeType = "audio/webm";
      if (typeof MediaRecorder !== "undefined") {
        if (MediaRecorder.isTypeSupported("audio/webm;codecs=opus")) {
          mimeType = "audio/webm;codecs=opus";
        } else if (MediaRecorder.isTypeSupported("audio/webm")) {
          mimeType = "audio/webm";
        } else if (MediaRecorder.isTypeSupported("audio/mp4")) {
          mimeType = "audio/mp4";
        } else if (MediaRecorder.isTypeSupported("audio/ogg;codecs=opus")) {
          mimeType = "audio/ogg;codecs=opus";
        }
      }

      const mediaRecorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = mediaRecorder;
      audioChunksRef.current = [];

      mediaRecorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.start(250);
      setIsRecording(true);
      setRecordingDuration(0);

      timerRef.current = setInterval(() => {
        setRecordingDuration((prev) => prev + 1);
      }, 1000);
    } catch (err: any) {
      console.error("[CopilotAudio] Erro ao iniciar gravação:", err);
      toast.error("Não foi possível acessar o microfone", {
        description: "Verifique se a permissão de microfone está habilitada no navegador.",
      });
    }
  };

  const stopRecording = (autoSend = true) => {
    if (!mediaRecorderRef.current || !isRecording) return;

    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }

    const recorder = mediaRecorderRef.current;
    const mimeType = recorder.mimeType || "audio/webm";

    recorder.onstop = async () => {
      setIsRecording(false);

      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }

      const audioBlob = new Blob(audioChunksRef.current, { type: mimeType });
      audioChunksRef.current = [];

      if (audioBlob.size < 1000) {
        toast.info("Áudio muito curto. Tente novamente.");
        return;
      }

      setIsTranscribing(true);
      const toastId = toast.loading("Transcrevendo áudio com IA (Whisper)...");

      try {
        const reader = new FileReader();
        reader.onloadend = async () => {
          try {
            const base64data = reader.result as string;
            if (!activeCompanyId) throw new Error("Selecione uma empresa.");

            const res = await copilotTranscribeAudioAction({
              data: {
                companyId: activeCompanyId,
                audioBase64: base64data,
                mimeType,
              },
            });

            toast.dismiss(toastId);
            const transcribedText = (res.text || "").trim();

            if (!transcribedText) {
              toast.info("Não foi possível identificar nenhuma fala no áudio.");
              return;
            }

            if (autoSend) {
              toast.success("Áudio transcrito com sucesso!", {
                description: `"${transcribedText}"`,
              });
              sendMutation.mutate(transcribedText);
            } else {
              setInput((prev) => (prev ? `${prev} ${transcribedText}` : transcribedText));
              toast.success("Áudio transcrito para o campo de texto!");
              setTimeout(() => textareaRef.current?.focus(), 100);
            }
          } catch (error: any) {
            console.error("[CopilotAudio] Erro na transcrição:", error);
            toast.dismiss(toastId);
            toast.error("Falha ao transcrever áudio", {
              description: error?.message || "Tente falar novamente.",
            });
          } finally {
            setIsTranscribing(false);
          }
        };
        reader.readAsDataURL(audioBlob);
      } catch (err: any) {
        console.error("[CopilotAudio] Erro ao ler áudio:", err);
        toast.dismiss(toastId);
        toast.error("Erro ao processar gravação de áudio.");
        setIsTranscribing(false);
      }
    };

    try {
      recorder.stop();
    } catch (e) {
      console.warn("[CopilotAudio] Exceção ao parar recorder:", e);
      setIsRecording(false);
    }
  };

  const cancelRecording = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.ondataavailable = null;
      mediaRecorderRef.current.onstop = null;
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    audioChunksRef.current = [];
    setIsRecording(false);
    setRecordingDuration(0);
    toast("Gravação cancelada.");
  };

  // Armazenamento local do histórico da conversa por usuário e empresa
  const storageKey = `atendi_copilot_chat_${profile?.id || "guest"}_${activeCompanyId || "default"}`;

  useEffect(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        try {
          setMessages(JSON.parse(saved));
        } catch {
          // ignore
        }
      }
    }
  }, [storageKey]);

  useEffect(() => {
    if (messages.length > 0 && typeof window !== "undefined") {
      localStorage.setItem(storageKey, JSON.stringify(messages.slice(-30)));
    }
  }, [messages, storageKey]);

  // Se houver prompt inicial passado via trigger externo
  useEffect(() => {
    if (isOpen && initialPrompt) {
      setInput(initialPrompt);
      setTimeout(() => {
        textareaRef.current?.focus();
      }, 200);
    }
  }, [isOpen, initialPrompt]);

  // Rolagem suave para o fim ao receber nova mensagem
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  // Buscar sugestões dinâmicas de acordo com o papel e rota atual
  const { data: suggestions } = useQuery({
    queryKey: ["copilot-suggestions", currentRoute, profile?.role],
    enabled: isOpen && !!profile?.id,
    queryFn: async () => {
      const res = await copilotGetSuggestionsAction({
        data: { currentRoute },
      });
      return (res as string[]) || [];
    },
  });

  // Buscar lembretes proativos e Checklist Vivo do Dia (atualiza a cada 5 min e ao focar a aba, custo zero de LLM)
  const {
    data: proactiveData,
    refetch: refetchProactive,
    isFetching: isRefreshingProactive,
  } = useQuery({
    queryKey: ["copilot-proactive-nudges", activeCompanyId, profile?.id, selectedUnitId],
    enabled: !!activeCompanyId && !!profile?.id,
    refetchInterval: 5 * 60 * 1000,
    staleTime: 60 * 1000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      return copilotGetProactiveNudgesAction({
        data: {
          companyId: activeCompanyId!,
          selectedUnitId,
        },
      });
    },
  });

  // Atualiza o checklist sempre que o usuário abrir o Copilot
  useEffect(() => {
    if (isOpen && activeCompanyId && profile?.id) {
      refetchProactive();
    }
  }, [isOpen, activeCompanyId, profile?.id, refetchProactive]);

  const dailyChecklist: CopilotDailyChecklistItem[] = useMemo(
    () => proactiveData?.dailyChecklist || [],
    [proactiveData?.dailyChecklist],
  );
  const checklistTotal = dailyChecklist.length;
  const checklistDone = useMemo(
    () => dailyChecklist.filter((i) => i.completed).length,
    [dailyChecklist],
  );
  const checklistPending = checklistTotal - checklistDone;
  const checklistPercent =
    checklistTotal > 0 ? Math.round((checklistDone / checklistTotal) * 100) : 0;
  const allChecklistDone = checklistTotal > 0 && checklistPending === 0;
  const userDream = proactiveData?.userDream || null;

  const availableNudges = useMemo(
    () =>
      (proactiveData?.nudges || []).filter((n) => {
        const dismissedAt = dismissedNudges[n.id];
        if (!dismissedAt) return true;
        // Cooldown de 3 horas para o mesmo lembrete
        return Date.now() - dismissedAt > 3 * 60 * 60 * 1000;
      }),
    [proactiveData?.nudges, dismissedNudges],
  );

  const dayGreeting = useMemo(() => {
    const hour = Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "America/Sao_Paulo",
        hour: "2-digit",
        hour12: false,
      }).format(new Date()),
    );
    return hour < 12 ? "Bom dia" : hour < 18 ? "Boa tarde" : "Boa noite";
  }, []);

  const motivationalQuote = useMemo(() => {
    if (userDream?.title) {
      return `Mais um dia concluído com sucesso rumo ao seu sonho: "${userDream.title}"! Continue brilhando!`;
    }
    const quotes = [
      "Você mandou super bem hoje! Todas as prioridades do seu dia estão em dia. Continue brilhando!",
      "Missão cumprida! Seu foco e dedicação hoje fizeram toda a diferença para os clientes.",
      "Dia 100% concluído! Orgulho do seu ritmo — aproveite o resto do expediente com tranquilidade.",
      "Excelente trabalho! Tudo organizado e respondido no prazo. Você está arrasando!",
    ];
    const dayNum = Number(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: "America/Sao_Paulo",
        day: "2-digit",
      }).format(new Date()),
    );
    return quotes[dayNum % quotes.length];
  }, [userDream?.title]);

  // Celebra no chat (1x por dia) quando o usuário zera pendências reais do dia
  // (evita disparar parabéns prematuro para quem só tem o item padrão "Atendimentos em dia" sem ter concluído algo)
  useEffect(() => {
    const prevPending = prevChecklistPendingRef.current;
    prevChecklistPendingRef.current = checklistTotal > 0 ? checklistPending : null;

    if (!isOpen || !allChecklistDone || !activeCompanyId || !profile?.id) return;

    const justFinishedLastTask = prevPending !== null && prevPending > 0 && checklistPending === 0;
    const hasCompletedRealWorkToday = dailyChecklist.some(
      (item) => item.completed && item.id !== "chk_sla",
    );
    if (!justFinishedLastTask && !hasCompletedRealWorkToday) return;

    const todayKey = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const celebratedKey = `atendi_copilot_celebrated_${profile.id}_${activeCompanyId}_${todayKey}`;
    const alreadyCelebrated =
      typeof window !== "undefined" && localStorage.getItem(celebratedKey) === "true";
    if (alreadyCelebrated) return;

    if (typeof window !== "undefined") localStorage.setItem(celebratedKey, "true");
    setMessages((prev) => [
      ...prev,
      {
        id: `celebration_${todayKey}_${Date.now()}`,
        role: "assistant",
        content: `🎉 **Parabéns, ${firstName || "equipe"}! Você concluiu todas as prioridades de hoje!**\n\n${motivationalQuote} ✨`,
        createdAt: Date.now(),
      },
    ]);
  }, [
    isOpen,
    allChecklistDone,
    checklistTotal,
    checklistPending,
    dailyChecklist,
    activeCompanyId,
    profile?.id,
    firstName,
    motivationalQuote,
  ]);

  // Quando o usuário abre o Copilot e há pendências, envia o lembrete mais urgente no final da conversa
  useEffect(() => {
    if (!isOpen || availableNudges.length === 0) return;

    const nextNudge = availableNudges[0];
    if (!nextNudge) return;
    setMessages((prev) => {
      if (prev.some((m) => m.nudge?.id === nextNudge.id)) return prev;
      return [
        ...prev,
        {
          id: `nudge_${nextNudge.id}_${Date.now()}`,
          role: "assistant",
          content: `**${nextNudge.title}**\n\n${nextNudge.message}`,
          nudge: nextNudge,
          createdAt: Date.now(),
        },
      ];
    });
  }, [isOpen, availableNudges]);

  // Agendador semi-aleatório de lembretes proativos (1º após ~20s, depois a cada 15-35 min)
  useEffect(() => {
    if (isOpen || launcherHidden || availableNudges.length === 0) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNext = (delayMs: number) => {
      timer = setTimeout(() => {
        // Respeita janela de uso diurno (07:30 às 21:30 Brasília)
        const brHour = Number(
          new Intl.DateTimeFormat("en-GB", {
            timeZone: "America/Sao_Paulo",
            hour: "2-digit",
            hour12: false,
          }).format(new Date()),
        );
        if (brHour >= 7 && brHour <= 22 && !isOpen) {
          const nextNudge = availableNudges[0] || null;
          if (nextNudge) {
            setActiveNudge((prev) => prev || nextNudge);
            // Também registra o lembrete dentro do chat do Copilot como se ele estivesse chamando o usuário
            setMessages((prev) => {
              if (prev.some((m) => m.nudge?.id === nextNudge.id)) return prev;
              return [
                ...prev,
                {
                  id: `nudge_${nextNudge.id}_${Date.now()}`,
                  role: "assistant",
                  content: `**${nextNudge.title}**\n\n${nextNudge.message}`,
                  nudge: nextNudge,
                  createdAt: Date.now(),
                },
              ];
            });
          }
        }
        // Próximo lembrete em intervalo aleatório entre 15 e 35 minutos
        const nextRandomMs = (15 + Math.random() * 20) * 60 * 1000;
        scheduleNext(nextRandomMs);
      }, delayMs);
    };

    // 1º lembrete da sessão aparece ~20s após carregar; os próximos respeitam 15-35 min aleatórios
    if (!activeNudge) {
      const initialDelayMs = hasShownInitialNudgeRef.current
        ? (15 + Math.random() * 20) * 60 * 1000
        : 20 * 1000;
      hasShownInitialNudgeRef.current = true;
      scheduleNext(initialDelayMs);
    }

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [isOpen, launcherHidden, availableNudges, activeNudge]);

  // Mutação para envio de mensagem e execução das ferramentas MCP
  const sendMutation = useMutation({
    mutationFn: async (userText: string) => {
      if (!activeCompanyId) throw new Error("Selecione uma empresa.");

      const newMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: "user",
        content: userText,
        createdAt: Date.now(),
      };

      const updatedHistory = [...messages, newMsg];
      setMessages(updatedHistory);
      setInput("");

      const apiMessages = updatedHistory.slice(-8).map((m) => ({
        role: m.role,
        content: m.content,
      }));

      // Só envia screenContext se corresponder à rota atual (evita contexto obsoleto ao trocar de tela)
      const validScreenContext =
        screenContext?.screen && !currentRoute.startsWith(`/${screenContext.screen}`)
          ? {}
          : screenContext;

      const res = await copilotSendMessageAction({
        data: {
          companyId: activeCompanyId,
          messages: apiMessages,
          currentRoute,
          selectedUnitId,
          screenContext: validScreenContext,
        },
      });

      const assistantMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: "assistant",
        content: res.reply,
        executedActions: res.executedActions,
        createdAt: Date.now(),
      };

      setMessages((prev) => [...prev, assistantMsg]);
      // Atualiza automaticamente a tela atual apenas se o Copilot executou alguma ação de escrita com sucesso
      const hasWriteAction =
        Array.isArray(res.executedActions) &&
        res.executedActions.some(
          (a: any) =>
            a.success &&
            typeof a.tool === "string" &&
            !/^(consultar|buscar|listar|obter|resumo|minha_agenda)_/.test(a.tool),
        );
      if (hasWriteAction) {
        queryClient.invalidateQueries();
      }
      return res;
    },
    onError: (err: any) => {
      toast.error("Erro no Copilot", {
        description: err?.message || "Não foi possível obter resposta da IA.",
      });
    },
  });

  // Rotaciona as frases naturais enquanto o Copilot está pensando
  useEffect(() => {
    if (!sendMutation.isPending) {
      setLoadingHintIdx(0);
      return;
    }
    const id = setInterval(() => {
      setLoadingHintIdx((i) => i + 1);
    }, 2200);
    return () => clearInterval(id);
  }, [sendMutation.isPending]);

  const handleSend = () => {
    const trimmed = input.trim();
    if (!trimmed || sendMutation.isPending) return;
    sendMutation.mutate(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const clearChat = () => {
    setMessages([]);
    if (typeof window !== "undefined") {
      localStorage.removeItem(storageKey);
    }
    toast.success("Histórico da conversa limpo.");
  };

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    toast.success("Copiado para a área de transferência!");
    setTimeout(() => setCopiedId(null), 2000);
  };

  const toggleActions = (msgId: string) => {
    setExpandedActions((prev) => ({ ...prev, [msgId]: !prev[msgId] }));
  };

  const isAdmin = profile?.role === "admin_company" || profile?.role === "super_admin";
  const isManager = profile?.role === "manager";
  const isConversationsRoute = currentRoute.startsWith("/conversations");

  const activeMood: CopilotMascotMood =
    isRecording || isTranscribing
      ? "listening"
      : sendMutation.isPending
        ? "thinking"
        : allChecklistDone
          ? "happy"
          : "idle";

  const handleChecklistAction = (item: CopilotDailyChecklistItem) => {
    const action = item.action;
    if (!action) return;
    if (item.conversationId) {
      setTargetConvCtx({ id: item.conversationId, name: item.contactName });
    }
    if (action.type === "navigate" && action.route) {
      if (action.route.startsWith("/conversations?c=")) {
        const convId = action.route.split("=")[1];
        navigate({ to: "/conversations", search: { c: convId } as any });
      } else {
        navigate({ to: action.route as any });
      }
      return;
    }
    if (action.type === "copilot_prompt" && action.prompt) {
      setIsOpen(true);
      setTimeout(() => {
        sendMutation.mutate(action.prompt!);
      }, 150);
    }
  };

  const dismissNudge = (nudgeId: string) => {
    const next = { ...dismissedNudges, [nudgeId]: Date.now() };
    setDismissedNudges(next);
    setActiveNudge(null);
    setMessages((prev) =>
      prev.map((m) =>
        m.nudge?.id === nudgeId && (!m.nudgeStatus || m.nudgeStatus === "pending")
          ? { ...m, nudgeStatus: "dismissed" }
          : m,
      ),
    );
    if (typeof window !== "undefined") {
      localStorage.setItem("atendi_copilot_nudge_dismissed", JSON.stringify(next));
    }
  };

  const handleNudgeAction = (nudge: CopilotProactiveNudge, action: CopilotProactiveNudgeAction) => {
    const next = { ...dismissedNudges, [nudge.id]: Date.now() };
    setDismissedNudges(next);
    setActiveNudge(null);
    if (nudge.conversationId) {
      setTargetConvCtx({ id: nudge.conversationId, name: nudge.contactName });
    }
    setMessages((prev) =>
      prev.map((m) =>
        m.nudge?.id === nudge.id
          ? { ...m, nudgeStatus: "acted", nudgeActionLabel: action.label }
          : m,
      ),
    );
    if (typeof window !== "undefined") {
      localStorage.setItem("atendi_copilot_nudge_dismissed", JSON.stringify(next));
    }
    if (action.type === "navigate" && action.route) {
      if (action.route.startsWith("/conversations?c=")) {
        const convId = action.route.split("=")[1];
        navigate({ to: "/conversations", search: { c: convId } as any });
      } else {
        navigate({ to: action.route as any });
      }
      return;
    }
    if (action.type === "copilot_prompt" && action.prompt) {
      setIsOpen(true);
      setTimeout(() => {
        sendMutation.mutate(action.prompt!);
      }, 150);
    }
  };

  const hideLauncher = (e: React.MouseEvent) => {
    e.stopPropagation();
    setLauncherHidden(true);
    setActiveNudge(null);
    if (typeof window !== "undefined") {
      localStorage.setItem("atendi_copilot_fab_hidden", "true");
    }
    toast.info("Mascote ocultado. Você pode abrir o Copilot pelo topo ou Ctrl+J.");
  };

  // Quando fechado, exibe o bonequinho flutuante interativo + balão proativo com ações de 1 clique
  if (!isOpen) {
    if (launcherHidden) return null;

    const displayedNudge = activeNudge || (launcherHovered ? availableNudges[0] || null : null);
    const pendingCount = checklistPending > 0 ? checklistPending : availableNudges.length;

    return (
      <div
        className={cn(
          "fixed z-40 flex flex-col items-end gap-2 group",
          isConversationsRoute ? "bottom-24 right-4" : "bottom-5 right-5",
        )}
      >
        {/* Balão de fala proativo (lembrete real com botões de 1 clique) ou saudação no hover */}
        {displayedNudge ? (
          <div className="max-w-[300px] rounded-2xl rounded-br-sm border border-primary/35 bg-card/98 backdrop-blur-xl p-3.5 text-xs shadow-2xl animate-in fade-in-0 slide-in-from-bottom-2 duration-200">
            <div className="flex items-start justify-between gap-2">
              <span className="font-semibold text-primary text-[11px] uppercase tracking-wide">
                {displayedNudge.title}
              </span>
              <button
                type="button"
                onClick={() => dismissNudge(displayedNudge.id)}
                title="Lembrar mais tarde"
                className="text-muted-foreground hover:text-foreground -mt-0.5 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="text-xs text-foreground leading-relaxed mt-1">{displayedNudge.message}</p>
            <div className="flex flex-wrap items-center gap-1.5 mt-3">
              <Button
                size="sm"
                className="h-7 text-[11px] px-2.5"
                onClick={() => handleNudgeAction(displayedNudge, displayedNudge.primaryAction)}
              >
                {displayedNudge.primaryAction.label}
              </Button>
              {displayedNudge.secondaryAction && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-[11px] px-2.5"
                  onClick={() => handleNudgeAction(displayedNudge, displayedNudge.secondaryAction!)}
                >
                  {displayedNudge.secondaryAction.label}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div
            className={cn(
              "pointer-events-none max-w-[230px] rounded-2xl rounded-br-sm border border-primary/25 bg-card/95 backdrop-blur-md px-3 py-2 text-xs shadow-lg transition-all duration-200",
              launcherHovered
                ? "opacity-100 translate-y-0 scale-100"
                : "opacity-0 translate-y-1 scale-95",
            )}
          >
            <p className="font-semibold text-foreground">
              {allChecklistDone
                ? `Dia concluído${firstName ? `, ${firstName}` : ""}! 🎉`
                : firstName
                  ? `Oi, ${firstName}! 👋`
                  : "Oi! Posso ajudar? 👋"}
            </p>
            <p className="text-[11px] text-muted-foreground leading-snug mt-0.5">
              {allChecklistDone
                ? "Todas as prioridades de hoje estão em dia. Excelente trabalho!"
                : "Pergunte sobre campanhas, preços, regras da empresa ou funções do Atendi!"}
            </p>
          </div>
        )}

        {/* Botão do Mascote Flutuante */}
        <div className="relative">
          <button
            type="button"
            onClick={hideLauncher}
            title="Ocultar mascote flutuante (continue abrindo pelo topo ou Ctrl+J)"
            className="absolute -top-1.5 -left-1.5 z-10 h-5 w-5 rounded-full bg-card border border-border text-muted-foreground hover:text-foreground hover:bg-muted flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity shadow-sm cursor-pointer"
          >
            <X className="h-3 w-3" />
          </button>

          {pendingCount > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setActiveNudge(availableNudges[0] || null);
              }}
              title={`${pendingCount} lembrete(s) pendente(s) — clique para ver`}
              className="absolute -top-1 -right-1 z-10 min-w-[20px] h-5 px-1 rounded-full bg-amber-500 text-white text-[10px] font-bold flex items-center justify-center ring-2 ring-background shadow-md cursor-pointer animate-bounce"
            >
              {pendingCount}
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setActiveNudge(null);
              setIsOpen(true);
            }}
            onMouseEnter={() => setLauncherHovered(true)}
            onMouseLeave={() => setLauncherHovered(false)}
            aria-label="Abrir Atendi Copilot IA"
            className="relative flex items-center justify-center h-16 w-16 rounded-full bg-gradient-to-br from-indigo-500/20 via-primary/20 to-emerald-500/25 border-2 border-primary/40 hover:border-primary shadow-xl hover:shadow-2xl hover:scale-105 active:scale-95 transition-all duration-200 backdrop-blur-md cursor-pointer"
            style={{
              boxShadow:
                "0 10px 25px -5px rgba(79, 70, 229, 0.35), 0 0 18px rgba(16, 185, 129, 0.25)",
            }}
          >
            <CopilotMascot
              size="md"
              floating
              mood={launcherHovered || activeNudge ? "happy" : "idle"}
              waving={launcherHovered || Boolean(activeNudge)}
            />
            <span className="absolute bottom-0.5 right-0.5 h-3.5 w-3.5 rounded-full bg-emerald-500 ring-2 ring-background animate-pulse" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Janela Flutuante do Chat (quando aberto) */}
      <div
        className={cn(
          "fixed bottom-5 right-5 z-50 flex flex-col bg-background/95 backdrop-blur-xl border border-border shadow-2xl rounded-2xl overflow-hidden transition-all duration-200 animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-4",
          isExpanded
            ? "w-[95vw] sm:w-[680px] md:w-[720px] h-[85vh] max-h-[820px]"
            : "w-[92vw] sm:w-[460px] md:w-[480px] h-[620px] max-h-[85vh]",
        )}
        style={{
          boxShadow:
            "0 20px 25px -5px rgba(0, 0, 0, 0.2), 0 10px 10px -5px rgba(0, 0, 0, 0.1), 0 0 20px rgba(99, 102, 241, 0.15)",
        }}
      >
        {/* Header do Chat Flutuante */}
        <div className="p-3.5 border-b bg-card/80 backdrop-blur flex items-center justify-between select-none">
          <div className="flex items-center gap-2.5">
            <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-indigo-500/15 via-primary/15 to-emerald-500/20 border border-primary/25 flex items-center justify-center shadow-sm shrink-0">
              <CopilotMascot size="sm" mood={activeMood} waving={activeMood === "idle"} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-semibold truncate">Atendi Copilot</span>
                <Badge
                  variant="outline"
                  className={
                    isAdmin
                      ? "border-amber-500/30 text-amber-500 bg-amber-500/10 text-[10px] px-1.5 py-0 font-medium"
                      : isManager
                        ? "border-blue-500/30 text-blue-500 bg-blue-500/10 text-[10px] px-1.5 py-0 font-medium"
                        : "border-emerald-500/30 text-emerald-500 bg-emerald-500/10 text-[10px] px-1.5 py-0 font-medium"
                  }
                >
                  <ShieldCheck className="h-2.5 w-2.5 mr-0.5" />
                  {isAdmin ? "Admin" : isManager ? "Gerente" : "Atendente"}
                </Badge>
              </div>
              <p className="text-[11px] text-muted-foreground flex items-center gap-1 mt-0.5 truncate">
                <Building className="h-2.5 w-2.5 shrink-0" />
                <span className="truncate">
                  {selectedUnitId ? "Unidade Selecionada" : "Visão Matriz (Rede)"}
                </span>
              </p>
            </div>
          </div>

          {/* Ações do Header */}
          <div className="flex items-center gap-1">
            {launcherHidden && (
              <Button
                variant="ghost"
                size="icon"
                onClick={() => {
                  setLauncherHidden(false);
                  if (typeof window !== "undefined") {
                    localStorage.removeItem("atendi_copilot_fab_hidden");
                  }
                  toast.success("Mascote flutuante reativado!");
                }}
                title="Mostrar mascote flutuante"
                className="h-7 w-7 text-muted-foreground hover:text-foreground"
              >
                <Bot className="h-3.5 w-3.5" />
              </Button>
            )}
            {messages.length > 0 && (
              <Button
                variant="ghost"
                size="icon"
                onClick={clearChat}
                title="Limpar conversa"
                className="h-7 w-7 text-muted-foreground hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setIsExpanded((v) => !v)}
              title={isExpanded ? "Restaurar tamanho" : "Expandir janela"}
              className="h-7 w-7 text-muted-foreground hover:text-foreground hidden sm:flex"
            >
              {isExpanded ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setIsOpen(false)}
              title="Minimizar (Ctrl + J)"
              className="h-7 w-7 text-muted-foreground hover:text-foreground"
            >
              <Minus className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Checklist Vivo do Dia (acompanha até concluir 100% + motivação ao finalizar) */}
        {checklistTotal > 0 && (
          <div
            className={cn(
              "border-b px-3.5 py-2.5 transition-colors",
              allChecklistDone
                ? "bg-gradient-to-r from-emerald-500/10 via-amber-500/10 to-emerald-500/10 border-emerald-500/25"
                : "bg-muted/35 border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setChecklistCollapsed((v) => !v)}
                className="flex items-center gap-2 min-w-0 text-left cursor-pointer group flex-1"
              >
                {allChecklistDone ? (
                  <div className="h-6 w-6 rounded-lg bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <Trophy className="h-3.5 w-3.5" />
                  </div>
                ) : (
                  <div className="h-6 w-6 rounded-lg bg-primary/15 text-primary flex items-center justify-center shrink-0">
                    <CheckSquare className="h-3.5 w-3.5" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-foreground truncate">
                      {allChecklistDone
                        ? `Dia concluído${firstName ? `, ${firstName}` : ""}! 🎉`
                        : `${dayGreeting}${firstName ? `, ${firstName}` : ""}! Checklist do dia`}
                    </span>
                    <Badge
                      variant="outline"
                      className={cn(
                        "text-[10px] px-1.5 py-0 h-4 font-semibold shrink-0",
                        allChecklistDone
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          : "border-primary/30 bg-primary/10 text-primary",
                      )}
                    >
                      {checklistDone}/{checklistTotal}
                    </Badge>
                  </div>
                </div>
                {checklistCollapsed ? (
                  <ChevronDown className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                ) : (
                  <ChevronUp className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                )}
              </button>

              <Button
                variant="ghost"
                size="icon"
                onClick={() => refetchProactive()}
                disabled={isRefreshingProactive}
                title="Atualizar progresso do dia"
                className="h-6 w-6 text-muted-foreground hover:text-foreground shrink-0"
              >
                <RefreshCw className={cn("h-3 w-3", isRefreshingProactive && "animate-spin")} />
              </Button>
            </div>

            {/* Barra de progresso */}
            <div className="mt-2 h-1.5 w-full rounded-full bg-muted overflow-hidden">
              <div
                className={cn(
                  "h-full rounded-full transition-all duration-500",
                  allChecklistDone ? "bg-emerald-500" : "bg-primary",
                )}
                style={{ width: `${checklistPercent}%` }}
              />
            </div>

            {/* Mensagem motivacional quando 100% concluído */}
            {allChecklistDone && (
              <p className="mt-2 text-[11px] text-emerald-700 dark:text-emerald-300 leading-snug font-medium">
                {motivationalQuote}
              </p>
            )}

            {/* Lista de itens do checklist */}
            {!checklistCollapsed && (
              <div className="mt-2 space-y-1 max-h-[168px] overflow-y-auto pr-0.5">
                {dailyChecklist.map((item) => (
                  <div
                    key={item.id}
                    className={cn(
                      "flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-[11px] transition-colors",
                      item.completed
                        ? "bg-emerald-500/[0.06] text-muted-foreground"
                        : "bg-card/85 border border-border/60 text-foreground",
                    )}
                  >
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      {item.completed ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0 mt-0.5" />
                      ) : (
                        <Circle className="h-3.5 w-3.5 text-primary/70 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={cn(
                              "font-medium truncate",
                              item.completed && "line-through text-muted-foreground",
                            )}
                          >
                            {item.title}
                          </span>
                          {item.progressText && (
                            <span className="text-[10px] text-muted-foreground shrink-0">
                              ({item.progressText})
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] text-muted-foreground truncate">
                          {item.subtitle}
                        </p>
                      </div>
                    </div>

                    {!item.completed && item.action && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-6 px-2 text-[10px] shrink-0 bg-background hover:bg-primary hover:text-primary-foreground"
                        onClick={() => handleChecklistAction(item)}
                      >
                        {item.action.label}
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Área de Mensagens */}
        <div
          ref={scrollRef}
          className="flex-1 overflow-y-auto p-3.5 space-y-3.5 text-xs sm:text-sm"
        >
          {messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-center px-3 py-6">
              <div className="mb-2">
                <CopilotMascot size="lg" floating mood="happy" waving />
              </div>
              <h3 className="text-sm font-semibold text-foreground">
                {firstName
                  ? `Oi, ${firstName}! Como posso te ajudar hoje?`
                  : "Como posso ajudar seu dia no Atendi?"}
              </h3>
              <p className="text-[11px] text-muted-foreground max-w-xs mt-1 mb-5">
                {isAdmin
                  ? "Consulte a Base da Empresa, campanhas vigentes, métricas, ou peça para eu ajustar SLAs, etiquetas e funis."
                  : "Pergunte sobre campanhas, preços, regras da empresa, como usar o sistema ou peça para criar tarefas e buscar contatos."}
              </p>

              {/* Sugestões de Prompts Rápidos */}
              {suggestions && suggestions.length > 0 && (
                <div className="w-full space-y-1.5 max-w-sm text-left">
                  <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider px-1">
                    Sugestões para esta tela
                  </p>
                  <div className="grid gap-1.5">
                    {suggestions.map((sug, i) => (
                      <button
                        key={i}
                        onClick={() => sendMutation.mutate(sug)}
                        className="text-left text-xs bg-muted/60 hover:bg-primary/10 hover:border-primary/30 border rounded-xl p-2.5 text-foreground transition-all duration-150 flex items-center justify-between group cursor-pointer"
                      >
                        <span className="line-clamp-2">{sug}</span>
                        <Send className="h-3 w-3 text-muted-foreground group-hover:text-primary transition-colors shrink-0 ml-2" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            messages.map((msg) => {
              // Card dedicado de chamado proativo do Copilot (visual próprio por categoria + estado de resolução)
              if (msg.role === "assistant" && msg.nudge) {
                const style = NUDGE_CATEGORY_STYLE[msg.nudge.category] || NUDGE_CATEGORY_STYLE.task;
                const CategoryIcon = style.Icon;
                const isResolved = msg.nudgeStatus === "acted" || msg.nudgeStatus === "dismissed";

                return (
                  <div
                    key={msg.id}
                    className="flex flex-col items-start animate-in fade-in-0 slide-in-from-bottom-2 duration-200"
                  >
                    <div
                      className={cn(
                        "w-[94%] rounded-2xl rounded-bl-sm border border-l-4 p-3.5 shadow-sm transition-all",
                        style.stripeClass,
                        isResolved && "opacity-75",
                      )}
                    >
                      {/* Cabeçalho do chamado com ícone da categoria + badge + horário */}
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <div
                            className={cn(
                              "h-6 w-6 rounded-lg flex items-center justify-center shrink-0",
                              style.iconBgClass,
                            )}
                          >
                            <CategoryIcon className="h-3.5 w-3.5" />
                          </div>
                          <span className="text-xs font-semibold text-foreground truncate">
                            {msg.nudge.title}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Badge
                            variant="outline"
                            className={cn(
                              "text-[10px] px-1.5 py-0 h-5 font-medium",
                              style.badgeClass,
                            )}
                          >
                            {style.badge}
                          </Badge>
                          <span className="text-[10px] text-muted-foreground">
                            {formatBubbleTime(msg.createdAt)}
                          </span>
                        </div>
                      </div>

                      {/* Texto do lembrete */}
                      <p className="text-xs sm:text-[13px] text-foreground/90 leading-relaxed whitespace-pre-line">
                        {msg.nudge.message}
                      </p>

                      {/* Ações ou selo de estado resolvido */}
                      {msg.nudgeStatus === "acted" ? (
                        <div className="mt-2.5 pt-2 border-t border-border/50 flex items-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>Ação iniciada: {msg.nudgeActionLabel || "Concluído"}</span>
                        </div>
                      ) : msg.nudgeStatus === "dismissed" ? (
                        <div className="mt-2.5 pt-2 border-t border-border/50 text-[11px] text-muted-foreground">
                          Dispensado — voltarei a lembrar em 3h se ainda estiver pendente.
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-1.5 mt-3 pt-2.5 border-t border-border/50">
                          <Button
                            size="sm"
                            className="h-7 text-[11px] px-3 gap-1 shadow-xs"
                            onClick={() => handleNudgeAction(msg.nudge!, msg.nudge!.primaryAction)}
                          >
                            {msg.nudge.primaryAction.type === "copilot_prompt" ? (
                              <Sparkles className="h-3 w-3" />
                            ) : (
                              <ArrowUpRight className="h-3 w-3" />
                            )}
                            {msg.nudge.primaryAction.label}
                          </Button>
                          {msg.nudge.secondaryAction && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-[11px] px-2.5 gap-1 bg-background/80"
                              onClick={() =>
                                handleNudgeAction(msg.nudge!, msg.nudge!.secondaryAction!)
                              }
                            >
                              {msg.nudge.secondaryAction.label}
                            </Button>
                          )}
                          <button
                            type="button"
                            onClick={() => dismissNudge(msg.nudge!.id)}
                            className="ml-auto text-[11px] text-muted-foreground hover:text-foreground px-1.5 py-0.5 rounded hover:bg-muted/60 transition-colors cursor-pointer"
                          >
                            Depois
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${msg.role === "user" ? "items-end" : "items-start"}`}
                >
                  <div
                    className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-xs sm:text-sm shadow-sm ${
                      msg.role === "user"
                        ? "bg-primary text-primary-foreground rounded-br-none"
                        : "bg-card border text-card-foreground rounded-bl-none"
                    }`}
                  >
                    {/* Se houver ações executadas pelo MCP (Tool Calling) */}
                    {msg.executedActions && msg.executedActions.length > 0 && (
                      <div className="mb-2.5 border-b pb-2">
                        <div
                          onClick={() => toggleActions(msg.id)}
                          className="flex items-center justify-between cursor-pointer text-[11px] font-semibold text-muted-foreground hover:text-foreground transition-colors"
                        >
                          <span className="flex items-center gap-1.5">
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                            {msg.executedActions.length === 1
                              ? "1 ação executada no sistema"
                              : `${msg.executedActions.length} ações executadas no sistema`}
                          </span>
                          {expandedActions[msg.id] ? (
                            <ChevronUp className="h-3 w-3" />
                          ) : (
                            <ChevronDown className="h-3 w-3" />
                          )}
                        </div>

                        {expandedActions[msg.id] && (
                          <div className="mt-2 space-y-1.5 pt-1">
                            {msg.executedActions.map((act, idx) => (
                              <div
                                key={idx}
                                className="text-[11px] bg-muted/60 border rounded-lg p-2 font-mono"
                              >
                                <div className="flex items-center justify-between font-semibold text-[10px] text-foreground">
                                  <span className="flex items-center gap-1 text-primary">
                                    ⚡ {act.tool}
                                  </span>
                                  {act.success ? (
                                    <span className="text-[9px] text-emerald-600 font-sans font-medium">
                                      Sucesso
                                    </span>
                                  ) : (
                                    <span className="text-[9px] text-destructive font-sans font-medium flex items-center gap-0.5">
                                      <AlertTriangle className="h-2.5 w-2.5" /> Erro
                                    </span>
                                  )}
                                </div>
                                <p className="text-[10px] text-muted-foreground mt-1 line-clamp-3">
                                  {act.resultSummary}
                                </p>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Conteúdo Markdown da Resposta */}
                    {msg.role === "assistant" ? (
                      <div className="prose prose-sm dark:prose-invert max-w-none leading-relaxed text-xs sm:text-sm">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
                      </div>
                    ) : (
                      <p className="whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                    )}
                  </div>

                  {/* Ações da Mensagem do Assistente */}
                  {msg.role === "assistant" && (
                    <div className="flex items-center gap-3 mt-1 px-1 text-[10px] text-muted-foreground">
                      <button
                        onClick={() => copyToClipboard(msg.content, msg.id)}
                        className="hover:text-foreground flex items-center gap-1 transition-colors cursor-pointer"
                      >
                        {copiedId === msg.id ? (
                          <>
                            <Check className="h-2.5 w-2.5 text-emerald-500" /> Copiado
                          </>
                        ) : (
                          <>
                            <Copy className="h-2.5 w-2.5" /> Copiar
                          </>
                        )}
                      </button>
                      {(targetConvCtx?.id || (screenContext as any)?.conversationId) && (
                        <button
                          onClick={() => {
                            const convId =
                              targetConvCtx?.id || (screenContext as any)?.conversationId;
                            const label = targetConvCtx?.name || "esta conversa";
                            if (confirm(`Enviar esta sugestão agora na conversa com ${label}?`)) {
                              sendMutation.mutate(
                                `Use 'buscar_ferramentas("enviar_mensagem_conversa")' e 'executar_ferramenta' para enviar a seguinte mensagem na conversa ${convId}:\n\n${msg.content}`,
                              );
                            }
                          }}
                          className="hover:text-primary flex items-center gap-1 transition-colors cursor-pointer font-medium"
                        >
                          <Send className="h-2.5 w-2.5" /> Enviar na conversa
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}

          {/* Indicador de Carregamento humano */}
          {sendMutation.isPending && (
            <div className="flex items-start gap-2">
              <div className="bg-card border text-card-foreground rounded-2xl rounded-bl-none px-3.5 py-2.5 text-xs shadow-sm flex items-center gap-2 text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                <span className="animate-pulse">
                  {LOADING_HINTS[loadingHintIdx % LOADING_HINTS.length]}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Input Footer (Layout idêntico ao Chat de Atendimento) */}
        <div className="p-3 border-t bg-card/80 backdrop-blur">
          <div className="flex items-end gap-2">
            {!isRecording && !isTranscribing ? (
              <>
                <div
                  className={cn(
                    "flex-1 flex items-end bg-muted/60 rounded-3xl border border-transparent shadow-xs px-2 py-1 focus-within:border-border focus-within:bg-background transition-colors min-h-[42px]",
                  )}
                >
                  <TextareaAutosize
                    ref={textareaRef as any}
                    spellCheck={true}
                    autoCorrect="on"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={handleKeyDown}
                    placeholder={
                      isAdmin
                        ? "Peça para ajustar SLA, criar etiquetas, etapas..."
                        : "Pergunte sobre procedimentos, crie tarefas, mova oportunidades..."
                    }
                    minRows={1}
                    maxRows={5}
                    className="flex-1 w-full bg-transparent px-2.5 py-1.5 text-xs placeholder:text-muted-foreground focus-visible:outline-none resize-none leading-relaxed"
                  />
                </div>

                {/* Botão de Enviar / Áudio (idêntico ao Chat de Atendimento) */}
                {input.trim() ? (
                  <Button
                    type="button"
                    size="icon"
                    onClick={handleSend}
                    disabled={sendMutation.isPending}
                    className="mb-0.5 rounded-full h-10 w-10 shrink-0 bg-primary hover:bg-primary/90 text-primary-foreground shadow-md transition-all flex items-center justify-center cursor-pointer"
                    title="Enviar mensagem (Enter)"
                  >
                    <Send className="h-4 w-4 ml-0.5" />
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="icon"
                    onClick={startRecording}
                    disabled={sendMutation.isPending}
                    className="mb-0.5 rounded-full h-10 w-10 shrink-0 bg-primary hover:bg-primary/90 text-primary-foreground shadow-md transition-all flex items-center justify-center cursor-pointer"
                    title="Gravar áudio"
                  >
                    <Mic className="h-4 w-4" />
                  </Button>
                )}
              </>
            ) : isRecording ? (
              <div className="flex items-center justify-between flex-1 bg-destructive/10 text-destructive px-3.5 py-1.5 rounded-3xl border border-destructive/20 min-h-[42px] animate-in fade-in-50 duration-200">
                <div className="flex items-center gap-2">
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-destructive opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-destructive"></span>
                  </span>
                  <span className="text-xs font-semibold font-mono">
                    {formatDuration(recordingDuration)}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs hover:bg-destructive/20 hover:text-destructive text-destructive/80"
                    onClick={cancelRecording}
                  >
                    Cancelar
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs text-foreground hover:bg-background/80"
                    onClick={() => stopRecording(false)}
                    title="Inserir transcrição no campo de texto"
                  >
                    <Check className="h-3.5 w-3.5 mr-1 text-emerald-500" />
                    Texto
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    className="h-7 px-3 bg-destructive hover:bg-destructive/90 text-white text-xs gap-1 rounded-full shadow-sm"
                    onClick={() => stopRecording(true)}
                  >
                    <Send className="h-3 w-3" />
                    Enviar
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-center flex-1 bg-muted/50 text-muted-foreground rounded-3xl border px-4 py-2 min-h-[42px] gap-2 text-xs">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span className="font-medium animate-pulse">
                  Transcrevendo áudio com Whisper...
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

// Exportar como CopilotDrawer para compatibilidade com importações existentes
export { CopilotFloatingChat as CopilotDrawer };
