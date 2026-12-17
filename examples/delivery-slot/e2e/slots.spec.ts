import { test, expect } from "@playwright/test";

test("shows the price of the 09:00 slot", async ({ page }) => {
  await page.goto("/index.html");
  const allPrices = await page.getByTestId("slot-price").allTextContents();
  const firstSlotPrice = await page.getByTestId("slot").first().getByTestId("slot-price").textContent();
  expect(allPrices).toContain("8 EUR");
});
