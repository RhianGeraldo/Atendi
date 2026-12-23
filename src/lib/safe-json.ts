/**
 * JSON.stringify seguro para payloads de LLM.
 * Troca surrogates órfãos (ex.: emoji cortado por .slice) por U+FFFD. Sem isso o JSON sai com "\ud83d" solto
 * e OpenAI/Azure respondem 400 "invalid_json" (via OpenRouter: "Provider returned error").
 */
export function toWellFormed(s: string): string {
  const fn = (s as string & { toWellFormed?: () => string }).toWellFormed;
  if (typeof fn === "function") return fn.call(s);
  return s.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    "\uFFFD",
  );
}

export function safeJsonStringify(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === "string" ? toWellFormed(v) : v));
}
