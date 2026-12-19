import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}

const CLAUDE_PATCH_IDENTITIES = [
  {
    name: "goal-capability-opt-in",
    identityCommit: "60749d07ff50308ef96c5251152a8d4986fe680f",
    upstreamPr: 1245,
    files: ["docs/air-extensions.md", "src/v1/acp-agent.ts", "src/v1/goal-extension.ts"],
    tests: ["src/tests/v1/acp-agent.test.ts"],
  },
  {
    name: "async-tasks-opt-in",
    identityCommit: "3e098c71628cc7d5927ee8a3d794faa433dce12d",
    upstreamPr: null,
    files: [
      "README.md",
      "docs/air-extensions.md",
      "src/async-tasks.ts",
      "src/tool-calls/background.ts",
      "src/v1/acp-agent.ts",
      "src/v1/async-task-stop.ts",
    ],
    tests: ["src/tests/async-tasks.test.ts", "src/tests/v1/acp-agent.test.ts"],
  },
  {
    name: "advisor-tool-results",
    identityCommit: "af55f8bdedebbc951352d68fba44d616cc4908cb",
    upstreamPr: 1247,
    files: ["src/acp-agent.ts"],
    tests: ["src/tests/incomplete-tools.test.ts"],
  },
  {
    name: "context-usage-extension",
    identityCommit: "5cb2ba332cb3809d52cd8101a8f546d560408ece",
    upstreamPr: null,
    files: ["src/v1/acp-agent.ts"],
    tests: ["src/tests/v1/acp-agent.test.ts"],
  },
  {
    name: "neutral-session-index",
    identityCommit: "325c503f05cd7fb9ed98b7a05192b8afb6c8e164",
    upstreamPr: null,
    files: [
      "docs/air-extensions.md",
      "src/session-index/list-subscriptions.ts",
      "src/session-index/meta.ts",
      "src/session-index/service.ts",
      "src/session-index/session-info.ts",
      "src/v1/acp-agent.ts",
      "src/v1/session-index.ts",
    ],
    tests: [
      "src/tests/v1/acp-scenarios.test.ts",
      "src/tests/v1/session-index.test.ts",
      "src/tests/v2/acp-v2.test.ts",
    ],
  },
  {
    name: "settle-at-result",
    identityCommit: "5e5dd2485e577189dee329e860f0f7368bf1de2f",
    upstreamPr: null,
    files: ["src/v1/acp-agent.ts"],
    tests: ["src/tests/v1/acp-agent.test.ts", "src/tests/v2/acp-v2.test.ts"],
  },
  {
    name: "acp-sdk-2-2-0",
    identityCommit: "b464dd4824e8a0716b1948517d1dc6825254ab29",
    upstreamPr: 1491,
    files: ["package-lock.json", "package.json", "src/elicitation.ts"],
    tests: [
      "src/tests/acp-scenarios/harness.ts",
      "src/tests/acp-v2.test.ts",
      "src/tests/elicitation.test.ts",
    ],
  },
  {
    name: "subagent-cwd",
    identityCommit: "7f76bbe6b76c7f4c2aef88918536c83d2e0acfd3",
    upstreamPr: 1496,
    files: [
      "README.md",
      "src/acp-agent.ts",
      "src/native-subagents.ts",
      "src/subagent-history.ts",
      "src/subagent-replay.ts",
    ],
    tests: [
      "src/tests/acp-agent.test.ts",
      "src/tests/acp-v2.test.ts",
      "src/tests/create-session-options.test.ts",
      "src/tests/native-subagents.test.ts",
    ],
  },
  {
    name: "neutral-fork-point",
    identityCommit: "57d8f5f9f6f9f1bc29c1e2d1b96b090fb1943759",
    upstreamPr: null,
    files: [
      "docs/air-extensions.md",
      "src/fork-session.ts",
      "src/v1/acp-agent.ts",
      "src/v2/agent.ts",
    ],
    tests: [
      "src/tests/v1/acp-agent.test.ts",
      "src/tests/v1/fork-session.test.ts",
      "src/tests/v2/acp-v2.test.ts",
    ],
  },
  {
    name: "neutral-diff-patch",
    identityCommit: "02b732ee3e12c65f702a743401af97a334dfce9f",
    upstreamPr: null,
    files: [
      "docs/air-extensions.md",
      "src/diff.ts",
      "src/tool-calls/client-capabilities.ts",
      "src/tool-calls/renderer.ts",
      "src/tool-calls/reporters/file-edit.ts",
      "src/v1/acp-agent.ts",
    ],
    tests: [
      "src/tests/diff-patch.test.ts",
      "src/tests/v1/acp-scenarios.test.ts",
      "src/tests/v2/acp-v2.test.ts",
    ],
  },
  {
    name: "neutral-plan-file",
    identityCommit: "c89808edcdfcddf7fdc6c8a8fd99e6c3532e1c8d",
    upstreamPr: null,
    files: [
      "docs/air-extensions.md",
      "src/exit-plan.ts",
      "src/sdk-to-acp.ts",
      "src/tool-calls/client-capabilities.ts",
      "src/tool-calls/renderer.ts",
      "src/tool-calls/reporters/interaction.ts",
      "src/v1/acp-agent.ts",
    ],
    tests: [
      "src/tests/clear-context-coordinator.test.ts",
      "src/tests/tools.test.ts",
      "src/tests/v1/acp-scenarios.test.ts",
      "src/tests/v1/tool-call-contract.test.ts",
      "src/tests/v2/acp-v2.test.ts",
    ],
  },
  {
    name: "neutral-session-failure",
    identityCommit: "11faafe89f8de72118ce60df09e1ae480c4499bc",
    upstreamPr: null,
    files: [
      "docs/air-extensions.md",
      "src/session-failure-extension.ts",
      "src/tool-calls/client-capabilities.ts",
      "src/v1/acp-agent.ts",
    ],
    tests: [
      "src/tests/v1/acp-agent.test.ts",
      "src/tests/v1/acp-scenarios.test.ts",
      "src/tests/v1/authorization.test.ts",
      "src/tests/v2/acp-v2.test.ts",
    ],
  },
  {
    name: "neutral-agent-file-change-report",
    identityCommit: "48f68190febed509f4fa8d24d62b742430a714e7",
    upstreamPr: null,
    files: [
      "docs/air-extensions.md",
      "src/file-change-audit.ts",
      "src/tool-calls/client-capabilities.ts",
      "src/v1/acp-agent.ts",
    ],
    tests: [
      "src/tests/file-change-audit.test.ts",
      "src/tests/v1/acp-agent.test.ts",
      "src/tests/v1/acp-scenarios.test.ts",
      "src/tests/v1/file-change-audit-integration.test.ts",
      "src/tests/v2/acp-v2.test.ts",
    ],
  },
  {
    name: "neutral-permission-presentation",
    identityCommit: "591bd918a4540fc37f7cfd1d7eae42636bf723f9",
    upstreamPr: null,
    files: [
      "docs/air-extensions.md",
      "src/elicitation.ts",
      "src/permissions/presentation.ts",
      "src/tool-calls/client-capabilities.ts",
      "src/v1/acp-agent.ts",
    ],
    tests: [
      "src/tests/elicitation.test.ts",
      "src/tests/permission-presentation.test.ts",
      "src/tests/v1/acp-agent.test.ts",
      "src/tests/v2/acp-v2.test.ts",
    ],
  },
  {
    name: "neutral-recommended-config-value",
    identityCommit: "6fdbdcc5bbc42124daa06ad60b81f85d7abbe758",
    commit: "6fdbdcc5bbc42124daa06ad60b81f85d7abbe758",
    upstreamPr: null,
    files: [
      "docs/air-extensions.md",
      "src/session-config-options.ts",
      "src/session-model.ts",
      "src/tool-calls/client-capabilities.ts",
      "src/v1/acp-agent.ts",
    ],
    tests: [
      "src/tests/model-presentation.test.ts",
      "src/tests/v1/acp-agent.test.ts",
      "src/tests/v2/acp-v2.test.ts",
    ],
  },
  {
    name: "neutral-command-presentation",
    identityCommit: "f0575103dc41baca51afee91ae9a63f8805412d3",
    commit: "f0575103dc41baca51afee91ae9a63f8805412d3",
    upstreamPr: null,
    files: [
      "docs/air-extensions.md",
      "src/slash-commands.ts",
      "src/tool-calls/client-capabilities.ts",
      "src/v1/acp-agent.ts",
    ],
    tests: ["src/tests/v1/acp-agent.test.ts", "src/tests/v2/acp-v2.test.ts"],
  },
  {
    name: "neutral-load-replay-end",
    identityCommit: "dfb31b948a4a53f6da2feb4d23c2e3eca22193c9",
    commit: "dfb31b948a4a53f6da2feb4d23c2e3eca22193c9",
    upstreamPr: null,
    files: [
      "docs/air-extensions.md",
      "src/tool-calls/client-capabilities.ts",
      "src/v1/acp-agent.ts",
    ],
    tests: [
      "src/tests/v1/acp-agent.test.ts",
      "src/tests/v1/create-session-options.test.ts",
      "src/tests/v2/acp-v2.test.ts",
    ],
  },
  {
    name: "neutral-prompt-suggestions",
    identityCommit: "6f95b38665472c9c6a58a17a68654911cf5b387f",
    commit: "6f95b38665472c9c6a58a17a68654911cf5b387f",
    upstreamPr: null,
    files: [
      "docs/air-extensions.md",
      "src/prompt-suggestions.ts",
      "src/tool-calls/client-capabilities.ts",
      "src/v1/acp-agent.ts",
    ],
    tests: [
      "src/tests/v1/acp-agent.test.ts",
      "src/tests/v1/create-session-options.test.ts",
      "src/tests/v1/prompt-suggestions.test.ts",
      "src/tests/v1/session-doubles.ts",
      "src/tests/v2/acp-v2.test.ts",
    ],
  },
  {
    name: "neutral-session-rewind",
    identityCommit: "7813e3624c27dc192c6425b69e0b943e1dfa8c9f",
    commit: "7813e3624c27dc192c6425b69e0b943e1dfa8c9f",
    upstreamPr: null,
    files: ["docs/air-extensions.md", "src/session-rewind.ts", "src/v1/acp-agent.ts"],
    tests: ["src/tests/v1/session-rewind.test.ts"],
  },
  {
    name: "notice-meta",
    identityCommit: "d1b4188563e6f516e83fad14076d25721eea732d",
    commit: "d1b4188563e6f516e83fad14076d25721eea732d",
    upstreamPr: null,
    files: ["src/mcp-servers.ts", "src/session-notices.ts", "src/v1/acp-agent.ts"],
    tests: [
      "src/tests/mcp-servers.test.ts",
      "src/tests/session-notices.test.ts",
      "src/tests/v1/acp-agent.test.ts",
      "src/tests/v1/create-session-options.test.ts",
    ],
  },
  {
    name: "neutral-session-failure-rate-limit",
    identityCommit: "f35eb858c7754db07a5862cbc1ae3cf9e5af58a7",
    commit: "f35eb858c7754db07a5862cbc1ae3cf9e5af58a7",
    upstreamPr: null,
    files: ["src/session-failure-extension.ts", "src/v1/acp-agent.ts"],
    tests: ["src/tests/v1/acp-agent.test.ts"],
  },
  {
    name: "neutral-reasoning-efforts",
    identityCommit: "c23517c3c2469860556d99406d1998218ebd8bb3",
    commit: "c23517c3c2469860556d99406d1998218ebd8bb3",
    upstreamPr: null,
    files: [
      "src/session-config-options.ts",
      "src/session-effort.ts",
      "src/session-model.ts",
      "src/tool-calls/client-capabilities.ts",
      "src/v1/acp-agent.ts",
    ],
    tests: ["src/tests/v1/create-session-options.test.ts"],
  },
  {
    name: "v1-workflow-progress",
    identityCommit: "9abdf22ed021169ebbe88c5d9bbd672a2ac27ca9",
    commit: "9abdf22ed021169ebbe88c5d9bbd672a2ac27ca9",
    upstreamPr: null,
    files: [
      "docs/air-extensions.md",
      "src/acp-subagents.ts",
      "src/async-tasks.ts",
      "src/v1/acp-agent.ts",
    ],
    tests: ["src/tests/async-tasks.test.ts"],
  },
  {
    name: "neutral-session-writer-guard",
    identityCommit: "c67695333102d548f85d14271b029d84dfbd7572",
    commit: "c67695333102d548f85d14271b029d84dfbd7572",
    upstreamPr: null,
    files: ["docs/air-extensions.md", "src/v1/acp-agent.ts", "src/v1/session-writers.ts"],
    tests: ["src/tests/v1/session-writers.test.ts"],
  },
];

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function validateClaudePatchIdentities(ledger) {
  const patches = ledger?.patches;
  const valid =
    Array.isArray(patches) &&
    patches.length === CLAUDE_PATCH_IDENTITIES.length &&
    CLAUDE_PATCH_IDENTITIES.every((identity, index) => {
      const patch = patches[index];
      return (
        patch?.name === identity.name &&
        patch.identityCommit === identity.identityCommit &&
        patch.upstreamPr === identity.upstreamPr &&
        sameJson(patch.files, identity.files) &&
        sameJson(patch.tests, identity.tests)
      );
    });
  if (!valid) {
    throw new Error(
      "Downstream patch ledger must contain exactly the known Claude functional patch identities",
    );
  }
}

