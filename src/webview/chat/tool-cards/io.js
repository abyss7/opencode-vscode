'use strict';

/**
 * @file The default card view: the call's input and its result, each in a
 * labelled row (IN, OUT, FILES). Every tool without a view of its own gets
 * this one.
 */

const { el } = require('../dom');
const { toolInputText } = require('../tool-metadata');

function createToolRow(body, label) {
  const row = el('div', 'tool-row');
  row.hidden = true;
  const labelEl = el('div', 'tool-label', label);
  const contentEl = el('div', 'tool-content');
  row.appendChild(labelEl);
  row.appendChild(contentEl);
  body.appendChild(row);
  return { row, contentEl };
}

function setToolPre(row, text) {
  let pre = row.contentEl.querySelector('pre');
  if (!pre) {
    pre = el('pre');
    row.contentEl.appendChild(pre);
  }
  pre.textContent = text;
  row.row.hidden = false;
}

function renderLocations(card, locations, ctx) {
  const row = card.rows.files;
  if (!Array.isArray(locations) || locations.length === 0) return;
  let list = row.contentEl.querySelector('ul');
  if (!list) {
    list = el('ul', 'locations');
    row.contentEl.appendChild(list);
  }
  list.replaceChildren();
  for (const location of locations) {
    if (location && location.path) {
      const line = Number(location.line) || null;
      const label = line ? `${location.path}:${line}` : location.path;
      const item = el('li');
      const link = el('span', 'file-ref', label);
      link.title = label;
      link.dataset.file = location.path;
      if (line) link.dataset.line = String(line);
      item.appendChild(link);
      list.appendChild(item);
    }
  }
  row.row.hidden = list.children.length === 0;
  ctx.scheduleFileChecks();
}

function render(card, update, ctx) {
  const input = toolInputText(update);
  if (input) {
    card.inputText = input;
    setToolPre(card.rows.input, input);
  }
  if (Array.isArray(update.content) || update.rawOutput !== undefined) {
    const output = card.rows.output;
    output.row.hidden = !ctx.richText.renderToolResult(output.contentEl, update, ctx.post, { cwd: ctx.cwd() });
    for (const block of output.contentEl.querySelectorAll('.tool-image')) {
      ctx.artifacts.offer(
        {
          id: ctx.nextArtifactId('image'),
          title: 'Tool image',
          kind: 'image',
          dataUrl: block.querySelector('img').src,
          origin: { toolCallId: update.toolCallId },
        },
        block
      );
    }
  }
  renderLocations(card, update.locations, ctx);
}

module.exports = {
  ioView: {
    name: 'io',
    mount(card) {
      card.rows = {
        input: createToolRow(card.body, 'IN'),
        output: createToolRow(card.body, 'OUT'),
        files: createToolRow(card.body, 'FILES'),
      };
    },
    render,
    isEmpty: (card) => !Object.values(card.rows).some((row) => !row.row.hidden),
    // The output of a background command streams into the OUT row.
    output(card, text) {
      const row = card.rows.output;
      if (row.contentEl.textContent !== text) {
        row.contentEl.replaceChildren();
        setToolPre(row, text);
        card.backgroundOutput = text;
      }
    },
  },
};
