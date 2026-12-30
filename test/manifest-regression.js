const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(
  fs.readFileSync(path.join(root, "package.json"), "utf8"),
);
const editorContext = manifest.contributes.menus["editor/context"];
const caplWhen = "resourceExtname =~ /\\.[cC][aAiI][nN]$/";

assert.equal(editorContext.length, 2);
for (const item of editorContext) {
  assert.equal(item.when, caplWhen);
}

assert.equal(
  fs.existsSync(path.join(root, ".vscodeignore")),
  false,
  "使用 files 白名单时不应存在 .vscodeignore",
);
assert.deepEqual(manifest.files, [
  "out/**/*.js",
  "media/**",
  "README.md",
  "README.zh-CN.md",
  "README.de.md",
  "package.nls*.json",
  "l10n/*.json",
  "CHANGELOG.md",
  "LICENSE*",
]);

assert.equal(
  require("../package.nls.zh-cn.json")["extension.description"].includes("双视图"),
  false,
  "manifest.description 不应包含过时的“双视图”描述",
);

assert.equal(manifest.publisher, "shawn-martin");
assert.equal(manifest.author, "Shawn Martin");
assert.equal(manifest.license, "MIT");
assert.equal(
  manifest.repository?.url,
  "https://github.com/shawn-ewan-martin/capl-explorer",
);
assert.equal(
  manifest.homepage,
  "https://github.com/shawn-ewan-martin/capl-explorer",
);
assert.equal(
  manifest.bugs?.url,
  "https://github.com/shawn-ewan-martin/capl-explorer/issues",
);

const allowedCategories = new Set([
  "Programming Languages",
  "Snippets",
  "Linters",
  "Themes",
  "Debuggers",
  "Formatters",
  "Keymaps",
  "SCM Providers",
  "Other",
  "Extension Packs",
  "Language Packs",
  "Data Science",
  "Machine Learning",
  "Visualization",
  "Notebooks",
  "Education",
  "Testing",
]);
assert.ok(
  Array.isArray(manifest.categories) &&
    manifest.categories.includes("Programming Languages"),
  "manifest.categories 必须包含 Programming Languages",
);
for (const category of manifest.categories) {
  assert.ok(
    allowedCategories.has(category),
    `manifest.categories 包含无效分类: ${category}`,
  );
}

assert.ok(
  Array.isArray(manifest.keywords) &&
    manifest.keywords.length > 0 &&
    manifest.keywords.length <= 30,
  "manifest.keywords 必须为 1-30 个关键词的数组",
);
assert.equal(
  new Set(manifest.keywords).size,
  manifest.keywords.length,
  "manifest.keywords 不应包含重复项",
);
for (const keyword of manifest.keywords) {
  assert.ok(
    typeof keyword === "string" && keyword.trim().length > 0,
    "manifest.keywords 每项必须为非空字符串",
  );
}
for (const requiredKeyword of ["capl", "canoe", "automotive"]) {
  assert.ok(
    manifest.keywords.includes(requiredKeyword),
    `manifest.keywords 缺少必需关键词: ${requiredKeyword}`,
  );
}

assert.equal(manifest.scripts["vscode:prepublish"], "npm run compile");
assert.equal(manifest.scripts.package, "node scripts/package.js");
assert.equal("build:protected" in manifest.scripts, false);
assert.equal("test:protected" in manifest.scripts, false);
for (const [scriptName, scriptCommand] of Object.entries(manifest.scripts)) {
  assert.equal(
    /build:protected|test:protected|protect-output|package-protected|test-protected/.test(
      scriptCommand,
    ),
    false,
    `manifest.scripts.${scriptName} 不应包含混淆或 protected 构建引用`,
  );
}

const licenseText = fs.readFileSync(path.join(root, "LICENSE"), "utf8");
assert.equal(
  licenseText.includes("MIT License"),
  true,
  "LICENSE 应包含 MIT License 声明",
);
assert.equal(
  licenseText.includes("Copyright (c) 2026 Shawn Martin"),
  true,
  "LICENSE 应包含正确的版权年份与持有人",
);
assert.equal(
  licenseText.includes("Rights reserved"),
  false,
  "LICENSE 不应保留临时 Rights reserved 占位声明",
);

