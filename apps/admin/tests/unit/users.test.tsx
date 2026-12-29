/**
 * Users (R16), ported from `frontend/tests/admin-users.test.js` and the sheet's part of
 * `admin-layout.test.js`: every account with one column per permission, the filters through
 * the API, the panel with five switches, the whole set sent, the configured admin and blocked
 * accounts held with their reason, a 409 and a failure, the sheet at 1024 px and below, and
 * nothing of one session painted in the next.
 */
import { within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Permission } from "@/domain/permissions";
import type { AdminUser } from "@/domain/users";
import { account, accounts as fiveAccounts, permissionsSaved, usersPage } from "../answers";
import { tokenFor, user as admin } from "../stand-in";
import { act, fromAnotherTab, heading, later, open, type Sent, screen, settle, status, waitFor } from "./page";
import { onPhone } from "./setup";

const LIST = "GET /admin/users";
const ORDER = ["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"];
const ID = {
  admin: "44444444-4444-4444-8444-444444444440",
  user: "44444444-4444-4444-8444-444444444441",
  unverified: "44444444-4444-4444-8444-444444444442",
  deleted: "44444444-4444-4444-8444-444444444443",
  su: "44444444-4444-4444-8444-444444444444",
};
const put = (id: string) => `PUT /admin/users/${id}/permissions`;

/** A stand-in server that keeps what is saved, as the old test's `serve` does. */
function server(rows: AdminUser[] = fiveAccounts()) {
  const answers: Record<string, unknown> = { [LIST]: () => usersPage(rows) };
  for (const row of rows) {
    answers[put(row.id)] = ({ json }: Sent) => {
      const { permissions } = json as { permissions: Permission[] };
      const saved = permissionsSaved(row, permissions);
      Object.assign(row, {
        permissions,
        role: saved.role,
        superuser_granted_at: saved.superuser_granted_at && (row.superuser_granted_at || "2026-09-27T00:00:00Z"),
      });
      return { ...saved, superuser_granted_at: row.superuser_granted_at };
    };
  }
  return { rows, answers };
}

async function users(answers: Record<string, unknown> = server().answers) {
  const view = await open("/users", answers);
  await heading("Users");
  await screen.findByRole("table");
  return view;
}

const opener = (id: string) => {
  const button = document.querySelector<HTMLButtonElement>(`button[data-user-id="${id}"]`);
  if (!button) throw new Error(`No account button for ${id}`);
  return button;
};
const panel = () => screen.getByRole("dialog");
const switches = () => within(panel()).getAllByRole("switch");
const sw = (label: string) => within(panel()).getByRole("switch", { name: label });
const isOn = (element: HTMLElement) => element.getAttribute("aria-checked") === "true";
const onNames = () =>
  switches()
    .filter(isOn)
    .map((element) => element.getAttribute("name"));
const saveButton = () =>
  within(panel()).getByRole("button", { name: /^(Save access|Make superuser|Revoke superuser)$/ });
const isSaveOff = () => saveButton().getAttribute("aria-disabled") === "true";
const question = () => screen.findByRole("alertdialog");
const notice = () => screen.getByRole("status", { name: "Latest change" });
const row = (id: string) => opener(id).closest("tr") as HTMLTableRowElement;
const cell = (id: string, column: string) => {
  const headers = [...document.querySelectorAll("thead th")].map((th) => th.textContent);
  return row(id).children[headers.indexOf(column)] as HTMLElement;
};
/** What the five permission columns say of an account to a screen reader, in order. */
const access = (id: string) =>
  ["Analytics", "Errors", "IPs", "Hunter", "Quant"].map(
    (column) => cell(id, column).querySelector(".sr-only")?.textContent,
  );
/** The permissions whose mark an account's row shows. */
const held = (id: string) =>
  [...row(id).querySelectorAll<HTMLElement>("[data-permission]")].map((mark) => mark.dataset.permission);

