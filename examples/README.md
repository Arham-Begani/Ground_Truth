Populated after a real `scripts/grounded_run.sh` and `scripts/ungrounded_run.sh` run:

- `grounded_model.sql` — the dbt model Groundtruth generated after querying real DataHub schema/lineage.
- `ungrounded_model.sql` — the same prompt run through a bare LLM with no DataHub context, for comparison.
