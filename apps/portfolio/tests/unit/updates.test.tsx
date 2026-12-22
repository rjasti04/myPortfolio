/** Ports sw-update.test.js: a newer build is offered whenever there is one, and only then. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startServiceWorker, UpdateBanner } from "@/app/UpdateBanner";
import { reloadPage } from "@/app/reload";
import { lazyPart } from "@/lib/lazy-part";
import { updateOffer } from "@/lib/updates";
import { Deferred } from "@/components/Deferred";

vi.mock("@/app/reload", () => ({ reloadPage: vi.fn() }));

const HALF_AN_HOUR = 30 * 60 * 1000;

class FakeWorker extends EventTarget {
  state = "installing";
  postMessage = vi.fn();
  finish() {
    this.state = "installed";
    act(() => void this.dispatchEvent(new Event("statechange")));
  }
}

class FakeRegistration extends EventTarget {
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  update = vi.fn(async () => {});
  find(worker: FakeWorker) {
    this.installing = worker;
    this.dispatchEvent(new Event("updatefound"));
  }
}

let registration: FakeRegistration;
let container: EventTarget & { controller: object | null; register: ReturnType<typeof vi.fn>; ready: Promise<unknown> };
let stop: (() => void) | undefined;

const banner = () => screen.queryByRole("alert");
const refresh = () => fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

/** Loads the page. `controller` is the worker that already serves it. */
async function open({ waiting = null as FakeWorker | null, controller = {} as object | null } = {}) {
  registration.waiting = waiting;
  container.controller = controller;
  render(<UpdateBanner />);
  stop = startServiceWorker();
  await act(async () => {});
}

beforeEach(() => {
  vi.stubEnv("PROD", true);
  vi.mocked(reloadPage).mockClear();
  registration = new FakeRegistration();
  container = Object.assign(new EventTarget(), {
    controller: {},
    register: vi.fn(async () => registration),
    ready: Promise.resolve(registration),
  });
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: container });
});

afterEach(() => {
  stop?.();
  act(() => updateOffer.set(false));
  Reflect.deleteProperty(navigator, "serviceWorker");
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("a newer build", () => {
  it("is offered when it installs", async () => {
    await open();
    expect(container.register).toHaveBeenCalledWith("/sw.js");
    expect(banner()).toBeNull();
    const worker = new FakeWorker();
    registration.find(worker);
    expect(banner()).toBeNull();
    worker.finish();
    expect(banner()).toHaveTextContent("A new version is available!");
  });

  it("is offered when it was already waiting", async () => {
    await open({ waiting: new FakeWorker() });
    expect(banner()).not.toBeNull();
  });

  it("is not offered to a first visit, which has it already", async () => {
    await open({ controller: null });
    const worker = new FakeWorker();
    registration.find(worker);
    worker.finish();
    expect(banner()).toBeNull();
  });

  it("takes over before the page reloads", async () => {
    const worker = new FakeWorker();
    await open({ waiting: worker });
    refresh();
    expect(worker.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    expect(reloadPage).not.toHaveBeenCalled();
    container.dispatchEvent(new Event("controllerchange"));
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it("can be declined, and is offered again when there is another", async () => {
    await open({ waiting: new FakeWorker() });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss update notice" }));
    expect(banner()).toBeNull();
    const next = new FakeWorker();
    registration.find(next);
    next.finish();
    expect(banner()).not.toBeNull();
  });

  it("is looked for every half hour, but not by a hidden page", async () => {
    vi.useFakeTimers();
    await open();
    const see = (isHidden: boolean) => {
      vi.spyOn(document, "hidden", "get").mockReturnValue(isHidden);
      document.dispatchEvent(new Event("visibilitychange"));
    };
    vi.advanceTimersByTime(HALF_AN_HOUR);
    expect(registration.update).toHaveBeenCalledTimes(1);
    see(true);
    vi.advanceTimersByTime(HALF_AN_HOUR * 1.5);
    expect(registration.update).toHaveBeenCalledTimes(1);
    see(false);
    expect(registration.update).toHaveBeenCalledTimes(2);
    see(true);
    see(false);
    expect(registration.update).toHaveBeenCalledTimes(2);
  });
});

describe("a part whose file does not come", () => {
  const Part = () => <p>Here now</p>;
  const page = (importer: () => Promise<{ default: typeof Part }>) => {
    const Lazy = lazyPart(importer);
    render(
      <Deferred name="part">
        <Lazy />
      </Deferred>,
    );
  };
  const gone = () => Promise.reject(new TypeError("Failed to fetch dynamically imported module"));

  beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));

  it("is from an older build, so a reload is offered", async () => {
    await open();
    await act(async () => page(gone));
    expect(banner()).not.toBeNull();
    refresh();
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it("uses a worker that came after the offer", async () => {
    let arrive = (_found: unknown): void => {};
    container.ready = new Promise((resolve) => (arrive = resolve));
    await open();
    await act(async () => page(gone));
    const worker = new FakeWorker();
    registration.waiting = worker;
    await act(async () => arrive(registration));
    refresh();
    expect(worker.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
  });

  it("is asked for again once there is a network, without blaming a new version", async () => {
    await open();
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const importer = vi.fn(async () => ({ default: Part })).mockImplementationOnce(gone);
    await act(async () => page(importer));
    expect(banner()).toBeNull();
    onLine.mockReturnValue(true);
    await act(async () => void window.dispatchEvent(new Event("online")));
    expect(screen.getByText("Here now")).toBeInTheDocument();
  });
});
