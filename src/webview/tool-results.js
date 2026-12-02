'use strict';

const { diffLines } = require('diff');
const { iconButton } = require('./icons');
const { foldRun, expandRun, STEP } = require('./diff-fold');
const { displayPath } = require('./display-path');

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function button(label, action) {
  const element = node('button', '', label);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}

function stringify(value) {
  try { return typeof value === 'string' ? value : JSON.stringify(value, null, 2); }
  catch { return '[Unserializable result]'; }
}

function text(value) {
  return node('pre', 'tool-text', String(value ?? '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').slice(0, 20000));
}

const isDiffItem = (item) =>
  item?.type === 'diff' && typeof item.newText === 'string' && (item.oldText == null || typeof item.oldText === 'string');

/**
 * A file's path as a label, named the way the webview names files and with
 * the original in its tooltip. Paths are not buttons: files are opened by the
 * card's Open File action.
 */
function pathLabel(path, cwd = '') {
  const label = node('span', 'diff-path', displayPath(path, cwd) || 'Diff');
  label.title = path;
  return label;
}

/**
 * The rows of a diff. Changed lines are always shown. A run of unchanged
 * lines keeps three lines next to each change and folds the rest behind a bar
 * that opens step by step from either edge, or all at once. The ends of a
 * file keep no context of their own.
 */
function diffTable(changes, path) {
  const table = node('table', 'diff-lines');
  table.setAttribute('aria-label', `Changes in ${path || 'file'}`);
  const segments = [];
  let oldLine = 1;
  let newLine = 1;
  for (const change of changes) {
    const lines = change.value.split('\n');
    if (lines.at(-1) === '') lines.pop();
    const kind = change.added ? 'added' : change.removed ? 'removed' : 'context';
    segments.push({ kind, lines, oldStart: oldLine, newStart: newLine });
    if (kind !== 'added') oldLine += lines.length;
    if (kind !== 'removed') newLine += lines.length;
  }
  const row = (segment, index) => {
    const { kind } = segment;
    const element = node('tr', kind);
    element.dataset.oldLine = kind === 'added' ? '' : String(segment.oldStart + index);
    element.dataset.newLine = kind === 'removed' ? '' : String(segment.newStart + index);
    element.append(
      node('td', 'line-number', kind === 'added' ? '' : segment.oldStart + index),
      node('td', 'line-number', kind === 'removed' ? '' : segment.newStart + index),
      node('td', 'diff-sign', kind === 'added' ? '+' : kind === 'removed' ? '−' : ' '),
      node('td', 'diff-code', segment.lines[index])
    );
    return element;
  };
  // The bar replaces the hidden lines. Each click opens the run and the run
  // is drawn again, so the bar always names what is still hidden. An edge
  // offers only the arrow that opens towards it: nothing can appear above a
  // block at the top of the file, nor below one at its end.
  const foldBar = (run, redraw) => {
    const bar = node('tr', 'diff-gap');
    const cell = node('td');
    cell.colSpan = 4;
    // The controls stay in the middle of what is visible, however far the
    // table is scrolled sideways (see .diff-fold-anchor).
    const anchor = node('div', 'diff-fold-anchor');
    const tools = node('div', 'diff-fold');
    tools.setAttribute('role', 'group');
    const open = (direction) => () => { expandRun(run, direction); redraw(); };
    const step = Math.min(STEP, run.hidden);
    if (run.head) {
      tools.append(iconButton('expandMore', `Expand ${step} lines down`, open('down'), { className: 'icon-action fold-step' }));
    }
    tools.append(iconButton('unfoldMore', `Expand all ${run.hidden} hidden lines`, open('all'), { className: 'icon-action fold-all', count: run.hidden }));
    if (run.tail) {
      tools.append(iconButton('expandLess', `Expand ${step} lines up`, open('up'), { className: 'icon-action fold-step' }));
    }
    anchor.append(tools);
    cell.append(anchor);
    bar.append(cell);
    return bar;
  };
  const contextRun = (segment, before, after) => {
    const body = node('tbody', 'diff-run');
    const run = foldRun(segment.lines.length, { before, after });
    const draw = () => {
      const rows = [];
      for (let line = 0; line < run.head; line += 1) rows.push(row(segment, line));
      if (run.hidden) rows.push(foldBar(run, draw));
      for (let line = run.length - run.tail; line < run.length; line += 1) rows.push(row(segment, line));
      body.replaceChildren(...rows);
    };
    draw();
    return body;
  };
  // Whether a change precedes and follows each run of unchanged lines, in
  // one pass each: a file may hold thousands of small changes.
  const beforeChange = [];
  const afterChange = [];
  let changed = false;
  for (const segment of segments) {
    beforeChange.push(changed);
    changed ||= segment.kind !== 'context';
  }
  changed = false;
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    afterChange[index] = changed;
    changed ||= segments[index].kind !== 'context';
  }
  for (const [index, segment] of segments.entries()) {
    if (segment.kind !== 'context') {
      const body = node('tbody');
      body.append(...segment.lines.map((_, line) => row(segment, line)));
      table.append(body);
      continue;
    }
    table.append(contextRun(segment, beforeChange[index], afterChange[index]));
  }
  const first = segments.find((segment) => segment.kind !== 'context');
  return { table, firstChangeLine: first ? (first.kind === 'added' ? first.newStart : first.oldStart) : 1 };
}

