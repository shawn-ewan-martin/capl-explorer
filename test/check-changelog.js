const assert = require("node:assert/strict");
const {
  evaluateChangelogPolicy,
  isValidCalendarDate,
  normalizeEntryLine,
} = require("../scripts/check-changelog.js");

// 1. Clean user-facing changelog passes with 0 errors and 0 warnings.
{
  const clean = [
    "# Changelog",
    "",
    "## 1.3.1 - 2026-12-31",
    "",
    "- Fix duplicate `TreeItem.id` collisions for multiple symbols declared on the same line.",
    "- Enlarge extension icon foreground proportion for improved legibility at small sizes.",
  ].join("\n");

  const res = evaluateChangelogPolicy({
    headChangelog: clean,
    headVersion: "1.3.1",
    releaseMode: true,
  });
  assert.equal(res.errors.length, 0);
  assert.equal(res.warnings.length, 0);
}

// 2. Historical ad86f57 mixed bullet must hard-fail on internal phrases.
{
  const base = [
    "# Changelog",
    "",
    "## 1.3.0 - 2026-12-30",
    "",
    "- Initial release.",
  ].join("\n");
  const head = [
    "# Changelog",
    "",
    "## 1.3.1 - 2026-12-31",
    "",
    "- Enlarge extension icon foreground proportion for improved legibility at small sizes, translate changelog to English (1.3.0+), and switch Marketplace publishing workflow to Trusted Publishing (OIDC).",
    "",
    "## 1.3.0 - 2026-12-30",
    "",
    "- Initial release.",
  ].join("\n");

  const res = evaluateChangelogPolicy({
    headChangelog: head,
    baseChangelog: base,
    headVersion: "1.3.1",
    baseVersion: "1.3.0",
    changedFiles: ["CHANGELOG.md", "package.json", "media/icon.png"],
  });
  assert.equal(res.errors.length, 1);
  assert.match(res.errors[0].message, /OIDC \/ Trusted Publishing/);
  assert.match(res.errors[0].message, /changelog translation or policy tooling/);
}

// 3. Version bump in package.json without matching CHANGELOG section hard-fails.
{
  const base = "# Changelog\n\n## 1.3.0 - 2026-12-30\n\n- Initial release.\n";
  const res = evaluateChangelogPolicy({
    headChangelog: base,
    baseChangelog: base,
    headVersion: "1.3.1",
    baseVersion: "1.3.0",
    changedFiles: ["package.json"],
  });
  assert.equal(res.errors.length, 1);
  assert.match(res.errors[0].message, /missing a '## 1\.3\.1 - YYYY-MM-DD' section/);
}

// 4. Duplicate or malformed version headings and invalid calendar dates hard-fail.
{
  const malformed = [
    "# Changelog",
    "",
    "## v1.3.1",
    "",
    "- Bad heading format.",
    "",
    "## 1.3.0 - 2026-02-30",
    "",
    "- Invalid calendar date.",
    "",
    "## 1.3.0 - 2026-12-30",
    "",
    "- Duplicate version.",
  ].join("\n");

  const res = evaluateChangelogPolicy({
    headChangelog: malformed,
    headVersion: "1.3.1",
  });
  assert.equal(res.errors.length, 3);
  assert.equal(isValidCalendarDate("2026-02-30"), false);
  assert.equal(isValidCalendarDate("2026-12-31"), true);
}

// 5. Release mode requires top section to match package.json version (not Unreleased or older).
{
  const unreleasedTop = [
    "# Changelog",
    "",
    "## Unreleased",
    "",
    "- Pending feature.",
    "",
    "## 1.3.1 - 2026-12-31",
    "",
    "- Released fix.",
  ].join("\n");

  const res = evaluateChangelogPolicy({
    headChangelog: unreleasedTop,
    headVersion: "1.3.1",
    releaseMode: true,
  });
  assert.equal(res.errors.length, 1);
  assert.match(res.errors[0].message, /Top CHANGELOG\.md section must be/);
}

