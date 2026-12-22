/** Ports the live worker's tests, run against the worker that ships (spec R16). */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { builtHtml, parse } from "./pages";

const dist = fileURLToPath(new URL("../../dist", import.meta.url));
const source = readFileSync(`${dist}/sw.js`, "utf8");
const SITE = "https://rjasti.com";
const DAY = 24 * 60 * 60 * 1000;

type Stored = Map<string, Response>;
type Handler = (event: object) => void;

/** Just enough of a browser around the worker: caches, a network and the events it hears. */
function startWorker(network: (url: string) => Promise<Response>) {
  const stores = new Map<string, Stored>();
  const handlers: Record<string, Handler> = {};
  const urlOf = (key: string | Request) => new URL(typeof key === "string" ? key : key.url, SITE).href;
  const open = async (name: string) => {
    const stored: Stored = stores.get(name) ?? new Map();
    stores.set(name, stored);
    return {
      add: async (request: Request) => void stored.set(urlOf(request), await network(request.url)),
      put: async (key: string | Request, response: Response) => void stored.set(urlOf(key), response),
      match: async (key: string | Request) => stored.get(urlOf(key))?.clone(),
      keys: async () => [...stored.keys()].map((url) => ({ url })),
      delete: async (key: string | Request) => stored.delete(urlOf(key)),
    };
  };
  const self = {
    addEventListener: (type: string, handler: Handler) => (handlers[type] = handler),
    location: { origin: SITE },
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn() },
  };
  const warn = vi.fn();
  class SiteRequest extends Request {
    constructor(url: string, init?: RequestInit) {
      super(new URL(url, SITE), init);
    }
  }
  runInContext(
    source,
    createContext({
      self,
      caches: {
        open,
        keys: async () => [...stores.keys()],
        delete: async (name: string) => stores.delete(name),
        match: async (key: string | Request) => {
          for (const stored of stores.values()) if (stored.has(urlOf(key))) return stored.get(urlOf(key))?.clone();
        },
      },
      fetch: (request: { url: string }) => network(request.url),
      console: { warn },
      Request: SiteRequest,
      URL,
      Response,
      Headers,
    }),
  );

  const run = async (type: string, event: object = {}) => {
    let work: Promise<unknown> = Promise.resolve();
    handlers[type]?.({ ...event, waitUntil: (promise: Promise<unknown>) => (work = promise) });
    await work;
  };
  /** The worker's answer, or null when it leaves the request to the browser. */
  const get = async (url: string, { mode = "no-cors", method = "GET", accept = "*/*" } = {}) => {
    let answer: Promise<Response> | null = null;
    handlers.fetch?.({
      request: { url: new URL(url, SITE).href, mode, method, headers: new Headers({ accept }) },
      respondWith: (promise: Promise<Response>) => (answer = promise),
    });
    const response = await (answer as Promise<Response> | null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return response;
  };
  const visit = (url: string) => get(url, { mode: "navigate" });
  return { stores, self, warn, run, get, visit };
}

const NAME = /"(rj-portfolio-[\da-z]+)"/.exec(source)?.[1] ?? "";
const shell = JSON.parse(/\["\/"[^\]]*\]/.exec(source)?.[0] ?? "[]") as string[];

let isOffline: boolean;
let network: ReturnType<typeof vi.fn<(url: string) => Promise<Response>>>;
let worker: ReturnType<typeof startWorker>;
const stored = () => worker.stores.get(NAME) ?? new Map<string, Response>();

beforeEach(() => {
  isOffline = false;
  network = vi.fn(async (url: string) => {
    if (isOffline) throw new TypeError("Failed to fetch");
    return new Response(`from the network: ${url}`);
  });
  worker = startWorker(network);
});

