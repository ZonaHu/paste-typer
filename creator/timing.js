// Shared by the extension panel and the chosen document's isolated world.
globalThis.PTCreatorTiming ??= {
  plan(text, keyword, cueMs, endMs) {
    if (typeof text !== 'string' || !text.trim() || typeof keyword !== 'string' || !keyword.trim()) {
      throw new Error('Enter a script and its cue word.');
    }
    if (!Number.isFinite(cueMs) || !Number.isFinite(endMs) || cueMs <= 0 || endMs < cueMs) {
      throw new Error('Set a positive cue time and a finish at or after it.');
    }
    const start = text.indexOf(keyword);
    if (start < 0 || text.indexOf(keyword, start + 1) >= 0) {
      throw new Error('Choose a cue word that appears exactly once in the script.');
    }
    const chars = PTGraphemes.split(text);
    const boundary = new Map([[0, 0]]);
    let offset = 0;
    chars.forEach((char, index) => boundary.set(offset += char.length, index + 1));
    const count = boundary.get(start + keyword.length);
    if (!boundary.has(start) || count === undefined) throw new Error('Choose whole characters for the cue.');
    const endsAtCue = count === chars.length;
    if (endsAtCue && cueMs !== endMs) throw new Error('The cue ends the script. Set both times to the same value.');
    const before = cueMs / count;
    const after = endsAtCue ? before : (endMs - cueMs) / (chars.length - count);
    if (Math.min(before, after) < 1000 / 60) {
      throw new Error('Allow more time or shorten the script so the characters can appear individually.');
    }
    const steps = chars.map((char, index) => {
      const number = index + 1;
      let dueMs = number <= count ? before * number : cueMs + after * (number - count);
      if (number === count) dueMs = cueMs;
      if (number === chars.length) dueMs = endMs;
      return { char, dueMs };
    });
    return { steps, cueIndex: count - 1 };
  }
};
