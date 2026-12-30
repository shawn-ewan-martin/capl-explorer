const childProcess = require("child_process");
const fs = require("fs");
const path = require("path");

const rootDirectory = path.resolve(__dirname, "..");
const outputDirectory = path.join(rootDirectory, "out");
const packageJson = JSON.parse(
  fs.readFileSync(path.join(rootDirectory, "package.json"), "utf8"),
);
const vsceCommand = path.join(
  rootDirectory,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "vsce.cmd" : "vsce",
);
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const publishDirectory = path.join(rootDirectory, "publish");
const archivePath = path.join(
  publishDirectory,
  `${packageJson.name}-${packageJson.version}.vsix`,
);
const archiveExistedBeforePackaging = fs.existsSync(archivePath);

function run(command, args, options = {}) {
  const result = childProcess.spawnSync(command, args, {
    cwd: rootDirectory,
    shell:
      process.platform === "win32" && command.toLowerCase().endsWith(".cmd"),
    stdio: "inherit",
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `${path.basename(command)} failed with exit code ${result.status}`,
    );
}

function collectJsFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return collectJsFiles(entryPath);
    }
    return entry.name.endsWith(".js") ? [entryPath] : [];
  });
}

function verifyUnobfuscatedOutput() {
  if (!fs.existsSync(outputDirectory)) {
    throw new Error(`Compiled output directory not found: ${outputDirectory}`);
  }
  const jsFiles = collectJsFiles(outputDirectory);
  if (jsFiles.length === 0) {
    throw new Error("Compiled output contains no JS files");
  }
  for (const file of jsFiles) {
    const content = fs.readFileSync(file, "utf8");
    if (content.includes("inflateRawSync")) {
      throw new Error(
        `Compiled JS file contains obfuscation marker: ${path.relative(rootDirectory, file)}`,
      );
    }
  }
}

function verifyArchive() {
  if (!fs.existsSync(archivePath))
    throw new Error(`Expected VSIX was not created: ${archivePath}`);

  const [listCommand, listArgs] =
    process.platform === "win32"
      ? ["tar.exe", ["-tf", archivePath]]
      : process.platform === "darwin"
        ? ["tar", ["-tf", archivePath]]
        : ["unzip", ["-Z1", archivePath]];
  const listing = childProcess.spawnSync(listCommand, listArgs, {
    cwd: rootDirectory,
    encoding: "utf8",
  });
  if (listing.error || listing.status !== 0)
    throw new Error(`Unable to inspect VSIX contents with ${listCommand}`);

  const entries = listing.stdout.split(/\r?\n/).filter(Boolean);
  const allowed = [
    /^\[Content_Types\]\.xml$/,
    /^extension\.vsixmanifest$/,
    /^extension\/(?:README(?:\.zh-CN|\.de)?|CHANGELOG)\.md$/,
    /^extension\/LICENSE\.txt$/,
    /^extension\/package\.json$/,
    /^extension\/package\.nls(?:\.zh-cn|\.de)?\.json$/,
    /^extension\/l10n\/bundle\.l10n(?:\.zh-cn|\.de)?\.json$/,
    /^extension\/media\/[^/]+$/,
    /^extension\/out\/(?:[^/]+\/)*[^/]+\.js$/,
  ];
  const unexpected = entries.filter(
    (entry) => !allowed.some((pattern) => pattern.test(entry)),
  );
  if (unexpected.length > 0)
    throw new Error(`VSIX contains unexpected files: ${unexpected.join(", ")}`);

  const required = [
    "extension/package.json",
    "extension/out/extension.js",
    "extension/README.md",
    "extension/README.zh-CN.md",
    "extension/README.de.md",
    ...["", ".zh-cn", ".de"].flatMap((locale) => [
      `extension/package.nls${locale}.json`,
      `extension/l10n/bundle.l10n${locale}.json`,
    ]),
    "extension/CHANGELOG.md",
    "extension/LICENSE.txt",
    "extension/media/icon.png",
    "extension/media/activitybar.svg",
    "extension/media/reference-activitybar.svg",
    "extension/media/dot.svg",
  ];
  const entrySet = new Set(entries);
  const missing = required.filter((entry) => !entrySet.has(entry));
  if (missing.length > 0)
    throw new Error(`VSIX is missing required files: ${missing.join(", ")}`);
}

try {
  fs.mkdirSync(publishDirectory, { recursive: true });
  run(npmCommand, ["run", "test"]);
  verifyUnobfuscatedOutput();
  run(vsceCommand, ["package", "--out", archivePath]);
  verifyUnobfuscatedOutput();
  verifyArchive();
} catch (error) {
  if (!archiveExistedBeforePackaging && fs.existsSync(archivePath)) {
    fs.unlinkSync(archivePath);
  }
  throw error;
}