describe("the offline copy", () => {
  it("has everything that a first load asks for, and nothing that is missing", () => {
    expect(shell.length).toBeGreaterThan(20);
    expect(new Set(shell).size).toBe(shell.length);
    expect(shell.filter((url) => url !== "/" && !existsSync(dist + url))).toEqual([]);

    const page = parse(builtHtml);
    const firstLoad = [
      ...page.querySelectorAll<HTMLElement>(
        "script[src], link[rel=stylesheet], link[rel=modulepreload], link[as=image]",
      ),
    ].map((element) => element.getAttribute("src") ?? element.getAttribute("href"));
    expect(firstLoad.length).toBeGreaterThan(3);
    expect(shell).toEqual(expect.arrayContaining(firstLoad));
  });

  it("has the parts of the page that load by themselves", () => {
    const parts = ["AfterLoad", "Toasts", "HomeSection", "AboutSection", "ContactSection", "AiSection"];
    for (const part of parts) expect(shell).toContainEqual(expect.stringMatching(new RegExp(`/assets/${part}-`)));
  });

  it("does not ship the list it was made from", () => {
    expect(readdirSync(dist)).not.toContain(".vite");
  });

  it("is stored when the worker installs, without the files that did not come", async () => {
    network.mockImplementation(async (url) => {
      if (url.endsWith("/manifest.json")) throw new TypeError("Failed to fetch");
      return new Response("ok");
    });
    await worker.run("install");
    expect(stored().size).toBe(shell.length - 1);
    expect(worker.warn).toHaveBeenCalledWith(expect.any(String), ["/manifest.json"]);
  });

  it("waits for the visitor before it takes over from an older worker", async () => {
    await worker.run("install");
    expect(worker.self.skipWaiting).not.toHaveBeenCalled();
    await worker.run("message", { data: null });
    await worker.run("message", { data: { type: "OTHER" } });
    expect(worker.self.skipWaiting).not.toHaveBeenCalled();
    await worker.run("message", { data: { type: "SKIP_WAITING" } });
    expect(worker.self.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it("replaces those of older builds, the live page's too, and leaves other caches", async () => {
    for (const name of ["rj-portfolio-v34", "rj-portfolio-0a1b2c3d", "another-app"]) worker.stores.set(name, new Map());
    await worker.run("activate");
    expect([...worker.stores.keys()].sort()).toEqual(["another-app", NAME].sort());
    expect(worker.self.clients.claim).toHaveBeenCalled();
  });

  it("forgets a file after a week", async () => {
    const aged = (age: number) => new Response("", { headers: { "sw-cached-time": String(Date.now() - age) } });
    const files = { "/old.js": aged(8 * DAY), "/new.js": aged(6 * DAY), "/shell.js": new Response("") };
    worker.stores.set(NAME, new Map(Object.entries(files).map(([path, response]) => [SITE + path, response])));
    await worker.run("activate");
    expect([...stored().keys()]).toEqual([`${SITE}/new.js`, `${SITE}/shell.js`]);
  });
});

describe("a page", () => {
  it("comes from the network first, and from the copy when there is none", async () => {
    await worker.visit("/ucl");
    isOffline = true;
    expect(await (await worker.visit("/ucl"))?.text()).toBe(`from the network: ${SITE}/ucl`);
  });

  it("falls back to the home page when it was never visited", async () => {
    await worker.run("install");
    isOffline = true;
    expect(await (await worker.visit("/never"))?.text()).toBe(`from the network: ${SITE}/index.html`);
  });

  it("is stored by its path, so that no mailed token is kept", async () => {
    await worker.visit("/?magic_token=eyJ.secret.sig");
    await worker.get("/?s=abc123", { accept: "text/html" });
    expect([...stored().keys()]).toEqual([`${SITE}/`]);
  });

  it("is not stored when it is an error", async () => {
    network.mockResolvedValue(new Response("Not found", { status: 404 }));
    expect((await worker.visit("/gone"))?.status).toBe(404);
    expect(stored().size).toBe(0);
  });
});

describe("any other file", () => {
  it("comes from the copy, which is renewed behind it", async () => {
    await worker.get("/assets/a.js");
    network.mockResolvedValue(new Response("newer"));
    expect(await (await worker.get("/assets/a.js"))?.text()).toBe(`from the network: ${SITE}/assets/a.js`);
    expect(await (await worker.get("/assets/a.js"))?.text()).toBe("newer");
    expect(Number(stored().get(`${SITE}/assets/a.js`)?.headers.get("sw-cached-time"))).toBeGreaterThan(0);
  });

  it("says so when there is neither a network nor a copy", async () => {
    isOffline = true;
    expect((await worker.get("/assets/a.js"))?.status).toBe(503);
  });
});

describe("what the worker leaves alone", () => {
  it.each([
    ["/api/theme"],
    ["/api/activity/stream"],
    ["/quant"],
    ["/quant/"],
    ["/quant/deployments/123"],
    ["/quant/assets/index-abc12345.js"],
    ["/quant.html"],
    ["https://elsewhere.example/a.js"],
  ])("%s", async (url) => {
    expect(await worker.visit(url)).toBeNull();
    expect(network).not.toHaveBeenCalled();
    expect(worker.stores.size).toBe(0);
  });

  it("whatever is sent", async () => {
    expect(await worker.get("/form", { method: "POST" })).toBeNull();
  });

  it("but not a page whose name only begins like Quant's", async () => {
    expect(await worker.visit("/quantum")).not.toBeNull();
  });
});
