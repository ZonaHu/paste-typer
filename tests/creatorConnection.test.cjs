const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {readFileSync} = require('node:fs');
const path = require('node:path');

function event() {
  const listeners = new Set();
  return { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn),
    emit: value => { for (const fn of listeners) fn(value); } };
}
function port() {
  return { onMessage: event(), onDisconnect: event(), sent: [], closed: false,
    postMessage(value) { this.sent.push(value); },
    disconnect() { this.closed = true; this.onDisconnect.emit(); } };
}
async function picked() {
  const frames = [port(), port()];
  const lease = port();
  const states = [];
  const focused = [];
  const chrome = {
    windows: { getCurrent: async () => ({id: 2}), update: async id => { focused.push(id); } },
    scripting: { executeScript: async () => {} },
    tabs: { onUpdated: event(), onRemoved: event(), get: async () => ({windowId: 1}), update: async () => {},
      connect: (_id, {documentId}) => frames[documentId] },
    runtime: { sendMessage: async () => ({documents: [0, 1]}), connect: () => lease }
  };
  const context = vm.createContext({chrome, setInterval, clearInterval, setTimeout, clearTimeout});
  vm.runInContext(readFileSync(path.join(__dirname, '../creator/connection.js'), 'utf8'), context);
  const Target = vm.runInContext('CreatorTarget', context);
  const target = new Target(1, change => states.push(change.state));
  await target.pick();
  frames[0].onMessage.emit({type: 'armed'});
  assert.deepEqual(focused, []);
  frames[1].onMessage.emit({type: 'armed'});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(focused, [1], 'foreground the web page only after all field pickers are listening');
  frames[1].onMessage.emit({type: 'selected', label: 'Body'});
  assert.equal(frames[0].closed, true);
  return {target, field: frames[1], lease, states};
}
const data = {id: 'x', text: 'Hot tea.', keyword: 'tea', cueMs: 500, endMs: 1000};
async function prepared(target, lease, field) {
  const ready = target.prepare(data);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(lease.sent[0].documentId, 1);
  lease.onMessage.emit({type:'reserved'});
  field.onMessage.emit({type:'ready', id:data.id});
  await ready;
}

test('the tab remains reserved after the last character until the full narration finishes', async () => {
  const {target, field, lease} = await picked();
  try {
    await prepared(target, lease, field);
    const play = target.play({id:data.id, zeroEpochMs:0});
    field.onMessage.emit({type:'complete', id:'old', keywordMs:1, endMs:2});
    field.onMessage.emit({type:'complete', id:data.id, keywordMs:501, endMs:1002});
    assert.equal((await play).endMs, 1002);
    assert.equal(lease.closed, false);
    target.finishTake(data.id);
    assert.equal(lease.closed, true);
    assert.equal(field.sent.at(-1).type, 'finish');
  } finally { target.close(); }
});

test('Stop during preparation waits for the targeted document before releasing its tab', async () => {
  const {target, field, lease} = await picked();
  try {
    await prepared(target, lease, field);
    const result = target.stop();
    assert.equal(target.stop(), result);
    assert.equal(lease.closed, false);
    assert.equal(field.sent.at(-1).type, 'stop');
    field.onMessage.emit({type:'stopped', id:data.id});
    await result;
    assert.equal(lease.closed, true);
  } finally { target.close(); }
});

test('losing the selected document rejects pending playback and releases the tab', async () => {
  const {target, field, lease, states} = await picked();
  try {
    await prepared(target, lease, field);
    const play = target.play({id:data.id, zeroEpochMs:0});
    field.onDisconnect.emit();
    await assert.rejects(play, /disconnected/);
    assert.equal(lease.closed, true);
    assert.equal(states.at(-1), 'lost');
  } finally { target.close(); }
});
