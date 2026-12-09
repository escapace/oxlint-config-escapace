/*
 * `escapace/relative-import-extensions`: a relative import names the file
 * TypeScript resolves it to. TypeScript sources are named by their own
 * extension (`./b.ts`, the default) or, with `{ extension: 'js' }`, by their
 * output extension (`./b.js`). Declaration files are named by their runtime
 * extension (`./types.js` for `types.d.ts`), as TypeScript's auto-import names
 * them; every other file by its own extension (`./data.json`, a real `./b.js`).
 *
 * Resolution follows TypeScript's bundler order on the file system, without a
 * type checker. A path that resolves to nothing is left to TypeScript. The fix
 * edits only the extension in the author's text, or appends `.ext` or
 * `/index.ext`, so it names the same file TypeScript already resolved.
 *
 * Nothing is cached between files: Oxlint's language server keeps the plugin
 * loaded, and a cached directory would hide files added or removed since. A
 * path that already ends in its final extension needs no file-system access.
 */
import { statSync } from 'node:fs'
import path from 'node:path'
import type { Rule } from 'eslint'
import { isRecord } from '../../../utilities/is-record.ts'

/** How TypeScript sources are named: by their own extension, or by the one they compile to. */
export type ImportExtension = 'js' | 'ts'

/** What a path is on disk, if anything. */
export type PathKind = 'directory' | 'file' | undefined

// A written JavaScript extension: the files TypeScript tries before the file itself.
const SUBSTITUTES: Readonly<Record<string, readonly string[]>> = {
  '.cjs': ['.cts', '.d.cts'],
  '.js': ['.ts', '.tsx', '.d.ts'],
  '.jsx': ['.tsx', '.d.ts'],
  '.mjs': ['.mts', '.d.mts'],
}

// Extensions TypeScript appends to an extensionless path or to `index`, in its order.
const APPENDED: readonly string[] = ['.ts', '.tsx', '.d.ts', '.js', '.jsx']

// How a resolved file is named; an extension not listed keeps its own name.
const NAMES: Readonly<Record<ImportExtension, Readonly<Record<string, string>>>> = {
  js: {
    '.cts': '.cjs',
    '.d.cts': '.cjs',
    '.d.mts': '.mjs',
    '.d.ts': '.js',
    '.mts': '.mjs',
    '.ts': '.js',
    '.tsx': '.js',
  },
  ts: { '.d.cts': '.cjs', '.d.mts': '.mjs', '.d.ts': '.js' },
}

