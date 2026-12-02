'use strict';

/**
 * @file A sub-agent call: one compact row whose body never opens. Its prompt
 * and output stay out of the transcript.
 */

module.exports = {
  noneView: {
    name: 'none',
    mount() {},
    render() {},
    isEmpty: () => true,
  },
};
