#!/usr/bin/env node
"use strict";

const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const ROOT_DIR = path.resolve(__dirname, "..");
const CHANGELOG_FILE = "CHANGELOG.md";
const PACKAGE_JSON_FILE = "package.json";

const VERSION_HEADING_RE =
  /^## (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?) - (\d{4}-\d{2}-\d{2})$/;
const UNRELEASED_HEADING_RE = /^## Unreleased$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const LIST_ITEM_RE = /^\s*[-*+]\s+/;

// Narrow, high-confidence internal/process phrases that must never appear in user-facing CHANGELOG visible text.
const HARD_INTERNAL_PATTERNS = [
  {
    label: "OIDC / Trusted Publishing",
    pattern: /\b(?:trusted\s+publishing|oidc)\b/i,
  },
  {
    label: "GitHub Actions / workflow trigger",
    pattern: /\b(?:github\s+actions?|workflow_dispatch)\b/i,
  },
  {
    label: "CI/CD or publishing workflow",
    pattern:
      /\b(?:publishing|publish|release|ci|cd)\s+workflow\b|\b(?:ci|cd)\s+(?:pipeline|job|check|config|configuration)\b/i,
  },
  {
    label: "changelog translation or policy tooling",
    pattern:
      /\btranslate(?:d|s|ing)?\s+(?:the\s+)?changelog\b|\bchangelog\s+(?:policy|check|lint|script|translation)\b/i,
  },
  {
    label: "repository governance / branch protection",
    pattern:
      /\b(?:branch\s+protection|ruleset|agents\.md)\b|\b(?:pull\s+request|pr)\s+template\b/i,
  },
  {
    label: "packaging/build/publish scripting",
    pattern:
      /\b(?:packaging|package|build)\s+(?:script|flow|pipeline)\b|\bvsce\s+publish\b/i,
  },
  {
    label: "internal test infrastructure",
    pattern:
      /\b(?:regression|unit)\s+tests?\b|\btest\s+(?:harness|infrastructure)\b/i,
  },
];

// Broad/ambiguous internal terms that produce soft warnings for human review.
const SOFT_INTERNAL_PATTERNS = [
  {
    label: "publish/release/marketplace/VSIX",
    pattern: /\b(?:publish|publishing|release|marketplace|vsix)\b/i,
  },
  {
    label: "workflow/CI/CD/pipeline",
    pattern: /\b(?:workflows?|ci|cd|pipeline)\b/i,
  },
  {
    label: "translate/translation",
    pattern: /\b(?:translate|translated|translating|translation)\b/i,
  },
  {
    label: "refactor/metadata/script/test",
    pattern: /\b(?:refactor|refactoring|metadata|scripts?|tests?|testing)\b/i,
  },
];

// CAPL domain terms protected from broad soft-warning matches (e.g. testcase, testfunction, .cin).
const CAPL_PROTECTED_TERMS = [
  /\bcaplexplorer\.[a-zA-Z0-9._-]+\b/gi,
  /\btest\s+(?:case|cases|function|functions|control|support|module|modules|suite|suites)\b/gi,
  /\btest(?:case|cases|function|functions|control|support)s?\b/gi,
  /\.cin\b/gi,
];

function isValidCalendarDate(dateStr) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function stripMarkdownLinkTargets(text) {
  return text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
}