/**
 * One changed file: a header with the path and the file's actions, then its
 * rows.
 *
 * `actions` describes the header's buttons, so a caller that draws the header
 * elsewhere (the step row of a card that changed a single file) can place
 * them itself; `addAction` puts one more into the header.
 */
function createDiff(item, options = {}) {
  const post = options.post || (() => {});
  const before = item.oldText ?? '';
  const after = item.newText;
  const path = typeof item.path === 'string' ? item.path : '';
  const block = node('section', 'tool-diff');
  const actions = [];
  const buttons = node('span', 'result-actions');
  const addAction = (action) => {
    actions.push(action);
    buttons.append(iconButton(action.icon, action.label, action.run));
  };
  // Open File leads to the first changed line, which the rows decide.
  let firstChangeLine = 1;
  addAction({
    icon: 'difference',
    label: 'Open diff',
    run: () => post({ type: 'openDiff', path: path || 'change.txt', oldText: before, newText: after }),
  });
  addAction({
    icon: 'openInNew',
    label: 'Open File',
    run: () => post({ type: 'openFile', path, line: firstChangeLine }),
  });
  if (options.header !== false) {
    const toolbar = node('div', 'result-toolbar');
    toolbar.append(pathLabel(path, options.cwd), buttons);
    block.append(toolbar);
  }
  const changes = before.length + after.length <= 200000
    ? diffLines(before, after, { timeout: 100, maxEditLength: 5000 }) : null;
  if (!changes) {
    block.append(node('p', '', 'Large change — open the full diff in the editor.'));
    return { element: block, actions, addAction };
  }
  const { table, firstChangeLine: changed } = diffTable(changes, path);
  firstChangeLine = changed;
  const scroll = node('div', 'result-scroll');
  scroll.append(table);
  block.append(scroll);
  if (before && !before.endsWith('\n') || after && !after.endsWith('\n')) {
    block.append(node('small', '', 'No newline at end of ' + [before && !before.endsWith('\n') ? 'old file' : '', after && !after.endsWith('\n') ? 'new file' : ''].filter(Boolean).join(' and ')));
  }
  return { element: block, actions, addAction };
}

function image(item) {
  const block = node('figure', 'tool-image');
  const picture = node('img');
  picture.src = `data:${item.mimeType};base64,${item.data}`;
  picture.alt = item.name || 'Tool image';
  block.append(button('Zoom image', () => {
    const zoomed = block.classList.toggle('zoomed');
    block.querySelector('button').textContent = zoomed ? 'Fit image' : 'Zoom image';
  }));
  const scroll = node('div', 'result-scroll');
  scroll.append(picture);
  block.append(scroll);
  return block;
}

