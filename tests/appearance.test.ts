import { DatabaseSync } from "node:sqlite";
import { syncMailboxLayout } from "../src/lib/mailbox-layout";
import { savedLayoutFor, savedLookFor, saveUserPreferences } from "../src/lib/settings/preferences";
import { APPEARANCE_BOOT } from "../src/lib/appearance-boot";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { applyMotion, motionDisabled, normalizeMotion, readMotion } from "../src/lib/motion";
import assert from "node:assert/strict";

import { applyStarlightAppearance, applyZinqTheme, isThemeDark, resolveActiveTheme, STARLIGHT_PALETTES, syncAccountLook } from "../src/lib/themes";

// Minimal browser stand-ins: the theme helpers only touch localStorage, matchMedia and <html>.
function fakeBrowser(systemDark = false) {
  const store = new Map<string, string>();
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const g = globalThis as Record<string, unknown>;
  g.localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  g.window = { matchMedia: () => ({ matches: systemDark }), dispatchEvent: () => true };
  g.document = {
    documentElement: {
      setAttribute: (k: string, v: string) => void attrs.set(k, v),
      classList: {
        toggle: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)),
      },
    },
  };
  return { isDark: () => classes.has("dark"), palette: () => attrs.get("data-palette"), motion: () => attrs.get("data-motion") };
}

test("every colour theme shows light when Light is chosen and dark when Dark is chosen", () => {
  for (const palette of STARLIGHT_PALETTES.map((p) => p.id)) {
    const page = fakeBrowser();
    const lightId = applyStarlightAppearance(palette, "light");
    assert.equal(page.isDark(), false, `${palette} light`);
    // Pages re-apply the saved theme id on load; that must not flip the mode.
    applyZinqTheme(resolveActiveTheme());
    assert.equal(page.isDark(), false, `${palette} light after reload`);
    assert.equal(isThemeDark(lightId), false, `${palette} light id`);
    assert.equal(page.palette(), palette);

    const darkId = applyStarlightAppearance(palette, "dark");
    assert.equal(page.isDark(), true, `${palette} dark`);
    applyZinqTheme(resolveActiveTheme());
    assert.equal(page.isDark(), true, `${palette} dark after reload`);
    assert.equal(isThemeDark(darkId), true, `${palette} dark id`);
  }
});

test("System follows the device for every colour theme", () => {
  for (const palette of STARLIGHT_PALETTES.map((p) => p.id)) {
    const dark = fakeBrowser(true);
    applyStarlightAppearance(palette, "system");
    applyZinqTheme(resolveActiveTheme());
    assert.equal(dark.isDark(), true, `${palette} on a dark device`);

    const light = fakeBrowser(false);
    applyStarlightAppearance(palette, "system");
    applyZinqTheme(resolveActiveTheme());
    assert.equal(light.isDark(), false, `${palette} on a light device`);
  }
});

test("a Violet, Rose or Forest theme saved before the Light/Dark choice existed opens light", () => {
  for (const id of ["nebula", "sunset", "forest"] as const) {
    const page = fakeBrowser();
    applyZinqTheme(id);
    assert.equal(page.isDark(), false, id);
  }
});

test("a dark or light theme picked from the older theme list stays that way after a reload", () => {
  const page = fakeBrowser();
  applyStarlightAppearance("copper", "light");
  applyZinqTheme("zinq-dark");
  assert.equal(page.isDark(), true);
  applyZinqTheme(resolveActiveTheme());
  assert.equal(page.isDark(), true, "still dark after reload");
  applyZinqTheme("obsidian");
  applyZinqTheme(resolveActiveTheme());
  assert.equal(page.isDark(), false, "light blue theme stays light");
  assert.equal(page.palette(), "ocean");
});

test("previewing a theme without saving never changes the saved choice", () => {
  const page = fakeBrowser();
  applyStarlightAppearance("violet", "dark");
  applyZinqTheme("zinq-light", { persist: false });
  assert.equal(page.isDark(), false);
  applyZinqTheme(resolveActiveTheme());
  assert.equal(page.isDark(), true);
  assert.equal(page.palette(), "violet");
});


test("motion follows the device by default", () => {
  assert.equal(normalizeMotion(undefined), "system");
  assert.equal(normalizeMotion("invalid"), "system");
  assert.equal(motionDisabled("system", true), true);
  assert.equal(motionDisabled("system", false), false);
});
test("Off always disables decorative motion", () => {
  assert.equal(motionDisabled("off", false), true);
  assert.equal(motionDisabled("off", true), true);
});
test("Subtle is an explicit override of the device preference", () => {
  assert.equal(motionDisabled("subtle", false), false);
  assert.equal(motionDisabled("subtle", true), false);
});
test("a preview does not save motion and Discard restores the saved choice", () => {
  const page = fakeBrowser();
  applyMotion("off");
  assert.equal(readMotion(), "off");
  applyMotion("subtle", false);
  assert.equal(page.motion(), "subtle");
  assert.equal(readMotion(), "off");
  applyMotion(readMotion(), false);
  assert.equal(page.motion(), "off");
});

