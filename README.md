# Groundtruth

**Metadata-grounded code generation agent, built for DataHub's Agent Hackathon**

Track: Metadata-Aware Code Generation & Development

## The pitch

An agent that reads your real DataHub schema and lineage *before* writing a single line
of SQL — so the dbt model it generates doesn't hallucinate a column that doesn't exist,
and opens a PR a data engineer would actually merge.

The same prompt is run two ways:

- **Ungrounded** — a bare LLM call with no DataHub context. It guesses at column/table
  names and gets something plausible-but-wrong.
- **Grounded** — Groundtruth queries the real DataHub MCP server first (schema, lineage,
  existing queries), then generates the model using only what's actually there.

See `examples/` for a captured side-by-side of both outputs, and open PRs on this repo
for the real generated model.

## Architecture

```
                     ┌─────────────────────────┐
   Prompt ──────────▶│   Agent (Claude Code,    │
"report on orders     │   headless pipeline)     │
 that were refunded"   └───────────┬─────────────┘
                                    │
                    ① query real schema/lineage/glossary
                                    ▼
                     ┌─────────────────────────┐
                     │   DataHub MCP Server     │
                     │ (acryldata/mcp-server-   │
                     │  datahub)                │
                     └───────────┬─────────────┘
                                    │
                    ② returns real table/column/lineage facts
                                    ▼
                     ┌─────────────────────────┐
                     │  Code generation step    │
                     │  (dbt model)             │
                     └───────────┬─────────────┘
                                    │
                    ③ writes file, git branch + commit
                                    ▼
                     ┌─────────────────────────┐
                     │   PR opened (gh cli)     │
                     └─────────────────────────┘
```

## Tech stack

- **Agent runtime:** Claude Code headless mode (`claude -p --output-format stream-json`)
- **Metadata source:** [DataHub MCP Server](https://github.com/acryldata/mcp-server-datahub) against a local `datahub docker quickstart` instance
- **Sample data:** DataHub's `showcase-ecommerce` demo datapack (~1,050 entities across Snowflake, Looker, PowerBI, Tableau, dbt, Spark, Postgres, S3)
- **Code target:** dbt models (SQL)
- **PR mechanics:** `gh` CLI against this repo

### Why this prompt is a good hallucination trap

The real schema has no standalone "refunds" table — return/refund data lives as a
`return_date` column inside `ORDER_ITEMS` / `ORDER_DETAILS`, joined back to `ORDERS`
on `order_id`. An ungrounded LLM asked to "join orders to refunds" will very plausibly
invent an entire `refunds` table with columns like `refund_id`/`refund_amount` that
don't exist. Groundtruth discovers the real structure via DataHub first and generates
against what's actually there.

## Setup

Prerequisites: Docker Desktop, Python 3.10+, [`uv`](https://docs.astral.sh/uv/), [GitHub CLI](https://cli.github.com/), and the [Claude Code](https://claude.com/claude-code) CLI.

```bash
# 1. Stand up DataHub
python3 -m pip install --upgrade acryl-datahub
datahub docker quickstart
datahub init --username datahub --password datahub
datahub datapack load showcase-ecommerce

# 2. Get an access token
# Log into http://localhost:9002 (datahub/datahub) -> Settings -> Access Tokens
cp .env.example .env
# fill in DATAHUB_GMS_TOKEN in .env

# 3. Run the grounded generation loop
./scripts/grounded_run.sh

# 4. Open a PR with the generated model
./scripts/open_pr.sh

# 5. Run the ungrounded comparison
./scripts/ungrounded_run.sh
```

## Repo layout

```
mcp-config.json           DataHub MCP server config for Claude Code
prompts/demo_prompt.txt   The exact prompt used for both runs
scripts/grounded_run.sh   Core loop: query DataHub -> generate -> write file
scripts/ungrounded_run.sh Comparison path: same prompt, no DataHub context
scripts/open_pr.sh        Branch, commit, push, PR
dbt_project/              Minimal dbt scaffold the generated model lands in
examples/                 Captured grounded vs. ungrounded output
logs/                     Raw stream-json logs of the MCP tool calls
```

## Troubleshooting

- If the DataHub MCP server shows `status: "failed"` in Claude Code, it's almost always
  `uvx` not being resolvable in the subprocess's PATH (common when Claude Code is invoked
  from an IDE extension). Fix: copy `mcp-config.json` to `mcp-config.local.json`
  (gitignored) and replace `"command": "uvx"` with the absolute path to `uvx`, or run
  `claude` from a plain terminal where `uvx` is on PATH.
- The `datahub` CLI's local-file ingestion source mishandles Windows paths (it treats the
  `C:` drive letter as a URL scheme) as of v1.7.0. If `datahub datapack load` fails with
  `KeyError: 'Did not find a registered class for c'`, patch
  `site-packages/datahub/ingestion/fs/fs_base.py`'s `get_path_schema` to treat a
  single-letter scheme as `file`.

## Why this matters

AI coding assistants routinely write dbt models and pipeline code against a schema they
don't actually know, so they guess — a column name that's close but wrong, a join key
that doesn't exist. Groundtruth closes that gap by querying the real metadata graph
before generating anything, so the output is something a data engineer would review and
merge, not something that breaks the moment it touches real data.

## License

Apache 2.0 — see [LICENSE](LICENSE).
