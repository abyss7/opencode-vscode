'use strict';

/**
 * @file How a tool call is drawn once its step row is expanded.
 *
 * A view owns the body of one tool card: it mounts the body once and fills it
 * on every update. Views are looked up by the tool's exact server name, so no
 * substring can give one tool another one's card; a tool without a view gets
 * the generic IN/OUT template.
 *
 * A view is:
 *   mount(card, ctx)            build the body once (`card.body`)
 *   render(card, update, ctx)   fill it for an update
 *   isEmpty(card)               whether the body has anything to show
 *   actions?(card, ctx)         the actions of the whole card, drawn in the
 *                               tray on its step row. An action that belongs
 *                               to one file belongs to that file's header.
 *   output?(card, text)         live output of a background command
 *
 * An action is `{ icon, label, run }`: the name of a glyph, the word a test
 * and a screen reader read, and what a click does.
 *
 * `ctx` is what the renderer provides: `post` to the host, the Artifacts
 * pane, the generic result renderer, the session directory, `nextArtifactId`.
 */

const { ioView } = require('./io');
const { editView } = require('./edit');
const { noneView } = require('./none');
const { iconButton } = require('../../icons');

// Tools that changed files in place share one card.
const VIEWS = { edit: editView, patch: editView, multiedit: editView };

function toolCardView(update) {
  const name = String((update && update.name) || '').toLowerCase();
  return Object.hasOwn(VIEWS, name) ? VIEWS[name] : ioView;
}

/**
 * The button of a card action. It is marked so the tray can drop the card's
 * buttons and keep the ones that are not the card's, such as Stop.
 */
function actionButton(action) {
  const element = iconButton(action.icon, action.label, action.run);
  element.dataset.cardAction = '';
  return element;
}

module.exports = { toolCardView, noneView, actionButton };
