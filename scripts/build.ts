import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const banner = '// 由 npm run build 从 TypeScript 生成。'
// The host bundles the DSH brand and attribution helpers under the same MIT license.
const license = readFileSync(join(root, 'node_modules/@deepseek-ai/dsh-llm/LICENSE'), 'utf8')

await build({
  entryPoints: [join(root, 'src/index.ts')],
  outfile: join(root, 'lib/index.js'),
  bundle: true,
  charset: 'utf8',
  format: 'esm',
  platform: 'node',
  // Only include the attribution helper used by the provider. The package root also
  // registers the entire Cordis/LLM runtime, already owned by the host.
  plugins: [{
    name: 'dsh-attribution',
    setup(builder) {
      builder.onResolve({ filter: /^@deepseek-ai\/dsh-llm$/ }, args => {
        if (args.importer === join(root, 'src/host/attribution.ts')) {
          return { path: fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-llm/src/attribution.ts')) }
        }
      })
    },
  }],
  target: 'es2022',
  banner: { js: banner },
  footer: { js: '/* @deepseek-ai/dsh-llm, @deepseek-ai/dsh-brand\n' + license.trim() + '\n*/' },
})

await build({
  entryPoints: [join(root, 'src/client/index.ts')],
  outfile: join(root, 'lib/client.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  charset: 'utf8',
  banner: { js: banner },
})
