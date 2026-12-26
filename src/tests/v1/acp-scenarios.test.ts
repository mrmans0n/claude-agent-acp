/**
 * The outbound ACP traffic of every scenario in `acp-scenarios/scenarios.ts`,
 * for three client profiles: a plain ACP client, Zed, and JetBrains AIR.
 *
 * - Recordings are JSON Lines: one outbound message on each line, with sorted
 *   keys. `normalize` in `harness.ts` replaces only exact run-specific values:
 *   the generated ids, the paths, and the argv and version of this process.
 * - AIR golden files: `../acp-scenarios/__snapshots__/air/<scenario>.jsonl`.
 *   Run `npx vitest run src/tests/v1/acp-scenarios.test.ts -u` to update them.
 * - Schema: every message is valid against the ACP schema of the SDK.
 * - Plain and Zed: the same information as origin/main
 *   (`../acp-scenarios/origin-main/<profile>/<scenario>.jsonl`). `compare.ts`
 *   allows only the documented differences. These profiles have no golden
 *   files of their own. `origin-main/zed/` holds a scenario only when its
 *   recording differs from the plain client.
 * - Zed: the Zed conventions and the upstream `_meta` keys.
 * - AIR: the AIR extensions of `docs/air-extensions.md`, each fact once.
 *
 * To record the origin/main baseline again, copy `src/tests/acp-scenarios/`
 * and this file to the same paths in a checkout of origin/main, and run this file there with
 * `ACP_SCENARIO_BASELINE_DIR=<dir>`. Then copy `<dir>/plain` and `<dir>/zed`
 * to `src/tests/acp-scenarios/origin-main/`.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AIR_CAPABILITY_NAMES,
  assistantTurn,
  normalize,
  PROFILES,
  type Profile,
  type Recorded,
  resetIds,
  result,
  runScenario,
  type Scenario,
  type ScenarioRun,
  streamMessage,
  toolCall,
  toolResult,
} from "../acp-scenarios/harness.js";
import { SCENARIOS } from "../acp-scenarios/scenarios.js";
import {
  AIR_ONLY_CLAUDE_CODE_KEYS,
  AIR_ONLY_META_KEYS,
  canonical,
  compareWithBaseline,
} from "../acp-scenarios/compare.js";
import { EXTENSION_SESSION_UPDATES, validateRecorded } from "../acp-scenarios/schema.js";
import { LEGACY_AIR_CUSTOM_ANSWER_KEY } from "../../air-extension.js";

vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@anthropic-ai/claude-agent-sdk")>();
  const harness = await import("../acp-scenarios/harness.js");
  return {
    ...actual,
    query: harness.mockedQuery,
    getSessionMessages: harness.mockedSessionMessages,
  };
});

// The recordings replace only the ids that the run generated, so the harness
// learns each id that `randomUUID` returns.
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  const harness = await import("../acp-scenarios/harness.js");
  return {
    ...actual,
    randomUUID: (...args: Parameters<typeof actual.randomUUID>) => {
      const id = actual.randomUUID(...args);
      harness.noteGeneratedId(id);
      return id;
    },
  };
});

const here = path.dirname(fileURLToPath(import.meta.url));
const baselineDir = process.env.ACP_SCENARIO_BASELINE_DIR;
const profiles = Object.values(PROFILES);
const runs = new Map<string, ScenarioRun>();
const key = (profile: Profile["name"], scenario: string) => `${profile}/${scenario}`;
let configDir: string;
let Agent: Parameters<typeof runScenario>[0];

beforeAll(async () => {
  // A run must not depend on the machine: no remote login, no Claude CLI, no
  // user settings, and the bypass mode also for root.
  for (const name of ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY", "NO_BROWSER"]) {
    vi.stubEnv(name, "");
  }
  vi.stubEnv("CLAUDE_CODE_REMOTE", "");
  vi.stubEnv("ANTHROPIC_MODEL", "");
  vi.stubEnv("IS_SANDBOX", "1");
  vi.stubEnv("CLAUDE_CODE_EXECUTABLE", "/usr/bin/false");
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-scenario-config-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", configDir);
  const { ClaudeAcpAgent } = await import("../../v1/acp-agent.js");
  Agent = ClaudeAcpAgent;
  for (const profile of profiles) {
    for (const scenario of SCENARIOS) {
      resetIds();
      runs.set(
        key(profile.name, scenario.name),
        await runScenario(ClaudeAcpAgent, profile, scenario),
      );
    }
  }
}, 120_000);

afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(configDir, { recursive: true, force: true });
});

/** A recording as JSON Lines: one message on each line, with sorted keys. */
function toJsonLines(recorded: Recorded[]): string {
  return recorded.map((record) => `${canonical(record)}\n`).join("");
}

function fromJsonLines(text: string): Recorded[] {
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Recorded);
}

function run(profile: Profile["name"], scenario: string): ScenarioRun {
  const recorded = runs.get(key(profile, scenario));
  if (!recorded) throw new Error(`no run of ${scenario} for ${profile}`);
  return recorded;
}

/** Runs one more scenario for AIR without some AIR capabilities. */
async function runAir(scenario: Scenario, without: string[] = []): Promise<Recorded[]> {
  resetIds();
  const profile: Profile = {
    name: "air",
    capabilities: {
      ...PROFILES.air.capabilities,
      _meta: {
        ...PROFILES.air.capabilities._meta,
        jetbrains: {
          air: {
            version: 1,
            capabilities: AIR_CAPABILITY_NAMES.filter((name) => !without.includes(name)),
          },
        },
      },
    },
  };
  return (await runScenario(Agent, profile, scenario)).raw;
}

function updates(recorded: Recorded[]): Record<string, any>[] {
  return recorded
    .filter((record) => record.kind === "sessionUpdate")
    .map((record) => (record.payload as { update: Record<string, any> }).update);
}

