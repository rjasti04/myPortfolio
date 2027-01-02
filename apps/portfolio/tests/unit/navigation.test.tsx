import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { goToHash, setMedia } from "./browser";

/** The router keeps its state in the module, so each test loads its own copy of the shell. */
async function openPage(hash = "") {
  vi.resetModules();
  document.head.innerHTML = `
    <link rel="canonical" href="https://rjasti.com/">
    <meta property="og:url" content="https://rjasti.com/">`;
  window.history.replaceState(null, "", `/${hash}`);
  const [{ startRouter }, { Header }, { BottomNav }, { Section }, { RouteAnnouncer }, { default: AfterLoad }, overlay] =
    await Promise.all([
      import("@/app/route"),
      import("@/app/Header"),
      import("@/app/BottomNav"),
      import("@/components/Section"),
      import("@/app/RouteAnnouncer"),
      import("@/app/AfterLoad"),
      import("@/app/KeyboardOverlay"),
    ]);
  startRouter();
  await act(async () => {
    render(
      <>
        <RouteAnnouncer />
        <Header />
        <BottomNav />
        <main>
          <Section id="home">Home view</Section>
          <Section id="apps">Apps view</Section>
          <Section id="ai">AI view</Section>
          <Section id="contact">
            <input aria-label="Name" />
          </Section>
        </main>
        <overlay.default />
        <AfterLoad />
      </>,
    );
  });
  return userEvent.setup();
}

const section = (id: string) => document.getElementById(id) as HTMLElement;
/** The stylesheet shows one of the two, which these tests do without. */
const inHeader = () => screen.getByRole("navigation", { name: "Primary" });
const inBar = () => screen.getByRole("navigation", { name: "Sections" });
const link = (name: string, nav = inHeader()) => within(nav).getByRole("link", { name });
const canonical = () => document.querySelector("link[rel=canonical]")?.getAttribute("href");
const ogUrl = () => document.querySelector("meta[property='og:url']")?.getAttribute("content");

describe("opening the page", () => {
  it.each([
    ["", "home", "Rajeev Jasti | Principal Data Engineer", "https://rjasti.com/"],
    ["#apps", "apps", "Apps | Rajeev Jasti", "https://rjasti.com/#apps"],
    ["#apps/dev-tools", "apps", "Apps | Rajeev Jasti", "https://rjasti.com/#apps"],
    ["#ai", "ai", "Ask my AI | Rajeev Jasti", "https://rjasti.com/#ai"],
    ["#nowhere", "home", "Rajeev Jasti | Principal Data Engineer", "https://rjasti.com/"],
  ])("shows what %j names, and describes it", async (hash, id, title, url) => {
    await openPage(hash);
    expect(section(id)).toHaveClass("active");
    expect(document.querySelectorAll("section.active")).toHaveLength(1);
    expect(document.title).toBe(title);
    expect([canonical(), ogUrl()]).toEqual([url, url]);
  });

  it("neither animates, announces nor focuses the section a visitor lands on", async () => {
    await openPage("#apps");
    expect(section("apps")).toHaveAttribute("class", "active is-boot-target");
    expect(document.body).toHaveFocus();
    expect(document.getElementById("route-announcer")).toBeEmptyDOMElement();
  });
});

describe("navigating", () => {
  it("shows, names and focuses the section, from the top, and adds one history entry", async () => {
    const user = await openPage();
    const entries = window.history.length;
    await user.click(link("Apps"));

    expect(section("apps")).toHaveAttribute("class", "active");
    expect(section("home")).not.toHaveAttribute("class");
    expect(link("Apps")).toHaveAttribute("aria-current", "page");
    expect(link("Home")).not.toHaveAttribute("aria-current");
    expect(section("apps")).toHaveFocus();
    expect(document.getElementById("route-announcer")).toHaveTextContent("Apps");
    expect(document.title).toBe("Apps | Rajeev Jasti");
    expect(canonical()).toBe("https://rjasti.com/#apps");
    expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: "instant" });
    expect(window.location.hash).toBe("#apps");
    expect(window.history.length).toBe(entries + 1);
  });

  it("follows the back button and a typed address", async () => {
    await openPage();
    goToHash("#contact");
    expect(section("contact")).toHaveClass("active");
    goToHash("#home");
    expect(section("home")).toHaveClass("active");
  });

  it("goes back to Home when the address has no fragment", async () => {
    await openPage("#apps");
    goToHash("");
    expect(section("home")).toHaveClass("active");
  });

  it("keeps the view for the skip link, and moves focus into it", async () => {
    await openPage("#apps");
    goToHash("#main-content");
    expect(section("apps")).toHaveClass("active");
    expect(section("apps")).toHaveFocus();
  });
});

