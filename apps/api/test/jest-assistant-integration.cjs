const base = require('../jest.config.cjs');
module.exports = { ...base, rootDir: '..', testRegex: 'assistant\\.integration-spec\\.ts$', testTimeout: 30000 };
