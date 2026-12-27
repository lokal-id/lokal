"""Measure Lokal masking on an external, deduplicated sample without printing source text."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import socket
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from importlib.metadata import version
from pathlib import Path
from time import perf_counter

import pyarrow.parquet as pq
from lokal import Samaran
from lokal.samaran.ner import NerNames

LIMIT = 1024
THREAD_LIMIT = 128
SEED = "lokal-external-0182-v1"
DIALOGUE_ROLES = {"user", "assistant"}

# Names were authored for this experiment. In the ambiguous set, the test
# context explicitly means a person even where the string is a common word.
NAME_POOLS = {
    "full": [
        "elvani rasadipa", "tivandra meskira", "varlena sudarmi", "qasmir danureja",
        "melviro narasmita", "norvanda zelvani", "larsenda mivanto", "darselvi varuna",
    ],
    "short_ambiguous": ["Mega", "Palu", "Bulan", "Intan", "Dini", "Nuri", "Sari", "Fajar", "Melati", "Dewi"],
    "punctuated_or_accented": [
        "d. lervano", "syevra-mani", "nareva d’lavin", "yavéna rufandi",
        "s. mirvando", "ñarvila prasanti", "k. zervanto", "merlina d'armali",
    ],
}
TEMPLATES = [
    " Oh ya, kalau butuh info tambahan kabarin {name} aja ya.",
    " Tadi aku udah oper ini ke {name}, tolong kasih update di chat ini.",
    " Besok {name} yang akan urus sisanya, aku sudah kasih tahu.",
    " Bisa sekalian konfirmasi ke {name} sebelum tiketnya ditutup?",
    " Untuk lanjutnya, {name} bilang bisa bantu cek waktu pengiriman.",
    " Oya yang pegang urusan itu {name}; bisa update kalau sudah selesai?",
    " Aku sudah bilang ke {name} supaya stand by, nanti kabarin di sini.",
    " Btw aku minta {name} ikut follow up kalau barangnya belum datang.",
]
PAIRS = [
    " Tadi aku minta {name} sama {other} bantu follow up, kabarin di sini ya.",
    " Tolong update ke {name} dan {other} sebelum pengambilan barang.",
    " Kalau sudah selesai, {name} dan {other} minta buktinya dikirim lewat chat.",
    " Aku sudah oper ke {name}, kalau belum dibales coba kabari {other}.",
]
FAMILIES = [*NAME_POOLS, "two_names"]
COVERAGE_FEATURES = (
    "cases", "name_mentions", "fully_masked", "cases_with_visible_name",
    "any_outside_name_span", "outside_name_spans", "overextended_name_spans", "original_marked_name",
)


def deny_network(*_args, **_kwargs):
    raise RuntimeError("network access blocked for this benchmark")


def stable(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def digest(value: object) -> str:
    return hashlib.sha256(stable(value).encode()).hexdigest()


def sha_file(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def normalized(text: str) -> str:
    return " ".join(text.split())


Turn = tuple[str, str]


@dataclass(frozen=True)
class Dialogue:
    turns: tuple[Turn, ...]
    key: str
    task: str

    @property
    def customer_index(self) -> int:
        return max(i for i, (role, _) in enumerate(self.turns) if role == "user")


def from_dapurmu(path: Path) -> list[Dialogue]:
    unique = {}
    with path.open(encoding="utf-8-sig") as file:
        for row_index, line in enumerate(file):
            record = json.loads(line)
            turns = tuple(
                (s["role"], s["content"].strip())
                for s in record["messages"]
                if s.get("role") in DIALOGUE_ROLES and isinstance(s.get("content"), str) and s["content"].strip()
            )
            if {role for role, _ in turns} != DIALOGUE_ROLES:
                continue
            key = digest([normalized(t) for r, t in turns if r == "user"])
            unique.setdefault(key, Dialogue(turns, key, "dapurmu"))
    return list(unique.values())


def from_pasarbench(path: Path) -> list[Dialogue]:
    unique = {}
    parquet = pq.ParquetFile(path)
    for batch in parquet.iter_batches(columns=["language", "market", "task_id", "trace"], batch_size=400):
        for row in batch.to_pylist():
            if row["language"] != "id" or row["market"] != "ID":
                continue
            turns = []
            for line in row["trace"].splitlines():
                event = json.loads(line)
                if event["type"] == "event" and event.get("kind") == "user_turn":
                    role, content = "user", event.get("text")
                elif event["type"] == "step" and not event.get("tool_calls"):
                    role, content = "assistant", event.get("model_content")
                else:
                    continue
                if isinstance(content, str) and content.strip():
                    turns.append((role, content.strip()))
            if {role for role, _ in turns} != DIALOGUE_ROLES:
                continue
            key = digest([(r, normalized(t)) for r, t in turns])
            unique.setdefault(key, Dialogue(tuple(turns), key, row["task_id"]))
    return list(unique.values())


def sample(source: list[Dialogue], stratify: bool) -> list[Dialogue]:
    rank = lambda x: digest((SEED, x.key))
    if not stratify:
        return sorted(source, key=rank)[:LIMIT]
    tasks = defaultdict(list)
    for row in sorted(source, key=rank):
        tasks[row.task].append(row)
    picked = []
    for index in range(max(map(len, tasks.values()))):
        for task in sorted(tasks):
            if index < len(tasks[task]):
                picked.append(tasks[task][index])
                if len(picked) == LIMIT:
                    return sorted(picked, key=rank)
    return sorted(picked, key=rank)


def thread(turns: tuple[Turn, ...], role_labels: bool) -> str:
    labels = {"user": "Pelanggan: ", "assistant": "Agen: "}
    return "\n".join((labels[r] if role_labels else "") + t for r, t in turns)


def injection(i: int, base: str) -> tuple[str, list[tuple[int, int]], str]:
    family = FAMILIES[i % len(FAMILIES)]
    variant = i // len(FAMILIES)
    k = (variant // len(TEMPLATES)) + 3 * (variant % len(TEMPLATES))
    if family == "two_names":
        form = PAIRS[variant % len(PAIRS)]
        first = NAME_POOLS["full"][k % len(NAME_POOLS["full"])]
        second = NAME_POOLS["short_ambiguous"][(k + 2) % len(NAME_POOLS["short_ambiguous"])]
        names = {"name": first, "other": second}
    else:
        form = TEMPLATES[variant % len(TEMPLATES)]
        pool = NAME_POOLS[family]
        raw = pool[k % len(pool)]
        casing = (variant // 8 + variant) % 4
        name = raw.title() if casing == 1 else raw.upper() if casing == 2 else raw.lower()
        names = {"name": name}
    text = base
    offset = 0
    spans = []
    for marker in re.finditer(r"\{(name|other)\}", form):
        text += form[offset:marker.start()]
        start = len(text)
        value = names[marker[1]]
        text += value
        spans.append((start, len(text)))
        assert text[start:len(text)] == value
        offset = marker.end()
    text += form[offset:]
    return text, spans, family


@dataclass
class Score:
    counts: Counter = field(default_factory=Counter)
    timings: list[float] = field(default_factory=list)

    def report(self) -> dict:
        ordered = sorted(self.timings)
        def q(rate):
            return round(ordered[math.ceil(len(ordered) * rate) - 1], 3) if ordered else None
        return {**{k: self.counts[k] for k in COVERAGE_FEATURES},
                "latency_ms": {"p50": q(.5), "p95": q(.95), "max": q(1)}}


def check(text, spans, scanner, score, groups=()):
    now = perf_counter()
    matches = scanner.scan(text)
    elapsed = (perf_counter() - now) * 1000
    ranges = [(m.start, m.end) for m in matches]
    for match in matches:
        assert text[match.start:match.end] == match.value
    covered = [
        all(any(x <= index < y for x, y in ranges)
            for index in range(start, end) if text[index].isalnum())
        for start, end in spans
    ]
    outside = 0
    spill = 0
    for m in matches:
        if m.type != "NAME":
            continue
        overlap = any(m.start < b and a < m.end for a, b in spans)
        if not overlap:
            outside += 1
        elif any(text[i].isalnum() and not any(a <= i < b for a, b in spans) for i in range(m.start, m.end)):
            spill += 1
    for cell in (score, *groups):
        cell.counts.update(cases=1, name_mentions=len(spans), fully_masked=sum(covered),
                           cases_with_visible_name=int(not all(covered)),
                           any_outside_name_span=int(bool(outside)), outside_name_spans=outside,
                           overextended_name_spans=spill,
                           original_marked_name=int(not spans and bool(outside)))
        cell.timings.append(elapsed)
    return tuple(covered)


def run(label: str, source: list[Dialogue], ner, stratify=False) -> dict:
    dialogs = sample(source, stratify)
    assert len(dialogs) == LIMIT
    fresh = {name: Samaran(**({"ner": ner} if name == "with_ner" else {})) for name in ("rules", "with_ner")}
    scores = defaultdict(Score)
    families = defaultdict(Score)
    roles = defaultdict(Score)
    controls = defaultdict(Counter)
    started = perf_counter()
    for i, dialog in enumerate(dialogs):
        j = dialog.customer_index
        customer = dialog.turns[j][1]
        injected, spans, family = injection(i, customer)
        for mode, scanner in fresh.items():
            check(customer, [], scanner, scores["original_customer_turn", mode])
            check(injected, spans, scanner, scores["controlled_customer_turn", mode], (families[family, mode],))
        for labelled in (True, False):
            check(thread(dialog.turns, labelled), [], fresh["rules"], roles["labelled" if labelled else "plain"])
        if i < THREAD_LIMIT:
            changed = tuple((r, injected if k == j else t) for k, (r, t) in enumerate(dialog.turns))
            for mode, scanner in fresh.items():
                turn_result = check(injected, spans, scanner, scores["paired_customer_turn", mode])
                for labelled in (True, False):
                    key = "paired_thread_roles" if labelled else "paired_thread_plain"
                    body = thread(changed, labelled)
                    prefix = sum(len(t) + 1 + (len("Pelanggan: ") if r == "user" else len("Agen: ")) * labelled
                                 for r, t in changed[:j]) + (len("Pelanggan: ") if labelled else 0)
                    lifted = [(a + prefix, b + prefix) for a, b in spans]
                    assert all(body[a:b] == injected[x:y] for (a, b), (x, y) in zip(lifted, spans))
                    result = check(body, lifted, scanner, scores[key, mode])
                    controls[key, mode].update(turn_only=sum(a and not b for a, b in zip(turn_result, result)),
                                               thread_only=sum(b and not a for a, b in zip(turn_result, result)))
        if (i + 1) % 256 == 0:
            print(f"{label}: {i + 1}/{len(dialogs)}", file=sys.stderr, flush=True)
    report = {
        "eligible_after_dedup": len(source), "tested": len(dialogs),
        "source_tasks": len({d.task for d in dialogs}) if stratify else None,
        "selected_dialogue_hashes_sha256": digest([d.key for d in dialogs]),
        "duration_seconds": round(perf_counter() - started, 2),
        "results": {f"{group}/{mode}": s.report() for (group, mode), s in scores.items()},
        "controlled_families": {f"{family}/{mode}": s.report() for (family, mode), s in families.items()},
        "original_thread_rules": {role: s.report() for role, s in roles.items()},
        "paired_changes": {f"{group}/{mode}": dict(c) for (group, mode), c in controls.items()},
    }
    return report


def check_baseline(output: dict, baseline: dict) -> list[str]:
    for key in ('model', 'sample_per_dataset', 'paired_subset_per_dataset', 'dapurmu_sha256', 'pasarbench_sha256'):
        if output[key] != baseline.get(key):
            return [f'Cannot compare benchmark runs with different {key}']
    failures = []
    for source in ('dapurmu', 'pasarbench'):
        current, reference = output[source], baseline[source]
        if current['selected_dialogue_hashes_sha256'] != reference['selected_dialogue_hashes_sha256']:
            failures.append(f'{source}: selected dialogues changed')
            continue
        for group in ('results', 'controlled_families'):
            for name, before in reference[group].items():
                after = current[group][name]
                if not before['name_mentions']:
                    continue
                if any(after[key] != before[key] for key in ('cases', 'name_mentions')):
                    failures.append(f'{source} {name}: labelled sample size changed')
                    continue
                for key, regressed in (
                    ('fully_masked', after['fully_masked'] < before['fully_masked']),
                    ('cases_with_visible_name', after['cases_with_visible_name'] > before['cases_with_visible_name']),
                    ('overextended_name_spans', after['overextended_name_spans'] > before['overextended_name_spans']),
                ):
                    if regressed:
                        failures.append(f'{source} {name}: {key} {before[key]} -> {after[key]}')
    return failures


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("dapurmu", type=Path)
    parser.add_argument("pasarbench", type=Path)
    parser.add_argument("results", type=Path)
    parser.add_argument("--baseline", type=Path, help="Fail on a masking regression against this report")
    args = parser.parse_args()
    baseline = json.loads(args.baseline.read_bytes()) if args.baseline else None
    socket.socket.connect = deny_network
    socket.socket.connect_ex = deny_network
    socket.create_connection = deny_network
    socket.getaddrinfo = deny_network
    t = perf_counter()
    ner = NerNames()
    model_load = round((perf_counter() - t) * 1000, 1)
    for text in ("silakan cek ulang status pengiriman besok", "boleh kabarin relvindra malam ini"):
        ner(text)
    output = {
        "lokal": version('lokal-id'), "model": "lokal-ner-base-v1", "network_blocked": True,
        "model_load_ms": model_load,
        "sample_per_dataset": LIMIT, "paired_subset_per_dataset": THREAD_LIMIT,
        "dapurmu_sha256": sha_file(args.dapurmu), "pasarbench_sha256": sha_file(args.pasarbench),
    }
    output["dapurmu"] = run("Dapurmu", from_dapurmu(args.dapurmu), ner)
    output["pasarbench"] = run("PasarBench", from_pasarbench(args.pasarbench), ner, stratify=True)
    args.results.write_bytes((json.dumps(output, ensure_ascii=False, indent=2) + "\n").encode())
    print("Wrote aggregate results.", flush=True)
    if baseline is not None:
        failures = check_baseline(output, baseline)
        if failures:
            raise SystemExit('\n'.join(failures))
        print('No masking regression against baseline.', flush=True)


if __name__ == "__main__":
    main()
