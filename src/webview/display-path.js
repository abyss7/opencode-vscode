'use strict';

/**
 * @file A path as shown in the webview: relative to the session directory
 * while inside it, untouched anywhere else. Pure string work, shared by the
 * step rows and the diff headers; the original stays available for tooltips
 * and for the host, which always receives the path as it was given.
 */

function displayPath(value, cwd = '') {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  const base = String(cwd || '').replace(/[\\/]+$/, '');
  if (base && text.startsWith(`${base}/`)) return text.slice(base.length + 1);
  if (base && text === base) return '.';
  return text;
}

module.exports = { displayPath };
