'use strict';

const { test, expect } = require('./fixture');

async function show(chat, page, update) {
  await chat.update({ sessionUpdate: 'tool_call', toolCallId: 'typed-1', title: 'Typed result', kind: 'edit', status: 'completed', ...update });
  await chat.send({ type: 'turnEnd', stopReason: 'end_turn' });
  for (const selector of ['details.turn-steps', 'details.tool-group', 'details.tool-entry']) {
    for (const item of await page.locator(`${selector}:not([open]) > summary`).all()) await item.click();
  }
}

test('diff shows edits with both line numbers and opens exact immutable texts', async ({ page, chat }) => {
  const change = { type: 'diff', path: 'src/example.js', oldText: 'const x = 1;\nkeep();\n', newText: 'const x = 2;\nkeep();\n<script>alert(1)</script>\n' };
  await show(chat, page, { content: [change] });
  await expect(page.locator('.removed .diff-code')).toHaveText('const x = 1;');
  await expect(page.locator('.added .diff-code')).toHaveText(['const x = 2;', '<script>alert(1)</script>']);
  await expect(page.locator('.context .line-number')).toHaveText(['2', '2']);
  await page.getByRole('button', { name: 'Open diff', exact: true }).click();
  expect(await chat.received('openDiff')).toEqual([{ ...change, type: 'openDiff' }]);
  await chat.update({ sessionUpdate: 'tool_call_update', toolCallId: 'typed-1', status: 'completed' });
  await expect(page.locator('.tool-diff')).toHaveCount(1);
  expect(await page.locator('#messages').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await chat.snapshot('typed-diff');
});

test('a run at the top of a file opens upward only, and null old text creates a file', async ({ page, chat }) => {
  const context = Array.from({ length: 40 }, (_, i) => `line ${i}\n`).join('');
  await show(chat, page, { content: [
    { type: 'diff', path: 'a.txt', oldText: context + 'before', newText: context + 'after' },
    { type: 'diff', path: 'new.txt', oldText: null, newText: 'created\n' },
  ] });
  const first = page.locator('.tool-diff').first();
  // Before the first change only the three lines next to it stay visible, and
  // the run above them can only grow upwards: one arrow.
  await expect(first.locator('.context')).toHaveCount(3);
  await expect(first.locator('.context .line-number').first()).toHaveText('38');
  await expect(first.locator('.fold-step')).toHaveCount(1);
  await expect(first.getByRole('button', { name: /lines down/ })).toHaveCount(0);
  await first.getByRole('button', { name: 'Expand 20 lines up', exact: true }).click();
  await expect(first.locator('.context')).toHaveCount(23);
  await first.getByRole('button', { name: 'Expand all 17 hidden lines', exact: true }).click();
  await expect(first.locator('.context')).toHaveCount(40);
  await expect(first.locator('.diff-fold')).toHaveCount(0);
  await expect(page.locator('.tool-diff').last().locator('.added .line-number')).toHaveText(['', '1']);
});

test('a run between two changes keeps context on both sides and opens from either edge', async ({ page, chat }) => {
  const middle = Array.from({ length: 30 }, (_, i) => `same ${i}\n`).join('');
  await show(chat, page, { content: [
    { type: 'diff', path: 'b.txt', oldText: 'first\n' + middle + 'last\n', newText: 'FIRST\n' + middle + 'LAST\n' },
  ] });
  const diff = page.locator('.tool-diff');
  await expect(diff.locator('.context')).toHaveCount(6);
  const numbers = await diff.locator('.context .line-number').allTextContents();
  expect(numbers.filter((_, index) => index % 2 === 0)).toEqual(['2', '3', '4', '29', '30', '31']);
  // A block is visible on both sides, so both arrows are offered.
  await expect(diff.locator('.fold-step')).toHaveCount(2);
  await chat.snapshot('folded-diff');
  await diff.getByRole('button', { name: 'Expand 20 lines up', exact: true }).click();
  await expect(diff.locator('.context')).toHaveCount(26);
  await diff.getByRole('button', { name: 'Expand 4 lines down', exact: true }).click();
  await expect(diff.locator('.context')).toHaveCount(30);
  await expect(diff.locator('.diff-fold')).toHaveCount(0);
});

test('a run at the end of a file opens downward only', async ({ page, chat }) => {
  const tail = Array.from({ length: 30 }, (_, i) => `same ${i}\n`).join('');
  await show(chat, page, { content: [
    { type: 'diff', path: 'c.txt', oldText: 'first\n' + tail, newText: 'FIRST\n' + tail },
  ] });
  const diff = page.locator('.tool-diff');
  await expect(diff.locator('.context')).toHaveCount(3);
  await expect(diff.locator('.fold-step')).toHaveCount(1);
  await expect(diff.getByRole('button', { name: /lines up/ })).toHaveCount(0);
  await diff.getByRole('button', { name: 'Expand 20 lines down', exact: true }).click();
  await expect(diff.locator('.context')).toHaveCount(23);
  await diff.getByRole('button', { name: 'Expand all 7 hidden lines', exact: true }).click();
  await expect(diff.locator('.context')).toHaveCount(30);
});

test('the controls of a folded run stay in the middle of the visible diff while it scrolls sideways', async ({ page, chat }) => {
  const wide = 'x'.repeat(400);
  const middle = Array.from({ length: 30 }, (_, i) => `${wide} ${i}\n`).join('');
  await show(chat, page, { content: [
    { type: 'diff', path: 'wide.txt', oldText: 'first\n' + middle + 'last\n', newText: 'FIRST\n' + middle + 'LAST\n' },
  ] });
  const scroll = page.locator('.tool-diff .result-scroll');
  const centres = () => scroll.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const controls = node.querySelector('.diff-fold').getBoundingClientRect();
    return { visible: box.left + box.width / 2, controls: controls.left + controls.width / 2,
      scrollable: node.scrollWidth - node.clientWidth };
  });
  const before = await centres();
  expect(before.scrollable).toBeGreaterThan(200);
  expect(Math.abs(before.controls - before.visible)).toBeLessThan(2);
  await scroll.evaluate((node) => { node.scrollLeft = node.scrollWidth; });
  const after = await centres();
  expect(after.scrollable).toBe(before.scrollable);
  expect(Math.abs(after.controls - after.visible)).toBeLessThan(2);
  await chat.snapshot('folded-diff-scrolled');
});