function toolCallReports(recorded: Recorded[], toolCallId?: string): Record<string, any>[] {
  return updates(recorded).filter(
    (update) =>
      (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") &&
      (toolCallId === undefined || update.toolCallId === toolCallId),
  );
}

function permissionRequests(recorded: Recorded[]): Record<string, any>[] {
  return recorded
    .filter((record) => record.kind === "requestPermission")
    .map((record) => record.payload as Record<string, any>);
}

/** Every `_meta` object in a message, with the path to it. */
function metaObjects(value: unknown, at = "$"): { at: string; meta: Record<string, unknown> }[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap((item, i) => metaObjects(item, `${at}[${i}]`));
  return Object.entries(value as Record<string, unknown>).flatMap(([k, item]) => [
    ...(k === "_meta" && item && typeof item === "object" && !Array.isArray(item)
      ? [{ at: `${at}._meta`, meta: item as Record<string, unknown> }]
      : []),
    ...metaObjects(item, `${at}.${k}`),
  ]);
}

/** The origin/main recording of a scenario. Zed has a file only where it differs from the plain client. */
function readBaseline(profile: "plain" | "zed", scenario: string): string {
  const file = (name: string) =>
    path.join(here, "..", "acp-scenarios", "origin-main", name, `${scenario}.jsonl`);
  return fs.readFileSync(
    profile === "zed" && !fs.existsSync(file("zed")) ? file("plain") : file(profile),
    "utf8",
  );
}

describe.runIf(baselineDir)("the origin/main baseline", () => {
  it("writes the recordings of the plain and Zed profiles", () => {
    for (const profile of ["plain", "zed"] as const) {
      fs.mkdirSync(path.join(baselineDir!, profile), { recursive: true });
      for (const scenario of SCENARIOS) {
        const text = toJsonLines(run(profile, scenario.name).normalized);
        if (profile === "zed" && text === toJsonLines(run("plain", scenario.name).normalized)) {
          continue;
        }
        fs.writeFileSync(path.join(baselineDir!, profile, `${scenario.name}.jsonl`), text);
      }
    }
  });
});

describe.skipIf(baselineDir)("ACP scenarios", () => {
  describe("normalize", () => {
    const cwd = "/tmp/acp-scenario-x";
    const session = "aaaaaaaa-0000-4000-8000-000000000001";
    const first = "bbbbbbbb-0000-4000-8000-000000000002";
    const second = "cccccccc-0000-4000-8000-000000000003";
    const scripted = "00000000-0000-4000-8000-00000000c001";
    const version = JSON.parse(
      fs.readFileSync(path.join(here, "..", "..", "..", "package.json"), "utf8"),
    ).version;
    const argv = process.argv.slice(1);

    it("keeps a UUID that the run did not generate", () => {
      expect(normalize({ toolCallId: scripted }, cwd, session, new Set([first]))).toEqual({
        toolCallId: scripted,
      });
    });

    it("names the generated ids in the order of their first appearance", () => {
      const generated = new Set([first, second]);
      const reports = (ids: string[]) =>
        normalize(
          ids.map((id) => ({ sessionId: session, toolCallId: id })),
          cwd,
          session,
          generated,
        );
      expect(reports([first, first])).toEqual([
        { sessionId: "<session>", toolCallId: "<id-1>" },
        { sessionId: "<session>", toolCallId: "<id-1>" },
      ]);
      // A report that names another generated id, or the session id, still differs.
      expect(reports([first, second])).not.toEqual(reports([first, first]));
      expect(reports([first, session])).not.toEqual(reports([first, first]));
    });

    it("replaces only the exact argv prefix of this process", () => {
      expect(argv.length).toBeGreaterThan(0);
      expect(normalize({ args: [...argv, "--cli", "login"] }, cwd, session)).toEqual({
        args: ["<argv>", "--cli", "login"],
      });
      // An extra argument stays in the recording, before or after the prefix.
      expect(normalize({ args: [...argv, "--inspect", "--cli"] }, cwd, session)).toEqual({
        args: ["<argv>", "--inspect", "--cli"],
      });
      const before = ["--inspect", ...argv, "--cli"];
      const { args } = normalize({ args: before }, cwd, session) as { args: string[] };
      expect(args).toHaveLength(before.length);
      expect(args).not.toContain("<argv>");
      expect(normalize({ args: ["other.js", "--cli"] }, cwd, session)).toEqual({
        args: ["other.js", "--cli"],
      });
    });

    it("replaces only the version of this adapter and the path of this Node binary", () => {
      expect(normalize({ version, command: process.execPath }, cwd, session)).toEqual({
        version: "<version>",
        command: "<executable>",
      });
      expect(normalize({ version: "9.9.9", command: "/usr/bin/node" }, cwd, session)).toEqual({
        version: "9.9.9",
        command: "/usr/bin/node",
      });
    });

    it("keeps durations and other numbers", () => {
      expect(normalize({ durationMs: 7, totalDurationMs: 10 }, cwd, session)).toEqual({
        durationMs: 7,
        totalDurationMs: 10,
      });
    });
  });

  describe("schema check", () => {
    const none = new Set<string>();
    const elicitation = (url: string): Recorded => ({
      kind: "createElicitation",
      payload: {
        sessionId: "s",
        message: "Sign in",
        mode: "url",
        elicitationId: "e",
        url,
      },
    });
    const location = (line: number): Recorded => ({
      kind: "sessionUpdate",
      payload: {
        sessionId: "s",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "t",
          locations: [{ path: "/a.ts", line }],
        },
      },
    });

    it("rejects a value that breaks a standard format", () => {
      expect(validateRecorded(elicitation("https://example.com/login"), none)).toEqual([]);
      expect(validateRecorded(elicitation("not a uri"), none)).not.toEqual([]);
    });

    it("rejects a value that breaks an ACP integer format", () => {
      expect(validateRecorded(location(2 ** 32 - 1), none)).toEqual([]);
      expect(validateRecorded(location(2 ** 32), none)).not.toEqual([]);
    });
  });

  describe("air golden files", () => {
    it.each(SCENARIOS.map((scenario) => scenario.name))("%s", async (scenario) => {
      await expect(toJsonLines(run("air", scenario).normalized)).toMatchFileSnapshot(
        path.join(here, "..", "acp-scenarios", "__snapshots__", "air", `${scenario}.jsonl`),
      );
    });
  });

  describe.each(profiles.map((profile) => profile.name))("%s ACP schema", (profile) => {
    const extensions = profile === "air" ? EXTENSION_SESSION_UPDATES : new Set<string>();
    it.each(SCENARIOS.map((scenario) => scenario.name))(
      "%s sends only valid messages",
      (scenario) => {
        const errors = run(profile, scenario).raw.flatMap((record) =>
          validateRecorded(record, extensions),
        );
        expect(errors).toEqual([]);
      },
    );
  });

  describe.each(profiles.map((profile) => profile.name))("%s session ids", (profile) => {
    // Only AIR negotiates native subagent sessions. There a child session
    // gets updates after its parent announced it with `subagent_spawned`.
    const nativeSubagents = profile === "air";
    it.each(SCENARIOS.map((scenario) => scenario.name))(
      "%s sends every session/update to the ACP session",
      (scenario) => {
        const { sessionId, raw } = run(profile, scenario);
        const sessions = new Set([sessionId]);
        const wrong: string[] = [];
        for (const record of raw) {
          if (record.kind !== "sessionUpdate") continue;
          const payload = record.payload as { sessionId: string; update: Record<string, any> };
          if (!sessions.has(payload.sessionId)) {
            wrong.push(`${payload.sessionId}: ${payload.update.sessionUpdate}`);
            continue;
          }
          if (nativeSubagents && payload.update.sessionUpdate === "subagent_spawned") {
            sessions.add(payload.update.subagentSessionId);
          }
        }
        expect(wrong).toEqual([]);
      },
    );
  });

  describe.each(["plain", "zed"] as const)("%s client", (profile) => {
    it.each(SCENARIOS.map((scenario) => scenario.name))(
      "%s carries the same information as origin/main",
      (scenario) => {
        const baseline = fromJsonLines(readBaseline(profile, scenario));
        expect(compareWithBaseline(baseline, run(profile, scenario).normalized)).toEqual([]);
      },
    );

    it.each(SCENARIOS.map((scenario) => scenario.name))(
      "%s sends no key that exists only for AIR",
      (scenario) => {
        const found = metaObjects(run(profile, scenario).raw).flatMap(({ at, meta }) => [
          ...Object.keys(meta)
            .filter((k) => AIR_ONLY_META_KEYS.has(k))
            .map((k) => `${at}.${k}`),
          ...Object.keys((meta.claudeCode as Record<string, unknown> | undefined) ?? {})
            .filter((k) => AIR_ONLY_CLAUDE_CODE_KEYS.has(k))
            .map((k) => `${at}.claudeCode.${k}`),
        ]);
        expect(found).toEqual([]);
        expect(
          updates(run(profile, scenario).raw).filter((update) =>
            EXTENSION_SESSION_UPDATES.has(update.sessionUpdate),
          ),
        ).toEqual([]);
      },
    );
  });

  describe("plain client", () => {
    it("gets the Bash output as a code block and the description as content", () => {
      const reports = toolCallReports(run("plain", "bash-foreground").raw, "toolu_bash");
      expect(reports[0]).not.toHaveProperty("_meta.terminal_info");
      expect(reports.some((r) => JSON.stringify(r.content ?? []).includes("List files"))).toBe(
        true,
      );
      expect(reports.at(-2)).toMatchObject({
        status: "completed",
        content: [
          { type: "content", content: { type: "text", text: "```console\na.ts\nb.ts\n```" } },
        ],
        rawOutput: "a.ts\nb.ts",
      });
    });

    it("gets the streamed partial input as rawInput, and the Write text in rawInput", () => {
      const reports = toolCallReports(run("plain", "write-new").raw, "toolu_write");
      expect(reports[0]).toMatchObject({ sessionUpdate: "tool_call", rawInput: {} });
      expect(reports.some((r) => r.rawInput?.file_path && !("content" in r.rawInput))).toBe(true);
      expect(reports.some((r) => r.rawInput?.content === "export const x = 1;\n")).toBe(true);
    });

    it("gets the whole tool call again in a permission request", () => {
      const [request] = permissionRequests(run("plain", "edit-with-permission").raw);
      expect(request.toolCall).toMatchObject({
        toolCallId: "toolu_edit",
        name: "Edit",
        status: "pending",
        kind: "edit",
        title: "Edit src/app.ts",
        rawInput: {
          old_string: "const value = 1;",
          new_string: "const value = 2;",
        },
        content: [{ type: "diff", oldText: "const value = 1;", newText: "const value = 2;" }],
      });
      expect(request).not.toHaveProperty("_meta");
    });

    it("gets the question of a single AskUserQuestion as the title", () => {
      const reports = toolCallReports(run("plain", "ask-user-question").raw, "toolu_ask");
      expect(reports.map((r) => r.title)).toContain("Which database?");
    });

    it("gets the upstream NotebookEdit rendering and the result text", () => {
      const reports = toolCallReports(run("plain", "notebook-edit").raw, "toolu_nb");
      expect(reports[0]).toMatchObject({ title: "NotebookEdit", kind: "other", content: [] });
      expect(reports.at(-1)).toMatchObject({
        status: "completed",
        rawOutput: "Updated cell cell-1 with print('hi')",
      });
    });

    describe("with the client-neutral session index", () => {
      /** A plain client, with `extra` capabilities, run with and without
       *  `_meta.sessionIndex`. */
      async function runBoth(scenarioName: string, extra: Record<string, unknown> = {}) {
        const scenario = SCENARIOS.find((s) => s.name === scenarioName)!;
        const runAs = async (meta?: Record<string, unknown>) => {
          resetIds();
          const capabilities = {
            ...PROFILES.plain.capabilities,
            ...extra,
            ...(meta && { _meta: meta }),
          };
          return (await runScenario(Agent, { name: "plain", capabilities }, scenario)).normalized;
        };
        return { plain: await runAs(), indexed: await runAs({ sessionIndex: { version: 1 } }) };
      }

      it.each(["bash-foreground", "edit-with-permission", "write-new", "subagent-task-legacy"])(
        "gets the plain client's traffic for %s",
        async (scenario) => {
          const { plain, indexed } = await runBoth(scenario);
          expect(toJsonLines(indexed)).toBe(toJsonLines(plain));
        },
      );

      it.each(["subagent-native-sessions", "subagent-nested"])(
        "gets the subagents RFD traffic of a plain client for %s",
        async (scenario) => {
          const { plain, indexed } = await runBoth(scenario, { subagents: {} });
          expect(updates(indexed).some((u) => u.sessionUpdate === "subagent_update")).toBe(true);
          expect(toJsonLines(indexed)).toBe(toJsonLines(plain));
        },
      );

      it("differs only by _meta.sessionIndex in the initialize response", async () => {
        const { plain, indexed } = await runBoth("session-setup");
        expect(metaObjects(indexed).filter(({ meta }) => "jetbrains" in meta)).toEqual([]);
        const initialize = (recorded: Recorded[]) =>
          recorded.find((record) => record.kind === "initialize")!.payload as Record<string, any>;
        const { sessionIndex, ...rest } = initialize(indexed)._meta;
        expect(sessionIndex).toEqual({
          version: 1,
          capabilities: [
            "sessionIndex",
            "sessionBatchGet",
            "sessionArchive",
            "sessionRename",
            "sessionListSubscribe",
            "sessionWorktrees",
          ],
        });
        expect(rest).toEqual(initialize(plain)._meta);
        const others = (recorded: Recorded[]) => recorded.filter((r) => r.kind !== "initialize");
        expect(toJsonLines(others(indexed))).toBe(toJsonLines(others(plain)));
      });
    });

    it("gets every Task* plan, also a repeated one", () => {
      const plans = updates(run("plain", "task-create-update").raw).filter(
        (update) => update.sessionUpdate === "plan",
      );
      expect(plans.map((plan) => plan.entries[0]?.status)).toEqual([
        "pending",
        "pending",
        "in_progress",
        "completed",
        "completed",
      ]);
    });
  });

  describe("Zed", () => {
    const zed = (scenario: string) => run("zed", scenario).raw;

    it("keeps terminal_info, terminal_output, and terminal_exit", () => {
      const reports = toolCallReports(zed("bash-foreground"), "toolu_bash");
      expect(reports[0]).toMatchObject({
        sessionUpdate: "tool_call",
        content: [{ type: "terminal", terminalId: "toolu_bash" }],
        _meta: { terminal_info: { terminal_id: "toolu_bash" } },
      });
      expect(reports).toContainEqual(
        expect.objectContaining({
          _meta: { terminal_output: { terminal_id: "toolu_bash", data: "a.ts\nb.ts" } },
        }),
      );
      expect(reports).toContainEqual(
        expect.objectContaining({
          status: "completed",
          _meta: expect.objectContaining({
            terminal_exit: { terminal_id: "toolu_bash", exit_code: 0, signal: null },
          }),
        }),
      );
      for (const report of reports) {
        expect(report._meta ?? {}).not.toHaveProperty("terminal_output_delta");
      }
    });

    it("keeps the upstream claudeCode keys and the full PostToolUse toolResponse", () => {
      const reports = toolCallReports(zed("bash-foreground"), "toolu_bash");
      expect(reports[0]._meta.claudeCode).toEqual({ toolName: "Bash" });
      expect(reports.at(-1)?._meta.claudeCode).toEqual({
        toolName: "Bash",
        toolResponse: { stdout: "a.ts\nb.ts", stderr: "", interrupted: false, isImage: false },
      });
      const child = toolCallReports(zed("subagent-task-legacy"), "toolu_sub_read");
      expect(child[0]._meta.claudeCode).toEqual({
        toolName: "Read",
        parentToolUseId: "toolu_task",
      });
      // ACP does not merge `_meta` keys, so each update names the parent again.
      for (const report of child) {
        expect(report._meta.claudeCode).toMatchObject({
          toolName: "Read",
          parentToolUseId: "toolu_task",
        });
      }
      const [childRequest] = permissionRequests(zed("subagent-task-legacy"));
      expect(childRequest.toolCall._meta).toEqual({
        claudeCode: { toolName: "Bash", parentToolUseId: "toolu_task" },
      });
      const [mcpRequest] = permissionRequests(zed("mcp-tool"));
      expect(mcpRequest.toolCall._meta).toEqual({
        claudeCode: {
          toolName: "mcp__docs__search",
          mcpServer: { name: "docs", source: "project" },
        },
      });
    });

    it("keeps the full permission denial toolResponse", () => {
      const denial = toolCallReports(zed("permission-denied"), "toolu_denied").find(
        (report) => report.status === "failed",
      );
      expect(denial?._meta.claudeCode.toolResponse).toEqual({
        decisionReasonType: "rule",
        decisionReason: "Denied by rule Bash(rm:*)",
        message: "Permission to use Bash has been denied.",
      });
    });

    it("keeps the _claude/* keys", () => {
      const [elicitation] = zed("ask-user-question")
        .filter((record) => record.kind === "createElicitation")
        .map((record) => record.payload as Record<string, any>);
      const options = elicitation.requestedSchema.properties.question_0.oneOf;
      expect(options[0]._meta).toHaveProperty(["_claude/askUserQuestionOption"]);
      const usage = updates(zed("rate-limit-and-origin")).filter(
        (update) => update.sessionUpdate === "usage_update",
      );
      expect(usage.some((update) => update._meta?.["_claude/rateLimit"])).toBe(true);
      expect(usage.some((update) => update._meta?.["_claude/origin"])).toBe(true);
    });

    it("keeps promptQueueing and steering", () => {
      const initialize = zed("session-setup").find((record) => record.kind === "initialize")!
        .payload as Record<string, any>;
      expect(initialize.agentCapabilities._meta.claudeCode).toEqual({ promptQueueing: true });
      expect(initialize._meta).toEqual({
        sessionRead: { supported: true },
        steering: { supported: true },
      });
    });

    it("sends terminal-auth commands that rerun this adapter with --cli", () => {
      // The raw traffic, because the recordings normalize the machine paths.
      const initialize = zed("session-setup").find((record) => record.kind === "initialize")!
        .payload as Record<string, any>;
      const argv = process.argv.slice(1);
      expect(initialize.authMethods).toEqual([
        expect.objectContaining({
          id: "claude-ai-login",
          args: ["--cli", "auth", "login", "--claudeai"],
          _meta: {
            "terminal-auth": {
              command: process.execPath,
              args: [...argv, "--cli", "auth", "login", "--claudeai"],
              label: "Claude Login",
            },
          },
        }),
        expect.objectContaining({
          id: "console-login",
          args: ["--cli", "auth", "login", "--console"],
          _meta: {
            "terminal-auth": {
              command: process.execPath,
              args: [...argv, "--cli", "auth", "login", "--console"],
              label: "Anthropic Console Login",
            },
          },
        }),
      ]);
    });
  });

  describe("AIR", () => {
    const air = (scenario: string) => run("air", scenario).raw;
    const airMeta = (meta: Record<string, any> | undefined) => meta?.jetbrains?.air;

    it("gets the AIR capabilities and the goal capability under jetbrains.air", () => {
      const initialize = air("session-setup").find((record) => record.kind === "initialize")!
        .payload as Record<string, any>;
      expect(initialize._meta).toEqual({
        jetbrains: {
          air: {
            version: 1,
            capabilities: expect.arrayContaining(
              AIR_CAPABILITY_NAMES.filter((name) => name !== "rawInputRendering"),
            ),
            goal: expect.objectContaining({ version: 1 }),
          },
        },
        sessionRead: { supported: true, subagents: {}, filters: { subagents: {} } },
        steering: { supported: true },
      });
      const session = air("session-setup").find((record) => record.kind === "newSession")!
        .payload as Record<string, any>;
      for (const mode of session.modes.availableModes) {
        expect(mode._meta).toEqual({
          jetbrains: { air: { version: 1, kind: expect.any(String) } },
        });
      }
    });

    it("gets commandTitle, subagent, and skill under jetbrains.air, each once", async () => {
      const bash = toolCallReports(air("bash-foreground"), "toolu_bash");
      expect(bash.filter((r) => airMeta(r._meta)?.commandTitle === "List files")).toHaveLength(1);
      // A native subagent session replaces the tool call of the subagent, so
      // the marker shows without native subagent sessions.
      const [nested] = toolCallReports(
        await runAir(
          {
            name: "nested-agent",
            turns: [
              async function* () {
                yield* assistantTurn("msg_nested", [
                  { type: "tool_use", id: "toolu_nested", name: "Agent", input: { prompt: "Go" } },
                ]);
                yield result();
              },
            ],
          },
          ["nativeSubagentSessions"],
        ),
        "toolu_nested",
      );
      expect(airMeta(nested?._meta)?.subagent).toBe(true);
      const skill = toolCallReports(air("skill"), "toolu_skill");
      expect(skill.filter((r) => airMeta(r._meta)?.skill)).toEqual([
        expect.objectContaining({
          _meta: expect.objectContaining({
            jetbrains: {
              air: {
                version: 1,
                skill: { name: "commits", path: expect.stringMatching(/SKILL\.md$/) },
              },
            },
          }),
        }),
      ]);
    });

    it("gets the permission, customAnswer, goal, and contextCompaction keys", () => {
      const [request] = permissionRequests(air("bash-foreground"));
      expect(request._meta).toEqual({
        jetbrains: { air: { version: 1, permission: { version: 1, title: "ls -la" } } },
      });
      const elicitation = air("ask-user-question").find(
        (record) => record.kind === "createElicitation",
      )!.payload as Record<string, any>;
      expect(elicitation.requestedSchema.properties.question_0_custom._meta).toEqual({
        _askUserQuestionCustomAnswer: { questionId: "question_0", isCustomAnswer: true },
        jetbrains: {
          air: { version: 1, customAnswer: { questionId: "question_0", isCustomAnswer: true } },
        },
      });
      const goal = updates(air("goal")).find((u) => u.sessionUpdate === "session_info_update");
      expect(goal?._meta).toEqual({
        jetbrains: {
          air: {
            version: 1,
            goal: expect.objectContaining({ objective: "Ship the feature", status: "active" }),
          },
        },
      });
      const compaction = toolCallReports(air("compaction-legacy"));
      expect(compaction.at(-1)?._meta).toEqual({
        jetbrains: {
          air: {
            contextCompaction: expect.objectContaining({ version: 1, preTokens: 1000 }),
          },
        },
      });
      expect(compaction.at(-1)).not.toHaveProperty("rawOutput");
    });

    it("sends no upstream copy of an AIR key", () => {
      for (const scenario of SCENARIOS) {
        for (const { at, meta } of metaObjects(air(scenario.name))) {
          const duplicates = [
            // Released AIR versions read only the legacy custom answer key, so AIR gets both.
            ...Object.keys(meta).filter(
              (k) =>
                AIR_ONLY_META_KEYS.has(k) &&
                k !== "jetbrains" &&
                k !== LEGACY_AIR_CUSTOM_ANSWER_KEY,
            ),
            ...Object.keys((meta.claudeCode as Record<string, unknown> | undefined) ?? {}).filter(
              (k) => AIR_ONLY_CLAUDE_CODE_KEYS.has(k),
            ),
          ];
          expect(duplicates, `${scenario.name} ${at}`).toEqual([]);
        }
      }
    });

    it("sends each tool fact in one field", () => {
      for (const scenario of SCENARIOS) {
        for (const report of toolCallReports(air(scenario.name))) {
          const where = `${scenario.name} ${report.toolCallId}`;
          // Output is never copied into rawOutput when content carries it.
          if (report.rawOutput !== undefined) {
            expect(report.content ?? [], where).toEqual([]);
          }
          // Terminal output goes to deltas, never to snapshots.
          expect(report._meta ?? {}, where).not.toHaveProperty("terminal_output");
        }
      }
      const write = toolCallReports(air("write-new"), "toolu_write");
      for (const report of write) expect(report.rawInput ?? {}).not.toHaveProperty("content");
      expect(write[0]).not.toHaveProperty("rawInput");
    });

    describe("ExitPlanMode with a plan file", () => {
      const plan = "# Plan\n1. Do it";
      /**
       * The CLI streams the input that the model wrote, which has no plan.
       * The complete message and canUseTool get the text and the path of the
       * plan file. The structured result names the file again.
       */
      const planFileScenario = (options: { file: boolean; reject?: boolean }): Scenario => ({
        name: "exit-plan-file",
        ...(options.file ? { files: { "plans/plan.md": plan } } : {}),
        ...(options.reject ? { permission: "reject_once" } : {}),
        turns: [
          async function* (ctx) {
            const planFilePath = path.join(ctx.cwd, "plans", "plan.md");
            const input = { plan, planFilePath };
            yield* streamMessage("msg_toolu_plan", [
              { type: "tool_use", id: "toolu_plan", name: "ExitPlanMode", input: {} },
            ]);
            yield* toolCall(
              ctx,
              { id: "toolu_plan", name: "ExitPlanMode", input },
              options.reject
                ? {
                    ask: true,
                    isError: true,
                    content: "```\nThe user doesn't want to proceed with this tool use.\n```",
                  }
                : {
                    ask: true,
                    content: `User has approved your plan.\n\n## Approved Plan:\n${plan}`,
                    structured: { plan, isAgent: false, filePath: planFilePath },
                  },
            );
            yield result();
          },
        ],
      });
      it("sends the path and no plan text in every report", async () => {
        const recorded = await runAir(planFileScenario({ file: true }));
        const reports = toolCallReports(recorded, "toolu_plan");
        const [request] = permissionRequests(recorded);
        const withInput = [...reports, request.toolCall].filter((r) => "rawInput" in r);
        expect(withInput.length).toBeGreaterThan(0);
        for (const report of withInput) {
          expect(report.rawInput).toEqual({ planFilePath: expect.stringMatching(/plan\.md$/) });
          expect(path.isAbsolute(report.rawInput.planFilePath)).toBe(true);
        }
        expect(reports[0]).toMatchObject({ sessionUpdate: "tool_call" });
        expect(reports[0]).not.toHaveProperty("rawInput");
        expect(reports.at(-1)).toMatchObject({ status: "completed", title: "Exited Plan Mode" });
        expect(JSON.stringify([reports, request])).not.toContain("Do it");
      });

      it("sends the path with a rejection", async () => {
        const recorded = await runAir(planFileScenario({ file: true, reject: true }));
        const reports = toolCallReports(recorded, "toolu_plan");
        const [request] = permissionRequests(recorded);
        expect(request.toolCall.rawInput).toEqual({ planFilePath: expect.any(String) });
        expect(reports.at(-1)).toMatchObject({ status: "failed" });
        expect(JSON.stringify([reports, request])).not.toContain("Do it");
      });

      it("sends the plan text when the plan file does not exist", async () => {
        const recorded = await runAir(planFileScenario({ file: false }));
        const [request] = permissionRequests(recorded);
        expect(request.toolCall.rawInput).toEqual({ plan, planFilePath: expect.any(String) });
      });

      it("sends the plan text to an AIR client without planFile", async () => {
        const recorded = await runAir(planFileScenario({ file: true }), ["planFile"]);
        const [request] = permissionRequests(recorded);
        expect(request.toolCall.rawInput).toEqual({ plan, planFilePath: expect.any(String) });
      });

      it("sends the whole input to a client that is not AIR", async () => {
        for (const profile of [PROFILES.plain, PROFILES.zed]) {
          resetIds();
          const recorded = (await runScenario(Agent, profile, planFileScenario({ file: true })))
            .raw;
          const [request] = permissionRequests(recorded);
          expect(request.toolCall.rawInput).toEqual({ plan, planFilePath: expect.any(String) });
          expect(request.toolCall.content).toEqual([
            { type: "content", content: { type: "text", text: plan } },
          ]);
          const reports = toolCallReports(recorded, "toolu_plan");
          expect(reports.some((r) => r.rawInput?.plan === plan)).toBe(true);
        }
      });
    });

    it("drops every update of a tool call of a finished child session", () => {
      const recorded = air("subagent-late-child-update");
      const finished = recorded.findIndex(
        (record) =>
          record.kind === "sessionUpdate" &&
          (record.payload as { update: Record<string, any> }).update.sessionUpdate ===
            "subagent_state_update",
      );
      expect(finished).toBeGreaterThan(0);
      const late = recorded
        .slice(finished)
        .filter((record) => record.kind === "sessionUpdate")
        .map((record) => record.payload as { sessionId: string; update: Record<string, any> })
        .filter(({ update }) => update.toolCallId === "toolu_late_read");
      expect(late).toEqual([]);
      for (const record of recorded.filter((r) => r.kind === "sessionUpdate")) {
        const { sessionId, update } = record.payload as {
          sessionId: string;
          update: Record<string, any>;
        };
        if (update.toolCallId === "toolu_late_read") expect(sessionId).toBe("agent_late");
      }
    });

    it("gets the Write patch, but no file text in the PostToolUse toolResponse", async () => {
      const scenario = writtenFileScenario();
      const hookReport = (recorded: Recorded[]) =>
        toolCallReports(recorded, "toolu_write").find(
          (report) =>
            report._meta?.claudeCode?.toolResponse !== undefined || report.content?.[0]?._meta,
        );
      const airReport = hookReport(await runAir(scenario));
      expect(airReport?.content?.[0]?._meta?.jetbrains?.air?.diffPatch?.text).toContain(
        "-export const x = 0;\n+export const x = 1;\n",
      );
      expect(airReport?._meta?.claudeCode?.toolResponse).toBeUndefined();
      expect(JSON.stringify(airReport)).not.toContain("originalFile");
      // A client that is not AIR keeps the full toolResponse of origin/main.
      resetIds();
      const plain = (await runScenario(Agent, PROFILES.plain, scenario)).raw;
      expect(hookReport(plain)?._meta?.claudeCode?.toolResponse).toMatchObject({
        type: "update",
        content: "export const x = 1;\n",
        originalFile: "export const x = 0;\n",
      });
    });

    it("sends no creation patch over a file and no Edit patch before the preview", async () => {
      const patches = (reports: Record<string, any>[]) =>
        reports.flatMap((report) =>
          (report.content ?? [])
            .map((block: any) => block._meta?.jetbrains?.air?.diffPatch?.text)
            .filter((text: unknown) => text !== undefined),
        );
      // Streamed: the Write of an existing file gets only the update patch of
      // its hook, and the Edit gets no patch before its approval.
      const writePatches = patches(toolCallReports(air("write-existing"), "toolu_write"));
      expect(writePatches).toHaveLength(1);
      expect(writePatches[0]).not.toContain("new file mode");
      expect(writePatches[0]).toContain("-export const x = 0;\n+export const x = 1;");
      const edit = air("edit-with-permission");
      const approval = edit.findIndex((record) => record.kind === "requestPermission");
      expect(approval).toBeGreaterThan(0);
      expect(patches(toolCallReports(edit.slice(0, approval), "toolu_edit"))).toEqual([]);
      // Replayed: session/load renders the same tool uses from the transcript.
      const replay = await runAir(replayedEditsScenario());
      expect(patches(toolCallReports(replay))).toEqual([]);
      // A replay does not read old.ts: the disk shows a later state than the history.
      expect(toolCallReports(replay, "toolu_r_write")[0].content).toEqual([
        {
          type: "diff",
          path: expect.stringMatching(/old\.ts$/),
          oldText: null,
          newText: "export const x = 1;\n",
        },
      ]);
      expect(toolCallReports(replay, "toolu_r_edit")[0].content).toEqual([
        {
          type: "diff",
          path: expect.stringMatching(/app\.ts$/),
          oldText: "const value = 1;",
          newText: "const value = 2;",
        },
      ]);
    });

    it("sends the Bash output as terminal deltas", () => {
      const reports = toolCallReports(air("bash-foreground"), "toolu_bash");
      expect(reports).toContainEqual(
        expect.objectContaining({
          _meta: { terminal_output_delta: { terminal_id: "toolu_bash", data: "a.ts\nb.ts" } },
        }),
      );
    });
  });

  describe("client-neutral diffPatch", () => {
    /** Runs a scenario for a plain or AIR client that also opts into the neutral diff patch. */
    async function runNeutral(name: string, base: "plain" | "air" = "plain"): Promise<Recorded[]> {
      resetIds();
      const profile: Profile = {
        name: base,
        capabilities: {
          ...PROFILES[base].capabilities,
          _meta: { ...PROFILES[base].capabilities._meta, diffPatch: { version: 1 } },
        },
      };
      const scenario = SCENARIOS.find((candidate) => candidate.name === name)!;
      return (await runScenario(Agent, profile, scenario)).raw;
    }
    const initializeMeta = (recorded: Recorded[]) =>
      (recorded.find((record) => record.kind === "initialize")!.payload as Record<string, any>)
        ._meta;
    const patch = (text: string) => ({ version: 1, format: "git_patch", text });

    // v0.115.0 (#1754) advertises the subagents form of sessionRead to a client that declares
    // subagents (the RFD form, as Alas does); the client-neutral diffPatch stays a top-level
    // sibling of it.
    it("advertises diffPatch next to the subagents sessionRead of a client that declares subagents and opts in", async () => {
      const response = await new Agent({} as never, { log: () => {}, error: () => {} }).initialize({
        protocolVersion: 1,
        clientCapabilities: { subagents: {}, _meta: { diffPatch: { version: 1 } } },
      });

      expect(response._meta?.diffPatch).toEqual({ version: 1, format: "git_patch" });
      expect(response._meta?.sessionRead).toEqual({
        supported: true,
        subagents: {},
        filters: { subagents: {} },
      });
    });

    // v0.120.1 (#1923) adds the v1 client capability `session.tokenUsage`: such a client takes
    // `token_usage` updates instead of the prompt response's `usage`. It changes nothing in
    // `initialize`, so the client-neutral diffPatch stays advertised next to async-tasks for a
    // client that declares all of them.
    it("advertises diffPatch next to the provider-neutral async-tasks of a client that also declares session.tokenUsage", async () => {
      const response = await new Agent({} as never, { log: () => {}, error: () => {} }).initialize({
        protocolVersion: 1,
        clientCapabilities: {
          session: { tokenUsage: {} },
          _meta: { diffPatch: { version: 1 }, "async-tasks": true },
        },
      });

      expect(response._meta?.diffPatch).toEqual({ version: 1, format: "git_patch" });
      expect(response._meta?.["async-tasks"]).toMatchObject({ version: 1, actions: ["stop"] });
    });

    // v0.117.0 (#1750): modelList joins the AIR capability list of initialize, next
    // to sessionWriterGuard; the client-neutral diffPatch key stays a top-level sibling of jetbrains.
    it("advertises diffPatch next to the AIR modelList of a client that declares both", async () => {
      const response = await new Agent({} as never, { log: () => {}, error: () => {} }).initialize({
        protocolVersion: 1,
        clientCapabilities: {
          _meta: {
            diffPatch: { version: 1 },
            jetbrains: {
              air: { version: 1, capabilities: ["sessionRewind", "sessionWriterGuard"] },
            },
          },
        },
      });

      expect(response._meta?.diffPatch).toEqual({ version: 1, format: "git_patch" });
      expect((response._meta?.jetbrains as any)?.air?.capabilities).toEqual(
        expect.arrayContaining(["sessionWriterGuard", "modelList"]),
      );
    });

    // Only an object whose `version` is an integer of at least 1 opts in, and the
    // initialize response advertises nothing to any other declaration.
    it.each([true, "1", [1], null, {}, { version: 0 }, { version: 1.5 }, { version: "1" }])(
      "advertises no diffPatch to a client whose opt-in is %j, and diffPatch for version 2",
      async (declaration) => {
        const initialize = (value: unknown) =>
          new Agent({} as never, { log: () => {}, error: () => {} }).initialize({
            protocolVersion: 1,
            clientCapabilities: { _meta: { diffPatch: value } } as any,
          });

        expect((await initialize(declaration))._meta?.diffPatch).toBeUndefined();
        expect((await initialize({ version: 2 }))._meta?.diffPatch).toEqual({
          version: 1,
          format: "git_patch",
        });
      },
    );

    it("advertises the git patch format only to a client that opts in", async () => {
      expect(initializeMeta(await runNeutral("session-setup")).diffPatch).toEqual({
        version: 1,
        format: "git_patch",
      });
      expect(initializeMeta(run("plain", "session-setup").raw)?.diffPatch).toBeUndefined();
      expect(initializeMeta(run("air", "session-setup").raw)?.diffPatch).toBeUndefined();
    });

    it("previews the Edit patch in the permission request, without the file text in rawInput", async () => {
      const recorded = await runNeutral("edit-with-permission");
      const [request] = permissionRequests(recorded);

      expect(request.toolCall.rawInput).toEqual({ file_path: expect.stringMatching(/app\.ts$/) });
      expect(request.toolCall.content).toEqual([
        {
          type: "diff",
          path: expect.stringMatching(/app\.ts$/),
          oldText: null,
          newText: "",
          _meta: {
            diffPatch: patch(
              expect.stringContaining(
                "@@ -1,3 +1,3 @@\n line 1\n-const value = 1;\n+const value = 2;\n line 3\n",
              ),
            ),
          },
        },
      ]);
      for (const report of toolCallReports(recorded, "toolu_edit")) {
        expect(report.rawInput ?? {}).not.toHaveProperty("old_string");
        expect(report.rawInput ?? {}).not.toHaveProperty("new_string");
      }
    });

    it("sends the final Write patch, without the file text in rawInput", async () => {
      const reports = toolCallReports(await runNeutral("write-existing"), "toolu_write");

      expect(neutralDiffPatches(reports)).toEqual([
        patch(expect.stringContaining("-export const x = 0;\n+export const x = 1;\n")),
      ]);
      expect(reports.filter((report) => report.rawInput !== undefined).length).toBeGreaterThan(0);
      for (const report of reports) expect(report.rawInput ?? {}).not.toHaveProperty("content");
    });

    it("keeps the file text out of the Edit and Write toolResponse", async () => {
      const hookResponse = (recorded: Recorded[], toolCallId: string) =>
        toolCallReports(recorded, toolCallId).find(
          (report) => report._meta?.claudeCode?.toolResponse !== undefined,
        )?._meta?.claudeCode?.toolResponse;

      expect(hookResponse(await runNeutral("write-existing"), "toolu_write")).toEqual({
        type: "update",
        filePath: expect.stringMatching(/old\.ts$/),
      });
      expect(hookResponse(await runNeutral("edit-with-permission"), "toolu_edit")).toEqual({
        filePath: expect.stringMatching(/app\.ts$/),
        userModified: false,
        replaceAll: false,
      });
      // A client that did not opt in keeps the whole toolResponse.
      expect(hookResponse(run("plain", "edit-with-permission").raw, "toolu_edit")).toMatchObject({
        oldString: "const value = 1;",
        newString: "const value = 2;",
        originalFile: "line 1\nconst value = 1;\nline 3\n",
        structuredPatch: expect.any(Array),
      });
    });

    it("sends only the neutral form to a client that also declares the AIR diffPatch", async () => {
      const recorded = await runNeutral("edit-with-permission", "air");

      expect(initializeMeta(await runNeutral("session-setup", "air"))).toMatchObject({
        diffPatch: { version: 1, format: "git_patch" },
        // The AIR capability list stays that of an AIR client.
        jetbrains: { air: { capabilities: expect.arrayContaining(["diffPatch"]) } },
      });
      expect(neutralDiffPatches(permissionRequests(recorded))).toEqual([
        patch(expect.stringContaining("+const value = 2;\n")),
      ]);
      expect(
        metaObjects(recorded).filter(({ meta }) => (meta as any).jetbrains?.air?.diffPatch),
      ).toEqual([]);
    });
  });

  describe("client-neutral sessionFailure", () => {
    /** Runs a scenario for a client that also opts into the neutral session failure. */
    async function runNeutral(name: string, base: "plain" | "air"): Promise<Recorded[]> {
      resetIds();
      const profile: Profile = {
        name: base,
        capabilities: {
          ...PROFILES[base].capabilities,
          _meta: { ...PROFILES[base].capabilities._meta, sessionFailure: { version: 1 } },
        },
      };
      const scenario = SCENARIOS.find((candidate) => candidate.name === name)!;
      return (await runScenario(Agent, profile, scenario)).normalized;
    }
    const initializeMeta = (recorded: Recorded[]) =>
      (recorded.find((record) => record.kind === "initialize")!.payload as Record<string, any>)
        ._meta;

    const runDeclared = async (name: string, base: "plain" | "air") => {
      resetIds();
      const scenario = SCENARIOS.find((candidate) => candidate.name === name)!;
      return (await runScenario(Agent, PROFILES[base], scenario)).normalized;
    };

    it.each(["plain", "air"] as const)(
      "adds only the advert to the %s initialize response",
      async (base) => {
        const neutral = await runNeutral("session-setup", base);
        const declared = await runDeclared("session-setup", base);
        const { sessionFailure, ...rest } = initializeMeta(neutral);

        expect(sessionFailure).toEqual({ version: 1 });
        expect(initializeMeta(declared)?.sessionFailure).toBeUndefined();
        expect(rest).toEqual(initializeMeta(declared));
        const others = (recorded: Recorded[]) => recorded.filter((r) => r.kind !== "initialize");
        expect(toJsonLines(others(neutral))).toBe(toJsonLines(others(declared)));
      },
    );

    it.each(["plain", "air"] as const)(
      "leaves the %s traffic of a turn without failures unchanged",
      async (base) => {
        const scenario = "edit-with-permission";
        expect(toJsonLines(await runNeutral(scenario, base))).toBe(
          toJsonLines(await runDeclared(scenario, base)),
        );
      },
    );
  });

  describe("client-neutral agentFileChangeReport", () => {
    /** Runs a scenario for a client that also opts into the neutral file-change report. */
    async function runNeutral(name: string, base: "plain" | "air"): Promise<Recorded[]> {
      resetIds();
      const profile: Profile = {
        name: base,
        capabilities: {
          ...PROFILES[base].capabilities,
          _meta: { ...PROFILES[base].capabilities._meta, agentFileChangeReport: { version: 1 } },
        },
      };
      const scenario = SCENARIOS.find((candidate) => candidate.name === name)!;
      return (await runScenario(Agent, profile, scenario)).normalized;
    }
    const runDeclared = async (name: string, base: "plain" | "air") => {
      resetIds();
      const scenario = SCENARIOS.find((candidate) => candidate.name === name)!;
      return (await runScenario(Agent, PROFILES[base], scenario)).normalized;
    };
    const initializeMeta = (recorded: Recorded[]) =>
      (recorded.find((record) => record.kind === "initialize")!.payload as Record<string, any>)
        ._meta;

    it.each(["plain", "air"] as const)(
      "adds only the advert to the %s initialize response",
      async (base) => {
        const neutral = await runNeutral("session-setup", base);
        const declared = await runDeclared("session-setup", base);
        const { agentFileChangeReport, ...rest } = initializeMeta(neutral);

        expect(agentFileChangeReport).toEqual({ version: 1 });
        expect(rest).toEqual(initializeMeta(declared));
        const others = (recorded: Recorded[]) => recorded.filter((r) => r.kind !== "initialize");
        expect(toJsonLines(others(neutral))).toBe(toJsonLines(others(declared)));
      },
    );

    it.each(["plain", "air"] as const)(
      "leaves the %s traffic of a turn that requests no report unchanged",
      async (base) => {
        const scenario = "edit-with-permission";
        expect(toJsonLines(await runNeutral(scenario, base))).toBe(
          toJsonLines(await runDeclared(scenario, base)),
        );
      },
    );
  });

  describe("client-neutral planFile", () => {
    const plan = "# Plan\n1. Do it";
    /** The hex SHA-256 of the UTF-8 plan text. */
    const sha256 = "96e7885d43adc3273af3e9831772f0e76a6823a61bf311ce7f2d564cba5757d5";

    /** Runs a scenario for a plain or AIR client that also opts into the neutral plan file. */
    async function runNeutral(
      scenario: Scenario | string,
      base: "plain" | "air" = "plain",
    ): Promise<Recorded[]> {
      resetIds();
      const profile: Profile = {
        name: base,
        capabilities: {
          ...PROFILES[base].capabilities,
          _meta: { ...PROFILES[base].capabilities._meta, planFile: { version: 1 } },
        },
      };
      const found =
        typeof scenario === "string"
          ? SCENARIOS.find((candidate) => candidate.name === scenario)!
          : scenario;
      return (await runScenario(Agent, profile, found)).raw;
    }
    const initializeMeta = (recorded: Recorded[]) =>
      (recorded.find((record) => record.kind === "initialize")!.payload as Record<string, any>)
        ._meta;
    const planUpdates = (recorded: Recorded[]) =>
      updates(recorded).filter((update) => update.sessionUpdate === "plan_update");

    /** An approved ExitPlanMode whose plan file exists, for a client with plan operations. */
    const planFileScenario: Scenario = {
      name: "exit-plan-file",
      capabilities: { plan: {} },
      files: { "plans/plan.md": plan },
      turns: [
        async function* (ctx) {
          const planFilePath = path.join(ctx.cwd, "plans", "plan.md");
          yield* streamMessage("msg_toolu_plan", [
            { type: "tool_use", id: "toolu_plan", name: "ExitPlanMode", input: {} },
          ]);
          yield* toolCall(
            ctx,
            { id: "toolu_plan", name: "ExitPlanMode", input: { plan, planFilePath } },
            {
              ask: true,
              content: `User has approved your plan.\n\n## Approved Plan:\n${plan}`,
              structured: { plan, isAgent: false, filePath: planFilePath },
            },
          );
          yield result();
        },
      ],
    };

    // v0.115.0 (#1754) advertises the subagents form of sessionRead to a client that declares
    // subagents (the RFD form, as Alas does); the client-neutral planFile stays a top-level sibling
    // of it.
    it("advertises planFile next to the subagents sessionRead of a client that declares subagents and opts in", async () => {
      const response = await new Agent({} as never, { log: () => {}, error: () => {} }).initialize({
        protocolVersion: 1,
        clientCapabilities: { subagents: {}, _meta: { planFile: { version: 1 } } },
      });

      expect(response._meta?.planFile).toEqual({ version: 1 });
      expect(response._meta?.sessionRead).toEqual({
        supported: true,
        subagents: {},
        filters: { subagents: {} },
      });
    });

    // Only an object whose `version` is an integer of at least 1 opts in, and the
    // initialize response advertises nothing to any other declaration.
    it.each([true, "1", [1], null, {}, { version: 0 }, { version: 1.5 }, { version: "1" }])(
      "advertises no planFile to a client whose opt-in is %j, and planFile for version 2",
      async (declaration) => {
        const initialize = (value: unknown) =>
          new Agent({} as never, { log: () => {}, error: () => {} }).initialize({
            protocolVersion: 1,
            clientCapabilities: { _meta: { planFile: value } } as any,
          });

        expect((await initialize(declaration))._meta?.planFile).toBeUndefined();
        expect((await initialize({ version: 2 }))._meta?.planFile).toEqual({ version: 1 });
      },
    );

    // v0.120.1 (#1923) adds the v1 client capability `session.tokenUsage`: such a client takes
    // `token_usage` updates instead of the prompt response's `usage`. It changes nothing in
    // `initialize`, so the client-neutral planFile stays advertised next to async-tasks for a
    // client that declares all of them.
    it("advertises planFile next to the provider-neutral async-tasks of a client that also declares session.tokenUsage", async () => {
      const response = await new Agent({} as never, { log: () => {}, error: () => {} }).initialize({
        protocolVersion: 1,
        clientCapabilities: {
          session: { tokenUsage: {} },
          _meta: { planFile: { version: 1 }, "async-tasks": true },
        },
      });

      expect(response._meta?.planFile).toEqual({ version: 1 });
      expect(response._meta?.["async-tasks"]).toMatchObject({ version: 1, actions: ["stop"] });
    });

    // v0.117.0 (#1750): modelList joins the AIR capability list of initialize, next
    // to sessionWriterGuard; the client-neutral planFile key stays a top-level sibling of jetbrains.
    it("advertises planFile next to the AIR modelList of a client that declares both", async () => {
      const response = await new Agent({} as never, { log: () => {}, error: () => {} }).initialize({
        protocolVersion: 1,
        clientCapabilities: {
          _meta: {
            planFile: { version: 1 },
            jetbrains: {
              air: { version: 1, capabilities: ["sessionRewind", "sessionWriterGuard"] },
            },
          },
        },
      });

      expect(response._meta?.planFile).toEqual({ version: 1 });
      expect((response._meta?.jetbrains as any)?.air?.capabilities).toEqual(
        expect.arrayContaining(["sessionWriterGuard", "modelList"]),
      );
    });

    it("advertises the plan file only to a client that opts in", async () => {
      expect(initializeMeta(await runNeutral("session-setup")).planFile).toEqual({ version: 1 });
      expect(initializeMeta(run("plain", "session-setup").raw)?.planFile).toBeUndefined();
      expect(initializeMeta(run("air", "session-setup").raw)?.planFile).toBeUndefined();
    });

    it("adds the plan file to the tool call and the permission request, and keeps the plan text", async () => {
      const recorded = await runNeutral(planFileScenario);
      const [request] = permissionRequests(recorded);
      const planFile = {
        version: 1,
        planId: "plan-mode:toolu_plan",
        path: expect.stringMatching(/plans\/plan\.md$/),
        sha256,
      };

      expect(request.toolCall).toMatchObject({
        _meta: { planFile },
        rawInput: { plan, planFilePath: planFile.path },
        content: [{ type: "content", content: { type: "text", text: plan } }],
      });
      expect(path.isAbsolute(request.toolCall._meta.planFile.path)).toBe(true);
      const reports = toolCallReports(recorded, "toolu_plan");
      // The streamed input has no plan, so the first report has no plan file.
      expect(reports[0]._meta).not.toHaveProperty("planFile");
      // Each later report has the plan file, with the path once the input names it.
      for (const report of reports.slice(1)) {
        expect(report._meta.planFile).toEqual(
          report.rawInput?.planFilePath || report.status === "completed"
            ? planFile
            : { version: 1, planId: "plan-mode:toolu_plan", sha256 },
        );
      }
      expect(reports.at(-1)).toMatchObject({ status: "completed", _meta: { planFile } });
      // No clear call.
      expect(
        toolCallReports(recorded).filter((report) => report.toolCallId !== "toolu_plan"),
      ).toEqual([]);
      expect(planUpdates(recorded)).toEqual([
        {
          sessionUpdate: "plan_update",
          plan: { type: "markdown", planId: "plan-mode:toolu_plan", content: plan },
        },
      ]);
    });

    // v0.117.1 (#1825): the request offers no clear-context option, even with
    // Claude Code's showClearContextOnPlanAccept setting on (since v0.108.0,
    // #1627, the setting had decided). The plan file goes with the request
    // with the setting on or off.
    it("adds the plan file to the request, which offers no clear-context option whatever Claude Code's setting says", async () => {
      const planFile = {
        version: 1,
        planId: "plan-mode:toolu_plan",
        path: expect.stringMatching(/plans\/plan\.md$/),
        sha256,
      };
      const clearOptions = (request: Record<string, any>) =>
        (request.options as { optionId: string }[])
          .map((option) => option.optionId)
          .filter((optionId) => optionId.startsWith("exit-plan-clear-"));
      const [off] = permissionRequests(await runNeutral(planFileScenario));
      const [on] = permissionRequests(
        await runNeutral({
          ...planFileScenario,
          name: "exit-plan-file-clear-context",
          files: {
            ...planFileScenario.files,
            ".claude/settings.json": JSON.stringify({ showClearContextOnPlanAccept: true }),
          },
        }),
      );

      for (const request of [off, on]) {
        expect(clearOptions(request)).toEqual([]);
        expect(request.toolCall._meta.planFile).toEqual(planFile);
        expect(request.toolCall.rawInput).toEqual({ plan, planFilePath: planFile.path });
      }
    });

    it("leaves out the path when the CLI names no plan file", async () => {
      const [request] = permissionRequests(await runNeutral("exit-plan-approve"));

      expect(request.toolCall._meta.planFile).toEqual({
        version: 1,
        planId: "plan-mode:toolu_plan",
        sha256,
      });
      expect(request.toolCall.rawInput).toEqual({ plan });
    });

    it("links a replayed plan to its review", async () => {
      const recorded = await runNeutral({
        name: "replayed-plan",
        capabilities: { plan: {} },
        transcript: ({ sessionId }) => [
          {
            type: "assistant",
            uuid: "00000000-0000-4000-8000-00000000f101",
            session_id: sessionId,
            parent_tool_use_id: null,
            message: {
              id: "msg_r_plan",
              role: "assistant",
              model: "claude-sonnet-4-6",
              content: [
                { type: "tool_use", id: "toolu_r_plan", name: "ExitPlanMode", input: { plan } },
              ],
            },
          },
          {
            type: "user",
            uuid: "00000000-0000-4000-8000-00000000f102",
            session_id: sessionId,
            parent_tool_use_id: null,
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: "toolu_r_plan",
                  content: "User has approved your plan.",
                },
              ],
            },
          },
        ],
        turns: [],
      });

      expect(planUpdates(recorded)).toEqual([
        {
          sessionUpdate: "plan_update",
          plan: { type: "markdown", planId: "plan-mode:toolu_r_plan", content: plan },
        },
      ]);
    });

    it("sends only the neutral form to a client that also declares the AIR planFile", async () => {
      const recorded = await runNeutral(planFileScenario, "air");
      const [request] = permissionRequests(recorded);

      expect(initializeMeta(await runNeutral("session-setup", "air"))).toMatchObject({
        planFile: { version: 1 },
        // The AIR capability list stays that of an AIR client.
        jetbrains: { air: { capabilities: expect.arrayContaining(["planFile"]) } },
      });
      expect(request.toolCall._meta.planFile).toMatchObject({
        planId: "plan-mode:toolu_plan",
        sha256,
      });
      // The plan text stays: no AIR path in its place, and no clear call.
      expect(request.toolCall.rawInput).toEqual({ plan, planFilePath: expect.any(String) });
      expect(JSON.stringify(recorded)).not.toContain("plan-file-clear");
    });
  });
});

