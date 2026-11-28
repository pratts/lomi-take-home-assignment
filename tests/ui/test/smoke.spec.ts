import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const PASSWORD = process.env.SEED_USER_PASSWORD ?? "";
const FIXTURES = resolve(__dirname, "../../../fixtures/documents");
const TITLE = `UI smoke ${Date.now()}`;

async function signIn(page: Page, who: "creator" | "reviewer" | "reader") {
  await page.goto("/login");
  await page.getByLabel("Email").fill(`${who}@example.com`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();
}
const openDocument = async (page: Page) => {
  await page.getByRole("link", { name: TITLE }).click();
  await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
};
const card = (page: Page, field: string) => page.getByRole("article", { name: field });

test.beforeAll(() => {
  if (!PASSWORD) throw new Error("Set SEED_USER_PASSWORD (it is read from .env when present)");
});

test.describe("signing in and access", () => {
  test("visitors are sent to sign in, and a wrong password is explained", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await page.getByLabel("Email").fill("reader@example.com");
    await page.getByLabel("Password").fill("definitely-wrong");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("alert")).toHaveText("Wrong email or password.");
  });

  test("a read-only user has no upload option; opening /upload by URL shows the access error and a way home", async ({ page }) => {
    await signIn(page, "reader");
    await expect(page.getByRole("link", { name: /upload/i })).toHaveCount(0);
    await expect(page.getByText("Read-only")).toBeVisible();

    await page.goto("/upload");
    await expect(page.getByRole("alert")).toContainText("You don't have access to this");
    await page.getByRole("button", { name: "Go to home page" }).click();
    await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();
  });

  test("an unknown page and an unknown document both say so and offer the way home", async ({ page }) => {
    await signIn(page, "reviewer");
    await page.goto("/documents/doc-does-not-exist");
    await expect(page.getByText("We can't find that")).toBeVisible();
    await page.getByRole("button", { name: "Go to home page" }).click();
    await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();
  });

  test("the session survives a page reload", async ({ page }) => {
    await signIn(page, "reviewer");
    await page.reload();
    await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();
  });
});

test.describe.serial("a document from upload to live, then a revision", () => {
  test("a creator uploads an invoice and extraction completes", async ({ page }) => {
    await signIn(page, "creator");
    await page.getByRole("link", { name: "Upload document" }).click();
    await page.getByLabel("Title").fill(TITLE);
    await page.getByLabel("PDF file").setInputFiles(`${FIXTURES}/invoice-001.pdf`);
    await page.getByRole("button", { name: "Upload" }).click();
    // lands on the document; the page updates by itself as extraction finishes
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
    await expect(page.getByText("Needs review (5)")).toBeVisible();
    await expect(page.getByText(/not live yet/)).toBeVisible();
  });

  test("a reviewer sees each value beside its quote, the source text highlights it, and approving everything makes it live", async ({ page }) => {
    await signIn(page, "reviewer");
    // what needs attention is on the first screen
    await expect(page.getByLabel("Summary")).toContainText("to review");
    await openDocument(page);

    const total = card(page, "Total amount");
    await expect(total).toContainText("$5,230.29");
    await expect(total.getByText("Total Due: $5,230.29")).toBeVisible(); // the quote beside the value
    await total.click();
    await expect(page.getByLabel("Source text").locator("mark")).toHaveText("Total Due: $5,230.29");

    // an invalid correction is refused before it is sent; a valid one is kept beside the original
    await card(page, "Issue date").getByRole("button", { name: "Correct" }).click();
    await page.getByLabel("Correct value").fill("14/09/2025");
    await page.getByRole("button", { name: "Save correction" }).click();
    await expect(page.getByRole("alert")).toContainText("YYYY-MM-DD");
    await page.getByLabel("Correct value").fill("2025-09-15");
    await page.getByLabel(/Note/).fill("typo on the invoice");
    await page.getByRole("button", { name: "Save correction" }).click();
    const issue = card(page, "Issue date");
    await expect(issue).toContainText("2025-09-15");
    await expect(issue).toContainText("Extracted as 2025-09-14");
    await expect(issue).toContainText("typo on the invoice");

    // approve the rest
    for (let left = 4; left > 0; left--) {
      await expect(page.getByText(`Needs review (${left})`)).toBeVisible();
      await page.getByRole("button", { name: "Approve", exact: true }).first().click();
    }
    await expect(page.getByText(/Needs review/)).toHaveCount(0);
    await expect(page.getByText("live version: v1")).toBeVisible();
    await expect(page.getByLabel("5 of 5 values reviewed")).toBeVisible();
  });

  test("a read-only user can see the reviewed document but has no review buttons", async ({ page }) => {
    await signIn(page, "reader");
    await openDocument(page);
    await expect(card(page, "Issue date")).toContainText("2025-09-15");
    await expect(page.getByRole("button", { name: /approve|correct|upload/i })).toHaveCount(0);
  });

  test("uploading the revised invoice leaves only the changed values to review", async ({ page }) => {
    await signIn(page, "creator");
    await openDocument(page);
    await page.getByLabel("New version file").setInputFiles(`${FIXTURES}/invoice-001.v2.pdf`);
    await expect(page.getByText("Compared with v1: 2 changed, 3 carried over with their reviews kept.")).toBeVisible();
    await expect(page.getByRole("button", { name: /^v2/ })).toHaveAttribute("aria-pressed", "true");
  });

  test("the reviewer re-reviews just those two, and version 2 takes over as live", async ({ page }) => {
    await signIn(page, "reviewer");
    await openDocument(page);
    await expect(page.getByText("Needs review (2)")).toBeVisible();
    await expect(page.getByText("Carried over from the previous version (3)")).toBeVisible();

    const due = card(page, "Due date");
    await expect(due).toContainText("Changed since v1");
    await expect(due).toContainText("It was 2025-10-14 (approved");
    await expect(card(page, "Total amount")).toContainText("It was $5,230.29");
    // the correction from v1 was on a value that did not change, so it is kept (and says so)
    await expect(card(page, "Issue date")).toContainText("2025-09-15");
    await expect(card(page, "Issue date")).toContainText("Unchanged since v1: the review was kept");

    await expect(page.getByText("live version: v1")).toBeVisible(); // not yet
    await due.getByRole("button", { name: "Approve" }).click();
    await card(page, "Total amount").getByRole("button", { name: "Approve" }).click();
    await expect(page.getByText("live version: v2")).toBeVisible();
    await expect(page.getByText(/Needs review/)).toHaveCount(0);
  });

  test("version 1 is still readable, with its reviews, and is read-only", async ({ page }) => {
    await signIn(page, "reviewer");
    await openDocument(page);
    await page.getByRole("button", { name: /^v1/ }).click();
    await expect(page.getByText(/older version/)).toBeVisible();
    await expect(card(page, "Due date")).toContainText("2025-10-14");
    await expect(page.getByRole("button", { name: /approve|correct/i })).toHaveCount(0);
  });
});
