const base=require('../jest.config.cjs');
module.exports={...base,rootDir:'..',testRegex:'memory\\.integration-spec\\.ts$',testTimeout:30000};
