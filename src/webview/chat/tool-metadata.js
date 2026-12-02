'use strict';

/**
 * @file Pure tool-call, patch, thought-caption, and step-summary logic.
 *
 * Layer 0: completely independent of the DOM so step aggregation, path
 * deduplication, and activity captions can be reasoned about and tested in
 * pure Node.
 */

const { oneLine, prefixLine } = require('./format');
const { shortActivityCaption, scanThoughtCaption } = require('../../thought-caption');

function toolStatusLabel(status) {
  switch (status) {
    case 'pending':
      return 'pending';
    case 'in_progress':
      return 'running';
    case 'completed':
      return 'done';
    case 'failed':
      return 'failed';
    default:
      return status || '';
  }
}

function toolTitle(toolCall) {
  if (!toolCall) return 'tool';
  return toolCall.title || toolCall.name || toolCall.kind || 'tool';
}

/**
 * Normalise `rawInput` (sent as either an object or a JSON string over ACP)
 * into a plain object when possible.
 */
function toolInputObject(update) {
  const input = update && update.rawInput;
  if (!input) return null;
  if (typeof input === 'object' && !Array.isArray(input)) return input;
  if (typeof input === 'string') {
    const text = input.trim();
    if (!text.startsWith('{')) return null;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // Not JSON; fall through.
    }
  }
  return null;
}

function isSubagentTool(update) {
  const input = toolInputObject(update);
  if (!input) return false;
  return (
    typeof input.prompt === 'string' &&
    (typeof input.agent === 'string' || typeof input.description === 'string')
  );
}

function subagentLabel(update) {
  const input = toolInputObject(update);
  if (input) {
    if (typeof input.description === 'string' && input.description.trim()) {
      return input.description;
    }
    if (typeof input.agent === 'string' && input.agent.trim()) {
      return input.agent;
    }
  }
  return (update && update.title) || 'sub-agent';
}

function actionLabel(kind) {
  switch (kind) {
    case 'execute':
      return 'run';
    case 'read':
      return 'read';
    case 'edit':
      return 'edit';
    case 'write':
      return 'write';
    default:
      return kind || 'tool';
  }
}

function describeTool(update) {
  const input = update && update.rawInput;
  if (typeof input === 'string') return oneLine(input);
  if (input && typeof input === 'object') {
    if (typeof input.command === 'string') return oneLine(input.command);
    if (typeof input.path === 'string') return oneLine(input.path);
    if (typeof input.filePath === 'string') return oneLine(input.filePath);
    if (typeof input.pattern === 'string') {
      return oneLine(input.path ? `${input.pattern} in ${input.path}` : input.pattern);
    }
    if (typeof input.url === 'string') return oneLine(input.url);
  }
  const locations = update && update.locations;
  if (Array.isArray(locations) && locations[0] && locations[0].path) {
    return oneLine(locations[0].path);
  }
  return oneLine((update && (update.title || update.name || update.kind)) || 'tool');
}

function toolCommand(update) {
  const input = update && update.rawInput;
  if (input && typeof input.command === 'string') {
    const command = input.command.trim();
    if (command) return command;
  }
  return describeTool(update);
}

function toolInputText(update) {
  const input = update && update.rawInput;
  if (input === undefined || input === null || input === '') return '';
  if (typeof input === 'string') return input;
  if (typeof input === 'object' && Object.keys(input).length === 0) return '';
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}

function toolContentText(update) {
  const parts = [];
  if (Array.isArray(update.content)) {
    for (const item of update.content) {
      if (!item) continue;
      if (item.type === 'content' && item.content) {
        if (item.content.type === 'text' && typeof item.content.text === 'string') {
          parts.push(item.content.text);
        } else if (typeof item.content === 'string') {
          parts.push(item.content);
        }
      } else if (item.type === 'diff') {
        const path = item.path || 'diff';
        const before = typeof item.oldText === 'string' ? item.oldText : '';
        const after = typeof item.newText === 'string' ? item.newText : '';
        parts.push(`--- ${path}\n${before}\n+++ ${path}\n${after}`);
      } else if (item.type === 'text' && typeof item.text === 'string') {
        parts.push(item.text);
      }
    }
  }
  if (parts.length === 0 && update.rawOutput !== undefined) {
    try {
      parts.push(JSON.stringify(update.rawOutput, null, 2));
    } catch {
      // Ignore unserializable output.
    }
  }
  let text = parts.join('\n\n');
  text = text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
  if (text.length > 20000) text = text.slice(0, 20000) + '\n…';
  return text;
}

