import { antfu } from '@antfu/eslint-config'

export default antfu(
  {
    antislop: true,
  },
  {
    name: 'sunebi/override',
    files: ['**/*.ts'],
    rules: {
      // The upstream code patches pi with long functions and mocks it with chained casts.
      'slop/no-chained-type-assertions': 'off',
      'sonarjs/cognitive-complexity': 'off',
    },
  },
)
