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
"add a model joining  │   headless pipeline)     │
 trips → fares"        └───────────┬─────────────┘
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
- **Sample data:** DataHub's `nyc-taxi` demo dataset (~500k trips, 3-stage pipeline, includes a planted data-freshness issue)
- **Code target:** dbt models (SQL)
- **PR mechanics:** `gh` CLI against this repo

## Setup

Prerequisites: Docker Desktop, Python 3.10+, [`uv`](https://docs.astral.sh/uv/), [GitHub CLI](https://cli.github.com/), and the [Claude Code](https://claude.com/claude-code) CLI.

```bash
# 1. Stand up DataHub
python3 -m pip install --upgrade acryl-datahub
datahub docker quickstart
datahub init --username datahub --password datahub
datahub datapack load nyc-taxi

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

## Why this matters

AI coding assistants routinely write dbt models and pipeline code against a schema they
don't actually know, so they guess — a column name that's close but wrong, a join key
that doesn't exist. Groundtruth closes that gap by querying the real metadata graph
before generating anything, so the output is something a data engineer would review and
merge, not something that breaks the moment it touches real data.

## License

Apache 2.0 — see [LICENSE](LICENSE).
