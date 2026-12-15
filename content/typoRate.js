// Sliders and saved settings use percent; only typing requests use probability.
// A global property keeps dependency repair safe without class redeclarations.
globalThis.PTTypoRate = Object.freeze({
  normalizeSpeed(value) {
    const speed = Number(value);
    return Number.isInteger(speed) && speed >= 10 && speed <= 200 ? speed : 10;
  },
  normalizePercent(value) {
    const number = typeof value === 'number' || (typeof value === 'string' && value.trim())
      ? Number(value) : NaN;
    return Number.isFinite(number) && number >= 0 && number <= 50 ? number : 0;
  },
  toProbability(value) {
    return this.normalizePercent(value) / 100;
  },
  formatPercent(value) {
    return `${this.normalizePercent(value)}%`;
  }
});

// The two panels share presets. Save both values together, never the draft.
globalThis.PTTypingControls = (panel, root) => {
  const presets = [
    { button: root.getElementById('fastPreset'), speed: '10', typoChance: '0' },
    { button: root.getElementById('humanPreset'), speed: '50', typoChance: '5' }
  ];
  function render(settings) {
    const speed = String(PTTypoRate.normalizeSpeed(settings.speed));
    const typoChance = String(PTTypoRate.normalizePercent(settings.typoChance));
    panel.speedSlider.value = speed;
    panel.typoChanceSlider.value = typoChance;
    panel.speedValue.textContent = speed + 'ms';
    panel.typoChanceValue.textContent = typoChance + '%';
    for (const preset of presets) {
      preset.button.ariaPressed = String(preset.speed === speed && preset.typoChance === typoChance);
    }
  }
  for (const { button, speed, typoChance } of presets) {
    button.addEventListener('click', async event => {
      if (!event.isTrusted) return;
      await panel.settingsReady;
      render({ speed, typoChance });
      try {
        await panel.settingsRequest('save', { speed, typoChance });
      } catch {
        panel.showStatus('Could not save the typing preset.', 'error');
      }
    });
  }
  return render;
};
