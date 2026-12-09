import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import typescriptParser from '@typescript-eslint/parser'
import { Linter } from 'eslint'
import { afterAll, describe, expect, it } from 'vitest'
import {
  expectedSpecifier,
  type ImportExtension,
  type PathKind,
  relativeImportExtensions,
} from '../src/engines/oxlint/escapace/relative-import-extensions.ts'

// An in-memory project: files listed by path, directories implied by them.
const root = path.resolve('/project')
const files = [
  'src/t1.ts',
  'src/t2.tsx',
  'src/t3.d.ts',
  'src/t4.d.ts',
  'src/t4.js',
  'src/t5.js',
  'src/t5.d.ts',
  'src/t6.ts',
  'src/t6/index.ts',
  'src/t7/index.ts',
  'src/t8/index.js',
  'src/t8/index.d.ts',
  'src/a.service.ts',
  'src/m.mts',
  'src/c.cts',
  'src/x.tsx',
  'src/both.ts',
  'src/both.js',
  'src/data.json',
  'src/index.ts',
  'src/sub/index.ts',
  'src/types.d.mts',
  'src/assets/logo.svg',
  'src/.config.ts',
]
const tree = new Map<string, PathKind>()

for (const file of files) {
  const absolute = path.join(root, file)
  tree.set(absolute, 'file')

  for (
    let directory = path.dirname(absolute);
    directory !== root;
    directory = path.dirname(directory)
  ) {
    tree.set(directory, 'directory')
  }
}

const importer = path.join(root, 'src/main.ts')
const expected = (specifier: string, extension: ImportExtension, from = importer): string =>
  expectedSpecifier(specifier, from, extension, (absolute) => tree.get(absolute))?.specifier ??
  specifier

// [written, ts mode, js mode]
const matrix: Array<[string, string, string]> = [
  // no extension: TypeScript's order, .ts before .tsx, .d.ts, .js and .jsx
  ['./t1', './t1.ts', './t1.js'],
  ['./t2', './t2.tsx', './t2.js'],
  ['./t3', './t3.js', './t3.js'],
  ['./t4', './t4.js', './t4.js'],
  ['./t5', './t5.js', './t5.js'],
  // a file wins over a directory of the same name
  ['./t6', './t6.ts', './t6.js'],
  ['./t7', './t7/index.ts', './t7/index.js'],
  ['./t8', './t8/index.js', './t8/index.js'],
  ['./t7/', './t7/index.ts', './t7/index.js'],
  ['.', './index.ts', './index.js'],
  ['./sub/..', './sub/../index.ts', './sub/../index.js'],
  ['./sub/../../src', './sub/../../src/index.ts', './sub/../../src/index.js'],
  // a leading dot starts a name, not an extension
  ['./.config', './.config.ts', './.config.js'],
  // an extension TypeScript doesn't know is part of the name
  ['./a.service', './a.service.ts', './a.service.js'],
  // the author's path is kept; only the extension changes
  ['./sub/../t1', './sub/../t1.ts', './sub/../t1.js'],
  // a JavaScript extension: TypeScript tries the sources first
  ['./t1.js', './t1.ts', './t1.js'],
  ['./both.js', './both.ts', './both.js'],
  ['./t5.js', './t5.js', './t5.js'],
  ['./m.mjs', './m.mts', './m.mjs'],
  ['./c.cjs', './c.cts', './c.cjs'],
  ['./x.jsx', './x.tsx', './x.js'],
  ['./types.mjs', './types.mjs', './types.mjs'],
  // named outright
  ['./t1.ts', './t1.ts', './t1.js'],
  ['./m.mts', './m.mts', './m.mjs'],
  ['./t3.d.ts', './t3.js', './t3.js'],
  ['./types.d.mts', './types.mjs', './types.mjs'],
  ['./data.json', './data.json', './data.json'],
  // a query or hash stays as written
  ['./t1?raw', './t1.ts?raw', './t1.js?raw'],
  ['./t1#fragment', './t1.ts#fragment', './t1.js#fragment'],
  // nothing to resolve: left to TypeScript
  ['./missing', './missing', './missing'],
  ['./missing.js', './missing.js', './missing.js'],
  ['./missing.ts', './missing.ts', './missing.ts'],
  ['./data', './data', './data'],
  // a directory without an index file
  ['./assets', './assets', './assets'],
  ['./assets/', './assets/', './assets/'],
]

