// Set PT_TEST_DEPS to a directory containing node_modules/playwright.
// Add PT_CREATOR_COMMONMARK=1 to include the live public editor smoke test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(path.join(process.env.PT_TEST_DEPS, 'node_modules/playwright'));

const root = path.resolve(__dirname, '..');
const chooserTitle = 'Creator QA capture source';
const selectForChooser = page => page.evaluate(title => { document.title = title; }, chooserTitle);
const firstField = '#chapter-draft';
const secondField = '#review-copy';
const recordingText = 'Keep 👩🏽‍💻 in sync, then GO!';
const draft = 'Before OLD after';
const fixture = field => `<!doctype html><meta charset="utf-8"><title>Writing desk</title>
<style>body{background:#23744a} textarea{display:block;width:28em;height:5em}</style>
<label>Other notes<textarea id="other">Leave me alone</textarea></label>
<label>Chapter<textarea id="${field.slice(1)}">Before OLD after</textarea></label>
<script>
window.edits = [];
// Simulate a web app that selects an existing word when its editor is clicked.
const editor = document.querySelector('${field}');
editor.addEventListener('mouseup', () => editor.setSelectionRange(7, 10));
editor.addEventListener('input', () => {
  document.body.style.backgroundColor = editor.value.endsWith('GO!') ? '#2222de'
    : editor.value.includes('in sync') ? '#d82626' : '#23744a';
});
for (const type of ['beforeinput', 'input', 'paste']) {
  document.addEventListener(type, event => {
    edits.push({ type, data: event.data, inputType: event.inputType, id: event.target.id,
      value: event.target.value, time: performance.timeOrigin + performance.now() });
  });
}
</script>`;

function createSite(field) {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(fixture(field));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function actionPopup(page, cdp, id) {
  await page.bringToFront();
  const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
  const tab = targetInfos.find(info => info.url === page.url());
  await cdp.send('Extensions.triggerAction', { id, targetId: tab.targetId });
  // Toolbar popups are separate CDP page targets outside Playwright’s tab list.
  const popupURL = `chrome-extension://${id}/popup.html`;
  let popup;
  for (let count = 0; !popup && count < 40; count++) {
    const targets = await cdp.send('Target.getTargets');
    popup = targets.targetInfos.find(info => info.url === popupURL && info.type === 'page');
    if (!popup) await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(popup, 'Chrome opened the extension action popup');
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: popup.targetId });
  let sequence = 0;
  async function popupCommand(method, params) {
    const commandId = ++sequence;
    const reply = new Promise(resolve => {
      function receive(event) {
        const message = JSON.parse(event.message);
        if (event.sessionId !== sessionId || message.id !== commandId) return;
        cdp.off('Target.receivedMessageFromTarget', receive);
        resolve(message);
      }
      cdp.on('Target.receivedMessageFromTarget', receive);
    });
    await cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: commandId, method, params }) });
    const message = await reply;
    assert.ok(!message.error, JSON.stringify(message.error));
    return message.result;
  }
  async function click(selector) {
    const button = await popupCommand('Runtime.evaluate', {
      expression: `new Promise(resolve => {
        function ready() {
          const el = document.querySelector(${JSON.stringify(selector)});
          el?.scrollIntoView();
          const r = el?.getBoundingClientRect();
          resolve(r && { x: r.x + r.width / 2, y: r.y + r.height / 2 });
        }
        if (document.readyState === 'complete') ready();
        else addEventListener('load', ready, { once: true });
      })`, awaitPromise: true, returnByValue: true
    });
    assert.ok(button.result.value, `Action popup must offer ${selector} on an arbitrary HTTP page`);
    const point = button.result.value;
    await popupCommand('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 });
    // Opening Creator closes the action popup, which may race the mouse-up reply.
    await cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({
      id: ++sequence, method: 'Input.dispatchMouseEvent',
      params: { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 }
    }) });
  }
  return { click, insertText: text => popupCommand('Input.insertText', { text }) };
}

async function openCreator(context, page, cdp, id) {
  const popup = await actionPopup(page, cdp, id);
  const panelPromise = context.waitForEvent('page', { timeout: 8000 });
  await popup.click('#openCreator');
  const panel = await panelPromise;
  await panel.waitForURL(`chrome-extension://${id}/creator/panel.html#*`);
  return panel;
}