describe("Users", () => {
  it("lists accounts with one column per permission, each named in full and answered in words", async () => {
    const { to } = await users();
    expect(to(LIST)[0]?.query.toString()).toBe("offset=0&limit=50");
    expect([...document.querySelectorAll("thead th")].map((th) => th.textContent)).toEqual([
      "Account",
      "Role",
      "Analytics",
      "Errors",
      "IPs",
      "Hunter",
      "Quant",
      "Status",
      "2FA",
      "Last sign-in",
    ]);
    // The heads are short; the permission's own label is on each, and on every cell below it.
    const named = [...document.querySelectorAll("thead th[title]")].map((th) => th.getAttribute("title"));
    expect(named).toEqual([
      "Owner analytics",
      "Client error report",
      "Visitor IP activity",
      "Hunter",
      "Quant (research)",
    ]);
    expect(access(ID.admin)).toEqual(["Yes", "Yes", "Yes", "Yes", "Yes"]);
    expect(access(ID.user)).toEqual(["No", "No", "No", "No", "No"]);
    expect(access(ID.su)).toEqual(["No", "No", "Yes", "Yes", "No"]);
    expect(held(ID.su)).toEqual(["visitor_ips", "hunter"]);
    expect(cell(ID.su, "IPs").querySelector("[title]")).toHaveAttribute("title", "Visitor IP activity");
    expect(cell(ID.deleted, "Status")).toHaveTextContent(/Deleted/);
    expect(cell(ID.unverified, "Account")).toHaveTextContent("No display name");
    expect(cell(ID.admin, "2FA")).toHaveTextContent("On");
    expect(screen.getByRole("heading", { level: 2, name: /^Registered users/ })).toHaveTextContent("5 accounts");
  });

  it("filters by access, role and status and searches through the API", async () => {
    const { to, user } = await users();
    await user.selectOptions(screen.getByRole("combobox", { name: "Access" }), "hunter");
    await user.selectOptions(screen.getByRole("combobox", { name: "Role" }), "superuser");
    await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "locked");
    await user.type(screen.getByRole("searchbox", { name: "Search email or username" }), "dele");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(to(LIST).at(-1)?.query.get("search")).toBe("dele"));
    const params = to(LIST).at(-1)?.query;
    expect(params?.get("permission")).toBe("hunter");
    expect(params?.get("role")).toBe("superuser");
    expect(params?.get("status")).toBe("locked");
    expect(params?.get("offset")).toBe("0");
    expect(await screen.findByRole("heading", { level: 2, name: /^Registered users/ })).toHaveTextContent(
      "5 accounts match",
    );
  });

  it("says so when no account matches", async () => {
    const { routes, user } = await users();
    routes[LIST] = usersPage([]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Role" }), "admin");
    expect(await screen.findByText("No account matches these filters.")).toBeVisible();
  });

  it("pages 50 at a time", async () => {
    const many = Array.from({ length: 60 }, (_, index) =>
      account({ id: `u-${index}`, email: `u${index}@example.com`, username: `u${index}` }),
    );
    const { to, user } = await users({
      [LIST]: ({ query }: Sent) => {
        const offset = Number(query.get("offset"));
        return usersPage(many.slice(offset, offset + 50), { total: 60, offset });
      },
    });
    const pager = screen.getByRole("navigation", { name: "accounts pages" });
    expect(pager).toHaveTextContent("1–50 of 60");
    await user.click(within(pager).getByRole("button", { name: /Next/ }));
    await waitFor(() => expect(to(LIST).at(-1)?.query.get("offset")).toBe("50"));
    await waitFor(() => expect(screen.getByRole("navigation", { name: "accounts pages" })).toHaveTextContent("51–60"));
  });

  it("opens the panel from the account button beside the table, and Escape returns focus to it", async () => {
    const { user } = await users();
    const button = opener(ID.su);
    expect(button).toHaveAttribute("aria-controls", "admin-user-panel");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(button);
    expect(opener(ID.su)).toHaveAttribute("aria-expanded", "true");
    expect(panel()).toHaveAccessibleName("su");
    expect(panel()).toHaveAttribute("id", "admin-user-panel");
    expect(panel().tagName).toBe("SECTION");
    expect(panel()).not.toHaveAttribute("aria-modal");
    expect(panel()).toContainElement(document.activeElement as HTMLElement);
    const terms = [...panel().querySelectorAll("dt")].map((dt) => dt.textContent);
    expect(terms).toEqual(["Role", "Status", "Superuser since", "2FA", "Signed-in devices", "Joined", "Last sign-in"]);
    expect(within(panel()).getByRole("group", { name: "Access" })).toBeInTheDocument();
    expect(switches().map((element) => element.getAttribute("name"))).toEqual(ORDER);
    for (const element of switches()) {
      expect(element).toHaveAccessibleName();
      expect((element.getAttribute("aria-describedby") ?? "").length).toBeGreaterThan(0);
      expect(element).toHaveAccessibleDescription(/.{10,}/);
    }
    expect(panel()).toHaveTextContent(/full IP address/);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener(ID.su));
    expect(opener(ID.su)).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps the table usable beside the panel: another account opens in its place", async () => {
    const { user } = await users();
    await user.click(opener(ID.su));
    await user.click(opener(ID.user));
    expect(panel()).toHaveAccessibleName("delegate");
    expect(opener(ID.su)).toHaveAttribute("aria-expanded", "false");
    // Pressing the open account again closes it.
    await user.click(opener(ID.user));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is a modal full-screen sheet at 1024 px and below, and Close returns focus", async () => {
    onPhone();
    const showModal = vi.spyOn(HTMLDialogElement.prototype, "showModal");
    const { user } = await users();
    await user.click(opener(ID.user));
    const sheet = panel();
    expect(sheet.tagName).toBe("DIALOG");
    // The browser's own modal: the page behind is inert, and app.css holds its scroll.
    expect(showModal).toHaveBeenCalledTimes(1);
    expect((sheet as HTMLDialogElement).open).toBe(true);
    expect(sheet).toHaveAccessibleName("delegate");
    expect(within(sheet).getAllByRole("switch")).toHaveLength(5);
    expect(sheet.querySelector("#admin-user-panel")).not.toBeNull();
    expect(sheet).toContainElement(document.activeElement as HTMLElement);

    await user.click(within(sheet).getByRole("button", { name: "Close account panel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener(ID.user));
  });

  it("shows the admin fixed, a blocked account disabled with the reason, and others editable", async () => {
    const { user } = await users();

    await user.click(opener(ID.admin));
    expect(switches().every((element) => isOn(element) && element.hasAttribute("disabled"))).toBe(true);
    expect(panel()).toHaveTextContent(/Set by ADMIN_EMAIL/);
    expect(within(panel()).getByRole("group", { name: "Access" })).toHaveAccessibleDescription("Set by ADMIN_EMAIL");
    expect(within(panel()).queryByRole("button", { name: /Save|superuser/ })).toBeNull();

    await user.click(opener(ID.unverified));
    expect(switches().every((element) => !isOn(element) && element.hasAttribute("disabled"))).toBe(true);
    expect(panel()).toHaveTextContent(/must be verified/);
    expect(within(panel()).queryByRole("button", { name: /Save|superuser/ })).toBeNull();

    await user.click(opener(ID.deleted));
    expect(panel()).toHaveTextContent(/Deleted accounts can't be granted access/);
    expect(switches().every((element) => element.hasAttribute("disabled"))).toBe(true);

    await user.click(opener(ID.user));
    expect(switches().every((element) => !isOn(element) && !element.hasAttribute("disabled"))).toBe(true);
    expect(saveButton()).toHaveTextContent("Save access");
    expect(isSaveOff()).toBe(true);
    await user.click(sw("Hunter"));
    expect(isSaveOff()).toBe(false);
    expect(saveButton()).toHaveTextContent("Make superuser");
    await user.click(sw("Hunter"));
    expect(isSaveOff()).toBe(true);
  });

  it('labels Save by what it does: revoke is destructive, a change is "Save access"', async () => {
    const { user } = await users();
    await user.click(opener(ID.su));
    expect(onNames()).toEqual(["visitor_ips", "hunter"]);
    await user.click(sw("Quant (research)"));
    expect(saveButton()).toHaveTextContent("Save access");
    expect(saveButton()).toHaveClass("bg-accent");
    await user.click(sw("Quant (research)"));
    await user.click(sw("Visitor IP activity"));
    await user.click(sw("Hunter"));
    expect(saveButton()).toHaveTextContent("Revoke superuser");
    expect(saveButton()).toHaveClass("bg-bad");
  });

  it("asks first, then sends the whole set in canonical order, and shows it saved", async () => {
    const { to, user } = await users();
    await user.click(opener(ID.user));
    await user.click(sw("Hunter"));
    await user.click(sw("Visitor IP activity"));
    await user.click(saveButton());

    const asked = await question();
    expect(to(put(ID.user))).toHaveLength(0);
    expect(asked).toHaveAccessibleName("Make delegate (delegate@example.com) a superuser?");
    expect(asked).toHaveTextContent(/Adds: Visitor IP activity, Hunter\./);
    expect(asked).toHaveTextContent(/full IP address of every anonymous visitor/);
    const before = to(LIST).length;
    await user.click(within(asked).getByRole("button", { name: "Make superuser" }));

    await waitFor(() => expect(to(put(ID.user))).toHaveLength(1));
    expect(to(put(ID.user))[0]?.json).toEqual({ permissions: ["visitor_ips", "hunter"] });
    await waitFor(() => expect(notice()).toHaveTextContent("delegate@example.com is now a superuser."));
    await waitFor(() => expect(to(LIST).length).toBe(before + 1));
    await waitFor(() => expect(held(ID.user)).toEqual(["visitor_ips", "hunter"]));
    expect(row(ID.user)).toHaveTextContent(/Superuser/);
    expect(onNames()).toEqual(["visitor_ips", "hunter"]);
    expect(saveButton()).toHaveTextContent("Save access");
    expect(isSaveOff()).toBe(true);
    expect(document.activeElement).toBe(saveButton());
  });

  it("confirms a removal and a revoke by name, and revokes with an empty set", async () => {
    const { to, user } = await users();
    await user.click(opener(ID.su));
    await user.click(sw("Visitor IP activity"));
    await user.click(sw("Hunter"));
    await user.click(saveButton());
    const asked = await question();
    expect(asked).toHaveTextContent(/Removes: Visitor IP activity, Hunter\./);
    await user.click(within(asked).getByRole("button", { name: "Revoke superuser" }));
    await waitFor(() => expect(to(put(ID.su))[0]?.json).toEqual({ permissions: [] }));
    await waitFor(() => expect(notice()).toHaveTextContent("Superuser access revoked for su@example.com."));
  });

  it("offers a blocked superuser only a full revoke, never a partial one the server would refuse", async () => {
    const paused = account({
      id: "su-2",
      email: "paused@example.com",
      username: "paused",
      role: "superuser",
      status: "inactive",
      is_active: false,
      superuser_granted_at: "2026-09-02T00:00:00Z",
      permissions: ["visitor_ips", "hunter"],
    });
    const { to, user } = await users(server([...fiveAccounts(), paused]).answers);
    await user.click(opener("su-2"));
    expect(panel()).toHaveTextContent(
      /Inactive accounts can't be granted access\. Their access can only be revoked in full\./,
    );
    expect(switches().every((element) => element.hasAttribute("disabled"))).toBe(true);
    expect(onNames()).toEqual(["visitor_ips", "hunter"]);
    expect(saveButton()).toHaveTextContent("Revoke superuser");
    expect(isSaveOff()).toBe(false);

    await user.click(saveButton());
    const asked = await question();
    expect(asked).toHaveTextContent(/Removes: Visitor IP activity, Hunter\./);
    await user.click(within(asked).getByRole("button", { name: "Revoke superuser" }));
    await waitFor(() => expect(to(put("su-2"))).toHaveLength(1));
    expect(to(put("su-2"))[0]?.json).toEqual({ permissions: [] });
    await waitFor(() => expect(notice()).toHaveTextContent("Superuser access revoked for paused@example.com."));
  });

  it("sends nothing when the question is cancelled, and keeps the edit", async () => {
    const { to, user } = await users();
    await user.click(opener(ID.user));
    await user.click(sw("Quant (research)"));
    await user.click(saveButton());
    await user.click(within(await question()).getByRole("button", { name: "Cancel" }));
    expect(to(put(ID.user))).toHaveLength(0);
    expect(isOn(sw("Quant (research)"))).toBe(true);
  });

  it("shows the server's reason for a 409 and keeps the edits", async () => {
    const { answers } = server();
    answers[put(ID.user)] = status(409, "Inactive accounts cannot be granted superuser access.");
    const { user } = await users(answers);
    await user.click(opener(ID.user));
    await user.click(sw("Owner analytics"));
    await user.click(saveButton());
    await user.click(within(await question()).getByRole("button", { name: "Make superuser" }));
    await waitFor(() => expect(notice()).toHaveTextContent("Inactive accounts cannot be granted superuser access."));
    expect(isOn(sw("Owner analytics"))).toBe(true);
    expect(isSaveOff()).toBe(false);
    expect(document.activeElement).toBe(saveButton());
    expect(screen.getByRole("heading", { level: 1, name: "Users" })).toBeVisible();
  });

  it("says the old page's sentence when a save fails without a reason, or never arrives", async () => {
    const { answers } = server();
    answers[put(ID.user)] = status(500);
    const { routes, user } = await users(answers);
    await user.click(opener(ID.user));
    await user.click(sw("Hunter"));
    await user.click(saveButton());
    await user.click(within(await question()).getByRole("button", { name: "Make superuser" }));
    await waitFor(() => expect(notice()).toHaveTextContent("Could not update access. Try again."));

    routes[put(ID.user)] = () => {
      throw new TypeError("Failed to fetch");
    };
    await user.click(within(notice()).getByRole("button", { name: "Dismiss" }));
    await user.click(saveButton());
    await user.click(within(await question()).getByRole("button", { name: "Make superuser" }));
    await waitFor(() => expect(notice()).toHaveTextContent("Could not update access. Try again."));
    expect(isOn(sw("Hunter"))).toBe(true);
  });

  it("hands back to the gate when the save is refused with 403", async () => {
    const { answers } = server();
    answers[put(ID.user)] = status(403, "Admin access required");
    const { user } = await users(answers);
    await user.click(opener(ID.user));
    await user.click(sw("Quant (research)"));
    await user.click(saveButton());
    await user.click(within(await question()).getByRole("button", { name: "Make superuser" }));
    expect(await heading("No access")).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("asks before discarding unsaved changes; Keep editing keeps the panel and the edits", async () => {
    const { to, user } = await users();
    await user.click(opener(ID.user));
    await user.click(sw("Client error report"));

    await user.click(within(panel()).getByRole("button", { name: "Close account panel" }));
    let asked = await question();
    expect(asked).toHaveAccessibleName("Discard your changes?");
    await user.click(within(asked).getByRole("button", { name: "Keep editing" }));
    expect(panel()).toHaveAccessibleName("delegate");
    expect(isOn(sw("Client error report"))).toBe(true);

    // Opening another account asks too.
    await user.click(opener(ID.su));
    asked = await question();
    await user.click(within(asked).getByRole("button", { name: "Keep editing" }));
    expect(panel()).toHaveAccessibleName("delegate");

    sw("Client error report").focus();
    await user.keyboard("{Escape}");
    asked = await question();
    await user.click(within(asked).getByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(opener(ID.user));
    expect(to(put(ID.user))).toHaveLength(0);
  });

  it("opens the sheet again when the browser shuts it but Keep editing keeps it", async () => {
    // After repeated Escapes the browser may close the dialog itself, past `cancel`. Shut but
    // still rendered, the sheet would be hidden and the page behind no longer inert.
    onPhone();
    const showModal = vi.spyOn(HTMLDialogElement.prototype, "showModal");
    const { user } = await users();
    await user.click(opener(ID.user));
    await user.click(sw("Client error report"));
    const sheet = panel() as HTMLDialogElement;
    const opensOfSheet = () => showModal.mock.contexts.filter((node) => node === sheet).length;
    expect(opensOfSheet()).toBe(1);

    act(() => {
      sheet.close();
      sheet.dispatchEvent(new Event("close"));
    });
    const asked = await question();
    expect(asked).toHaveAccessibleName("Discard your changes?");
    await user.click(within(asked).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    // The same sheet, open as a modal again (showModal is what makes the page behind inert).
    expect(panel()).toBe(sheet);
    expect(sheet.open).toBe(true);
    expect(opensOfSheet()).toBe(2);
    expect(isOn(sw("Client error report"))).toBe(true);
  });

  it("steps back a page when a change empties the last page of a filtered list", async () => {
    // 51 plain users match the "user" filter: 50 on page 1, one on page 2.
    const filler = Array.from({ length: 50 }, (_, index) => account({ id: `u-${index}`, email: `u${index}@x.test` }));
    const last = account({ id: "user-last", email: "last@example.com", username: "last" });
    let matching = [...filler, last];
    const { to, user } = await users({
      [LIST]: ({ query }: Sent) => {
        const offset = Number(query.get("offset"));
        return usersPage(matching.slice(offset, offset + 50), { total: matching.length, offset });
      },
      [put("user-last")]: () => {
        matching = filler; // granted, so it no longer matches role=user
        return permissionsSaved(last, ["hunter"]);
      },
    });
    await user.click(
      within(screen.getByRole("navigation", { name: "accounts pages" })).getByRole("button", { name: /Next/ }),
    );
    await waitFor(() => expect(document.querySelector('button[data-user-id="user-last"]')).not.toBeNull());

    await user.click(opener("user-last"));
    await user.click(sw("Hunter"));
    await user.click(saveButton());
    await user.click(within(await question()).getByRole("button", { name: "Make superuser" }));

    await waitFor(() => expect(to(LIST).at(-1)?.query.get("offset")).toBe("0"));
    await waitFor(() => expect(document.querySelector('button[data-user-id="u-0"]')).not.toBeNull());
    expect(screen.queryByText("No account matches these filters.")).toBeNull();
    expect(screen.queryByText("No accounts yet.")).toBeNull();
  });

  it("renders account names and emails as text, in the table and the panel", async () => {
    const hostile = account({ username: "<img src=x onerror=alert(1)>", email: '"><svg onload=alert(1)>@x.com' });
    const { container, user } = await users(server([hostile]).answers);
    await user.click(opener(hostile.id));
    expect(container.querySelector("img, svg:not([aria-hidden])")).toBeNull();
    expect(document.querySelector("main img")).toBeNull();
    expect(panel()).toHaveAccessibleName("<img src=x onerror=alert(1)>");
    expect(row(hostile.id)).toHaveTextContent('"><svg onload=alert(1)>@x.com');
  });

  it("paints nothing of the last session: a late list or save lands nowhere", async () => {
    const OTHER = "33333333-3333-4333-8333-333333333333";
    const isOther = (token: string | null) => Boolean(token?.includes(btoa(JSON.stringify({ sub: OTHER }))));
    const slowSave = later<unknown>();
    const { answers } = server();
    const { user } = await users({
      ...answers,
      "GET /auth/me": ({ token }: Sent) => (isOther(token) ? admin({ id: OTHER, username: "other" }) : admin()),
      [LIST]: ({ token }: Sent) =>
        isOther(token)
          ? usersPage([account({ id: "other-row", email: "other-row@example.com" })])
          : usersPage(fiveAccounts()),
      [put(ID.user)]: () => slowSave.answer,
    });
    await user.click(opener(ID.user));
    await user.click(sw("Hunter"));
    await user.click(saveButton());
    await user.click(within(await question()).getByRole("button", { name: "Make superuser" }));

    localStorage.setItem("rj_access_token", tokenFor(OTHER));
    fromAnotherTab("rj_access_token");
    expect(await screen.findByRole("button", { name: "Account menu for other" })).toBeVisible();
    await heading("Users");
    await waitFor(() => expect(document.querySelector('button[data-user-id="other-row"]')).not.toBeNull());

    await act(async () => slowSave.give(permissionsSaved(account(), ["hunter"])));
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(/is now a superuser/)).toBeNull();
    expect(screen.queryByText("delegate@example.com")).toBeNull();
  });
});
