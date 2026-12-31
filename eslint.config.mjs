import stylistic from '@stylistic/eslint-plugin';
import tseslint from 'typescript-eslint';

export default [
    {
        files: ['src/**/*.ts'],
        languageOptions: {
            parser: tseslint.parser,
            ecmaVersion: 2015,
            sourceType: 'module'
        },
        plugins: {
            '@typescript-eslint': tseslint.plugin,
            '@stylistic': stylistic
        },
        rules: {
            '@typescript-eslint/naming-convention': 'warn',
            '@stylistic/semi': 'warn',
            'curly': 'warn',
            'eqeqeq': 'warn',
            'no-throw-literal': 'warn'
        }
    },
    {
        // the core and the storage have to stay testable without a window
        files: ['src/{core,storage}/**/*.ts', 'src/test/{core,storage}/**/*.ts'],
        rules: {
            'no-restricted-imports': ['error', 'vscode']
        }
    }
];
