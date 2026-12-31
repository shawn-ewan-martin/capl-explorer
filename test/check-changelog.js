const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  evaluateChangelogPolicy,
  isValidCalendarDate,
  normalizeEntryText,
} = require("../scripts/check-changelog.js");

const SCRIPT_PATH = path.resolve(__dirname, "..", "scripts", "check-changelog.js");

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
  const base = "# Changelog\n\n## 1.3.0 - 2026-12-30\n\n- Initial release.\n";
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

// 4. Duplicate or malformed version headings, invalid dates, and empty package version hard-fail.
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
    headVersion: "",
  });
  assert.equal(res.errors.length, 4);
  assert.equal(isValidCalendarDate("2026-02-30"), false);
  assert.equal(isValidCalendarDate("2026-12-31"), true);
}

// 5. Code fences cannot forge version headings; preamble text, ### subheadings, and wrapped multi-line bullets are all checked.
{
  const fencedOnly = [
    "# Changelog",
    "",
    "```markdown",
    "## 1.3.1 - 2026-12-31",
    "```",
  ].join("\n");
  const resFence = evaluateChangelogPolicy({
    headChangelog: fencedOnly,
    headVersion: "1.3.1",
    releaseMode: true,
  });
  assert.ok(
    resFence.errors.some((e) => e.message.includes("at least one release heading")),
  );

  const preambleOidc = [
    "# Changelog",
    "",
    "Switched to Trusted Publishing (OIDC).",
    "",
    "## 1.3.1 - 2026-12-31",
    "",
    "- Enlarge icon.",
  ].join("\n");
  const resPreamble = evaluateChangelogPolicy({
    headChangelog: preambleOidc,
    headVersion: "1.3.1",
    releaseMode: true,
  });
  assert.equal(resPreamble.errors.length, 1);
  assert.match(resPreamble.errors[0].message, /OIDC \/ Trusted Publishing/);

  const subheadingAndWrapped = [
    "# Changelog",
    "",
    "## 1.3.1 - 2026-12-31",
    "",
    "### GitHub Actions updates",
    "",
    "- Updated publishing",
    "  workflow for release.",
  ].join("\n");
  const resWrapped = evaluateChangelogPolicy({
    headChangelog: subheadingAndWrapped,
    headVersion: "1.3.1",
    releaseMode: true,
  });
  assert.equal(resWrapped.errors.length, 2);

  const clean = "# Changelog\n\n## 1.3.1 - 2026-12-31\n\n- Enlarge icon.";
  const forbiddenHeading = "# Switch Marketplace publishing to Trusted Publishing (OIDC)";
  const headChangelog = `${clean}\n\n${forbiddenHeading}\n`;
  for (const releaseMode of [false, true]) {
    const result = evaluateChangelogPolicy({
      headChangelog,
      baseChangelog: clean,
      headVersion: "1.3.1",
      releaseMode,
    });
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0].line, 7);
    assert.match(result.errors[0].message, /OIDC \/ Trusted Publishing/);
  }
}

// 6. Release mode requires top section to match package.json version (not Unreleased or older).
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

