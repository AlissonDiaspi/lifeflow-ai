const base=require('../jest.config.cjs');
module.exports={...base,rootDir:'..',testRegex:'documents\\.integration-spec\\.ts$',testTimeout:30000};
