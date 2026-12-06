// Runs in the top document's extension isolated world. A closed shadow root keeps
// the random pattern independent of the site's styles. The marker never takes focus.
function creatorVerificationMarker(id, bits) {
  const markers = globalThis.ptCreatorMarkers ??= new Map();
  if (!bits) {
    markers.get(id)?.();
    return;
  }
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'all:initial!important;position:fixed!important;right:12px!important;top:12px!important;' +
    'width:clamp(96px,12vw,180px)!important;height:clamp(64px,9vh,100px)!important;' +
    'z-index:2147483647!important;display:block!important;' +
    'pointer-events:none!important;opacity:1!important;visibility:visible!important;transform:none!important;';
  const root = host.attachShadow({mode: 'closed'});
  const canvas = document.createElement('canvas');
  canvas.width = 8;
  canvas.height = 8;
  canvas.style.cssText = 'display:block;width:100%;height:100%;image-rendering:pixelated';
  const paint = canvas.getContext('2d');
  bits.forEach((bit, i) => {
    paint.fillStyle = bit ? '#f4ad1e' : '#204aca';
    paint.fillRect(i % 8, Math.floor(i / 8), 1, 1);
  });
  // Static pages can go seconds without producing a new capture frame. The
  // progress line keeps this short preflight painting without changing the bits.
  const progress = document.createElement('span');
  progress.style.cssText = 'position:absolute;left:0;bottom:0;width:25%;height:2px;background:white';
  root.append(canvas, progress);
  progress.animate([{transform: 'translateX(0)'}, {transform: 'translateX(300%)'}],
    {duration: 700, iterations: Infinity, direction: 'alternate'});
  const surface = document.activeElement?.closest('dialog:modal') ||
    document.querySelector('dialog:modal') || document.fullscreenElement || document.documentElement;
  surface.append(host);
  const remove = () => {
    clearTimeout(expiry);
    host.remove();
    markers.delete(id);
  };
  const expiry = setTimeout(remove, 10000);
  markers.set(id, remove);
  const rect = host.getBoundingClientRect();
  return {x: rect.x / innerWidth, y: rect.y / innerHeight,
    width: rect.width / innerWidth, height: rect.height / innerHeight};
}

class CreatorShare {
  constructor(onEnded) {
    this.onEnded = onEnded;
  }

  async verify(tabId, signal, showTarget) {
    signal.throwIfAborted();
    if (!navigator.mediaDevices?.getDisplayMedia || typeof MediaRecorder === 'undefined') {
      throw new Error('This browser cannot record a tab. Preview is still available.');
    }
    if (!this.stream) {
      // The first Record click supplies transient activation for Chrome's chooser.
      const stream = await navigator.mediaDevices.getDisplayMedia({
        audio: false, video: {displaySurface: 'browser', frameRate: {ideal: 30, max: 30}},
        selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude'
      });
      if (signal.aborted || this.disposed) {
        stream.getTracks().forEach(track => track.stop());
        throw signal.reason || new Error('Tab sharing stopped.');
      }
      this.stream = stream;
      this.track = stream.getVideoTracks()[0];
      if (this.track?.getSettings().displaySurface !== 'browser') {
        throw new Error('Choose the target under Chrome Tab in the sharing dialog.');
      }
      this.track.onended = () => this.onEnded(new Error('Tab sharing ended.'));
    }
    if (this.track.readyState !== 'live') throw new Error('Tab sharing ended.');

    if (showTarget) await showTarget();
    signal.throwIfAborted();
    const monitor = this.monitor = document.createElement('video');
    monitor.muted = true;
    monitor.srcObject = this.stream;
    try {
      // The chooser can return another tab. Verify against the original tab on
      // every take, then require a clean frame before passing its track to the encoder.
      await this.verifyFrames(tabId, monitor, signal);
      signal.throwIfAborted();
      this.verified = true;
    } finally {
      clearTimeout(this.warmupTimer);
      monitor.pause();
      monitor.srcObject = null;
      this.monitor = null;
    }
  }

