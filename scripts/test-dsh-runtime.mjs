// Opt-in smoke test against an installed DSH Web runtime. No profile,
// credentials, HTTP requests, DOM or running Hindsight service are required.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'

assert.ok(process.env.DSH_INSTALL_DIR, 'Set DSH_INSTALL_DIR to the installed @deepseek-ai/dsh package')
const host = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
const boot = await import(pathToFileURL(host.resolve('@deepseek-ai/dsh-app-boot')))
const includePath = host.resolve('@deepseek-ai/cordis-plugin-include')
const { parseEntryYaml, applyEntryPatches } = await import(pathToFileURL(includePath))
const root = fileURLToPath(new URL('../', import.meta.url))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const runtime = boot.getDshRuntimeVersion()
// Exercise the real DSH evaluator, including newer prereleases outside any
// known host line. These probes check admission, not runtime support.
for (const version of [
  '0.2.2-rc.3', '0.2.2-rc.5', '0.2.3-alpha.1', '0.2.3-alpha.4', '0.2.4-alpha.1',
  '0.3.0-alpha.1', '0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.5', '0.3.0', '0.4.0-alpha.3',
  '0.4.0-rc.1', '0.4.0', '0.4.1-alpha.1', '0.5.0-alpha.1', '1.0.0', '2.0.0-beta.1', runtime,
]) {
  assert.equal(boot.evaluatePluginCompatibility(pkg, {}, version), undefined, `unsupported ${version}`)
}
for (const version of ['0.2.1', '0.2.2-alpha.99', '0.2.2-rc.2']) {
  assert.ok(boot.evaluatePluginCompatibility(pkg, {}, version), `unexpectedly admitted ${version}`)
}
// Cordis 4.1 used js-yaml directly and had no public parseEntryYaml.
const parse = parseEntryYaml ?? createRequire(includePath)('js-yaml').load
const patch = parse(readFileSync(join(root, pkg.dsh.bundle.patch), 'utf8'))
const panelId = 'hindsight-gui'
const patched = applyEntryPatches([], patch)
assert.deepEqual(Array.isArray(patched) ? patched : patched.data, [{ id: panelId, name: pkg.name }])
const meta = boot.readPluginMeta(pkg.name, pathToFileURL(join(root, 'package.json')).href)
assert.equal(meta?.error, undefined)
for (const locale of ['zh', 'en']) {
  const expected = JSON.parse(readFileSync(join(root, 'locale', `${locale}.json`), 'utf8')).meta
  for (const key of ['title', 'description']) assert.equal(meta[key][locale], expected[key])
}
assert.match(meta.icon, /^data:image\/svg\+xml;base64,/)

// Deliver local artifacts to DSH's own lazy module table. Requiring React
// must resolve to the host's provider, not a second copy in our bundle.
const modules = '@deepseek-ai/dsh-client-modules'
const react = '@deepseek-ai/dsh-client-ui-react'
const slots = '@deepseek-ai/dsh-client-ui-slots'
// React and slots moved from the static module table to providers in
// separate releases. Use the packages available in the host under test.
const providers = []
const shared = {}
try {
  host.resolve(`${react}/client`)
  providers.push(react)
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error
  shared.react = host('react')
  shared['react/jsx-runtime'] = host('react/jsx-runtime')
}
if (host(`${slots}/package.json`).dsh?.client) providers.push(slots)
else shared[slots] = host(slots)
const staticModules = runtime.startsWith('0.2.2-') ? shared
  : Object.entries(shared).map(([id, value]) => ({ id, factory: () => value }))
const entries = [modules, ...providers, ...pkg.dsh.client.inject, pkg.name].map(id => ({
  id, url: `plugins/??${id}/client.js&rev=1`, rev: '1',
  ...(id === pkg.name ? pkg.dsh.client : host(`${id}/package.json`).dsh.client),
}))
const graph = { rev: '1', entries, batches: entries.map(({ id, url, rev, immediately }) => ({
  entries: [id], url, rev, phase: immediately ? 'bootstrap' : 'application',
})) }
const { bootInjections } = await import(pathToFileURL(host.resolve(modules)))
const realm = vm.createContext({ window: {}, TextEncoder, TextDecoder, AbortController, URL, console, queueMicrotask })
const evaluate = file => vm.runInContext(readFileSync(file, 'utf8'), realm, { filename: file, timeout: 3000 })
vm.runInContext(bootInjections(graph)[0].text, realm)
for (const { id } of entries) {
  const entry = id === pkg.name ? join(root, pkg.exports['./client']) : host.resolve(`${id}/client`)
  for (const chunk of readdirSync(dirname(entry)).filter(name => /^client\..+\.js$/.test(name))) evaluate(join(dirname(entry), chunk))
  evaluate(entry)
}
const table = realm.window.__ModuleLoader__.create({ boot: graph, staticModules,
  loadBundle: url => { throw new Error(`Unexpected network request: ${url}`) },
})
const client = await table.import(pkg.name)
const React = await table.import('react')
const { SlotCore } = await table.import(slots)
const core = new SlotCore()
const disposeRoot = core.register({ name: 'root', children: {
  main: { kind: 'keyed', scope: 'root' }, 'sidebar.panellist': { kind: 'list', scope: 'root' },
} }, () => null)
const cleanup = []
client.apply({ inject() {}, slots: { register: (options, component) => core.register(options, component),
  inject(key, setup) { assert.ok(core.specDynamic(key)); cleanup.push(setup()) },
} })
const [page] = core.entriesOfSlot('main')
const [button] = core.entriesOfSlot('sidebar.panellist')
assert.equal(page.options.key, panelId)
assert.equal(button.options.id, panelId)
assert.equal(typeof page.component, 'function')
assert.ok(React.isValidElement(button.component({ size: 18 })))
for (const dispose of cleanup.reverse()) dispose()
for (const name of ['main', 'sidebar.panellist']) assert.equal(core.entriesOfSlot(name).length, 0)
disposeRoot()
console.log(`DSH ${runtime}, shared React ${React.version}: version gate, patch, display metadata, module loading and slot registration/disposal OK`)
