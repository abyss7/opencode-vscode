'use strict';

/**
 * @file Which unchanged lines of a diff stay visible, and how a collapsed run
 * opens again. Pure arithmetic: the diff component in `tool-results.js` owns
 * the rows, this module owns the counts.
 */

const CONTEXT = 3; // unchanged lines kept next to each side of a change
const STEP = 20; // lines one click on the edge of a run reveals
const MIN_HIDDEN = 5; // a run that would hide less than this is shown in full

/**
 * Splits a run of `length` unchanged lines into a head and a tail that stay
 * visible and the `hidden` lines between them. `before` and `after` say
 * whether a change precedes or follows the run: the ends of a file keep no
 * context of their own, so everything there is hidden.
 */
function foldRun(length, { before = true, after = true } = {}) {
  const head = before ? Math.min(length, CONTEXT) : 0;
  const tail = after ? Math.min(length - head, CONTEXT) : 0;
  const hidden = length - head - tail;
  return hidden < MIN_HIDDEN
    ? { length, head, tail: length - head, hidden: 0 }
    : { length, head, tail, hidden };
}

/**
 * Opens a collapsed run and returns how many lines appeared: `down` reveals
 * the lines at the top edge of the hidden part, `up` the ones at its bottom
 * edge, `all` everything.
 */
function expandRun(run, direction) {
  const count = direction === 'all' ? run.hidden : Math.min(STEP, run.hidden);
  if (direction === 'down') run.head += count;
  else run.tail += count;
  run.hidden -= count;
  return count;
}

module.exports = { CONTEXT, STEP, MIN_HIDDEN, foldRun, expandRun };
