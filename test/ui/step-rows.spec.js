'use strict';

const { test, expect } = require('./fixture');

const tool = (chat, toolCallId, name, kind, rawInput, extra = {}) => chat.update({
  sessionUpdate: 'tool_call', toolCallId, name, kind, title: name, rawInput, status: 'in_progress', ...extra,
});
const row = (page, id) => page.locator('.tool-group')
  .filter({ has: page.locator(`[data-tool-call-id="${id}"]`) }).locator(':scope > summary');
// Long enough to overflow the hint even where the narrow layout gives it a
// row of its own.
const COMMAND = 'npm run check 2>&1 | tee build.log | tail -5 && echo done && echo finished';
const SKELETON = 'npm ... | tee ... | tail ... && echo ... && echo ...';

test('a step is named after what it does from its first update and keeps the name when it ends', async ({ page, chat }) => {
  await chat.send({ type: 'status', state: 'busy' });
  await tool(chat, 'run', 'shell', 'execute', { command: 'git status', description: 'Check the tree' });
  const run = row(page, 'run');
  await expect(run.locator('.kind')).toHaveText('Run command');
  await expect(run.locator('.name')).toHaveText('git status');
  await expect(run.locator('.status')).toHaveText('running');
  // What the row leaves out stays one hover away.
  await expect(run.locator('.name')).toHaveAttribute('title', 'Check the tree\ngit status');
  await chat.update({ sessionUpdate: 'tool_call_update', toolCallId: 'run', status: 'failed' });
  await expect(run.locator('.kind')).toHaveText('Run command');
  await expect(run.locator('.name')).toHaveText('git status');
  await expect(run.locator('.status')).toHaveText('failed');
});

test('files are shown relative to the session directory and a multi-file edit says so', async ({ page, chat }) => {
  await chat.send({ type: 'status', state: 'busy' });
  await tool(chat, 'read', 'read', 'read', { filePath: '/workspace/src/a.js' }, { status: 'completed' });
  await tool(chat, 'write', 'write', 'edit', { filePath: '/workspace/src/new.js', content: 'x' }, { status: 'completed' });
  await tool(chat, 'edit', 'edit', 'edit', { filePath: '/workspace/src/a.js' }, { status: 'completed',
    content: [{ type: 'diff', path: '/workspace/src/a.js' }, { type: 'diff', path: '/workspace/src/c.js' }] });
  await tool(chat, 'outside', 'read', 'read', { filePath: '/etc/hosts' }, { status: 'completed' });
  await expect(row(page, 'read').locator('.kind')).toHaveText('Read file');
  await expect(row(page, 'read').locator('.name')).toHaveText('src/a.js');
  await expect(row(page, 'read').locator('.name')).toHaveAttribute('title', '/workspace/src/a.js');
  await expect(row(page, 'write').locator('.kind')).toHaveText('Write file');
  await expect(row(page, 'edit').locator('.kind')).toHaveText('Edit files');
  await expect(row(page, 'edit').locator('.name')).toHaveText('src/a.js, src/c.js');
  // A path outside the session directory is shown as it was given.
  await expect(row(page, 'outside').locator('.name')).toHaveText('/etc/hosts');
});

test('a command is shown whole while it fits the row and as a skeleton otherwise', async ({ page, chat }) => {
  await chat.send({ type: 'status', state: 'busy' });
  await tool(chat, 'build', 'shell', 'execute', { command: COMMAND }, { status: 'completed' });
  const name = row(page, 'build').locator('.name');
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 380, height: 900 });
  await expect(name).toHaveText(SKELETON);
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(name).toHaveText(COMMAND);
  await page.setViewportSize(viewport);
});

