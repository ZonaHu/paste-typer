(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const tabId = /^#\d+$/.test(location.hash) ? Number(location.hash.slice(1)) : NaN;
  let target, selected = false, picking = false;
  let buffer, audioURL, recordingURL, fileGeneration = 0, loading = false, fileError = '';
  let cueEdited = false, endEdited = false, active, share;

  function status(message, error = false) {
    el('status').textContent = message;
    el('status').dataset.error = String(error);
  }

  function draft() {
    if (!target) throw new Error('Open Creator Studio from the Paste Typer popup on the tab you want to record.');
    if (loading) throw new Error('Reading the narration…');
    if (!buffer) throw new Error(fileError || 'Choose a narration file to set up your take.');
    const text = el('text').value;
    const keyword = el('keyword').value;
    if (!text) throw new Error('Enter the script to type.');
    if (!keyword) throw new Error('Enter a keyword or phrase that appears once in the script.');
    const cue = el('cue').valueAsNumber;
    const end = el('end').valueAsNumber;
    if (!Number.isFinite(cue) || !Number.isFinite(end)) throw new Error('Enter both timing points in seconds.');
    if (cue > buffer.duration || end > buffer.duration) throw new Error('Both timing points must fit within the narration.');
    const cueMs = Math.round(cue * 1000);
    const endMs = Math.round(end * 1000);
    PTCreatorTiming.plan(text, keyword, cueMs, endMs);
    if (!selected) throw new Error(picking ? 'Click a field on the original tab.' : 'Pick the field where the script should appear.');
    return {text, keyword, cueMs, endMs};
  }

  function update(showHint = true) {
    let hint = '';
    try { draft(); } catch (error) { hint = error.message; }
    const busy = Boolean(active);
    el('draft').disabled = busy;
    el('pick').disabled = !target || busy || picking;
    el('pick').textContent = selected ? 'Change field' : 'Pick a field';
    el('preview').disabled = el('record').disabled = busy || Boolean(hint);
    el('preview').hidden = el('record').hidden = busy;
    el('stop').hidden = !busy;
    el('listen').hidden = !buffer || busy;
    el('output').hidden = !recordingURL || busy;
    el('sharing').hidden = !share?.verified;
    if (!busy && showHint) status(hint || 'Ready for a preview or recording.', Boolean(fileError));
  }

  function detachPlayer(player) {
    player.pause();
    player.removeAttribute('src');
    player.load();
  }

  async function loadAudio() {
    const generation = ++fileGeneration;
    const file = el('audio').files[0];
    buffer = null;
    fileError = '';
    detachPlayer(el('listen'));
    if (audioURL) URL.revokeObjectURL(audioURL);
    audioURL = null;
    loading = Boolean(file);
    el('audio-info').textContent = file ? 'Reading the audio file…' : 'Choose an audio file from your device.';
    update();
    if (!file) return;
    try {
      const decoder = new OfflineAudioContext(1, 1, 48000);
      const decoded = await decoder.decodeAudioData(await file.arrayBuffer());
      if (generation !== fileGeneration) return;
      if (!Number.isFinite(decoded.duration) || decoded.duration <= 0) throw new Error('Empty audio');
      const lengthMs = Math.floor(decoded.duration * 1000);
      if (!cueEdited) el('cue').value = Math.floor(lengthMs / 2) / 1000;
      if (!endEdited) el('end').value = lengthMs / 1000;
      el('cue').max = el('end').max = String(lengthMs / 1000);
      buffer = decoded;
      audioURL = URL.createObjectURL(file);
      el('listen').src = audioURL;
      el('audio-info').textContent = 'Narration length · ' + decoded.duration.toFixed(3) + ' s';
    } catch {
      if (generation !== fileGeneration) return;
      fileError = 'This file could not be decoded as audio. Try a WAV or MP3 file.';
      el('audio-info').textContent = fileError;
    } finally {
      if (generation === fileGeneration) { loading = false; update(); }
    }
  }

  function audioEpoch(context, audioTime) {
    const stamp = context.getOutputTimestamp?.();
    const now = performance.now();
    if (stamp?.performanceTime > 0 && Math.abs(now - stamp.performanceTime) < 250) {
      return performance.timeOrigin + stamp.performanceTime + (audioTime - stamp.contextTime) * 1000;
    }
    return performance.timeOrigin + now +
      (audioTime - context.currentTime + (context.outputLatency || context.baseLatency || 0)) * 1000;
  }

  function release(take) {
    if (take.released) return;
    take.released = true;
    clearTimeout(take.tailTimer);
    for (const node of [take.gate, take.voice]) {
      if (!node) continue;
      node.onended = null;
      try { node.stop(); } catch { /* Node already ended. */ }
      node.disconnect();
    }
    take.recording?.dispose();
    if (take.context && take.context.state !== 'closed') {
      take.context.onstatechange = null;
      take.context.close().catch(() => {});
    }
  }

  function endShare() {
    share?.dispose();
    share = null;
  }

  function cancel(take, reason) {
    if (active !== take || take.controller.signal.aborted) return;
    take.controller.abort(reason);
    release(take);
    endShare();
    if (take.preparing) take.targetStopped = Promise.resolve(target.stop()).catch(() => {});
  }

  async function perform(take, data, record) {
    const signal = take.controller.signal;
    const context = take.context = new AudioContext({latencyHint: 'interactive'});
    if (record && !share) {
      share = new CreatorShare(error => {
        if (active) cancel(active, error);
        else { endShare(); update(false); status(error.message); }
      });
    }
    // Start the tab chooser and the audio device on the original click stack.
    const verified = record ? share.verify(tabId, signal, () => target.focusTarget()) : Promise.resolve();
    await Promise.all([verified, context.resume()]);
    signal.throwIfAborted();
    if (record) {
      take.recording = new CreatorRecording(error => cancel(take, error));
      take.recording.open(share.track, context);
      update(false);
    }
    take.preparing = true;
    await target.prepare({id: take.id, ...data});
    signal.throwIfAborted();
    if (context.state !== 'running') throw new Error('Audio playback is unavailable. Retry the take.');
    context.onstatechange = () => {
      if (context.state !== 'running') cancel(take, new Error('Audio playback was interrupted. Retry the take.'));
    };

    const voice = take.voice = context.createBufferSource();
    voice.buffer = buffer;
    voice.connect(context.destination);
    if (take.recording) voice.connect(take.recording.mix);
    const narrationEnded = new Promise(resolve => { voice.onended = resolve; });

    // Allow the target frame time to arm its clock before narration starts.
    const audioZero = context.currentTime + 0.40;
    const zeroEpochMs = audioEpoch(context, audioZero);
    if (take.recording) {
      // An audio clock callback avoids clamped background window timers. Open
      // the encoder just before the first audio sample reaches the stream.
      const gate = take.gate = context.createConstantSource();
      gate.offset.value = 0;
      gate.connect(context.destination);
      gate.onended = () => {
        if (signal.aborted) return;
        try { take.recording.start(); } catch (error) { cancel(take, error); }
      };
      gate.start();
      gate.stop(audioZero - 0.035);
    }
    voice.start(audioZero);
    status(record ? 'Recording the target tab and narration…' : 'Previewing on the target tab…');
    const [measured] = await Promise.all([target.play({id: take.id, zeroEpochMs}), narrationEnded]);
    signal.throwIfAborted();
    if (!Number.isFinite(measured?.keywordMs) || !Number.isFinite(measured?.endMs)) {
      throw new Error('The target did not confirm both timing points.');
    }
    let file;
    if (take.recording) {
      // Leave the last audio block and visible edit time to reach both encoders.
      const tailMs = 80 + 1000 * (context.outputLatency || context.baseLatency || 0);
      await new Promise(resolve => { take.tailTimer = setTimeout(resolve, tailMs); });
      signal.throwIfAborted();
      file = await take.recording.finish();
      signal.throwIfAborted();
    }
    return {measured, file};
  }

  function publish(file) {
    const priorURL = recordingURL;
    recordingURL = URL.createObjectURL(file);
    el('movie').src = recordingURL;
    el('download').href = recordingURL;
    el('download').download = 'Paste-Typer-' + new Date().toISOString().replace(/[:.]/g, '-') + '.webm';
    if (priorURL) URL.revokeObjectURL(priorURL);
  }

  function measurement(actual, requested) {
    const delta = Math.round(actual - requested);
    return (actual / 1000).toFixed(3) + ' s (' + (delta >= 0 ? '+' : '') + delta + ' ms)';
  }

  async function showStudioAfterTake() {
    const [front, studio] = await Promise.all([
      chrome.windows.getLastFocused({populate: true}), chrome.windows.getCurrent()
    ]);
    if (front.focused && front.id !== studio.id && front.tabs?.some(tab => tab.active && tab.id === tabId)) {
      await chrome.windows.update(studio.id, {focused: true});
    }
  }

  async function run(record) {
    if (active) return;
    let data;
    try { data = draft(); } catch (error) { status(error.message, true); return; }
    const take = active = {id: crypto.randomUUID(), controller: new AbortController()};
    el('listen').pause();
    el('movie').pause();
    el('result').hidden = true;
    update(false);
    status(record ? (share ? 'Checking the shared tab…' : 'Choose the original tab. A small color pattern confirms it before recording.') :
      'Preparing the typing target…');
    const aborted = new Promise((_, reject) => {
      take.controller.signal.addEventListener('abort', () => reject(take.controller.signal.reason), {once: true});
    });
    try {
      const {measured, file} = await Promise.race([perform(take, data, record), aborted]);
      target.finishTake(take.id);
      if (file) publish(file);
      const result = el('result');
      result.dataset.keywordMs = measured.keywordMs;
      result.dataset.endMs = measured.endMs;
      result.textContent = 'Last take · Keyword ' + measurement(measured.keywordMs, data.cueMs) +
        ' · Finished ' + measurement(measured.endMs, data.endMs);
      result.hidden = false;
      status(file ? 'Recording complete. Your WebM is ready.' : 'Preview complete. You can edit and retake.');
    } catch (error) {
      cancel(take, error);
      status(error.name === 'NotAllowedError' ? 'Tab sharing was canceled or unavailable. You can preview or record again.' :
        (error.message || 'The take was interrupted.'), error.name !== 'AbortError');
    } finally {
      release(take);
      await take.targetStopped;
      if (record || take.preparing) await showStudioAfterTake().catch(() => {});
      active = null;
      update(false);
    }
  }

  function stop() {
    if (active) cancel(active, new DOMException('Take stopped. Text already typed stays in the field.', 'AbortError'));
  }

  function targetChanged({state, label, message}) {
    if (state !== 'error') {
      picking = state === 'picking';
      selected = state === 'selected';
      el('target').textContent = selected ? (label || 'Field selected.') :
        (message || (picking ? 'Click a field on the original tab.' : 'Choose a field on the original tab.'));
    } else {
      picking = false;
    }
    if (state === 'error' || state === 'lost') {
      if (state === 'lost') endShare();
      // The target's stop acknowledgement can follow a more specific media error.
      if (active?.controller.signal.aborted) { update(false); return; }
      const reason = message || 'The target field is unavailable. Pick a field again.';
      if (active) cancel(active, new Error(reason));
      status(reason, true);
      update(false);
    } else {
      update();
    }
  }

  if (Number.isSafeInteger(tabId) && tabId > 0) target = new CreatorTarget(tabId, targetChanged);
  el('pick').addEventListener('click', async () => {
    try { await target.pick(); }
    catch (error) { targetChanged({state: 'error', message: error.message}); }
  });
  el('audio').addEventListener('change', loadAudio);
  for (const id of ['text', 'keyword', 'cue', 'end']) {
    el(id).addEventListener('input', () => {
      if (id === 'cue') cueEdited = true;
      if (id === 'end') endEdited = true;
      update();
    });
  }
  el('preview').addEventListener('click', () => run(false));
  el('record').addEventListener('click', () => run(true));
  el('stop').addEventListener('click', stop);
  el('share-stop').addEventListener('click', () => {
    if (active) { stop(); return; }
    endShare();
    update(false);
    status('Tab sharing stopped.');
  });
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && active) { event.preventDefault(); stop(); }
  });
  window.addEventListener('pagehide', () => {
    fileGeneration++;
    stop();
    endShare();
    target?.close();
    if (audioURL) URL.revokeObjectURL(audioURL);
    if (recordingURL) URL.revokeObjectURL(recordingURL);
  }, {once: true});
  update();
})();
