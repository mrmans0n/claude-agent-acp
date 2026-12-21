# Alas downstream publication

`mrmans0n/claude-agent-acp` maintains the protected `alas` branch and publishes
`@alas-ide/claude-agent-acp`. The committed manifest keeps the upstream package
name and stable version. The publication workflow rewrites the runner's manifest
to `X.Y.Z-alas.N` and records the upstream version, upstream commit, and protected
source commit.

The existing `0.85.1-alas.1` release is an immutable historical baseline. Its
ancestry is known to contain post-release upstream commits. Do not rebuild,
retag, or republish it. Exact-base enforcement applies to every newer stable
version.

## Protected branch and publication setup

Keep `alas` protected with reviewed pull requests, the strict Build check, one
approval, approval after the last push, deletion disabled, and history rewrites
disabled. Admins remain subject to the same rules. The `npm` environment accepts
deployments only from protected branches and has no required reviewers, so
dispatching the publication workflow is the publication decision.

Disable inherited upstream publication workflows in the fork. Alas publication
runs only through `.github/workflows/publish-alas.yml`, with OIDC provenance and
no npm token stored in Actions.

For the first package creation only, an npm maintainer may publish manually after
running all local gates and inspecting `npm pack --dry-run --json`. Configure the
npm trusted publisher immediately afterward for owner `mrmans0n`, repository
`claude-agent-acp`, workflow `publish-alas.yml`, and environment `npm`.

## Stable release agreement

A synchronization target must satisfy every condition below:

1. Its tag is stable `vX.Y.Z` and `X.Y.Z` is newer than the version in
   `package.json`.
2. GitHub has a release for that exact tag and the release is neither draft nor
   prerelease.
3. Upstream npm `latest` is exactly `X.Y.Z`.
4. The npm version's `gitHead`, when present, equals the tag commit.

`scripts/verify-upstream-release.mjs` enforces this agreement. Both the sync and
publish workflows call it. A disagreement stops the workflow before a candidate
or package can be promoted.

## Patch ledger and sync review

`docs/ALAS_DOWNSTREAM_PATCHES.json` records the downstream functional patches,
their original commits, upstream PRs, affected files, tests, and the last reviewed
stable base. Hotfix patches added after that sync belong in the ledger without
rewriting the historical sync review. The next sync audits them alongside the
existing patches.

The advisor-result patch from upstream PR #1247 completes server-side advisor
calls for plaintext, redacted, and error results. Its contract tests preserve the
failure for genuinely missing results and ensure encrypted advice is not emitted
to the client.

The context-usage patch adds the `_alas/context_usage` request, which returns
`getContextUsage` unchanged so Alas can draw what fills the context window. It
is advertised as `_meta.contextUsage` only to clients that send
`clientCapabilities._meta.contextUsage: true`, so other clients see no change.
Upstream has no equivalent request.

The neutral session index patch exposes the AIR session index (bounded
`session/list` with row metadata, linked-worktree scope, archive filter,
`_session/rename`, `_session/archive`, `_session/unarchive` and the list
subscription) to a client that does not declare `_meta.jetbrains.air`. It opts
in with `clientCapabilities._meta.sessionIndex: { "version": 1 }` and gets the
same payloads under top-level `_meta.sessionIndex`, so Alas keeps the tool call
and subagent formats of a non-AIR client. AIR clients follow only their AIR
capability, and clients that do not opt in see no change.