function validateLedger(ledger, { enforceKnownIdentities = true } = {}) {
  if (ledger?.version !== 1 || !/^v\d+\.\d+\.\d+$/.test(ledger.baseTag ?? "")) {
    throw new Error("Downstream patch ledger must have version 1 and a stable baseTag");
  }
  if (!Array.isArray(ledger.patches) || ledger.patches.length === 0) {
    throw new Error("Downstream patch ledger must contain patches");
  }
  for (const patch of ledger.patches) {
    if (
      typeof patch.name !== "string" ||
      !/^[0-9a-f]{40}$/.test(patch.commit ?? "") ||
      !(patch.upstreamPr === null || Number.isInteger(patch.upstreamPr)) ||
      !Array.isArray(patch.files) ||
      patch.files.length === 0 ||
      !Array.isArray(patch.tests) ||
      patch.tests.length === 0 ||
      ![undefined, "active", "dropped"].includes(patch.disposition) ||
      !Array.isArray(patch.retiredCommits ?? []) ||
      !(patch.retiredCommits ?? []).every((commit) => /^[0-9a-f]{40}$/.test(commit))
    ) {
      throw new Error(`Invalid downstream patch ledger entry: ${patch?.name ?? "unnamed"}`);
    }
  }
  if (enforceKnownIdentities) validateClaudePatchIdentities(ledger);
}