function normalizeEntryText(text) {
  return stripMarkdownLinkTargets(text)
    .replace(/^\s*[-*+]\s+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function toVisibleText(text) {
  return stripMarkdownLinkTargets(text)
    .replace(/^\s*[-*+]\s+/, "")
    .replace(/^#{1,6}\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function maskCaplDomainTerms(text) {
  let masked = text;
  for (const pattern of CAPL_PROTECTED_TERMS) {
    masked = masked.replace(pattern, " ");
  }
  return masked;
}

function parseChangelog(content) {
  const lines = content.split(/\r?\n/);
  const sections = [];
  const preambleEntries = [];
  const errors = [];
  const seenVersions = new Set();

  let currentSection = null;
  let activeEntry = null;
  let fenceChar = null;
  let fenceLen = 0;

  function flushEntry() {
    if (!activeEntry) return;
    const combined = activeEntry.lines.join(" ");
    const visible = toVisibleText(combined);
    const entryObj = {
      line: activeEntry.line,
      text: visible,
      normalized: normalizeEntryText(combined),
    };
    if (entryObj.normalized.length > 0) {
      if (activeEntry.section) {
        activeEntry.section.entries.push(entryObj);
      } else {
        preambleEntries.push(entryObj);
      }
    }
    activeEntry = null;
  }

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    // Handle fenced code blocks so headings inside ``` or ~~~ are never treated as release sections.
    const fenceMatch = FENCE_RE.exec(rawLine);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const ch = marker[0];
      const len = marker.length;
      if (fenceChar === null) {
        flushEntry();
        fenceChar = ch;
        fenceLen = len;
        continue;
      } else if (
        ch === fenceChar &&
        len >= fenceLen &&
        trimmed.slice(len).trim().length === 0
      ) {
        fenceChar = null;
        fenceLen = 0;
        continue;
      }
    }

    if (fenceChar !== null) {
      // Code block content is still visible text in CHANGELOG.md; record it as an entry so forbidden phrases cannot hide in code fences.
      if (trimmed.length > 0) {
        const entryObj = {
          line: lineNum,
          text: trimmed,
          normalized: normalizeEntryText(trimmed),
        };
        if (currentSection) {
          currentSection.entries.push(entryObj);
        } else {
          preambleEntries.push(entryObj);
        }
      }
      continue;
    }

    if (trimmed.length === 0) {
      flushEntry();
      continue;
    }

    // Level-1 heading (# Changelog) is allowed as document title; flush any pending entry.
    if (/^#\s+/.test(trimmed) || trimmed === "#") {
      flushEntry();
      continue;
    }

    // Level-2 heading (## ...) starts a version section.
    if (/^##(?:\s+|$)/.test(trimmed)) {
      flushEntry();

      if (UNRELEASED_HEADING_RE.test(trimmed)) {
        if (seenVersions.has("Unreleased")) {
          errors.push({
            line: lineNum,
            message: "Duplicate '## Unreleased' heading in CHANGELOG.md.",
          });
        }
        seenVersions.add("Unreleased");
        currentSection = {
          version: "Unreleased",
          date: null,
          isUnreleased: true,
          line: lineNum,
          entries: [],
        };
        sections.push(currentSection);
        continue;
      }

      const match = VERSION_HEADING_RE.exec(trimmed);
      if (!match) {
        errors.push({
          line: lineNum,
          message: `Invalid version heading '${trimmed}'. Expected '## X.Y.Z - YYYY-MM-DD' (or '## Unreleased').`,
        });
        currentSection = {
          version: null,
          date: null,
          isUnreleased: false,
          line: lineNum,
          entries: [],
        };
        sections.push(currentSection);
        continue;
      }

      const [, version, date] = match;
      if (!isValidCalendarDate(date)) {
        errors.push({
          line: lineNum,
          message: `Invalid calendar date '${date}' in heading '${trimmed}'.`,
        });
      }
      if (seenVersions.has(version)) {
        errors.push({
          line: lineNum,
          message: `Duplicate version heading '${version}' in CHANGELOG.md.`,
        });
      }
      seenVersions.add(version);
      currentSection = {
        version,
        date,
        isUnreleased: false,
        line: lineNum,
        entries: [],
      };
      sections.push(currentSection);
      continue;
    }

    // Level-3+ subheadings (### ...) are visible text and must be checked as standalone entries.
    if (/^#{3,6}\s+/.test(trimmed)) {
      flushEntry();
      const entryObj = {
        line: lineNum,
        text: toVisibleText(trimmed),
        normalized: normalizeEntryText(toVisibleText(trimmed)),
      };
      if (currentSection) {
        currentSection.entries.push(entryObj);
      } else {
        preambleEntries.push(entryObj);
      }
      continue;
    }

    // List item starts a new logical entry; continuation lines append to the active entry.
    if (LIST_ITEM_RE.test(rawLine)) {
      flushEntry();
      activeEntry = {
        line: lineNum,
        section: currentSection,
        lines: [rawLine],
      };
    } else if (activeEntry) {
      activeEntry.lines.push(rawLine);
    } else {
      activeEntry = {
        line: lineNum,
        section: currentSection,
        lines: [rawLine],
      };
    }
  }

  flushEntry();

  const validReleaseSections = sections.filter(
    (s) => s.version && !s.isUnreleased,
  );
  if (validReleaseSections.length === 0) {
    errors.push({
      line: 1,
      message:
        "CHANGELOG.md must contain at least one release heading (e.g. '## 1.3.1 - 2026-12-31').",
    });
  }

  return { sections, preambleEntries, errors };
}

function isInternalPath(filePath) {
  const p = filePath.replace(/\\/g, "/");
  return (
    p.startsWith(".github/") ||
    p.startsWith("scripts/") ||
    p.startsWith("test/") ||
    p === "AGENTS.md" ||
    p === ".gitignore" ||
    p === "tsconfig.json" ||
    p === "package-lock.json"
  );
}

function isUserFacingPath(filePath) {
  const p = filePath.replace(/\\/g, "/");
  return (
    p.startsWith("src/") ||
    p.startsWith("media/") ||
    p.startsWith("l10n/") ||
    /^package\.nls(?:\.[^/]+)?\.json$/.test(p)
  );
}

function diffSectionEntries(headParsed, baseParsed) {
  const baseBySection = new Map();
  for (const section of baseParsed.sections) {
    if (!section.version) continue;
    const counts = new Map();
    for (const entry of section.entries) {
      counts.set(entry.normalized, (counts.get(entry.normalized) || 0) + 1);
    }
    baseBySection.set(section.version, counts);
  }

  const basePreambleCounts = new Map();
  for (const entry of baseParsed.preambleEntries) {
    basePreambleCounts.set(
      entry.normalized,
      (basePreambleCounts.get(entry.normalized) || 0) + 1,
    );
  }

  const addedOrChanged = [];

  for (const entry of headParsed.preambleEntries) {
    const remaining = basePreambleCounts.get(entry.normalized) || 0;
    if (remaining > 0) {
      basePreambleCounts.set(entry.normalized, remaining - 1);
    } else {
      addedOrChanged.push(entry);
    }
  }

  for (const section of headParsed.sections) {
    const baseCounts = section.version
      ? baseBySection.get(section.version)
      : null;
    for (const entry of section.entries) {
      const remaining = baseCounts ? baseCounts.get(entry.normalized) || 0 : 0;
      if (remaining > 0) {
        baseCounts.set(entry.normalized, remaining - 1);
      } else {
        addedOrChanged.push(entry);
      }
    }
  }

  return addedOrChanged;
}

function evaluateChangelogPolicy(options) {
  const {
    headChangelog,
    baseChangelog = null,
    headVersion,
    baseVersion = null,
    changedFiles = null,
    releaseMode = false,
  } = options;

  const errors = [];
  const warnings = [];

  if (typeof headVersion !== "string" || headVersion.trim().length === 0) {
    errors.push({
      line: 1,
      message: "package.json version is missing or empty.",
    });
  }

  if (typeof headChangelog !== "string" || headChangelog.trim().length === 0) {
    errors.push({
      line: 1,
      message: "CHANGELOG.md is missing or empty.",
    });
    return { errors, warnings };
  }

  const headParsed = parseChangelog(headChangelog);
  errors.push(...headParsed.errors);

  const validReleaseSections = headParsed.sections.filter(
    (s) => s.version && !s.isUnreleased,
  );
  const versionSet = new Set(validReleaseSections.map((s) => s.version));

  if (releaseMode) {
    if (headVersion && headParsed.sections.length > 0) {
      const top = headParsed.sections[0];
      if (top.isUnreleased || top.version !== headVersion) {
        errors.push({
          line: top.line,
          message: `Top CHANGELOG.md section must be '## ${headVersion} - YYYY-MM-DD' for release ${headVersion} (found '${top.version || "invalid"}').`,
        });
      }
    }
  } else if (baseVersion && headVersion && baseVersion !== headVersion) {
    if (!versionSet.has(headVersion)) {
      errors.push({
        line: 1,
        message: `package.json version changed (${baseVersion} -> ${headVersion}), but CHANGELOG.md is missing a '## ${headVersion} - YYYY-MM-DD' section.`,
      });
    }
  }

  // Determine which entries to scan for internal-operation phrases.
  let entriesToScan = [];
  if (releaseMode) {
    const releaseSection = validReleaseSections.find(
      (s) => s.version === headVersion,
    );
    // Scan preamble text plus the release section so forbidden phrases cannot hide above the top heading.
    entriesToScan = [
      ...headParsed.preambleEntries,
      ...(releaseSection ? releaseSection.entries : []),
    ];
  } else if (typeof baseChangelog === "string") {
    const baseParsed = parseChangelog(baseChangelog);
    entriesToScan = diffSectionEntries(headParsed, baseParsed);

    // Soft warning: removed entire historical version sections.
    const removedVersions = baseParsed.sections
      .filter((s) => s.version && !s.isUnreleased && !versionSet.has(s.version))
      .map((s) => s.version);
    if (removedVersions.length > 0) {
      warnings.push({
        line: 1,
        message: `Removed historical CHANGELOG.md section(s): ${removedVersions.join(", ")}. Document the reason in the PR description.`,
      });
    }
  } else {
    entriesToScan = [
      ...headParsed.preambleEntries,
      ...headParsed.sections.flatMap((s) => s.entries),
    ];
  }

  for (const entry of entriesToScan) {
    const hardMatches = HARD_INTERNAL_PATTERNS.filter((rule) =>
      rule.pattern.test(entry.text),
    );
    if (hardMatches.length > 0) {
      const labels = hardMatches.map((m) => m.label).join(", ");
      errors.push({
        line: entry.line,
        message: `CHANGELOG entry mentions forbidden internal/process topic (${labels}). Keep CHANGELOG.md strictly user-observable.`,
      });
      continue;
    }

    const masked = maskCaplDomainTerms(entry.text);
    const softMatches = SOFT_INTERNAL_PATTERNS.filter((rule) =>
      rule.pattern.test(masked),
    );
    if (softMatches.length > 0) {
      const labels = softMatches.map((m) => m.label).join(", ");
      warnings.push({
        line: entry.line,
        message: `CHANGELOG entry contains potentially internal term(s) (${labels}). Confirm this describes a user-observable change.`,
      });
    }
  }

  // Soft warnings for path vs CHANGELOG mismatch in PR/push diff mode.
  if (!releaseMode && Array.isArray(changedFiles) && changedFiles.length > 0) {
    const changelogChanged = changedFiles.includes(CHANGELOG_FILE);
    const nonChangelogFiles = changedFiles.filter((f) => f !== CHANGELOG_FILE);
    const hasUserFacingChange = nonChangelogFiles.some(isUserFacingPath);
    const allNonChangelogInternal =
      nonChangelogFiles.length > 0 && nonChangelogFiles.every(isInternalPath);

    if (changelogChanged && allNonChangelogInternal) {
      warnings.push({
        line: 1,
        message:
          "Only internal/governance paths were modified alongside CHANGELOG.md. Confirm CHANGELOG changes reflect user-visible behavior or intentional history cleanup.",
      });
    } else if (!changelogChanged && hasUserFacingChange) {
      warnings.push({
        line: 1,
        message:
          "User-facing files (src/, media/, l10n/, or package.nls*.json) changed without updating CHANGELOG.md. Confirm whether this change is user-visible.",
      });
    }
  }

  return { errors, warnings };
}

function runGit(args, cwd = ROOT_DIR) {
  const result = childProcess.spawnSync("git", args, {
    cwd,
    encoding: "utf8",
  });
  return {
    ok: !result.error && result.status === 0,
    stdout: result.stdout || "",
    stderr: result.stderr || (result.error ? result.error.message : ""),
  };
}

function readGitFile(ref, filePath, cwd = ROOT_DIR) {
  const res = runGit(["show", `${ref}:${filePath}`], cwd);
  return res.ok ? res.stdout : null;
}

function escapeAnnotation(text) {
  return String(text)
    .replace(/%/g, "%25")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
}

function parseCliArgs(argv) {
  const opts = {
    releaseMode: false,
    baseRef: null,
    headRef: null,
    cwd: ROOT_DIR,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--release") {
      opts.releaseMode = true;
    } else if (arg === "--base" && i + 1 < argv.length) {
      opts.baseRef = argv[++i];
    } else if (arg === "--head" && i + 1 < argv.length) {
      opts.headRef = argv[++i];
    } else if (arg === "--cwd" && i + 1 < argv.length) {
      opts.cwd = path.resolve(argv[++i]);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/check-changelog.js [--release] [--base <ref>] [--head <ref>] [--cwd <dir>]",
      );
      process.exit(0);
    }
  }
  return opts;
}