const views = manifest.contributes.views;
assert.deepEqual(Object.keys(views).sort(), [
  "caplexplorer-container",
  "caplexplorer-references-container",
]);
assert.deepEqual(
  views["caplexplorer-container"].map((view) => view.id),
  ["caplexplorer.outline"],
);
assert.deepEqual(
  views["caplexplorer-references-container"].map((view) => view.id),
  ["caplexplorer.references"],
);

const expectedColors = [
  "caplexplorer.color.includes",
  "caplexplorer.color.variables",
  "caplexplorer.color.system",
  "caplexplorer.color.valueObjects",
  "caplexplorer.color.can",
  "caplexplorer.color.diagnostics",
  "caplexplorer.color.mapWindow",
  "caplexplorer.color.testSupport",
  "caplexplorer.color.functions",
  "caplexplorer.color.testFunctions",
  "caplexplorer.color.testCases",
  "caplexplorer.color.testControl",
];
assert.deepEqual(
  manifest.contributes.colors.map((color) => color.id),
  expectedColors,
);

const hiddenPaletteCommands = [
  "caplexplorer.goto",
  "caplexplorer.openInclude",
  "caplexplorer.toggleGroups",
  "caplexplorer.toggleGroupsCollapsed",
  "caplexplorer.openReference",
  "caplexplorer.cancelReferenceSearch",
];
const commandPalette = manifest.contributes.menus.commandPalette;
for (const commandId of hiddenPaletteCommands) {
  const entry = commandPalette.find((item) => item.command === commandId);
  assert.ok(entry, `commandPalette 缺少隐藏规则: ${commandId}`);
  assert.equal(
    entry.when,
    "false",
    `${commandId} 的 commandPalette.when 应为 "false"`,
  );
}

assert.equal(
  manifest.activationEvents.includes(
    "onCommand:caplexplorer.toggleGroupsCollapsed",
  ),
  false,
  "activationEvents 不应包含 onCommand:caplexplorer.toggleGroupsCollapsed",
);

const viewTitle = manifest.contributes.menus["view/title"];
const clearRefButton = viewTitle.find(
  (item) =>
    item.command === "caplexplorer.clearReferences" &&
    item.when === "view == caplexplorer.references",
);
const refreshRefButton = viewTitle.find(
  (item) =>
    item.command === "caplexplorer.refreshReferences" &&
    item.when === "view == caplexplorer.references",
);
assert.ok(clearRefButton, "view/title 缺少 clearReferences 按钮");
assert.equal(clearRefButton.group, "navigation@0");
assert.ok(refreshRefButton, "view/title 缺少 refreshReferences 按钮");
assert.equal(refreshRefButton.group, "navigation@1");

const iconPaths = [
  manifest.icon,
  ...Object.values(manifest.contributes.viewsContainers)
    .flat()
    .map((container) => container.icon),
];
for (const iconPath of iconPaths) {
  assert.ok(
    iconPath && fs.existsSync(path.join(root, iconPath)),
    `package.json 引用的图标文件不存在: ${iconPath}`,
  );
}

const extensionSource = fs.readFileSync(
  path.join(root, "src", "extension.ts"),
  "utf8",
);
const extensionId = `${manifest.publisher}.${manifest.name}`;
assert.equal(
  extensionSource.includes(extensionId),
  true,
  "src/extension.ts 应使用当前发布者扩展 ID",
);
assert.equal(
  /@ext:[a-z0-9-]+\.[a-z0-9-]+/i.test(
    extensionSource.replaceAll(`@ext:${extensionId}`, ""),
  ),
  false,
  "src/extension.ts 不应硬编码其他扩展 ID",
);
const registeredCommands = new Set(
  Array.from(
    extensionSource.matchAll(
      /register(?:TextEditor)?Command\(\s*"([^"]+)"/g,
    ),
    (match) => match[1],
  ),
);
const declaredCommands = manifest.contributes.commands.map(
  (item) => item.command,
);
assert.equal(declaredCommands.length, 19);
for (const commandId of declaredCommands) {
  assert.ok(
    registeredCommands.has(commandId),
    `src/extension.ts 未找到命令注册: ${commandId}`,
  );
}

console.log("Manifest and VSIX boundary regression tests passed.");
