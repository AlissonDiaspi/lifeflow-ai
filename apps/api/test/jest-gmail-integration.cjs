const base = require('../jest.config.cjs');
module.exports = {
  ...base,
  rootDir: '..',
  testRegex: 'gmail-sync\\.integration-spec\\.ts$',
  testTimeout: 30000,
};