describe("the slide between sections", () => {
  function fakeTransitions() {
    let update: (() => void) | undefined;
    let finish: () => void = () => {};
    Object.assign(document, {
      startViewTransition: vi.fn((callback: () => void) => {
        update = callback;
        return { ready: Promise.resolve(), finished: new Promise<void>((resolve) => (finish = resolve)) };
      }),
    });
    return { update: () => act(() => update?.()), finish: () => act(async () => finish()) };
  }
  const clearFake = () => Reflect.deleteProperty(document, "startViewTransition");

  it("names both views, gives the direction, and cleans up after itself", async () => {
    const user = await openPage("#apps");
    const slide = fakeTransitions();
    await user.click(link("Home"));
    expect(document.documentElement).toHaveAttribute("data-route-direction", "back");
    expect(section("apps").style.viewTransitionName).toBe("route-out");
    expect(section("apps")).toHaveClass("active");

    slide.update();
    expect(section("home")).toHaveAttribute("class", "active is-route-swap");
    expect(section("home").style.viewTransitionName).toBe("route-in");
    expect(section("home")).toHaveFocus();

    await slide.finish();
    expect(section("home").style.viewTransitionName).toBe("");
    expect(document.documentElement).not.toHaveAttribute("data-route-direction");
    clearFake();
  });

  it("does not run for a visitor who prefers less motion", async () => {
    const user = await openPage();
    fakeTransitions();
    setMedia("reducedMotion", true);
    await user.click(link("Apps"));
    expect(document.startViewTransition).not.toHaveBeenCalled();
    expect(section("apps")).toHaveClass("active");
    clearFake();
  });
});

