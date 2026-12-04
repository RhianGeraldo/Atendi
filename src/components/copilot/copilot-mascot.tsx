import { useId } from "react";
import { cn } from "@/lib/utils";

export type CopilotMascotMood = "idle" | "happy" | "thinking" | "listening";

interface CopilotMascotProps {
  size?: "xs" | "sm" | "md" | "lg";
  mood?: CopilotMascotMood;
  floating?: boolean;
  waving?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<CopilotMascotProps["size"]>, string> = {
  xs: "w-6 h-6",
  sm: "w-8 h-8",
  md: "w-11 h-11",
  lg: "w-16 h-16",
};

/**
 * Mascote animado do Atendi Copilot (SVG leve, 60fps, expressões reativas).
 */
export function CopilotMascot({
  size = "md",
  mood = "idle",
  floating = false,
  waving = false,
  className,
}: CopilotMascotProps) {
  const uid = useId().replace(/:/g, "");
  const bodyGrad = `copilotBody_${uid}`;
  const visorGrad = `copilotVisor_${uid}`;
  const glowGrad = `copilotGlow_${uid}`;

  const eyeColor =
    mood === "listening"
      ? "#f43f5e"
      : mood === "thinking"
        ? "#fbbf24"
        : mood === "happy"
          ? "#34d399"
          : "#38bdf8";

  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={cn(
        SIZE_CLASSES[size],
        floating && "animate-copilot-float",
        "select-none shrink-0",
        className,
      )}
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id={bodyGrad}
          x1="12"
          y1="10"
          x2="54"
          y2="58"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#6366f1" />
          <stop offset="55%" stopColor="#4f46e5" />
          <stop offset="100%" stopColor="#10b981" />
        </linearGradient>
        <linearGradient
          id={visorGrad}
          x1="16"
          y1="22"
          x2="48"
          y2="42"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#0f172a" />
          <stop offset="100%" stopColor="#1e1b4b" />
        </linearGradient>
        <radialGradient id={glowGrad} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#34d399" stopOpacity="1" />
          <stop offset="100%" stopColor="#34d399" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Sombra suave embaixo */}
      <ellipse cx="32" cy="60" rx="14" ry="2.6" fill="currentColor" className="opacity-15" />

      {/* Antena com bolinha brilhante */}
      <line
        x1="32"
        y1="16"
        x2="32"
        y2="9"
        stroke="#818cf8"
        strokeWidth="2.8"
        strokeLinecap="round"
      />
      <circle cx="32" cy="7.5" r="5" fill={`url(#${glowGrad})`} className="animate-copilot-glow" />
      <circle
        cx="32"
        cy="7.5"
        r="3"
        fill={mood === "listening" ? "#fb7185" : mood === "thinking" ? "#fcd34d" : "#34d399"}
      />

      {/* Orelhinhas / fones laterais */}
      <rect x="8.5" y="26" width="4.5" height="12" rx="2.2" fill="#818cf8" />
      <rect x="51" y="26" width="4.5" height="12" rx="2.2" fill="#34d399" />

      {/* Cabeça arredondada */}
      <rect x="12" y="15" width="40" height="31" rx="14" fill={`url(#${bodyGrad})`} />

      {/* Reflexo superior na cabeça */}
      <path
        d="M21 18.5C24.5 17.2 28.2 16.8 32 16.8C35.8 16.8 39.5 17.2 43 18.5"
        stroke="white"
        strokeOpacity="0.35"
        strokeWidth="2"
        strokeLinecap="round"
      />

      {/* Visor escuro expressivo */}
      <rect x="17" y="21.5" width="30" height="18.5" rx="9" fill={`url(#${visorGrad})`} />

      {/* Olhos conforme o humor */}
      {mood === "happy" ? (
        <g stroke={eyeColor} strokeWidth="2.8" strokeLinecap="round" fill="none">
          <path d="M22.5 31C23.5 28.5 26.5 28.5 27.5 31" />
          <path d="M36.5 31C37.5 28.5 40.5 28.5 41.5 31" />
        </g>
      ) : mood === "thinking" ? (
        <g>
          <circle cx="25" cy="30.5" r="2.6" fill={eyeColor} className="animate-pulse" />
          <circle cx="32" cy="30.5" r="2.2" fill={eyeColor} className="animate-pulse opacity-80" />
          <circle cx="39" cy="30.5" r="2.6" fill={eyeColor} className="animate-pulse" />
        </g>
      ) : mood === "listening" ? (
        <g>
          <rect
            x="23"
            y="27"
            width="3.2"
            height="7"
            rx="1.6"
            fill={eyeColor}
            className="animate-pulse"
          />
          <rect
            x="30.4"
            y="25"
            width="3.2"
            height="11"
            rx="1.6"
            fill={eyeColor}
            className="animate-pulse"
          />
          <rect
            x="37.8"
            y="27"
            width="3.2"
            height="7"
            rx="1.6"
            fill={eyeColor}
            className="animate-pulse"
          />
        </g>
      ) : (
        <g className="animate-copilot-blink">
          <circle cx="25.5" cy="30" r="3" fill={eyeColor} />
          <circle cx="26.5" cy="29" r="1" fill="white" />
          <circle cx="38.5" cy="30" r="3" fill={eyeColor} />
          <circle cx="39.5" cy="29" r="1" fill="white" />
        </g>
      )}

      {/* Sorriso delicado no visor (exceto thinking/listening) */}
      {(mood === "idle" || mood === "happy") && (
        <path
          d={
            mood === "happy"
              ? "M28 34.5C29.5 36.8 34.5 36.8 36 34.5"
              : "M29.2 35C30.5 36.3 33.5 36.3 34.8 35"
          }
          stroke={eyeColor}
          strokeWidth="2"
          strokeLinecap="round"
        />
      )}

      {/* Corpinho flutuante */}
      <path
        d="M21 48C21 46.3 22.3 45 24 45H40C41.7 45 43 46.3 43 48V51C43 54.3 40.3 57 37 57H27C23.7 57 21 54.3 21 51V48Z"
        fill={`url(#${bodyGrad})`}
      />
      {/* Núcleo luminoso no peito */}
      <circle cx="32" cy="51" r="2.4" fill="#a7f3d0" />

      {/* Mãozinha direita (acena quando waving=true) */}
      <g className={cn(waving && "animate-copilot-wave")}>
        <path
          d="M45 48.5C47.8 47 50.5 45.2 52 43"
          stroke="#34d399"
          strokeWidth="3.6"
          strokeLinecap="round"
        />
        <circle cx="52.6" cy="42.2" r="2.2" fill="#6ee7b7" />
      </g>

      {/* Mãozinha esquerda */}
      <path
        d="M19 49C16.8 49.8 15 51 14 52.5"
        stroke="#818cf8"
        strokeWidth="3.4"
        strokeLinecap="round"
      />
    </svg>
  );
}