function makeNarration() {
  const rate = 24000;
  const samples = rate * 2.5;
  const wav = Buffer.alloc(44 + 2 * samples);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(2 * rate, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(2 * samples, 40);
  // A known 440 Hz tone after 100 ms of silence lets playback identify our upload.
  for (let i = rate / 10; i < samples; i++) {
    wav.writeInt16LE(Math.round(8500 * Math.sin(2 * Math.PI * 440 * i / rate)), 44 + 2 * i);
  }
  return { name: 'narration.wav', mimeType: 'audio/wav', buffer: wav };
}

async function pick(panel, page, field) {
  await panel.bringToFront();
  await panel.locator('#pick').click();
  await page.getByRole('status').filter({ hasText: /click a text field/i }).waitFor();
  await page.locator(field).click();
  await panel.locator('#target').filter({ hasText: 'Chapter' }).waitFor();
  assert.deepEqual(await page.locator(field).evaluate(el => [el.selectionStart, el.selectionEnd]), [7, 10]);
}

async function configure(panel, text, keyword, cue, end) {
  for (const [id, value] of Object.entries({ text, keyword, cue, end })) {
    await panel.locator('#' + id).fill(String(value));
  }
}

async function controlsBlocked(panel) {
  for (const id of ['preview', 'record']) {
    assert.equal(await panel.locator('#' + id).isDisabled(), true,
      `${id} must be disabled for invalid input`);
  }
}

async function report(panel, keywordMs, endMs) {
  await panel.locator('#result:not([hidden]), #status[data-error="true"]').first().waitFor({ timeout: 9000 });
  assert.equal(await panel.locator('#result').isVisible(), true, await panel.locator('#status').innerText());
  const observed = await panel.locator('#result').evaluate(el => ({
    cue: Number(el.dataset.keywordMs), end: Number(el.dataset.endMs)
  }));
  assert.ok(Math.abs(observed.cue - keywordMs) < 200, `Keyword at ${observed.cue} ms, wanted ${keywordMs}`);
  assert.ok(Math.abs(observed.end - endMs) < 200, `Last character at ${observed.end} ms, wanted ${endMs}`);
  return observed;
}

async function assertTyped(page, field, text, keyword, expectedGap) {
  const events = await page.evaluate(() => window.edits);
  assert.equal(await page.locator(field).inputValue(), draft + text);
  assert.equal(await page.locator('#other').inputValue(), 'Leave me alone');
  assert.ok(events.every(event => event.id === field.slice(1) && event.type !== 'paste'));
  const inserts = events.filter(event => event.type === 'input' && event.inputType === 'insertText');
  const graphemes = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map(part => part.segment);
  assert.deepEqual(inserts.map(event => event.data), graphemes, 'One insertion for each whole grapheme');
  let expected = draft;
  for (const [i, character] of graphemes.entries()) {
    expected += character;
    assert.equal(inserts[i].value, expected);
  }
  const cue = inserts.find(event => event.value.endsWith(keyword));
  const gap = inserts.at(-1).time - cue.time;
  assert.ok(Math.abs(gap - expectedGap) < 180, `Page observed ${gap} ms between keyword and end`);
}

async function inspectMovie(page, bytes) {
  return page.evaluate(async encoded => {
    const data = Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0));
    const ac = new AudioContext();
    const buffer = await ac.decodeAudioData(data.buffer.slice(0));
    await ac.close();
    const signal = buffer.getChannelData(0);
    const audioStart = signal.findIndex(v => Math.abs(v) > 0.04) / buffer.sampleRate;
    const start = Math.round((audioStart + 0.2) * buffer.sampleRate);
    let crossings = 0, power = 0;
    for (let i = start; i < start + buffer.sampleRate; i++) {
      if (signal[i] > 0 && signal[i - 1] <= 0) crossings++;
      power += signal[i] ** 2;
    }

    const video = document.createElement('video');
    video.muted = true;
    document.body.append(video);
    video.src = URL.createObjectURL(new Blob([data], { type: 'video/webm' }));
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const seen = {};
    const ended = new Promise((resolve, reject) => {
      video.addEventListener('ended', resolve, { once: true });
      video.addEventListener('error', () => reject(Error(video.error?.message)), { once: true });
    });
    function sample(_, frame) {
      ctx.drawImage(video, video.videoWidth * 0.85, video.videoHeight * 0.85, 1, 1, 0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      if (g > r * 1.4 && g > b * 1.3) seen.original ??= frame.mediaTime;
      if (r > 130 && r > g * 2 && r > b * 2) seen.keyword ??= frame.mediaTime;
      if (b > 130 && b > r * 2 && b > g * 2) seen.end ??= frame.mediaTime;
      if (!video.ended) video.requestVideoFrameCallback(sample);
    }
    video.requestVideoFrameCallback(sample);
    await video.play();
    await Promise.race([ended, new Promise((_, reject) => setTimeout(() => reject(Error('WebM playback stalled')), 8000))]);
    const duration = video.currentTime;
    const size = [video.videoWidth, video.videoHeight];
    URL.revokeObjectURL(video.src); video.remove();
    return { ...seen, duration, size, audioStart, crossings, rms: Math.sqrt(power / buffer.sampleRate) };
  }, bytes.toString('base64'));
}

