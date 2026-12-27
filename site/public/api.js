// GitHub Pages serves static files only. Other deployments have a same-origin collector.
export const ON_PAGES = location.hostname.endsWith("github.io");
export const API_BASE = ON_PAGES ? "https://detour-map-collector.detour-map-collector.workers.dev" : "";
