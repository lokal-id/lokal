// End-to-end test of the browser extension: loads packages/extension/dist-test into a real Chromium browser (Edge or
// Chrome, with a throwaway profile) and drives a local page that behaves like an AI chat: a contenteditable editor
// with its own paste handler (like ProseMirror), a textarea, a send button, and a copy button that uses
// navigator.clipboard. The data is made up.
//
//   node scripts/build-extension.mjs --test && node scripts/test-extension.mjs [--browser <path>] [--headed]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CANARY_FORMATS, CANARY_NEEDLES } from '../packages/core/test/canary.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'packages/extension/dist-test');
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const CANDIDATES = [
  process.argv.includes('--browser') && arg('--browser'),
  process.env.CHROME_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const BROWSER = CANDIDATES.find((p) => existsSync(p));
if (!BROWSER) throw new Error('No Chromium browser found; pass --browser <path>.');
if (!existsSync(path.join(EXT, 'manifest.json'))) throw new Error('Run node scripts/build-extension.mjs --test first.');

const NIK = '3201011508950001';
const PHONE = '0812-3456-7890';

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>chat</title>
<style>body{font:16px system-ui;margin:24px;width:720px}#editor,#plain{border:1px solid #999;min-height:40px;padding:8px;margin:8px 0;width:100%}</style></head><body>
<div id="reply"></div>
<div id="editor" contenteditable="true"></div>
<textarea id="plain"></textarea>
<button id="send" aria-label="Send message">Kirim</button>
<button id="copy" aria-label="Copy">Copy</button>
<input type="file" id="file" multiple>
<div id="drop" style="height:60px;border:1px dashed #999">drop</div>
<script>
window.uploads = [];
window.uploadError = null;
// Like a chat's attach button and drop zone: they read whatever files reach them.
const take = async (files, via) => {
  const uploads = window.uploads;
  try {
    for (const f of [...files]) uploads.push({ via, name: f.name, type: f.type, text: f.type.startsWith('image/') ? '(image)' : await f.text() });
  } catch (error) {
    window.uploadError = error.name;
  }
};
file.addEventListener('change', () => take(file.files, 'picker'));
drop.addEventListener('dragover', (e) => e.preventDefault());
drop.addEventListener('drop', (e) => { e.preventDefault(); take(e.dataTransfer.files, 'drop'); });
window.sent = [];
window.pastes = [];
// Like ProseMirror (ChatGPT): the editor keeps its own selection, read from the page when selectionchange fires, so
// later rather than at once, and handles paste itself at that selection with the event's clipboardData.
let model = { start: 0, end: 0 };
const offsetOf = (node, offset) => {
  const r = document.createRange();
  r.selectNodeContents(editor);
  r.setEnd(node, offset);
  return r.toString().length;
};
document.addEventListener('selectionchange', () => {
  const sel = getSelection();
  if (!sel.rangeCount || !editor.contains(sel.anchorNode)) return;
  const r = sel.getRangeAt(0);
  model = { start: offsetOf(r.startContainer, r.startOffset), end: offsetOf(r.endContainer, r.endOffset) };
});
editor.addEventListener('paste', (e) => {
  const text = e.clipboardData.getData('text/plain');
  window.pastes.push(text);
  e.preventDefault();
  const before = editor.textContent;
  editor.textContent = before.slice(0, model.start) + text + before.slice(model.end);
  const at = model.start + text.length;
  model = { start: at, end: at };
  if (editor.firstChild) getSelection().collapse(editor.firstChild, at);
});
const submit = (box) => { window.sent.push(box.value ?? box.innerText); };
plain.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(plain); } });
send.addEventListener('click', () => submit(document.activeElement === plain ? plain : editor));
copy.addEventListener('click', () => navigator.clipboard.writeText(reply.innerText));
</script></body></html>`;

// --- a minimal CDP client --------------------------------------------------------------------------------------

function cdp(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data);
    if (msg.method) for (const fn of listeners.get(msg.method) ?? []) fn(msg.params, msg.sessionId);
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    clearTimeout(p.timer);
    msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out opening the browser WebSocket')), 10_000);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Browser WebSocket connection failed')); }, { once: true });
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN) {
        reject(new Error(`Browser disconnected before ${method}`));
        return;
      }
      const requestId = ++id;
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error(`Timed out waiting for browser command ${method}`));
      }, 10_000);
      pending.set(requestId, { resolve, reject, timer });
      ws.send(JSON.stringify({ id: requestId, method, params, sessionId }));
    });
  const on = (method, fn) => listeners.set(method, [...(listeners.get(method) ?? []), fn]);
  return { ready, send, on, close: () => ws.close() };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, what, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(100);
  }
}

// --- run -------------------------------------------------------------------------------------------------------

const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(PAGE);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const pageUrl = `http://127.0.0.1:${server.address().port}/`;