// 6. CAPL domain terms (testcase, testfunction, testControl, testSupport, .cin) must NOT trigger warnings.
{
  const base = "# Changelog\n\n## 1.3.0 - 2026-12-30\n\n- Initial release.\n";
  const head = [
    "# Changelog",
    "",
    "## 1.3.1 - 2026-12-31",
    "",
    "- Fix parsing of `testcase`, `testfunction`, `testControl`, `testSupport`, test cases, test functions, and `.cin` include files.",
    "",
    "## 1.3.0 - 2026-12-30",
    "",
    "- Initial release.",
  ].join("\n");

  const res = evaluateChangelogPolicy({
    headChangelog: head,
    baseChangelog: base,
    headVersion: "1.3.1",
    baseVersion: "1.3.0",
    changedFiles: ["CHANGELOG.md", "package.json", "src/parser.ts"],
  });
  assert.equal(res.errors.length, 0);
  assert.equal(res.warnings.length, 0);
}

// 7. Broad ambiguous terms trigger soft warnings only (not hard errors).
{
  const base = "# Changelog\n\n## 1.3.0 - 2026-12-30\n\n- Initial release.\n";
  const head = [
    "# Changelog",
    "",
    "## 1.3.1 - 2026-12-31",
    "",
    "- Improve German translation for the outline view.",
    "",
    "## 1.3.0 - 2026-12-30",
    "",
    "- Initial release.",
  ].join("\n");

  const res = evaluateChangelogPolicy({
    headChangelog: head,
    baseChangelog: base,
    headVersion: "1.3.1",
    baseVersion: "1.3.0",
    changedFiles: ["CHANGELOG.md", "package.json", "l10n/bundle.l10n.de.json"],
  });
  assert.equal(res.errors.length, 0);
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0].message, /translate\/translation/);
}

// 8. Link target or whitespace-only edits do not re-trigger checks on unchanged bullets.
{
  assert.equal(
    normalizeEntryLine("- Fix [foo](https://a.example/1)   bar"),
    normalizeEntryLine("  * Fix [foo](https://b.example/2) bar"),
  );
  const base = [
    "# Changelog",
    "",
    "## 1.3.0 - 2026-12-30",
    "",
    "- Legacy note mentioning [OIDC](https://old.example).",
  ].join("\n");
  const head = [
    "# Changelog",
    "",
    "## 1.3.0 - 2026-12-30",
    "",
    "  - Legacy note mentioning [OIDC](https://new.example).",
  ].join("\n");

  const res = evaluateChangelogPolicy({
    headChangelog: head,
    baseChangelog: base,
    headVersion: "1.3.0",
    baseVersion: "1.3.0",
    changedFiles: ["CHANGELOG.md"],
  });
  assert.equal(res.errors.length, 0);
}

// 9. Removing historical section + internal-only paths produce soft warnings, not errors.
{
  const base = [
    "# Changelog",
    "",
    "## 1.3.1 - 2026-12-31",
    "",
    "- Enlarge icon.",
    "",
    "## 1.3.0 - 2026-12-30",
    "",
    "- Old entry.",
  ].join("\n");
  const head = [
    "# Changelog",
    "",
    "## 1.3.1 - 2026-12-31",
    "",
    "- Enlarge icon.",
  ].join("\n");

  const res = evaluateChangelogPolicy({
    headChangelog: head,
    baseChangelog: base,
    headVersion: "1.3.1",
    baseVersion: "1.3.1",
    changedFiles: ["CHANGELOG.md", "AGENTS.md", ".github/workflows/ci.yml"],
  });
  assert.equal(res.errors.length, 0);
  assert.equal(res.warnings.length, 2);
  assert.ok(
    res.warnings.some((w) => w.message.includes("Removed historical")),
  );
  assert.ok(
    res.warnings.some((w) => w.message.includes("Only internal/governance")),
  );
}

// 10. User-facing path changed without CHANGELOG update produces soft warning only.
{
  const base = "# Changelog\n\n## 1.3.1 - 2026-12-31\n\n- Enlarge icon.\n";
  const res = evaluateChangelogPolicy({
    headChangelog: base,
    baseChangelog: base,
    headVersion: "1.3.1",
    baseVersion: "1.3.1",
    changedFiles: ["src/parser.ts"],
  });
  assert.equal(res.errors.length, 0);
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0].message, /User-facing files/);
}

console.log("CHANGELOG policy unit tests passed.");
