
/** @type {import('jest').Config} */
module.exports = {
  rootDir: '.',

  testEnvironment: 'node',

  testRegex: '.*\\.spec\\.ts$',

  moduleFileExtensions: ['ts', 'js', 'json'],

  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },

  transform: {
    '^.+\\.tsx?$': [
      'ts-jest',
      {
        tsconfig: {
          target: 'ES2022',
          module: 'CommonJS',
          moduleResolution: 'Node',
          resolvePackageJsonExports: false,
          resolvePackageJsonImports: false,
          esModuleInterop: true,
        },
      },
    ],

    '^.+\\.jsx?$': [
      'ts-jest',
      {
        tsconfig: {
          target: 'ES2022',
          module: 'CommonJS',
          moduleResolution: 'Node',
          resolvePackageJsonExports: false,
          resolvePackageJsonImports: false,
          esModuleInterop: true,
          allowJs: true,
        },
      },
    ],
  },

  transformIgnorePatterns: [
    '<rootDir>/../../node_modules/.pnpm/(?!(?:@nestjs\\+jwt)@)',
    '<rootDir>/node_modules/(?!@nestjs/jwt/)',
  ],

  collectCoverageFrom: [
    'src/**/*.(t|j)s',
    '!src/**/*.spec.ts',
  ],

  coverageDirectory: 'coverage',

  clearMocks: true,
};
