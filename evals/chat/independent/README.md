# Independent customer-support NER audit

This corpus is a synthetic evaluation of person-name masking in informal Indonesian customer support. Its scenarios, labels, and name pool were authored for this audit without importing Lokal's benchmark templates, fixtures, or name lists. No real customer messages were collected. Some short names deliberately share spelling with everyday nouns or place names. The corpus does not establish that every string is absent from the model's training data.

Each row of `cases.jsonl` has an ID, scenario group, text, and expected person-name spans in JavaScript UTF-16 offsets. Several rows share a scenario with different names, so they should not be treated as independent samples for confidence intervals. Places, organizations, order references, and ordinary words are left unlabelled for the person-name metric.

Run from the repository root after building Core and NER and caching the official model:

```sh
node --import ./packages/mcp/test/no-network.mjs evals/chat/independent/run.mjs
```

Set `LOKAL_AUDIT_CHECKOUT` to point at another built checkout, such as a released commit. The runner counts name coverage from the matches returned by the actual Samaran masking path and measures distinct detection spans outside labels and spans that also cover non-name letters. Timings are process-local wall time and exclude the model download.

## Reference run

Lokal 0.18.2 (release commit `f073bb6`), Node 24.22.1, and the official `lokal-ner-base-v1` model at the default score threshold. Inference used the cached model with network access blocked. The dataset contains 314 messages or threads across 116 authored scenarios, including 50 messages or threads without person names and 348 labelled name mentions. Positive scenarios vary the name and casing across four instances.

| Metric | Rules | Rules with NER |
| --- | ---: | ---: |
| Fully masked name mentions | 22 / 348 | 277 / 348 |
| Name-bearing texts with a name still visible | 262 / 264 | 68 / 264 |
| Name detections outside every label | 38 | 39 |
| No-name texts with a false name detection | 4 / 50 | 5 / 50 |
| Name detections that also covered non-name letters | 12 | 17 |
| Median masking time | 0.187 ms | 22.753 ms |
| p95 masking time | 0.441 ms | 75.773 ms |

The dataset SHA-256 is `ba4a8e05fc18cc004a60d21b747d3cb20e77a78ce2dd52efda644241cfe74cb0`. Regenerate it with `node evals/chat/independent/make-cases.mjs`. The raw summary records per-group counts and example errors in `results-0.18.2.json`.
