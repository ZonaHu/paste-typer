const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../creator/recording.js'), 'utf8');

function fixture(surface = 'browser') {
  const calls = [], failures = [];
  const track = kind => ({
    kind, readyState: 'live', stop() { this.readyState = 'ended'; },
    getSettings() { return {displaySurface: surface}; }
  });
  class Stream {
    constructor(tracks) { this.tracks = tracks; }
    getTracks() { return this.tracks; }
    getVideoTracks() { return this.tracks.filter(t => t.kind === 'video'); }
    getAudioTracks() { return this.tracks.filter(t => t.kind === 'audio'); }
  }
  class Recorder {
    static isTypeSupported() { return true; }
    constructor(stream, {mimeType}) {
      this.stream = stream;
      this.mimeType = mimeType;
      this.state = 'inactive';
    }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => {
        this.ondataavailable({data: new Blob(['encoded'])});
        this.onstop();
      });
    }
  }
  const video = track('video'), audio = track('audio');
  const capture = new Stream([video]), narration = new Stream([audio]);
  const mediaDevices = {async getDisplayMedia(constraints) { calls.push(constraints); return capture; }};
  const context = {createMediaStreamDestination() { return {stream: narration, disconnect() {}}; }};
  const {CreatorShare, CreatorRecording} = vm.runInNewContext(source + '\n({CreatorShare,CreatorRecording})', {
    navigator: {mediaDevices}, MediaStream: Stream, MediaRecorder: Recorder,
    document: {createElement() { return {async play() {}, pause() {}}; }}, Blob, setTimeout, clearTimeout
  });
  const share = new CreatorShare(error => failures.push(error.message));
  const verified = [];
  share.verifyFrames = async tabId => verified.push(tabId);
  const recording = new CreatorRecording(error => failures.push(error.message));
  return {share, verified, recording, capture, mediaDevices, context, video, audio, calls, failures};
}

test('only the first Record opens the tab chooser and every take revalidates the original tab', async () => {
  const f = fixture();
  assert.equal(f.calls.length, 0);
  const signal = new AbortController().signal;
  await f.share.verify(17, signal);
  await f.share.verify(17, signal);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].audio, false);
  assert.equal(f.calls[0].surfaceSwitching, 'exclude');
  assert.deepEqual(f.verified, [17, 17]);
  f.share.dispose();
  assert.equal(f.video.readyState, 'ended');
});

test('monitor and window shares are rejected before verification or encoding', async () => {
  for (const surface of ['monitor', 'window', undefined]) {
    const f = fixture(surface || 'unknown');
    await assert.rejects(f.share.verify(17, new AbortController().signal), /Chrome Tab/);
    assert.deepEqual(f.verified, []);
    assert.equal(f.recording.recorder, undefined);
    f.share.dispose();
    assert.equal(f.video.readyState, 'ended');
  }
});

test('the verified tab supplies video and narration supplies the sole encoded audio track', async () => {
  const f = fixture();
  await f.share.verify(17, new AbortController().signal);
  f.recording.open(f.share.track, f.context);
  assert.deepEqual([...f.recording.recorder.stream.getTracks()], [f.video, f.audio]);
  f.recording.start();
  const blob = await f.recording.finish();
  assert.ok(blob.size);
  assert.match(blob.type, /^video\/webm/);
  f.recording.dispose();
  assert.equal(f.video.readyState, 'live', 'Successful takes keep the verified share available for retakes');
  assert.equal(f.audio.readyState, 'ended');
  f.share.dispose();
  assert.equal(f.video.readyState, 'ended');
  assert.deepEqual(f.failures, []);
});

test('a stream returned by the chooser after cancellation immediately releases its tracks', async () => {
  const f = fixture();
  let returned;
  f.mediaDevices.getDisplayMedia = () => new Promise(resolve => { returned = resolve; });
  const controller = new AbortController();
  const pending = f.share.verify(17, controller.signal);
  controller.abort();
  f.share.dispose();
  returned(f.capture);
  await assert.rejects(pending, {name: 'AbortError'});
  assert.equal(f.video.readyState, 'ended');
  assert.equal(f.share.verified, false);
});

test('browser sharing termination and encoder failure both report the interruption', async () => {
  const f = fixture();
  await f.share.verify(17, new AbortController().signal);
  f.recording.open(f.share.track, f.context);
  f.recording.start();
  f.video.onended();
  f.recording.recorder.onerror({error: new Error('Encoder failed')});
  assert.deepEqual(f.failures, ['Tab sharing ended.', 'Encoder failed']);
  f.recording.dispose();
  f.share.dispose();
  assert.equal(f.recording.recorder.state, 'inactive');
  assert.equal(f.video.readyState, 'ended');
  assert.equal(f.audio.readyState, 'ended');
});
