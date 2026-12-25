export const DEFAULT_BASE_URL = "https://readcomicsonline.ru";
export const BASE_URL_KEY = "mmrcms.baseUrlOverride.Read Comics Online";

/** The site, or the custom domain saved in the settings; always HTTPS, no trailing slash. */
export function currentBaseUrl(): string {
  const saved = Application.getState(BASE_URL_KEY);
  const custom = typeof saved === "string" ? saved.trim().replace(/\/+$/u, "") : "";
  return custom.replace(/^http:\/\//u, "https://") || DEFAULT_BASE_URL;
}
