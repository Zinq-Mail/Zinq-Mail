// Fails when code asks for a translation that messages/en.json doesn't have.
// Such text shows on screen as its key, for example "appearance.motion".
// Keys built at run time are not checked.
import { execSync } from "node:child_process";
import fs from "node:fs";
import ts from "typescript";

const en = JSON.parse(fs.readFileSync("messages/en.json", "utf8"));
const lookup = (path) => path.split(".").reduce((o, k) => o?.[k], en);

const files = execSync("git ls-files src ee", { encoding: "utf8" })
  .split("\n")
  .filter((f) => /\.tsx?$/.test(f) && fs.existsSync(f));

/** The namespace a translator was made for, or null when it isn't one. */
function namespaceOf(init) {
  const call = ts.isAwaitExpression(init) ? init.expression : init;
  if (!ts.isCallExpression(call)) return null;
  const name = call.expression.getText();
  if (name === "getErrorT") return "errors";
  if (name !== "useTranslations" && name !== "getTranslations") return null;
  const arg = call.arguments[0];
  if (!arg) return "";
  return ts.isStringLiteral(arg) ? arg.text : null;
}

function scopeOf(node) {
  let p = node.parent;
  while (!ts.isBlock(p) && !ts.isSourceFile(p)) p = p.parent;
  return p;
}

function literalKeys(node) {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isParenthesizedExpression(node)) return literalKeys(node.expression);
  if (ts.isConditionalExpression(node)) return [...literalKeys(node.whenTrue), ...literalKeys(node.whenFalse)];
  return [];
}

let checked = 0;
let missing = 0;
for (const file of files) {
  const text = fs.readFileSync(file, "utf8");
  if (!/useTranslations|getTranslations|getErrorT/.test(text)) continue;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

  const translators = [];
  const collect = (node) => {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name)) {
      const namespace = namespaceOf(node.initializer);
      if (namespace !== null) translators.push({ name: node.name.text, namespace, scope: scopeOf(node) });
    }
    ts.forEachChild(node, collect);
  };
  collect(source);

  const translatorFor = (node, name) => {
    for (let p = node; p; p = p.parent) {
      const found = translators.find((t) => t.name === name && t.scope === p);
      if (found) return found;
    }
    return null;
  };

  const visit = (node) => {
    if (ts.isCallExpression(node) && node.arguments[0]) {
      let callee = node.expression;
      if (ts.isPropertyAccessExpression(callee) && /^(rich|raw|markup)$/.test(callee.name.text)) callee = callee.expression;
      const translator = ts.isIdentifier(callee) ? translatorFor(node, callee.text) : null;
      if (translator) {
        for (const key of literalKeys(node.arguments[0])) {
          checked++;
          const path = translator.namespace ? `${translator.namespace}.${key}` : key;
          if (lookup(path) === undefined) {
            missing++;
            const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
            console.error(`${file}:${line}: "${path}" is not in messages/en.json`);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}
if (missing) process.exit(1);
console.log(`i18n: ${checked} translation keys checked, none missing`);
