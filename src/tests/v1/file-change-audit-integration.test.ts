import type { Options, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { SessionNotification } from "@agentclientprotocol/sdk/unstable";
import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaudeAcpAgent as ClaudeAcpAgentType } from "../../v1/acp-agent.js";
import type { AcpClient } from "../../acp-client.js";
import {
  AGENT_FILE_CHANGE_REPORT_CAPABILITY,
  type AgentFileChangeReportResult,
  NEUTRAL_AGENT_FILE_CHANGE_REPORT_UNCERTAINTY,
} from "../../file-change-audit.js";
import type { Pushable } from "../../utils.js";

type Scenario =
  | "reported"
  | "providerError"
  | "localOnly"
  | "waitForCancel"
  | "waitForCheckpointCancel"
  | "subagentEdit"
  | "subagentEditError"
  | "cutOffAdvisor";
let scenario: Scenario = "reported";
let observedOptions: Options | undefined;
let replayMessages: unknown[] = [];
let turnActivated = Promise.resolve();
let resolveTurnActivated = () => {};
let resolveCheckpointPreview = () => {};
const rewindFiles = vi.fn();

vi.mock("@anthropic-ai/claude-agent-sdk", async () => {
  const actual = await vi.importActual<typeof import("@anthropic-ai/claude-agent-sdk")>(
    "@anthropic-ai/claude-agent-sdk",
  );
  return {
    ...actual,
    getSessionMessages: vi.fn(async () => replayMessages),
    query: ({ prompt, options }: { prompt: Pushable<SDKUserMessage>; options: Options }) => {
      observedOptions = options;
      let resolveInterrupt = () => {};
      const interrupted = new Promise<void>((resolve) => {
        resolveInterrupt = resolve;
      });
      rewindFiles.mockImplementation(() => {
        if (scenario === "waitForCheckpointCancel") {
          return new Promise((resolve) => {
            resolveCheckpointPreview = () =>
              resolve({
                canRewind: true,
                filesChanged: ["src/late.ts"],
                insertions: 1,
                deletions: 0,
              });
          });
        }
        return Promise.resolve({
          canRewind: true,
          filesChanged:
            scenario === "subagentEdit" || scenario === "subagentEditError"
              ? ["README.md"]
              : ["src/changed.ts"],
          insertions: 4,
          deletions: 1,
        });
      });
      return Object.assign(runTurn(prompt, interrupted), {
        initializationResult: async () => ({
          models: [
            {
              value: "claude-sonnet-4-6",
              displayName: "Claude Sonnet",
              description: "Fast",
              supportsAutoMode: true,
            },
          ],
        }),
        setModel: vi.fn(async () => {}),
        setPermissionMode: vi.fn(async () => {}),
        supportedAgents: vi.fn(async () => []),
        supportedCommands: vi.fn(async () => []),
        getContextUsage: vi.fn(async () => ({ totalTokens: 0, rawMaxTokens: 200000 })),
        rewindFiles,
        interrupt: vi.fn(async () => {
          resolveInterrupt();
          return undefined;
        }),
        close: vi.fn(),
      });
    },
  };
});

vi.mock("../../tools.js", async () => ({
  ...(await vi.importActual<typeof import("../../tools.js")>("../../tools.js")),
  registerHookCallback: vi.fn(),
}));

