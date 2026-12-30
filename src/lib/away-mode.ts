export interface AwayModeSettings {
  enabled: boolean;
  message: string;
  /** ISO 8601 com fuso (ex: 2027-01-06T08:00:00-03:00). Null = sem data limite automática. */
  until: string | null;
  /** Intervalo mínimo (em horas) para não reenviar o aviso na mesma conversa. */
  cooldown_hours: number;
  /** Quando true, pausa respostas da IA, follow-ups e cadências enquanto ativo. */
  pause_ai: boolean;
}

export const DEFAULT_AWAY_MODE_SETTINGS: AwayModeSettings = {
  enabled: false,
  message: "",
  until: null,
  cooldown_hours: 12,
  pause_ai: true,
};

export function parseAwayModeSettings(raw: unknown): AwayModeSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_AWAY_MODE_SETTINGS };
  const obj = raw as Record<string, unknown>;
  const cooldown =
    typeof obj.cooldown_hours === "number" && Number.isFinite(obj.cooldown_hours)
      ? Math.max(1, Math.min(168, Math.round(obj.cooldown_hours)))
      : DEFAULT_AWAY_MODE_SETTINGS.cooldown_hours;

  return {
    enabled: Boolean(obj.enabled),
    message: typeof obj.message === "string" ? obj.message : "",
    until: typeof obj.until === "string" && obj.until.trim() ? obj.until.trim() : null,
    cooldown_hours: cooldown,
    pause_ai: obj.pause_ai !== undefined ? Boolean(obj.pause_ai) : DEFAULT_AWAY_MODE_SETTINGS.pause_ai,
  };
}

/**
 * Retorna true apenas quando o modo ausência está habilitado, possui mensagem
 * configurada e ainda não passou da data/hora limite (`until`).
 */
export function isAwayModeActive(
  settings: AwayModeSettings | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!settings || !settings.enabled) return false;
  if (!settings.message || !settings.message.trim()) return false;
  if (settings.until) {
    const untilMs = Date.parse(settings.until);
    if (!Number.isNaN(untilMs) && now.getTime() >= untilMs) {
      return false;
    }
  }
  return true;
}