The settle-at-result patch is dropped. It answered `session/prompt` at the
turn's result for a client that sent `clientCapabilities._meta.settleAtResult:
true`, and advertised `_meta.settleAtResult` back. Upstream v0.108.1 (#1603)
ends a turn at its result for every client in the RFD subagent form
(`clientCapabilities.subagents`), which Alas declares, so the opt-in no longer
changes anything for Alas. Alas stopped reading the advertisement and infers
the behavior from the adapter version instead. The revert and the original
commit are both retired in the ledger so later syncs replay neither.

The subagent-cwd patch carries upstream PR #1496 ahead of its stable release.
A client on the RFD subagent form (`clientCapabilities.subagents`, not AIR)
gets the child's working directory as `subagent_update { sessionId, cwd }`
when it differs from its parent's, for example for an Agent call with
`isolation: "worktree"`, and `cwd: null` when the child is back in its
parent's directory or a replayed child's directory is gone. It needs the
`subagent_update.cwd` field of ACP schema v1.28.0, so the acp-sdk-2-2-0 patch
carries its prerequisite, upstream PR #1491, which moves to
`@agentclientprotocol/sdk` 2.2.0. That carry drops the hunk for
`src/tests/provider-session-configuration.test.ts`, a suite that v0.99.1 does
not have, so its patch-id differs from upstream's and the next sync classifies
it as `overlap`; drop it there once the target tag contains #1491. The
subagent-cwd carry is an exact cherry-pick and is classified `absorbed`.

The neutral fork point patch lets any client fork a session at one agent
message, with a client-neutral form of the AIR fork point. It opts in with `clientCapabilities._meta.forkPoint:
{ "version": 1 }`, gets `_meta.forkPoint { version: 1, boundary: "message" }`
back under ACP v1 and v2, and sends `session/fork`
`_meta.forkPoint { messageId, messageFingerprint?, messageOccurrence? }`. The
lookup is that of the AIR fork point, but a malformed or unmatched fork point
is `invalidParams` with `data.forkPoint` rather than a fork of the whole
session, and the response reports the matched message id and whether the id
or the fingerprint found it. The AIR form is unchanged, and clients that do
not opt in see no change. Upstream has no equivalent.

The neutral-diff-patch patch sends the exact Git patches of the AIR diff patch
to a client that is not AIR. It opts in with `clientCapabilities._meta.diffPatch:
{ "version": 1 }`, gets `_meta.diffPatch { version: 1, format: "git_patch" }`
back under ACP v1 only, and its `diff` blocks carry
`_meta.diffPatch { version: 1, format: "git_patch", text }` with the
placeholders `oldText: null` and `newText: ""`. The approval preview, the
PostToolUse patch and the fallbacks are those of the AIR form, and `rawInput`
leaves out the `Edit` and `Write` file text as it does for AIR. The
PostToolUse `_meta.claudeCode.toolResponse` of an `Edit` or a `Write` also
leaves out its file text. A client that
declares both forms gets the neutral one. The AIR form and ACP v2 are
unchanged, and clients that do not opt in see no change. Upstream has no
equivalent.

The neutral-plan-file patch sends the plan file of an ExitPlanMode to a client
that is not AIR as metadata. It opts in with `clientCapabilities._meta.planFile:
{ "version": 1 }` and gets `_meta.planFile { version: 1 }` back under ACP v1
only. The ExitPlanMode tool call, its updates and the `toolCall` of its
permission request carry `_meta.planFile { version, planId, path, sha256 }`:
the `plan-mode:<tool-call ID>` identity, the absolute plan file when the input
names a regular file, and the SHA-256 of the exact input plan text. `rawInput`
and `content` keep the plan text, and no plan-file-clear call goes out. The
approved `plan_update` uses the same `plan-mode:<tool-call ID>` for the live
result, history replay and the clear-context restart, as upstream #1469 does
for AIR. A client that declares both forms gets the neutral one. The AIR form
and ACP v2 are unchanged, and clients that do not opt in see no change.
Upstream has no equivalent.

The neutral-session-failure patch sends the typed failure lane of the AIR
session failure to a client that is not AIR. It opts in with
`clientCapabilities._meta.sessionFailure: { "version": 1 }` and gets
`_meta.sessionFailure { version: 1 }` back under ACP v1 only. The opt-in selects
behavior as well as the payload location: a terminal failure ends the turn with
`end_turn` and a record instead of a JSON-RPC rejection, raw details are
stripped, the assistant text of a provider failure is suppressed, a stream death
settles the turn, `session/load` replays a usage limit as a record, and an
`api_retry` is a warning record. Authentication failures stay `authRequired`
JSON-RPC errors. `session_info_update` and `PromptResponse` carry
`_meta.sessionFailure { version, id, revision, category, severity, title,
details?, reason?, actions, kind }`, where `kind` is an open string holding the
adapter's internal failure kind. A client that declares both forms gets the
neutral one. The AIR form and ACP v2 are unchanged, and clients that do not opt
in see no change. Upstream has no equivalent.

The neutral-agent-file-change-report patch sends the per-turn changed-file report
of the AIR extension to a client that is not AIR. It opts in with
`clientCapabilities._meta.agentFileChangeReport: { "version": 1 }` and gets
`_meta.agentFileChangeReport { version: 1 }` back under ACP v1 only. The opt-in
enables SDK file checkpointing for the session, as the AIR capability does. The
client requests a report with `session/prompt._meta.agentFileChangeReportRequest
{ version: 1, requestId }`, and `session_info_update` carries
`_meta.agentFileChangeReport { version, requestId, status, paths?,
declaredComplete?, truncated?, uncertainty?, reason? }` with the builders, limits
and timing of the AIR form. Only the neutral form has `uncertainty`, a fixed text
on `status: "reported"`. A client that declares both forms gets the neutral one.
The AIR form and ACP v2 are unchanged, and clients that do not opt in see no
change and get no checkpointing. Upstream has no equivalent.

The neutral-permission-presentation patch sends the permission presentation and
the question custom answer link of the AIR extension to a client that is not AIR.
It opts in with `clientCapabilities._meta.permissionPresentation: { "version": 1 }`
and `clientCapabilities._meta.questionCustomAnswer: { "version": 1 }`, and gets
each back under ACP v1 only. A permission request carries
`_meta.permissionPresentation { version, title, description?, defaultToNo? }`, and
the companion field of an AskUserQuestion question carries
`_meta.questionCustomAnswer { version, questionId }`. Option ids, field keys and
the reading of a response do not change. A client that declares AIR too gets both
forms. The AIR form and ACP v2 are unchanged, and clients that do not opt in see no
change. Upstream has no equivalent.

The neutral-recommended-config-value patch names the recommended model for a client
that is not AIR. It opts in with `clientCapabilities._meta.recommendedConfigValue:
{ "version": 1 }` and gets it back under ACP v1 only. The model selector carries
`_meta.recommendedConfigValue { version, value }`. Unlike the AIR form, it removes no
row, changes no current value and applies nothing to the SDK, and it has no effort
record, because the SDK reports no recommended effort. A client that declares AIR too
gets both records. Clients that do not opt in see no change. Upstream has no
equivalent.

The neutral-command-presentation patch gives a client that is not AIR the kind and
`SKILL.md` path of each skill command. It opts in with
`clientCapabilities._meta.commandPresentation: { "version": 1 }` and gets it back under
ACP v1 only. A skill command carries `_meta.commandPresentation { version, kind,
skillPath? }`, found as for the AIR `kind` and `skillPath` keys; a skill without a file
has the kind only. A client that declares AIR too gets both records. Clients that do not
opt in see no change. Upstream has no equivalent.

The neutral-load-replay-end patch gives a client that is not AIR the end of the history
replay of a `session/load`. It opts in with
`clientCapabilities._meta.loadReplayEnd: { "version": 1 }` and gets it back under ACP v1
only. The load request can name `_meta.loadReplayEnd.id`; after the whole replay the agent
sends one `session_info_update` with `_meta.loadReplayEnd { version, id? }`, at the same
point as the AIR `loadReplayEnd` event. A client that declares AIR too gets both keys.
Clients that do not opt in see no change. Upstream has no equivalent.

The neutral-prompt-suggestions patch gives a client that is not AIR the predicted
follow-up prompt. It opts in with `clientCapabilities._meta.promptSuggestions: { "version": 1 }`
and gets it back under ACP v1 only. A `session/prompt` that names
`_meta.promptSuggestions.id` gets that turn's prediction as
`session_info_update._meta.promptSuggestions { suggestions, id }`; an empty list with the
id says the turn predicted nothing. The SDK `promptSuggestions` option is now on only for
AIR and neutral clients, so other clients no longer pay for predictions they never get.
A client that declares AIR too gets one update. Upstream has no equivalent.

The neutral-session-rewind patch gives a client that is not AIR `_session/rewind`, which
upstream serves to AIR only. It opts in with
`clientCapabilities._meta.sessionRewind: { "version": 1 }` under ACP v1 and gets
`_meta.sessionRewind: { "version": 1 }` back. Its session cursors then carry the `rewind`
capability under the rules of the AIR form, and the request, response and refusal reasons
are unchanged. Upstream has no equivalent.

The notice-meta patch puts a notice's `_meta` on the `notice` update too. Upstream sends
it only on the transcript line that a client without `session.notices` gets, so a client
that presents notices could not tell which MCP server failed to start
(`_meta.claudeCode { kind: "mcpServerStatus", server | servers, status }`) or what an
informational notice was (`kind: "informational"`, `level`) without parsing its text. Alas
uses it to mark its built-in MCP server as refused by a managed `disableSideloadFlags`.
Each server that policy keeps out is unserved with `reason: "sideload_flags_disabled"`,
Claude Code's startup failure reason, and the metadata carries it, so a client can tell
a refusal that no transport gets past from a server that failed to start. No opt-in:
`_meta` is open to every client, and the text is unchanged.

The neutral-session-failure-rate-limit patch adds `rateLimit` to the client-neutral
`_meta.sessionFailure` record of a failure that the turn's `rate_limit` error caused: the
turn's latest `rate_limit_event` info (`status`, `resetsAt`, `rateLimitType`, …), which
upstream #1610 puts only on the JSON-RPC error data that a client of the typed lane never
gets. Alas uses it to show when a rate-limited account can run again. The AIR form is
unchanged.

The neutral-reasoning-efforts patch names each model's effort levels to a client that is
not AIR. It opts in with `clientCapabilities._meta.reasoningEfforts: { "version": 1 }`
under ACP v1, gets `_meta.reasoningEfforts: { "version": 1 }` back, and each `model`
option entry carries `_meta.reasoningEfforts { version: 1, values, recommended }`, from the
same levels as the AIR `reasoningEfforts` key that upstream #1692 sends to AIR clients only.
An AIR client keeps the AIR form, and clients that do not opt in see no change.

The v1-workflow-progress patch sends a workflow's phases and agents to a v1 client with
async tasks. Upstream #1552 parses `workflow_progress` from a workflow's `task_progress`
and lists it on the tool call for ACP v2 clients only; the v1 path dropped it. The
workflow's `async_task_progress` now carries `workflow { phases, agents }`, the same
parsed list, whenever it differs from the last one sent. Alas lists it under the
workflow's background task. Clients without async tasks see no change.

The neutral-session-writer-guard patch gives the AIR writer guard to a client that is not
AIR. It opts in with `clientCapabilities._meta.sessionWriterGuard: { "version": 1 }`, gets
`_meta.sessionWriterGuard: { "version": 1 }` back, and then `session/load`,
`session/resume`, `session/prompt` and an idle steer of a session that another live Claude
Code process holds fail with `-32600` and `data.reason: "thread_active_writer"`, as they do
for AIR and in the Codex adapter. Alas uses it to follow such a session read-only with
`_session/read` instead of writing a transcript that a terminal also writes. Clients that do
not opt in see no change.

For each target release, `scripts/audit-downstream-patches.mjs` classifies every
patch:

- `unaffected`: no equivalent upstream patch and no changed patch path;
- `absorbed`: the stable tag contains an equivalent patch;
- `overlap`: upstream changed a patch path without equivalent behavior.

The workflow writes the audit to the committed
`docs/ALAS_SYNC_REVIEW.json`. The artifact records `fromTag`, `toTag`,
`toCommit`, every classification, and every resolution. `unaffected` patches are
auto-resolved as retained. `absorbed` and `overlap` remain unresolved until a
reviewer commits one of `retain`, `adapt`, or `drop`, plus a rationale and the
tests that support the choice. An `adapt` resolution also names the full commit
that contains the standalone replacement patch.

`scripts/sync-review.mjs` recomputes and verifies the artifact. The ledger's
`baseTag` advances only after the review is fully resolved. A rerun with no ledger
or review change skips the commit instead of failing.

## Building a reviewable synchronization PR

The workflow first builds an exact-tag candidate. It starts at the selected
stable tag, excludes later upstream commits, and reapplies downstream-only
commits deterministically.

Only edits from the canonical same-version branch
`sync/upstream-X.Y.Z` may be preserved automatically. Preserved sync-only commits
are listed in the review artifact and require explicit review. Older sync
branches are reported in the job summary and PR body but are not replayed.

A commit that changes only `ALAS_SYNC_REVIEW.json` or the patch ledger carries
review state rather than package content. The workflow reads and regenerates
that state instead of turning the metadata commit into another preserved edit.
This prevents a review-resolution commit from creating a new review item on
every rerun.

The exact candidate is not proposed directly against `alas`. The workflow creates
a deterministic integration commit:

- first parent: the freshly fetched protected `origin/alas` head;
- second parent: the exact-tag candidate;
- tree: the exact-tag candidate tree.

A rebuilt integration may keep the previous canonical sync head as a third
parent so reviewed branch history remains reachable. The first parent and tree
invariants do not change.

Before creating that commit, the workflow verifies that the old upstream base
reachable from `alas` is contained by the target stable tag. It then verifies
that the integration commit's merge-base with freshly fetched `upstream/main` is
exactly the target tag commit. If either condition fails, the workflow stops and
does not promote a branch.

Because the integration branch descends from `origin/alas`, its PR is reviewed
and merged normally under branch protection. Unresolved reviews remain draft.
Resolved reviews are marked ready and must pass the normal approval and Build
requirements.

Updates to an existing canonical sync branch use its previously fetched head as
a lease. A concurrent edit stops the update. Rebuilding the same inputs produces
the same integration commit, and a second rerun skips an unnecessary push.

## Durable failure reporting

Every sync and publish run writes `GITHUB_STEP_SUMMARY`, including failures that
occur before a detailed report is available. Audit output, preserved edits,
stale branches, integration failures, workflow-file changes, and unresolved
review items remain visible there.

When a canonical draft PR already exists, a failed sync updates its body with the
captured report when possible. GitHub Issues are not used for maintenance state.
No publication starts from the sync workflow.

## Manual publication

After the synchronization PR is approved, green, and merged, dispatch
**Publish Alas downstream** on `alas` with the exact protected head and stable
upstream tag:

```sh
gh workflow run publish-alas.yml --repo mrmans0n/claude-agent-acp --ref alas \
  -f source_commit="$(git rev-parse origin/alas)" \
  -f upstream_tag="v$(git show origin/alas:package.json | node -p "JSON.parse(require('fs').readFileSync(0, 'utf8')).version")"
