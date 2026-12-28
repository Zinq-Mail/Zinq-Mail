import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { INBOX_BOOT, INBOX_KNOWN_KEY } from "../src/lib/inbox-boot";

function boot(saved: Record<string, string>, pathname = "/", search = "") {
  const attributes = new Set<string>();
  const vars: Record<string, string> = {};
  runInNewContext(INBOX_BOOT, {
    location: { pathname, search },
    localStorage: { getItem: (key: string) => saved[key] ?? null },
    document: {
      documentElement: {
        setAttribute: (name: string) => attributes.add(name.replace("data-inbox-", "")),
        style: { setProperty: (name: string, value: string) => { vars[name] = value; } },
      },
    },
  });
  return { on: [...attributes].sort(), zoom: vars["--zq-outline-zoom"] };
}
const known = { [INBOX_KNOWN_KEY]: "1" };

test("someone not signed in here never gets the inbox outline", () => {
  assert.deepEqual(boot({ zinq_density: "compact" }).on, []);
});
test("the outline follows the layout kept on this device", () => {
  assert.deepEqual(boot(known), { on: ["known"], zoom: undefined });
  assert.deepEqual(
    boot({ ...known, zinq_density: "compact", zinq_layout: "row", zinq_left_hidden: "1", zinq_inbox_tabs: "off", zinq_company: "{}", zinq_text_size: "large" }),
    { on: ["company", "dense", "known", "left-hidden", "no-tabs", "wide"], zoom: "1.12" },
  );
});
test("only the inbox page uses it, and not while adding another account", () => {
  assert.deepEqual(boot(known, "/login").on, ["known"]);
  assert.deepEqual(boot(known, "/login", "?add=1").on, []);
  assert.deepEqual(boot(known, "/settings").on, []);
  assert.deepEqual(boot(known, "/book/team").on, []);
});
