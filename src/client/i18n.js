/** Panel-local preference and catalogue, synchronized with DSH's Client locale. */

import { useEffect, useState } from 'react'
import { EN } from './locales/en.js'

export const LOCALES = [
  { value: 'zh', label: '中文' },
  { value: 'en', label: 'English' },
]

const STORAGE_KEY = 'dsh-hindsight-gui.locale'
const listeners = new Set()
export const FOLLOW_HOST = 'auto'
let preference
let snapshot
let hostLocale = null

function normalize(value) {
  if (typeof value !== 'string') return null
  const lower = value.trim().toLowerCase()
  if (lower === 'zh' || lower.startsWith('zh-') || lower.startsWith('zh_')) return 'zh'
  if (lower === 'en' || lower.startsWith('en-') || lower.startsWith('en_')) return 'en'
  return null
}

function storedLocale() {
  try {
    return normalize(globalThis.window?.localStorage?.getItem(STORAGE_KEY))
  } catch {
    return null
  }
}

function browserLocale() {
  if (typeof navigator === 'undefined' || navigator === null) return null
  const languages = [...(Array.isArray(navigator.languages) ? navigator.languages : []), navigator.language]
  for (const language of languages) {
    const normalized = normalize(language)
    if (normalized) return normalized
  }
  return languages.some((language) => typeof language === 'string' && language.trim() !== '') ? 'en' : null
}

function getSnapshot() {
  if (preference === undefined) preference = storedLocale()
  const locale = preference ?? hostLocale ?? browserLocale() ?? 'zh'
  if (snapshot?.locale !== locale || snapshot?.preference !== preference) snapshot = { locale, preference }
  return snapshot
}

function publish(previous) {
  const next = getSnapshot()
  if (next === previous) return next.locale
  for (const listener of [...listeners]) {
    try {
      listener(next)
    } catch {
      // A failing subscriber must not stop the others from updating.
    }
  }
  return next.locale
}

export function getLocale() {
  return getSnapshot().locale
}

/** A supported choice is explicit even when it matches the displayed language. */
export function setLocale(next) {
  const previous = getSnapshot()
  const normalized = normalize(next)
  if (next !== FOLLOW_HOST && normalized === null) return previous.locale
  preference = normalized
  try {
    const store = globalThis.window?.localStorage
    if (preference === null) store?.removeItem(STORAGE_KEY)
    else store?.setItem(STORAGE_KEY, preference)
  } catch {
    // A blocked store can't stop an in-memory change or put us back in override mode.
  }
  return publish(previous)
}

/** Own this subscription from the optional Cordis injection, not the page mount. */
export function followHostLocale(service) {
  const read = typeof service?.getSnapshot === 'function' ? service.getSnapshot : service?.getLocale
  if (typeof read !== 'function') return () => {}
  let active = true
  const sync = () => {
    if (!active) return
    const previous = getSnapshot()
    try {
      const state = read.call(service)
      const id = typeof state === 'string' ? state : state?.active
      // A valid but unsupported Host locale is not a signal to prefer the browser.
      // Honor the Host's language-pack fallback chain, defaulting to English.
      hostLocale = typeof id === 'string' && id.trim() ? normalize(id) ?? 'en' : null
      if (hostLocale === 'en' && !normalize(id)) {
        try { hostLocale = normalize(service.resolveText?.({ zh: 'zh', en: 'en' })) ?? 'en' } catch { /* English fallback. */ }
      }
    } catch {
      hostLocale = null
    }
    publish(previous)
  }
  let stop
  try { stop = service.subscribe?.(sync) } catch { /* Snapshot-only host. */ }
  sync()
  return () => {
    if (!active) return
    active = false
    const previous = getSnapshot()
    hostLocale = null
    try { if (typeof stop === 'function') stop() } catch { /* Host already gone. */ }
    publish(previous)
  }
}

/** A selector or a Host update re-renders the same page; it never remounts drafts. */
export function useLocale() {
  const [state, setState] = useState(getSnapshot)
  useEffect(() => {
    listeners.add(setState)
    setState(getSnapshot()) // A Host update can arrive between render and effect.
    return () => { listeners.delete(setState) }
  }, [])
  return state
}

function substitute(text, values) {
  if (values === undefined || values.length === 0) return text
  return text.replace(/\{(\d+)\}/g, (match, index) => {
    const value = values[Number(index)]
    return value === undefined || value === null ? match : String(renderMessage(value))
  })
}

/**
 * Translate one string, substituting `{0}`, `{1}`… when values are given.
 * @param text - the Chinese source string, which doubles as the catalogue key.
 * @param values - optional interpolation values.
 * @returns the string in the active locale.
 */
export function t(text, ...values) {
  if (typeof text !== 'string') return text
  const source = getLocale() === 'en' && Object.hasOwn(EN, text) ? EN[text] : text
  return substitute(source, values)
}

/**
 * Translate a formatted template. Same as `t()`, but takes the values as an
 * array so generated call sites can pass a spread list.
 * @param pattern - template with `{0}`, `{1}`… placeholders.
 * @param values - interpolation values, in placeholder order.
 * @returns the pattern in the active locale with the placeholders filled.
 */
export function tf(pattern, values) {
  return t(pattern, ...(Array.isArray(values) ? values : []))
}

// State stores plugin-owned messages instead of text translated at event time.
// Only explicit descriptors translate: host diagnostics, IDs, and user data
// remain untouched even if they happen to equal a catalogue key.
class Message {
  constructor(key, values) { this.key = key; this.values = values }
}

class MessageList {
  constructor(parts, separator) { this.parts = parts; this.separator = separator }
}

export function message(key, ...values) {
  return new Message(key, values)
}

export function joinMessages(parts, separator = '') {
  return new MessageList(parts, separator)
}

export function renderMessage(value) {
  if (value instanceof Message) return t(value.key, ...value.values)
  if (value instanceof MessageList) return value.parts.map(renderMessage).join(renderMessage(value.separator))
  return value
}

class LocalError extends Error {
  constructor(key) {
    super(key)
    this.copy = message(key)
  }
}

export function localError(key) {
  return new LocalError(key)
}

export function errorMessage(error) {
  return error instanceof LocalError ? error.copy : String(error?.message ?? error)
}