```

The workflow rejects a source SHA that differs from freshly fetched
`origin/alas`. It rechecks GitHub/npm release agreement, exact source merge-base,
the recomputed sync audit, the resolved review artifact, every preserved sync
commit found in source history, and the advanced ledger.
The ledger records each reviewed transition. Dropped commits remain retired,
adapted patches point to their replacement commit, and later syncs exclude
patch-equivalent cherry-picked copies of retired changes.
It then runs `npm ci`, formatting, lint, build, tests, and the tarball allowlist
before publishing with provenance.

The dependent release job creates `alas-v<version>` at the exact source commit.
Existing tags are accepted only when they already point to that commit. Published
versions and tags never move.

### Hotfix publication

A reviewed fork fix that cannot wait for the next stable upstream sync can be
republished on the upstream version of the latest publication. Dispatch with
`hotfix=true` and that publication's upstream tag:

```sh
gh workflow run publish-alas.yml --repo mrmans0n/claude-agent-acp --ref alas \
  -f source_commit="$(git rev-parse origin/alas)" \
  -f upstream_tag=vX.Y.Z -f hotfix=true
```

The prior publication is still verified against npm, its attestation, tag, and
release. Instead of the upstream release agreement, merge-base, and sync review
checks, `scripts/verify-alas-hotfix.mjs` then requires that:

- the declared tag matches `package.json` and the prior publication's upstream
  version and commit;
- the source descends from the prior publication's source; and
- `git merge-base SOURCE_COMMIT upstream/main` equals the prior source's
  merge-base, so the hotfix adds no upstream history.

Everything after the source gate is unchanged, and the next revision number is
allocated as usual. A hotfix inherits the upstream content of the publication it
builds on, including any upstream commits past the tag; it never adds more.

## Recovery

After `npm publish`, the readback can briefly see npm's attestation endpoint
and `npm audit signatures --include-attestations` disagree while the registry
propagates. The publish job therefore repeats the whole readback (fresh
manifest, attestation, install, and audit) up to 12 times, 30 seconds apart.
Every attempt applies the same exact comparisons; a mismatch that persists
still fails the job, and the error names which part differed.

If npm publication succeeds but tag or release creation fails, rerun the failed
release job from the original Actions run. If a complete workflow rerun is still
valid, it must use the same source while that source remains the protected
`alas` head. Existing package metadata makes the upload step a no-op.

If a correction is required, merge a reviewed fix into `alas` and publish a new
`-alas.N` revision. Keep the previous package version, tag, release, and source
history intact.