/** The `_meta.diffPatch` of every diff block in a message. */
function neutralDiffPatches(value: unknown): Record<string, unknown>[] {
  return metaObjects(value)
    .map(({ meta }) => meta.diffPatch)
    .filter((patch): patch is Record<string, unknown> => !!patch && typeof patch === "object");
}

/** A Write that changes the file on disk before its PostToolUse hook runs. */
function writtenFileScenario(): Scenario {
  return {
    name: "write-on-disk",
    files: { "old.ts": "export const x = 0;\n" },
    turns: [
      async function* (ctx) {
        const file = path.join(ctx.cwd, "old.ts");
        const input = { file_path: file, content: "export const x = 1;\n" };
        yield* assistantTurn("msg_write", [
          { type: "tool_use", id: "toolu_write", name: "Write", input },
        ]);
        fs.writeFileSync(file, input.content);
        yield toolResult("toolu_write", `The file ${file} has been updated successfully.`);
        await ctx.postToolUse("toolu_write", "Write", input, {
          type: "update",
          filePath: file,
          content: input.content,
          structuredPatch: [
            {
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              lines: ["-export const x = 0;", "+export const x = 1;"],
            },
          ],
          originalFile: "export const x = 0;\n",
        });
        yield result();
      },
    ],
  };
}

