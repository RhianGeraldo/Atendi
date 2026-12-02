/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState, useEffect } from "react";
import { ExternalLink } from "lucide-react";
import { cn } from "@/lib/utils";

interface LinkPreviewProps {
  url: string;
  mine?: boolean;
}

// Cache em memória para evitar requisições repetidas da mesma URL
const previewCache = new Map<string, any>();
const failedUrls = new Set<string>();
let isRateLimitedUntil = 0;

// Domínios de checkout/pagamento e links privados que não devem ser consultados no Microlink
const IGNORED_DOMAINS = [
  "elosgate.com.br",
  "asaas.com",
  "mercadopago.com",
  "pagseguro.uol.com.br",
  "pag.ae",
  "stripe.com",
  "hotmart.com",
  "kiwify.com.br",
  "eduzz.com",
  "carrinho.",
  "checkout.",
  "pay.",
  "pix.",
  "whatsapp.com",
  "wa.me",
];

function shouldSkipPreview(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    return IGNORED_DOMAINS.some((d) => host.includes(d) || path.includes(d));
  } catch {
    return true;
  }
}

export function LinkPreview({ url, mine }: LinkPreviewProps) {
  const [data, setData] = useState<any>(() => previewCache.get(url) || null);
  const [loading, setLoading] = useState(() => !previewCache.has(url));

  useEffect(() => {
    let isMounted = true;

    // Se já está em cache, usa direto
    if (previewCache.has(url)) {
      setData(previewCache.get(url));
      setLoading(false);
      return;
    }

    // Se a URL deve ser ignorada ou já falhou anteriormente
    if (shouldSkipPreview(url) || failedUrls.has(url)) {
      setLoading(false);
      return;
    }

    // Se a API externa de preview estiver em cooldown de Rate Limit (429)
    if (Date.now() < isRateLimitedUntil) {
      setLoading(false);
      return;
    }

    const fetchPreview = async () => {
      try {
        const response = await fetch(`https://api.microlink.io?url=${encodeURIComponent(url)}`);

        if (response.status === 429) {
          // Ativa cooldown de 10 minutos para não disparar mais erros 429 no console
          isRateLimitedUntil = Date.now() + 10 * 60 * 1000;
          failedUrls.add(url);
          if (isMounted) setLoading(false);
          return;
        }

        if (!response.ok) {
          failedUrls.add(url);
          if (isMounted) setLoading(false);
          return;
        }

        const result = await response.json();

        if (isMounted && result.status === "success" && result.data) {
          previewCache.set(url, result.data);
          setData(result.data);
        } else {
          failedUrls.add(url);
        }
      } catch {
        failedUrls.add(url);
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    fetchPreview();

    return () => {
      isMounted = false;
    };
  }, [url]);

  if (loading) {
    return null; // Não exibe skeleton intrusivo enquanto carrega
  }

  if (!data || (!data.title && !data.image && !data.description)) {
    return null; // Retorna nada se não houver metadados válidos
  }

  let hostname = "";
  try {
    hostname = new URL(url).hostname;
  } catch {
    hostname = url;
  }

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "mt-1 flex flex-col overflow-hidden rounded-md border transition-colors group w-full sm:w-[350px]",
        mine
          ? "bg-black/10 hover:bg-black/20 text-primary-foreground border-transparent"
          : "bg-card/50 hover:bg-card text-foreground border-border/50",
      )}
    >
      {data.image?.url && (
        <div className="h-36 w-full overflow-hidden bg-black/5">
          <img
            src={data.image.url}
            alt={data.title || "Link preview"}
            className="h-full w-full object-cover transition-transform group-hover:scale-105"
          />
        </div>
      )}
      <div className="flex flex-col p-3 text-left">
        {data.title && (
          <span className="line-clamp-1 font-semibold text-sm mb-1">{data.title}</span>
        )}
        {data.description && (
          <span
            className={cn(
              "line-clamp-2 text-xs mb-2 leading-relaxed opacity-90",
              mine ? "text-primary-foreground/80" : "text-muted-foreground",
            )}
          >
            {data.description}
          </span>
        )}
        <div
          className={cn(
            "flex items-center gap-1.5 text-[10px] opacity-70",
            mine ? "text-primary-foreground/70" : "text-muted-foreground",
          )}
        >
          <ExternalLink className="h-3 w-3" />
          <span className="truncate">{hostname}</span>
        </div>
      </div>
    </a>
  );
}
