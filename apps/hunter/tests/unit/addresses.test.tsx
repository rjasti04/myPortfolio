import { expect, it } from "vitest";
import { movedTo } from "@/app/addresses";
import { MAIL } from "../stand-in";
import { address, heading, open, screen, waitFor } from "./page";

it.each([
  ["#dashboard", "/insights", "Insights"],
  ["#resumes", "/resumes", "Resumes"],
  ["#profile", "/profile", "Profile"],
  ["#answers", "/answers", "Answers"],
  ["#searches", "/searches", "Searches"],
  ["#mail", "/email", "Email"],
  ["#vault", "/vault", "Vault"],
])("opens the page that an old bookmark with %s means", async (hash, path, name) => {
  await open(`/${hash}`);
  expect(await heading(name)).toBeVisible();
  expect(address()).toBe(`/hunter${path}`);
});

it("takes the return from a mailbox sign-in to Email, with its result", async () => {
  await open("/?mail=error&reason=denied", {
    "GET /hunter/mail": MAIL.none,
    "GET /hunter/mail/messages": { items: [] },
  });
  expect(await heading("Email")).toBeVisible();
  // Email says the result once, then takes it off the address.
  expect(await screen.findByText(/^Your mailbox was not connected\./)).toBeVisible();
  await waitFor(() => expect(address()).toBe("/hunter/email"));
});

it("leaves every other address alone", () => {
  expect(movedTo({ pathname: "/", search: "", hash: "" })).toBeNull();
  expect(movedTo({ pathname: "/", search: "", hash: "#pipeline" })).toBeNull();
  expect(movedTo({ pathname: "/jobs", search: "?mail=x", hash: "#vault" })).toBeNull();
});

it("says so when there is no such page", async () => {
  const { user } = await open("/nowhere");
  expect(await heading("There is no such page")).toBeVisible();
  await user.click(screen.getByRole("link", { name: "Go to Today" }));
  await waitFor(() => expect(address()).toBe("/hunter/"));
});
