# Groundtruth

**Metadata-grounded code generation agent, built for DataHub's Agent Hackathon**

Track: Metadata-Aware Code Generation & Development

## The pitch

An agent that reads your real DataHub schema and lineage *before* writing a single line
of SQL — so the dbt model it generates doesn't hallucinate a column that doesn't exist,
and opens a PR a data engineer would actually merge.

The same prompt is run two ways:

- **Ungrounded** — a bare LLM call with no DataHub context. It guesses at table/column
  names and gets something plausible-but-wrong.
- **Grounded** — Groundtruth queries the real DataHub MCP server first (schema, lineage,
  documentation, existing queries), then generates the model using only what's actually there.

Then — and this is the part that makes it more than a demo — **every reference in both
models is checked against the live metadata graph** and scored. The claim "it didn't
hallucinate" is not asserted; it's verified, reference by reference, and the check exits
non-zero when it fails.

```
$ groundtruth demo

                            UNGROUNDED                GROUNDED
  ────────────────────────────────────────────────────────────────
  grounding score           0%                        100%
  invented tables           3                         0
  unresolvable columns      8                         0
  DataHub queries made      0                         9

  Invented by the ungrounded run:
    ✗ ref('stg_orders')             no such table in DataHub
    ✗ ref('stg_refunds')            no such table in DataHub
    ✗ ref('stg_order_returns')      no such table in DataHub
    ✗ refunded_at                   no such column anywhere in DataHub
    ✗ returned_at                   no such column anywhere in DataHub
```

See [`examples/report.html`](examples/report.html) for the full annotated side-by-side.

## Why this prompt is a good hallucination trap

The real schema has no standalone "refunds" table — in fact it has no refund *concept at
all*. Return data lives as a `return_date` column inside `ORDER_ITEMS` / `ORDER_DETAILS`,
joined back to `ORDERS` on `order_id`. An ungrounded LLM asked to "report on orders that
were returned or refunded" will very plausibly invent `stg_refunds` with
`refund_id`/`refund_amount`. You can confirm the trap yourself:

```bash
$ groundtruth catalog --search refund
  No table or column matching "refund" exists — searched all 67 datasets / 816 columns.
```

Groundtruth discovers the real structure via DataHub first, and its generated model says
so explicitly in a header comment rather than quietly inventing the missing half.

## Architecture

```
                         ┌──────────────────────────┐
   Prompt ──────────────▶│  Agent (Claude Code,     │
"report on orders that   │  headless pipeline)      │
 were returned/refunded" └────────────┬─────────────┘
                                      │
                     ① query real schema/lineage/docs
                                      ▼
                         ┌──────────────────────────┐
                         │   DataHub MCP Server     │
                         │ (acryldata/mcp-server-   │
                         │  datahub)                │
                         └────────────┬─────────────┘
                                      │
                     ② real table/column/lineage facts
                                      ▼
                         ┌──────────────────────────┐
                         │  Code generation step    │
                         │  (dbt model)             │
                         └────────────┬─────────────┘
                                      │
                     ③ verify every reference ◀──── DataHub GMS GraphQL
                                      │              (independent path,
                                      ▼               not via MCP)
                         ┌──────────────────────────┐
                         │  Grounding scorecard     │
                         │  + HTML report           │
                         └────────────┬─────────────┘
                                      │
                     ④ branch, commit, PR (gated on the score)
                                      ▼
                         ┌──────────────────────────┐
                         │   PR opened (gh cli)     │
                         └──────────────────────────┘
```

Two design decisions carry most of the weight:

**The verifier does not use MCP.** It talks to the DataHub GMS GraphQL API directly. If it
graded the agent through the same channel the agent used, a clean result would prove
nothing — it would be the agent marking its own homework.

**The grounded run happens in an empty sandbox.** This repo contains a catalog snapshot, a
previously generated model, and a README that spells out the real schema. An agent with
filesystem access can read any of those and produce a correct-looking model without ever
querying DataHub. So the grounded run gets a throwaway directory containing nothing but an
empty dbt scaffold — there is nothing on disk to find, and the only way to learn the schema
is to ask DataHub. If a run makes zero DataHub queries, its output is **discarded**, not
reported as a success.

## Install

