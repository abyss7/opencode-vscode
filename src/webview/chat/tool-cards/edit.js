'use strict';

/**
 * @file The Edit file card: the diff of every file the call changed, and
 * nothing else — no IN/OUT labels, no frame, no summary text.
 *
 * The actions of a file (open its diff, open the file) belong to that file.
 * With several files each one gets a header that carries its own; with a
 * single file the step row already names it, so the actions move to the row's
 * tray and the card shows the diff alone.
 */

const { el } = require('../dom');
const { toolInputObject, permissionPatchOperations } = require('../tool-metadata');
const { createDiff, render: renderResult, isDiffItem, pathLabel } = require('../../tool-results');

function mount(card) {
  // The view draws where the IN label used to: no frame, no padding.
  card.body.classList.add('bare');
  card.stage = el('div', 'card-stage');
  card.body.appendChild(card.stage);
  card.actions = [];
}

/** Files the call is about to change, known before any result arrives. */
function targetPaths(update) {
  const input = toolInputObject(update) || {};
  const paths = permissionPatchOperations(input).map((operation) => operation.path);
  const file = input.filePath || input.path;
  if (!paths.length && typeof file === 'string' && file.trim()) paths.push(file);
  return [...new Set(paths)];
}

/**
 * A card without a diff: an error or some other result is shown as it is, and
 * a call that is still running names the files it is about to change.
 */
function renderWithoutDiff(card, update, ctx, content) {
  const rest = content.filter((item) => item.type !== 'diff');
  if (rest.length || update.rawOutput !== undefined) {
    card.stage.hidden = !renderResult(card.stage, { ...update, content: rest }, ctx.post, { cwd: ctx.cwd() });
    return;
  }
  const targets = targetPaths(update);
  card.stage.hidden = targets.length === 0;
  if (!targets.length) return;
  const pending = el('div', 'card-pending');
  for (const path of targets) pending.appendChild(pathLabel(path, ctx.cwd()));
  card.stage.appendChild(pending);
}

function render(card, update, ctx) {
  const content = Array.isArray(update.content) ? update.content : [];
  const diffs = content.filter(isDiffItem);
  card.actions = [];
  card.stage.replaceChildren();
  card.stage.hidden = false;
  if (!diffs.length) return renderWithoutDiff(card, update, ctx, content);
  // A failed call keeps what it reported above the changes it did make.
  const reported = content.filter((item) => item.type !== 'diff');
  if (card.statusValue === 'failed' && reported.length) {
    const note = el('div', 'card-note');
    renderResult(note, { ...update, content: reported }, ctx.post, { cwd: ctx.cwd() });
    card.stage.appendChild(note);
  }
  const single = diffs.length === 1;
  for (const item of diffs) {
    const view = createDiff(item, { post: ctx.post, cwd: ctx.cwd(), header: !single });
    if (single) card.actions = view.actions;
    card.stage.appendChild(view.element);
  }
}

module.exports = {
  editView: {
    name: 'edit',
    mount,
    render,
    isEmpty: (card) => card.stage.hidden || !card.stage.childElementCount,
    actions: (card) => card.actions,
  },
};