function data(value, depth = 0) {
  if (value === null || typeof value !== 'object') return node('span', '', stringify(value));
  if (depth >= 8) return text(stringify(value));
  if (Array.isArray(value) && value.length && value.every((row) => row && typeof row === 'object' && !Array.isArray(row))) {
    const columns = [...new Set(value.flatMap(Object.keys))];
    if (columns.length <= 20 && columns.every((key) => value.every((row) => row[key] === null || typeof row[key] !== 'object'))) {
      const scroll = node('div', 'result-scroll');
      const table = node('table', 'result-table');
      const head = node('thead');
      const header = node('tr');
      const body = node('tbody');
      const fill = (rows) => body.replaceChildren(...rows.slice(0, 1000).map((row) => {
        const tr = node('tr');
        tr.append(...columns.map((key) => node('td', '', row[key] == null ? '' : String(row[key]))));
        return tr;
      }));
      for (const key of columns) {
        const th = node('th');
        let ascending = false;
        th.append(button(key, () => {
          ascending = !ascending;
          for (const other of header.children) other.removeAttribute('aria-sort');
          th.setAttribute('aria-sort', ascending ? 'ascending' : 'descending');
          fill([...value].sort((a, b) => (ascending ? 1 : -1) * (typeof a[key] === 'number' && typeof b[key] === 'number'
            ? a[key] - b[key] : String(a[key] ?? '').localeCompare(String(b[key] ?? ''), undefined, { numeric: true }))));
        }));
        header.append(th);
      }
      head.append(header);
      table.append(head, body);
      fill(value);
      scroll.append(table);
      if (value.length > 1000) scroll.append(node('p', '', `Showing 1000 of ${value.length} rows`));
      return scroll;
    }
  }
  const tree = node('div', 'result-tree');
  for (const [key, child] of Object.entries(value).slice(0, 1000)) {
    const entry = node('details');
    entry.append(node('summary', '', `${key}: ${child && typeof child === 'object' ? Array.isArray(child) ? `[${child.length}]` : '{…}' : stringify(child)}`));
    if (child && typeof child === 'object') entry.append(data(child, depth + 1));
    tree.append(entry);
  }
  return tree;
}

function locations(value, post) {
  const list = node('div', 'result-locations');
  const groups = new Map();
  for (const item of value.items) {
    if (!item || typeof item.path !== 'string') continue;
    if (!groups.has(item.path)) {
      const group = node('section');
      group.append(node('strong', '', item.path));
      groups.set(item.path, group);
      list.append(group);
    }
    const line = Number(item.line) || 1;
    const row = node('div', 'result-location');
    row.append(button(`${line}${item.severity ? ` · ${item.severity}` : ''}`, () => post({ type: 'openFile', path: item.path, line, column: Number(item.column) || 1 })),
      node('pre', '', item.message || item.text || ''));
    groups.get(item.path).append(row);
  }
  return list;
}

/**
 * Draws whatever a tool returned into `root` and says whether it drew
 * anything. `options.cwd` makes paths in diff headers relative to the session
 * directory.
 */
function render(root, update, post, options = {}) {
  const result = document.createDocumentFragment();
  for (const item of Array.isArray(update.content) ? update.content : []) {
    if (!item) continue;
    const content = item.type === 'content' ? item.content : item;
    if (isDiffItem(item)) {
      result.append(createDiff(item, { post, cwd: options.cwd }).element);
    } else if (content?.type === 'image' && /^image\/(png|jpeg|gif|webp)$/.test(content.mimeType) && typeof content.data === 'string') {
      result.append(image(content));
    } else if (content?.type === 'text') result.append(text(content.text));
    else if (content?.type === 'resource' && typeof content.resource?.text === 'string') result.append(text(content.resource.text));
    else result.append(text(stringify(content)));
  }
  if (!result.childNodes.length && update.rawOutput !== undefined) {
    const value = update.rawOutput;
    if (value && ['search', 'diagnostics'].includes(value.type) && Array.isArray(value.items)) result.append(locations(value, post));
    else result.append(value && typeof value === 'object' ? data(value) : text(value));
  }
  root.replaceChildren(result);
  return root.childNodes.length > 0;
}

module.exports = { render, createDiff, isDiffItem, pathLabel };
