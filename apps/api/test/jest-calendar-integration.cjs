const base=require('../jest.config.cjs');
module.exports={...base,rootDir:'..',testRegex:'calendar\\.integration-spec\\.ts$',testTimeout:30000};