describe('expectedSpecifier', () => {
  it.each(matrix)('%s → %s (ts) and %s (js)', (written, ts, js) => {
    expect(expected(written, 'ts')).toBe(ts)
    expect(expected(written, 'js')).toBe(js)
  })

  it('resolves upward paths and reports the file it resolved', () => {
    const from = path.join(root, 'src/sub/deep.ts')
    expect(expected('..', 'ts', from)).toBe('../index.ts')
    expect(expected('../', 'ts', from)).toBe('../index.ts')
    expect(expected('../t7', 'ts', from)).toBe('../t7/index.ts')
    expect(expected('../..', 'ts', path.join(root, 'src/sub/inner/file.ts'))).toBe('../../index.ts')
    expect(expectedSpecifier('./t3', importer, 'ts', (absolute) => tree.get(absolute))?.file).toBe(
      path.join(root, 'src/t3.d.ts'),
    )
  })

  it('needs no file-system access for a specifier that already ends in its final extension', () => {
    const lookups: string[] = []
    const record = (absolute: string): PathKind => {
      lookups.push(absolute)

      return tree.get(absolute)
    }
    expectedSpecifier('./t1.ts', importer, 'ts', record)
    expectedSpecifier('./t7/index.tsx?raw', importer, 'ts', record)
    expectedSpecifier('./t1.js', importer, 'js', record)
    expectedSpecifier('./m.mjs#x', importer, 'js', record)
    expect(lookups).toEqual([])
  })
})

// The rule through ESLint, on files written to disk.
const scratch = mkdtempSync(path.join(tmpdir(), 'esclint-relative-import-extensions-'))

afterAll(() => {
  rmSync(scratch, { force: true, recursive: true })
})

const write = (file: string, content: string): string => {
  const absolute = path.join(scratch, file)
  mkdirSync(path.dirname(absolute), { recursive: true })
  writeFileSync(absolute, content)

  return absolute
}

write('src/t1.ts', 'export const t1 = 1\nexport type T = number\n')
write('src/t6.ts', 'export interface Augmented { a: 1 }\n')
write('src/t7/index.ts', 'export const t7 = 7\n')

// flat config matches `files` against paths relative to cwd
const linter = new Linter({ configType: 'flat', cwd: scratch })
const configuration = (options: unknown[]): Linter.Config[] => [
  {
    files: ['**/*.ts'],
    languageOptions: { parser: typescriptParser },
    plugins: { escapace: { rules: { 'relative-import-extensions': relativeImportExtensions } } },
    rules: { 'escapace/relative-import-extensions': ['error', ...options] },
  },
]

const source = [
  "import { t1 } from './t1'",
  "export * from './t1'",
  "export { t7 } from './t7'",
  "export type T = import('./t1').T",
  "import t1Module = require('./t1')",
  "declare module './t6' { interface Augmented { b: 2 } }",
  'export const dynamic = () => import(`./t1`)',
  "export const computed = (name: string) => import('./t' + name)",
  "import raw from './t1?raw'",
  "import packaged from 'node:path'",
  "declare module 'ambient' {}",
  'export const used = [t1, t1Module, raw, packaged]',
  '',
].join('\n')

describe('escapace/relative-import-extensions', () => {
  const main = write('src/main.ts', source)

  it('reports every import form with the file it resolves to', () => {
    const messages = linter
      .verify(source, configuration([]), main)
      .map((message) => `${message.line}:${message.column} ${message.message}`)
    expect(messages).toEqual([
      "1:20 './t1' resolves to t1.ts; write './t1.ts'.",
      "2:15 './t1' resolves to t1.ts; write './t1.ts'.",
      "3:20 './t7' resolves to t7/index.ts; write './t7/index.ts'.",
      "4:24 './t1' resolves to t1.ts; write './t1.ts'.",
      "5:27 './t1' resolves to t1.ts; write './t1.ts'.",
      "6:16 './t6' resolves to t6.ts; write './t6.ts'.",
      "7:37 './t1' resolves to t1.ts; write './t1.ts'.",
      "9:17 './t1?raw' resolves to t1.ts; write './t1.ts?raw'.",
    ])
  })

  it('fixes only the specifier text, in either mode', () => {
    const fixed = linter.verifyAndFix(source, configuration([]), main).output
    expect(fixed).toBe(
      source
        .replaceAll("'./t1'", "'./t1.ts'")
        .replace("'./t7'", "'./t7/index.ts'")
        .replace("'./t6'", "'./t6.ts'")
        .replace('`./t1`', '`./t1.ts`')
        .replace("'./t1?raw'", "'./t1.ts?raw'"),
    )
    const js = linter.verifyAndFix(fixed, configuration([{ extension: 'js' }]), main).output
    expect(js).toBe(
      fixed
        .replaceAll('./t1.ts', './t1.js')
        .replace('./t7/index.ts', './t7/index.js')
        .replace('./t6.ts', './t6.js'),
    )
  })

  it('reports a specifier with an escape sequence without fixing it', () => {
    const escaped = "import { t1 } from './\\u0074\\u0031'\nexport { t1 }\n"
    const result = linter.verifyAndFix(escaped, configuration([]), main)
    expect(result.output).toBe(escaped)
    expect(result.messages.map((message) => message.message)).toEqual([
      "'./t1' resolves to t1.ts; write './t1.ts'.",
    ])
  })

  it('skips a file with no place on disk', () => {
    expect(linter.verify(source, configuration([]), 'main.ts')).toEqual([])
  })
})