/** A session/load of a Write over an existing file and of an Edit. */
function replayedEditsScenario(): Scenario {
  return {
    name: "replayed-edits",
    files: { "old.ts": "export const x = 0;\n", "app.ts": "line 1\nconst value = 1;\n" },
    transcript: ({ cwd, sessionId }) => [
      {
        type: "user",
        uuid: "00000000-0000-4000-8000-00000000f001",
        session_id: sessionId,
        parent_tool_use_id: null,
        message: { role: "user", content: "Change both files" },
      },
      {
        type: "assistant",
        uuid: "00000000-0000-4000-8000-00000000f002",
        session_id: sessionId,
        parent_tool_use_id: null,
        message: {
          id: "msg_r_edits",
          role: "assistant",
          model: "claude-sonnet-4-6",
          content: [
            {
              type: "tool_use",
              id: "toolu_r_write",
              name: "Write",
              input: { file_path: path.join(cwd, "old.ts"), content: "export const x = 1;\n" },
            },
            {
              type: "tool_use",
              id: "toolu_r_edit",
              name: "Edit",
              input: {
                file_path: path.join(cwd, "app.ts"),
                old_string: "const value = 1;",
                new_string: "const value = 2;",
              },
            },
          ],
        },
      },
    ],
    turns: [],
  };
}
