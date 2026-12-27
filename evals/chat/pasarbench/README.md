# PasarBench name-masking audit

[Source](https://huggingface.co/datasets/flickery/pasarbench-traces) — PasarBench simulated Southeast Asian e-commerce support traces, MIT. This audit uses one Indonesian episode for each of 16 distinct tasks from the first 800 rows of the `episodes/train` viewer configuration. Selection takes the first row for each task matching both `language=id` and `market=ID`.

The selected Hugging Face Dataset Viewer row indices are 0, 55, 100, 145, 200, 245, 300, 355, 410, 465, 520, 575, 630, 685, 740, and 795. Each selected object is the original viewer object with `row_idx` and `row`. The SHA-256 of their compact JSON array was `4e77e9e01d41d86e53a21e8498bc3e20b4c28005f2fc5fb1cebbb71533385ee1`.

- **Original turns:** 125 customer `user_turn` events and agent model messages from steps with no tool calls, scored as individual messages. This is a conservative projection of the recorded trace. It omits tool calls and results, headers, footers, and agent messages attached to calls.
- **Original threads:** the same 125 messages joined into 16 threads with `Pelanggan:` and `Agen:` prefixes. A matched control joins the same turns with line breaks and omits the prefixes. The selected dialogue was reviewed before running the detector. No person names were labelled in the original messages. Products, couriers, order identifiers, and organizations are outside the person-name target.
- **Controlled threads:** three variants for each source thread append a hand-labelled phrase to the final customer turn. These add a long name, an ambiguous short name, or a punctuated or accented name alongside a separate full name. This yields 48 threads with 64 labelled name mentions. The variants reuse context. Each modified customer turn is also scored by itself as a matched comparison with its full thread. Counts should not be treated as independent samples or pooled with the original data.

Collect the selected objects via the [Hugging Face Dataset Viewer rows endpoint](https://datasets-server.huggingface.co/rows?dataset=flickery%2Fpasarbench-traces&config=episodes&split=train&offset=0&length=100), changing the offset as appropriate, and save them in row order in a JSON array. From a built checkout with the model cached:

```sh
node evals/chat/pasarbench/prepare.mjs /tmp/selected-rows.json /tmp/pasarbench-cases.jsonl
node --import ./packages/mcp/test/no-network.mjs evals/chat/independent/run.mjs /tmp/pasarbench-cases.jsonl
```

The prepared JSONL SHA-256 was `8515a60de387461e1cec2dc8bac0bde7161cfed074bb1fbeb26195433fe9d56b`. The repository retains the preparation script and aggregate results. Source conversations were kept in a temporary folder.

## Reference run

Lokal 0.18.2 (release commit `f073bb6`), Node 24.22.1, official `lokal-ner-base-v1` model, default settings, warmed model with networking blocked.

| Slice | Rules | Rules + NER |
| --- | ---: | ---: |
| False NAME detections in 16 original threads with role labels | 50 | 50 |
| False NAME detections in the same 16 threads without role labels | 0 | 0 |
| False NAME detections in 125 individual original turns | 0 | 0 |
| Fully masked controlled name mentions in full threads | 1 / 64 | 56 / 64 |
| Fully masked controlled name mentions in modified turns alone | 1 / 64 | 54 / 64 |

The source turns contain no labelled names, so coverage is measured only in the controlled variants. The JSON results keep the variants separate. Latency for one modified turn is not the cost of scanning every turn in its source thread.
