import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CalendarOff, Loader2, Save } from "lucide-react";

import { useActiveCompany } from "@/lib/active-company-context";
import {
  getAwayModeSettingsAction,
  saveAwayModeSettingsAction,
} from "@/lib/api/away-mode.functions";
import {
  DEFAULT_AWAY_MODE_SETTINGS,
  isAwayModeActive,
  type AwayModeSettings,
} from "@/lib/away-mode";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

function isoToDatetimeLocal(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function AwayModeSettingsTab() {
  const { activeCompanyId } = useActiveCompany();
  const qc = useQueryClient();

  const [enabled, setEnabled] = useState(DEFAULT_AWAY_MODE_SETTINGS.enabled);
  const [message, setMessage] = useState(DEFAULT_AWAY_MODE_SETTINGS.message);
  const [untilLocal, setUntilLocal] = useState("");
  const [cooldownHours, setCooldownHours] = useState(DEFAULT_AWAY_MODE_SETTINGS.cooldown_hours);
  const [pauseAi, setPauseAi] = useState(DEFAULT_AWAY_MODE_SETTINGS.pause_ai);

  const { data: config, isLoading } = useQuery({
    queryKey: ["away-mode-settings", activeCompanyId],
    queryFn: async () => {
      if (!activeCompanyId) return DEFAULT_AWAY_MODE_SETTINGS;
      return getAwayModeSettingsAction({ data: { companyId: activeCompanyId } });
    },
    enabled: !!activeCompanyId,
  });

  useEffect(() => {
    if (!config) return;
    setEnabled(config.enabled);
    setMessage(config.message);
    setUntilLocal(isoToDatetimeLocal(config.until));
    setCooldownHours(config.cooldown_hours);
    setPauseAi(config.pause_ai);
  }, [config]);

  const untilIso = untilLocal ? new Date(untilLocal).toISOString() : null;
  const currentDraft: AwayModeSettings = {
    enabled,
    message,
    until: untilIso,
    cooldown_hours: Math.max(1, Math.min(168, Number(cooldownHours) || 12)),
    pause_ai: pauseAi,
  };
  const activeNow = isAwayModeActive(currentDraft);
  const expired = enabled && !!untilIso && !activeNow && !!message.trim();

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!activeCompanyId) throw new Error("Nenhuma empresa ativa selecionada.");
      await saveAwayModeSettingsAction({
        data: { companyId: activeCompanyId, settings: currentDraft },
      });
    },
    onSuccess: () => {
      toast.success("Configurações de ausência salvas!");
      qc.invalidateQueries({ queryKey: ["away-mode-settings", activeCompanyId] });
    },
    onError: (err: any) => {
      toast.error(err?.message || "Erro ao salvar modo ausência.");
    },
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-12 text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin mr-2" />
        Carregando configurações...
      </div>
    );
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <CalendarOff className="h-5 w-5 text-amber-500" />
            <CardTitle>Mensagem de Ausência / Recesso</CardTitle>
          </div>
          {activeNow ? (
            <Badge className="bg-amber-500 text-white hover:bg-amber-500">Ativo agora</Badge>
          ) : expired ? (
            <Badge variant="secondary">Prazo encerrado</Badge>
          ) : (
            <Badge variant="outline">Desativado</Badge>
          )}
        </div>
        <CardDescription>
          Envia uma mensagem automática para todas as unidades e canais (WhatsApp e Instagram)
          quando clientes entrarem em contato, ignorando grupos.
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-5">
        <div className="flex items-center justify-between rounded-lg border p-4">
          <div className="space-y-0.5">
            <Label htmlFor="away-enabled" className="text-base">
              Ativar modo ausência / recesso
            </Label>
            <p className="text-xs text-muted-foreground">
              Responde automaticamente conversas novas e em andamento (inclusive com humano).
            </p>
          </div>
          <Switch id="away-enabled" checked={enabled} onCheckedChange={setEnabled} />
        </div>

        <div className="space-y-2">
          <Label htmlFor="away-message">Mensagem automática</Label>
          <Textarea
            id="away-message"
            rows={4}
            placeholder="Ex: Olá! Estamos em recesso e retornaremos a partir do dia 06/01..."
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            maxLength={2000}
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="away-until">Desativar automaticamente em (opcional)</Label>
            <Input
              id="away-until"
              type="datetime-local"
              value={untilLocal}
              onChange={(e) => setUntilLocal(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Deixe vazio para manter ativo até desligar manualmente.
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="away-cooldown">Intervalo mínimo por conversa (horas)</Label>
            <Input
              id="away-cooldown"
              type="number"
              min={1}
              max={168}
              value={cooldownHours}
              onChange={(e) => setCooldownHours(Number(e.target.value))}
            />
            <p className="text-xs text-muted-foreground">
              Evita reenviar o aviso se o cliente mandar várias mensagens seguidas.
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between rounded-lg border p-4">
          <div className="space-y-0.5">
            <Label htmlFor="away-pause-ai">Pausar IA, follow-ups e cadências durante a ausência</Label>
            <p className="text-xs text-muted-foreground">
              Quando ligado, apenas a mensagem de ausência é enviada até o retorno.
            </p>
          </div>
          <Switch id="away-pause-ai" checked={pauseAi} onCheckedChange={setPauseAi} />
        </div>
      </CardContent>

      <CardFooter className="justify-end border-t pt-4">
        <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
          {saveMutation.isPending ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <Save className="mr-2 h-4 w-4" />
          )}
          Salvar configurações
        </Button>
      </CardFooter>
    </Card>
  );
}
