import assert from 'node:assert/strict'
import { test } from 'node:test'

test('the client bundle registers its locale, settings section and warning overlay', async () => {
  let registration
  globalThis.window = {
    __ModuleLoader__: {
      load(entry) {
        registration = entry
      },
    },
  }
  await import('../lib/client.js')
  assert.equal(registration?.id, 'dsh-auth-key')

  const React = {
    createElement: () => null,
    useState: initial => [initial, () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
    useCallback: fn => fn,
  }
  const plugin = registration.factory((specifier) => {
    if (specifier === 'react') return React
    throw new Error(`unexpected require: ${specifier}`)
  })
  assert.deepEqual(plugin.inject, ['slots', 'locale'])

  const dictionaries = new Map()
  const sections = []
  const overlays = []
  const disposed = []
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposed.push(dispose)
      return dispose
    },
    locale: {
      register(namespace, values) {
        dictionaries.set(namespace, values)
        return () => {}
      },
      bind(namespace) {
        return key => `${namespace}:${key}`
      },
    },
    slots: {
      inject(name, callback) {
        return callback()
      },
      register(options, component) {
        if (options.name === 'settings.section') sections.push({ options, component })
        else if (options.name === 'shell.overlay') overlays.push({ options, component })
        else throw new Error(`unexpected slot ${options.name}`)
        return () => {}
      },
    },
  }

  plugin.apply(ctx)

  const dict = dictionaries.get('authKey')
  assert.ok(dict, 'locale namespace registered')
  assert.deepEqual(Object.keys(dict.zh).sort(), Object.keys(dict.en).sort())
  assert.equal(dict.zh.settingsNav, '访问令牌')
  assert.equal(dict.en.settingsNav, 'Access token')

  assert.equal(sections.length, 1)
  assert.equal(sections[0].options.id, 'auth-key')
  assert.equal(sections[0].options.name, 'settings.section')
  assert.equal(sections[0].options.label(), 'authKey:settingsNav')
  assert.equal(typeof sections[0].options.inject().t, 'function')
  assert.equal(typeof sections[0].component, 'function')

  assert.equal(overlays.length, 1)
  assert.equal(overlays[0].options.id, 'auth-key-warning')
  assert.equal(overlays[0].options.name, 'shell.overlay')
  assert.equal(typeof overlays[0].component, 'function')
  assert.equal(disposed.length, 1)
})