function isEquivalent(cwd, targetRef, commit) {
  const parent = git(cwd, "rev-parse", `${commit}^`);
  const line = git(cwd, "cherry", targetRef, commit, parent);
  if (!line) throw new Error(`Unable to compare patch-id for ${commit}`);
  return line.startsWith("-");
}

export function auditDownstreamPatches({
  cwd,
  ledger,
  targetRef,
  targetTag = targetRef,
  baseRef = ledger?.baseTag,
  enforceKnownIdentities = true,
}) {
  validateLedger(ledger, { enforceKnownIdentities });
  const targetCommit = git(cwd, "rev-parse", "--verify", `${targetRef}^{commit}`);
  // The fork does not mirror upstream tags, so callers pass the fetched ref for the ledger's base tag.
  git(cwd, "rev-parse", "--verify", `${baseRef}^{commit}`);
  const changedFiles = new Set(
    git(cwd, "diff", "--name-only", `${baseRef}..${targetRef}`).split("\n").filter(Boolean),
  );
  const patches = ledger.patches
    .filter((patch) => patch.disposition !== "dropped")
    .map((patch) => {
      const equivalent = isEquivalent(cwd, targetRef, patch.commit);
      const overlappingFiles = patch.files.filter((path) => changedFiles.has(path));
      const status = equivalent
        ? "absorbed"
        : overlappingFiles.length > 0
          ? "overlap"
          : "unaffected";
      return { ...patch, status, equivalent, overlappingFiles };
    });
  return {
    baseTag: ledger.baseTag,
    targetRef: targetTag,
    targetCommit,
    manualReview: patches.some((patch) => patch.status !== "unaffected"),
    changedFiles: [...changedFiles].sort(),
    patches,
  };
}

