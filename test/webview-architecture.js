'use strict';

/**
 * @file Architectural contract tests for the 3-layer Chat Webview design.
 *
 * Verifies in pure Node (with NO `document`, `window`, or DOM mocks) that:
 * 1. Layer 1 (`src/webview/chat/store.js`) updates history, turns, submissions,
 *    usage, slash items, and live activity purely in memory and emits structured
 *    render transactions (`ops`, `dirty`, `scrollIntent`).
 * 2. Layer 0 (`src/webview/chat/format.js` & `tool-metadata.js`) computes step
 *    summaries, file deduplication, token headers, and captions deterministically.
 * 3. Layer 2 (`src/webview/chat/*-view.js` & `transcript-renderer.js`) contains
 *    no direct `scrollTop` assignments or ad-hoc `scrollToBottom` helpers.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

assert.equal(typeof global.document, 'undefined', 'Layer 1 must run with no DOM globals');

const { createChatStore } = require('../src/webview/chat/store');
const {
  compactionThreshold,
  formatTurnTokens,
  planUsageParts,
} = require('../src/webview/chat/format');
const {
  summarizeTools,
  scanThoughtCaption,
  permissionPatchOperations,
  describeToolStep,
  commandSkeleton,
  commandHintCandidates,
} = require('../src/webview/chat/tool-metadata');
const { foldRun, expandRun } = require('../src/webview/diff-fold');

// 1. Pure store lifecycle: session -> prompt send -> native snapshot -> turnEnd
{
  const store = createChatStore({
    initialViewport: { bottom: false, anchor: 'm1:0', offset: 12 },
    initialSubmissions: [
      { id: 'msg_cached', state: 'sending', item: { id: 'msg_cached', payload: { text: 'Cached' } } },
    ],
  });

  const sessionTx = store.ingestHostMessage({
    type: 'session',
    sessionId: 'ses_arch',
    cwd: '/workspace',
  });
  assert.equal(store.state.sessionId, 'ses_arch');
  assert.equal(store.state.submissions.get('msg_cached').state, 'unknown',
    'in-flight sending submission from a reloaded webview becomes unconfirmed');
  assert.equal(sessionTx.dirty.saveSession, true);
  assert.equal(sessionTx.dirty.saveSubmissions, true);
  // The directory just became known: rows already drawn from a snapshot that
  // arrived earlier are captioned again, relative to it.
  assert.ok(sessionTx.ops.some((op) => op.type === 'refreshToolRows'));

  store.ingestHostMessage({ type: 'capabilities', transport: 'server', images: true });
  store.ingestHostMessage({ type: 'status', state: 'ready' });
  assert.equal(store.state.connected, true);

  // Deliberate user send produces a 'bottom' scrollIntent, never mutating DOM directly.
  const { tx: sendTx, outbound } = store.prepareSend('Refactor webview', () => 'msg_1');
  assert.equal(outbound.type, 'prompt');
  assert.equal(outbound.id, 'msg_1');
  assert.deepEqual(sendTx.scrollIntent, { type: 'bottom' });
  assert.equal(store.state.statusKind, 'queued');

  // Native snapshot deduplicates unchanged messages and restores saved viewport until historyEnd.
  const assistantMsg = {
    id: 'msg_a1',
    type: 'assistant',
    time: { created: 100, completed: 200 },
    content: [{ type: 'text', text: 'Refactored.' }],
  };
  const snap1 = store.ingestHostMessage({
    type: 'transcript',
    messages: [
      { id: 'msg_1', type: 'user', text: 'Refactor webview', time: { created: 90 } },
      assistantMsg,
      { id: 'idle_1', type: 'idle', outcome: 'succeeded' },
    ],
    inbox: [],
    states: [['msg_1', 'completed']],
  });
  assert.equal(store.state.submissions.has('msg_1'), false, 'delivered user removes pending submission');
  assert.ok(snap1.ops.some((op) => op.type === 'nativeIdle'), 'idle marker emits nativeIdle op');
  assert.equal(snap1.scrollIntent.type, 'restore', 'saved viewport is preserved across initial snapshot');

  // Identical snapshot produces no duplicate message ops.
  const snap2 = store.ingestHostMessage({
    type: 'transcript',
    partial: true,
    messages: [assistantMsg],
  });
  assert.equal(
    snap2.ops.filter((op) => op.type === 'nativeAssistantText').length,
    0,
    'unchanged native messages are skipped by signature'
  );

  // historyEnd consumes the initial restoredViewport once.
  const endTx = store.ingestHostMessage({ type: 'historyEnd' });
  assert.equal(endTx.scrollIntent.type, 'historyEnd');
  assert.deepEqual(endTx.scrollIntent.viewport, { bottom: false, anchor: 'm1:0', offset: 12 });
  assert.equal(store.hasRestoredViewport, false);
}

// 2. Transport status blips never settle live turn steps
{
  const store = createChatStore();
  store.ingestHostMessage({ type: 'status', state: 'busy' });
  const toolTx = store.ingestHostMessage({
    type: 'update',
    update: { sessionUpdate: 'tool_call', toolCallId: 'c1', kind: 'read', status: 'in_progress' },
  });
  assert.equal(toolTx.ops[0].type, 'upsertTool');

  const reconnectTx = store.ingestHostMessage({ type: 'status', state: 'connecting' });
  assert.equal(reconnectTx.ops.length, 0, 'reconnect status blip emits zero transcript ops');
}

// 3. Layer 0 pure metadata & formatting invariants
{
  assert.equal(formatTurnTokens(12345, 1000, 0, true), '11.3k tok (+1k cache read)');
  assert.equal(compactionThreshold(200000, 160000, { auto: true, buffer: 20000 }), 140000);
  assert.equal(compactionThreshold(200000, 0, { auto: false }), 0);

  const patches = permissionPatchOperations({
    patchText: [
      '*** Begin Patch',
      '*** Update File: src/old.js',
      '*** Move to: src/new.js',
      '*** Add File: src/added.js',
      '*** End Patch',
    ].join('\n'),
  });
  assert.deepEqual(patches, [
    { action: 'Rename', path: 'src/old.js', to: 'src/new.js' },
    { action: 'Create', path: 'src/added.js' },
  ]);

  const summary = summarizeTools(
    [
      { kind: 'read', statusValue: 'completed', activity: { rawInput: { path: 'src/a.js' } } },
      { kind: 'read', statusValue: 'completed', activity: { rawInput: { path: '/w/src/./a.js' } } },
      { kind: 'edit', statusValue: 'in_progress', activity: { rawInput: { path: 'src/b.js' } } },
    ],
    '/w'
  );
  assert.deepEqual(summary.metrics, ['Read 1 file']);
  assert.deepEqual(summary.statusMetrics, ['1 running']);

  // A step row is captioned by what the tool does: imperative, with no count
  // and no outcome, from its first update to its last.
  const step = (name, kind, rawInput, statusValue = 'completed', extra = {}) =>
    describeToolStep({ kind, statusValue, activity: { name, kind, rawInput, ...extra } }, '/w');
  const command = 'npm run check 2>&1 | tail -5 && echo ok';
  const run = step('shell', 'execute', { command });
  assert.deepEqual(run, {
    label: 'Run command',
    hints: [command, 'npm ... | tail ... && echo ...'],
    title: command,
  });
  assert.deepEqual(step('shell', 'execute', { command }, 'in_progress'), run);
  assert.deepEqual(step('shell', 'execute', { command, description: 'Check the UI' }).title, `Check the UI\n${command}`);
  assert.deepEqual(step('read', 'read', { filePath: '/w/src/a.js' }), {
    label: 'Read file', hints: ['src/a.js'], title: '/w/src/a.js',
  });
  assert.deepEqual(step('read', 'read', { filePath: '/etc/hosts' }).hints, ['/etc/hosts']);
  assert.deepEqual(step('write', 'edit', { filePath: '/w/new.js', content: 'x' }).label, 'Write file');
  assert.deepEqual(
    step('edit', 'edit', { filePath: '/w/a.js' }, 'completed', {
      content: [{ type: 'diff', path: '/w/a.js' }, { type: 'diff', path: '/w/c.js' }],
    }),
    { label: 'Edit files', hints: ['a.js, c.js'], title: '/w/a.js\n/w/c.js' }
  );
  assert.deepEqual(
    step('patch', 'edit', { patchText: '*** Begin Patch\n*** Update File: src/a.js\n*** Move to: src/b.js\n@@\n-x\n+y\n*** End Patch' }),
    { label: 'Edit file', hints: ['src/a.js'], title: 'src/a.js → src/b.js' }
  );
  // Searches, web lookups and todo lists are not file reads or edits.
  assert.deepEqual(step('glob', 'read', { pattern: '*.js', path: '/w/src' }).hints, ['*.js in src']);
  assert.equal(step('grep', 'read', { pattern: 'TODO' }).label, 'Search text');
  assert.deepEqual([step('websearch', 'fetch', { query: 'x' }).label, step('webfetch', 'fetch', { url: 'https://a.b' }).label],
    ['Search web', 'Fetch URL']);
  assert.deepEqual(step('todowrite', 'edit', { todos: [{ status: 'completed' }, { status: 'pending' }] }).hints, ['1 of 2 done']);
  assert.deepEqual(step('todoread', 'read', {}), { label: 'Read todos', hints: [], title: '' });
  assert.deepEqual([step('list', 'other', {}).label, step('question', 'other', {}).label, step('skill', 'other', {}).label],
    ['List directory', 'Ask question', 'Load skill']);
  // A tool outside the list is never guessed from its kind.
  assert.deepEqual(step('github__search_issues', 'fetch', { query: 'auth' }).label, 'Run tool');
  assert.deepEqual(step('github__search_issues', 'fetch', { query: 'auth' }).hints, ['github__search_issues']);
  // Without a tool name (permission cards, older histories) the kind decides.
  assert.deepEqual(step(undefined, 'read', { path: '/w/src/a.js' }), {
    label: 'Read file', hints: ['src/a.js'], title: '/w/src/a.js',
  });
  assert.equal(step(undefined, 'other', {}).label, 'Run tool');
  assert.deepEqual(
    describeToolStep({ subagent: true, kind: 'sub-agent', activity: { rawInput: { description: 'Review the diff', prompt: '…' } } }, '/w'),
    { label: 'Run sub-agent', hints: ['Review the diff'], title: '' }
  );

  // A command is offered whole only as a single line; its skeleton keeps the
  // reserved words, drops wrappers' flags and stops at a heredoc.
  assert.deepEqual(commandHintCandidates('pwd'), ['pwd']);
  assert.deepEqual(commandHintCandidates('ls -la\n'), ['ls -la', 'ls ...']);
  assert.deepEqual(commandHintCandidates('echo a\necho b'), ['echo ...; echo ...']);
  assert.equal(commandSkeleton('for f in *.js; do node "$f"; done'), 'for ...; do node ...; done');
  assert.equal(commandSkeleton('FOO=1 sudo -E npm test'), 'sudo npm ...');
  assert.equal(commandSkeleton('git commit -m "a && b"'), 'git ...');
  assert.equal(commandSkeleton("cat > out.txt <<'EOF'\nbody\nEOF\necho done"), 'cat ... <<…');
  assert.equal(commandSkeleton('cd src && \\\n  npm test'), 'cd ... && npm ...');

  // Only a new directory re-captions the rows; a repeated announcement or one
  // without a directory leaves them alone.
  {
    const announced = createChatStore();
    announced.ingestHostMessage({ type: 'session', sessionId: 'ses_dir', cwd: '/w' });
    const repeats = [
      { type: 'session', sessionId: 'ses_dir', cwd: '/w' },
      { type: 'session', sessionId: 'ses_dir' },
    ].map((message) => announced.ingestHostMessage(message).ops.some((op) => op.type === 'refreshToolRows'));
    assert.deepEqual(repeats, [false, false]);
    assert.equal(announced.state.cwd, '/w');
  }

  // Around a change three unchanged lines stay and the rest of a run folds.
  // The ends of a file keep nothing of their own, and a run too short to gain
  // anything is shown in full.
  assert.deepEqual(foldRun(30), { length: 30, head: 3, tail: 3, hidden: 24 });
  assert.deepEqual(foldRun(8), { length: 8, head: 3, tail: 5, hidden: 0 });
  assert.deepEqual(foldRun(40, { before: false }), { length: 40, head: 0, tail: 3, hidden: 37 });
  assert.deepEqual(foldRun(4, { before: false }), { length: 4, head: 0, tail: 4, hidden: 0 });
  assert.deepEqual(foldRun(10, { after: false }), { length: 10, head: 3, tail: 0, hidden: 7 });
  // "down" opens the top edge of the hidden part, "up" the bottom edge.
  const folded = foldRun(40, { before: false });
  assert.equal(expandRun(folded, 'down'), 20);
  assert.deepEqual(folded, { length: 40, head: 20, tail: 3, hidden: 17 });
  assert.equal(expandRun(folded, 'up'), 17);
  assert.deepEqual(folded, { length: 40, head: 20, tail: 20, hidden: 0 });
  const whole = foldRun(30);
  assert.equal(expandRun(whole, 'all'), 24);
  assert.deepEqual(whole, { length: 30, head: 3, tail: 27, hidden: 0 });

  const thought = { text: '```md\n# Ignored\n```\n## Inspecting scroll anchors\n', captionOffset: 0, captionFence: '', caption: '' };
  assert.equal(scanThoughtCaption(thought, false), 'Inspecting scroll anchors');

  const plan = planUsageParts(
    { windows: [{ kind: 'five_hour', used: 2700, limit: 12000, unit: 'credits', percentage: 22, resetsAt: 200000 }] },
    () => 'today 13:30',
    100000
  );
  assert.equal(plan.line, '1m ↻ 22%');
  assert.ok(plan.tooltip.includes('2.7k / 12k credits'));
}

// 4. Static architecture guard: Layer 2 views never directly mutate scrollTop
{
  const chatDir = path.join(__dirname, '../src/webview/chat');
  const viewFiles = [
    'transcript-renderer.js',
    'permissions-view.js',
    'composer-view.js',
    'usage-view.js',
    'header-view.js',
    'file-links-view.js',
  ];
  for (const file of viewFiles) {
    const raw = fs.readFileSync(path.join(chatDir, file), 'utf8');
    const code = raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.ok(!/\.scrollTop\s*[+-]?=/.test(code), `${file} must not write scrollTop directly`);
    assert.ok(!/scrollIntoView\s*\(/.test(code), `${file} must not call scrollIntoView`);
    assert.ok(!/scrollToBottom\s*\(/.test(code), `${file} must not contain ad-hoc scrollToBottom calls`);
  }
}

// Initial restoration is a bulk transaction; empty/repeated/live snapshots are not.
{
  const store = createChatStore();
  const snapshot = { type: 'transcript', messages: [
    { id: 'initial-user', type: 'user', text: 'Restore', time: { created: 1 } },
  ] };
  assert.equal(store.ingestHostMessage({ type: 'transcript', messages: [] }).initialTranscript, false);
  assert.equal(store.ingestHostMessage(snapshot).initialTranscript, true);
  assert.equal(store.ingestHostMessage(snapshot).initialTranscript, false);
  store.ingestHostMessage({ type: 'historyReset' });
  assert.equal(store.ingestHostMessage({ ...snapshot, partial: true }).initialTranscript, true);
  assert.equal(store.ingestHostMessage(snapshot).initialTranscript, false);
  store.ingestHostMessage({ type: 'historyReset' });
  store.ingestHostMessage({ type: 'historyEnd' });
  assert.equal(store.ingestHostMessage(snapshot).initialTranscript, false);
  for (const sessionUpdate of ['user_message_chunk', 'agent_message_chunk', 'agent_thought_chunk']) {
    store.ingestHostMessage({ type: 'historyReset' });
    store.ingestHostMessage({ type: 'update', update: {
      sessionUpdate, content: { type: 'text', text: 'Already visible ACP content' },
    } });
    assert.equal(store.ingestHostMessage(snapshot).initialTranscript, false,
      'native transport handover preserves the established reader/scroll state');
  }
}

// A turn the server did not finish cleanly is marked by its idle marker
{
  const { turnOutcomeNotice } = require('../src/webview/chat/tool-metadata');
  const quota = { type: 'provider.quota', status: 429,
    message: 'Usage limit reached for 5 hour. Your limit will reset at 2026-11-23 21:22:54' };
  assert.deepEqual(turnOutcomeNotice('failed', quota), { outcome: 'failed',
    text: 'Turn failed: Usage limit reached for 5 hour. Your limit will reset at 2026-11-23 21:22:54' });
  assert.deepEqual(turnOutcomeNotice('failed', 'Connection reset'), { outcome: 'failed', text: 'Turn failed: Connection reset' });
  assert.deepEqual(turnOutcomeNotice('failed', { type: 'unknown' }), { outcome: 'failed', text: 'The turn failed.' });
  assert.deepEqual(turnOutcomeNotice('interrupted'), { outcome: 'interrupted', text: 'Turn interrupted.' });
  assert.equal(turnOutcomeNotice('succeeded'), null, 'a finished turn needs no marker');
  assert.equal(turnOutcomeNotice(undefined), null, 'a marker without an outcome is silent');

  const store = createChatStore();
  store.ingestHostMessage({ type: 'session', sessionId: 'ses_arch', cwd: '/workspace' });
  store.ingestHostMessage({ type: 'status', state: 'busy' });
  const snapshot = (messages, states = []) =>
    store.ingestHostMessage({ type: 'transcript', messages, inbox: [], states });
  const marker = { id: 'msg_idle', type: 'idle', outcome: 'failed', error: quota, time: { created: 6 } };
  const streaming = snapshot([
    { id: 'msg_ask', type: 'user', text: 'Продолжай', time: { created: 1 } },
    { id: 'msg_step', type: 'assistant', time: { created: 2, streamed: 3 },
      content: [{ type: 'text', text: 'Ставлю обе базы в начало:' }] },
  ], [['msg_ask', 'running']]);
  assert.equal(streaming.ops.some((op) => op.type === 'turnOutcome'), false, 'a running turn has no verdict yet');
  const ended = snapshot([
    { id: 'msg_failed', type: 'assistant', time: { created: 5, completed: 6 }, content: [], finish: 'error', error: quota },
    marker,
  ], [['msg_ask', 'failed']]);
  const kinds = ended.ops.map((op) => op.type);
  assert.ok(kinds.indexOf('nativeIdle') < kinds.indexOf('turnOutcome'), 'the notice follows the settled turn');
  assert.deepEqual(ended.ops.find((op) => op.type === 'turnOutcome'), { type: 'turnOutcome', outcome: 'failed',
    text: 'Turn failed: Usage limit reached for 5 hour. Your limit will reset at 2026-11-23 21:22:54' });
  const hostEnd = store.ingestHostMessage({ type: 'turnEnd', stopReason: 'error' })
    .ops.find((op) => op.type === 'turnEnd');
  assert.equal(hostEnd.outcome, 'failed', 'the host turn end yields to the marker that already explained the ending');
  assert.equal(snapshot([marker]).ops.filter((op) => op.type === 'turnOutcome').length, 0, 'an unchanged marker is silent');
  snapshot([
    { id: 'msg_next', type: 'user', text: 'Дальше', time: { created: 7 } },
    { id: 'msg_answer', type: 'assistant', time: { created: 8, completed: 9 }, content: [{ type: 'text', text: 'Готово.' }] },
    { id: 'msg_idle_ok', type: 'idle', outcome: 'succeeded', time: { created: 9 } },
  ], [['msg_ask', 'failed'], ['msg_next', 'completed']]);
  assert.equal(store.state.turnOutcome, null, 'the next turn starts without the previous verdict');
  assert.equal(store.ingestHostMessage({ type: 'turnEnd' }).ops.find((op) => op.type === 'turnEnd').outcome, null);
}

console.log('WEBVIEW ARCHITECTURE OK');
