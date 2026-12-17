import assert from "node:assert/strict";
import { test } from "node:test";
import { escapeRegExp } from "../src/playwright/runner.js";

test("title escaping neutralizes regex metacharacters", () => {
  assert.equal(escapeRegExp("a+b (c) [d].e*f?g^h$i{j}k|l\\m"), "a\\+b \\(c\\) \\[d\\]\\.e\\*f\\?g\\^h\\$i\\{j\\}k\\|l\\\\m");
  const pattern = new RegExp(`^${escapeRegExp("price (8 EUR) [final]+")}$`);
  assert.ok(pattern.test("price (8 EUR) [final]+"));
  assert.ok(!pattern.test("price 8 EUR final"));
});
