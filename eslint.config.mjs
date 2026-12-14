import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'public/**/*', 'src/**/*', '*.ts', '*.js', '*.mjs'],
  },
  {
    ...firebaseRulesPlugin.configs['flat/recommended'],
    files: ['**/*.rules'],
  },
];
