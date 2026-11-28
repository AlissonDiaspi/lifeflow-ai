const base = require('../jest.config.cjs');
module.exports = { ...base, rootDir: '..', testRegex: '.*\\.e2e-spec\\.ts$', testTimeout: 30000 };