test('the header of a diff names the file and Open File leads to its first changed line', async ({ page, chat }) => {
  await show(chat, page, { content: [
    { type: 'diff', path: 'src/example.js', oldText: 'a\nb\nc\n', newText: 'a\nB\nc\n' },
  ] });
  const diff = page.locator('.tool-diff');
  await expect(diff.locator('.diff-path')).toHaveText('src/example.js');
  // The path is a label; a file is opened by the action, not by clicking it.
  expect(await diff.locator('.diff-path').evaluate((node) => node.tagName)).toBe('SPAN');
  await diff.locator('.diff-path').click();
  expect(await chat.received('openFile')).toEqual([]);
  await diff.getByRole('button', { name: 'Open File', exact: true }).click();
  expect(await chat.received('openFile')).toEqual([{ type: 'openFile', path: 'src/example.js', line: 2 }]);
});

test('structured data sorts numerically and nested values expand', async ({ page, chat }) => {
  await show(chat, page, { rawOutput: { measurements: [{ name: 'slow', ms: 100 }, { name: 'fast', ms: 2 }], metadata: { unit: 'ms' } } });
  await page.locator('.result-tree > details').first().locator('summary').first().click();
  await page.getByRole('button', { name: 'ms', exact: true }).click();
  await expect(page.locator('.result-table tbody tr').first()).toHaveText('fast2');
  await page.getByRole('button', { name: 'ms', exact: true }).click();
  await expect(page.locator('.result-table tbody tr').first()).toHaveText('slow100');
});

test('typed diagnostics preserve file coordinates and unknown types retain fallback', async ({ page, chat }) => {
  await show(chat, page, { rawOutput: { type: 'diagnostics', items: [
    { path: 'src/a.js', line: 12, column: 4, severity: 'error', message: 'Unknown symbol' },
  ] } });
  await page.getByRole('button', { name: '12 · error' }).click();
  expect(await chat.received('openFile')).toEqual([{ type: 'openFile', path: 'src/a.js', line: 12, column: 4 }]);
  await chat.update({ sessionUpdate: 'tool_call_update', toolCallId: 'typed-1', content: [{ type: 'future', payload: 'keep this' }] });
  await expect(page.locator('.tool-text')).toContainText('keep this');
});

test('ACP image previews zoom and text stays literal', async ({ page, chat }) => {
  await show(chat, page, { content: [
    { type: 'content', content: { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=' } },
    { type: 'content', content: { type: 'text', text: '<b>literal</b>' } },
  ] });
  await expect(page.locator('.tool-image img')).toBeVisible();
  await page.getByRole('button', { name: 'Zoom image' }).click();
  await expect(page.locator('.tool-image')).toHaveClass(/zoomed/);
  await expect(page.locator('.tool-text')).toHaveText('<b>literal</b>');
});
