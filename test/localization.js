const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const manifest = require("../package.json");

const root = path.join(__dirname, "..");
const locales = ["", ".zh-cn", ".de"];
const placeholders = (text) => [...text.matchAll(/\{\d+\}/g)].map(([token]) => token).sort();

function checkBundles(basePath, expectedKeys) {
  for (const locale of locales) {
    const filename = `${basePath}${locale}.json`;
    const entries = JSON.parse(fs.readFileSync(path.join(root, filename), "utf8"));
    assert.deepEqual(Object.keys(entries).sort(), [...expectedKeys.keys()].sort(), filename);
    for (const [key, value] of Object.entries(entries)) {
      assert.ok(typeof value === "string" && value.trim(), `${filename}: ${key}`);
      assert.deepEqual(placeholders(value), placeholders(expectedKeys.get(key)), `${filename}: ${key}`);
    }
  }
}

const nls = require("../package.nls.json");
const manifestKeys = new Map();
function collectManifestKeys(value) {
  if (typeof value === "string") {
    const match = /^%([^%]+)%$/.exec(value);
    if (match) {
      assert.ok(Object.hasOwn(nls, match[1]), value);
      manifestKeys.set(match[1], nls[match[1]]);
    }
  } else if (value && typeof value === "object") {
    Object.values(value).forEach(collectManifestKeys);
  }
}
collectManifestKeys(manifest);
const { colors, commands, configuration, views, viewsContainers } = manifest.contributes;
for (const value of [
  manifest.displayName, manifest.description,
  ...colors.map(({ description }) => description),
  ...commands.flatMap(({ title, category }) => [title, category]),
  configuration.title,
  ...Object.values(configuration.properties).map(({ description }) => description),
  ...Object.values(views).flat().map(({ name }) => name),
  ...Object.values(viewsContainers).flat().map(({ title }) => title),
]) {
  assert.match(value, /^%[^%]+%$/);
}
checkBundles("package.nls", manifestKeys);

assert.equal(manifest.l10n, "./l10n");
const runtimeKeys = new Map();
for (const filename of fs.readdirSync(path.join(root, "src")).filter((name) => name.endsWith(".ts"))) {
  const source = ts.createSourceFile(filename, fs.readFileSync(path.join(root, "src", filename), "utf8"), ts.ScriptTarget.Latest, true);
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "vscode.l10n.t") {
      const [message, ...args] = node.arguments;
      assert.ok(ts.isStringLiteral(message), `${filename}: localization keys must be string literals`);
      const indices = [...new Set(placeholders(message.text).map((token) => Number(token.slice(1, -1))))].sort((a, b) => a - b);
      assert.deepEqual(indices, args.map((_, index) => index), `${filename}: ${message.text}`);
      runtimeKeys.set(message.text, message.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
checkBundles("l10n/bundle.l10n", runtimeKeys);
assert.deepEqual(require("../l10n/bundle.l10n.json"), Object.fromEntries(runtimeKeys));
console.log(`Localization passed for en, zh-cn and de (${manifestKeys.size} manifest keys, ${runtimeKeys.size} runtime keys).`);