test('searches, todo lists and tools outside the list are not filed as file reads', async ({ page, chat }) => {
  await chat.send({ type: 'status', state: 'busy' });
  await tool(chat, 'glob', 'glob', 'read', { pattern: '*.js', path: '/workspace/src' }, { status: 'completed' });
  await tool(chat, 'grep', 'grep', 'read', { pattern: 'TODO' }, { status: 'completed' });
  await tool(chat, 'web', 'websearch', 'fetch', { query: 'vscode webview' }, { status: 'completed' });
  await tool(chat, 'todos', 'todowrite', 'edit', { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'pending' }] },
    { status: 'completed' });
  await tool(chat, 'mcp', 'github__search_issues', 'fetch', { query: 'auth' }, { status: 'completed' });
  await tool(chat, 'agent', 'task', 'other', { description: 'Review the diff', prompt: 'Look at the changes' }, { status: 'completed' });
  await expect(row(page, 'glob').locator('.kind')).toHaveText('Search files');
  await expect(row(page, 'glob').locator('.name')).toHaveText('*.js in src');
  await expect(row(page, 'grep').locator('.kind')).toHaveText('Search text');
  await expect(row(page, 'web').locator('.kind')).toHaveText('Search web');
  await expect(row(page, 'web').locator('.name')).toHaveText('vscode webview');
  await expect(row(page, 'todos').locator('.kind')).toHaveText('Update todos');
  await expect(row(page, 'todos').locator('.name')).toHaveText('1 of 2 done');
  await expect(row(page, 'mcp').locator('.kind')).toHaveText('Run tool');
  await expect(row(page, 'mcp').locator('.name')).toHaveText('github__search_issues');
  await expect(row(page, 'agent').locator('.kind')).toHaveText('Run sub-agent');
  await expect(row(page, 'agent').locator('.name')).toHaveText('Review the diff');
});

test('a restored row inside folded Steps is fitted once the block opens', async ({ page, chat }) => {
  await chat.send({ type: 'historyReset' }, { type: 'status', state: 'ready' });
  await chat.send({ type: 'transcript', messages: [
    { id: 'u1', type: 'user', text: 'Question', time: { created: 1000 } },
    { id: 'a1', type: 'assistant', time: { created: 2000, completed: 3000 }, content: [
      { type: 'tool', update: { sessionUpdate: 'tool_call_update', toolCallId: 'build', name: 'shell', kind: 'execute',
        title: 'shell', status: 'completed', rawInput: { command: COMMAND }, content: [] } },
      { type: 'text', text: 'Answer' },
    ] },
  ], inbox: [], states: [] });
  await chat.send({ type: 'historyEnd' });
  const name = row(page, 'build').locator('.name');
  // A folded row has no width to fit and starts with the short form.
  await expect(page.locator('.turn-steps')).not.toHaveAttribute('open', '');
  await expect(name).toHaveText(SKELETON);
  await page.locator('.turn-steps > summary').click();
  await expect(name).toHaveText(page.viewportSize().width >= 1100 ? COMMAND : SKELETON);
});

test('rows drawn before the session directory is known are captioned again once it arrives', async ({ page, chat }) => {
  await chat.send({ type: 'historyReset' }, { type: 'status', state: 'ready' });
  await chat.send({ type: 'transcript', messages: [
    { id: 'u1', type: 'user', text: 'Question', time: { created: 1000 } },
    { id: 'a1', type: 'assistant', time: { created: 2000, completed: 3000 }, content: [
      { type: 'tool', update: { sessionUpdate: 'tool_call_update', toolCallId: 'read', name: 'read', kind: 'read',
        title: 'read', status: 'completed', rawInput: { filePath: '/workspace/src/deep/a.js' }, content: [] } },
      { type: 'text', text: 'Answer' },
    ] },
  ], inbox: [], states: [] });
  await chat.send({ type: 'historyEnd' });
  // The fixture announced /workspace first, so the row starts relative to it.
  await expect(row(page, 'read').locator('.name')).toHaveText('src/deep/a.js');
  // The real host can load the history before it announces the directory; a
  // later announcement, with any directory, captions the rows again.
  await chat.send({ type: 'session', sessionId: 'ses_visual_fixture', cwd: '/workspace/src', loaded: true });
  await expect(row(page, 'read').locator('.name')).toHaveText('deep/a.js');
  await expect(row(page, 'read').locator('.name')).toHaveAttribute('title', '/workspace/src/deep/a.js');
});
