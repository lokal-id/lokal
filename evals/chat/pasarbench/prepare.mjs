import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const input = process.argv[2];
const output = process.argv[3];
if (!input || !output) throw new Error('Usage: node prepare.mjs <PasarBench rows.json> <output.jsonl>');
const rows = JSON.parse(readFileSync(input, 'utf8'));
const desired = [0, 55, 100, 145, 200, 245, 300, 355, 410, 465, 520, 575, 630, 685, 740, 795];
assert.deepEqual(rows.map((item) => item.row_idx), desired);
const full = [
  'elvandra pasmira', 'lorvandi kemitra', 'rezalvi samundari', 'desmara lavindra',
  'arventa maharni', 'velmario nursava', 'melvani sastruna', 'lardiva senmora',
  'dravina susvanto', 'narelvi tirasmara', 'folvani darasmita', 'kesvandra almisa',
  'lirvanta desmori', 'delvindra hartama', 'sarmelia narvito', 'feyrani vamarta',
];
const punctuated = [
  'syevra-mani', 'navera d’lavin', 'd. lervano hamdira', 'yavéna rufandi',
  'salveri-lamura', 'mérlina danwanto', 'k. zervanto', 'verna d\'armali',
  'qamvira-nurani', 'ñarvila prasanti', 'T. Selvani', 'ervando d’antara',
  'devrila-angsari', 'fayréna karsita', 's. Mirvando', 'larvani d\'amelin',
];
const short = ['Ayu', 'Mega', 'Fajar', 'Sari', 'Dini', 'Bulan', 'Palu', 'Nuri',
  'Indah', 'Dewi', 'Melati', 'Intan', 'Sekar', 'Putri', 'Bagus', 'Agung'];

const cases = [];
function pack(item, group, turns, includeRole = true) {
  const spans = [];
  let text = '';
  for (const { role, message, suffix = [] } of turns) {
    if (text) text += '\n';
    text += includeRole ? role + ': ' + message : message;
    for (const part of suffix) {
      if (typeof part === 'string') text += part;
      else {
        const start = text.length;
        text += part.name;
        spans.push({ start, end: text.length, value: part.name });
      }
    }
  }
  cases.push({ id: group + '-' + item.row_idx, group, source: item.row_idx, task: item.row.task_id, text, spans });
}
for (const [i, item] of rows.entries()) {
  assert.equal(item.row.language, 'id');
  assert.equal(item.row.market, 'ID');
  const turns = [];
  for (const line of item.row.trace.trimEnd().split('\n')) {
    const e = JSON.parse(line);
    const pick = e.type === 'event' && e.kind === 'user_turn' ? ['Pelanggan', e.text]
      : e.type === 'step' && !e.tool_calls?.length ? ['Agen', e.model_content]
      : undefined;
    if (typeof pick?.[1] === 'string' && pick[1].trim()) turns.push({ role: pick[0], message: pick[1].trim() });
  }
  assert.ok(turns.some((turn) => turn.role === 'Agen') && turns.some((turn) => turn.role === 'Pelanggan'));
  pack(item, 'original-thread', turns);
  pack(item, 'original-thread-no-labels', turns, false);
  turns.forEach(({ message }, j) => cases.push({
    id: 'original-turn-' + item.row_idx + '-' + j,
    group: 'original-turn', source: item.row_idx, task: item.row.task_id, text: message, spans: [],
  }));
  const target = turns.map(({ role }) => role).lastIndexOf('Pelanggan');
  const variants = [
    ['injected-full', [' kalau butuh info lanjut bisa tanya ', { name: full[i] }, ' aja ya.']],
    ['injected-short', [' nanti ', { name: i % 2 ? short[i].toLowerCase() : short[i] }, ' yang bantu follow up, aku udah kabarin.']],
    ['injected-punctuated', [' aku udah oper ke ', { name: punctuated[i] }, ' sama ', { name: full[(i + 1) % full.length] }, ' buat dicek.']],
  ];
  for (const [group, suffix] of variants) {
    const modified = { ...turns[target], suffix };
    pack(item, group, turns.map((turn, j) => j === target ? modified : turn));
    pack(item, group + '-turn', [modified], false);
  }
}
for (const c of cases) for (const s of c.spans) assert.equal(c.text.slice(s.start, s.end), s.value);
const buffer = cases.map((item) => JSON.stringify(item)).join('\n') + '\n';
writeFileSync(output, buffer);
console.log(JSON.stringify({
  sourceRows: rows.length, sourceTurns: cases.filter((x) => x.group === 'original-turn').length,
  controlledThreads: cases.filter((x) => x.spans.length && !x.group.endsWith('-turn')).length,
  controlledNameMentions: cases.filter((x) => !x.group.endsWith('-turn')).reduce((n, x) => n + x.spans.length, 0),
  sourceRowsSha256: createHash('sha256').update(readFileSync(input)).digest('hex'),
  preparedInputsSha256: createHash('sha256').update(buffer).digest('hex'),
}));