describe("keyboard shortcuts", () => {
  it("goes to a section by its number, which the navigation shows", async () => {
    setMedia("hover", true);
    const user = await openPage();
    expect(link("Apps").querySelector("kbd")).toHaveTextContent("5");
    await user.keyboard("5");
    expect(section("apps")).toHaveClass("active");
  });

  it("leaves numbers alone in a field, with a modifier and over a dialog", async () => {
    const user = await openPage("#contact");
    await user.type(screen.getByRole("textbox", { name: "Name" }), "1");
    expect(section("contact")).toHaveClass("active");
    act(() => (document.activeElement as HTMLElement).blur());
    await user.keyboard("{Control>}1{/Control}");
    expect(section("contact")).toHaveClass("active");
    await user.keyboard("?1");
    expect(section("contact")).toHaveClass("active");
  });

  it("opens the list with ?, holds focus and the page behind it, and gives focus back", async () => {
    const user = await openPage();
    link("Apps").focus();
    await user.keyboard("?");
    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(dialog).toHaveClass("active");
    expect(screen.getByRole("button", { name: "Close shortcuts" })).toHaveFocus();
    expect(document.querySelector("header")).toHaveAttribute("inert");
    expect(document.body).toHaveClass("modal-scroll-locked");

    await user.tab({ shift: true });
    expect(within(dialog).getByRole("switch")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Close shortcuts" })).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(dialog).not.toHaveClass("active");
    expect(document.querySelector("[inert]")).toBeNull();
    expect(document.body).not.toHaveClass("modal-scroll-locked");
    expect(link("Apps")).toHaveFocus();
  });

  it("closes on a click that starts and ends on the backdrop, not on a drag out of the panel", async () => {
    const user = await openPage();
    await user.keyboard("?");
    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    fireEvent.pointerDown(within(dialog).getByText("Close dialog or menu"));
    fireEvent.click(dialog);
    expect(dialog).toHaveClass("active");
    fireEvent.pointerDown(dialog);
    fireEvent.click(dialog);
    expect(dialog).not.toHaveClass("active");
  });

  it("can be turned off, and remembers it", async () => {
    const user = await openPage();
    await user.keyboard("?");
    await user.click(screen.getByRole("switch"));
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    expect(document.body).toHaveClass("shortcut-keys-off");
    expect(localStorage.getItem("rj-shortcut-keys")).toBe("off");
    await user.keyboard("?");
    expect(document.getElementById("keyboard-overlay")).not.toHaveClass("active");
    await user.keyboard("5?");
    expect(section("home")).toHaveClass("active");
    expect(document.getElementById("keyboard-overlay")).not.toHaveClass("active");
  });
});

describe("the menu on a narrow screen", () => {
  const menuButton = () => screen.getByRole("button", { name: "Menu" });

  it("opens with focus inside, dims the page, and closes on Escape", async () => {
    setMedia("compact", true);
    const user = await openPage();
    await user.click(menuButton());
    expect(menuButton()).toHaveAttribute("aria-expanded", "true");
    expect(inHeader()).toHaveClass("show-menu");
    expect(screen.getByRole("button", { name: "Close navigation menu" })).toHaveFocus();
    expect(document.body).toHaveClass("nav-open", "modal-scroll-locked");

    await user.keyboard("{Escape}");
    expect(menuButton()).toHaveAttribute("aria-expanded", "false");
    expect(menuButton()).toHaveFocus();
    expect(document.body).not.toHaveClass("nav-open");
    expect(document.body).not.toHaveClass("modal-scroll-locked");
  });

  it("stays open under the shortcuts list, which gives focus back to it", async () => {
    const user = await openPage();
    await user.click(menuButton());
    await user.keyboard("?");
    await user.keyboard("{Escape}");
    expect(document.getElementById("keyboard-overlay")).not.toHaveClass("active");
    expect(menuButton()).toHaveAttribute("aria-expanded", "true");
    expect(inHeader()).toContainElement(document.activeElement as HTMLElement);
  });

  it("closes on a click outside, on a link, and when the screen widens or is turned upright", async () => {
    setMedia("compact", true);
    const user = await openPage();
    const nav = inHeader();
    await user.click(menuButton());
    await user.click(screen.getByText("Home view"));
    expect(nav).not.toHaveClass("show-menu");

    await user.click(menuButton());
    await user.click(link("Apps"));
    expect(nav).not.toHaveClass("show-menu");
    expect(section("apps")).toHaveFocus();

    await user.click(menuButton());
    setMedia("compact", false);
    expect(nav).not.toHaveClass("show-menu");

    setMedia("compact", true);
    await user.click(menuButton());
    setMedia("bottomNav", true);
    expect(nav).not.toHaveClass("show-menu");
    expect(document.body).not.toHaveClass("nav-open");
    expect(document.body).not.toHaveClass("modal-scroll-locked");
  });
});

describe("the bar on an upright phone or tablet", () => {
  const more = () => screen.getByRole("button", { name: "More sections" });
  const panel = () => document.getElementById("bottom-nav-more-menu") as HTMLElement;
  const links = (nav: HTMLElement) => within(nav).getAllByRole("link");

  it("has four sections as icons, each with its name, and the header's others behind More", async () => {
    setMedia("hover", true);
    const user = await openPage();
    expect(links(inBar()).map((item) => item.title)).toEqual(["Home", "About", "Experience", "Apps"]);
    for (const item of links(inBar())) expect([item.textContent, item.ariaLabel]).toEqual(["", item.title]);

    await user.click(more());
    expect(links(panel()).map((item) => item.textContent)).toEqual(["Hobbies", "Activity", "AI", "Contact"]);
    const addresses = (nav: HTMLElement) => links(nav).map((item) => item.getAttribute("href"));
    expect(addresses(inBar()).sort()).toEqual(addresses(inHeader()).sort());
    // The numbers belong to a keyboard.
    expect(inHeader().querySelectorAll("kbd")).toHaveLength(8);
    expect(inBar().querySelector("kbd")).toBeNull();
  });

  it("leads to a section, and marks it in both navigations", async () => {
    const user = await openPage();
    await user.click(link("Apps", inBar()));
    expect(section("apps")).toHaveClass("active");
    for (const nav of [inBar(), inHeader()]) {
      expect(nav.querySelectorAll(".active")).toHaveLength(1);
      expect(link("Apps", nav)).toHaveClass("active");
      expect(link("Apps", nav)).toHaveAttribute("aria-current", "page");
      expect(link("Home", nav)).not.toHaveAttribute("aria-current");
    }
  });

  it("opens More with focus inside, dims the page, and closes it on Escape", async () => {
    const user = await openPage();
    await user.click(more());
    expect(more()).toHaveAttribute("aria-expanded", "true");
    expect(document.body).toHaveClass("dropdown-open");
    await waitFor(() => expect(link("Hobbies", inBar())).toHaveFocus());
    await user.tab({ shift: true });
    expect(link("Contact", inBar())).toHaveFocus();
    await user.tab();
    expect(link("Hobbies", inBar())).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(more()).toHaveAttribute("aria-expanded", "false");
    expect(more()).toHaveFocus();
    expect(panel()).toHaveAttribute("aria-hidden", "true");
    expect(document.body).not.toHaveClass("dropdown-open");
  });

  it("closes More on a second tap, outside it, on a section, and when the phone is turned", async () => {
    setMedia("bottomNav", true);
    const user = await openPage();
    for (const close of [
      () => user.click(more()),
      () => user.click(screen.getByText("Home view")),
      async () => setMedia("bottomNav", false),
      () => user.click(link("Contact", panel())),
      () => user.click(link("Contact", panel())),
    ]) {
      await user.click(more());
      expect(more()).toHaveAttribute("aria-expanded", "true");
      await close();
      expect(more()).toHaveAttribute("aria-expanded", "false");
      expect(document.body).not.toHaveClass("dropdown-open");
    }
    expect(section("contact")).toHaveClass("active");
    expect(panel().querySelector(".active")).toHaveTextContent("Contact");
  });
});

describe("a swipe", () => {
  const swipe = (target: Element, fromX: number, toX: number, y = 0) => {
    fireEvent.touchStart(target, { touches: [{ pageX: fromX, pageY: 0 }] });
    fireEvent.touchEnd(target, { changedTouches: [{ pageX: toX, pageY: y }] });
  };

  it("moves one section along on a phone", async () => {
    setMedia("phone", true);
    await openPage("#ai");
    swipe(section("ai"), 200, 100);
    expect(section("contact")).toHaveClass("active");
    swipe(section("contact"), 200, 100);
    expect(section("contact")).toHaveClass("active");
    swipe(section("contact"), 100, 200);
    expect(section("ai")).toHaveClass("active");
  });

  it("ignores short drags, scrolls, drags on a control, and other devices", async () => {
    setMedia("phone", true);
    await openPage("#contact");
    swipe(section("contact"), 100, 160);
    swipe(section("contact"), 100, 200, 150);
    swipe(screen.getByRole("textbox", { name: "Name" }), 100, 200);
    expect(section("contact")).toHaveClass("active");
    setMedia("phone", false);
    swipe(section("contact"), 100, 200);
    expect(section("contact")).toHaveClass("active");
  });
});

describe("what floats over the page", () => {
  it("shows the navigation tip once, on a narrow screen", async () => {
    setMedia("compact", true);
    const user = await openPage();
    await user.click(screen.getByRole("button", { name: "Dismiss navigation tip" }));
    expect(screen.queryByLabelText("Navigation tip")).toBeNull();
    expect(localStorage.getItem("rj-mobile-hint-seen")).toBe("1");
  });

  it("says when the visitor is offline", async () => {
    await openPage();
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    act(() => window.dispatchEvent(new Event("offline")));
    const banner = screen.getByRole("alert");
    expect(banner).toHaveClass("is-visible");
    expect(banner).toHaveTextContent("You are offline");
    online.mockReturnValue(true);
    act(() => window.dispatchEvent(new Event("online")));
    expect(banner).not.toHaveClass("is-visible");
    fireEvent.transitionEnd(banner);
    expect(banner).toBeEmptyDOMElement();
    online.mockRestore();
  });

  it("offers a way back up a long section", async () => {
    const user = await openPage();
    const button = screen.getByRole("button", { name: "Scroll to top" });
    const scrollTo = (y: number) => {
      Object.assign(window, { scrollY: y });
      fireEvent.scroll(window);
    };
    scrollTo(501);
    expect(button).toHaveClass("visible");
    scrollTo(300);
    expect(button).toHaveClass("visible");
    scrollTo(299);
    expect(button).not.toHaveClass("visible");
    await user.click(button);
    expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: "smooth" });
    scrollTo(0);
  });
});
