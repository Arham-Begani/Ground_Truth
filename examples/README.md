# Examples

Captured from real runs against a live DataHub instance
(`showcase-ecommerce` datapack, 67 datasets / 816 columns).

| file | what it is |
|---|---|
| `report.html` | **Start here.** Self-contained annotated side-by-side — both models with every reference marked verified/invented, plus the scorecard and the DataHub call timeline. Opens straight from disk, no server needed. |
| `grounded_model.sql` | What Groundtruth generated after querying real DataHub schema, lineage and documentation. |
| `ungrounded_model.sql` | The same prompt through a bare LLM with no DataHub access, for comparison. |

Both were produced from the identical prompt in [`../prompts/demo_prompt.txt`](../prompts/demo_prompt.txt).

## The result

|  | ungrounded | grounded |
|---|---|---|
| grounding score | 0% | 100% |
| invented tables | 3 | 0 |
| unresolvable columns | 8 | 0 |
| DataHub queries made | 0 | 9 |

The ungrounded run invents `stg_orders`, `stg_refunds` and `stg_order_returns`, plus
columns `refunded_at` / `returned_at` that exist on **zero** of the 67 real datasets.

The grounded run discovers something more interesting than the "right answer": the
warehouse has no refund concept at all. Returns are recorded per *line item* as
`order_details.return_date`, not per order. Rather than inventing the missing half of the
request, its header comment says so explicitly and models what actually exists.

## Reproducing

```bash
groundtruth demo          # regenerates all three files
groundtruth verify examples/ungrounded_model.sql   # exits 2 — hallucinations found
groundtruth verify examples/grounded_model.sql     # exits 0 — fully grounded
```

Verification queries the DataHub GMS GraphQL API directly rather than going through the
MCP server the agent used, so a clean result is independent evidence rather than the
agent grading its own work.
