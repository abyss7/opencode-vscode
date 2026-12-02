'use strict';

const { test, expect } = require('./fixture');

const card = (page, id) => page.locator('.tool-group').filter({ has: page.locator(`[data-tool-call-id="${id}"]`) });
const tray = (page, id) => card(page, id).locator(':scope > summary > .strip-actions');
const edit = (chat, id, rawInput, extra = {}) => chat.update({
  sessionUpdate: 'tool_call', toolCallId: id, name: 'edit', kind: 'edit', title: 'edit',
  status: 'completed', rawInput, ...extra,
});
const change = (path, oldText, newText) => ({ type: 'diff', path, oldText, newText });
const text = (value) => ({ type: 'content', content: { type: 'text', text: value } });
const open = async (page, id) => card(page, id).locator(':scope > summary').click();

const FILE = '/workspace/src/a.js';
const BEFORE = 'l1\nl2\nl3\nx\nl5\n';
const AFTER = 'l1\nl2\nl3\ny\nl5\n';

test('a single-file edit shows the diff alone and keeps its actions in the tray of the step row', async ({ page, chat }) => {
  await chat.send({ type: 'status', state: 'busy' });
  await edit(chat, 'one', { filePath: FILE, oldString: 'x', newString: 'y' }, {
    content: [text('Edited src/a.js (1 replacement)'), change(FILE, BEFORE, AFTER)],
  });
  // The tray is visible while the card is still closed.
  await expect(tray(page, 'one')).toBeVisible();
  const actions = tray(page, 'one').getByRole('button');
  await expect(actions).toHaveCount(2);
  await expect(actions.nth(0)).toHaveAccessibleName('Open diff');
  await expect(actions.nth(1)).toHaveAccessibleName('Open File');
  // A button in the tray acts on the step; it never opens the card. Open File
  // leads to the first changed line.
  await actions.nth(1).click();
  expect(await chat.received('openFile')).toEqual([{ type: 'openFile', path: FILE, line: 4 }]);
  await expect(card(page, 'one')).not.toHaveAttribute('open', '');
  await actions.nth(0).click();
  expect(await chat.received('openDiff')).toEqual([{ type: 'openDiff', path: FILE, oldText: BEFORE, newText: AFTER }]);
  await expect(card(page, 'one')).not.toHaveAttribute('open', '');

  await open(page, 'one');
  const body = card(page, 'one').locator('.tool-entry > .body');
  // No IN or OUT row, no summary text, no frame, and no header repeating the
  // file the step row already names.
  await expect(body).toHaveClass(/bare/);
  await expect(body).toHaveCSS('border-top-width', '0px');
  await expect(card(page, 'one').locator('.tool-label')).toHaveCount(0);
  await expect(card(page, 'one').locator('.tool-text')).toHaveCount(0);
  await expect(card(page, 'one').locator('.result-toolbar')).toHaveCount(0);
  await expect(card(page, 'one').locator('.removed .diff-code')).toHaveText('x');
  await expect(card(page, 'one').locator('.added .diff-code')).toHaveText('y');
  // The estimate of the row still covers the whole call, input included.
  await expect(card(page, 'one').locator(':scope > summary > .tokens')).not.toBeEmpty();
  await chat.snapshot('edit-card-single-file');
});

test('several files each get a header with their own path and actions', async ({ page, chat }) => {
  await chat.send({ type: 'status', state: 'busy' });
  await edit(chat, 'many', { filePath: FILE }, {
    content: [change(FILE, BEFORE, AFTER), change('/workspace/src/c.js', null, 'created\n')],
  });
  // No action belongs to the card as a whole.
  await expect(tray(page, 'many')).toBeHidden();
  await open(page, 'many');
  const files = card(page, 'many').locator('.tool-diff');
  await expect(files).toHaveCount(2);
  // Paths are named the way the step row names them, with the original in
  // the tooltip.
  await expect(files.locator('.diff-path')).toHaveText(['src/a.js', 'src/c.js']);
  await expect(files.first().locator('.diff-path')).toHaveAttribute('title', FILE);
  await expect(files.first().getByRole('button')).toHaveCount(2);
  await expect(files.last().getByRole('button')).toHaveCount(2);
  // The path only names the file; the action under it opens the file.
  await files.first().locator('.diff-path').click();
  expect(await chat.received('openFile')).toEqual([]);
  await files.first().getByRole('button', { name: 'Open File', exact: true }).click();
  expect(await chat.received('openFile')).toEqual([{ type: 'openFile', path: FILE, line: 4 }]);
  await files.nth(1).getByRole('button', { name: 'Open diff', exact: true }).click();
  expect(await chat.received('openDiff')).toEqual([{ type: 'openDiff', path: '/workspace/src/c.js', oldText: '', newText: 'created\n' }]);
  await chat.snapshot('edit-card-several-files');
});

test('a running edit names its file and a failed one keeps its message', async ({ page, chat }) => {
  await chat.send({ type: 'status', state: 'busy' });
  await edit(chat, 'running', { filePath: FILE, oldString: 'x', newString: 'y' }, { status: 'in_progress' });
  await expect(tray(page, 'running')).toBeHidden();
  await open(page, 'running');
  await expect(card(page, 'running').locator('.card-pending .diff-path')).toHaveText('src/a.js');
  await chat.update({ sessionUpdate: 'tool_call_update', toolCallId: 'running', status: 'failed',
    content: [text('File not found: src/a.js')] });
  await expect(card(page, 'running').locator('.tool-text')).toHaveText('File not found: src/a.js');
  await expect(tray(page, 'running')).toBeHidden();

  // What a failed call reported stays above the changes it did make.
  await edit(chat, 'partial', { filePath: FILE }, { status: 'failed',
    content: [text('Second file is missing'), change(FILE, BEFORE, AFTER)] });
  await open(page, 'partial');
  await expect(card(page, 'partial').locator('.card-note .tool-text')).toHaveText('Second file is missing');
  await expect(card(page, 'partial').locator('.tool-diff .added .diff-code')).toHaveText('y');
  await expect(tray(page, 'partial').getByRole('button')).toHaveCount(2);
});

test('a row with a tray is as tall as a row without one, and other tools keep IN and OUT', async ({ page, chat }) => {
  await chat.send({ type: 'status', state: 'busy' });
  await edit(chat, 'edit', { filePath: FILE }, { content: [change(FILE, BEFORE, AFTER)] });
  await chat.update({ sessionUpdate: 'tool_call', toolCallId: 'read', name: 'read', kind: 'read', title: 'read',
    status: 'completed', rawInput: { filePath: FILE }, content: [text('file content')] });
  const height = (id) => card(page, id).locator(':scope > summary').evaluate((node) => node.getBoundingClientRect().height);
  await expect(tray(page, 'edit')).toBeVisible();
  expect(await height('edit')).toBeCloseTo(await height('read'), 0);
  await expect(tray(page, 'read')).toBeHidden();
  // A tool without a view of its own keeps the generic template.
  await open(page, 'read');
  await expect(card(page, 'read').locator('.tool-label')).toHaveText(['IN', 'OUT', 'FILES']);
  await expect(card(page, 'read').locator('.tool-row').filter({ hasText: 'OUT' })).toContainText('file content');
});
