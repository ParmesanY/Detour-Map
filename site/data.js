// Keep the timeout active while reading the body, even if the server sent its headers immediately.
export async function fetchJson(url, timeout, cache = "default") {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, { signal: controller.signal, cache });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

const rows = { summary: "targets", map: "regions", isps: "isps", "transport-isps": "isps", history: "days" };

export async function api(base, path, params) {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== null && v !== ""));
  try {
    const data = await fetchJson(`${base}/v1/${path}?${q}`, 4500);
    return Array.isArray(data?.[rows[path]]) ? data : null;
  } catch {
    return null;
  }
}
