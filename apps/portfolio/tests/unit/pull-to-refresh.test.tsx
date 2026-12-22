/** Ports pull-to-refresh.test.js. A guard that misses reloads the page under a visitor who is scrolling. */
import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PullToRefresh } from "@/app/PullToRefresh";
import { reloadPage } from "@/app/reload";

vi.mock("@/app/reload", () => ({ reloadPage: vi.fn() }));

const finger = (identifier: number, clientY: number) => ({ identifier, clientY });
type Finger = ReturnType<typeof finger>;

function touch(target: Element, type: string, touches: Finger[], changedTouches = touches): Event {
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches, changedTouches });
  target.dispatchEvent(event);
  return event;
}

function pull(target: Element, from: number, to: number): Event {
  touch(target, "touchstart", [finger(1, from)]);
  const move = touch(target, "touchmove", [finger(1, to)]);
  touch(target, "touchend", [], [finger(1, to)]);
  return move;
}

/** The spinner is painted before the page goes. */
const settle = () => act(() => vi.advanceTimersByTimeAsync(100));

function Page() {
  const scroller = useRef<HTMLDivElement>(null);
  return (
    <>
      <p>Text</p>
      <div className="frame">
        <div className="scroller" ref={scroller}>
          <b>Turn</b>
        </div>
        <PullToRefresh scroller={scroller} />
      </div>
      <PullToRefresh />
    </>
  );
}

const find = (selector: string) => document.querySelector(selector) as HTMLElement;
let unmount: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(reloadPage).mockClear();
  document.body.style.overflowY = "";
  document.documentElement.scrollTop = 0;
  ({ unmount } = render(<Page />));
});

describe.each([
  ["the page", "p", ".ptr-indicator--viewport", () => document.documentElement],
  ["a part that scrolls by itself", "b", ".frame > .ptr-indicator", () => find(".scroller")],
])("pulling down %s", (_what, touched, own, scroller) => {
  const target = () => find(touched);
  const indicator = () => find(own);
  const drawn = () => ["--ptr-travel", "--ptr-progress"].map((name) => indicator().style.getPropertyValue(name));

  it("reloads it once past the threshold, after saying so", async () => {
    pull(target(), 100, 200);
    expect(indicator()).toHaveClass("is-refreshing");
    expect(indicator().querySelector("[role=status]")).toHaveTextContent("Refreshing");
    expect(reloadPage).not.toHaveBeenCalled();
    pull(target(), 100, 200);
    await settle();
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it("does nothing short of it", async () => {
    pull(target(), 100, 150);
    await settle();
    expect(reloadPage).not.toHaveBeenCalled();
    expect(drawn()).toEqual(["0px", "0"]);
    expect(indicator()).toHaveClass("is-settling");
  });

  it("moves at half the finger's speed, up to a limit, and holds the scroll meanwhile", () => {
    touch(target(), "touchstart", [finger(1, 0)]);
    expect(touch(target(), "touchmove", [finger(1, 35)]).defaultPrevented).toBe(true);
    expect(drawn()).toEqual(["17.5px", "0.5"]);
    touch(target(), "touchmove", [finger(1, 1000)]);
    expect(drawn()).toEqual(["96px", "1"]);
  });

  it("leaves a drag alone that starts further down, or goes up", async () => {
    scroller().scrollTop = 40;
    expect(pull(target(), 100, 300).defaultPrevented).toBe(false);
    scroller().scrollTop = 0;
    expect(pull(target(), 300, 200).defaultPrevented).toBe(false);
    await settle();
    expect(reloadPage).not.toHaveBeenCalled();
  });

  it("stops for a second finger", async () => {
    touch(target(), "touchstart", [finger(1, 100)]);
    touch(target(), "touchmove", [finger(1, 160)]);
    touch(target(), "touchmove", [finger(1, 200), finger(2, 400)]);
    touch(target(), "touchend", [], [finger(1, 200)]);
    await settle();
    expect(reloadPage).not.toHaveBeenCalled();
    expect(drawn()).toEqual(["0px", "0"]);
  });

  it("follows the finger it started with", async () => {
    touch(target(), "touchstart", [finger(1, 100)]);
    touch(target(), "touchend", [finger(1, 100)], [finger(9, 500)]);
    touch(target(), "touchmove", [finger(1, 200)]);
    touch(target(), "touchend", [], [finger(1, 200)]);
    await settle();
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it("does not hold up scrolling between pulls", () => {
    // A listener that may cancel a move makes every scroll wait for it.
    const place = touched === "p" ? document : scroller();
    const add = vi.spyOn(place, "addEventListener");
    const remove = vi.spyOn(place, "removeEventListener");
    const bound = () =>
      add.mock.calls.filter(([type]) => type === "touchmove").length -
      remove.mock.calls.filter(([type]) => type === "touchmove").length;
    touch(target(), "touchstart", [finger(1, 100)]);
    expect(add).toHaveBeenCalledWith("touchmove", expect.any(Function), { passive: false });
    expect(bound()).toBe(1);
    touch(target(), "touchend", [finger(1, 100)], [finger(9, 500)]);
    expect(bound()).toBe(1);
    touch(target(), "touchend", [], [finger(1, 100)]);
    expect(bound()).toBe(0);
    add.mockRestore();
    remove.mockRestore();
  });

  it("ends with its part of the page", async () => {
    const place = touched === "p" ? document.body : scroller();
    unmount();
    expect(document.querySelector("[data-ptr-scroller]")).toBeNull();
    pull(place, 100, 300);
    await settle();
    expect(reloadPage).not.toHaveBeenCalled();
  });
});

describe("two scrollers on one page", () => {
  it("share no pull", () => {
    touch(find("b"), "touchstart", [finger(1, 0)]);
    touch(find("b"), "touchmove", [finger(1, 40)]);
    expect(find(".ptr-indicator--viewport").style.getPropertyValue("--ptr-travel")).toBe("");
    expect(find(".frame > .ptr-indicator").style.getPropertyValue("--ptr-travel")).toBe("20px");
  });

  it("leave the page still while something open has locked it", async () => {
    document.body.style.overflowY = "hidden";
    expect(pull(find("p"), 100, 300).defaultPrevented).toBe(false);
    await settle();
    expect(reloadPage).not.toHaveBeenCalled();
  });
});
