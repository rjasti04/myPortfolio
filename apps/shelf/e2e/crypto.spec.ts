import { createHash, createHmac } from "node:crypto";
import { expect, open, test } from "./support.ts";

test("the first results are in the first screen (R7)", async ({ page }, { project }) => {
  await open(page, "/crypto");
  const box = (await page.getByRole("textbox", { name: "Base64 value" }).boundingBox())!;
  expect(box.y + box.height).toBeLessThan(project.name === "phone" ? 844 : 768);
  await expect(page.getByRole("textbox", { name: "SHA-256 value" })).toHaveText(
    createHash("sha256").update("hello world").digest("hex"),
  );
});

test("a key signs and checks, and is in no storage and no link (R11)", async ({ page, context }) => {
  await open(page, "/crypto");
  await page.getByRole("textbox", { name: "Your text" }).fill("the message");
  await page.getByRole("textbox", { name: "Shared key" }).fill("s3cret-key");
  const hex = createHmac("sha256", "s3cret-key").update("the message").digest("hex");
  await expect(page.getByText(hex)).toBeVisible();
  await page.getByRole("textbox", { name: "Digest to check" }).fill(`sha256=${hex}`);
  await expect(page.getByText("Matches HMAC with SHA-256")).toBeVisible();

  await page.getByRole("tab", { name: "JWT" }).click();
  await page.getByRole("button", { name: "Example" }).click();
  await expect(page.getByText(/This key made the signature/)).toBeVisible();

  const state = await context.storageState();
  const kept = JSON.stringify(state) + page.url() + (await page.evaluate(() => JSON.stringify({ ...sessionStorage })));
  expect(kept).toContain("rj-crypto:preferences");
  expect(kept).not.toMatch(/s3cret|message|eyJ|AyM1/);
});

test("a dropped file is read here, and copied whole as a data address", async ({ page, context }, { project }) => {
  test.skip(project.name === "phone", "a mouse's way");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page, "/crypto");
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(6000).fill(7)], "sevens.bin"));
    return data;
  });
  await page.getByRole("textbox", { name: "Your text" }).dispatchEvent("drop", { dataTransfer: transfer });
  await expect(page.getByText("sevens.bin")).toBeVisible();
  await page.getByRole("button", { name: "Copy Data address" }).click();
  await expect(page.getByText("Data address copied")).toBeAttached();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe(`data:application/octet-stream;base64,${Buffer.alloc(6000, 7).toString("base64")}`);
});

test("a long text stays quick to type in", async ({ page }) => {
  await open(page, "/crypto");
  const input = page.getByRole("textbox", { name: "Your text" });
  await input.fill("The quick brown fox. ".repeat(20_000));
  await expect(page.getByText("420,000 characters, 420,000 bytes")).toBeVisible();
  const slowest = await input.evaluate(async (element: HTMLTextAreaElement) => {
    const times: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const start = performance.now();
      element.focus();
      document.execCommand("insertText", false, "x");
      times.push(performance.now() - start);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return times.sort((a, b) => a - b)[2]!;
  });
  expect(slowest).toBeLessThan(250);
});