test("signed-in pages boot with the inbox appearance, including single-id palettes", () => {
  for (const path of ["/", "/booking", "/login", "/settings", "/admin", "/superadmin", "/calendar", "/tasks", "/contacts", "/dmarc"]) {
    for (const palette of STARLIGHT_PALETTES.map((p) => p.id)) {
      for (const mode of ["light", "dark", "system"] as const) {
        const page = fakeBrowser(true);
        applyStarlightAppearance(palette, mode);
        applyZinqTheme("zinq-light", { persist: false });
        runInNewContext(APPEARANCE_BOOT, { location: { pathname: path }, localStorage, window, document });
        assert.equal(page.isDark(), mode !== "light", `${path} ${palette} ${mode}`);
        assert.equal(page.palette(), palette);
      }
    }
  }
});
test("appearance boot leaves public marketing pages alone", () => {
  const page = fakeBrowser();
  applyStarlightAppearance("violet", "dark");
  applyZinqTheme("zinq-light", { persist: false });
  runInNewContext(APPEARANCE_BOOT, { location: { pathname: "/pricing" }, localStorage, window, document });
  assert.equal(page.isDark(), false);
});

test("a device that saved Sand opens in Cream, which took its place", () => {
  const page = fakeBrowser();
  localStorage.setItem("zinq_palette", "sand");
  localStorage.setItem("zinq_theme_id", "sand");
  localStorage.setItem("zinq_appearance_mode", "dark");
  applyZinqTheme(resolveActiveTheme());
  assert.equal(page.palette(), "cream");
  assert.equal(page.isDark(), true);
});

test("each mailbox shows its own theme, not the one the browser had before", () => {
  const page = fakeBrowser();
  const forest = { themeId: "forest", followSystemDark: false, appearanceMode: "dark" as const };
  const plain = { themeId: "zinq-light", followSystemDark: false, appearanceMode: "" as const };
  syncAccountLook("a", forest);
  assert.deepEqual([page.palette(), page.isDark()], ["forest", true]);
  syncAccountLook("b", { themeId: "obsidian", followSystemDark: false, appearanceMode: "light" });
  assert.deepEqual([page.palette(), page.isDark()], ["ocean", false]);
  syncAccountLook("c", plain);
  assert.deepEqual([page.palette(), page.isDark()], ["copper", false], "a mailbox without a choice gets the default");
  syncAccountLook("a", forest);
  applyZinqTheme("zinq-light", { persist: false });
  runInNewContext(APPEARANCE_BOOT, { location: { pathname: "/" }, localStorage, window, document });
  assert.deepEqual([page.palette(), page.isDark()], ["forest", true], "the next page paints in it too");
});

test("a theme kept only in the browser moves to the first account opened, once", () => {
  const page = fakeBrowser();
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    sent.push(String(init.body));
    return new Response("{}");
  }) as typeof fetch;
  try {
    const none = { themeId: "zinq-light", followSystemDark: false, appearanceMode: "" as const };
    applyStarlightAppearance("cream", "dark");
    syncAccountLook("a", none);
    assert.deepEqual([page.palette(), page.isDark()], ["cream", true]);
    assert.deepEqual(JSON.parse(sent[0]), { themeId: "cream", followSystemDark: false, appearanceMode: "dark" });
    syncAccountLook("b", none);
    assert.deepEqual([page.palette(), page.isDark()], ["copper", false]);
    assert.equal(sent.length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the light or dark choice is saved per account and cleared by a page that doesn't know it", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE user_preferences (user_id TEXT PRIMARY KEY, preferences_json TEXT, updated_at TEXT)");
  saveUserPreferences(db, "a", { themeId: "cream", followSystemDark: false, appearanceMode: "dark" });
  saveUserPreferences(db, "b", { themeId: "nordic" });
  assert.deepEqual(savedLookFor(db, "a"), { themeId: "cream", followSystemDark: false, appearanceMode: "dark" });
  assert.equal(savedLookFor(db, "b").themeId, "nordic");
  saveUserPreferences(db, "a", { density: "compact" });
  assert.equal(savedLookFor(db, "a").appearanceMode, "dark");
  saveUserPreferences(db, "a", { themeId: "zinq-light", followSystemDark: false });
  assert.equal(savedLookFor(db, "a").appearanceMode, "");
});

test("each mailbox keeps its own spacing, layout and text size; the browser's old ones go to the first account only", () => {
  fakeBrowser();
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    sent.push(String(init.body));
    return new Response("{}");
  }) as typeof fetch;
  try {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE user_preferences (user_id TEXT PRIMARY KEY, preferences_json TEXT, updated_at TEXT)");
    const none = savedLayoutFor(db, "a");
    localStorage.setItem("zinq_density", "compact");
    localStorage.setItem("zinq_layout", "row");
    localStorage.setItem("zinq_text_size", "large");
    const a = syncMailboxLayout("a", none);
    assert.deepEqual([a.density, a.readingPane, a.textSize], ["compact", "off", "large"]);
    saveUserPreferences(db, "a", JSON.parse(sent[0]));
    syncMailboxLayout("b", none);
    const shown = () => ["zinq_density", "zinq_layout", "zinq_text_size", "zinq_conversations", "zinq_inbox_tabs"].map((k) => localStorage.getItem(k));
    assert.deepEqual(shown(), ["comfortable", "column", "default", "on", "on"]);
    syncMailboxLayout("a", savedLayoutFor(db, "a"));
    assert.deepEqual(shown(), ["compact", "row", "large", "on", "on"]);
    assert.equal(sent.length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});
