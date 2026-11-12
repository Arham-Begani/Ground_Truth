# Groundtruth Demo — Shot Script (target: under 2:30)

Everything below has been run and confirmed working. Recording is just
re-running the same commands on camera. Use Windows Game Bar (Win+G) or OBS,
screen region = terminal + browser.

**Before you hit record:**

```bash
node bin/groundtruth.js check      # every line should be green
```

If the MCP handshake line is slow (>25s) or red, fix that first — it's the one
thing that can silently ruin a take. See README troubleshooting.

> Tip: the terminal UI uses colour and box-drawing. Use Windows Terminal (not
> the legacy console) so you get the Unicode glyphs rather than ASCII fallbacks.

---

## Scene 0 — Intro (5s, optional)

Title card or spoken line: "Groundtruth — an agent that reads your real
DataHub schema before writing SQL, and then proves it did."

---

## Scene 1 — Setup shot (10s)

Open **http://localhost:9002** (login `datahub`/`datahub`), search "orders",
open the **ORDERS** dataset, show the real schema tab. This establishes it's
real metadata, not a mock.

Then cut to the terminal and land the trap in one line:

```bash
groundtruth catalog --search refund
```

```
  No table or column matching "refund" exists — searched all 67 datasets / 816 columns.
  closest columns: promotion_end_date, return_date, return_status, region_id
```

Say or caption: **"Remember that. There is no refund anything."**

---

## Scene 2 — Ungrounded run (20s)

```bash
groundtruth run ungrounded
```

It generates, then immediately grades itself. Point at the scorecard:

```
   HALLUCINATED   0% grounded  ░░░░░░░░░░░░░░░░  0/3 verified  +8 orphaned

  ✗  L15  ▸ ref('stg_orders')        did you mean 'orders' / 'order_history'?
  ✗  L25  ▸ ref('stg_refunds')       no such dataset in DataHub
  !  L35    refunded_at              invented — on 0 of 67 datasets
```

Say or caption: **"It invented three tables. None of them exist."**

---

## Scene 3 — Grounded run (25s)

```bash
groundtruth run grounded
```

While it runs, call out the live MCP tool calls scrolling by — `search`,
`get_entities`, `list_schema_fields`, `grep_documents` — each with the amount
of real metadata that came back:

```
  → search              /q return OR refund OR returned
    ✓ 5.6KB of metadata in 2.3s
  → list_schema_fields  snowflake:analytics.order_details
    ✓ 41.2KB of metadata in 4.0s
```

Then the scorecard:

```
   GROUNDED   100% grounded  ████████████████  7/7 verified
  ✓ provenance: 9 live DataHub queries returned 122.3KB of real metadata
```

Then show the top of the generated file:

```bash
head -20 dbt_project/models/marts/orders_returns.sql
```

The header comment is the money shot — the agent discovered the warehouse
tracks *returns only*, that there is no refund concept anywhere, and that
returns are recorded per line item rather than per order. Point at:

> "Verified against DataHub, this warehouse tracks RETURNS ONLY. There is no
> refund concept in the catalog... The refunded half of the request cannot be
> answered from the warehouse as it stands."

Say or caption: **"It didn't guess the missing half. It told us it's missing."**

---

## Scene 4 — The side-by-side + report (20s)

```bash
groundtruth report --open
```

The browser opens the annotated report: both models side by side, every
reference underlined green (verified) or red (invented), with the scorecard and
the DataHub call timeline underneath. Scroll once, slowly.

If you'd rather stay in the terminal, `groundtruth demo` prints the same
comparison as a table.

---

## Scene 5 — The PR (10s)

Open **https://github.com/Arham-Begani/Ground_Truth/pull/1** in browser.
Show the real diff — real repo, real commit, real branch.

Optional beat: `groundtruth pr` refuses to open a PR for a model that
references anything DataHub doesn't have. Worth one sentence if there's room.

---

## Scene 6 — Close (10s)

> "A data engineer would review this and merge it — because it's grounded in
> what's actually there, and every line of it was checked against the real
> metadata graph."

---

## Notes

- **One-command version:** `groundtruth demo` runs ungrounded → grounded →
  comparison → report in a single take. Good for a backup recording.
- Total execution time is ~4 minutes (the grounded run does real work — ~3
  minutes of live DataHub queries). Record it, then cut the dead air; or run
  each scene separately and stitch.
- Re-running `groundtruth run grounded` overwrites the same file, so re-takes
  are free. Only `groundtruth pr` creates anything new.
- Captions > voiceover if you don't want to record audio — the side-by-side
  makes the argument on its own.
- If a take goes wrong because the MCP server didn't come up, you'll see
  `NOT GROUNDED — the agent made zero DataHub queries` and the output is
  discarded rather than silently kept. Re-run; don't try to salvage it.