function permissionPatchOperations(input) {
  const text = input?.patchText;
  if (typeof text !== 'string') return [];
  const lines = text.trim().split(/\r?\n/);
  if (lines[0] !== '*** Begin Patch' || lines.at(-1) !== '*** End Patch') return [];
  const operations = [];
  let current;
  for (const line of lines.slice(1, -1)) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (header) {
      current = { action: { Add: 'Create', Update: 'Change', Delete: 'Delete' }[header[1]], path: header[2] };
      operations.push(current);
    } else if (line.startsWith('*** Move to: ') && current?.action === 'Change') {
      current.to = line.slice('*** Move to: '.length);
      current.action = 'Rename';
    }
  }
  return operations;
}

function permissionPathKey(file, cwd = '') {
  const text = String(file || '').replace(/\\/g, '/');
  const absolute = /^(?:\/|[a-z]:\/)/i.test(text) ? text : `${cwd || ''}/${text}`;
  const parts = [];
  for (const part of absolute.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  const key = parts.join('/');
  return /^[a-z]:\//i.test(absolute) ? key.toLowerCase() : key;
}

function toolFilePaths(card, cwd = '') {
  const update = card.activity || {};
  const input = toolInputObject(update) || {};
  let paths = permissionPatchOperations(input).map((operation) => operation.path);
  if (!paths.length) {
    paths = (Array.isArray(update.content) ? update.content : [])
      .filter((item) => item?.type === 'diff')
      .map((item) => item.path);
  }
  if (!paths.length) paths = [input.filePath || input.path];
  if (!paths.some((path) => typeof path === 'string' && path.trim())) {
    paths = (Array.isArray(update.locations) ? update.locations : []).map((location) => location?.path);
  }
  return paths
    .filter((path) => typeof path === 'string' && path.trim())
    .map((path) => permissionPathKey(path, cwd));
}

function summarizeTools(cards, cwd = '') {
  const files = { read: new Set(), edit: new Set(), write: new Set() };
  const calls = { read: 0, edit: 0, write: 0, execute: 0, search: 0, fetch: 0 };
  const unknownPaths = new Set();
  const statuses = { pending: 0, in_progress: 0, failed: 0, cancelled: 0 };
  let other = 0;
  for (const card of cards) {
    if (Object.hasOwn(statuses, card.statusValue)) statuses[card.statusValue] += 1;
    // Completed actions describe results; pending/failed actions are not successes.
    if (card.statusValue !== 'completed') continue;
    if (!Object.hasOwn(calls, card.kind)) {
      other += 1;
      continue;
    }
    calls[card.kind] += 1;
    if (files[card.kind]) {
      const paths = toolFilePaths(card, cwd);
      if (!paths.length) unknownPaths.add(card.kind);
      for (const path of paths) files[card.kind].add(path);
    }
  }
  const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;
  const metrics = [];
  for (const [kind, verb] of [['read', 'Read'], ['edit', 'Edited'], ['write', 'Wrote']]) {
    if (!calls[kind]) continue;
    metrics.push(`${verb} ${unknownPaths.has(kind) ? plural(calls[kind], 'time') : plural(files[kind].size, 'file')}`);
  }
  if (calls.execute) metrics.push(`Ran ${plural(calls.execute, 'command')}`);
  if (calls.search) metrics.push(`Searched ${plural(calls.search, 'time')}`);
  if (calls.fetch) metrics.push(`Fetched ${plural(calls.fetch, 'resource')}`);
  if (other) metrics.push(plural(other, 'other call'));
  const statusMetrics = Object.entries(statuses)
    .filter(([, count]) => count > 0)
    .map(([status, count]) => `${count} ${toolStatusLabel(status)}`);
  return { label: cards.length ? plural(cards.length, 'tool call') : 'Details', metrics, statusMetrics };
}

function toolActivityPurpose(activity, kind, labelText, detail) {
  const input = toolInputObject(activity) || {};
  const normalize = (value) =>
    String(value || '').replace(/[`'"…]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const targets = [detail, input.command, input.path, input.filePath, kind].map(normalize).filter(Boolean);
  for (const [index, value] of [input.description, labelText].entries()) {
    const caption = shortActivityCaption(value);
    if (!caption || (index === 1 && !/\s/.test(caption))) continue;
    const normalized = normalize(caption);
    const withoutAction = normalized.replace(
      /^(?:read(?:ing)?|edit(?:ing)?|run(?:ning)?|execute|executing|write|writing|search(?:ing)?|fetch(?:ing)?|tool|shell|bash|patch)(?:\s+(?:file|command))?[\s:—-]+/,
      ''
    );
    if (targets.some((target) => target === normalized || target === withoutAction)) continue;
    return caption;
  }
  return '';
}

function describeToolAction(card) {
  const update = card.activity;
  const kind = actionLabel(card.kind);
  const labelText = card.labelText || '';
  const text = card.subagent
    ? labelText
    : kind === 'run'
      ? prefixLine(toolCommand(update))
      : describeTool(update);
  const summary = toolActivityPurpose(update, card.kind, labelText, text);
  return { kind, text, summary };
}

// --- Step rows: an imperative caption and a hint ---------------------------

/**
 * Caption of a step row. A step is named after what it does ("Run command"),
 * never after its outcome or a count: the row keeps the same caption while it
 * runs, succeeds or fails, and the status chip carries the tense. Tools are
 * matched by their exact server name, so no substring can file `todowrite`
 * under edits or an MCP `search_issues` under web search.
 */
const TOOL_LABELS = {
  shell: 'Run command',
  bash: 'Run command',
  read: 'Read file',
  edit: 'Edit file',
  patch: 'Edit file',
  multiedit: 'Edit file',
  write: 'Write file',
  glob: 'Search files',
  grep: 'Search text',
  list: 'List directory',
  webfetch: 'Fetch URL',
  websearch: 'Search web',
  todowrite: 'Update todos',
  todoread: 'Read todos',
  question: 'Ask question',
  skill: 'Load skill',
  lsp: 'Run LSP',
};

// What the hint of the row is built from. A tool missing here (and any name
// outside TOOL_LABELS) is hinted with its own name.
const TOOL_HINTS = {
  shell: 'command',
  bash: 'command',
  read: 'files',
  edit: 'files',
  patch: 'files',
  multiedit: 'files',
  write: 'files',
  glob: 'pattern',
  grep: 'pattern',
  list: 'directory',
  webfetch: 'url',
  websearch: 'query',
  todowrite: 'todos',
  todoread: 'none',
  question: 'question',
  skill: 'skill',
  lsp: 'lsp',
};

// Permission cards and older histories carry a kind but no tool name.
const KIND_LABELS = {
  execute: 'Run command',
  read: 'Read file',
  edit: 'Edit file',
  write: 'Write file',
  fetch: 'Fetch URL',
};
const KIND_HINTS = {
  execute: 'command',
  read: 'files',
  edit: 'files',
  write: 'files',
  fetch: 'url',
};

const singleLine = (value) =>
  (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');

function toolStepLabel(update) {
  const name = singleLine(update && update.name).toLowerCase();
  // A named tool the list does not know stays "Run tool": guessing from its
  // kind would call an MCP `search_issues` a URL fetch.
  if (name) return TOOL_LABELS[name] || 'Run tool';
  return KIND_LABELS[update && update.kind] || 'Run tool';
}

/**
 * A path as shown in a row: relative to the session directory while inside
 * it, untouched anywhere else. The original stays available for the tooltip.
 */
function displayPath(value, cwd = '') {
  const text = singleLine(value);
  const base = String(cwd || '').replace(/[\\/]+$/, '');
  if (base && text.startsWith(`${base}/`)) return text.slice(base.length + 1);
  if (base && text === base) return '.';
  return text;
}

// Reserved words that open a compound command are summarised on their own;
// the ones that prefix a simple command are kept in front of it.
const SHELL_HEADS = new Set(['for', 'while', 'until', 'if', 'elif', 'case']);
const SHELL_PREFIXES = new Set(['then', 'do', 'else', '!', '{', '(', 'time']);
// Commands that only run another command: the hint names the command run.
const SHELL_WRAPPERS = new Set(['sudo', 'doas', 'env', 'command', 'exec', 'nohup', 'builtin']);
const SHELL_JOINS = {
  '&&': ' && ',
  '||': ' || ',
  '|&': ' |& ',
  '|': ' | ',
  '&': ' & ',
  ';': '; ',
  ';;': ';; ',
  '\n': '; ',
};
const SHELL_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SHELL_SEGMENT_LIMIT = 8;
const FULL_COMMAND_LIMIT = 400;
const TOOL_HINT_TOOLTIP_LIMIT = 600;

/**
 * Splits a command on its separators (`&&`, `||`, `;`, `|`, `&`, a newline),
 * leaving quoted text and `$(...)`/backtick substitutions whole. Each piece
 * carries the separator that ended it.
 */
function splitShellSegments(command) {
  const segments = [];
  let current = '';
  let quote = '';
  let substituted = false;
  let depth = 0;
  const cut = (separator) => {
    // A separator that ends nothing (line break after `&&`, trailing `;`)
    // is not a boundary of its own.
    if (current.trim()) segments.push({ text: current.trim(), separator });
    current = '';
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    const next = command[index + 1];
    if (quote) {
      current += char;
      if (char === '\\' && quote === '"' && next !== undefined) {
        current += next;
        index += 1;
      } else if (char === quote) quote = '';
    } else if (substituted) {
      current += char;
      if (char === '\\') {
        current += next ?? '';
        index += 1;
      } else if (char === '`') substituted = false;
    } else if (char === '\\') {
      // A backslash before a newline continues the line; it joins no command.
      if (next === '\n') {
        index += 1;
        continue;
      }
      current += char;
      if (next !== undefined) {
        current += next;
        index += 1;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
      current += char;
    } else if (char === '`') {
      substituted = true;
      current += char;
    } else if (char === '$' && next === '(') {
      depth += 1;
      current += char + next;
      index += 1;
    } else if (depth > 0) {
      if (char === ')') depth -= 1;
      current += char;
    } else {
      const pair = command.slice(index, index + 2);
      if (pair === '&&' || pair === '||' || pair === ';;' || pair === '|&') {
        cut(pair);
        index += 1;
      } else if (char === '&' && command[index - 1] !== '>' && next !== '>') {
        // `>&` and `&>` redirect output; only a lone `&` ends a command.
        cut('&');
      } else if (char === ';' || char === '|' || char === '\n') {
        cut(char);
      } else {
        current += char;
      }
    }
  }
  cut('');
  return segments;
}

/** One piece of a command, reduced to the words that say what runs. */
function abbreviateSegment(text) {
  // A heredoc body is not a command: the piece ends at its `<<`.
  const heredoc = /(?<!<)<<(?!<)/.exec(text);
  const tokens = (heredoc ? text.slice(0, heredoc.index) : text).trim().split(/\s+/);
  const ending = heredoc ? ' <<…' : '';
  if (!tokens[0]) return heredoc ? '<<…' : '';
  if (SHELL_HEADS.has(tokens[0])) return `${tokens[0]} ...${ending}`;
  const kept = [];
  let index = 0;
  while (tokens[index] !== undefined && SHELL_PREFIXES.has(tokens[index])) {
    kept.push(tokens[index]);
    index += 1;
  }
  // Environment assignments never name the command.
  while (tokens[index] !== undefined && SHELL_ASSIGNMENT.test(tokens[index])) index += 1;
  while (tokens[index] !== undefined && SHELL_WRAPPERS.has(tokens[index])) {
    kept.push(tokens[index]);
    index += 1;
    while (
      tokens[index] !== undefined &&
      (SHELL_ASSIGNMENT.test(tokens[index]) || tokens[index].startsWith('-'))
    ) {
      index += 1;
    }
  }
  if (tokens[index] !== undefined) {
    kept.push(tokens[index]);
    index += 1;
  }
  // Redirections (`2>&1`, `> out`, `&> log`) do not make a command "longer".
  const rest = tokens
    .slice(index)
    .filter((token) => token !== '|&' && !/^(?:\d+)?[<>]|^&>/.test(token));
  const skeleton = [kept.join(' '), rest.length ? '...' : ''].filter(Boolean).join(' ');
  return skeleton ? skeleton + ending : ending;
}

/**
 * The skeleton of a command: every simple command reduced to its first word,
 * joined by the original separators (`npm ... | tail ... && echo ...`).
 * Reserved words are kept, so a loop still reads as one
 * (`for ...; do node ...; done`).
 */
function commandSkeleton(command) {
  const parts = [];
  for (const segment of splitShellSegments(String(command || ''))) {
    const short = abbreviateSegment(segment.text);
    if (!short) continue;
    parts.push({ ...segment, short });
    // Everything after a heredoc operator is its body, not more commands.
    if (short.endsWith('<<…')) break;
  }
  const pieces = [];
  parts.slice(0, SHELL_SEGMENT_LIMIT).forEach((part, index) => {
    pieces.push(part.short);
    if (index < parts.length - 1) pieces.push(SHELL_JOINS[part.separator] || '; ');
    else if (part.separator === '&') pieces.push(' &');
  });
  if (parts.length > SHELL_SEGMENT_LIMIT) pieces.push(' …');
  return pieces.join('');
}

/**
 * Candidates for the hint of a command, most complete first. A command is
 * offered whole only when it is itself a single line: fitting a multi-line
 * script into one row would rewrite it anyway. The renderer shows the first
 * candidate that fits the row.
 */
function commandHintCandidates(command) {
  const text = String(command || '').trim();
  if (!text) return [];
  const candidates = [];
  if (!/[\r\n]/.test(text) && text.length <= FULL_COMMAND_LIMIT) candidates.push(text);
  const skeleton = commandSkeleton(text);
  if (skeleton && !candidates.includes(skeleton)) candidates.push(skeleton);
  return candidates;
}

/** Files a call reads or changes, for the row and for the tooltip. */
function toolFileTargets(update, cwd = '') {
  const input = toolInputObject(update) || {};
  const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : '');
  const raw = update && update.rawInput;
  const patchText =
    typeof input.patchText === 'string'
      ? input.patchText
      : typeof raw === 'string' && /^\s*\*\*\* Begin Patch/.test(raw)
        ? raw
        : '';
  const operations = permissionPatchOperations({ patchText });
  // A renamed file reads "old → new" in the tooltip.
  const notes = operations.map((operation) =>
    operation.to ? `${operation.path} → ${operation.to}` : operation.path
  );
  let paths = operations.map((operation) => operation.path);
  if (!paths.length) {
    paths = (Array.isArray(update && update.content) ? update.content : [])
      .filter((item) => item && item.type === 'diff')
      .map((item) => text(item.path));
  }
  if (!paths.length) paths = [text(input.filePath) || text(input.path)];
  if (!paths.length) {
    paths = (Array.isArray(update && update.locations) ? update.locations : []).map(
      (location) => text(location && location.path)
    );
  }
  const unique = [...new Set(paths.filter(Boolean))];
  return {
    paths: unique.map((path) => displayPath(path, cwd)),
    notes: notes.length ? notes : unique,
  };
}

/**
 * How a tool call is shown as a step row: an imperative `label`, `hints`
 * ordered most complete first (the renderer picks the first that fits) and
 * the `title` of a tooltip with what the row left out.
 */
function describeToolStep(card, cwd = '') {
  const update = (card && card.activity) || {};
  if (card && card.subagent) {
    return { label: 'Run sub-agent', hints: [singleLine(subagentLabel(update))].filter(Boolean), title: '' };
  }
  const input = toolInputObject(update) || {};
  const name = typeof update.name === 'string' ? update.name.trim() : '';
  const key = name.toLowerCase();
  const hint = Object.hasOwn(TOOL_HINTS, key)
    ? TOOL_HINTS[key]
    : key
      ? 'name'
      : KIND_HINTS[update.kind] || '';
  const notes = [];
  let label = toolStepLabel(update);
  let hints = [];
  if (hint === 'command') {
    // A raw string is the command itself unless it is the tool input as JSON.
    const raw = update.rawInput;
    const command = (
      typeof raw === 'string' && !/^\s*[[{]/.test(raw) ? raw : String(input.command || '')
    ).trim();
    hints = commandHintCandidates(command);
    if (singleLine(input.description)) notes.push(singleLine(input.description));
    if (command) notes.push(command);
  } else if (hint === 'files') {
    const targets = toolFileTargets(update, cwd);
    hints = [targets.paths.join(', ')].filter(Boolean);
    // One call can touch several files; the caption then says so.
    if (targets.paths.length > 1 && label.endsWith(' file')) label += 's';
    notes.push(...targets.notes);
  } else if (hint === 'pattern') {
    const pattern = singleLine(input.pattern);
    if (pattern) {
      const directory = displayPath(input.path, cwd);
      hints = [directory && directory !== '.' ? `${pattern} in ${directory}` : pattern];
    }
  } else if (hint === 'directory') {
    hints = [displayPath(input.path, cwd) || '.'];
  } else if (hint === 'url') {
    hints = [singleLine(input.url) || singleLine(input.query) || singleLine(input.pattern)].filter(
      Boolean
    );
  } else if (hint === 'query') {
    hints = [singleLine(input.query)].filter(Boolean);
  } else if (hint === 'question') {
    const first = Array.isArray(input.questions) ? input.questions[0] : null;
    hints = [
      singleLine(first && typeof first === 'object' ? first.question || first.header : first),
    ].filter(Boolean);
  } else if (hint === 'skill') {
    hints = [singleLine(input.name)].filter(Boolean);
  } else if (hint === 'lsp') {
    hints = [[singleLine(input.action), displayPath(input.filePath, cwd)].filter(Boolean).join(' ')].filter(
      Boolean
    );
  } else if (hint === 'todos') {
    const todos = Array.isArray(input.todos) ? input.todos : [];
    const done = todos.filter((todo) => todo && todo.status === 'completed').length;
    if (todos.length) hints = [`${done} of ${todos.length} done`];
  } else if (hint === 'name') {
    hints = [name];
  }
  if (!notes.length) {
    // Everything else keeps its arguments one hover away.
    const args = toolInputText(update);
    if (args && args !== '{}') {
      notes.push(args.length > TOOL_HINT_TOOLTIP_LIMIT ? `${args.slice(0, TOOL_HINT_TOOLTIP_LIMIT)}\n…` : args);
    }
  }
  return { label, hints, title: notes.join('\n') };
}

function noTextAnswer(stopReason) {
  switch (stopReason) {
    case 'cancelled':
      return 'The turn was stopped before the model wrote an answer.';
    case 'max_tokens':
      return 'The model reached its output limit before writing an answer.';
    case 'refusal':
      return 'The model refused to answer.';
    case 'error':
      return 'The turn failed before the model wrote an answer.';
    default:
      return stopReason
        ? `No answer from the model (stop reason: ${stopReason}).`
        : 'No answer from the model.';
  }
}

/**
 * How a turn ended, read from the `idle` message the server appends after it.
 * Only an ending that differs from a finished answer is worth a marker, so
 * `succeeded` and unknown outcomes produce none.
 */
function turnOutcomeNotice(outcome, error) {
  if (outcome === 'failed') {
    const raw = typeof error === 'string' ? error : error && error.message;
    const message = typeof raw === 'string' ? raw.trim() : '';
    return { outcome, text: message ? `Turn failed: ${message}` : 'The turn failed.' };
  }
  if (outcome === 'interrupted') return { outcome, text: 'Turn interrupted.' };
  return null;
}

function nativeImages(files) {
  return (files || []).flatMap((file) => {
    const uri =
      file.uri ||
      (/^image\/(png|jpeg|gif|webp)$/.test(file.mime || '') && typeof file.data === 'string'
        ? `data:${file.mime};base64,${file.data}`
        : '');
    return /^data:image\/(png|jpeg|gif|webp);base64,/.test(uri)
      ? [{ dataUrl: uri, name: file.name }]
      : [];
  });
}

module.exports = {
  toolStatusLabel,
  toolTitle,
  toolInputObject,
  isSubagentTool,
  subagentLabel,
  actionLabel,
  describeTool,
  toolCommand,
  toolInputText,
  toolContentText,
  permissionPatchOperations,
  permissionPathKey,
  toolFilePaths,
  summarizeTools,
  shortActivityCaption,
  scanThoughtCaption,
  toolActivityPurpose,
  describeToolAction,
  toolStepLabel,
  displayPath,
  commandSkeleton,
  commandHintCandidates,
  describeToolStep,
  noTextAnswer,
  turnOutcomeNotice,
  nativeImages,
};
