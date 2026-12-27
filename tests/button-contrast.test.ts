import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { STARLIGHT_PALETTES } from "../src/lib/themes";

const root = join(__dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(e.name) ? [path] : [];
  });
}

test("text on accent buttons uses the accent's own text colour", () => {
  // The page text colour is light in dark mode, so it vanishes on Cream, Amber and Graphite buttons.
  const wrong: string[] = [];
  for (const file of sourceFiles(join(root, "src"))) {
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      for (const [classes] of line.matchAll(/(["'`])(?:(?!\1).)*\1/g)) {
        if (!/(?<![\w:-])bg-\[var\(--env-accent\)\](?!\/)/.test(classes)) continue;
        if (/(?<![\w:-])text-(white|black|\[var\(--env-(?!on-accent\))[\w-]+\)\])/.test(classes)) {
          wrong.push(`${file.slice(root.length + 1)}:${i + 1}`);
        }
      }
    });
  }
  assert.deepEqual(wrong, [], "use text-[var(--env-on-accent)] on accent backgrounds");
});

type Mode = "light" | "dark" | "black";

/** The palette variables that globals.css gives <html> for one theme and mode; later rules win. */
function paletteVars(css: string, palette: string, mode: Mode) {
  const vars = new Map<string, string>();
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const hit = selectors.split(",").some((raw) => {
      const s = raw.trim();
      if (!/^(:root|\.dark|\[data-palette)/.test(s) || /\s|:not/.test(s)) return false;
      const rest = s
        .replace(":root", "")
        .replace(".dark", mode === "light" ? "!" : "")
        .replace('[data-black="true"]', mode === "black" ? "" : "!")
        .replace(`[data-palette="${palette}"]`, "")
        .replace("[data-palette]", "");
      return rest === "";
    });
    if (hit) for (const [, name, value] of body.matchAll(/(--sl-[\w-]+):\s*([^;]+);/g)) vars.set(name, value.trim());
  }
  return vars;
}

function resolve(vars: Map<string, string>, name: string): string {
  const value = vars.get(name);
  assert.ok(value, `${name} is set`);
  return value.replace(/var\((--[\w-]+)\)/g, (_, inner: string) => resolve(vars, inner));
}

/** Relative luminance of an "oklch(L C H)" colour, clipped to sRGB. L may be a calc() of sums. */
function luminance(colour: string): number {
  const m = colour.match(/^oklch\((?:calc\(([^)]*)\)|([\d.]+)) ([\d.]+) ([\d.]+)\)$/);
  assert.ok(m, `can read ${colour}`);
  const l = m[1] ? m[1].replace(/\s*-\s*/g, " + -").split("+").reduce((sum, n) => sum + Number(n), 0) : Number(m[2]);
  const a = Number(m[3]) * Math.cos((Number(m[4]) * Math.PI) / 180);
  const b = Number(m[3]) * Math.sin((Number(m[4]) * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clip = (n: number) => Math.min(1, Math.max(0, n));
  return (
    0.2126 * clip(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S) +
    0.7152 * clip(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S) +
    0.0722 * clip(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S)
  );
}

test("accent button text is readable in every theme, light, dark and pure black", () => {
  const css = readFileSync(join(root, "src/app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const { id } of STARLIGHT_PALETTES) {
    for (const mode of ["light", "dark", "black"] as const) {
      const vars = paletteVars(css, id, mode);
      const text = luminance(resolve(vars, "--sl-primary-fg"));
      for (const name of ["--sl-primary", "--sl-primary-hover"]) {
        const back = luminance(resolve(vars, name));
        const ratio = (Math.max(text, back) + 0.05) / (Math.min(text, back) + 0.05);
        assert.ok(ratio >= 4.5, `${id} ${mode} ${name}: ${ratio.toFixed(2)}, needs 4.5`);
        if (process.env.SHOW_CONTRAST) console.log(id, mode, name, ratio.toFixed(2));
      }
    }
  }
});