async function checkCommonMark(context, cdp, id, viewerURL) {
  const page = await context.newPage();
  await page.goto('https://spec.commonmark.org/dingus/');
  await selectForChooser(page);
  const editor = page.locator('textarea:visible').first();
  const original = await editor.inputValue();
  assert.ok(original.length, 'Public editor starts with example text');
  const fieldId = await editor.getAttribute('id');
  const panel = await openCreator(context, page, cdp, id);
  await panel.locator('#pick').click();
  await page.getByRole('status').filter({ hasText: /click a text field/i }).waitFor();
  await editor.click();
  await panel.locator('#audio').setInputFiles(makeNarration());
  await panel.waitForFunction(() => document.querySelector('#listen').duration > 2);
  await configure(panel, ' First trial… done', 'trial', 0.7, 1.6);
  await panel.locator('#preview').click();
  const preview = await report(panel, 700, 1600);
  assert.equal(await editor.inputValue(), original + ' First trial… done');

  const text = ' A fresh 🌱 phrase for the recording.';
  await configure(panel, text, 'fresh 🌱', 0.95, 2.0);
  await panel.locator('#record').click();
  const recording = await report(panel, 950, 2000);
  assert.equal(await editor.inputValue(), original + text);
  const [download] = await Promise.all([panel.waitForEvent('download'), panel.locator('#download').click()]);
  const viewer = await context.newPage();
  await viewer.goto(viewerURL);
  const movie = await inspectMovie(viewer, fs.readFileSync(await download.path()));
  assert.ok(movie.size.every(n => n > 0) && movie.duration > 2.3);
  assert.ok(movie.rms > 0.04 && Math.abs(movie.crossings - 440) < 8);
  console.log('PASS public CommonMark preview and recording', { fieldId, originalLength: original.length, preview, recording, movie });
}

