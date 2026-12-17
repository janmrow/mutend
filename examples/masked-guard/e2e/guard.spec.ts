import { test, expect } from "@playwright/test";

test("rejects a gust below the current wind speed", async ({ request }) => {
  const response = await request.post("/reading", { data: { wind: 50, gust: 10 } });
  const body = await response.json();
  expect(body.ok).toBe(false);
});
