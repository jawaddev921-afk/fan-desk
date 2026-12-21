import { expect, test } from "@playwright/test";
import { A1, A2, CHAT_FAN, login, OWNER } from "../helpers.ts";

test.describe("owner smoke", () => {
  test("every top-bar tab opens and the inbox shows the imported chats", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await login(page, OWNER);

    // Shell layout is intact: brand, the six tabs, profile menu, page area.
    await expect(page.locator(".shell .topbar .brand")).toHaveText("Fan Desk");
    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(nav.getByRole("link")).toHaveText([/Inbox/, /Creator/, /Communications/, /Jazz/, /Team/, /Connection/]);

    // Inbox lists the chats the fake OFMAPI returned, for the first account Sara.
    const fans = page.locator(".inbox aside .fan");
    await expect(fans.first()).toBeVisible();
    await expect(page.locator('.inbox aside a[href="/inbox/' + CHAT_FAN + '"]')).toBeVisible();

    // Communications section + its six pills.
    await nav.getByRole("link", { name: "Communications" }).click();
    await expect(page).toHaveURL(/\/communications\/fan-lists$/);
    await expect(page.getByRole("heading", { name: "Fan Lists", exact: true })).toBeVisible();
    const commNav = page.getByRole("navigation", { name: "Communications" });
    await expect(commNav.getByRole("link")).toHaveText([/Fan Lists/, /Flows/, /Jazz Scripts/, /Message Library/, /Expired Fans/, /Super Mass/]);

    // Creator tab: Bio tab and the four Creator sections.
    await nav.getByRole("link", { name: "Creator" }).click();
    await expect(page.getByRole("heading", { name: "Setup for Sara" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Try Jazz" })).toBeVisible();
    await expect(page.getByRole("tab")).toHaveText([/Bio/, /Products/, /Bump messages/, /Scripts/]);

    // The account selector offers both seeded creator accounts to the owner.
    const picker = page.getByRole("combobox", { name: "Creator account" });
    await expect(picker).toContainText("Sara");
    await picker.click();
    await expect(page.getByRole("option")).toHaveText([/Sara/, /Lexi/]);
    await page.keyboard.press("Escape");

    // Jazz tab: settings form + usage.
    await nav.getByRole("link", { name: "Jazz" }).click();
    await expect(page.locator(".assistant-page > .row h2")).toHaveText("Jazz");
    await expect(page.locator("#settingsForm")).toBeVisible();
    await expect(page.getByRole("heading", { name: "AI usage, last 30 days" })).toBeVisible();

    // Team tab: the management view.
    await nav.getByRole("link", { name: "Team" }).click();
    await expect(page.getByRole("heading", { name: "Team & Permissions" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Role Permissions Table" })).toBeVisible();

    // Connection tab: owner sees the connected key and its actions.
    await nav.getByRole("link", { name: "Connection" }).click();
    await expect(page.getByText("0001", { exact: false }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Refresh accounts" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Replace key" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Disconnect" })).toBeVisible();

    expect(pageErrors, "uncaught page errors").toEqual([]);
    void A1;
    void A2;
  });

  test("the Role Permissions Table shows live permission columns and owner checks", async ({ page }) => {
    await login(page, OWNER);
    await page.goto("/team");
    const matrix = page.locator("table.tm-matrix");
    await expect(matrix).toBeVisible();

    // Only live permissions shown for now (soon/future hidden from UI).
    await expect(matrix.locator("thead .tm-band")).toHaveText(["My Workspace", "Team Management", "Izzy AI"]);
    await expect(matrix.locator("thead .tm-col-head")).toHaveCount(19);
    await expect(matrix.locator("thead .tm-badge-soon")).toHaveCount(0);
    await expect(matrix.locator("thead .tm-badge-future")).toHaveCount(0);

    // Built-in roles are present, the Owner row is checked + locked for every visible column.
    const roleNames = matrix.locator("tbody .tm-role-name");
    for (const name of ["Chatter", "Account Manager", "Team Manager", "Supervisor", "Owner"]) {
      await expect(roleNames.filter({ hasText: new RegExp(`^${name}$`) })).toHaveCount(1);
    }
    await expect(roleNames.filter({ hasText: /^Analyst$/ })).toHaveCount(0);
    const ownerRow = matrix.locator("tbody tr", { has: page.locator(".tm-role-name", { hasText: /^Owner$/ }) });
    const ownerChecks = ownerRow.locator("input.tm-check");
    await expect(ownerChecks).toHaveCount(19);
    for (const box of await ownerChecks.all()) {
      await expect(box).toBeChecked();
      await expect(box).toBeDisabled();
    }
    // Owner role has no delete button; custom roles will (pencil is locked only for Owner).
    await expect(ownerRow.locator(".tm-del")).toHaveCount(0);
    await expect(ownerRow.locator(".tm-pencil")).toBeDisabled();
  });
});
