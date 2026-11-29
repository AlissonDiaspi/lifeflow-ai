const base=require('../jest.config.cjs');
module.exports={...base,rootDir:'..',testRegex:'tasks\\.integration-spec\\.ts$',testTimeout:30000};
