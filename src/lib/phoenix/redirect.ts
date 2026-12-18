/**
 * Only follow a `redirect` value that stays on this site: a path starting with a
 * single "/". Anything else (other origins, protocol-relative "//host", "/\host",
 * "javascript:" and the like) falls back, so a crafted link can't send a freshly
 * signed-in user to another site.
 */
export function safeRedirect(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  if (value.includes("://") || value.includes("\\")) return fallback;
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) < 0x20) return fallback;
  }
  return value;
}
