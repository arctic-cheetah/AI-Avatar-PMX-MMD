// Hand clearance audit (#205). Run tools/morph-grid/setup.js first (bridge
// mocked), optionally set globalThis.__handClearance = { out, grid, actions }
// with browser_evaluate, then run this file with browser_run_code_unsafe.
// It plays every body action in both idle poses, samples both wrists each
// frame, and returns the Markdown report and the failures. With `out`, it also
// saves a grid of the listed actions (and any failing one) at their peak, in
// front, three-quarter and side views. See docs/hand-clearance.md.
async (page) => {
  page.setDefaultTimeout(900000);
  const spec = await page.evaluate(() => globalThis.__handClearance ?? {});
  const run = await page.evaluate(async ({ actions: only }) => {
    const { summarise, failures, report } = await import('/tools/hand-clearance/clearance.js');
    const preview = globalThis.__yidhariPreview;
    if (!preview?.mesh) throw new Error('Open the renderer with tools/morph-grid/setup.js first.');
    const skeleton = preview.mesh.skeleton;
    const Vector = skeleton.bones[0].position.constructor;
    const wrist = (name) => Math.abs(skeleton.getBoneByName(name).getWorldPosition(new Vector()).x);
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    // Only the action may move the arms: no sway, cursor gaze or arm drift.
    const toggles = ['#sway-toggle', '#cursor-gaze-toggle',
      ...[...document.querySelectorAll('#actions input')].filter((box) => /arm-drift/.test(box.id + box.name + box.value)).map((box) => `#${CSS.escape(box.id)}`)];
    const was = Object.fromEntries(toggles.map((selector) => [selector, document.querySelector(selector)?.checked]));
    for (const selector of toggles) if (document.querySelector(selector)?.checked) document.querySelector(selector).click();
    // The mood loop can pick "thinking", whose pose lifts a hand under her chin
    // (#217) and would read as an action's move. Hold a neutral face instead.
    preview.expressions.stopLoop();
    preview.expressions.setExpression('neutral');
    const thinking = () => !document.querySelector('#thinking-bubble')?.hidden;
    // The buttons only play with Idle behaviours on.
    const idleToggle = document.querySelector('#idle-toggle');
    const wasIdle = idleToggle?.checked;
    if (idleToggle && !idleToggle.checked) idleToggle.click();
    // A full run takes minutes: keep her from turning sleepy, which blocks the buttons
    // and plays the stretch on its own.
    const sleepAfter = document.querySelector('#sleep-after');
    const wasSleepAfter = sleepAfter?.value;
    if (sleepAfter) {
      sleepAfter.value = '1440';
      sleepAfter.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const poseButtons = [...document.querySelectorAll('#rest-pose-controls button')];
    const startPose = poseButtons.find((button) => button.getAttribute('aria-pressed') === 'true');
    const buttons = [...document.querySelectorAll('#action-play-controls button[data-action]')]
      .filter((button) => !only || only.includes(button.dataset.action));
    const results = [];
    for (const poseButton of poseButtons) {
      poseButton.click();
      await wait(2500);
      for (const button of buttons) {
        await wait(400);
        for (let tries = 0; (button.disabled || thinking()) && tries < 30; tries += 1) await wait(100);
        if (button.disabled) {
          throw new Error(`${button.dataset.action} could not play: ${document.querySelector('#action-play-status')?.textContent}`);
        }
        const t0 = performance.now();
        const samples = [{ t: 0, right: wrist('右手首'), left: wrist('左手首') }];
        button.click();
        while (performance.now() - t0 < 7000) {
          await frame();
          samples.push({ t: (performance.now() - t0) / 1000, right: wrist('右手首'), left: wrist('左手首') });
          if (thinking()) throw new Error(`The thinking pose started during ${button.dataset.action}; stop the mood loop and rerun.`);
          if (button.getAttribute('aria-pressed') !== 'true' && performance.now() - t0 > 800) break;
        }
        await wait(1000);
        const pose = poseButton.textContent.trim().toLowerCase();
        results.push({ pose, action: button.dataset.action, length: samples.at(-1).t, ...summarise(samples) });
      }
    }
    startPose?.click();
    if (idleToggle && idleToggle.checked !== wasIdle) idleToggle.click();
    if (sleepAfter) {
      sleepAfter.value = wasSleepAfter;
      sleepAfter.dispatchEvent(new Event('change', { bubbles: true }));
    }
    for (const selector of toggles) {
      const box = document.querySelector(selector);
      if (box && box.checked !== was[selector]) box.click();
    }
    return { results, report: report(results), failures: failures(results) };
  }, spec);

  if (!spec.out) return { report: run.report, failures: run.failures };

  // The grid: each listed or failing action at its peak, in three views, for both poses.
  const names = [...new Set([...(spec.grid ?? []), ...run.failures.map(({ action }) => action)])];
  const views = [['front', 0], ['three-quarter', Math.PI / 4], ['side', Math.PI / 2]];
  const shots = [];
  const canvas = await page.locator('canvas').first().boundingBox();
  // The whole canvas: her hands and hips must be in frame.
  const clip = { x: Math.max(0, canvas.x), y: canvas.y, width: canvas.width + Math.min(0, canvas.x), height: canvas.height };
  const setup = async (rotation) => page.evaluate(async (rotation) => {
    const physics = document.querySelector('#physics-toggle');
    if (physics?.checked) physics.click();
    for (const selector of ['#sway-toggle', '#cursor-gaze-toggle']) {
      const box = document.querySelector(selector);
      if (box?.checked) box.click();
    }
    globalThis.__yidhariPreview.frameCamera('bust');
    globalThis.__yidhariPreview.mesh.rotation.y = rotation;
  }, rotation);
  await page.mouse.move(clip.x + clip.width / 2, clip.y + clip.height / 2);
  for (const pose of [...new Set(run.results.map((result) => result.pose))]) {
    // The panel may be collapsed, so click through the page rather than a visible locator.
    await page.evaluate((pose) => [...document.querySelectorAll('#rest-pose-controls button')]
      .find((button) => button.textContent.trim().toLowerCase() === pose)?.click(), pose);
    await page.waitForTimeout(2500);
    for (const [view, rotation] of views) {
      await setup(rotation);
      // Zoom out from the bust framing until her hips and hands show.
      for (let step = 0; step < 12; step += 1) {
        await page.mouse.wheel(0, 150);
        await page.waitForTimeout(40);
      }
      await page.waitForTimeout(800);
      shots.push([`${pose} · rest · ${view}`, (await page.screenshot({ clip })).toString('base64')]);
      for (const name of names) {
        const result = run.results.find((entry) => entry.pose === pose && entry.action === name);
        if (!result) continue;
        await page.evaluate((name) => document.querySelector(`#action-play-controls button[data-action="${name}"]`).click(), name);
        // An action whose hands never move in has no peak: show it halfway through.
        const at = result.peak > 0 ? result.peak : result.length / 2;
        await page.waitForTimeout(Math.max(100, at * 1000));
        shots.push([`${pose} · ${name} @ ${at.toFixed(1)} s · ${view}`, (await page.screenshot({ clip })).toString('base64')]);
        await page.waitForTimeout(4000);
      }
    }
  }
  await page.evaluate(() => {
    globalThis.__yidhariPreview.mesh.rotation.y = 0;
    const physics = document.querySelector('#physics-toggle');
    if (physics && !physics.checked) physics.click();
    globalThis.__yidhariPreview.frameCamera('bust');
  });
  const cols = views.length * (names.length + 1);
  const escape = (text) => String(text).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  const width = Math.round(clip.width / 2);
  const grid = await page.context().newPage();
  await grid.setContent(`<style>body{margin:0;background:#222;color:#fff;font:13px sans-serif;display:grid;align-content:start;grid-template-columns:repeat(${Math.min(cols, 6)},${width}px);gap:4px;width:${Math.min(cols, 6) * (width + 4)}px}figure{margin:0}img{display:block;width:${width}px}figcaption{padding:2px 6px}</style>`
    + shots.map(([label, png]) => `<figure><img src="data:image/png;base64,${png}"><figcaption>${escape(label)}</figcaption></figure>`).join(''));
  await grid.screenshot({ path: spec.out, fullPage: true });
  await grid.close();
  return { report: run.report, failures: run.failures, grid: `${shots.length} cells → ${spec.out}` };
}
