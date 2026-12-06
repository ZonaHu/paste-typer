(() => {
  const scenario = document.getElementById('scenario');
  const editor = document.getElementById('editor');
  const run = document.getElementById('run-check');
  const report = document.getElementById('report');

  // Reproduce a page that rewrites its value in response to an edit.
  editor.addEventListener('input', () => {
    let value = editor.value;
    if (scenario.value === 'drop-newline') value = value.replaceAll('\n', '');
    if (scenario.value === 'drop-emoji') value = value.replaceAll('🙂', '');
    if (value !== editor.value) editor.value = value;
  });

  scenario.addEventListener('change', () => {
    editor.value = '';
    report.textContent = 'Run a check to test this editor behavior.';
  });

  run.addEventListener('click', async () => {
    run.disabled = true;
    scenario.disabled = true;
    report.textContent = 'Running check…';
    try {
      editor.value = '';
      editor.focus();
      const result = await PTEditorCheck.run(editor);
      PTEditorCheckReport.render(report, result, {
        scenario: scenario.selectedOptions[0].textContent,
        version: globalThis.chrome?.runtime?.getManifest?.().version
      });
    } catch (error) {
      report.textContent = 'Check stopped. ' + error.message;
    } finally {
      scenario.disabled = false;
      run.disabled = false;
    }
  });
})();
