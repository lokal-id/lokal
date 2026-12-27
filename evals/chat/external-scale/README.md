# External-scale Indonesian chat masking audit

This compares Samaran rules and Lokal's optional `lokal-ner-base-v1` on 1,024 dialogues per source. It processes the source files locally, disables network access during inference, and outputs aggregates without source text. The source files are kept out of the repository.

- [Dapurmu](https://huggingface.co/datasets/wahyurejeki/dapurmu-conversational-commerce-10k) `train.jsonl` at revision `b6d43e0a3bb959cc54576987648ee47808a2a429`. Within each dialogue only nonempty text from `user` and `assistant` is used. Deduplication keeps one dialogue per normalized sequence of customer turns. A seeded hash orders the sample.
- [PasarBench](https://huggingface.co/datasets/flickery/pasarbench-traces) `episodes/train` in its published Parquet conversion. The sample requires `language=id` and `market=ID`, keeps customer turns and visible agent steps without tool calls, and deduplicates normalized two-sided transcripts. Tasks are sampled in round-robin order after seeded hash ordering. Different episodes can still have the same underlying task.

For every selected conversation, the runner scores the last customer turn as published and after appending a controlled name mention with an exact span. Four balanced families cover full names, ambiguous short names, punctuation/accents, and two names in a sentence. The last family contributes two name mentions. For 128 dialogues per source, the same modified turn is also scored in its whole thread, with and without generic role labels. The original whole threads are scanned with rules only in both formats.

Only the inserted spans are labelled. `outside_name_spans` counts NAME matches with no overlap with those labels; a match elsewhere may be valid. In the original data, `original_marked_name` counts turns or threads with at least one NAME match, with no judgment about accuracy. Coverage is scored at the span level, and a name is fully masked when every alphanumeric character in the label is covered by a returned match.

The controlled names are drawn from small fixed pools and many contexts are repeated. Rates measure detection under these controlled insertions. No claim is made about the presence, identity, or name coverage of any original customer. PasarBench is explicitly simulated; Dapurmu's card describes the format and domain but does not establish real-customer provenance.

Run with Python 3.11+, PyArrow, Lokal 0.18.2 with its ONNX extra, and the official model cached under `LOKAL_NER_DIR`:

```sh
python evals/chat/external-scale/run.py dapurmu-train.jsonl pasarbench-episodes.parquet results-0.18.2.json
```

The cached model is verified by the Lokal loader. The aggregate JSON records input and sample hashes, counts, and latency. Latencies are from a single machine using native Python ONNX Runtime, and include inference and scanning.

Before a release that changes masking, save `baseline.json` from the current release. Then install the candidate in the same Python environment and run the benchmark with the same dataset files, ONNX Runtime version, and model:

```sh
python evals/chat/external-scale/run.py dapurmu-train.jsonl pasarbench-episodes.parquet candidate.json --baseline baseline.json
```

The command exits with an error if the sample changes, coverage drops, more labelled turns retain visible name letters, or more matches extend past labelled name spans. It checks each dataset, input format, and family of controlled names.


## Reference run

Lokal 0.18.2 at release commit `f073bb6`, using Python 3.11 and native ONNX Runtime.

| Metric | Dapurmu | PasarBench |
| --- | ---: | ---: |
| Distinct source dialogues sampled | 1,024 | 1,024 |
| Controlled names covered in selected customer turns, rules | 26 / 1,280 | 26 / 1,280 |
| Controlled names covered in selected customer turns, rules + NER | 1,033 / 1,280 | 1,020 / 1,280 |
| Controlled customer turns with some name lettering exposed, rules + NER | 237 / 1,024 | 250 / 1,024 |
| Original full threads with a NAME match, generic role prefixes | 1,024 / 1,024 | 1,021 / 1,024 |
| Original full threads with a NAME match, no role prefixes | 937 / 1,024 | 48 / 1,024 |
| Paired controlled mentions covered, selected turn vs unlabeled whole thread | 134 / 160 vs 134 / 160 | 129 / 160 vs 129 / 160 |

The last row compares matched spans with NER enabled. The detector returned the same coverage decision for every paired span in the selected turn and in the unlabeled thread. This does not compare the cost of scanning every turn independently against the cost of scanning an entire thread.
