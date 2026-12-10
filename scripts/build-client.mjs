// 用 esbuild 构建 client（CJS bundle，react external），
// 再包进 window.__ModuleLoader__.load wrapper（照 dsh-model-refresh 的产物形态）。
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const lib = dirname(fileURLToPath(import.meta.url))
const root = join(lib, '..')
const cjs = join(root, 'lib', 'client.cjs')
const out = join(root, 'lib', 'client.js')
const entry = join(root, 'src', 'client', 'index.tsx')

const check = process.argv.includes('--check')
let source
try {
  const { build } = await import('esbuild')
  const result = await build({
    absWorkingDir: root,
    entryPoints: [entry],
    outfile: cjs,
    write: false,
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    external: ['react', 'react/jsx-runtime'],
    logLevel: 'info',
    target: ['es2022'],
  })
  source = result.outputFiles[0].text
} catch (err) {
  // Access/IPC policy refusals must stop here, never retry through another route.
  if (['EACCES', 'EPERM'].includes(err?.code) || /\b(?:EACCES|EPERM|sandbox.*denied)\b/i.test(String(err?.message))) throw err
  // Legacy API availability errors may use the already-installed CLI.
  const esbuildBin = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild')
  const cliArgs = [
    entry,
    '--bundle',
    '--format=cjs',
    '--platform=browser',
    '--jsx=automatic',
    '--external:react',
    '--external:react/jsx-runtime',
    '--target=es2022',
  ]
  // One JS entry with no outfile: the CLI emits the bundle on stdout.
  const options = { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 8 * 1024 * 1024 }
  const proc = process.platform === 'win32'
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', esbuildBin, ...cliArgs], options)
    : spawnSync(esbuildBin, cliArgs, options)
  if (proc.error) throw proc.error
  if (proc.status !== 0) {
    throw new Error(`esbuild CLI failed with status ${proc.status}`)
  }
  source = proc.stdout
}

const wrapped = `window.__ModuleLoader__.load({
	id: "dsh-hindsight-gui",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
${source}
		return module.exports;
	}
});
`
if (check) {
  if (readFileSync(cjs, 'utf8') !== source || readFileSync(out, 'utf8') !== wrapped) {
    throw new Error('Client bundle differs from source — run `pnpm build:client`')
  }
  console.log('client bundle matches source')
} else {
  writeFileSync(cjs, source)
  writeFileSync(out, wrapped)
  console.log(`wrapped: ${out}`)
}
