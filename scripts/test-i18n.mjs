/**
 * i18n catalogue guard.
 *
 * The panel renders Chinese source strings through `t()`/`tf()`; this test keeps
 * `src/client/locales/en.js` honest without a browser:
 *
 * 1. catalogue sanity — no empty values, no Chinese left in an English value,
 *    matching `{0}`, `{1}`… placeholders;
 * 2. exact source coverage — match complete string literals, not substrings of
 *    translations. Rendered English branches are checked in test-client.mjs.
 * 3. locale preference and deferred-message behavior in an offline VM.
 *
 * Opaque upstream data stays verbatim. Built-in Host preview messages are
 * checked where they render in test-client.mjs.
 */
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { EN } from '../src/client/locales/en.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const HAN = /[\p{Script=Han}\u3000-\u303f\uff01-\uff5e]/u

let failures = 0
function test(name, fn) {
  try {
    fn()
    console.log('ok   - ' + name)
  } catch (error) {
    failures++
    console.error('FAIL - ' + name)
    console.error(error)
  }
}

const entries = Object.entries(EN)

test('catalogue has no empty or Chinese-valued entries', () => {
  assert.ok(entries.length > 500, 'catalogue should cover the whole panel')
  for (const [key, value] of entries) {
    assert.equal(typeof value, 'string', `${JSON.stringify(key)} has no translation`)
    assert.notEqual(value.trim(), '', `${JSON.stringify(key)} is empty`)
    assert.ok(!HAN.test(value), `${JSON.stringify(key)} still contains Chinese: ${value}`)
  }
})

test('placeholders survive translation', () => {
  for (const [key, value] of entries) {
    const placeholders = (text) => [...text.matchAll(/\{(\d+)\}/g)].map((match) => Number(match[1])).sort((a, b) => a - b)
    const expected = placeholders(key)
    const actual = placeholders(value)
    assert.deepEqual(actual, expected, `${JSON.stringify(key)} → ${JSON.stringify(value)} changes placeholders`)
  }
})

const bundle = await build({
  entryPoints: [join(root, 'src', 'client', 'index.tsx')],
  bundle: true,
  write: false,
  format: 'esm',
  charset: 'utf8',
  logLevel: 'silent',
  external: ['react', 'react/jsx-runtime', './i18n'],
})

test('every Chinese string literal in the client bundle is an exact catalogue key', () => {
  const source = bundle.outputFiles[0].text
  const unknown = []
  // esbuild emits quoted strings with double quotes; keep them whole, including
  // interpolated template keys, spacing and English fragments within each key.
  for (const [literal] of source.matchAll(/"(?:[^"\\\n]|\\.)*"/g)) {
    if (!HAN.test(literal)) continue
    const text = JSON.parse(literal)
    if (!Object.hasOwn(EN, text)) unknown.push(text)
  }
  assert.deepEqual([...new Set(unknown)], [], 'wrap these strings in t() and add them to the catalogue')
})

const localeBundle = await build({
  entryPoints: [join(root, 'src', 'client', 'i18n.js')],
  bundle: true, write: false, format: 'cjs', external: ['react'],
})

function loadLocale({ window, navigator } = {}) {
  const module = { exports: {} }
  vm.runInNewContext(localeBundle.outputFiles[0].text, { module, window, navigator, require: () => ({}) })
  return module.exports
}

test('host locale takes precedence, but a missing or malformed host falls back safely', () => {
  const browser = { languages: ['fr-FR', 'zh-Hant-TW'], language: 'fr-FR' }
  const locale = loadLocale({ navigator: browser })
  assert.equal(locale.getLocale(), 'zh', 'first supported browser tag wins without a host')
  assert.equal(loadLocale({ navigator: { languages: ['ja-JP'] } }).getLocale(), 'en')
  assert.equal(loadLocale().getLocale(), 'zh', 'no browser or host retains the offline Chinese default')
  const detach = locale.followHostLocale({ getSnapshot: () => ({ active: 'ja' }) })
  assert.equal(locale.getLocale(), 'en', 'an unsupported host language falls back to English, not the browser')
  detach()
  assert.equal(locale.getLocale(), 'zh')
  locale.followHostLocale({ getLocale: () => ({ active: 'cmn' }), resolveText: (labels) => labels.zh })
  assert.equal(locale.getLocale(), 'zh', 'an external language can declare Chinese as its host fallback')
  locale.followHostLocale({ getLocale: () => ({ active: 'en-GB' }) })
  assert.equal(locale.getLocale(), 'en', 'older snapshot-only service and region tags are accepted')
  locale.followHostLocale({ getSnapshot: () => ({ active: false }) })
  assert.equal(locale.getLocale(), 'zh', 'invalid snapshots do not disable the panel')
})

test('explicit overrides work even if storage writes are blocked; auto unsets only the plugin preference', () => {
  const blocked = { get localStorage() { throw new Error('blocked') } }
  const locale = loadLocale({ window: blocked, navigator: { languages: ['en'] } })
  const detach = locale.followHostLocale({ getSnapshot: () => ({ active: 'zh-CN' }) })
  assert.equal(locale.getLocale(), 'zh')
  assert.equal(locale.setLocale('EN-us'), 'en')
  assert.equal(locale.setLocale('invalid'), 'en')
  assert.equal(locale.setLocale(locale.FOLLOW_HOST), 'zh')
  detach()
  assert.equal(locale.getLocale(), 'en')
})

test('render-time messages translate only plugin text and preserve upstream data and prototype-key misses', () => {
  const locale = loadLocale()
  const { t, tf, message, errorMessage, localError, renderMessage } = locale
  const key = '未知'
  const upstream = errorMessage(new Error(key))
  const owned = errorMessage(localError(key))
  assert.equal(renderMessage(owned), key)
  locale.setLocale('en')
  assert.equal(renderMessage(owned), 'Unknown')
  assert.equal(renderMessage(upstream), key, 'do not translate even if upstream matches a key')
  for (const name of ['constructor', '__proto__', 'toString']) assert.equal(t(name), name)
  assert.equal(t('未有翻译'), '未有翻译')
  assert.equal(tf('输入「{0}」确认', ['{1}未知']), 'Type "{1}未知" to confirm')
  assert.equal(renderMessage(message('输入「{0}」确认', owned)), 'Type "Unknown" to confirm')
  assert.equal(tf('输入「{0}」确认'), 'Type "{0}" to confirm')
})

console.log(`\n${failures === 0 ? 'i18n catalogue ok' : failures + ' failed'}`)
process.exit(failures === 0 ? 0 : 1)
