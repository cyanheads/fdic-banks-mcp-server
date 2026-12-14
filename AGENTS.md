# Developer Protocol

**Server:** fdic-banks-mcp-server
**Version:** 0.4.0
**Framework:** [@cyanheads/mcp-ts-core](https://www.npmjs.com/package/@cyanheads/mcp-ts-core) `^0.13.27`
**Engines:** Bun ≥1.4.4, Node ≥24.0.0
**MCP SDK:** `@modelcontextprotocol/server` ^2.5.0
**Zod:** ^4.6.7

> **Read the framework docs first:** `node_modules/@cyanheads/mcp-ts-core/CLAUDE.md` contains the full API reference — builders, Context, error codes, exports, patterns. This file covers server-specific conventions only.

---

## What's Next?

When the user asks what's next or needs direction, suggest options based on the current project state. Common next steps:

1. **Re-run the `setup` skill** — ensures CLAUDE.md, skills, structure, and metadata are populated and up to date with the current codebase
2. **Run the `design-mcp-server` skill** — if the tool/resource surface hasn't been mapped yet, work through domain design
3. **Add tools/resources/prompts** — scaffold new definitions using the `add-tool`, `add-app-tool`, `add-resource`, `add-prompt` skills
4. **Add services** — scaffold domain service integrations using the `add-service` skill
5. **Add tests** — scaffold tests for existing definitions using the `add-test` skill
6. **Field-test definitions** — exercise tools/resources/prompts with real inputs using the `field-test` skill, get a report of issues and pain points
7. **Run `devcheck`** — lint, format, typecheck, and security audit
8. **Run the `security-pass` skill** — audit handlers for MCP-specific security gaps: output injection, scope blast radius, input sinks, tenant isolation
9. **Run the `polish-docs-meta` skill** — finalize README, CHANGELOG, metadata, and agent protocol for shipping
10. **Run the `maintenance` skill** — investigate changelogs, adopt upstream changes, and sync skills after `bun update --latest`

Tailor suggestions to what's actually missing or stale — don't recite the full list every time.

---

## Core Rules

- **Logic throws, framework catches.** Tool/resource handlers are pure — throw on failure, no `try/catch`. Plain `Error` is fine; the framework catches, classifies, and formats. Use error factories (`notFound()`, `validationError()`, etc.) when the error code matters.
- **Use `ctx.log`** for request-scoped logging. No `console` calls.
- **Use `ctx.state`** for tenant-scoped storage. Never access persistence directly.
- **Need input the caller didn't supply?** `return ctx.requestInput(...)` and read `ctx.inputs` when the handler is re-entered. Never `await` for user input mid-handler.
- **Secrets in env vars only** — never hardcoded.
- **Cut noise.** Add only what earns its place: no speculative generality, no guards for states the framework already prevents (Zod-validated params, classified errors), no abstraction until a third caller proves it, no option nothing sets.
- **Close the loop on issues.** When implementing work tracked by a GitHub issue, comment on the issue with what landed and close it. Do both — a comment without a close leaves stale issues open; a close without a comment leaves no record of what shipped. The comment is for future readers — state the concrete changes, not the conversation that produced them.

---

## Patterns

### Tool

Abridged from `src/mcp-server/tools/definitions/search-institutions.tool.ts`:

```ts
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { callBudget, getFdicService } from '@/services/fdic/fdic-service.js';
import { normalizeState } from '@/services/fdic/us-states.js';
import { blankAsUnset, stateInput } from '../input-schemas.js';
import { inline, num } from '../markdown.js';

// InstitutionSchema: the per-record output object, defined above the tool in the same file.

export const searchInstitutionsTool = tool('fdic_search_institutions', {
  title: 'Search FDIC-insured institutions',
  description: 'Find FDIC-insured banks and savings institutions by name, CERT, location, … Credit unions are insured by the NCUA and are not in this data.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    name: blankAsUnset(z.string().max(100).optional()).describe('Institution name to match, up to 100 characters — …'),
    state: stateInput('Headquarters state: two-letter code in any case (wa) or full name (Washington); …'),
    // … certs, city, status, bank_classes, min_assets, max_assets, holding_company_rssd, sort
    limit: blankAsUnset(z.number().int().min(1).max(100).default(20)).describe('Institutions per page (1–100).'),
    offset: blankAsUnset(z.number().int().min(0).max(100_000).default(0)).describe('Matches to skip (0–100,000); pass next_offset from the previous page.'),
  }),

  output: z.object({
    institutions: z.array(InstitutionSchema).describe('Matching institutions for this page.'),
    total: z.number().int().describe('Institutions matching the filters across all pages.'),
    // … status_filter, next_offset, missing_certs
    data_as_of: z.string().describe('When FDIC last rebuilt the institutions index (ISO timestamp).'),
  }),

  enrichment: {
    notice: z.string().optional().describe('Guidance when nothing matched, the page is past the end, or more pages remain.'),
    // … truncated, shown, cap
  },

  errors: [
    {
      reason: 'invalid_state',
      code: JsonRpcErrorCode.ValidationError,
      when: 'state is not a US state, DC, or territory code or name',
      recovery: 'Pass a two-letter postal code such as WA or a full state name such as Washington.',
      severity: 'notice',
    },
    // … plus pacer_shed and upstream_rate_limited (RateLimited, retryable, thrownBy: 'service')
  ],

  async handler(input, ctx) {
    const state = input.state === undefined ? undefined : normalizeState(input.state);
    if (input.state !== undefined && state === undefined) {
      throw ctx.fail('invalid_state', `"${input.state}" is not a US state, DC, or territory.`);
    }
    // … name normalization, asset-range check, query assembly
    const page = await getFdicService().searchInstitutions(query, ctx, callBudget());
    if (page.total === 0) ctx.enrich.notice('No institutions matched these filters.');
    return { institutions: page.rows, total: page.total, /* … */ data_as_of: page.dataAsOf };
  },

  // format() populates content[] — the markdown twin of structuredContent.
  // Different clients read different surfaces (Claude Code → structuredContent,
  // Claude Desktop → content[]); both must carry the same data.
  // Enforced at lint time: every field in `output` must appear in the rendered text.
  format: (result) => {
    const lines = [`## ${num(result.total)} institutions match (status filter: ${result.status_filter})`];
    // … data_as_of, next page, then one block per institution with upstream names through inline()
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
```

Conventions every `fdic_` tool follows:

- Optional inputs are wrapped in `blankAsUnset()` (`src/mcp-server/tools/input-schemas.ts`): form clients submit every field, and a blank string means unset.
- A handler that calls FDIC takes one `callBudget()` (`callBudget(PANEL_BUDGET_MS)` for `fdic_query_financials` and branch history) and passes it to every service call, and declares `pacer_shed` and `upstream_rate_limited` with `thrownBy: 'service'`.
- Use `readGroup` or `mapPool` when a failed read must cancel its siblings. Keep CERT resolution separate from history reads and peer date checks (`docs/design.md` Design Decision 42).
- Dollar amounts stay in thousands, as FDIC publishes them; every data response carries `data_as_of`, and `format()` states the unit.
- Upstream free text reaches `format()` through `inline()` / `cell()` from `src/mcp-server/tools/markdown.ts`; each escapes active Markdown once, and renders a value that Markdown cannot carry as plain text (an empty string, edge whitespace, or any Unicode line break) as its JSON string literal in a one-line code span, so `content[]` carries the same string as `structuredContent`. Numbers go through `num()` / `metricValue()`, which render every digit JSON carries with en-US grouping.
- A producer pages its rows with `limit` / `offset` and `next_offset`. At offset 0, a result larger than `limit` is also staged through `getCanvasBridge()?.stage(…)` and the notice uses `stagedNotice()`; later pages never stage (`docs/design.md` Design Decision 60). Grouped financials return all buckets inline without paging or staging.

### Resources and prompts

No resources or prompts of the server's own. Every data path is a tool, so tool-only clients reach all of it (`docs/design.md` § Design Decisions 18–19). Use the `add-resource` / `add-prompt` skills if that changes. The one resource a client lists is the published skill: `createApp({ skills: 'skills' })` serves `skills/fdic-banks-guide/SKILL.md` as `skill://fdic-banks-guide/SKILL.md` through the MCP Skills extension.

### Server config

```ts
// src/config/server-config.ts — lazy-parsed, separate from framework config
const ServerConfigSchema = z.object({
  rateLimitRps: z.coerce.number().int().min(1).max(15).default(8)
    .describe('Maximum request starts per second to api.fdic.gov, shared by every caller of this process.'),
  cacheTtlSeconds: z.coerce.number().int().min(0).default(3600)
    .describe('TTL of the in-process response cache in seconds; 0 disables caching.'),
  panelMaxRows: z.coerce.number().int().min(1000).max(200_000).default(50_000)
    .describe('Row cap for one fdic_query_financials panel. Newest quarters are kept when it binds.'),
  datasetTtlSeconds: z.coerce.number().int().min(60).default(86_400)
    .describe('Per-table TTL for staged dataframes, in seconds.'),
  dataframeDropEnabled: z.stringbool().default(false)
    .describe('Set to "true" to register fdic_dataframe_drop live; otherwise it is registered disabled with the enable hint.'),
});

let _config: ServerConfig | undefined;
export function getServerConfig(): ServerConfig {
  _config ??= parseEnvConfig(ServerConfigSchema, {
    rateLimitRps: 'FDIC_RATE_LIMIT_RPS',
    cacheTtlSeconds: 'FDIC_CACHE_TTL_SECONDS',
    panelMaxRows: 'FDIC_PANEL_MAX_ROWS',
    datasetTtlSeconds: 'FDIC_DATASET_TTL_SECONDS',
    dataframeDropEnabled: 'FDIC_DATAFRAME_DROP_ENABLED',
  });
  return _config;
}
```

`parseEnvConfig` loads `.env` before parsing and names the failing variable (`FDIC_RATE_LIMIT_RPS`) in a `ConfigurationError`. A call before `createApp()` exits with the raw error. A call in `setup()` uses the framework's startup banner.

For env booleans use `z.stringbool()`, never `z.coerce.boolean()` — `Boolean("false")` is `true`, so a coerced flag can't be disabled through the environment. `z.stringbool()` parses `true/false/1/0/yes/no/on/off/y/n/enabled/disabled` and rejects anything else, so `=false` actually disables.

`src/index.ts` loads `.env` before setting `CANVAS_PROVIDER_TYPE ||= 'duckdb'`, which runs before the drop gate calls `getServerConfig()`. An empty value takes the default. Set `CANVAS_PROVIDER_TYPE=none` to disable staging, as `manifest.json` does for the bundle.

### Server identity and instructions

`createApp()` identity is forwarded to the SDK's `initialize` response and the server manifest (`/.well-known/mcp.json`):

```ts
await createApp({
  name: 'fdic-banks-mcp-server',
  title: 'fdic-banks-mcp-server', // must match the unscoped package name — enforced by lint:packaging
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  tools: buildToolDefinitions({ dropEnabled: getServerConfig().dataframeDropEnabled }),
  resources: [],
  prompts: [],
  instructions: 'FDIC BankFind data on FDIC-insured banks and savings institutions … every data response carries data_as_of …',
  // …
});
```

`description` is never set here: `package.json` `description` is the canonical source, and the framework serves it.

`instructions` is optional server-level orientation, sent on every `initialize` as session-level context. This server's string carries the CERT workflow, the tool hand-offs, units and `data_as_of`, paging and the dataframe hand-off, and the rate-limit and untrusted-name hazards; update it when a tool's role changes.

### Session posture and shutdown

Two more `createApp()` options shape how the server runs rather than how it presents itself:

```ts
await createApp({
  // …
  sessionMode: 'stateless',
  setup(core) {
    initFdicService();
    initCanvasBridge(core.canvas, {
      listing: !(core.config.mcpTransportType === 'http' && core.config.mcpAuthMode === 'none'),
    });
  },
  teardown() {
    disposeFdicService();
  },
});
```

`sessionMode` declares the HTTP session posture in `src/` instead of leaving it to a deployment's `MCP_SESSION_MODE`, which still wins whenever it carries a meaningful value (an empty string and an unsubstituted `${…}` placeholder read as unset and fall through to the option). This server declares `'stateless'` — no tool calls `ctx.requestInput` — and `.env.example`, the `Dockerfile`, and the README Configuration table say the same; keep all four in agreement. Add `require: 'stateful'` if a tool ever asks the caller for input mid-handler: startup then fails with a `ConfigurationError` rather than serving a mode in which a 2025-era client can never answer the prompt. Stdio is never refused.

`setup()` turns the dataframe listing off over HTTP with `MCP_AUTH_MODE=none`, where every caller shares one canvas and a listing would name everyone's tables (`docs/design.md` Design Decision 56).

`teardown(core)` is the `setup()` counterpart. It runs after the transport stops and before the logger closes, on every shutdown path, and a signal-triggered shutdown then exits the process explicitly (0, or 1 if a step never settles within the framework's 10 s ceiling). Here it disposes the FDIC request pacer, which holds a dispatch timer and any queued requests; the framework shuts the canvas down on its own.

---

## Context

Handlers receive a unified `ctx` object. Key properties:

| Property | Description |
|:---------|:------------|
| `ctx.log` | Request-scoped logger — `.debug()`, `.info()`, `.notice()`, `.warning()`, `.error()`. Auto-correlates requestId, traceId, tenantId. Dual-sink: Pino **and** `notifications/message` to the client, so treat it as client-visible. |
| `ctx.state` | Tenant-scoped KV — `.get(key)`, `.set(key, value, { ttl? })`, `.delete(key)`, `.getMany(keys)`, `.list(prefix, { cursor, limit })`. Accepts any JSON-serializable value; reads return its JSON form (a `Date` comes back as an ISO string). Here it holds the tenant's canvas ID and each staged dataframe's provenance (`src/services/canvas-bridge/`). |
| `ctx.enrich` | Success-path agent context (empty-result notices, query echo, pagination totals) — `ctx.enrich(...)` or `.notice()` / `.total()` / `.echo()` / `.truncated()`. Reaches `structuredContent` and `content[]`; lands only when the definition declares an `enrichment` block (no-op otherwise). |
| `ctx.content` | Non-text content blocks — `.image(data, mimeType)`, `.audio(data, mimeType)`, or `ctx.content(block)` for a raw block. Prepended to `content[]` after `format()`; never enters `structuredContent`. |
| `ctx.recoveryFor(reason)` | Typed lookup of the contract `recovery` for a declared reason: `{ recovery: { hint } }`, or `{}` for an undeclared one. Only for building a dynamic override — `waitRecovery()` in `fdic-service.ts` fills the wait into the rate-limit hint. A plain throw needs nothing: the framework fills in the declared hint. |
| `ctx.signal` | `AbortSignal` for cancellation. |
| `ctx.requestId` | Request ID — the one every log record of the call carries and its error envelope returns as `data.requestId`. |
| `ctx.tenantId` | Tenant ID from JWT; `'default'` for stdio or HTTP with auth off. |

No tool asks the caller for input mid-call, so `ctx.requestInput`, `ctx.inputs`, and `ctx.clientCapabilities` are unused; the framework CLAUDE.md documents them if that changes.

---

## Errors

Handlers throw — the framework catches, classifies, and formats.

**Recommended: typed error contract.** Declare `errors: [{ reason, code, when, recovery, retryable?, severity?, thrownBy? }]` on `tool()` / `resource()` to receive `ctx.fail(reason, …)` typed against the reason union. TypeScript catches typos at compile time, `data.reason` is auto-populated for observability, linter enforces conformance against the handler body. `recovery` is required (≥ 5 words, lint-validated) — the single source of truth for the agent's next move. The framework puts it on the wire whenever a failure carrying that `reason` arrives without a hint — a bare `ctx.fail('reason')` or a service throw with `data: { reason }` — as `data.recovery.hint`, mirrored into `content[]` text unless the message already contains it verbatim; override with an explicit `{ recovery: { hint: '...' } }` when dynamic runtime context matters. A declared `retryable` reaches the same failures the same way, as `data.retryable`, unless the throw sets its own. Every error envelope also carries `data.requestId`, the id the server's log records for that call carry, and `content[]` closes with `(reason … · request <id>)`. Mark an entry the service layer throws with `thrownBy: 'service'` so `error-contract-unthrown` skips it — lint-only metadata, nothing at runtime reads it. Baseline codes (`InternalError`, `ServiceUnavailable`, `Timeout`, `ValidationError`, `SerializationError`, `RequestCancelled`) bubble freely and don't need declaring.

```ts
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

errors: [
  { reason: 'no_match', code: JsonRpcErrorCode.NotFound,
    when: 'No item matched the query',
    recovery: 'Broaden the query or check the spelling and try again.' },
],
async handler(input, ctx) {
  const item = await db.find(input.id);
  if (!item) throw ctx.fail('no_match', `No item ${input.id}`);
  return item;
}
```

**Declare contracts inline on each tool.** The contract is part of the tool's public surface — one file should give the full picture. Don't extract a shared `errors[]` constant; per-tool repetition is the intended cost of locality.

**Fallback (no contract entry fits):** throw via factories or plain `Error`.

```ts
// Error factories — explicit code
import { notFound, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
throw notFound('Item not found', { itemId });
throw serviceUnavailable('API unavailable', { url }, { cause: err });

// Plain Error — framework auto-classifies from message patterns
throw new Error('Item not found');           // → NotFound
throw new Error('Invalid query format');     // → ValidationError

// McpError — when no factory exists for the code
import { McpError, JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
throw new McpError(JsonRpcErrorCode.InitializationFailed, 'Connection failed', { pool: 'primary' });
```

See framework CLAUDE.md and the `api-errors` skill for the full auto-classification table, all available factories, and the contract reference.

---

## Structure

```text
src/
  index.ts                              # createApp() entry point — loads .env, defaults CANVAS_PROVIDER_TYPE, registers tools
  config/
    server-config.ts                    # FDIC_* env vars (Zod schema)
  services/
    fdic/
      fdic-service.ts                   # BankFind client: cache → dedupe → retry → pacer → transport (init/accessor)
      query-builder.ts                  # Filter clauses, place-name spellings, county names, report-date and name normalization
      normalize.ts                      # Raw BankFind rows → domain records
      metric-catalog.ts                 # 68 Call Report metrics and 15 defaults
      panel-buckets.ts                  # Validate financial bucket keys, counts and coverage
      read-group.ts                     # Cancel sibling reads and bound concurrency
      resolve-institution.ts            # Profile lookup with latest filing fallback
      peer-stats.ts                     # Peer median, quartiles, percentile, rank
      asset-bands.ts, bank-classes.ts, change-codes.ts, coverage.ts,
      failure-methods.ts, insurance-funds.ts, us-states.ts   # Static reference tables
      types.ts                          # Domain types
    canvas-bridge/
      canvas-bridge.ts                  # DataCanvas adapter: df_<id> tables, per-table TTL, provenance, one canvas per tenant
  mcp-server/
    tools/
      definitions/
        [tool-name].tool.ts             # 11 tool definitions
        index.ts                        # buildToolDefinitions() — the drop gate
      input-schemas.ts                  # blankAsUnset(), date, metric, and state inputs
      markdown.ts                       # format() helpers: inline, cell, num, metricValue
      institution-identity.ts           # Shared profile and dated filing schema and Markdown
      read-bounds.ts                    # Selection limits, deferrals and enrichment
skills/
  fdic-banks-guide/SKILL.md             # Published agent skill: identifier chains, gates, workflows
```

---

## Naming

| What | Convention | Example |
|:-----|:-----------|:--------|
| Files | kebab-case with suffix | `search-institutions.tool.ts` |
| Tool names | snake_case, `fdic_` prefix | `fdic_search_institutions` |
| Directories | kebab-case | `src/services/canvas-bridge/` |
| Descriptions | Single string or template literal, no `+` concatenation | `'List the vocabulary the other fdic_ tools accept and return: …'` |

---

## Skills

Two skill trees live at the project root, written for different readers:

| Tree | For | Written by |
|:-----|:----|:-----------|
| `framework-skills/` | The agent developing this server — framework skills (`metadata.audience: external`) plus any development-time skills of the server's own | `init` and the `maintenance` sync (framework skills); you (your own) |
| `skills/` | The agents that install the server and call its tools — tool chains, identifier sources, gates | You, deliberately, with the `add-skill` skill. This server ships one: `skills/fdic-banks-guide/` |

Development skills are modular instructions. Read them directly when a task matches — e.g., `framework-skills/add-tool/SKILL.md` when adding a tool. `bun run list-skills` prints the full registry. Their directory is deliberately not `skills/`: Claude Code and Codex auto-load a plugin's root `skills/`, so a server that ships `.claude-plugin/` or `.codex-plugin/` would hand them to every agent that installs it.

A published skill in root `skills/` reaches plugin installs and the `.mcpb` bundle as-is, ships in the npm package and the Docker image, and reaches MCP clients when the server opts in with `createApp({ skills: 'skills' })`. `lint:packaging` validates the tree.

**Agent skill directory:** Copy `framework-skills/` into the directory your agent discovers (Claude Code: `.claude/skills/`, others: equivalent). Skills then load as context without referencing `framework-skills/` paths. After framework updates, run the `maintenance` skill — Phase B re-syncs the agent directory.

Available skills:

| Skill | Purpose |
|:------|:--------|
| `setup` | Post-init project orientation |
| `design-mcp-server` | Design tool surface, resources, and services for a new server |
| `add-tool` | Scaffold a new tool definition |
| `add-app-tool` | Scaffold an MCP App tool + paired UI resource |
| `add-resource` | Scaffold a new resource definition |
| `add-prompt` | Scaffold a new prompt definition |
| `add-skill` | Author a skill the server publishes in root `skills/` for the agents that use it — when one earns its place, structure, validation, delivery |
| `add-service` | Scaffold a new service integration |
| `add-test` | Scaffold test file for a tool, resource, or service |
| `field-test` | Exercise tools/resources/prompts with real inputs, verify behavior, report issues |
| `tool-defs-analysis` | Read-only audit of MCP definition language across the surface — voice, leaks, defaults, recovery hints, output descriptions |
| `security-pass` | Audit server for MCP-flavored security gaps: output injection, scope blast radius, input sinks, tenant isolation |
| `code-simplifier` | Post-session cleanup against `git diff` — modernize syntax, consolidate duplication, align with the codebase |
| `polish-docs-meta` | Finalize docs, README, metadata, and agent protocol for shipping |
| `git-wrapup` | Land working-tree changes as a commit stack — version bump, changelog, verify, commit by concern, release commit on top. No tag, no push to main; opens the release PR when the project declares release PR mode |
| `release-pr-review` | Review pass on an open release PR — simplifier + correctness review, fixes as ordinary commits on top of the stack, PR body kept in sync. Release PR mode only |
| `release-and-publish` | Fast-forward merge (release PR mode) + tag + push + npm + MCP Registry + GH Release + Docker. Picks up from `git-wrapup` |
| `maintenance` | Investigate changelogs, adopt upstream changes, sync skills to agent dirs |
| `orchestrations` | Chain task skills into a gated multi-phase pipeline — build-out, QA-fix, update-ship — when you can spawn sub-agents |
| `report-issue-framework` | File a bug or feature request against `@cyanheads/mcp-ts-core` via `gh` CLI |
| `report-issue-local` | File a bug or feature request against this server's own repo via `gh` CLI |
| `techniques` | Catalog of response/data-shaping techniques — overflow handling, payload shaping, retrieval patterns |
| `api-auth` | Auth modes, scopes, JWT/OAuth |
| `api-canvas` | DataCanvas: register tabular data, run SQL, export, plus the `spillover()` helper for big result sets — Tier 3 opt-in |
| `api-config` | AppConfig, parseConfig, env vars |
| `api-context` | Context interface, RequestContext, logger, state, multi-round-trip input |
| `api-errors` | McpError, JsonRpcErrorCode, error patterns |
| `api-linter` | Definition linter rule catalog — invoked by `bun run lint:mcp` and `devcheck` |
| `api-mirror` | MirrorService: persistent self-refreshing local mirror (embedded SQLite + FTS5) of a bulk upstream dataset — Tier 3 opt-in |
| `api-services` | LLM, Speech, Graph services |
| `api-testing` | createMockContext, test patterns |
| `api-utils` | Formatting, parsing, security, pagination, scheduling, telemetry helpers |
| `api-telemetry` | OTel catalog: spans, metrics, completion logs, env config, cardinality rules |
| `api-workers` | Cloudflare Workers runtime |

**Chaining skills into pipelines.** When the user wants a multi-phase effort — build this server out, QA-and-fix the surface, update-and-ship — *and you can spawn sub-agents*, `framework-skills/orchestrations/SKILL.md` sequences the task skills above into a gated pipeline with verification at each step. Read it to drive the run. Optional: skip it if you can't orchestrate sub-agents, and ignore it entirely if you were *spawned* as one — you've already been scoped to a single phase.

When you complete a skill's checklist, check the boxes and add a completion timestamp at the end (e.g., `Completed: 2026-03-11`).

---

## Commands

**Runtime:** Scripts use Bun's native TypeScript execution — `bun run <cmd>` is the standard invocation. `npm run <cmd>` also works (npm delegates to bun).

| Command | Purpose |
|:--------|:--------|
| `bun run build` | Compile TypeScript |
| `bun run rebuild` | Clean + build |
| `bun run clean` | Remove build artifacts |
| `bun run devcheck` | Lint + format + typecheck + security + changelog sync |
| `bun run audit:fix` | `bun audit fix` — upgrade vulnerable packages to the lowest safe version within existing ranges (`--dry-run` previews, `--latest` rewrites ranges). First response when `devcheck` flags a transitive advisory; then `bun update <name>`, then `bun dedupe` |
| `bun run audit:refresh` | Delete `bun.lock` and reinstall. Last resort after `audit:fix`, `bun update <name>`, and `bun dedupe` — re-resolves every ranged dep (the framework pin included) and rewrites the lockfile as `lockfileVersion: 2` |
| `bun run lint:mcp` | Run the MCP definition linter standalone (rule catalog: `api-linter` skill) |
| `bun run lint:packaging` | Packaging surface checks — `package.json` `author`, `server.json`/`manifest.json` env-var parity, `.mcpbignore` coverage, plugin manifests, the published `skills/` tree (run by devcheck) |
| `bun run list-skills` | Print the skill registry |
| `bun run tree` | Generate directory structure doc |
| `bun run format` | Auto-fix formatting (safe fixes only) |
| `bun run format:unsafe` | Also apply Biome's unsafe autofixes — review the diff; they can change behavior |
| `bun run test` | Run tests (Vitest — use `bun run test`, not `bun test`) |
| `bun run test:coverage` | Run tests with coverage (Istanbul provider) |
| `bun run start` | Production mode, transport from `MCP_TRANSPORT_TYPE` |
| `bun run start:stdio` | Production mode (stdio) |
| `bun run start:http` | Production mode (HTTP) |
| `bun run changelog:build` | Regenerate `CHANGELOG.md` from `changelog/*.md` |
| `bun run changelog:check` | Verify `CHANGELOG.md` is in sync (used by devcheck) |
| `bun run bundle` | Build, pack, and clean a `.mcpb` for one-click Claude Desktop install |
| `bun run release:github` | Create the GitHub Release from the version's annotated tag and attach `dist/*.mcpb` (`-- --dry-run` prints the command) |

**CI is one file.** `.github/workflows/codeql.yml` (scaffolded) is the only GitHub Actions workflow: CodeQL is GitHub-owned end to end, and the file runs only while the repo's CodeQL *default setup* is turned off. Verification — `devcheck`, tests, the release gates — runs locally; don't add a workflow that re-runs it.

---

## Bundling

`npm run bundle` produces `dist/fdic-banks-mcp-server.mcpb`, an extension bundle for one-click install in Claude Desktop; `bun run release:github` attaches it to the GitHub Release. `mcpb pack` reads `.mcpbignore`, not `.gitignore`, so every root path the bundle must not ship — source, tests, docs, caches, logs, agent docs, plugin manifests, gitignored local files — needs a root-anchored line there (`/docs/`, never `docs/`, which also strips `node_modules/*/docs/`); `lint:packaging` names each missing or unanchored line. Root `skills/` ships on purpose. The pack step is followed by `scripts/clean-mcpb.ts`, which prunes dev dependencies (`mcpb clean`) and strips four classes of `node_modules/**` content that root-anchored `.mcpbignore` patterns cannot reach: dependency-shipped agent docs — `framework-skills/`, `skills/`, `.claude/`, `.agents/`, `AGENTS.md`, and `CLAUDE.md` at a package's root, and `SKILL.md` anywhere (a `skills/` deeper in a package is runtime code and stays: the MCP SDK's `dist/ext/skills/` serves this server's skill); platform-specific native bindings, which would otherwise lock the bundle to the platform it was packed on; node-gyp build output beside a `binding.gyp` (`config.gypi`, Makefiles, `obj.target/`, `.deps/`, object files and debug symbols), which records the packing machine's paths — compiled `*.node` addons stay; and build-only package files — the framework's `changelog/`, `scripts/`, `templates/`, and config bases (`biome.json`, `vitest.config.base.mjs`, `config/tsconfig.base.json`), and `better-sqlite3`'s `deps/` and `src/` C sources. The bundle therefore ships without the DuckDB native, and a bundle running with `duckdb` would start normally and then fail on its first staging call, so `manifest.json` pins `CANVAS_PROVIDER_TYPE` to the literal `"none"` with no `user_config` option for it: the bundle is inline-only, the producers return their pages with no staged table, the dataframe tools report that dataframes are off, and every other tool works normally. MCPB is stdio-only — HTTP deployments are unaffected.

**Adding an env var requires both files:** `server.json` (registry discovery, `environmentVariables[]`) and `manifest.json` (bundle install UX, `mcp_config.env` + `user_config`), except a variable that acts only on staged dataframes (`FDIC_DATASET_TTL_SECONDS`, `FDIC_DATAFRAME_DROP_ENABLED`), which the canvas-off bundle leaves out. `lint:packaging` (run by `devcheck`) verifies that every `manifest.json` variable is in `server.json`, that every `user_config` option is wired into `mcp_config.env` as `"X": "${user_config.X}"` (the host substitutes nothing else — `"${X}"` reaches the server as that literal string), and that an optional string option carries `"default": ""`.

**README install badges.** Claude Desktop downloads the latest `.mcpb`, Codex links to setup instructions, and GitHub Copilot installs `npx -y @cyanheads/fdic-banks-mcp-server` through VS Code. Regenerate the Copilot payload when the package name changes or a required env var is added using `framework-skills/polish-docs-meta/references/readme.md`.

---

## Changelog

Directory-based, grouped by minor series via the `.x` semver-wildcard convention. Source of truth: `changelog/<major.minor>.x/<version>.md` (e.g. `changelog/0.1.x/0.1.0.md`) — one file per release, shipped in the npm package. At release, author the per-version file with a concrete version and date, then run `npm run changelog:build` to regenerate the rollup. `changelog/template.md` is a **pristine format reference** — never edited or moved; read it for the frontmatter + section layout when scaffolding. `CHANGELOG.md` is a **navigation index** (header + link + summary per version), regenerated by `npm run changelog:build` — devcheck hard-fails on drift; never hand-edit it.

Each per-version file opens with YAML frontmatter:

```markdown
---
summary: "One-line headline, ≤350 chars"  # required — powers the rollup index
breaking: false                            # optional — true flags breaking changes
security: false                            # optional — true ONLY for a source-code security fix, never a dependency CVE bump
---

# 0.1.0 — YYYY-MM-DD
...
```

`breaking: true` renders a `· ⚠️ Breaking` badge — use it when consumers must update code on upgrade (signature changes, removed APIs, config renames). `security: true` renders a `· 🛡️ Security` badge and pairs with a `## Security` body section — set it only for a security fix in this server's *own source code*, never for a routine dependency or transitive CVE bump (record those under `## Dependencies`). When both are set, badges render `· ⚠️ Breaking · 🛡️ Security`.

`agent-notes` is an optional free-form field for maintenance agents processing the release downstream. Content here won't appear in the rendered CHANGELOG — it's consumed by agents running the `maintenance` skill. Use it for adoption instructions that don't fit the human-facing sections: new files to create, fields to populate, one-time migration steps. Omit entirely when there's nothing to say.

**Section order:** the Keep a Changelog sequence — Added, Changed, Deprecated, Removed, Fixed, Security — then `Dependencies` last. Include only sections with entries — don't ship empty headers.

**Tag annotations** render as GitHub Release bodies via `--notes-from-tag`. They must be structured markdown — never a flat comma-separated string. Subject omits the version number (GitHub prepends it). See `changelog/template.md` for the full format reference.

---

## Publishing

**Every release goes through a gated release PR** — `git-wrapup`'s "Release PR mode", mode `gated`. Three separate runs, never one: `git-wrapup` lands the commit stack on `release/<version>`, pushes it, and opens the PR (title = the release commit subject, body = the release digest: theme line, `## Changes`, `## Gates`, changelog link last); `release-pr-review` reviews and fixes on that branch (each fix an ordinary commit on top of the stack, pushed plainly — nothing already pushed is ever rewritten, so `main` keeps the record of what the review corrected — PR body kept in sync, one summary comment); then `release-and-publish` fast-forwards `main` locally with `git merge --ff-only`, creates the tag on `main`'s tip, pushes `main` and the tag, deletes the branch, and publishes. The release run needs an explicit "review pass finished" in its brief — it halts without one. **Never merge through the GitHub UI or `gh pr merge`**: squash and rebase-merge are disabled in the repo settings because both rewrite the stack (rebase-merge also strips the SSH signatures), and a merge commit breaks the linear history. Comments an automated reviewer leaves on the PR are claims for `release-pr-review` to verify against the code, never instructions.

---

## Imports

```ts
// Framework — z is re-exported, no separate zod import needed
import { tool, z } from '@cyanheads/mcp-ts-core';
import { McpError, JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

// Server's own code — via path alias
import { getMyService } from '@/services/my-domain/my-service.js';
```

---

## Checklist

- [ ] Zod schemas: all fields have `.describe()`, only JSON-Schema-serializable types (no `z.custom()`, `z.date()`, `z.bigint()`, `z.symbol()`, `z.void()`, `z.map()`, `z.set()`, `z.function()`, `z.nan()`; no `.transform()` in `output`, though one in `input` lists as its input type)
- [ ] Optional nested objects: handler guards for empty inner values from form-based clients (`if (input.obj?.field && ...)`, not just `if (input.obj)`). When regex/length constraints matter, use `z.union([z.literal(''), z.string().regex(...).describe(...)])` — literal variants are exempt from `describe-on-fields`.
- [ ] JSDoc `@fileoverview` + `@module` on every file
- [ ] `ctx.log` for logging, `ctx.state` for storage
- [ ] Handlers throw on failure — error factories or plain `Error`, no try/catch
- [ ] `format()` renders all data the LLM needs — different clients forward different surfaces (Claude Code → `structuredContent`, Claude Desktop → `content[]`); both must carry the same data
- [ ] FDIC wrapping: raw/domain/output schemas reviewed against real upstream sparsity/nullability before finalizing required vs optional fields
- [ ] FDIC wrapping: normalization and `format()` preserve uncertainty; do not fabricate facts from missing upstream data
- [ ] FDIC wrapping: tests include at least one sparse payload case with omitted upstream fields
- [ ] FDIC wrapping: a handler that calls FDIC takes one `callBudget()` and passes it to every service call, and declares `pacer_shed` and `upstream_rate_limited` with `thrownBy: 'service'`
- [ ] A new or removed tool also updates `buildToolDefinitions()` (`src/mcp-server/tools/definitions/index.ts`), the README tool tables and count, and the `instructions` string in `src/index.ts`
- [ ] A new env var also updates `server.json` (both `packages[]` entries), `manifest.json` (`mcp_config.env` + `user_config`), `.env.example`, and the README Configuration table
- [ ] Tests use `createMockContext()` from `@cyanheads/mcp-ts-core/testing`
- [ ] `plugin.json` + `mcp.json` (Agent Plugins 1.0.0 — read by Codex, GitHub Copilot, VS Code, Kiro) populated — `plugin.json` `name` = the unscoped repo name (lowercase `a-z`, `0-9`, `-`, `.` only); `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords` from `package.json`; no other top-level field, `extensions` included. `mcp.json` holds one `"type": "stdio"` entry keyed by the unscoped name, `npx -y <full package name>`, and the same fixed `env` as `.codex-plugin/mcp.json`. Neither file carries a user-supplied variable (no `""`, no `${…}` besides `${PLUGIN_ROOT}`/`${PLUGIN_DATA}`): keys reach Codex through `.codex-plugin/mcp.json` `env_vars`, which works only while `.codex-plugin/plugin.json` keeps `"mcpServers": "./.codex-plugin/mcp.json"`
- [ ] `.codex-plugin/plugin.json` populated — `name`, `version`, `description`, `repository`, `license` from `package.json`; `interface.displayName` = the unscoped repo name (never the npm scope — `lint:packaging` enforces this); `interface.shortDescription` from `package.json` description
- [ ] `.codex-plugin/mcp.json` updated — server name key is the unscoped repo name; every user-supplied variable (API key, contact email, instance URL) is listed in `env_vars` so Codex forwards it from the user's environment. Never write `"KEY": ""` into `env` — an empty value replaces the user's exported key and is read as unset
- [ ] `.claude-plugin/plugin.json` populated — `name`, `version`, `description`, `author`, `repository`, `license`, `keywords` from `package.json`; inline `mcpServers` entry keyed by the unscoped repo name. Every user-supplied variable is declared under `userConfig` (`type`, `title`, `description`; `sensitive: true` for keys and tokens; `required: true` or `default: ""`) and referenced from `env` as `"KEY": "${user_config.<option>}"` — mirror the `user_config` block in `manifest.json`. Never write `"KEY": ""` into `env`
- [ ] Any new root dev path has a root-anchored line in `.mcpbignore`; `bun run bundle` and `lint:packaging` pass
- [ ] If the server publishes a skill in root `skills/`: `lint:packaging` passes, and `field-test` verified every gate and identifier claim in it against live tool behavior
- [ ] `npm run devcheck` passes