// Written extensions that are already final, whatever the path resolves to.
const FINAL: Readonly<Record<ImportExtension, RegExp>> = {
  js: /\.[cm]?js(?:[#?]|$)/u,
  ts: /(?<!\.d)\.(?:[cm]?ts|tsx)(?:[#?]|$)/u,
}

const DECLARATION = /\.d\.[cm]?ts$/u
const QUERY_OR_HASH = /[#?]/u
const RELATIVE = /^\.\.?(?:\/|$)/u

/** The extension of the last path segment, counting `.d.ts` and its variants as one; none for `..` or `.config`. */
const extensionOf = (base: string): string =>
  DECLARATION.exec(base)?.[0] ?? path.posix.extname(base)

export interface ExpectedSpecifier {
  /** The absolute path of the file TypeScript resolves the import to. */
  file: string
  specifier: string
}

/**
 * The specifier `specifier` should be, written in `importer`, and the file it
 * resolves to; `undefined` when it is right or names nothing `kindOf` finds.
 * `kindOf` answers for absolute paths: the rule passes a `statSync` lookup,
 * the tests an in-memory tree.
 */
export const expectedSpecifier = (
  specifier: string,
  importer: string,
  extension: ImportExtension,
  kindOf: (absolutePath: string) => PathKind,
): ExpectedSpecifier | undefined => {
  if (FINAL[extension].test(specifier)) {
    return undefined
  }

  // a query or hash is not part of the path (Node and bundlers read specifiers as URLs)
  const cut = specifier.search(QUERY_OR_HASH)
  const base = cut === -1 ? specifier : specifier.slice(0, cut)
  const suffix = cut === -1 ? '' : specifier.slice(cut)
  const absolute = path.resolve(path.dirname(importer), base)
  const name = (stem: string, resolved: string, file: string): ExpectedSpecifier | undefined => {
    const wanted = `${stem}${NAMES[extension][resolved] ?? resolved}${suffix}`

    return wanted === specifier ? undefined : { file, specifier: wanted }
  }
  const directoryOnly = base === '.' || base === '..' || base.endsWith('/')

  if (!directoryOnly) {
    const written = extensionOf(base)
    const stem = base.slice(0, base.length - written.length)
    const absoluteStem = absolute.slice(0, absolute.length - written.length)

    for (const candidate of SUBSTITUTES[written] ?? []) {
      if (kindOf(absoluteStem + candidate) === 'file') {
        return name(stem, candidate, absoluteStem + candidate)
      }
    }

    const own = kindOf(absolute)

    if (own === 'file') {
      return name(stem, written, absolute)
    }

    // a JavaScript, TypeScript or declaration file named outright but missing: TypeScript reports it
    if (SUBSTITUTES[written] !== undefined || NAMES.js[written] !== undefined) {
      return undefined
    }

    // no extension, or one TypeScript doesn't know (`./user.service`): append, as TypeScript does
    for (const candidate of APPENDED) {
      if (kindOf(absolute + candidate) === 'file') {
        return name(base, candidate, absolute + candidate)
      }
    }

    if (own !== 'directory') {
      return undefined
    }
  }

  const directory = base.endsWith('/') ? base : `${base}/`

  for (const candidate of APPENDED) {
    const index = path.join(absolute, `index${candidate}`)

    if (kindOf(index) === 'file') {
      return name(`${directory}index`, candidate, index)
    }
  }

  return undefined
}

const pathKind = (absolutePath: string): PathKind => {
  const stats = statSync(absolutePath, { throwIfNoEntry: false })

  if (stats === undefined) {
    return undefined
  }

  return stats.isDirectory() ? 'directory' : 'file'
}

interface Specifier {
  /** Offsets of the text between the quotes or backticks. */
  end: number
  start: number
  value: string
}

/** The module specifier a string literal or a template literal without `${}` spells, if `node` is one. */
const specifierOf = (node: unknown): Specifier | undefined => {
  if (!isRecord(node) || !Array.isArray(node.range)) {
    return undefined
  }

  const from: unknown = node.range[0]
  const to: unknown = node.range[1]

  if (typeof from !== 'number' || typeof to !== 'number') {
    return undefined
  }

  if (node.type === 'Literal' && typeof node.value === 'string') {
    return { end: to - 1, start: from + 1, value: node.value }
  }

  if (
    node.type === 'TemplateLiteral' &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0 &&
    Array.isArray(node.quasis)
  ) {
    const quasi: unknown = node.quasis[0]

    if (isRecord(quasi) && isRecord(quasi.value) && typeof quasi.value.cooked === 'string') {
      return { end: to - 1, start: from + 1, value: quasi.value.cooked }
    }
  }

  return undefined
}

const property = (node: unknown, key: string): unknown => (isRecord(node) ? node[key] : undefined)

export const relativeImportExtensions: Rule.RuleModule = {
  meta: {
    docs: {
      description: 'Relative imports must name the file TypeScript resolves them to',
    },
    fixable: 'code',
    messages: {
      name: "'{{specifier}}' resolves to {{file}}; write '{{expected}}'.",
    },
    schema: [
      {
        additionalProperties: false,
        properties: { extension: { enum: ['ts', 'js'] } },
        type: 'object',
      },
    ],
    type: 'problem',
  },
  create(context) {
    const importer = context.filename

    // an unsaved buffer or standard input has no place on disk to resolve from
    if (!path.isAbsolute(importer)) {
      return {}
    }

    const option: unknown = property(context.options[0], 'extension')
    const extension: ImportExtension = option === 'js' ? 'js' : 'ts'
    const { sourceCode } = context

    const check = (node: unknown): void => {
      const specifier = specifierOf(node)

      if (specifier === undefined || !RELATIVE.test(specifier.value)) {
        return
      }

      const expected = expectedSpecifier(specifier.value, importer, extension, pathKind)

      if (expected === undefined) {
        return
      }

      // an escape sequence makes the source text differ from the value; replacing it would drop the escape
      const verbatim = sourceCode.text.slice(specifier.start, specifier.end) === specifier.value

      context.report({
        data: {
          expected: expected.specifier,
          file: path.relative(path.dirname(importer), expected.file).split(path.sep).join('/'),
          specifier: specifier.value,
        },
        loc: {
          end: sourceCode.getLocFromIndex(specifier.end + 1),
          start: sourceCode.getLocFromIndex(specifier.start - 1),
        },
        messageId: 'name',
        ...(verbatim
          ? {
              fix: (fixer: Rule.RuleFixer) =>
                fixer.replaceTextRange([specifier.start, specifier.end], expected.specifier),
            }
          : {}),
      })
    }

    return {
      ExportAllDeclaration: (node: unknown) => check(property(node, 'source')),
      ExportNamedDeclaration: (node: unknown) => check(property(node, 'source')),
      ImportDeclaration: (node: unknown) => check(property(node, 'source')),
      ImportExpression: (node: unknown) => check(property(node, 'source')),
      // `import x = require('./x')`
      TSExternalModuleReference: (node: unknown) => check(property(node, 'expression')),
      // `import('./x')` in a type
      TSImportType: (node: unknown) => check(property(node, 'source')),
      // `declare module './x'`; an identifier-named module is not a specifier
      TSModuleDeclaration: (node: unknown) => check(property(node, 'id')),
    }
  },
}