Prerequisites: Docker Desktop, Python 3.10+, [`uv`](https://docs.astral.sh/uv/),
Node.js 18+, [GitHub CLI](https://cli.github.com/) (optional), and the
[Claude Code](https://claude.com/claude-code) CLI.

```bash
# 1. Stand up DataHub
python3 -m pip install --upgrade acryl-datahub
datahub docker quickstart
datahub init --username datahub --password datahub
datahub datapack load showcase-ecommerce

# 2. Install the DataHub MCP server (persistent install — starts ~2x faster than uvx)
uv tool install mcp-server-datahub

# 3. Get an access token
# Log into http://localhost:9002 (datahub/datahub) -> Settings -> Access Tokens
cp .env.example .env
# fill in DATAHUB_GMS_TOKEN in .env

# 4. Verify everything is wired up — this is the go/no-go checkpoint
node bin/groundtruth.js check
```

`groundtruth check` probes each dependency and, crucially, **completes a real MCP
handshake** rather than just checking that `uvx` is on PATH:

```
  ✓ DataHub GMS reachable           http://localhost:8080 -> HTTP 200
  ✓ token accepted                  authenticated as datahub
  ✓ datasets ingested               67 datasets in the graph
  ✓ catalog snapshot                67 datasets, 816 columns
  ✓ Claude Code CLI                 .../claude.exe (VS Code extension)
  ✓ DataHub MCP config              mcp-config.json -> uvx
  ✓ MCP server handshake            8 tools in 13.6s (datahub v3.4.6)
```

Optionally `npm link` to get a global `groundtruth` command; otherwise use
`node bin/groundtruth.js <command>` or the wrappers in `scripts/`.

## Usage

```bash
groundtruth check                # preflight: DataHub, token, MCP handshake, Claude CLI, git
groundtruth catalog              # snapshot the real metadata graph to .groundtruth/
groundtruth catalog --search x   # browse the real schema: which tables/columns exist
groundtruth run grounded         # generate a model, grounded in DataHub
groundtruth run ungrounded       # the comparison path
groundtruth verify <file>        # grade any dbt model against the real graph
groundtruth report --open        # build the annotated side-by-side HTML
groundtruth demo                 # all of the above, in the order the pitch wants
groundtruth pr                   # branch, commit, push, open the PR
```

### Verification as a CI gate

`groundtruth verify` exits `2` when a model references anything that isn't in the metadata
graph, so it works on any dbt repo as a pre-merge check — independent of whether the model
was written by an agent or a person:

```yaml
- run: groundtruth catalog
- run: groundtruth verify models/**/*.sql   # fails the build on a hallucinated column
```

Every reference lands in exactly one bucket:

| verdict | meaning |
|---|---|
| **verified** | resolves to a real dataset / real column in DataHub |
| **hallucinated** | does not exist, and nothing in the graph is close enough |
| **orphaned** | a column read from a table that doesn't exist |
| **local** | the query defines it itself (CTE name, column alias) — not a claim about the warehouse |

Local references are excluded from the score on purpose: counting them would let a model
inflate its grade by adding CTEs.

## Tech stack

- **Agent runtime:** Claude Code headless mode (`claude -p --output-format stream-json`)
- **Metadata source:** [DataHub MCP Server](https://github.com/acryldata/mcp-server-datahub) against a local `datahub docker quickstart` instance
- **Verification:** DataHub GMS GraphQL API, queried directly (no MCP, by design)
- **Sample data:** DataHub's `showcase-ecommerce` demo datapack (~1,050 entities across Snowflake, Looker, PowerBI, Tableau, dbt, Spark, Postgres, S3)
- **Code target:** dbt models (SQL)
- **PR mechanics:** `gh` CLI against this repo
- **Runtime deps:** none — the CLI is plain Node 18+ with no npm dependencies

## Repo layout

```
bin/groundtruth.js        CLI entry point
src/
  datahub.js              GMS GraphQL client (the independent verification path)
  catalog.js              catalog snapshot + fuzzy nearest-match ("did you mean")
  sqlrefs.js              scope-aware SQL reference extractor
  verify.js               the grounding verifier
  scorecard.js            terminal rendering of a verification result
  report.js               self-contained HTML side-by-side
  runner.js               spawns the agent, renders its stream-json live
  mcpprobe.js             real MCP handshake, used by `check`
  commands/               one file per CLI command
test/run-tests.js         verifier + parser tests (no DataHub needed)
prompts/demo_prompt.txt   the exact prompt used for both runs
scripts/                  bash wrappers around the CLI
dbt_project/              minimal dbt scaffold the generated model lands in
examples/                 captured grounded vs. ungrounded output + report.html
logs/                     raw stream-json logs of the MCP tool calls
```

## Tests

```bash
npm test    # 22 tests, no DataHub instance required
```

They cover the parts that would fail silently: that comments can't smuggle in fake
references, that CTE names aren't mistaken for warehouse tables, that a column read off an
invented table isn't double-counted, and that adding CTEs can't inflate the score.

## Troubleshooting

- **MCP server shows `status: "failed"`.** Almost always a startup *timeout*, not a real
  failure. `uvx mcp-server-datahub` unpacks ~120 packages into a fresh venv and imports the
  DataHub SDK before it speaks stdio — 13–30s cold, which exceeds the agent's default MCP
  startup budget. Groundtruth sets `MCP_TIMEOUT=60000` for its own runs. To make it
  genuinely fast, install it persistently: `uv tool install mcp-server-datahub`, then point
  `mcp-config.local.json`'s `command` at the resulting binary. Run `groundtruth check` —
  it reports the actual handshake time.
- **`uvx` not resolvable** (common when Claude Code is launched from an IDE extension):
  copy `mcp-config.json` to `mcp-config.local.json` (gitignored) and replace
  `"command": "uvx"` with an absolute path.
- **`datahub datapack load` fails on Windows** with `KeyError: 'Did not find a registered
  class for c'`: the CLI's local-file ingestion source treats the `C:` drive letter as a
  URL scheme (as of v1.7.0). Patch `site-packages/datahub/ingestion/fs/fs_base.py`'s
  `get_path_schema` to treat a single-letter scheme as `file`.
- **`groundtruth verify` says NOT GROUNDED but the SQL looks right.** Read the scorecard's
  provenance line. The score and the provenance are separate claims: the score says the
  references are real, provenance says whether they were looked up.

## Why this matters

AI coding assistants routinely write dbt models and pipeline code against a schema they
don't actually know, so they guess — a column name that's close but wrong, a join key
that doesn't exist. Groundtruth closes that gap by querying the real metadata graph
before generating anything, and then proves it did, so the output is something a data
engineer would review and merge rather than something that breaks the moment it touches
real data.

## License

Apache 2.0 — see [LICENSE](LICENSE).
