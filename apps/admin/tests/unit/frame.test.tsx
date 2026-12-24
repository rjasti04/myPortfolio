/**
 * The frame as it stands after step A's item 2: the stand-in API, the gate's states, and the
 * tabs that are still to come. Item 4 adds session, tabs, addresses and window cases.
 */
import { describe, expect, it } from "vitest";
import { superuser } from "../stand-in";
import { address, heading, open, screen, status } from "./page";

describe("the frame", () => {
  it("asks for nothing when signed out, and says where to sign in", async () => {
    const { sent } = await open("/", {}, { isLoggedIn: false });
    await heading("Sign in required");
    expect(sent).toEqual([]);
    expect(screen.getByRole("link", { name: "Go to the portfolio" })).toHaveAttribute("href", "/");
  });

  it("opens the admin's first tab, with every tab listed", async () => {
    await open("/");
    await heading("Overview");
    const tabs = screen.getByRole("navigation", { name: "Admin sections" });
    expect([...tabs.querySelectorAll("a")].map((link) => link.textContent)).toEqual([
      "Overview",
      "Visitors",
      "Users",
      "Inbox",
      "Theme",
      "Logs",
    ]);
    expect(screen.getByRole("group", { name: "Reporting window" })).toBeInTheDocument();
  });

  it("leads a tab still to come to the same tab on the live page", async () => {
    await open("/#users");
    await heading("Users");
    expect(address()).toBe("/admin/users");
    expect(screen.getByRole("link", { name: "Open Users on the current page" })).toHaveAttribute(
      "href",
      "/admin.html#users",
    );
    expect(screen.queryByRole("group", { name: "Reporting window" })).toBeNull();
  });

  it('tells a superuser whose access is elsewhere "nothing here", with links to it', async () => {
    const { sent } = await open("/", {}, { account: superuser(["hunter", "quant"]) });
    await heading("Nothing on this page for your account");
    expect(screen.getByRole("link", { name: "Open Hunter" })).toHaveAttribute("href", "/hunter.html");
    expect(screen.getByRole("link", { name: "Open Quant" })).toHaveAttribute("href", "/quant/");
    expect(sent.map(({ route }) => route)).toEqual(["GET /auth/me"]);
  });

  it("says when access could not be checked", async () => {
    await open("/", { "GET /auth/me": status(503) });
    await heading("Couldn't check access");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});
