/** The few browser globals `shared/` touches, for Node's test runner. */

class MemoryStorage {
  readonly #items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.#items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.#items.set(key, String(value));
  }
  removeItem(key: string): void {
    this.#items.delete(key);
  }
}

export interface SentRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | undefined;
  keepalive: boolean;
}

export function installBrowser(address = "https://rjasti.com/"): { authChanges: () => number } {
  const target = new EventTarget();
  const { hostname, origin } = new URL(address);
  let changes = 0;
  target.addEventListener("auth-changed", () => (changes += 1));
  Object.assign(globalThis, {
    localStorage: new MemoryStorage(),
    window: Object.assign(target, { location: { hostname, origin } }),
  });
  return { authChanges: () => changes };
}

export function answer(status: number, body: unknown = {}): Response {
  return new Response(JSON.stringify(body), { status });
}

/** Installs a fetch that records what was sent and answers with `respond`. */
export function installFetch(respond: (request: SentRequest) => Response | Promise<Response>): SentRequest[] {
  const sent: SentRequest[] = [];
  globalThis.fetch = async (input, init = {}) => {
    const request: SentRequest = {
      url: String(input),
      method: init.method ?? "GET",
      headers: { ...(init.headers as Record<string, string> | undefined) },
      body: typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined,
      keepalive: init.keepalive === true,
    };
    sent.push(request);
    return respond(request);
  };
  return sent;
}