function assistantMessage(text: string) {
  return {
    type: "assistant" as const,
    parent_tool_use_id: null,
    uuid: randomUUID(),
    session_id: "sdk-session",
    message: {
      role: "assistant" as const,
      model: "claude-sonnet-4-6",
      stop_reason: "end_turn",
      usage: {
        input_tokens: 1,
        output_tokens: 1,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
      content: [{ type: "text", text }],
    },
  };
}

function successResult() {
  return {
    type: "result" as const,
    subtype: "success" as const,
    stop_reason: "end_turn",
    is_error: false,
    result: "",
    errors: [],
    duration_ms: 0,
    duration_api_ms: 0,
    num_turns: 1,
    total_cost_usd: 0,
    usage: {
      input_tokens: 2,
      output_tokens: 2,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
    modelUsage: {},
    permission_denials: [],
    uuid: randomUUID(),
    session_id: "sdk-session",
  };
}

async function* runTurn(input: Pushable<SDKUserMessage>, interrupted: Promise<void>) {
  const iterator = input[Symbol.asyncIterator]();
  const { value: userMessage } = await iterator.next();
  if (!userMessage) return;

  if (scenario === "localOnly") {
    yield { ...successResult(), result: "Local command output" };
    return;
  }

  yield {
    type: "user" as const,
    message: userMessage.message,
    parent_tool_use_id: null,
    uuid: userMessage.uuid,
    session_id: "sdk-session",
    isReplay: true,
  };
  resolveTurnActivated();

  if (scenario === "waitForCancel") {
    await interrupted;
    yield {
      type: "system" as const,
      subtype: "session_state_changed" as const,
      state: "idle" as const,
      uuid: randomUUID(),
      session_id: "sdk-session",
    };
    return;
  }

  if (scenario === "providerError") {
    yield {
      ...successResult(),
      is_error: true,
      result: "Provider failed",
      errors: ["Provider failed"],
    };
    return;
  }

  if (scenario === "subagentEdit" || scenario === "subagentEditError") {
    const parentToolUseId = "toolu_agent_1";
    const editToolUseId = "toolu_subagent_edit";
    yield {
      ...assistantMessage("Editing"),
      parent_tool_use_id: parentToolUseId,
      message: {
        ...assistantMessage("Editing").message,
        stop_reason: "tool_use",
        content: [
          {
            type: "tool_use" as const,
            id: editToolUseId,
            name: "Edit",
            input: {
              file_path: path.join(process.cwd(), "GEMINI.md"),
              old_string: "a",
              new_string: "b",
            },
          },
        ],
      },
    };
    yield {
      type: "user" as const,
      parent_tool_use_id: parentToolUseId,
      uuid: randomUUID(),
      session_id: "sdk-session",
      message: {
        role: "user" as const,
        content: [
          {
            type: "tool_result" as const,
            tool_use_id: editToolUseId,
            content: scenario === "subagentEditError" ? "Edit failed" : "Edited",
            is_error: scenario === "subagentEditError",
          },
        ],
      },
    };
  }

  if (scenario === "cutOffAdvisor") {
    // A reply makes an advisor server tool call and goes silent. Claude Code
    // gives up on it and asks again: the next reply starts with a text block.
    const advisor = { type: "server_tool_use", id: "srvtoolu_advisor", name: "advisor", input: {} };
    const streamEvent = (event: Record<string, unknown>) => ({
      type: "stream_event" as const,
      parent_tool_use_id: null,
      uuid: randomUUID(),
      session_id: "sdk-session",
      event,
    });
    const replyStart = (id: string) =>
      streamEvent({
        type: "message_start",
        message: { id, model: "claude-sonnet-4-6", usage: { input_tokens: 1, output_tokens: 1 } },
      });
    yield replyStart("msg_cut_off");
    yield streamEvent({ type: "content_block_start", index: 0, content_block: advisor });
    const call = assistantMessage("");
    yield { ...call, message: { ...call.message, id: "msg_cut_off", content: [advisor] } };
    yield replyStart("msg_asked_again");
    yield streamEvent({
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    });
  }

  yield assistantMessage("Visible answer");
  yield successResult();
}

describe("native file-change report integration", () => {
  beforeEach(() => {
    scenario = "reported";
    observedOptions = undefined;
    replayMessages = [];
    rewindFiles.mockReset();
    resolveCheckpointPreview = () => {};
    turnActivated = new Promise<void>((resolve) => {
      resolveTurnActivated = resolve;
    });
  });

  const negotiatedCapabilities = {
    _meta: {
      jetbrains: {
        air: {
          version: 1,
          capabilities: [AGENT_FILE_CHANGE_REPORT_CAPABILITY, "sessionFailure"],
        },
      },
    },
  };

  async function createAgent(
    updates: SessionNotification[],
    capabilities: Record<string, unknown> = negotiatedCapabilities,
  ) {
    const client = {
      sessionUpdate: async (notification: SessionNotification) => void updates.push(notification),
      requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
      readTextFile: async () => ({ content: "" }),
      writeTextFile: async () => ({}),
    } as unknown as AcpClient;
    const { ClaudeAcpAgent } = await import("../../v1/acp-agent.js");
    const agent: ClaudeAcpAgentType = new ClaudeAcpAgent(client, {
      log: () => {},
      error: () => {},
    });
    await agent.initialize({
      protocolVersion: 1,
      clientCapabilities: capabilities,
    });
    const { sessionId } = await agent.newSession({ cwd: process.cwd(), mcpServers: [] });
    return { agent, sessionId };
  }

  function reports(updates: SessionNotification[]): AgentFileChangeReportResult[] {
    return updates.flatMap((notification) => {
      if (notification.update.sessionUpdate !== "session_info_update") return [];
      const meta = notification.update._meta as
        | {
            jetbrains?: {
              air?: { agentFileChangeReport?: AgentFileChangeReportResult };
            };
          }
        | undefined;
      const report = meta?.jetbrains?.air?.agentFileChangeReport;
      return report ? [report] : [];
    });
  }

  /** The session-info `_meta` of a notification, when it holds a report in either form. */
  function reportedMeta(notification: SessionNotification): Record<string, any> | undefined {
    if (notification.update.sessionUpdate !== "session_info_update") return undefined;
    const meta = notification.update._meta as Record<string, any> | undefined;
    return meta?.agentFileChangeReport || meta?.jetbrains?.air?.agentFileChangeReport
      ? meta
      : undefined;
  }

  function prompt(sessionId: string, requestId: string, text: string) {
    return {
      sessionId,
      prompt: [{ type: "text" as const, text }],
      _meta: {
        jetbrains: {
          air: {
            agentFileChangeReportRequest: { version: 1, requestId },
          },
        },
      },
    };
  }

  it("enables native checkpointing and reports its dry-run paths", async () => {
    const updates: SessionNotification[] = [];
    const { agent, sessionId } = await createAgent(updates);

    await expect(
      agent.prompt(prompt(sessionId, "request-native", "Change a file")),
    ).resolves.toMatchObject({ stopReason: "end_turn" });

    expect(observedOptions?.enableFileCheckpointing).toBe(true);
    expect(observedOptions?.mcpServers).not.toHaveProperty("claude_agent_acp");
    expect(observedOptions?.hooks?.Stop).toBeUndefined();
    expect(rewindFiles).toHaveBeenCalledTimes(1);
    expect(rewindFiles).toHaveBeenCalledWith(expect.any(String), { dryRun: true });
    expect(reports(updates)).toEqual([
      {
        version: 1,
        requestId: "request-native",
        status: "reported",
        paths: [path.join(process.cwd(), "src/changed.ts")],
        declaredComplete: false,
        truncated: false,
      },
    ]);

    await agent.dispose();
  });

  it("keeps the exact bytes of an AIR report", async () => {
    const updates: SessionNotification[] = [];
    const { agent, sessionId } = await createAgent(updates);

    await agent.prompt(prompt(sessionId, "request-air", "Change a file"));

    const update = updates.find((notification) => reportedMeta(notification) !== undefined);
    const changed = JSON.stringify(path.join(process.cwd(), "src/changed.ts"));
    expect(JSON.stringify(update?.update)).toBe(
      `{"sessionUpdate":"session_info_update","_meta":{"jetbrains":{"air":{"version":1,"agentFileChangeReport":{"version":1,"requestId":"request-air","status":"reported","paths":[${changed}],"declaredComplete":false,"truncated":false}}}}}`,
    );
    await agent.dispose();
  });

  it("does not inspect a checkpoint when the prompt did not request a report", async () => {
    const updates: SessionNotification[] = [];
    const { agent, sessionId } = await createAgent(updates);

    await agent.prompt({ sessionId, prompt: [{ type: "text", text: "No report" }] });

    expect(rewindFiles).not.toHaveBeenCalled();
    expect(reports(updates)).toEqual([]);
    await agent.dispose();
  });

  it("publishes providerError without attempting checkpoint inspection", async () => {
    scenario = "providerError";
    const updates: SessionNotification[] = [];
    const { agent, sessionId } = await createAgent(updates);

    await expect(agent.prompt(prompt(sessionId, "request-error", "Fail"))).resolves.toBeDefined();

    expect(rewindFiles).not.toHaveBeenCalled();
    expect(reports(updates)).toEqual([
      {
        version: 1,
        requestId: "request-error",
        status: "unavailable",
        reason: "providerError",
      },
    ]);
    await agent.dispose();
  });

  it("publishes cancelled without attempting checkpoint inspection", async () => {
    scenario = "waitForCancel";
    const updates: SessionNotification[] = [];
    const { agent, sessionId } = await createAgent(updates);
    const result = agent.prompt(prompt(sessionId, "request-cancel", "Wait"));
    await turnActivated;

    await agent.cancel({ sessionId });
    await expect(result).resolves.toMatchObject({ stopReason: "cancelled" });

    expect(rewindFiles).not.toHaveBeenCalled();
    expect(reports(updates)).toEqual([
      {
        version: 1,
        requestId: "request-cancel",
        status: "unavailable",
        reason: "cancelled",
      },
    ]);
    await agent.dispose();
  });

  it("lets cancellation settle a turn while checkpoint inspection is pending", async () => {
    scenario = "waitForCheckpointCancel";
    const updates: SessionNotification[] = [];
    const { agent, sessionId } = await createAgent(updates);
    const result = agent.prompt(prompt(sessionId, "request-checkpoint-cancel", "Change a file"));
    await vi.waitFor(() => expect(rewindFiles).toHaveBeenCalledTimes(1));

    await agent.cancel({ sessionId });
    await expect(result).resolves.toMatchObject({ stopReason: "cancelled" });
    await vi.waitFor(() =>
      expect(reports(updates)).toEqual([
        {
          version: 1,
          requestId: "request-checkpoint-cancel",
          status: "unavailable",
          reason: "cancelled",
        },
      ]),
    );

    resolveCheckpointPreview();
    await agent.dispose();
  });

  /** A subagent's successful file-tool edit is added to the checkpoint paths. */
  it("reports files that only a subagent edited alongside the checkpoint paths", async () => {
    scenario = "subagentEdit";
    const updates: SessionNotification[] = [];
    const { agent, sessionId } = await createAgent(updates);

    await agent.prompt(prompt(sessionId, "request-subagent", "Delegate an edit"));

    expect(reports(updates)).toEqual([
      {
        version: 1,
        requestId: "request-subagent",
        status: "reported",
        paths: [path.join(process.cwd(), "README.md"), path.join(process.cwd(), "GEMINI.md")],
        declaredComplete: false,
        truncated: false,
      },
    ]);
    await agent.dispose();
  });

  /** A subagent edit whose tool result is an error did not change the file. */
  it("does not report a subagent edit that failed", async () => {
    scenario = "subagentEditError";
    const updates: SessionNotification[] = [];
    const { agent, sessionId } = await createAgent(updates);

    await agent.prompt(prompt(sessionId, "request-subagent-error", "Delegate an edit"));

    expect(reports(updates)).toEqual([
      {
        version: 1,
        requestId: "request-subagent-error",
        status: "reported",
        paths: [path.join(process.cwd(), "README.md")],
        declaredComplete: false,
        truncated: false,
      },
    ]);
    await agent.dispose();
  });

  describe("client-neutral form", () => {
    const optIn = { agentFileChangeReport: { version: 1 } };
    const neutralCapabilities = { _meta: optIn };
    const bothCapabilities = { _meta: { ...negotiatedCapabilities._meta, ...optIn } };

    function neutralPrompt(sessionId: string, requestId: unknown, text = "Change a file") {
      return {
        sessionId,
        prompt: [{ type: "text" as const, text }],
        _meta: { agentFileChangeReportRequest: { version: 1, requestId } },
      };
    }

    /** Every report in the updates, with the form that it came in. */
    function reportsByForm(updates: SessionNotification[]) {
      return updates.flatMap((notification) => {
        const meta = reportedMeta(notification);
        return meta ? [meta] : [];
      });
    }

    const reportedChange = (requestId: string, paths: string[]) => ({
      version: 1,
      requestId,
      status: "reported",
      paths: paths.map((file) => path.join(process.cwd(), file)),
      declaredComplete: false,
      truncated: false,
      uncertainty: NEUTRAL_AGENT_FILE_CHANGE_REPORT_UNCERTAINTY,
    });

    it("enables checkpointing and reports at top level before the prompt response", async () => {
      const updates: SessionNotification[] = [];
      const { agent, sessionId } = await createAgent(updates, neutralCapabilities);
      let reportsAtResponse = 0;

      await agent
        .prompt(neutralPrompt(sessionId, "request-neutral"))
        .then(() => (reportsAtResponse = reportsByForm(updates).length));

      expect(reportsAtResponse).toBe(1);
      expect(observedOptions?.enableFileCheckpointing).toBe(true);
      expect(rewindFiles).toHaveBeenCalledTimes(1);
      expect(reportsByForm(updates)).toEqual([
        { agentFileChangeReport: reportedChange("request-neutral", ["src/changed.ts"]) },
      ]);
      await agent.dispose();
    });

    // v0.117.1 (#1824) refuses a typed /clear before a turn starts. Its request gets no
    // report, and the next prompt of the session reports its own change.
    it("sends no report for a /clear that the adapter refuses, and reports the next prompt", async () => {
      const updates: SessionNotification[] = [];
      const { agent, sessionId } = await createAgent(updates, neutralCapabilities);

      await expect(
        agent.prompt(neutralPrompt(sessionId, "request-clear", "/clear")),
      ).rejects.toMatchObject({ code: -32600 });
      expect(reportsByForm(updates)).toEqual([]);

      await agent.prompt(neutralPrompt(sessionId, "request-after-clear"));
      expect(reportsByForm(updates)).toEqual([
        { agentFileChangeReport: reportedChange("request-after-clear", ["src/changed.ts"]) },
      ]);
      await agent.dispose();
    });

    // session/load sets up the reporter in the negotiated form, as session/new does.
    it("reports at top level on the first prompt of a loaded session", async () => {
      const updates: SessionNotification[] = [];
      const { agent } = await createAgent(updates, neutralCapabilities);
      const loadedId = randomUUID();

      await agent.loadSession({ sessionId: loadedId, cwd: process.cwd(), mcpServers: [] });
      await agent.prompt(neutralPrompt(loadedId, "request-loaded"));

      expect(observedOptions?.resume).toBe(loadedId);
      expect(observedOptions?.enableFileCheckpointing).toBe(true);
      expect(
        updates
          .filter((notification) => notification.sessionId === loadedId)
          .flatMap((n) => {
            const meta = reportedMeta(n);
            return meta ? [meta] : [];
          }),
      ).toEqual([{ agentFileChangeReport: reportedChange("request-loaded", ["src/changed.ts"]) }]);
      await agent.dispose();
    });

    // session/resume sets up the reporter in the negotiated form too.
    it("reports at top level on the first prompt of a resumed session", async () => {
      const updates: SessionNotification[] = [];
      const { agent } = await createAgent(updates, neutralCapabilities);
      const resumedId = randomUUID();

      await agent.resumeSession({ sessionId: resumedId, cwd: process.cwd(), mcpServers: [] });
      await agent.prompt(neutralPrompt(resumedId, "request-resumed"));

      expect(observedOptions?.resume).toBe(resumedId);
      expect(observedOptions?.enableFileCheckpointing).toBe(true);
      expect(
        updates
          .filter((notification) => notification.sessionId === resumedId)
          .flatMap((n) => {
            const meta = reportedMeta(n);
            return meta ? [meta] : [];
          }),
      ).toEqual([{ agentFileChangeReport: reportedChange("request-resumed", ["src/changed.ts"]) }]);
      await agent.dispose();
    });

    // The report reads the turn's checkpoint, so the caller's options cannot
    // turn checkpointing off for a client that negotiated the report.
    it("keeps checkpointing on when the caller's options turn it off", async () => {
      const updates: SessionNotification[] = [];
      const { agent } = await createAgent(updates, neutralCapabilities);
      const { sessionId } = await agent.newSession({
        cwd: process.cwd(),
        mcpServers: [],
        _meta: { claudeCode: { options: { enableFileCheckpointing: false } } },
      });

      expect(observedOptions?.enableFileCheckpointing).toBe(true);
      await agent.prompt(neutralPrompt(sessionId, "request-caller-off"));
      expect(
        updates
          .filter((notification) => notification.sessionId === sessionId)
          .flatMap((n) => {
            const meta = reportedMeta(n);
            return meta ? [meta] : [];
          }),
      ).toEqual([
        { agentFileChangeReport: reportedChange("request-caller-off", ["src/changed.ts"]) },
      ]);
      await agent.dispose();
    });

    it("adds a subagent edit to the list", async () => {
      scenario = "subagentEdit";
      const updates: SessionNotification[] = [];
      const { agent, sessionId } = await createAgent(updates, neutralCapabilities);

      await agent.prompt(neutralPrompt(sessionId, "request-subagent"));

      expect(reportsByForm(updates)).toEqual([
        {
          agentFileChangeReport: reportedChange("request-subagent", ["README.md", "GEMINI.md"]),
        },
      ]);
      await agent.dispose();
    });

    it("reports providerError for a turn that resolves with a typed failure", async () => {
      scenario = "providerError";
      const updates: SessionNotification[] = [];
      const { agent, sessionId } = await createAgent(updates, {
        _meta: { ...optIn, sessionFailure: { version: 1 } },
      });

      await expect(
        agent.prompt(neutralPrompt(sessionId, "request-error", "Fail")),
      ).resolves.toMatchObject({ stopReason: "end_turn" });

      expect(rewindFiles).not.toHaveBeenCalled();
      expect(reportsByForm(updates)).toEqual([
        {
          agentFileChangeReport: {
            version: 1,
            requestId: "request-error",
            status: "unavailable",
            reason: "providerError",
          },
        },
      ]);
      await agent.dispose();
    });

    it("reports providerError for a turn that rejects", async () => {
      scenario = "providerError";
      const updates: SessionNotification[] = [];
      const { agent, sessionId } = await createAgent(updates, neutralCapabilities);

      await expect(
        agent.prompt(neutralPrompt(sessionId, "request-reject", "Fail")),
      ).rejects.toThrow();

      expect(rewindFiles).not.toHaveBeenCalled();
      expect(reportsByForm(updates)).toEqual([
        {
          agentFileChangeReport: {
            version: 1,
            requestId: "request-reject",
            status: "unavailable",
            reason: "providerError",
          },
        },
      ]);
      await agent.dispose();
    });

    // v0.108.1 (#1604): a server tool call whose reply Claude Code gave up on
    // closes once the next reply starts, so the turn ends normally and the
    // report lists the change instead of a providerError.
    it("reports the change of a turn whose advisor call Claude Code gave up on", async () => {
      scenario = "cutOffAdvisor";
      const updates: SessionNotification[] = [];
      const { agent, sessionId } = await createAgent(updates, neutralCapabilities);

      await expect(
        agent.prompt(neutralPrompt(sessionId, "request-cut-off")),
      ).resolves.toMatchObject({ stopReason: "end_turn" });

      expect(reportsByForm(updates)).toEqual([
        { agentFileChangeReport: reportedChange("request-cut-off", ["src/changed.ts"]) },
      ]);
      await agent.dispose();
    });

    it("reports cancelled without checkpoint inspection", async () => {
      scenario = "waitForCancel";
      const updates: SessionNotification[] = [];
      const { agent, sessionId } = await createAgent(updates, neutralCapabilities);
      const result = agent.prompt(neutralPrompt(sessionId, "request-cancel", "Wait"));
      await turnActivated;

      await agent.cancel({ sessionId });
      await expect(result).resolves.toMatchObject({ stopReason: "cancelled" });

      expect(rewindFiles).not.toHaveBeenCalled();
      expect(reportsByForm(updates)).toEqual([
        {
          agentFileChangeReport: {
            version: 1,
            requestId: "request-cancel",
            status: "unavailable",
            reason: "cancelled",
          },
        },
      ]);
      await agent.dispose();
    });

    it("ignores a malformed request, and the turn still ends normally", async () => {
      const updates: SessionNotification[] = [];
      const { agent, sessionId } = await createAgent(updates, neutralCapabilities);

      await expect(
        agent.prompt(neutralPrompt(sessionId, "contains spaces")),
      ).resolves.toMatchObject({ stopReason: "end_turn" });

      expect(rewindFiles).not.toHaveBeenCalled();
      expect(reportsByForm(updates)).toEqual([]);
      await agent.dispose();
    });

    it("gives a client that declares both forms only the neutral report", async () => {
      const updates: SessionNotification[] = [];
      const { agent, sessionId } = await createAgent(updates, bothCapabilities);

      await agent.prompt(neutralPrompt(sessionId, "request-both"));

      expect(observedOptions?.enableFileCheckpointing).toBe(true);
      expect(reportsByForm(updates)).toEqual([
        { agentFileChangeReport: reportedChange("request-both", ["src/changed.ts"]) },
      ]);
      await agent.dispose();
    });

    it("does not read the AIR request of a client that declares both forms", async () => {
      const updates: SessionNotification[] = [];
      const { agent, sessionId } = await createAgent(updates, bothCapabilities);

      await agent.prompt(prompt(sessionId, "request-air-place", "Change a file"));

      expect(rewindFiles).not.toHaveBeenCalled();
      expect(reportsByForm(updates)).toEqual([]);
      await agent.dispose();
    });

    it("does not read the top-level request of an AIR client", async () => {
      const updates: SessionNotification[] = [];
      const { agent, sessionId } = await createAgent(updates);

      await agent.prompt(neutralPrompt(sessionId, "request-neutral-place"));

      expect(rewindFiles).not.toHaveBeenCalled();
      expect(reportsByForm(updates)).toEqual([]);
      await agent.dispose();
    });

    it.each([
      ["a client without the opt-in", {}],
      ["a malformed opt-in", { _meta: { agentFileChangeReport: true } }],
    ])("sends no report and enables no checkpointing for %s", async (_label, capabilities) => {
      const updates: SessionNotification[] = [];
      const { agent, sessionId } = await createAgent(updates, capabilities);

      await agent.prompt(neutralPrompt(sessionId, "request-ignored"));

      expect(observedOptions?.enableFileCheckpointing).toBeUndefined();
      expect(rewindFiles).not.toHaveBeenCalled();
      expect(reportsByForm(updates)).toEqual([]);
      await agent.dispose();
    });
  });
});
