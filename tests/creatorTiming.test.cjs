const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const context = vm.createContext({});
for (const file of ['content/graphemes.js', 'creator/timing.js']) {
  vm.runInContext(readFileSync(path.join(__dirname, '..', file), 'utf8'), context);
}
const { plan } = context.PTCreatorTiming;

test('edited copy hits both chosen deadlines without splitting graphemes', () => {
  for (const text of ['👩🏾‍💻亮起。', '她的屏幕终于亮起来了。']) {
    const { steps, cueIndex } = plan(text, '亮', 1200, 2800);
    assert.equal(steps.map(step => step.char).join(''), text);
    assert.equal(steps[cueIndex].char, '亮');
    assert.equal(steps[cueIndex].dueMs, 1200);
    assert.equal(steps.at(-1).dueMs, 2800);
    assert.ok(steps.every((s, i) => !i || s.dueMs > steps[i-1].dueMs));
    if (text.startsWith('👩')) assert.equal(steps[0].char, '👩🏾‍💻');
  }
});

test('a final cue may coincide with the last character', () => {
  const { steps, cueIndex } = plan('Get ready', 'ready', 600, 600);
  assert.equal(cueIndex, steps.length - 1);
  assert.equal(steps.at(-1).dueMs, 600);
  assert.throws(() => plan('Get ready!', 'ready', 600, 600));
});

test('ambiguous, partial, and impossible cues fail before editing', () => {
  for (const args of [
    ['aaa!', 'aa', 500, 800], ['hi', 'x', 100, 200], ['hello','lo',100,200],
    ['e\u0301!', 'e', 100, 200], ['ab','a', 0, 200], ['ab','a', 200, 199],
    ['ab','a', NaN, 200], ['ab','a', 100, Infinity], ['abc!', 'c', 2, 500]
  ]) assert.throws(() => plan(...args));
});
