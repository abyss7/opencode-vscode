'use strict';

/**
 * @file Icon glyphs for the webview: Material Symbols on their 24-unit grid
 * (Google, Apache License 2.0, https://fonts.google.com/icons), sized by the
 * CSS of the place they sit in.
 *
 * Like every inline icon in the webview a glyph is written as whole markup and
 * never queried back: the offline Node harness keeps `innerHTML` as plain
 * text, so nothing may depend on the parsed nodes.
 */

const ICONS = {
  // A sheet with a plus and a minus: the difference between two versions.
  difference: 'M18 23H4c-1.1 0-2-.9-2-2V7h2v14h14v2zM15 1H8C6.9 1 6.01 1.9 6.01 3L6 17c0 1.1.89 2 1.99 2H19c1.1 0 2-.9 2-2V7L15 1zM16.5 15h-6v-2h6v2zM16.5 9h-2v2h-2V9h-2V7h2V5h2v2h2V9z',
  // A chevron pointing up.
  expandLess: 'M12 8l-6 6 1.41 1.41L12 10.83l4.59 4.58L18 14z',
  // A chevron pointing down.
  expandMore: 'M16.59 8.59 12 13.17 7.41 8.59 6 10l6 6 6-6z',
  // An arrow leaving a frame: open outside of the transcript, in the editor.
  openInNew: 'M19 19H5V5h7V3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z',
  // Two chevrons pointing away from each other.
  unfoldMore: 'M12 5.83 15.17 9l1.41-1.41L12 3 7.41 7.59 8.83 9 12 5.83zm0 12.34L8.83 15l-1.41 1.41L12 21l4.59-4.59L15.17 15 12 18.17z',
};

function iconMarkup(name) {
  if (!Object.hasOwn(ICONS, name)) throw new Error(`Unknown icon: ${name}`);
  return `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="currentColor"><path d="${ICONS[name]}"/></svg>`;
}

/**
 * An icon-only button. Its name lives in `aria-label` (and `title`), so a test
 * and a screen reader see a word, never a glyph. A click never toggles the
 * `<summary>` or another disclosure the button may sit in.
 */
function iconButton(name, label, action, { className = 'icon-action', count } = {}) {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = className;
  element.setAttribute('aria-label', label);
  element.title = label;
  // The count is a number of lines, never text from a model.
  element.innerHTML = iconMarkup(name) + (count === undefined ? '' : `<span>${Number(count)}</span>`);
  element.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    action();
  });
  return element;
}

module.exports = { iconMarkup, iconButton };
