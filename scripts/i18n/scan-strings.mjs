// Lists English text that `npm run i18n:check` does not see: strings in
// constants, toasts, prompts, aria labels and API errors.
// Usage: node scripts/i18n/scan-strings.mjs
// Brand names, text already translated by key and code words may stay.
import { execSync } from "node:child_process";
import fs from "node:fs";
import ts from "typescript";

const SKIP = /superadmin|\/api\/(v1|webhooks|oauth|dav|scim|mcp|cron)|well-known|lib\/|\.test\./;
const PHRASE = /^[A-Z][A-Za-z'’]*\b.*\s\S/;
const TRANSLATOR = /^(t|tr|tErr|tNav|console\.\w+|translateErrorText)(\.rich)?$/;

const files = execSync("git ls-files src/components src/app", { encoding: "utf8" })
  .split("\n")
  .filter((f) => /\.tsx?$/.test(f) && !SKIP.test(f));

let total = 0;
for (const file of files) {
  const isApi = file.includes("/api/");
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const hits = [];
  const visit = (node) => {
    if (ts.isCallExpression(node) && TRANSLATOR.test(node.expression.getText())) return;
    if (ts.isImportDeclaration(node)) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
      const text = node.getText().slice(1, -1);
      const inError = ts.isPropertyAssignment(node.parent) && node.parent.name.getText() === "error";
      if (PHRASE.test(text) && !/^[A-Z ]+ /.test(text) && (!isApi || inError)) {
        hits.push(`${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${text.slice(0, 160)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (hits.length) {
    total += hits.length;
    console.log(`${file}\n  ${hits.join("\n  ")}`);
  }
}
console.log(`\n${total} strings to check`);