// 7. CAPL domain terms (including "CAPL test suite") and link URLs containing "oidc" must NOT false-fail.
{
  const base = "# Changelog\n\n## 1.3.0 - 2026-12-30\n\n- Initial release.\n";
  const head = [
    "# Changelog",
    "",
    "## 1.3.1 - 2026-12-31",
    "",
    "- Fix navigation to CAPL test suite declarations, `testcase`, `testfunction`, `testControl`, `testSupport`, and `.cin` includes ([details](https://example.com/oidc/123)).",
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

// 8. Moving a forbidden bullet from an old section into a new version section MUST be re-checked and hard-fail.
{
  const base = [
    "# Changelog",
    "",
    "## 1.3.0 - 2026-12-30",
    "",
    "- Switch to Trusted Publishing (OIDC).",
  ].join("\n");
  const head = [
    "# Changelog",
    "",
    "## 1.3.1 - 2026-12-31",
    "",
    "- Switch to Trusted Publishing (OIDC).",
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
    changedFiles: ["CHANGELOG.md", "package.json"],
  });
  assert.equal(res.errors.length, 1);
  assert.match(res.errors[0].message, /OIDC \/ Trusted Publishing/);
}

// 9. Link target or whitespace-only edits within the SAME section do not re-trigger checks.
{
  assert.equal(
    normalizeEntryText("- Fix [foo](https://a.example/1)   bar"),
    normalizeEntryText("  * Fix [foo](https://b.example/2) bar"),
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

// 10. Broad terms, removed historical sections, and path mismatches produce soft warnings only.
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
    "- Improve German translation for the outline view.",
  ].join("\n");

  const res = evaluateChangelogPolicy({
    headChangelog: head,
    baseChangelog: base,
    headVersion: "1.3.1",
    baseVersion: "1.3.1",
    changedFiles: ["CHANGELOG.md", "AGENTS.md", ".github/workflows/ci.yml"],
  });
  assert.equal(res.errors.length, 0);
  assert.equal(res.warnings.length, 3);
}

// 11. CLI + real Git integration tests (explicit --head, invalid refs, pull_request base advance, all-zero push before).
{
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "capl-changelog-test-"));
  const git = (args) => {
    const r = childProcess.spawnSync("git", args, {
      cwd: tmpDir,
      encoding: "utf8",
    });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  const runCli = (args, env = {}) =>
    childProcess.spawnSync(process.execPath, [SCRIPT_PATH, "--cwd", tmpDir, ...args], {
      cwd: tmpDir,
      encoding: "utf8",
      env: { ...process.env, GITHUB_EVENT_NAME: "", PR_BASE_SHA: "", PR_HEAD_SHA: "", PUSH_BEFORE_SHA: "", PUSH_AFTER_SHA: "", GITHUB_STEP_SUMMARY: "", ...env },
    });

  try {
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);

    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ name: "demo", version: "1.0.0" }, null, 2),
    );
    fs.writeFileSync(
      path.join(tmpDir, "CHANGELOG.md"),
      "# Changelog\n\n## 1.0.0 - 2026-12-30\n\n- Initial feature.\n",
    );
    git(["add", "."]);
    git(["commit", "-m", "base"]);
    const baseSha = git(["rev-parse", "HEAD"]);

    // Feature branch adds a forbidden OIDC bullet.
    git(["checkout", "-b", "feat"]);
    fs.writeFileSync(
      path.join(tmpDir, "CHANGELOG.md"),
      "# Changelog\n\n## 1.0.0 - 2026-12-30\n\n- Initial feature.\n- Switch to Trusted Publishing (OIDC).\n",
    );
    git(["add", "CHANGELOG.md"]);
    git(["commit", "-m", "bad changelog"]);
    const badHeadSha = git(["rev-parse", "HEAD"]);

    // Switch back to clean main working tree; explicit --head badHeadSha MUST still inspect badHeadSha and fail!
    git(["checkout", "main"]);
    const resExplicitHead = runCli(["--base", baseSha, "--head", badHeadSha]);
    assert.equal(resExplicitHead.status, 1, "explicit --head must read from git commit, not working tree");
    assert.match(resExplicitHead.stderr, /OIDC \/ Trusted Publishing/);

    // Invalid --base must fail loudly instead of silently degrading.
    const resInvalidBase = runCli(["--base", "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"]);
    assert.equal(resInvalidBase.status, 1, "invalid --base must fail with exit 1");

    // pull_request event with invalid PR_BASE_SHA must fail loudly.
    const resInvalidPr = runCli([], {
      GITHUB_EVENT_NAME: "pull_request",
      PR_BASE_SHA: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
      PR_HEAD_SHA: baseSha,
    });
    assert.equal(resInvalidPr.status, 1, "invalid PR_BASE_SHA must fail with exit 1");

    // push event with all-zero PUSH_BEFORE_SHA runs full-file mode and passes on clean main.
    const resZeroPush = runCli([], {
      GITHUB_EVENT_NAME: "push",
      PUSH_BEFORE_SHA: "0000000000000000000000000000000000000000",
      PUSH_AFTER_SHA: baseSha,
    });
    assert.equal(resZeroPush.status, 0, "all-zero PUSH_BEFORE_SHA should pass on clean repo");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

console.log("CHANGELOG policy unit and CLI integration tests passed.");
