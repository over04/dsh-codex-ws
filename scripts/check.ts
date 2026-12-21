import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, extname, isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const load = (path: string) => readFileSync(resolve(root, path), 'utf8')
const fail = (rule: string, path: string, detail: string): never => { throw Error(rule + ' ' + path + ': ' + detail) }
const manifest = JSON.parse(load('package.json'))
const lock = JSON.parse(load('package-lock.json'))
for (const field of ['name', 'version'] as const) {
  if (typeof manifest[field] !== 'string' || lock[field] !== manifest[field] || lock.packages?.['']?.[field] !== manifest[field]) {
    fail('DSH001', 'package-lock.json', 'root ' + field + ' must match package.json')
  }
}
if (!manifest.engines?.dsh || lock.packages[''].engines?.dsh !== manifest.engines.dsh) {
  fail('DSH001', 'package-lock.json', 'engines.dsh must match package.json')
}
const { name } = manifest
const patch = manifest.dsh?.bundle?.patch
const screenshots: unknown = JSON.parse(load('screenshots.json'))
if (!Array.isArray(screenshots) || !screenshots.length) throw Error('Missing screenshots')
const required = [
  patch, manifest.exports?.['.'], manifest.exports?.['./client'], manifest.exports?.['./icon'],
  './locale/en.json', './locale/zh.json', './screenshots.json', ...screenshots.map((file: unknown) => {
    if (typeof file !== 'string' || !/^docs\/screenshots\/[\w-]+\.webp$/.test(file) ||
        !load('README.md').includes('src="' + file + '"')) throw Error('Invalid or unreferenced screenshot')
    return './' + file
  }),
]
for (const file of required) {
  if (typeof file !== 'string' || !file.startsWith('./') || relative(root, resolve(root, file)).split(/[\\/]/).includes('..') || !existsSync(resolve(root, file))) {
    fail('DSH002', 'package.json', 'missing or invalid runtime file: ' + String(file))
  }
}
for (const workflow of ['bump', 'dev-build', 'pr', 'release']) {
  const file = '.github/workflows/' + workflow + '.yml'
  const runtime = load(file).match(/runtime: '([^']+)'/)?.[1].split(',') ?? []
  for (const path of [...required, './package.json', './package-lock.json']) {
    if (!runtime.includes(path.slice(2))) fail('DSH002', file, 'missing runtime file: ' + path)
  }
}
const values = [...load(patch).matchAll(/^\s*(?:-\s+)?(id|name):\s*([^\n]+)$/gm)].map((match) => match[2].trim().replace(/^(['"])(.*)\1$/, '$2'))
// Retain the original Cordis id so saved plugin settings keep working.
if (values.length !== 2 || values[0] !== 'codex-ws' || values[1] !== name) fail('DSH003', patch, 'unexpected Cordis id or package name')
if (!JSON.parse(load('tsconfig.json')).compilerOptions?.strict) fail('DSH004', 'tsconfig.json', 'enable strict TypeScript')
if (!manifest.scripts?.test) fail('DSH005', 'package.json', 'add npm test')

const documents = ['README.md', 'AGENTS.md', '.agents/workflow.md', '.agents/development.md', 'docs/compatibility.md']
for (const file of documents) {
  for (const link of load(file).matchAll(/\]\(<?([^\s>)]+)>?\)/g)) {
    const target = link[1].split('#')[0]
    if (!target || /^[a-z]+:/i.test(target) || isAbsolute(target) || !extname(target)) continue
    if (!existsSync(resolve(root, dirname(file), decodeURIComponent(target)))) fail('DSH006', file, 'broken local link: ' + target)
  }
}
if (name !== 'dsh-plugin-template') {
  for (const file of [...required.filter(path => !path.endsWith('.webp')), 'src/index.ts', ...(manifest.dsh?.client ? ['src/client/index.ts'] : [])]) {
    if (/(^|[^a-z0-9._-])dsh-plugin-template(?![a-z0-9._-])/.test(load(file))) {
      fail('DSH007', file, 'leftover template identity')
    }
  }
}
if (process.argv.includes('--tracked')) {
  for (const file of required) execFileSync('git', ['ls-files', '--error-unmatch', '--', ':(literal)' + file.slice(2)], { cwd: root, stdio: 'ignore' })
  execFileSync('git', ['diff', '--exit-code', '--', 'lib/'], { cwd: root, stdio: 'inherit' })
}
console.log('DSH plugin checks passed:', name)
