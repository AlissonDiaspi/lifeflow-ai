const base=require('../jest.config.cjs');
module.exports={...base,rootDir:'..',testRegex:'security\\.integration-spec\\.ts$',testTimeout:30000};
