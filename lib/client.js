window.__ModuleLoader__.load({
  id: 'dsh-auth-key',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const NS = 'authKey'
    const STATE_PATH = '__auth-key/state'
    const TOKEN_PATH = '__auth-key/token'
    const WARNING_DISMISSED_KEY = 'dsh-auth-key.warning-dismissed.v1'

    const ZH = {
      settingsNav: '访问令牌',
      title: '访问令牌',
      descSet: '令牌已设置。所有浏览器（包括本机）打开 dsh 时都需要输入正确的访问令牌。关闭浏览器后需要重新输入。',
      descUnset: '尚未设置访问令牌。任何能访问此 dsh 地址的人都可以直接打开，包括局域网中的其他设备。设置后立即生效，无需重启服务。',
      descUnknown: '正在读取访问令牌状态…',
      statusLabel: '当前状态',
      statusSet: '已设置',
      statusUnset: '未设置',
      statusUnknown: '读取中',
      inputLabel: '设置新令牌',
      inputPlaceholder: '输入访问令牌',
      save: '保存令牌',
      saving: '正在保存…',
      clear: '清除令牌',
      clearing: '正在清除…',
      hint: '建议使用至少 16 个字符的随机字符串，例如 openssl rand -hex 16。',
      saved: '令牌已保存，当前浏览器已保持登录。',
      cleared: '令牌已清除，现在无需令牌即可访问。',
      clearConfirm: '清除访问令牌后，任何能访问此地址的人都能直接打开 dsh。确定继续？',
      errorInvalidToken: '令牌不能为空，也不能包含空白或控制字符。',
      errorTooLarge: '请求内容过大。',
      errorStorage: '无法保存令牌。请检查凭据存储是否可写。',
      errorRequest: '请求无效，请重试。',
      errorGeneric: '操作失败，请重试。',
      warningTitle: '尚未设置访问令牌',
      warningBody: '当前任何能访问此 dsh 地址的人都可以直接打开页面。你可以前往“设置 → 访问令牌”设置一个固定令牌；不设置也可以继续使用。',
      warningHint: '提示：设置令牌后，本机和其他设备访问时都需要先输入令牌。',
      warningDismiss: '知道了',
    }

    const EN = {
      settingsNav: 'Access token',
      title: 'Access token',
      descSet: 'A token is set. Every browser, including this machine, must enter the correct access token to open dsh. Closing the browser requires entering it again.',
      descUnset: 'No access token is set. Anyone who can reach this dsh address can open it directly, including other devices on the network. A new token takes effect immediately without restarting the service.',
      descUnknown: 'Reading the access token status…',
      statusLabel: 'Current status',
      statusSet: 'Set',
      statusUnset: 'Not set',
      statusUnknown: 'Loading',
      inputLabel: 'Set a new token',
      inputPlaceholder: 'Enter an access token',
      save: 'Save token',
      saving: 'Saving…',
      clear: 'Clear token',
      clearing: 'Clearing…',
      hint: 'Use a random string of at least 16 characters, for example openssl rand -hex 16.',
      saved: 'Token saved. This browser stays signed in.',
      cleared: 'Token cleared. dsh is now accessible without a token.',
      clearConfirm: 'After clearing the access token, anyone who can reach this address can open dsh directly. Continue?',
      errorInvalidToken: 'The token cannot be empty or contain whitespace or control characters.',
      errorTooLarge: 'The request body is too large.',
      errorStorage: 'Could not save the token. Check that the credential store is writable.',
      errorRequest: 'Invalid request. Try again.',
      errorGeneric: 'The operation failed. Try again.',
      warningTitle: 'No access token is set',
      warningBody: 'Anyone who can reach this dsh address can currently open the page directly. You can set a fixed token in Settings → Access token; it is optional.',
      warningHint: 'Tip: once a token is set, this machine and other devices must enter it before opening dsh.',
      warningDismiss: 'Got it',
    }

    const STYLES = `
.dsh-auth-key-section{display:flex;flex-direction:column;gap:16px;max-width:720px;color:var(--dsw-alias-label-primary,#1f2328)}
.dsh-auth-key-title{margin:0;font-size:16px;line-height:24px;font-weight:500;color:var(--dsw-alias-label-primary,#1f2328)}
.dsh-auth-key-description{margin:0;font-size:14px;line-height:22px;color:var(--dsw-alias-label-tertiary,#6b7280)}
.dsh-auth-key-status{display:flex;align-items:center;gap:8px;font-size:13px;line-height:18px}
.dsh-auth-key-status-label{color:var(--dsw-alias-label-tertiary,#6b7280)}
.dsh-auth-key-badge{display:inline-flex;align-items:center;padding:1px 8px;border-radius:999px;font-size:12px;line-height:18px;border:.5px solid var(--dsw-alias-border-l3,#d0d5dd);color:var(--dsw-alias-label-secondary,#4b5563)}
.dsh-auth-key-badge.is-set{color:var(--dsw-alias-state-success-primary,#12805c);border-color:var(--dsw-alias-state-success-primary,#12805c)}
.dsh-auth-key-card{display:flex;flex-direction:column;gap:14px;padding:14px 16px;border:.5px solid var(--dsw-alias-settings-card-stroke,#d0d7de);border-radius:var(--dsw-radius-xl,14px);background:var(--dsw-alias-settings-card-fill,#ffffff)}
.dsh-auth-key-form{display:flex;flex-direction:column;gap:8px}
.dsh-auth-key-label{font-size:13px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-primary,#1f2328)}
.dsh-auth-key-input-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dsh-auth-key-input{flex:1 1 220px;min-width:0;height:32px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l4,#d0d7de);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1,#ffffff);color:var(--dsw-alias-label-primary,#1f2328);font:inherit;font-size:13px;outline:none}
.dsh-auth-key-input::placeholder{color:var(--dsw-alias-label-tertiary,#6b7280)}
.dsh-auth-key-input:focus{border-color:var(--dsw-alias-state-business-primary,#3b6ef6)}
.dsh-auth-key-button{display:inline-flex;align-items:center;justify-content:center;height:32px;padding:0 12px;border:0;border-radius:var(--dsw-radius-md,8px);font:inherit;font-size:13px;cursor:pointer;white-space:nowrap}
.dsh-auth-key-button:disabled{cursor:not-allowed;opacity:.4}
.dsh-auth-key-button.is-primary{background:var(--dsw-alias-button-primary-fill,#3650de);color:var(--dsw-alias-label-primary-foreground,#ffffff)}
.dsh-auth-key-button.is-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,#2b41bd)}
.dsh-auth-key-button.is-outline{background:transparent;color:var(--dsw-alias-label-primary,#1f2328);box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l3,#d0d5dd)}
.dsh-auth-key-button.is-outline:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,#f2f4f7)}
.dsh-auth-key-button.is-danger{color:var(--dsw-alias-state-error-primary,#b42318);background:transparent;box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l3,#d0d5dd)}
.dsh-auth-key-button.is-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger,#fef3f2)}
.dsh-auth-key-hint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#6b7280)}
.dsh-auth-key-note{margin:0;font-size:12px;line-height:18px}
.dsh-auth-key-note.is-error{color:var(--dsw-alias-state-error-primary,#b42318)}
.dsh-auth-key-note.is-success{color:var(--dsw-alias-state-success-primary,#12805c)}
.dsh-auth-key-clear-row{display:flex;justify-content:flex-start}
.dsh-auth-key-dialog{box-sizing:border-box;width:min(440px,calc(100vw - 32px));margin:auto;padding:22px 24px;border:1px solid var(--dsw-alias-border-l2,#d0d5dd);border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-layer-1,#ffffff);color:var(--dsw-alias-label-primary,#1f2328);box-shadow:var(--dsw-elevation-prominent,0 12px 40px rgba(0,0,0,.25))}
.dsh-auth-key-dialog::backdrop{background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.45))}
.dsh-auth-key-dialog-title{margin:0 0 10px;font-size:16px;line-height:24px;font-weight:600;color:var(--dsw-alias-label-primary,#1f2328)}
.dsh-auth-key-dialog-text{margin:0 0 10px;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary,#1f2328)}
.dsh-auth-key-dialog-hint{margin:0 0 18px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#6b7280)}
.dsh-auth-key-dialog-actions{display:flex;justify-content:flex-end}
`

    const statusStore = {
      configured: null,
      listeners: new Set(),
      set(configured) {
        if (this.configured === configured) return
        this.configured = configured
        for (const listener of [...this.listeners]) listener(configured)
      },
      subscribe(listener) {
        this.listeners.add(listener)
        return () => { this.listeners.delete(listener) }
      },
    }

    let refreshInFlight = null

    function apiUrl(path) {
      return new URL(path, document.baseURI).href
    }

    function refreshStatus() {
      if (refreshInFlight !== null) return refreshInFlight
      refreshInFlight = (async () => {
        try {
          const response = await fetch(apiUrl(STATE_PATH), {
            method: 'GET', credentials: 'same-origin', cache: 'no-store',
          })
          if (!response.ok) return
          const data = await response.json()
          if (data !== null && typeof data === 'object' && typeof data.configured === 'boolean') {
            statusStore.set(data.configured)
          }
        } catch {
          // Keep the last accepted state; a later mount or save refreshes it.
        } finally {
          refreshInFlight = null
        }
      })()
      return refreshInFlight
    }

    function useConfigured() {
      const [configured, setConfigured] = useState(statusStore.configured)
      useEffect(() => {
        const unsubscribe = statusStore.subscribe(setConfigured)
        setConfigured(statusStore.configured)
        return unsubscribe
      }, [])
      return configured
    }

    function warningDismissed() {
      try {
        return window.localStorage.getItem(WARNING_DISMISSED_KEY) === '1'
      } catch {
        return false
      }
    }

    function markWarningDismissed() {
      try {
        window.localStorage.setItem(WARNING_DISMISSED_KEY, '1')
      } catch {
        // The modal still closes for this page when storage is unavailable.
      }
    }

    function errorMessage(t, code) {
      if (code === 'invalid-token') return t('errorInvalidToken')
      if (code === 'body-too-large') return t('errorTooLarge')
      if (code === 'storage-failed') return t('errorStorage')
      if (code === 'invalid-request' || code === 'invalid-host' || code === 'method-not-allowed') return t('errorRequest')
      return t('errorGeneric')
    }

    function AccessTokenWarning(props) {
      const t = props.t
      const configured = useConfigured()
      const [dismissed, setDismissed] = useState(warningDismissed)
      const [open, setOpen] = useState(false)
      const dialogRef = useRef(null)

      useEffect(() => {
        void refreshStatus()
      }, [])

      useEffect(() => {
        if (configured === false && !dismissed) setOpen(true)
        else if (configured === true) setOpen(false)
      }, [configured, dismissed])

      useEffect(() => {
        if (!open) return
        const dialog = dialogRef.current
        if (dialog === null) return
        if (!dialog.open) dialog.showModal()
        return () => { if (dialog.open) dialog.close() }
      }, [open])

      const dismiss = useCallback(() => {
        markWarningDismissed()
        setDismissed(true)
        setOpen(false)
      }, [])

      if (!open || configured !== false) return null

      return h('dialog', {
        ref: dialogRef,
        className: 'dsh-auth-key-dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'dsh-auth-key-warning-title',
        onCancel: (event) => { event.preventDefault(); dismiss() },
      },
        h('style', null, STYLES),
        h('h2', { id: 'dsh-auth-key-warning-title', className: 'dsh-auth-key-dialog-title' }, t('warningTitle')),
        h('p', { className: 'dsh-auth-key-dialog-text' }, t('warningBody')),
        h('p', { className: 'dsh-auth-key-dialog-hint' }, t('warningHint')),
        h('div', { className: 'dsh-auth-key-dialog-actions' },
          h('button', {
            type: 'button',
            className: 'dsh-auth-key-button is-primary',
            onClick: dismiss,
            autoFocus: true,
          }, t('warningDismiss')),
        ),
      )
    }

    function AccessTokenSettings(props) {
      const t = props.t
      const configured = useConfigured()
      const [value, setValue] = useState('')
      const [busy, setBusy] = useState(null)
      const [note, setNote] = useState(null)

      useEffect(() => {
        void refreshStatus()
      }, [])

      const save = useCallback(async (event) => {
        event.preventDefault()
        if (busy !== null) return
        setBusy('save')
        setNote(null)
        try {
          const response = await fetch(apiUrl(TOKEN_PATH), {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ token: value }),
          })
          const data = await response.json().catch(() => null)
          if (!response.ok) {
            setNote({ kind: 'error', text: errorMessage(t, data !== null && typeof data === 'object' ? data.error : undefined) })
            return
          }
          setValue('')
          statusStore.set(true)
          setNote({ kind: 'success', text: t('saved') })
        } catch {
          setNote({ kind: 'error', text: t('errorGeneric') })
        } finally {
          setBusy(null)
        }
      }, [busy, t, value])

      const clear = useCallback(async () => {
        if (busy !== null) return
        if (typeof window.confirm === 'function' && !window.confirm(t('clearConfirm'))) return
        setBusy('clear')
        setNote(null)
        try {
          const response = await fetch(apiUrl(TOKEN_PATH), {
            method: 'DELETE',
            credentials: 'same-origin',
          })
          const data = await response.json().catch(() => null)
          if (!response.ok) {
            setNote({ kind: 'error', text: errorMessage(t, data !== null && typeof data === 'object' ? data.error : undefined) })
            return
          }
          statusStore.set(false)
          setNote({ kind: 'success', text: t('cleared') })
        } catch {
          setNote({ kind: 'error', text: t('errorGeneric') })
        } finally {
          setBusy(null)
        }
      }, [busy, t])

      const description = configured === true ? t('descSet') : configured === false ? t('descUnset') : t('descUnknown')
      const badge = configured === true ? t('statusSet') : configured === false ? t('statusUnset') : t('statusUnknown')

      return h('section', { className: 'dsh-auth-key-section' },
        h('style', null, STYLES),
        h('h2', { className: 'dsh-auth-key-title' }, t('title')),
        h('p', { className: 'dsh-auth-key-description' }, description),
        h('div', { className: 'dsh-auth-key-card' },
          h('div', { className: 'dsh-auth-key-status' },
            h('span', { className: 'dsh-auth-key-status-label' }, t('statusLabel')),
            h('span', { className: configured === true ? 'dsh-auth-key-badge is-set' : 'dsh-auth-key-badge' }, badge),
          ),
          h('form', { className: 'dsh-auth-key-form', onSubmit: save },
            h('label', { className: 'dsh-auth-key-label', htmlFor: 'dsh-auth-key-token-input' }, t('inputLabel')),
            h('div', { className: 'dsh-auth-key-input-row' },
              h('input', {
                id: 'dsh-auth-key-token-input',
                className: 'dsh-auth-key-input',
                type: 'password',
                value,
                onChange: event => setValue(event.target.value),
                placeholder: t('inputPlaceholder'),
                autoComplete: 'off',
                disabled: busy !== null,
              }),
              h('button', {
                type: 'submit',
                className: 'dsh-auth-key-button is-primary',
                disabled: busy !== null,
              }, busy === 'save' ? t('saving') : t('save')),
            ),
            h('p', { className: 'dsh-auth-key-hint' }, t('hint')),
          ),
          configured === true
            ? h('div', { className: 'dsh-auth-key-clear-row' },
              h('button', {
                type: 'button',
                className: 'dsh-auth-key-button is-danger',
                disabled: busy !== null,
                onClick: clear,
              }, busy === 'clear' ? t('clearing') : t('clear')),
            )
            : null,
          note === null ? null : h('p', {
            className: `dsh-auth-key-note ${note.kind === 'error' ? 'is-error' : 'is-success'}`,
            role: note.kind === 'error' ? 'alert' : 'status',
          }, note.text),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'dsh-auth-key: settings dictionaries')
        const t = ctx.locale.bind(NS)
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'auth-key',
          order: 50,
          label: () => t('settingsNav'),
          locale: NS,
          inject: () => ({ t }),
        }, AccessTokenSettings))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'auth-key-warning',
          order: 1000,
          locale: NS,
          inject: () => ({ t }),
        }, AccessTokenWarning))
      },
    }
  },
})