const profile = mkdtempSync(path.join(tmpdir(), 'lokal-ext-'));
const port = 9300 + Math.floor(Math.random() * 500);
const browser = spawn(
  BROWSER,
  [
    ...(process.argv.includes('--headed') ? [] : ['--headless=new']),
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--disable-features=DisableLoadExtensionCommandLineSwitch',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=900,700',
    'about:blank',
  ],
  { stdio: 'ignore' },
);

let client;
let files;
let failed = false;
try {
  const version = await until(
    () => fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) }).then((r) => r.json()).catch(() => undefined),
    'the browser',
    20000,
  );
  client = cdp(version.webSocketDebuggerUrl);
  await client.ready;
  const { send } = client;

  const worker = await until(async () => {
    const { targetInfos } = await send('Target.getTargets');
    return targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith('chrome-extension://'));
  }, 'the extension service worker (is --load-extension allowed in this browser?)', 15000);
  console.log(`extension loaded: ${worker.url.split('/')[2]} in ${path.basename(BROWSER)}`);

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  await page('Page.enable');
  // The page's JavaScript worlds, the content script's among them.
  const contexts = [];
  client.on('Runtime.executionContextCreated', (params, sid) => {
    if (sid === sessionId) contexts.push(params.context);
  });
  await page('Runtime.enable');
  await send('Browser.grantPermissions', { origin: pageUrl.slice(0, -1), permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  await page('Page.navigate', { url: pageUrl });
  await sleep(800);

  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const key = async (keyName, code = keyName, extra = {}) => {
    await page('Input.dispatchKeyEvent', { type: 'keyDown', key: keyName, code, windowsVirtualKeyCode: keyName === 'Enter' ? 13 : 0, ...extra });
    await page('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: keyName === 'Enter' ? 13 : 0 });
  };
  // A real click, as the user makes it: the browser marks it trusted, unlike element.click() from the page.
  const clickOn = async (selector) => {
    const box = await evaluate(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    await page('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await page('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
  };
  const pasteInto = (selector, text) =>
    evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus();
      const dt = new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(text)});
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
  const check = async (name, fn) => {
    try {
      await fn();
      console.log(`  ok  ${name}`);
    } catch (e) {
      failed = true;
      console.log(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`);
    }
  };

  await check('a paste with personal data reaches the editor masked, through its own paste handler', async () => {
    await pasteInto('#editor', `Nama: Budi Santoso, NIK ${NIK}, HP ${PHONE}`);
    const text = await until(() => evaluate('editor.innerText.includes("[NIK_") && editor.innerText'), 'masked text');
    assert.equal(text, 'Nama: [NAME_1], NIK [NIK_1], HP [PHONE_1]');
    const pastes = await evaluate('window.pastes');
    assert.deepEqual(pastes, ['Nama: [NAME_1], NIK [NIK_1], HP [PHONE_1]'], 'the site saw only the masked paste');
  });

  await check('a paste without personal data is left alone', async () => {
    await evaluate('editor.textContent = ""; window.pastes = []');
    await pasteInto('#editor', 'tolong rapikan kode ini');
    assert.deepEqual(await evaluate('window.pastes'), ['tolong rapikan kode ini']);
  });

  await check('typed data is masked before Enter sends it, and the second Enter sends', async () => {
    await evaluate('plain.focus(); plain.value = ""');
    await page('Input.insertText', { text: `cek NIK ${NIK} ya` });
    await key('Enter');
    await until(() => evaluate('plain.value.includes("[NIK_1]")'), 'masked textarea');
    assert.deepEqual(await evaluate('window.sent'), [], 'nothing was sent with the real NIK');
    assert.equal(await evaluate('plain.value'), 'cek NIK [NIK_1] ya', 'the same NIK keeps its placeholder');
    await key('Enter');
    assert.deepEqual(await evaluate('window.sent'), ['cek NIK [NIK_1] ya']);
  });

  await check('typed data in an editor that reads its selection later (ChatGPT) is replaced, not added to', async () => {
    await evaluate('editor.textContent = ""; editor.focus(); window.pastes = []');
    await page('Input.insertText', { text: `${NIK} kalo ini?` });
    await key('Enter');
    await until(() => evaluate('editor.innerText.includes("[NIK_")'), 'masked editor');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.match(await evaluate('editor.innerText'), /^\[NIK_\d+\] kalo ini\?$/, 'the real NIK is gone and the text is there once');
  });

  await check('a send button is held the same way', async () => {
    await evaluate('window.sent = []; plain.focus(); plain.value = ""');
    await page('Input.insertText', { text: 'rekening 1234567890 a.n. Siti Aminah' });
    await evaluate('send.click()');
    await until(() => evaluate('!plain.value.includes("1234567890") && plain.value'), 'masked textarea');
    assert.deepEqual(await evaluate('window.sent'), []);
  });

  await check('real values never appear in the page; placeholders are highlighted', async () => {
    await evaluate(`reply.textContent = 'Baik, data [NAME_1] dengan NIK [NIK_1] sudah dicek. Hubungi [PHONE_1].'`);
    await until(() => evaluate('(CSS.highlights.get("lokal-pii")?.size ?? 0) >= 3'), 'highlights');
    const html = await evaluate('document.documentElement.outerHTML + document.body.innerText');
    for (const secret of [NIK, PHONE, 'Budi Santoso']) assert.ok(!html.includes(secret), `${secret} is not in the page`);
  });

  await check('hovering a placeholder shows its value (screenshot)', async () => {
    const box = await evaluate(`(() => { const r = new Range(); const t = reply.firstChild; const i = t.data.indexOf('[NIK_1]');
      r.setStart(t, i); r.setEnd(t, i + 7); const b = r.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
    await sleep(300);
    const { data } = await page('Page.captureScreenshot', { format: 'png' });
    const out = path.join(tmpdir(), 'lokal-extension-hover.png');
    writeFileSync(out, Buffer.from(data, 'base64'));
    console.log(`       screenshot: ${out}`);
  });

  await check('Ctrl+C copies the real values', async () => {
    await evaluate('getSelection().selectAllChildren(reply)');
    await page('Input.dispatchKeyEvent', { type: 'keyDown', key: 'c', code: 'KeyC', modifiers: 2, commands: ['copy'] });
    await page('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC', modifiers: 2 });
    const text = await until(async () => {
      const t = await evaluate('navigator.clipboard.readText()');
      return t.includes(NIK) && t;
    }, 'clipboard with the real NIK');
    assert.equal(text, `Baik, data Budi Santoso dengan NIK ${NIK} sudah dicek. Hubungi ${PHONE}.`);
  });

  await check("the site's copy button (navigator.clipboard.writeText) gets the real values too", async () => {
    await evaluate('navigator.clipboard.writeText("kosong")');
    await clickOn('#copy');
    const text = await until(async () => {
      const t = await evaluate('navigator.clipboard.readText()');
      return t.includes(NIK) && t;
    }, 'clipboard rewritten with the real NIK');
    assert.ok(text.includes('Budi Santoso'));
  });

  await check('a copy event the page makes up gets no real values', async () => {
    const got = await evaluate(`(() => { getSelection().selectAllChildren(reply); const dt = new DataTransfer();
      document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
      return dt.getData('text/plain'); })()`);
    assert.ok(!got.includes(NIK) && !got.includes(PHONE), `the page read back ${got}`);
  });

  await check("the page's own clipboard report, without a click, is not acted on", async () => {
    await evaluate('navigator.clipboard.writeText("kosong")');
    await sleep(5500);
    await evaluate(`window.dispatchEvent(new CustomEvent('lokal:clipboard', { detail: JSON.stringify({ text: reply.innerText }) }))`);
    await sleep(800);
    assert.equal(await evaluate('navigator.clipboard.readText()'), 'kosong');
  });

  // Attachments, from files on disk the way a user picks them.
  files = mkdtempSync(path.join(tmpdir(), 'lokal-ext-files-'));
  const onDisk = (name, content) => {
    const p = path.join(files, name);
    writeFileSync(p, content);
    return p;
  };
  const csv = onDisk('ekspor.csv', `nama,nik,hp\nBudi Santoso,${NIK},${PHONE}\n`);
  const clean = onDisk('catatan.txt', 'rapat jam 10, bahas roadmap\n');
  const png = onDisk('foto.png', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
  const xlsx = path.join(files, 'pelanggan.xlsx');
  copyFileSync(path.join(ROOT, 'packages/mcp/test/fixtures/pelanggan.xlsx'), xlsx);
  const pdf = path.join(files, 'surat-keterangan.pdf');
  copyFileSync(path.join(ROOT, 'packages/mcp/test/fixtures/surat-keterangan.pdf'), pdf);
  const fileInput = async () => (await page('Runtime.evaluate', { expression: 'document.querySelector("#file")' })).result.objectId;
  const uploads = async (n) => {
    let received = [];
    try {
      return await until(async () => {
        const { files, error } = await evaluate('({ files: window.uploads, error: window.uploadError })');
        received = files.map((file) => file.name);
        if (error) throw new Error(`reading the received files failed (${error})`);
        return files.length >= n && files;
      }, `${n} uploads`);
    } catch (error) {
      throw new Error(`${error.message}; received: ${received.join(', ') || 'none'}`);
    }
  };

  await check('files picked with the file input reach the site masked; other files unchanged', async () => {
    await evaluate('window.uploads = []');
    await page('DOM.setFileInputFiles', { objectId: await fileInput(), files: [csv, xlsx, png, clean] });
    const got = await uploads(5);
    assert.deepEqual(got.map((u) => u.name), ['ekspor.csv', 'pelanggan - Pelanggan.csv', 'pelanggan - Medis.csv', 'foto.png', 'catatan.txt']);
    assert.equal(got[0].text, 'nama,nik,hp\n[NAME_1],[NIK_1],[PHONE_1]\n', 'the same NIK keeps its placeholder');
    const all = JSON.stringify(got);
    for (const secret of [NIK, 'Budi Santoso', 'Siti Aminah', '3276015508030002']) assert.ok(!all.includes(secret), `${secret} was not uploaded`);
    assert.equal(got[3].type, 'image/png');
    assert.equal(got[4].text, 'rapat jam 10, bahas roadmap\n', 'a file without personal data is left alone');
  });

  await check('a dropped PDF reaches the drop zone as masked text', async () => {
    await evaluate('window.uploads = []');
    const at = await evaluate('(() => { const b = drop.getBoundingClientRect(); return { x: b.left + 20, y: b.top + 20 }; })()');
    const data = { items: [], files: [pdf], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await page('Input.dispatchDragEvent', { type, ...at, data });
    const [got] = await uploads(1);
    assert.equal(got.via, 'drop');
    assert.equal(got.name, 'surat-keterangan.txt');
    assert.match(got.text, /^--- Halaman 1 ---\n/);
    assert.match(got.text, /\[(?:NAME|NIK)_\d+\]/);
  });

  // Files Lokal cannot check are asked about with the browser's own dialog; the answer is set per check.
  const dialogs = [];
  let answer = false;
  client.on('Page.javascriptDialogOpening', (params, sid) => {
    dialogs.push(params.message);
    send('Page.handleJavaScriptDialog', { accept: answer }, sid);
  });
  const idPhoto = onDisk('ktp-budi.png', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
  const broken = onDisk('rusak.pdf', '%PDF-1.7\n');

  await check('files Lokal cannot check are left out unless the user says yes', async () => {
    await evaluate('window.uploads = []');
    dialogs.length = 0;
    answer = false;
    await page('DOM.setFileInputFiles', { objectId: await fileInput(), files: [idPhoto, broken, clean] });
    const got = await uploads(1);
    await sleep(500);
    assert.deepEqual((await evaluate('window.uploads')).map((u) => u.name), ['catatan.txt'], 'only the checked file went out');
    assert.equal(got[0].via, 'picker');
    assert.equal(dialogs.length, 1, 'one question for both files');
    assert.match(dialogs[0], /ktp-budi\.png/);
    assert.match(dialogs[0], /rusak\.pdf/);
  });

  await check('a photo of a document goes out when the user says yes', async () => {
    await evaluate('window.uploads = []');
    dialogs.length = 0;
    answer = true;
    const at = await evaluate('(() => { const b = drop.getBoundingClientRect(); return { x: b.left + 20, y: b.top + 20 }; })()');
    const data = { items: [], files: [idPhoto], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await page('Input.dispatchDragEvent', { type, ...at, data });
    const [got] = await uploads(1);
    assert.equal(got.name, 'ktp-budi.png');
    assert.equal(dialogs.length, 1);
  });

  await check('a photo with an ordinary name is not asked about', async () => {
    await evaluate('window.uploads = []');
    dialogs.length = 0;
    await page('DOM.setFileInputFiles', { objectId: await fileInput(), files: [png] });
    await uploads(1);
    assert.equal(dialogs.length, 0);
  });

  await check('the canary person, pasted as a form, JSON, a log line, and CSV, never reaches the site', async () => {
    for (const [format, doc] of Object.entries(CANARY_FORMATS)) {
      await evaluate('editor.textContent = ""; window.pastes = []');
      await pasteInto('#editor', `tolong cek:
${doc}`);
      await until(() => evaluate('window.pastes.length > 0'), `the ${format} paste`);
      const seen = JSON.stringify(await evaluate('[window.pastes, editor.innerText]'));
      const leaked = CANARY_NEEDLES.filter((n) => seen.includes(n));
      assert.deepEqual(leaked, [], `${format} leaked ${leaked.join(', ')}`);
    }
  });

  await check('the same value gets the same placeholder in another tab', async () => {
    const second = await send('Target.createTarget', { url: pageUrl });
    const s2 = (await send('Target.attachToTarget', { targetId: second.targetId, flatten: true })).sessionId;
    await sleep(800);
    await send('Runtime.evaluate', {
      expression: `(() => { editor.focus(); const dt = new DataTransfer(); dt.setData('text/plain', 'NIK ${NIK} dan HP 0813-9876-5432');
        editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`,
    }, s2);
    const text = await until(async () => {
      const { result } = await send('Runtime.evaluate', { expression: 'editor.innerText', returnByValue: true }, s2);
      return result.value.includes('[NIK_') && result.value;
    }, 'masked text in the second tab');
    // The attachments above added more phone numbers to the vault; the NIK is the same one.
    assert.match(text, /^NIK \[NIK_1\] dan HP \[PHONE_\d+\]$/);
    assert.notEqual(text, 'NIK [NIK_1] dan HP [PHONE_1]', 'a new number gets a new placeholder');
  });

  await check("another site has its own vault: it never gets this site's values", async () => {
    const other = await send('Target.createTarget', { url: pageUrl.replace('127.0.0.1', 'localhost') });
    const s3 = (await send('Target.attachToTarget', { targetId: other.targetId, flatten: true })).sessionId;
    await sleep(800);
    await send('Runtime.evaluate', {
      expression: `(() => { editor.focus(); const dt = new DataTransfer(); dt.setData('text/plain', 'HP 0899-1111-2222');
        editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`,
    }, s3);
    const text = await until(async () => {
      const { result } = await send('Runtime.evaluate', { expression: 'editor.innerText', returnByValue: true }, s3);
      return result.value.includes('[PHONE_') && result.value;
    }, 'masked text on the other site');
    // Its vault starts empty: on 127.0.0.1 this number would have come after several others.
    assert.equal(text, 'HP [PHONE_1]');
    await send('Target.closeTarget', { targetId: other.targetId });
  });

  // Last, since it breaks the content script. When the extension is updated or reloaded while a page stays open, the
  // old script's sendMessage throws "Extension context invalidated." Reloading here does not cut the script off in
  // every browser build, so the check makes sendMessage throw the same way in the script's own world.
  await check('after the extension is updated under an open page, personal data is still held, without an error', async () => {
    const errors = [];
    client.on('Runtime.exceptionThrown', (params, sid) => {
      if (sid === sessionId) errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    });
    // By name: the browser may run extensions of its own, so the first service worker is not always Lokal's.
    const world = contexts.find((c) => c.auxData?.type === 'isolated' && c.name.startsWith('Lokal'));
    assert.ok(world, `the content script's world in ${JSON.stringify(contexts.map((c) => [c.id, c.origin, c.name, c.auxData?.type]))}`);
    await page('Runtime.evaluate', {
      contextId: world.id,
      expression: `chrome.runtime.sendMessage = () => { throw new Error('Extension context invalidated.'); }`,
    });
    await evaluate('editor.textContent = ""; window.pastes = []');
    await pasteInto('#editor', `NIK ${NIK}`);
    await sleep(500);
    assert.deepEqual(await evaluate('window.pastes'), [], 'the paste was held back');
    assert.ok(!(await evaluate('editor.innerText')).includes(NIK), 'the real NIK is not in the editor');
    assert.deepEqual(errors, [], 'no uncaught error');
  });
} finally {
  client?.close();
  browser.kill();
  if (files) rmSync(files, { recursive: true, force: true });
  server.close();
  server.closeAllConnections();
  await sleep(500);
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {
    // The browser may still hold files on Windows; the folder is in the temp directory.
  }
}
if (failed) process.exitCode = 1;
else console.log('extension ok');
