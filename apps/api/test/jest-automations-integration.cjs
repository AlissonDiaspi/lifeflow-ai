const base = require('../jest.config.cjs');
module.exports = {
  ...base,
  rootDir: '..',
  testRegex: 'automations\\.integration-spec\\.ts$',
  testTimeout: 30000,
};
