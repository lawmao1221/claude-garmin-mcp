// The dashboard only talks to its own Worker. In design-preview mode (npm run preview:web) it
// reads clearly labelled synthetic data instead, and never calls the network.

declare const __PREVIEW__: boolean;
export const IS_PREVIEW = __PREVIEW__;

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  if (IS_PREVIEW) {
    // Removed from production builds: __PREVIEW__ is the constant false there.
    const { previewFetch } = await import("./preview/data");
    return previewFetch<T>(path, init);
  }
  const res = await fetch(path, {
    method: init.method ?? "GET",
    headers: init.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    credentials: "same-origin",
  });
  if (res.status === 401) {
    window.location.href = "/login";
    throw new ApiError(401, "Signed out");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? `Request failed (${res.status})`);
  return data as T;
}