  async verifyFrames(tabId, monitor, signal) {
    const id = crypto.randomUUID();
    const bits = Array.from(crypto.getRandomValues(new Uint8Array(64)), value => value & 1);
    const [marker] = await chrome.scripting.executeScript({
      target: {tabId}, func: creatorVerificationMarker, args: [id, bits]
    });
    if (!marker?.result) throw new Error('The target tab could not be verified. Pick its field again.');
    const rect = marker.result;
    const sample = document.createElement('canvas');
    sample.width = sample.height = 8;
    const paint = sample.getContext('2d', {willReadFrequently: true});
    paint.imageSmoothingEnabled = false;
    async function waitForPattern(visible) {
      const until = performance.now() + 2500;
      do {
        signal.throwIfAborted();
        const w = monitor.videoWidth, h = monitor.videoHeight;
        if (w && h) {
          paint.drawImage(monitor, w * rect.x, h * rect.y, w * rect.width, h * rect.height, 0, 0, 8, 8);
          const {data} = paint.getImageData(0, 0, 8, 8);
          const match = bits.every((bit, i) => {
            const redMinusBlue = data[4 * i] - data[4 * i + 2];
            return bit ? redMinusBlue > 70 : redMinusBlue < -70;
          });
          if (match === visible) return;
        }
        await new Promise(resolve => setTimeout(resolve, 45));
      } while (performance.now() < until);
      throw new Error(visible ? 'The shared tab did not match the typing target. Record again and choose the original tab.' :
        'The verification marker did not clear. Record again.');
    }
    try {
      // Paint the marker before waiting for playback. Chrome can hold the first
      // frame of a completely static tab until its contents change.
      await Promise.race([
        monitor.play(),
        new Promise((_, reject) => {
          this.warmupTimer = setTimeout(() => reject(new Error(
            'The shared tab did not produce a video frame. Show the original tab, then record again and select it in Chrome.'
          )), 6000);
        })
      ]);
      signal.throwIfAborted();
      await waitForPattern(true);
    } finally {
      await chrome.scripting.executeScript({target: {tabId, documentIds: [marker.documentId]},
        func: creatorVerificationMarker, args: [id, null]});
    }
    await waitForPattern(false);
  }

  dispose() {
    this.disposed = true;
    this.verified = false;
    clearTimeout(this.warmupTimer);
    if (this.monitor) {
      this.monitor.pause();
      this.monitor.srcObject = null;
    }
    for (const track of this.stream?.getTracks() || []) {
      track.onended = null;
      track.stop();
    }
  }
}

class CreatorRecording {
  constructor(onFailure) {
    this.onFailure = onFailure;
  }

  open(videoTrack, context) {
    this.mix = context.createMediaStreamDestination();
    const stream = new MediaStream([videoTrack, ...this.mix.stream.getAudioTracks()]);
    const mimeType = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm']
      .find(type => MediaRecorder.isTypeSupported(type));
    if (!mimeType) throw new Error('This browser cannot encode WebM video.');
    const recorder = new MediaRecorder(stream, {mimeType});
    this.recorder = recorder;
    const chunks = [];
    recorder.ondataavailable = event => {
      if (!this.disposed && event.data.size) chunks.push(event.data);
    };
    recorder.onerror = event => this.onFailure(new Error(event.error?.message || 'Video encoding failed. Please retry the take.'));
    this.output = new Promise(resolve => {
      recorder.onstop = () => {
        if (!this.finishing && !this.disposed) this.onFailure(new Error('Video recording ended before the take finished.'));
        resolve(new Blob(chunks, {type: recorder.mimeType}));
      };
    });
  }

  start() {
    this.recorder.start(1000);
  }

  async finish() {
    if (this.recorder.state !== 'recording') throw new Error('Video encoding did not start. Please retry the take.');
    this.finishing = true;
    this.recorder.stop();
    const file = await this.output;
    if (!file.size) throw new Error('The recording is empty. Please retry the take.');
    return file;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    for (const track of this.mix?.stream.getTracks() || []) track.stop();
    this.mix?.disconnect();
  }
}
