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
const pending = new Map();

export function api(base, path, params) {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== null && v !== ""));
  const url = `${base}/v1/${path}?${q}`;
  // A second selection can arrive before the first network's history finishes.
  if (!pending.has(url)) {
    pending.set(url, fetchJson(url, 4500)
      .then((data) => Array.isArray(data?.[rows[path]]) ? data : null)
      .catch(() => null)
      .finally(() => pending.delete(url)));
  }
  return pending.get(url);
}