async function main() {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'paste-typer-creator-'));
  let site, secondSite, context;
  try {
    site = await createSite(firstField);
    secondSite = await createSite(secondField);
    context = await chromium.launchPersistentContext(path.join(scratch, 'profile'), {
      channel: process.env.PT_CHROME_CHANNEL || 'chrome', headless: true, viewport: null,
      ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging', '--window-size=1360,880',
        '--auto-select-tab-capture-source-by-title=' + chooserTitle]
    });
    const cdp = await context.browser().newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: root });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${site.address().port}/draft`);
    const panel = await openCreator(context, page, cdp, id);
    panel.setDefaultTimeout(5000);
    await pick(panel, page, firstField);
    const previewText = 'An é🌿 lands.';
    await configure(panel, previewText, 'é🌿', 0.64, 1.44);
    await controlsBlocked(panel);
    await panel.locator('#audio').setInputFiles({ name: 'broken.wav', mimeType: 'audio/wav', buffer: Buffer.from('bad header') });
    await panel.locator('#status[data-error="true"]').waitFor();
    await controlsBlocked(panel);
    await panel.locator('#audio').setInputFiles(makeNarration());
    await panel.waitForFunction(() => document.querySelector('#listen').duration > 2);
    await configure(panel, previewText, 'é🌿', 0.64, 0.3);
    await controlsBlocked(panel);
    await panel.locator('#end').fill('3');
    await controlsBlocked(panel);
    await panel.locator('#end').fill('1.44');
    await panel.locator('#preview').click();
    const preview = await report(panel, 640, 1440);
    await assertTyped(page, firstField, previewText, 'é🌿', 800);
    console.log('PASS invalid audio and timing, selection, grapheme-by-grapheme preview', preview);

    await configure(panel, recordingText, 'sync', 0.82, 1.68);
    await page.evaluate(() => { window.edits.length = 0; });
    // Chrome selects the named source in its native chooser. Initially it is a
    // different tab showing the same page layout from a different origin.
    const decoy = await context.newPage();
    await decoy.goto(`http://127.0.0.1:${secondSite.address().port}/decoy`);
    await decoy.addStyleTag({ content: `
      @keyframes moving { to { transform: translateX(24px); } }
      body::before { content: ''; position: fixed; bottom: 0; left: 0; width: 8px;
        height: 8px; background: white; animation: moving .5s linear infinite alternate; }
    ` });
    await selectForChooser(decoy);
    await panel.bringToFront();
    await panel.locator('#record').click();
    await panel.locator('#status[data-error="true"]').waitFor({ timeout: 12000 });
    assert.match(await panel.locator('#status').innerText(), /shared tab did not (match|produce a video frame)/i);
    assert.equal(await page.locator(firstField).inputValue(), draft + previewText);
    assert.equal(await panel.locator('#text').inputValue(), recordingText);
    assert.equal(await decoy.locator(secondField).inputValue(), draft);
    assert.deepEqual(await page.evaluate(() => window.edits), []);
    assert.equal(await panel.locator('#download[href]').count(), 0);
    console.log('PASS wrong-tab selection preserves both pages and script', await panel.locator('#status').innerText());

    await decoy.evaluate(() => { document.title = 'Alternate editor'; });
    await selectForChooser(page);
    await panel.locator('#record').click();
    const recording = await report(panel, 820, 1680);
    await assertTyped(page, firstField, recordingText, 'sync', 860);
    const [download] = await Promise.all([panel.waitForEvent('download'), panel.locator('#download').click()]);
    assert.match(download.suggestedFilename(), /\.webm$/i);
    const bytes = fs.readFileSync(await download.path());
    assert.equal(bytes.readUInt32BE(0), 0x1a45dfa3, 'Downloaded file has a WebM/EBML header');
    const viewer = await context.newPage();
    await viewer.goto(`http://127.0.0.1:${secondSite.address().port}/playback`);
    const movie = await inspectMovie(viewer, bytes);
    assert.ok(movie.duration > 2.3, 'Recorded narration includes the tail after typing stops');
    assert.ok(movie.rms > 0.04 && Math.abs(movie.crossings - 440) < 8, `Uploaded 440 Hz audio is audible: ${JSON.stringify(movie)}`);
    const zero = movie.audioStart - 0.1;
    assert.ok(Number.isFinite(movie.original), 'Recording shows the original page');
    for (const [event, time] of [['keyword', 0.82], ['end', 1.68]]) {
      assert.ok(Math.abs(movie[event] - zero - time) < 0.25, `Recorded ${event} frame relative to narration: ${JSON.stringify(movie)}`);
    }
    console.log('PASS retake replaces its own text and downloads synchronized tab video and narration', recording, movie);
    await viewer.close();

    // If another picker opens on this retake, Chrome chooses the decoy and
    // the retake cannot succeed. A new download proves the live share was reused.
    const firstURL = await panel.locator('#download').getAttribute('href');
    await page.evaluate(() => { document.title = 'Already shared'; window.edits.length = 0; });
    await selectForChooser(decoy);
    await configure(panel, 'Reuse this share.', 'this', 0.7, 1.4);
    await panel.locator('#record').click();
    await report(panel, 700, 1400);
    await assertTyped(page, firstField, 'Reuse this share.', 'this', 700);
    assert.notEqual(await panel.locator('#download').getAttribute('href'), firstURL);
    const retakeURL = await panel.locator('#download').getAttribute('href');
    await panel.locator('#share-stop').click();
    await panel.locator('#share-stop').waitFor({ state: 'hidden' });
    await panel.locator('#record').click();
    await panel.locator('#status[data-error="true"]').waitFor({ timeout: 12000 });
    assert.match(await panel.locator('#status').innerText(), /shared tab did not (match|produce a video frame)/i);
    assert.equal(await page.locator(firstField).inputValue(), draft + 'Reuse this share.');
    assert.equal(await panel.locator('#download').getAttribute('href'), retakeURL);
    await decoy.close();
    console.log('PASS one-click retake reuses the original tab share; Stop sharing releases it');

    await configure(panel, 'Cancel this partially typed sentence', 'this', 0.8, 1.8);
    await panel.locator('#preview').click();
    await page.waitForFunction(() => document.querySelector('#chapter-draft').value.endsWith('C'));
    await panel.locator('#stop').click();
    const partial = await page.locator(firstField).inputValue();
    assert.ok(partial.startsWith(draft + 'C') && !partial.endsWith('sentence'));
    await page.waitForTimeout(550);
    assert.equal(await page.locator(firstField).inputValue(), partial);
    assert.equal(await panel.locator('#download[href]').isVisible(), true);
    console.log('PASS Stop preserves partial take and previous recording');
    await page.evaluate(() => { window.edits.length = 0; });
    await panel.locator('#preview').click();
    await page.waitForFunction(() => window.edits.some(e => e.type === 'input' && e.data === 'C'));
    await page.locator(firstField).fill('A person edited this');
    await panel.locator('#stop').waitFor({ state: 'hidden' });
    await page.waitForTimeout(300);
    assert.equal(await page.locator(firstField).inputValue(), 'A person edited this');
    assert.equal(await page.locator('#other').inputValue(), 'Leave me alone');
    console.log('PASS intervening input cancels the take and survives');
    // Reload during a new take, while the original field and port still exist.
    await pick(panel, page, firstField);
    await page.evaluate(() => { window.edits.length = 0; });
    await panel.locator('#preview').click();
    await page.waitForFunction(() => window.edits.some(e => e.type === 'input' && e.data === 'C'));
    await page.reload();
    await panel.locator('#stop').waitFor({ state: 'hidden' });
    await controlsBlocked(panel);
    await page.waitForTimeout(500);
    assert.deepEqual(await page.evaluate(() => window.edits), []);
    assert.equal(await page.locator(firstField).inputValue(), draft);
    await panel.close();

    await page.goto(`http://127.0.0.1:${secondSite.address().port}/different-editor`);
    await page.addStyleTag({content: 'dialog::backdrop { background: #101010; }'});
    await page.evaluate(field => {
      const modal = document.createElement('dialog');
      modal.append(document.querySelector(field).closest('label'));
      document.body.append(modal);
      modal.showModal();
    }, secondField);
    await selectForChooser(page);
    const secondPanel = await openCreator(context, page, cdp, id);
    await pick(secondPanel, page, secondField);
    await secondPanel.locator('#audio').setInputFiles(makeNarration());
    await secondPanel.waitForFunction(() => document.querySelector('#listen').duration > 2);
    await configure(secondPanel, 'other origin', 'other', 0.4, 0.95);
    await secondPanel.locator('#record').click();
    await report(secondPanel, 400, 950);
    await assertTyped(page, secondField, 'other origin', 'other', 550);
    assert.ok(await secondPanel.locator('#download').getAttribute('href'));
    await page.evaluate(() => { document.title = 'Finished modal recording'; });
    console.log('PASS fresh pick and recording in a native modal with an opaque backdrop on another origin');
    await secondPanel.close();
    const ordinaryPopup = await actionPopup(page, cdp, id);
    await ordinaryPopup.click('#textInput');
    await ordinaryPopup.insertText(' free');
    await ordinaryPopup.click('#startTyping');
    await page.waitForFunction(() => document.querySelector('#review-copy').value.endsWith('other origin free'));
    assert.equal(await page.locator('#other').inputValue(), 'Leave me alone');
    console.log('PASS ordinary popup Start types into the same field after Creator closes');
    if (process.env.PT_CREATOR_COMMONMARK === '1') {
      await checkCommonMark(context, cdp, id, `http://127.0.0.1:${secondSite.address().port}/playback`);
    }
  } finally {
    await context?.close();
    site?.close(); secondSite?.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