function resolveDiffMode(cliOpts, env = process.env) {
  if (cliOpts.releaseMode) {
    return { mode: "release", baseRef: null, headRef: null, requireDiff: false };
  }
  if (cliOpts.baseRef) {
    return {
      mode: "diff",
      baseRef: cliOpts.baseRef,
      headRef: cliOpts.headRef || "HEAD",
      requireDiff: true,
    };
  }

  const eventName = env.GITHUB_EVENT_NAME || "";
  if (eventName === "pull_request") {
    if (!env.PR_BASE_SHA || !env.PR_HEAD_SHA) {
      throw new Error(
        "pull_request event requires PR_BASE_SHA and PR_HEAD_SHA environment variables.",
      );
    }
    const mb = runGit(
      ["merge-base", env.PR_BASE_SHA, env.PR_HEAD_SHA],
      cliOpts.cwd,
    );
    if (!mb.ok || !mb.stdout.trim()) {
      throw new Error(
        `Unable to compute git merge-base for PR (${env.PR_BASE_SHA}..${env.PR_HEAD_SHA}). Ensure actions/checkout uses fetch-depth: 0.`,
      );
    }
    return {
      mode: "diff",
      baseRef: mb.stdout.trim(),
      headRef: env.PR_HEAD_SHA,
      requireDiff: true,
    };
  }

  if (eventName === "push") {
    if (!env.PUSH_BEFORE_SHA || /^0+$/.test(env.PUSH_BEFORE_SHA)) {
      return { mode: "full", baseRef: null, headRef: null, requireDiff: false };
    }
    return {
      mode: "diff",
      baseRef: env.PUSH_BEFORE_SHA,
      headRef: env.PUSH_AFTER_SHA || "HEAD",
      requireDiff: true,
    };
  }

  return { mode: "full", baseRef: null, headRef: cliOpts.headRef, requireDiff: false };
}

