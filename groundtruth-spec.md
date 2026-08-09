# Groundtruth

**Metadata-grounded code generation agent, built for DataHub's Agent Hackathon**

Track: **Metadata-Aware Code Generation & Development**
Deadline: **Aug 10, 2026, 5:00pm EDT / Aug 11, 2:30am IST**

---

## 1. The One-Sentence Pitch

An agent that reads your real DataHub schema and lineage *before* writing a single line of SQL — so the dbt model or pipeline DAG it generates doesn't hallucinate a column that doesn't exist, and opens a PR a data engineer would actually merge.

---

## 2. The Problem, Grounded

AI coding assistants are now routinely used to write dbt models, Airflow DAGs, and ingestion scripts. The failure mode is consistent and well documented: the model doesn't know your actual schema, so it guesses — a column name that's close but wrong, a join key that doesn't exist, a table that was renamed six months ago. The code looks plausible, compiles in isolation, and breaks the moment it touches real data.

This isn't a hypothetical. It's the exact failure DataHub's own hackathon framing opens with: *"Without reliable knowledge of schemas, lineage, ownership... agents hallucinate or get stuck on tasks any data engineer could finish in minutes."* Existing "AI writes your dbt models" tools (dbt-ai, dbt-buddy, etc.) don't solve this — they generate against whatever the model already "knows," not against a live metadata graph. That's the specific gap Groundtruth closes.

## 3. Why This Track

The Metadata-Aware Code Generation & Development track description is close to a spec for this exact idea:

> "Build agents that generate production data code... that works on the first try because they use DataHub Skills or the MCP Server to read DataHub for the real schemas, lineage, and rules before generating anything. The artifact lives in a Git repo, goes into a PR, and your data team would actually merge it."

Groundtruth is that, literally. This also means the judging criteria map cleanly:

| Criterion | How Groundtruth hits it |
|---|---|
| **Use of DataHub** | Not decorative — the agent's entire correctness depends on querying real schema/lineage before generating code. Remove DataHub and the product doesn't exist. |
| **Technical Execution** | A working generate → validate → PR loop, demonstrably grounded, is a real end-to-end system, not a mockup. |
| **Originality** | The side-by-side hallucination catch (grounded vs. ungrounded) is a sharper demo than "an agent that writes SQL." |
| **Real-World Usefulness** | Answers the track's own stated bar — a PR a data engineer would merge — almost word for word. |
| **Submission Quality** | The demo hook is self-explanatory on video; little narration needed. |
| **Bonus: OSS contribution** | Stretch goal (below) writes glossary terms back to DataHub when the agent has to fill a documentation gap. |

## 4. Architecture

```
                     ┌─────────────────────────┐
   Prompt ──────────▶│   Agent (Claude Code,    │
"add a model joining  │   headless pipeline)     │
 orders → refunds"     └───────────┬─────────────┘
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
                     │  (dbt model / DAG file)  │
                     └───────────┬─────────────┘
                                    │
                    ③ writes file, git branch + commit
                                    ▼
                     ┌─────────────────────────┐
                     │   PR opened (gh cli)     │
                     └─────────────────────────┘
```

**Parallel path for the demo:** the same prompt run through a bare LLM call with *no* DataHub context, so it has to guess the schema. This is the second half of the pitch, not an afterthought — see Section 6.

## 5. MVP Scope — What Actually Ships

**Must-have (the whole product):**
1. DataHub instance reachable (local `docker quickstart` or hosted) with one sample dataset loaded — **fiction-retail** (clean schema, easy to reason about on camera) or **nyc-taxi** (has a planted issue you can use as a "gotcha" moment)
2. DataHub MCP Server connected and verified with one real read query — this is the go/no-go checkpoint, do it first
3. Agent pipeline (reuse your existing Claude Code headless embedding from Forze) wired to call the MCP Server as a tool before generating code
4. One working flow: natural-language request → agent queries real schema/lineage → generates a correct dbt model → writes it to a file
5. Git branch, commit, and an actual PR opened via `gh cli` against a public repo