export function renderPatchAuditMarkdown(result) {
  const lines = [
    `## Downstream patch audit: ${result.baseTag} → ${result.targetRef}`,
    "",
    "| Patch | Upstream PR | Classification | Overlapping paths |",
    "| --- | --- | --- | --- |",
  ];
  for (const patch of result.patches) {
    lines.push(
      `| ${patch.name} | ${patch.upstreamPr === null ? "not submitted" : `#${patch.upstreamPr}`} | **${patch.status}** | ${patch.overlappingFiles.join("<br>") || "—"} |`,
    );
  }
  lines.push(
    "",
    result.manualReview
      ? "Manual review is required. The sync candidate was not updated automatically."
      : "All downstream patches are unaffected by the stable upstream range.",
  );
  return `${lines.join("\n")}\n`;
}

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith("--") || value === undefined) throw new Error(`Invalid argument: ${key}`);
    values[key.slice(2)] = value;
  }
  return values;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const cwd = resolve(args.cwd ?? ".");
  const ledgerPath = resolve(cwd, args.ledger ?? "docs/ALAS_DOWNSTREAM_PATCHES.json");
  const ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));
  const result = auditDownstreamPatches({
    cwd,
    ledger,
    targetRef: args["target-ref"],
    targetTag: args["target-tag"] ?? args["target-ref"],
    baseRef: args["base-ref"] ?? ledger.baseTag,
  });
  const json = `${JSON.stringify(result, null, 2)}\n`;
  const markdown = renderPatchAuditMarkdown(result);
  if (args.json) writeFileSync(resolve(args.json), json);
  if (args.markdown) writeFileSync(resolve(args.markdown), markdown);
  process.stdout.write(json);
  if (result.manualReview) process.exitCode = 2;
}