function writeStepSummary(result, context) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;

  const lines = [
    "### CHANGELOG Policy Check",
    "",
    `- **Mode**: \`${context.mode}\``,
    `- **Errors**: ${result.errors.length}`,
    `- **Warnings**: ${result.warnings.length}`,
    "",
  ];

  if (result.errors.length > 0) {
    lines.push("#### Errors");
    for (const err of result.errors) {
      lines.push(`- \`${CHANGELOG_FILE}:${err.line}\` — ${err.message}`);
    }
    lines.push("");
  }

  if (result.warnings.length > 0) {
    lines.push("#### Warnings (non-blocking)");
    for (const warn of result.warnings) {
      lines.push(`- \`${CHANGELOG_FILE}:${warn.line}\` — ${warn.message}`);
    }
    lines.push("");
  }

  if (result.errors.length === 0 && result.warnings.length === 0) {
    lines.push("All CHANGELOG policy checks passed with no warnings.");
    lines.push("");
  }

  fs.appendFileSync(summaryPath, lines.join("\n"), "utf8");
}

function main() {
  const cliOpts = parseCliArgs(process.argv.slice(2));
  const cwd = cliOpts.cwd;

  let diffCtx;
  try {
    diffCtx = resolveDiffMode(cliOpts, process.env);
  } catch (err) {
    console.error(`::error::${escapeAnnotation(err.message)}`);
    process.exit(1);
  }

  const { mode, baseRef, headRef, requireDiff } = diffCtx;

  if (requireDiff) {
    const verifyBase = runGit(["rev-parse", "--verify", `${baseRef}^{commit}`], cwd);
    if (!verifyBase.ok) {
      console.error(
        `::error::Base commit '${baseRef}' could not be resolved in git history.`,
      );
      process.exit(1);
    }
    const verifyHead = runGit(["rev-parse", "--verify", `${headRef}^{commit}`], cwd);
    if (!verifyHead.ok) {
      console.error(
        `::error::Head commit '${headRef}' could not be resolved in git history.`,
      );
      process.exit(1);
    }
  }

  // When a specific headRef is used (PR/push/--head), read files from that exact git commit
  // rather than the working tree (which on pull_request is a synthetic merge commit).
  let headChangelog = null;
  let headPkgRaw = null;
  if (headRef) {
    headChangelog = readGitFile(headRef, CHANGELOG_FILE, cwd);
    headPkgRaw = readGitFile(headRef, PACKAGE_JSON_FILE, cwd);
    if (headPkgRaw === null) {
      console.error(
        `::error::Unable to read ${PACKAGE_JSON_FILE} from commit '${headRef}'.`,
      );
      process.exit(1);
    }
  } else {
    const changelogPath = path.join(cwd, CHANGELOG_FILE);
    headChangelog = fs.existsSync(changelogPath)
      ? fs.readFileSync(changelogPath, "utf8")
      : null;
    const pkgPath = path.join(cwd, PACKAGE_JSON_FILE);
    if (!fs.existsSync(pkgPath)) {
      console.error(`::error::${PACKAGE_JSON_FILE} not found in ${cwd}.`);
      process.exit(1);
    }
    headPkgRaw = fs.readFileSync(pkgPath, "utf8");
  }

  let headVersion = "";
  try {
    const headPkg = JSON.parse(headPkgRaw);
    headVersion =
      typeof headPkg.version === "string" ? headPkg.version.trim() : "";
  } catch (err) {
    console.error(
      `::error::Failed to parse ${PACKAGE_JSON_FILE}: ${escapeAnnotation(err.message)}`,
    );
    process.exit(1);
  }

  let baseChangelog = null;
  let baseVersion = null;
  let changedFiles = null;

  if (baseRef) {
    baseChangelog = readGitFile(baseRef, CHANGELOG_FILE, cwd);
    const basePkgRaw = readGitFile(baseRef, PACKAGE_JSON_FILE, cwd);
    if (basePkgRaw === null) {
      console.error(
        `::error::Unable to read ${PACKAGE_JSON_FILE} from base commit '${baseRef}'.`,
      );
      process.exit(1);
    }
    try {
      const parsed = JSON.parse(basePkgRaw);
      baseVersion =
        typeof parsed.version === "string" ? parsed.version.trim() : null;
    } catch (err) {
      console.error(
        `::error::Failed to parse base ${PACKAGE_JSON_FILE}: ${escapeAnnotation(err.message)}`,
      );
      process.exit(1);
    }

    const diffRes = runGit(
      ["diff", "--name-only", "-z", baseRef, headRef || "HEAD"],
      cwd,
    );
    if (!diffRes.ok) {
      console.error(
        `::error::git diff failed for ${baseRef}..${headRef || "HEAD"}: ${escapeAnnotation(diffRes.stderr)}`,
      );
      process.exit(1);
    }
    changedFiles = diffRes.stdout.split("\0").filter(Boolean);
  }

  const result = evaluateChangelogPolicy({
    headChangelog,
    baseChangelog,
    headVersion,
    baseVersion,
    changedFiles,
    releaseMode: mode === "release",
  });

  for (const warn of result.warnings) {
    console.log(
      `::warning file=${CHANGELOG_FILE},line=${warn.line}::${escapeAnnotation(warn.message)}`,
    );
  }
  for (const err of result.errors) {
    console.error(
      `::error file=${CHANGELOG_FILE},line=${err.line}::${escapeAnnotation(err.message)}`,
    );
  }

  writeStepSummary(result, { mode });

  if (result.errors.length > 0) {
    console.error(
      `CHANGELOG policy check failed with ${result.errors.length} error(s) and ${result.warnings.length} warning(s).`,
    );
    process.exit(1);
  }

  console.log(
    `CHANGELOG policy check passed (${result.warnings.length} warning(s)).`,
  );
}

if (require.main === module) {
  main();
}

module.exports = {
  evaluateChangelogPolicy,
  isValidCalendarDate,
  maskCaplDomainTerms,
  normalizeEntryText,
  parseChangelog,
  stripMarkdownLinkTargets,
};