**Explicitly cut — do not attempt these under this timeline:**
- Multi-warehouse / multi-dataset support (one dataset is enough to prove the point)
- A polished web UI (CLI output + terminal recording is fine for the demo)
- Handling arbitrarily complex prompts (script the demo prompt, don't build a general-purpose tool)

**Stretch goal, only if the must-haves are done with time to spare:**
When the agent can't find a description for a column it needs to use, it drafts a glossary term and writes it back to DataHub. This is the cheapest way to hit the bonus "contribute back to the graph" criterion — it's a few extra MCP write calls on top of a pipeline that already exists, not a new subsystem.

## 6. The Demo — This Is the Pitch

The entire submission rides on one moment, and it should be treated as the actual deliverable, not a garnish on top of the code:

1. **Setup shot (5-10 sec):** show the real DataHub schema for the dataset in the UI — establish that this is real metadata, not a mock.
2. **Ungrounded run (15-20 sec):** the same prompt fed to a bare LLM with zero DataHub context. It generates SQL referencing a column that doesn't exist, or joins on the wrong key. Show this failing — either it errors, or you flag the hallucinated column directly on screen.
3. **Grounded run (15-20 sec):** the exact same prompt through Groundtruth. Show the MCP call happening (a log line or a brief overlay is enough), then the correct model getting generated, referencing the real schema.
4. **The PR (10 sec):** cut to the actual GitHub PR that got opened — real diff, real repo, real commit.
5. **Close (10-15 sec):** one line on why this matters — "a data engineer would review this and merge it, because it's grounded in what's actually there."

Total: comfortably under the 3-minute cap with room for a brief intro. No voiceover is strictly necessary for the core moment — the side-by-side visually makes the argument on its own.

## 7. Tech Stack

- **Agent runtime:** existing Claude Code headless pipeline (`claude -p --bare --output-format stream-json`) from Forze — the biggest time-saver in this whole build, since it's already proven and doesn't need to be built from scratch
- **Metadata source:** DataHub MCP Server (`acryldata/mcp-server-datahub`) — connects to either a local `docker quickstart` instance or a hosted one
- **Sample data:** fiction-retail (clean schema) or nyc-taxi (planted freshness issue, useful as a secondary "gotcha")
- **Code target:** dbt models (SQL) — simplest to validate and visually explain on camera
- **PR mechanics:** `gh cli` against a public GitHub repo
- **License:** Apache 2.0 file, visible in the repo's About section — this is a stated hard requirement for submission, not optional

## 8. Build Plan (~16-18 hours)

| Hours | Task |
|---|---|
| 0–2 | DataHub environment up + MCP Server connection verified with one real query. **Go/no-go checkpoint.** |
| 2–4 | Wire Claude Code headless pipeline to the DataHub MCP Server as a callable tool; confirm it pulls real schema/lineage on a test prompt |
| 4–8 | Core loop: prompt → real schema query → generated dbt model → written to disk. Protect this block above everything else |
| 8–10 | PR flow: branch, commit, `gh cli` PR open against a public repo |
| 10–12 | Ungrounded comparison path — same prompt through a bare LLM with no DataHub context, capture the hallucination |
| 12–14 | Side-by-side capture — terminal split or clean diff view, whatever's fastest to record well |
| 14–16 | Record the demo video — script tight, 2-3 takes max |
| 16–18 | README, Apache 2.0 license file, text description, sample outputs, submit |

**If time runs short, cut in this order:** glossary write-back stretch goal first → PR-flow polish (raw commit is fine if `gh cli` fights you) → never cut the side-by-side hallucination moment, that's the entire pitch.

## 9. Risks

| Risk | Mitigation |
|---|---|
| DataHub setup/auth eats build time | Verify one real MCP query in the first 2 hours as a hard checkpoint before writing any agent logic |
| Ungrounded-vs-grounded contrast isn't visually obvious enough | Pick a prompt where the hallucination is unambiguous — a column name that's clearly wrong, not a subtle judgment call |
| Running out of time before the PR flow works | A raw `git commit` + pushed branch is an acceptable fallback if `gh cli` PR creation breaks; the PR mechanic matters less than the grounding demo |
| Track is a fairly obvious read of DataHub's own hackathon blog, so others may build something similar | Differentiation is the specific side-by-side demo moment, not the base idea — protect that above all else |

## 10. Submission Checklist

- [ ] Public GitHub repo, Apache 2.0 license file visible in the About section
- [ ] Full source code, assets, and setup instructions in the repo
- [ ] Demo video, under 3 minutes, uploaded to YouTube or Vimeo, public
- [ ] Text description covering features, functionality, technologies, and data used
- [ ] Optional but recommended: `examples/` folder with sample generated dbt models so judges can see output quality without running the code
- [ ] Submitted before **Aug 10, 5:00pm EDT / Aug 11, 2:30am IST**
