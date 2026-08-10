# Groundtruth — Narration Script

Matched to `demo/groundtruth-demo.mp4` — **2:27**, 1920×1080, no audio track.

**How to use this:** the video already makes the argument visually. Narration
should *point*, not describe. Every line below is timed to sit inside its scene
with silence on either side — don't rush to fill gaps. Total spoken words ≈ 300,
which is a relaxed pace over 2:27.

Legend: **[bold]** = the word to land on. `‹pause›` = beat, don't fill it.

---

### 0:00 – 0:09 · Title card

> Groundtruth is an agent that reads your real DataHub metadata **before** it
> writes SQL — and then proves every table and column it used actually exists.

---

### 0:09 – 0:19 · `groundtruth check` — the live stack

> First, a preflight. This is a **real** DataHub instance — sixty-seven datasets,
> eight hundred sixteen columns — and a real MCP server, with eight live tools.
> ‹pause› Nothing here is mocked.

*(If you want a shorter line: "This is a real DataHub instance and a real MCP
server — sixty-seven datasets, eight hundred sixteen columns.")*

---

### 0:19 – 0:35 · DataHub UI — the real schema

> Here's the orders table in DataHub, with its real columns, real descriptions,
> real PII tags. ‹pause› This is the metadata the agent gets to read.

---

### 0:35 – 0:45 · `catalog --search refund` — **the trap**

> Now watch this. I ask the catalog for anything called "refund".
> ‹pause› **There is nothing.** No refund table, no refund column — anywhere in
> the warehouse. Remember that.

---

### 0:45 – 1:01 · Ungrounded run + scorecard

> Same prompt, no DataHub access. It produces confident, plausible SQL —
> and we grade it against the real graph.
> ‹pause› **Zero percent grounded.** It invented three tables, including
> `stg_refunds` — the thing we just proved doesn't exist — and read eight
> columns off tables that aren't there.

---

### 1:01 – 1:19 · Grounded run — live DataHub calls

> Same prompt again, but this time the agent queries DataHub first.
> ‹pause› These are real calls: search, get entities, list schema fields,
> even a search through the catalog's own documentation.
> **Nine queries. A hundred and twenty-two kilobytes of real metadata** —
> before it wrote a single line.

---

### 1:19 – 1:34 · Grounded scorecard

> Same grader, same warehouse. ‹pause› **One hundred percent grounded.**
> Seven out of seven references — every table, every column — confirmed to
> exist in DataHub.

---

### 1:34 – 1:46 · The generated model's header — **the payoff**

> But here's the part I'd actually merge. ‹pause› The agent worked out that this
> warehouse tracks returns only — there's no refund concept at all — and it
> **says so, in the model**. It even says the refunded half of the request
> can't be answered without a new feed from the payments system.
> ‹pause› It didn't invent the missing half. It told us it's missing.

---

### 1:46 – 2:06 · The verification report

> All of this ships as a self-contained report: both models side by side,
> every reference marked verified or invented, and the full log of what the
> agent actually asked DataHub.

---

### 2:06 – 2:19 · The pull request

> And it opens a real pull request — real repo, real diff, real commit.
> ‹pause› `groundtruth verify` exits non-zero on a hallucinated reference,
> so this works as a CI gate too.

---

### 2:19 – 2:27 · Close

> Same prompt, both times. The only difference is whether the agent checked
> the metadata graph before it wrote a line.

---

## Shorter variant (~2:00 of speech, if you talk fast)

Cut these without losing the argument:
- the second half of the check line (0:09)
- the entire DataHub UI line (0:19) — the visual carries it
- the CI-gate sentence at 2:06

## Recording tips

- **Record audio separately** and lay it over the video — trying to narrate live
  to a fixed cut is the thing that eats takes.
- The two numbers that matter most are **0%** and **100%**. Land those; let
  everything else be quick.
- If a line runs long, the scene after it has slack — the report and PR scenes
  are the most forgiving.
- No music needed. If you add some, keep it under −20 dB; the terminal text is
  doing the work.
