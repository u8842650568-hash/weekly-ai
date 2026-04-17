import './App.css'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  HttpError,
  api,
  changePassword,
  createApiClient,
  login,
  logout,
  isApiError,
} from './api'
import { formatYmd, getCurrentWeekRange, getWeekRangeForDate, parseYmd, todayYmd } from './date'
import type { AuditLog, AuthedUser, Department, Report, RoleCode, User } from './types'

declare const __DEFAULT_API_BASE__: string | undefined

type AuthState =
  | { status: 'signed_out'; user: null }
  | { status: 'signed_in'; user: AuthedUser }

type ChatMessage = { role: 'user' | 'assistant'; content: string }
type ChatSession = { id: string; title: string; updatedAt: number; messages: ChatMessage[] }

function readStoredUser(): AuthedUser | null {
  const key = 'weekly_ai_user'
  const legacy = window.localStorage.getItem(key)
  if (legacy && !window.sessionStorage.getItem(key)) {
    window.sessionStorage.setItem(key, legacy)
    window.localStorage.removeItem(key)
  }
  const raw = window.sessionStorage.getItem(key)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    const u = parsed as Partial<AuthedUser>
    if (typeof u.id !== 'number' || typeof u.username !== 'string' || typeof u.roleCode !== 'string') return null
    const roleCode = u.roleCode as RoleCode
    if (!['admin', 'l1', 'l2', 'l3'].includes(roleCode)) return null
    const deptId = u.deptId === null ? null : typeof u.deptId === 'number' ? u.deptId : null
    return { id: u.id, username: u.username, roleCode, deptId }
  } catch {
    return null
  }
}

function saveStoredUser(user: AuthedUser | null) {
  const key = 'weekly_ai_user'
  if (!user) window.sessionStorage.removeItem(key)
  else window.sessionStorage.setItem(key, JSON.stringify(user))
  window.localStorage.removeItem(key)
}

function formatError(e: unknown): string {
  if (e instanceof HttpError && isApiError(e.body)) {
    switch (e.body.error) {
      case 'BAD_REQUEST':
        return '请求参数错误'
      case 'UNAUTHORIZED':
        return '未登录或登录已过期'
      case 'FORBIDDEN':
        return '无权限操作'
      case 'NOT_FOUND':
        return '未找到目标数据'
      case 'DUPLICATE':
        return '数据已存在'
      case 'FK_CONSTRAINT':
        return '存在关联数据，无法删除'
      case 'READ_ONLY':
        return '当前时间不可编辑'
      case 'WEEK_NOT_MATCH':
        return '周起始日期不匹配'
      case 'INVALID_CREDENTIALS':
        return '账号或密码错误'
      case 'ROLE_NOT_ALLOWED':
        return '不允许的角色操作'
      case 'ROLE_NOT_FOUND':
        return '角色不存在'
      case 'PASSWORD_NOT_ALLOWED':
        return '密码不符合要求'
      case 'INTERNAL_SERVER_ERROR':
        return '服务器内部错误'
      default:
        return '未知错误'
    }
  }
  if (e instanceof HttpError) {
    if (e.status === 400) return '请求参数错误'
    if (e.status === 401) return '未登录或登录已过期'
    if (e.status === 403) return '无权限操作'
    if (e.status === 404) return '未找到目标数据'
    if (e.status === 409) return '当前状态不可操作'
    if (e.status >= 500) return '服务器内部错误'
    return `HTTP_${e.status}`
  }
  if (e instanceof Error) return e.message
  return String(e)
}

function formatReportStatus(status: string): string {
  const s = String(status ?? '').trim()
  if (s === 'draft') return '已存档'
  if (s === 'submitted') return '可编辑'
  return s || '-'
}

function chatStorageKey(userId: number) {
  return `weekly_ai_chat_sessions_v1:${userId}`
}

function chatActiveKey(userId: number) {
  return `weekly_ai_active_chat_id_v1:${userId}`
}

function safeParseChatSessions(raw: string | null): ChatSession[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: ChatSession[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const obj = item as Record<string, unknown>
      const id = typeof obj.id === 'string' ? obj.id : ''
      const title = typeof obj.title === 'string' ? obj.title : ''
      const updatedAt = typeof obj.updatedAt === 'number' ? obj.updatedAt : 0
      const messagesRaw = Array.isArray(obj.messages) ? obj.messages : []
      const messages: ChatMessage[] = []
      for (const m of messagesRaw) {
        if (!m || typeof m !== 'object') continue
        const mo = m as Record<string, unknown>
        const role = mo.role === 'user' || mo.role === 'assistant' ? mo.role : null
        const content = typeof mo.content === 'string' ? mo.content : ''
        if (!role) continue
        messages.push({ role, content })
      }
      if (!id) continue
      out.push({
        id,
        title: title.trim() || '新对话',
        updatedAt: updatedAt > 0 ? updatedAt : 0,
        messages: messages.slice(-30),
      })
    }
    out.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    return out.slice(0, 20)
  } catch {
    return []
  }
}

function deriveChatTitle(messages: ChatMessage[]): string {
  for (const m of messages) {
    if (m.role !== 'user') continue
    const t = String(m.content ?? '').trim().replace(/\s+/g, ' ')
    if (!t) continue
    return t.length > 18 ? `${t.slice(0, 18)}…` : t
  }
  return '新对话'
}

type DialogState =
  | null
  | { type: 'confirm'; title: string; message: string }
  | { type: 'alert'; title: string; message: string }
  | { type: 'prompt'; title: string; message: string; defaultValue: string }

type DialogApi = {
  confirm: (message: string, title?: string) => Promise<boolean>
  alert: (message: string, title?: string) => Promise<void>
  prompt: (message: string, defaultValue?: string, title?: string) => Promise<string | null>
}

const DialogContext = createContext<DialogApi | null>(null)

function useDialog(): DialogApi {
  const ctx = useContext(DialogContext)
  if (!ctx) throw new Error('DialogContext missing')
  return ctx
}

function DialogHost(props: {
  state: DialogState
  onResolve: (value: boolean | string | null) => void
}) {
  const { state, onResolve } = props
  const [value, setValue] = useState<string>(() => (state?.type === 'prompt' ? state.defaultValue : ''))

  if (!state) return null

  const isSuccess = state.type === 'alert' && state.message.includes('成功')

  return (
    <div className="dialog-backdrop">
      <div className={`dialog ${isSuccess ? 'dialog-success' : ''}`} onClick={(e) => e.stopPropagation()}>
        {isSuccess ? (
          <div className="dialog-icon success">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <path d="M20 6L9 17l-5-5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </div>
        ) : null}
        <div className="dialog-title">{state.title}</div>
        <div className="dialog-message">{state.message}</div>
        {state.type === 'prompt' ? (
          <input
            className="input dialog-input"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onResolve(value)
            }}
            autoFocus
          />
        ) : null}
        <div className="dialog-actions">
          {state.type !== 'alert' ? (
            <button className="btn dialog-btn-cancel" onClick={() => onResolve(state.type === 'confirm' ? false : null)}>
              取消
            </button>
          ) : null}
          <button className={`btn ${isSuccess ? 'btn-success' : 'btn-primary'} dialog-btn-confirm`} onClick={() => onResolve(state.type === 'confirm' ? true : value)}>
            确认
          </button>
        </div>
      </div>
    </div>
  )
}

function ChangePwd(props: {
  client: ReturnType<typeof createApiClient>
  onClose: () => void
  onSuccess: () => void
}) {
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    if (!oldPassword || !newPassword) {
      setError('请输入密码')
      return
    }
    setError('')
    setLoading(true)
    try {
      await changePassword(props.client, { oldPassword, newPassword })
      props.onSuccess()
    } catch (e) {
      setError(formatError(e))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="delete-confirm-dialog" style={{ width: '90%', maxWidth: '22.5rem' }}>
      <div className="delete-confirm-title">修改密码</div>
      
      {error ? <div className="form-error">{error}</div> : null}
      
      <div className="stack" style={{ gap: '0.75rem' }}>
        <label className="field">
          <span className="field-label">旧密码</span>
          <input
            className="input"
            type="password"
            value={oldPassword}
            onChange={(e) => setOldPassword(e.target.value)}
            disabled={loading}
          />
        </label>
        <label className="field">
          <span className="field-label">新密码</span>
          <input
            className="input"
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            disabled={loading}
          />
        </label>
      </div>

      <div className="delete-confirm-actions">
        <button
          className="delete-confirm-btn-cancel"
          onClick={props.onClose}
          disabled={loading}
        >
          取消
        </button>
        <button
          className="delete-confirm-btn-delete"
          style={{ background: 'var(--primary)', borderColor: 'var(--primary)' }}
          onClick={() => void submit()}
          disabled={loading}
        >
          {loading ? '提交中...' : '确认修改'}
        </button>
      </div>
    </div>
  )
}

function App() {
  const [dialog, setDialog] = useState<DialogState>(null)
  const dialogResolveRef = useRef<((value: boolean | string | null) => void) | null>(null)

  const dialogApi = useMemo<DialogApi>(() => {
    const confirm = (message: string, title = '提示') => {
      return new Promise<boolean>((resolve) => {
        dialogResolveRef.current = (value) => resolve(Boolean(value))
        setDialog({ type: 'confirm', title, message })
      })
    }
    const alert = (message: string, title = '提示') => {
      return new Promise<void>((resolve) => {
        dialogResolveRef.current = () => resolve()
        setDialog({ type: 'alert', title, message })
      })
    }
    const prompt = (message: string, defaultValue = '', title = '请输入') => {
      return new Promise<string | null>((resolve) => {
        dialogResolveRef.current = (value) => resolve(typeof value === 'string' ? value : null)
        setDialog({ type: 'prompt', title, message, defaultValue })
      })
    }
    return { confirm, alert, prompt }
  }, [])

  const [apiBase, setApiBase] = useState<string>(() => {
    const stored = window.localStorage.getItem('weekly_ai_api_base')
    if (stored) return stored
    const injected = typeof __DEFAULT_API_BASE__ === 'string' ? __DEFAULT_API_BASE__.trim() : ''
    if (injected) return injected
    return 'http://localhost:3004'
  })
  const client = useMemo(() => createApiClient({ baseUrl: apiBase }), [apiBase])

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    return window.localStorage.getItem('weekly_ai_sidebar_collapsed') === '1'
  })
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const raw = window.localStorage.getItem('weekly_ai_theme')
    return raw === 'dark' ? 'dark' : 'light'
  })
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    return window.matchMedia('(max-width: 56.25rem)').matches
  })
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState<boolean>(false)

  const [auth, setAuth] = useState<AuthState>(() => {
    const user = readStoredUser()
    const token = client.getToken()
    if (user && token) return { status: 'signed_in', user }
    return { status: 'signed_out', user: null }
  })

  const [globalError, setGlobalError] = useState<string>('')
  const [deleteConfirm, setDeleteConfirm] = useState<{ id: string; title: string } | null>(null)
  const [activeTab, setActiveTab] = useState<string>(() => {
    const user = readStoredUser()
    const token = client.getToken()
    if (user && token) return user.roleCode === 'admin' ? 'admin_reports' : 'my_reports'
    return 'home'
  })
  const [showChangePwd, setShowChangePwd] = useState<boolean>(false)
  const [showReports, setShowReports] = useState<boolean>(false)
  const [chatSessions, setChatSessions] = useState<ChatSession[]>(() => {
    const u = readStoredUser()
    const token = client.getToken()
    if (!u || !token || u.roleCode === 'admin') return []
    return safeParseChatSessions(window.localStorage.getItem(chatStorageKey(u.id)))
  })
  const [activeChatId, setActiveChatId] = useState<string>(() => {
    const u = readStoredUser()
    const token = client.getToken()
    if (!u || !token || u.roleCode === 'admin') return ''
    const sessions = safeParseChatSessions(window.localStorage.getItem(chatStorageKey(u.id)))
    const stored = window.localStorage.getItem(chatActiveKey(u.id)) ?? ''
    const hit = sessions.some((s) => s.id === stored)
    return hit ? stored : sessions[0]?.id ?? ''
  })

  useEffect(() => {
    window.localStorage.setItem('weekly_ai_api_base', apiBase)
  }, [apiBase])

  useEffect(() => {
    window.localStorage.setItem('weekly_ai_sidebar_collapsed', sidebarCollapsed ? '1' : '0')
  }, [sidebarCollapsed])

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 56.25rem)')
    const onChange = () => {
      const next = mq.matches
      setIsMobile(next)
      if (!next) setMobileSidebarOpen(false)
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    if (!isMobile) return
    document.body.style.overflow = mobileSidebarOpen ? 'hidden' : ''
    return () => {
      document.body.style.overflow = ''
    }
  }, [isMobile, mobileSidebarOpen])

  useEffect(() => {
    window.localStorage.setItem('weekly_ai_theme', theme)
    document.documentElement.dataset.theme = theme
  }, [theme])

  useEffect(() => {
    if (auth.status !== 'signed_in') return
    if (auth.user.roleCode === 'admin') return
    window.localStorage.setItem(chatStorageKey(auth.user.id), JSON.stringify(chatSessions.slice(0, 20)))
    if (activeChatId) window.localStorage.setItem(chatActiveKey(auth.user.id), activeChatId)
    else window.localStorage.removeItem(chatActiveKey(auth.user.id))
  }, [activeChatId, auth, chatSessions])

  useEffect(() => {
    const token = client.getToken()
    const storedUser = readStoredUser()
    if (!token || !storedUser) return

    let alive = true
    api
      .request<{ user: { userId: number; roleCode: RoleCode; deptId: number | null } }>(client, '/me')
      .then((me) => {
        if (!alive) return
        if (!me?.user?.userId) throw new Error('BAD_ME')
        const nextUser: AuthedUser = { ...storedUser, roleCode: me.user.roleCode, deptId: me.user.deptId }
        setAuth({ status: 'signed_in', user: nextUser })
        setActiveTab((prev) => {
          if (prev !== 'home') return prev
          return me.user.roleCode === 'admin' ? 'admin_reports' : 'demo'
        })
        Promise.resolve().then(() => {
          if (nextUser.roleCode === 'admin') {
            setChatSessions([])
            setActiveChatId('')
            return
          }
          const sessions = safeParseChatSessions(window.localStorage.getItem(chatStorageKey(nextUser.id)))
          const storedActive = window.localStorage.getItem(chatActiveKey(nextUser.id)) ?? ''
          const active = sessions.some((s) => s.id === storedActive) ? storedActive : sessions[0]?.id ?? ''
          if (sessions.length) {
            setChatSessions(sessions)
            setActiveChatId(active)
            return
          }
          const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`
          const created: ChatSession = { id, title: '新对话', updatedAt: Date.now(), messages: [] }
          setChatSessions([created])
          setActiveChatId(id)
        })
      })
      .catch(() => {
        if (!alive) return
        client.setToken(null)
        saveStoredUser(null)
        setAuth({ status: 'signed_out', user: null })
        setActiveTab('home')
        setChatSessions([])
        setActiveChatId('')
      })

    return () => {
      alive = false
    }
  }, [client])

  const onLogout = async () => {
    setGlobalError('')
    try {
      await logout(client)
    } catch (e) {
      void e
    }
    client.setToken(null)
    saveStoredUser(null)
    setAuth({ status: 'signed_out', user: null })
    setActiveTab('home')
    setChatSessions([])
    setActiveChatId('')
  }

  const onLogin = async (username: string, password: string) => {
    setGlobalError('')
    const res = await login(client, { username, password })
    saveStoredUser(res.user)
    setAuth({ status: 'signed_in', user: res.user })
    setActiveTab(res.user.roleCode === 'admin' ? 'admin_reports' : 'demo')
    if (res.user.roleCode === 'admin') {
      setChatSessions([])
      setActiveChatId('')
      return
    }
    const sessions = safeParseChatSessions(window.localStorage.getItem(chatStorageKey(res.user.id)))
    const storedActive = window.localStorage.getItem(chatActiveKey(res.user.id)) ?? ''
    const active = sessions.some((s) => s.id === storedActive) ? storedActive : sessions[0]?.id ?? ''
    if (sessions.length) {
      setChatSessions(sessions)
      setActiveChatId(active)
      return
    }
    const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const created: ChatSession = { id, title: '新对话', updatedAt: Date.now(), messages: [] }
    setChatSessions([created])
    setActiveChatId(id)
  }

  const tabs =
    auth.status === 'signed_in' && auth.user.roleCode === 'admin'
      ? [
          { key: 'admin_departments', label: '部门' },
          { key: 'admin_users', label: '用户' },
          { key: 'admin_reports', label: '周报' },
          { key: 'admin_audit', label: '审计' },
          { key: 'admin_ai', label: 'AI配置' },
        ]
      : []

  const activeSession = chatSessions.find((s) => s.id === activeChatId) ?? chatSessions[0] ?? null
  const activeSessionId = activeSession?.id ?? ''
  const activeMessages = activeSession?.messages ?? []

  const startNewChat = () => {
    const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    const created: ChatSession = { id, title: '新对话', updatedAt: Date.now(), messages: [] }
    setChatSessions((prev) => [created, ...prev].slice(0, 20))
    setActiveChatId(id)
  }

  const deleteChat = (id: string) => {
    const remaining = chatSessions.filter((s) => s.id !== id)
    if (!remaining.length) {
      const nextId = `${Date.now()}-${Math.random().toString(16).slice(2)}`
      const created: ChatSession = { id: nextId, title: '新对话', updatedAt: Date.now(), messages: [] }
      setChatSessions([created])
      setActiveChatId(nextId)
    } else {
      setChatSessions(remaining)
      if (activeChatId === id) setActiveChatId(remaining[0].id)
    }
    setDeleteConfirm(null)
  }

  const setActiveChatMessages = (updater: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => {
    const id = activeSessionId
    if (!id) {
      const nextMessages = typeof updater === 'function' ? updater([]) : updater
      const trimmed = nextMessages.slice(-30)
      const newId = `${Date.now()}-${Math.random().toString(16).slice(2)}`
      const created: ChatSession = { id: newId, title: deriveChatTitle(trimmed), updatedAt: Date.now(), messages: trimmed }
      setChatSessions((prev) => [created, ...prev].slice(0, 20))
      setActiveChatId(newId)
      return
    }
    setChatSessions((prev) => {
      const idx = prev.findIndex((s) => s.id === id)
      if (idx < 0) return prev
      const base = prev[idx]
      const nextMessages = typeof updater === 'function' ? updater(base.messages) : updater
      const trimmed = nextMessages.slice(-30)
      const title = base.title === '新对话' ? deriveChatTitle(trimmed) : base.title
      const next: ChatSession = { ...base, title, messages: trimmed, updatedAt: Date.now() }
      const rest = prev.filter((_, i) => i !== idx)
      return [next, ...rest].slice(0, 20)
    })
  }

  return (
    <DialogContext.Provider value={dialogApi}>
      <div
        className={[
          'layout',
          theme === 'dark' ? 'theme-dark' : 'theme-light',
          auth.status === 'signed_in' ? 'signed-in' : 'signed-out',
        ].join(' ')}
      >
        <div className="topbar">
          <div className="brand">周报AI</div>
          <div className="spacer" />
          <div className="topbar-right">
            {auth.status === 'signed_in' && auth.user.roleCode === 'admin' ? (
              <label className="field">
                <span className="field-label">API</span>
                <input
                  className="input"
                  value={apiBase}
                  onChange={(e) => setApiBase(e.target.value)}
                  placeholder="http://localhost:3004"
                />
              </label>
            ) : null}
            {auth.status === 'signed_in' ? (
              <>
                <div className="userpill">
                  {auth.user.username} ({auth.user.roleCode})
                </div>
                <button
                  className="btn"
                  onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
                  aria-label="切换风格"
                >
                  风格：{theme === 'dark' ? '黑' : '白'}
                </button>
                <button className="btn" onClick={() => setShowChangePwd(true)}>
                  改密
                </button>
                <button className="btn btn-danger" onClick={onLogout}>
                  退出
                </button>
              </>
            ) : null}
          </div>
        </div>

        {globalError ? <div className="banner banner-error">{globalError}</div> : null}

        {auth.status === 'signed_out' ? (
          <LoginCard onLogin={onLogin} onError={setGlobalError} />
        ) : (
          <div className={!isMobile && sidebarCollapsed ? 'app-shell app-shell-sidebar-hidden' : 'app-shell'}>
            {deleteConfirm ? (
        <div className="modal-overlay" style={{ zIndex: 200 }}>
          <div className="delete-confirm-dialog">
            <div className="delete-confirm-title">永久删除对话</div>
            <div className="delete-confirm-desc">
              删除后，该对话将不可恢复。
            </div>
            <div className="delete-confirm-actions">
              <button
                className="delete-confirm-btn-cancel"
                onClick={() => setDeleteConfirm(null)}
              >
                取消
              </button>
              <button
                className="delete-confirm-btn-delete"
                onClick={() => deleteChat(deleteConfirm.id)}
              >
                删除
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {isMobile ? (
              <div className="mobile-controls" aria-label="手机端快捷按钮">
                <button className="iconbtn mobile-icon" onClick={() => setMobileSidebarOpen(true)} aria-label="打开边栏">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                    <path
                      d="M4 6h16M4 12h16M4 18h16"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
                <button
                  className="iconbtn mobile-icon mobile-icon-primary"
                  onClick={() => {
                    if (auth.user.roleCode === 'admin') {
                      setActiveTab('admin_reports')
                    } else {
                      setShowReports(true)
                    }
                  }}
                  aria-label="打开周报"
                >
                  <span aria-hidden="true">周报</span>
                </button>
              </div>
            ) : null}

            {isMobile && mobileSidebarOpen ? (
              <div
                className="sidebar-backdrop"
                onClick={() => setMobileSidebarOpen(false)}
                role="button"
                tabIndex={0}
                aria-label="关闭边栏遮罩"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    setMobileSidebarOpen(false)
                  }
                }}
              />
            ) : null}

            {!isMobile && sidebarCollapsed ? (
              <div className="sidebar-float" aria-label="侧边栏快捷入口">
                <div className="sidebar-float-top">
                  <button className="iconbtn" onClick={() => setSidebarCollapsed(false)} aria-label="展开边栏">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <path
                        d="M4 6h16M4 12h16M4 18h16"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                      />
                    </svg>
                  </button>
                  <button
                    className="iconbtn"
                    onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
                    aria-label="切换风格"
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <path
                        d="M12 3a1 1 0 0 1 1 1v1.2a1 1 0 1 1-2 0V4a1 1 0 0 1 1-1Z"
                        fill="currentColor"
                      />
                      <path
                        d="M12 18.8a1 1 0 0 1 1 1V21a1 1 0 1 1-2 0v-1.2a1 1 0 0 1 1-1Z"
                        fill="currentColor"
                      />
                      <path
                        d="M4 11a1 1 0 0 1 1 1v.01a1 1 0 1 1-2 0V12a1 1 0 0 1 1-1Z"
                        fill="currentColor"
                      />
                      <path
                        d="M19 11a1 1 0 0 1 1 1v.01a1 1 0 1 1-2 0V12a1 1 0 0 1 1-1Z"
                        fill="currentColor"
                      />
                      <path d="M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z" stroke="currentColor" strokeWidth="2" />
                    </svg>
                  </button>
                </div>
                {auth.user.roleCode !== 'admin' ? (
                  <button
                    className="sidebar-float-weekly"
                    onClick={() => {
                      setShowReports(true)
                    }}
                    aria-label="打开周报"
                  >
                    周报
                  </button>
                ) : null}
              </div>
            ) : null}

            <aside
              className={[
                'sidebar',
                !isMobile && sidebarCollapsed ? 'sidebar-collapsed' : '',
                isMobile && mobileSidebarOpen ? 'sidebar-mobile-open' : '',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              <div className="sidebar-header">
                <div className="sidebar-brand">周报AI</div>
                <div className="spacer" />
                {isMobile ? (
                  <div className="sidebar-mobile-header-right">
                    <button
                      className="iconbtn"
                      onClick={() => setMobileSidebarOpen(false)}
                      aria-label="关闭边栏"
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                        <path
                          d="M4 6h16M4 12h16M4 18h16"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                        />
                      </svg>
                    </button>
                  </div>
                ) : (
                  <button
                    className="iconbtn"
                    onClick={() => setSidebarCollapsed((p) => !p)}
                    aria-label={sidebarCollapsed ? '展开边栏' : '收起边栏'}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <path
                        d="M4 6h16M4 12h16M4 18h16"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                      />
                    </svg>
                  </button>
                )}
              </div>

              <div className="sidebar-body">
                {auth.user.roleCode !== 'admin' ? (
                  <button
                    className="sidebar-btn sidebar-new-chat"
                    onClick={() => {
                      startNewChat()
                      if (isMobile) setMobileSidebarOpen(false)
                    }}
                  >
                    <span className="sidebar-btn-icon" aria-hidden="true">
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M12 5v14M5 12h14" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </span>
                    <span className="sidebar-btn-short" aria-hidden="true">
                      +
                    </span>
                    <span className="sidebar-btn-text">开启新对话</span>
                  </button>
                ) : null}

                {/* Theme toggle removed from sidebar body as requested */}

                {auth.user.roleCode === 'admin' && !sidebarCollapsed ? (
                  <label className="field sidebar-field">
                    <span className="field-label">API</span>
                    <input
                      className="input"
                      value={apiBase}
                      onChange={(e) => setApiBase(e.target.value)}
                      placeholder="http://localhost:3004"
                    />
                  </label>
                ) : null}

                {auth.user.roleCode === 'admin' ? (
                  <div className="sidebar-nav">
                    {tabs.map((t) => (
                      <button
                        key={t.key}
                        className={t.key === activeTab ? 'sidebar-nav-btn sidebar-nav-btn-active' : 'sidebar-nav-btn'}
                        onClick={() => {
                          setActiveTab(t.key)
                          if (isMobile) setMobileSidebarOpen(false)
                        }}
                      >
                        <span className="sidebar-btn-short" aria-hidden="true">
                          {t.label.slice(0, 1)}
                        </span>
                        <span className="sidebar-btn-text">{t.label}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="sidebar-nav">
                    <div className="chat-history">
                      <div className="chat-history-head">
                        <div className="chat-history-title">历史对话</div>
                      </div>
                      <div className="chat-history-list" role="list">
                        {chatSessions.map((s) => (
                          <div
                            key={s.id}
                            className={s.id === activeSessionId ? 'chat-item chat-item-active' : 'chat-item'}
                            onClick={() => {
                              setActiveChatId(s.id)
                              if (isMobile) setMobileSidebarOpen(false)
                            }}
                            onKeyDown={(e) => {
                              if (e.key !== 'Enter' && e.key !== ' ') return
                              e.preventDefault()
                              setActiveChatId(s.id)
                              if (isMobile) setMobileSidebarOpen(false)
                            }}
                            role="listitem"
                            tabIndex={0}
                          >
                            <div className="chat-item-title">{s.title || '新对话'}</div>
                            <div className="chat-item-menu">
                              <button
                                className="chat-item-more"
                                aria-label="更多操作"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  // In a real app, this would toggle a dropdown
                                  // For now, we'll just delete directly as per requirement but ideally this should be a menu
                                }}
                                onMouseEnter={(e) => {
                                  const btn = e.currentTarget
                                  const popup = btn.querySelector('.chat-item-popup') as HTMLElement
                                  if (popup) {
                                    const rect = btn.getBoundingClientRect()
                                    popup.style.top = `${(rect.bottom + 4) / 16}rem`
                                    popup.style.left = `${(rect.right - 80) / 16}rem`
                                  }
                                }}
                              >
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                                  <path
                                    d="M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2Zm0-6a1 1 0 1 0 0-2 1 1 0 0 0 0 2Zm0 12a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z"
                                    fill="currentColor"
                                  />
                                </svg>
                                <div className="chat-item-popup">
                                  <div
                                    className="chat-item-popup-item chat-item-popup-danger"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      setDeleteConfirm({ id: s.id, title: s.title || '新对话' })
                                    }}
                                  >
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                      <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                                    </svg>
                                    删除
                                  </div>
                                </div>
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="sidebar-footer">
                <div className="sidebar-user-menu">
                  <div className="sidebar-user">
                    <div className="sidebar-avatar">
                      {auth.user.username.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="sidebar-user-info">
                      <div className="sidebar-username">{auth.user.username}</div>
                      <div className="sidebar-meta">{auth.user.roleCode}</div>
                    </div>
                  </div>
                  <div className="sidebar-menu-popup">
                    <button
                      className="sidebar-menu-item"
                      onClick={() => {
                        setShowChangePwd(true)
                        if (isMobile) setMobileSidebarOpen(false)
                      }}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                      </svg>
                      修改密码
                    </button>
                    <button
                      className="sidebar-menu-item sidebar-menu-item-danger"
                      onClick={() => {
                        if (isMobile) setMobileSidebarOpen(false)
                        void onLogout()
                      }}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                        <polyline points="16 17 21 12 16 7" />
                        <line x1="21" y1="12" x2="9" y2="12" />
                      </svg>
                      退出登录
                    </button>
                  </div>
                </div>
              </div>
            </aside>

            <div className="content">
              <div className="main">
                {auth.user.roleCode === 'admin' ? (
                  <>
                    <div className="tabs tabs-mobile">
                      {tabs.map((t) => (
                        <button
                          key={t.key}
                          className={t.key === activeTab ? 'tab tab-active' : 'tab'}
                          onClick={() => setActiveTab(t.key)}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                    <div className="panel">
                      {activeTab === 'admin_departments' ? <AdminDepartments client={client} onError={setGlobalError} /> : null}
                      {activeTab === 'admin_users' ? (
                        <AdminUsers client={client} onError={setGlobalError} currentUsername={auth.user.username} />
                      ) : null}
                      {activeTab === 'admin_reports' ? <AdminReports client={client} onError={setGlobalError} /> : null}
                      {activeTab === 'admin_audit' ? <AdminAudit client={client} onError={setGlobalError} /> : null}
                      {activeTab === 'admin_ai' ? <AdminAiSettings client={client} onError={setGlobalError} /> : null}
                    </div>
                  </>
                ) : (
                  <>
                    <DemoPage
                      client={client}
                      onError={setGlobalError}
                      messages={activeMessages}
                      setMessages={setActiveChatMessages}
                    />
                    <button className="side-tab" onClick={() => setShowReports(true)}>
                      周报
                    </button>
                    {showReports ? (
                      <ReportsModal
                        client={client}
                        user={auth.user}
                        onError={setGlobalError}
                        onClose={() => setShowReports(false)}
                      />
                    ) : null}
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {auth.status === 'signed_in' && showChangePwd ? (
        <div className="modal-overlay" style={{ zIndex: 200 }}>
          <ChangePwd
            client={client}
            onClose={() => setShowChangePwd(false)}
            onSuccess={() => {
              setShowChangePwd(false)
              setGlobalError('修改成功，请重新登录')
              setAuth({ status: 'signed_out', user: null })
              client.setToken(null)
            }}
          />
        </div>
      ) : null}
      </div>
      <DialogHost
        key={dialog ? `${dialog.type}:${dialog.title}:${dialog.message}` : 'dialog'}
        state={dialog}
        onResolve={(value) => {
          const resolve = dialogResolveRef.current
          dialogResolveRef.current = null
          setDialog(null)
          resolve?.(value)
        }}
      />
    </DialogContext.Provider>
  )
}

export default App

function LoginCard(props: {
  onLogin: (username: string, password: string) => Promise<void>
  onError: (msg: string) => void
}) {
  const storageKey = 'weekly_ai_login_records_v1'
  type LoginRecord = { username: string; password?: string; updatedAt: number }

  const loadRecords = useCallback((): LoginRecord[] => {
    try {
      const raw = window.localStorage.getItem(storageKey)
      if (!raw) return []
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) return []
      const records: LoginRecord[] = []
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue
        const obj = item as Record<string, unknown>
        const username = typeof obj.username === 'string' ? obj.username : ''
        const password = typeof obj.password === 'string' ? obj.password : undefined
        const updatedAt = typeof obj.updatedAt === 'number' ? obj.updatedAt : 0
        if (!username.trim()) continue
        records.push({ username: username.trim(), password: password || undefined, updatedAt })
      }
      records.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      return records.slice(0, 10)
    } catch {
      return []
    }
  }, [])

  const saveRecords = useCallback(
    (records: LoginRecord[]) => {
      window.localStorage.setItem(storageKey, JSON.stringify(records.slice(0, 10)))
    },
    [storageKey],
  )

  const [records, setRecords] = useState<LoginRecord[]>(() => loadRecords())
  const [remember, setRemember] = useState<boolean>(false)

  const [username, setUsername] = useState<string>(() => (records[0]?.username ? records[0].username : 'admin'))
  const [password, setPassword] = useState<string>('')
  const [loading, setLoading] = useState<boolean>(false)

  useEffect(() => {
    const next = loadRecords()
    setRecords(next)
    if (!next.length) return
    const top = next[0]
    setUsername(top.username)
    if (top.password) {
      setPassword(top.password)
      setRemember(true)
    }
  }, [loadRecords])

  return (
    <div className="center">
      <div className="card login-card">
        <div className="card-title">登录</div>

        <label className="field">
          <span className="field-label">用户名</span>
          <input
            className="input"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="请输入用户名"
          />
        </label>
        <label className="field">
          <span className="field-label">密码</span>
          <input
            className="input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="请输入密码"
          />
        </label>
        <label className="field checkbox-field">
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => {
              setRemember(e.target.checked)
            }}
          />
          <span className="field-label">记住密码</span>
        </label>
        <button
          className="btn btn-primary"
          disabled={loading}
          onClick={async () => {
            props.onError('')
            setLoading(true)
            try {
              const u = username.trim()
              await props.onLogin(u, password)
              if (u) {
                const next: LoginRecord[] = [
                  { username: u, password: remember ? password : undefined, updatedAt: Date.now() },
                  ...records.filter((r) => r.username !== u),
                ].slice(0, 10)
                setRecords(next)
                saveRecords(next)
              }
            } catch (e) {
              props.onError(formatError(e))
            } finally {
              setLoading(false)
            }
          }}
        >
          {loading ? '登录中...' : '登录'}
        </button>
      </div>
    </div>
  )
}

function DemoPage(props: {
  client: ReturnType<typeof createApiClient>
  onError: (msg: string) => void
  messages: ChatMessage[]
  setMessages: (updater: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void
}) {
  const { client, onError, messages, setMessages } = props
  const [q, setQ] = useState<string>('')
  const [sending, setSending] = useState<boolean>(false)
  const bottomRef = useRef<HTMLDivElement | null>(null)

  const renderInline = useCallback((text: string, keyPrefix: string): React.ReactNode[] => {
    const out: React.ReactNode[] = []
    let i = 0
    let k = 0
    const pushText = (t: string) => {
      if (!t) return
      out.push(
        <span key={`${keyPrefix}-t-${k++}`} className="demo-md-text">
          {t}
        </span>,
      )
    }
    while (i < text.length) {
      const nextCode = text.indexOf('`', i)
      const nextBold = text.indexOf('**', i)
      const candidates = [nextCode === -1 ? Number.POSITIVE_INFINITY : nextCode, nextBold === -1 ? Number.POSITIVE_INFINITY : nextBold]
      const next = Math.min(...candidates)
      if (!Number.isFinite(next) || next === Number.POSITIVE_INFINITY) {
        pushText(text.slice(i))
        break
      }

      if (next > i) pushText(text.slice(i, next))

      if (next === nextCode) {
        const end = text.indexOf('`', next + 1)
        if (end === -1) {
          pushText(text.slice(next))
          break
        }
        const code = text.slice(next + 1, end)
        out.push(
          <code key={`${keyPrefix}-c-${k++}`} className="demo-md-code">
            {code}
          </code>,
        )
        i = end + 1
        continue
      }

      const end = text.indexOf('**', next + 2)
      if (end === -1) {
        pushText(text.slice(next))
        break
      }
      const strong = text.slice(next + 2, end)
      out.push(
        <strong key={`${keyPrefix}-b-${k++}`} className="demo-md-strong">
          {strong}
        </strong>,
      )
      i = end + 2
    }
    return out
  }, [])

  const renderMarkdownLite = useCallback(
    (content: string) => {
      const text = String(content ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      const lines = text.split('\n')
      type Block =
        | { kind: 'p'; lines: string[] }
        | { kind: 'h'; level: number; text: string }
        | { kind: 'ul'; items: string[] }
        | { kind: 'ol'; items: string[] }
        | { kind: 'quote'; lines: string[] }
        | { kind: 'code'; lang: string; code: string }
        | { kind: 'hr' }

      const blocks: Block[] = []
      let i = 0

      const isHr = (s: string) => /^\s*([-*_])\1\1+\s*$/.test(s)
      const isHeading = (s: string) => /^\s*#{1,6}\s+/.test(s)
      const parseHeading = (s: string): { level: number; text: string } => {
        const m = /^\s*(#{1,6})\s+(.*)$/.exec(s)
        if (!m) return { level: 3, text: s.trim() }
        return { level: m[1].length, text: m[2].trim() }
      }
      const parseUlItem = (s: string): string | null => {
        const m = /^\s*[-*+]\s+(.+)$/.exec(s)
        return m ? m[1] : null
      }
      const parseOlItem = (s: string): string | null => {
        const m = /^\s*(\d+)\.\s+(.+)$/.exec(s)
        return m ? m[2] : null
      }
      const parseQuote = (s: string): string | null => {
        const m = /^\s*>\s?(.*)$/.exec(s)
        return m ? m[1] : null
      }

      while (i < lines.length) {
        const raw = lines[i] ?? ''
        const line = raw.replace(/\s+$/g, '')

        if (!line.trim()) {
          i += 1
          continue
        }

        if (/^\s*```/.test(line)) {
          const lang = line.replace(/^\s*```/, '').trim()
          i += 1
          const codeLines: string[] = []
          while (i < lines.length) {
            const cur = lines[i] ?? ''
            if (/^\s*```/.test(cur)) {
              i += 1
              break
            }
            codeLines.push(cur)
            i += 1
          }
          blocks.push({ kind: 'code', lang, code: codeLines.join('\n') })
          continue
        }

        if (isHr(line)) {
          blocks.push({ kind: 'hr' })
          i += 1
          continue
        }

        if (isHeading(line)) {
          const h = parseHeading(line)
          blocks.push({ kind: 'h', level: h.level, text: h.text })
          i += 1
          continue
        }

        const q1 = parseQuote(line)
        if (q1 !== null) {
          const qLines: string[] = [q1]
          i += 1
          while (i < lines.length) {
            const qn = parseQuote(lines[i] ?? '')
            if (qn === null) break
            qLines.push(qn)
            i += 1
          }
          blocks.push({ kind: 'quote', lines: qLines })
          continue
        }

        const ul1 = parseUlItem(line)
        if (ul1 !== null) {
          const items: string[] = [ul1]
          i += 1
          while (i < lines.length) {
            const nextItem = parseUlItem(lines[i] ?? '')
            if (nextItem === null) break
            items.push(nextItem)
            i += 1
          }
          blocks.push({ kind: 'ul', items })
          continue
        }

        const ol1 = parseOlItem(line)
        if (ol1 !== null) {
          const items: string[] = [ol1]
          i += 1
          while (i < lines.length) {
            const nextItem = parseOlItem(lines[i] ?? '')
            if (nextItem === null) break
            items.push(nextItem)
            i += 1
          }
          blocks.push({ kind: 'ol', items })
          continue
        }

        const pLines: string[] = [line]
        i += 1
        while (i < lines.length) {
          const peekRaw = lines[i] ?? ''
          const peek = peekRaw.replace(/\s+$/g, '')
          if (!peek.trim()) break
          if (/^\s*```/.test(peek)) break
          if (isHr(peek) || isHeading(peek)) break
          if (parseQuote(peek) !== null) break
          if (parseUlItem(peek) !== null) break
          if (parseOlItem(peek) !== null) break
          pLines.push(peek)
          i += 1
        }
        blocks.push({ kind: 'p', lines: pLines })
      }

      const renderLineWithBreaks = (lineText: string, keyPrefix: string) => {
        const parts = lineText.split('\n')
        const out: React.ReactNode[] = []
        for (let j = 0; j < parts.length; j += 1) {
          if (j > 0) out.push(<br key={`${keyPrefix}-br-${j}`} />)
          out.push(...renderInline(parts[j] ?? '', `${keyPrefix}-in-${j}`))
        }
        return out
      }

      return (
        <div className="demo-md">
          {blocks.map((b, idx) => {
            const key = `b-${idx}`
            if (b.kind === 'hr') return <hr key={key} className="demo-md-hr" />
            if (b.kind === 'h') {
              const level = Math.min(6, Math.max(1, b.level))
              const cls = `demo-md-h demo-md-h${level}`
              if (level === 1)
                return (
                  <h1 key={key} className={cls}>
                    {renderInline(b.text, `${key}-h`)}
                  </h1>
                )
              if (level === 2)
                return (
                  <h2 key={key} className={cls}>
                    {renderInline(b.text, `${key}-h`)}
                  </h2>
                )
              if (level === 3)
                return (
                  <h3 key={key} className={cls}>
                    {renderInline(b.text, `${key}-h`)}
                  </h3>
                )
              if (level === 4)
                return (
                  <h4 key={key} className={cls}>
                    {renderInline(b.text, `${key}-h`)}
                  </h4>
                )
              if (level === 5)
                return (
                  <h5 key={key} className={cls}>
                    {renderInline(b.text, `${key}-h`)}
                  </h5>
                )
              return (
                <h6 key={key} className={cls}>
                  {renderInline(b.text, `${key}-h`)}
                </h6>
              )
            }
            if (b.kind === 'quote') {
              return (
                <blockquote key={key} className="demo-md-quote">
                  {b.lines.map((ln, j) => (
                    <div key={`${key}-q-${j}`} className="demo-md-line">
                      {renderLineWithBreaks(ln, `${key}-q-${j}`)}
                    </div>
                  ))}
                </blockquote>
              )
            }
            if (b.kind === 'ul') {
              return (
                <ul key={key} className="demo-md-ul">
                  {b.items.map((it, j) => (
                    <li key={`${key}-li-${j}`}>{renderInline(it, `${key}-li-${j}`)}</li>
                  ))}
                </ul>
              )
            }
            if (b.kind === 'ol') {
              return (
                <ol key={key} className="demo-md-ol">
                  {b.items.map((it, j) => (
                    <li key={`${key}-li-${j}`}>{renderInline(it, `${key}-li-${j}`)}</li>
                  ))}
                </ol>
              )
            }
            if (b.kind === 'code') {
              return (
                <pre key={key} className="demo-md-pre">
                  <code className="demo-md-precode">{b.code}</code>
                </pre>
              )
            }
            return (
              <p key={key} className="demo-md-p">
                {b.lines.map((ln, j) => (
                  <span key={`${key}-p-${j}`}>
                    {j > 0 ? <br /> : null}
                    {renderInline(ln, `${key}-p-${j}`)}
                  </span>
                ))}
              </p>
            )
          })}
        </div>
      )
    },
    [renderInline],
  )

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [messages, sending])

  const send = useCallback(async () => {
    onError('')
    const content = q.trim()
    if (!content || sending) return

    const nextMessages = [...messages, { role: 'user' as const, content }].slice(-30)
    setMessages(nextMessages)
    setQ('')
    setSending(true)
    try {
      const res = await api.request<{ message: { role: 'assistant'; content: string } }>(client, '/ai/chat', {
        method: 'POST',
        body: {
          messages: nextMessages.map((m) => ({ role: m.role, content: m.content })),
        },
      })
      const reply = (res?.message?.content ?? '').trim()
      if (reply) {
        setMessages((prev) => [...prev, { role: 'assistant' as const, content: reply }].slice(-30))
      }
    } catch (e) {
      onError(formatError(e))
    } finally {
      setSending(false)
    }
  }, [client, messages, onError, q, sending, setMessages])

  const hasAny = Boolean(messages.length) || sending

  if (!hasAny) {
    return (
      <div className="demo-shell demo-shell-home">
        <div className="demo-home-content">
          <div className="demo-home-title-row">
            <div className="demo-home-logo">
              <img src="/image.png" alt="logo" width="32" height="32" />
            </div>
            <div className="demo-home-title">今天有什么可以帮到你？</div>
          </div>
        </div>

        <div className="demo-home-footer">
          <div className="demo-home-composer">
            <button className="iconbtn demo-composer-btn" aria-label="更多功能">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <rect x="3" y="3" width="7" height="7" rx="2" />
                <rect x="14" y="3" width="7" height="7" rx="2" />
                <rect x="14" y="14" width="7" height="7" rx="2" />
                <rect x="3" y="14" width="7" height="7" rx="2" />
              </svg>
            </button>
            <input
              className="demo-home-input"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="输入问题，获取AI协助"
              disabled={sending}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void send()
              }}
              autoFocus
            />
            <button className="demo-home-send" disabled={sending || !q.trim()} onClick={() => void send()} aria-label="发送">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M3.4 20.4 21 12 3.4 3.6l.1 6.9L15 12 3.5 13.5l-.1 6.9Z"
                  fill="currentColor"
                />
              </svg>
            </button>
          </div>
          <div className="demo-home-hint">内容由AI生成，仅供参考</div>
        </div>
      </div>
    )
  }

  return (
    <div className="demo-shell demo-shell-chat demo-shell-deepseek">
      <div className="demo-chat">
        <div className="demo-area">
          {messages.map((m, idx) => (
            <div className={m.role === 'user' ? 'demo-item demo-item-user' : 'demo-item demo-item-assistant'} key={idx}>
              {m.role === 'assistant' ? renderMarkdownLite(m.content) : <div className="demo-plain">{m.content}</div>}
            </div>
          ))}
          {sending ? <div className="demo-item demo-item-assistant demo-item-loading">正在思考…</div> : null}
          <div ref={bottomRef} />
        </div>
        <div className="demo-chat-composer">
          <div className="demo-home-composer" style={{ margin: '0 auto', maxWidth: '47.5rem' }}>
            <button className="iconbtn demo-composer-btn" aria-label="更多功能">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <rect x="3" y="3" width="7" height="7" rx="2" />
                <rect x="14" y="3" width="7" height="7" rx="2" />
                <rect x="14" y="14" width="7" height="7" rx="2" />
                <rect x="3" y="14" width="7" height="7" rx="2" />
              </svg>
            </button>
            <input
              className="demo-home-input"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="输入问题"
              disabled={sending}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void send()
              }}
            />
            <button className="demo-home-send" disabled={sending || !q.trim()} onClick={() => void send()} aria-label="发送">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M3.4 20.4 21 12 3.4 3.6l.1 6.9L15 12 3.5 13.5l-.1 6.9Z"
                  fill="currentColor"
                />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function ReportsModal(props: {
  client: ReturnType<typeof createApiClient>
  user: AuthedUser
  onError: (msg: string) => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<'my_reports' | 'visible_reports'>('my_reports')

  return (
    <div className="modal-backdrop" onClick={props.onClose}>
      <div className="modal modal-wide modal-scroll" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="modal-title">周报</div>
          <button className="btn" onClick={props.onClose}>
            关闭
          </button>
        </div>

        <div className="tabs">
          <button
            className={tab === 'my_reports' ? 'tab tab-active' : 'tab'}
            onClick={() => {
              props.onError('')
              setTab('my_reports')
            }}
          >
            我的周报
          </button>
          <button
            className={tab === 'visible_reports' ? 'tab tab-active' : 'tab'}
            onClick={() => {
              props.onError('')
              setTab('visible_reports')
            }}
          >
            历史周报
          </button>
        </div>

        <div className="panel">
          {tab === 'my_reports' ? <MyReports client={props.client} user={props.user} onError={props.onError} /> : null}
          {tab === 'visible_reports' ? (
            <VisibleReports client={props.client} user={props.user} onError={props.onError} />
          ) : null}
        </div>
      </div>
    </div>
  )
}

function AdminDepartments(props: { client: ReturnType<typeof createApiClient>; onError: (msg: string) => void }) {
  const { client, onError } = props
  const dialog = useDialog()
  const [departments, setDepartments] = useState<Department[]>([])
  const [loading, setLoading] = useState<boolean>(false)
  const [name, setName] = useState<string>('')
  const [page, setPage] = useState<number>(1)
  const [pageSize, setPageSize] = useState<number>(20)

  const refresh = useCallback(async () => {
    onError('')
    setLoading(true)
    try {
      const res = await api.request<{ departments: Department[] }>(client, '/admin/departments')
      setDepartments(res.departments)
    } catch (e) {
      onError(formatError(e))
    } finally {
      setLoading(false)
    }
  }, [client, onError])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const totalPages = Math.max(1, Math.ceil(departments.length / pageSize))
  const pagedDepartments = departments.slice((page - 1) * pageSize, page * pageSize)

  useEffect(() => {
    setPage((p) => Math.min(Math.max(1, p), totalPages))
  }, [totalPages])

  return (
    <div className="stack">
      <div className="panel-title">部门管理</div>
      <div className="row">
        <button className="btn" onClick={refresh} disabled={loading}>
          刷新
        </button>
      </div>

      <div className="card">
        <div className="card-title">新建部门</div>
        <div className="grid2">
          <label className="field">
            <span className="field-label">名称</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        </div>
        <button
          className="btn btn-primary"
          onClick={async () => {
            onError('')
            try {
              await api.request<Department>(client, '/admin/departments', {
                method: 'POST',
                body: { name: name.trim(), parentId: null },
              })
              setName('')
              await refresh()
            } catch (e) {
              onError(formatError(e))
            }
          }}
        >
          创建
        </button>
      </div>

      <div className="table table-scroll table-departments">
        <div className="thead">
          <div>部门ID</div>
          <div>名称</div>
          <div>操作</div>
        </div>
        {pagedDepartments.map((d) => (
          <div className="trow" key={d.id}>
            <div>{d.id}</div>
            <div>{d.name}</div>
            <div>
              <button
                className="btn btn-sm"
                onClick={async () => {
                  onError('')
                  const newName = await dialog.prompt('输入部门名称', d.name, '编辑部门')
                  if (!newName?.trim()) return
                  try {
                    await api.request<Department>(client, `/admin/departments/${d.id}`, {
                      method: 'PUT',
                      body: { name: newName.trim(), parentId: d.parentId },
                    })
                    await refresh()
                  } catch (e) {
                    onError(formatError(e))
                  }
                }}
              >
                编辑
              </button>{' '}
              <button
                className="btn btn-danger btn-sm"
                onClick={async () => {
                  onError('')
                  if (!(await dialog.confirm(`删除部门 ${d.name} ?`, '删除部门'))) return
                  try {
                    await api.request<{ ok: true }>(client, `/admin/departments/${d.id}`, { method: 'DELETE' })
                    await refresh()
                  } catch (e) {
                    onError(formatError(e))
                  }
                }}
              >
                删除
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="row">
        <button className="btn" disabled={loading || page <= 1} onClick={() => setPage(1)}>
          首页
        </button>
        <button className="btn" disabled={loading || page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
          上一页
        </button>
        <div className="muted">
          第 {page} 页 / 共 {totalPages} 页 （{departments.length} 条）
        </div>
        <button
          className="btn"
          disabled={loading || page >= totalPages}
          onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
        >
          下一页
        </button>
        <button className="btn" disabled={loading || page >= totalPages} onClick={() => setPage(totalPages)}>
          末页
        </button>
        <div style={{ flex: 1 }} />
        <div className="row" style={{ gap: '0.5rem' }}>
          <div className="muted">每页</div>
          <select
            className="input"
            value={String(pageSize)}
            onChange={(e) => {
              const next = Number(e.target.value)
              if (!Number.isFinite(next)) return
              setPage(1)
              setPageSize(next)
            }}
          >
            <option value="5">5</option>
            <option value="10">10</option>
            <option value="20">20</option>
            <option value="50">50</option>
          </select>
        </div>
      </div>
    </div>
  )
}

function AdminUsers(props: {
  client: ReturnType<typeof createApiClient>
  onError: (msg: string) => void
  currentUsername: string
}) {
  const { client, onError } = props
  const dialog = useDialog()
  const [loading, setLoading] = useState<boolean>(false)
  const [users, setUsers] = useState<User[]>([])
  const [total, setTotal] = useState<number>(0)
  const [page, setPage] = useState<number>(1)
  const [limit, setLimit] = useState<number>(20)

  const [qUsername, setQUsername] = useState<string>('')
  const [qRole, setQRole] = useState<string>('')
  const [qDeptId, setQDeptId] = useState<string>('')
  const [qStatus, setQStatus] = useState<string>('')

  const [newUsername, setNewUsername] = useState<string>('')
  const [newPassword, setNewPassword] = useState<string>('')
  const [newRole, setNewRole] = useState<RoleCode>('l3')
  const [newDeptId, setNewDeptId] = useState<string>('')
  const [departments, setDepartments] = useState<Department[]>([])
  const [deptNameById, setDeptNameById] = useState<Record<string, string>>({})

  const loadDepartments = useCallback(async () => {
    try {
      const res = await api.request<{ departments: Department[] }>(client, '/admin/departments')
      setDepartments(res.departments)
      const next: Record<string, string> = {}
      for (const d of res.departments) next[String(d.id)] = d.name
      setDeptNameById(next)
    } catch (e) {
      onError(formatError(e))
    }
  }, [client, onError])

  const deptIdByName = useMemo(() => {
    const map = new Map<string, number[]>()
    for (const d of departments) {
      const key = d.name.trim()
      if (!key) continue
      const list = map.get(key) ?? []
      list.push(d.id)
      map.set(key, list)
    }
    return map
  }, [departments])

  const parseDeptInput = useCallback(
    (raw: string): { ok: true; deptId: number | null } | { ok: false; message: string } => {
      const s = raw.trim()
      if (!s) return { ok: true, deptId: null }
      if (/^\d+$/.test(s)) {
        const id = Number(s)
        if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, message: '部门ID必须为正整数' }
        if (!deptNameById[String(id)]) return { ok: false, message: '部门ID不存在' }
        return { ok: true, deptId: id }
      }

      const hits = deptIdByName.get(s) ?? []
      if (hits.length === 1) return { ok: true, deptId: hits[0] }
      if (hits.length > 1) return { ok: false, message: '该部门名称不唯一，请输入部门ID' }
      return { ok: false, message: '请输入有效的部门ID，或输入准确的部门名称' }
    },
    [deptIdByName, deptNameById],
  )

  const refresh = useCallback(async (targetPage: number) => {
    onError('')
    setLoading(true)
    try {
      const sp = new URLSearchParams()
      sp.set('page', String(targetPage))
      sp.set('limit', String(limit))
      if (qUsername.trim()) sp.set('username', qUsername.trim())
      if (qRole.trim()) sp.set('roleCode', qRole.trim())
      if (qDeptId.trim()) sp.set('deptId', qDeptId.trim())
      if (qStatus.trim()) sp.set('status', qStatus.trim())

      const res = await api.request<{ page: number; limit: number; total: number; users: User[] }>(
        client,
        `/admin/users?${sp.toString()}`,
      )
      setUsers(res.users)
      setTotal(res.total)
      setPage(res.page)
    } catch (e) {
      onError(formatError(e))
    } finally {
      setLoading(false)
    }
  }, [client, limit, onError, qDeptId, qRole, qStatus, qUsername])

  useEffect(() => {
    void refresh(1)
  }, [refresh])

  useEffect(() => {
    void loadDepartments()
  }, [loadDepartments])

  const isSuperAdmin = props.currentUsername === 'Administrator'
  const totalPages = Math.max(1, Math.ceil(total / limit))

  return (
    <div className="stack">
      <div className="panel-title">用户管理</div>
      <div className="card">
        <div className="card-title">筛选</div>
        <div className="grid4">
          <label className="field">
            <span className="field-label">用户名</span>
            <input className="input" value={qUsername} onChange={(e) => setQUsername(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">角色</span>
            <input className="input" value={qRole} onChange={(e) => setQRole(e.target.value)} placeholder="l1/l2/l3" />
          </label>
          <label className="field">
            <span className="field-label">部门ID</span>
            <input className="input" value={qDeptId} onChange={(e) => setQDeptId(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">状态</span>
            <input className="input" value={qStatus} onChange={(e) => setQStatus(e.target.value)} placeholder="1=正常,0=停用" />
          </label>
        </div>
        <div className="row">
          <button className="btn" disabled={loading} onClick={() => refresh(1)}>
            查询
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-title">新建用户</div>
        <div className="grid4">
          <label className="field">
            <span className="field-label">用户名</span>
            <input className="input" value={newUsername} onChange={(e) => setNewUsername(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">初始密码</span>
            <input className="input" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">角色</span>
            <select className="input" value={newRole} onChange={(e) => setNewRole(e.target.value as RoleCode)}>
              <option value="l1">l1</option>
              <option value="l2">l2</option>
              <option value="l3">l3</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">部门(可空)</span>
            <select className="input" value={newDeptId} onChange={(e) => setNewDeptId(e.target.value)}>
              <option value="">未设置</option>
              {departments.map((d) => (
                <option key={d.id} value={String(d.id)}>
                  {d.name}（{d.id}）
                </option>
              ))}
            </select>
          </label>
        </div>
        <button
          className="btn btn-primary"
          onClick={async () => {
            onError('')
            try {
              const parsed = parseDeptInput(newDeptId)
              if (!parsed.ok) {
                onError(parsed.message)
                return
              }
              const deptId = parsed.deptId
              await api.request<{ id: number }>(client, '/admin/users', {
                method: 'POST',
                body: { username: newUsername.trim(), password: newPassword, roleCode: newRole, deptId },
              })
              setNewUsername('')
              setNewPassword('')
              setNewDeptId('')
              await refresh(1)
            } catch (e) {
              onError(formatError(e))
            }
          }}
        >
          创建
        </button>
      </div>

      <div className="table table-scroll">
        <div className="thead">
          <div>ID</div>
          <div>用户名</div>
          <div>角色</div>
          <div>部门</div>
          <div>状态</div>
          <div>操作</div>
        </div>
        {users
          .filter((u) => u.username !== 'Administrator')
          .filter((u) => u.roleCode !== 'admin' || isSuperAdmin)
          .map((u) => (
          <div className="trow" key={u.id}>
            <div>{u.id}</div>
            <div>{u.username}</div>
            <div>
              {u.roleCode} / {u.roleName}
            </div>
            <div>{u.deptId === null ? '-' : deptNameById[String(u.deptId)] ?? '-'}</div>
            <div>{u.status === 1 ? '正常' : '停用'}</div>
            <div className="actions">
              <button
                className="btn btn-sm"
                disabled={u.roleCode === 'admin'}
                onClick={async () => {
                  props.onError('')
                  if (u.roleCode === 'admin') {
                    props.onError('管理员账号不可启用或停用')
                    return
                  }
                  try {
                    await api.request<{ ok: true }>(props.client, `/admin/users/${u.id}`, {
                      method: 'PUT',
                      body: { status: u.status === 1 ? 0 : 1 },
                    })
                    await refresh(page)
                  } catch (e) {
                    props.onError(formatError(e))
                  }
                }}
              >
                {u.status === 1 ? '停用' : '启用'}
              </button>
              <button
                className="btn btn-sm"
                disabled={u.roleCode === 'admin' && !isSuperAdmin}
                onClick={async () => {
                  if (u.roleCode === 'admin' && !isSuperAdmin) {
                    props.onError('仅超级管理员可重置管理员密码')
                    return
                  }
                  const pwd = await dialog.prompt('输入新密码', '', '重置密码')
                  if (!pwd) return
                  props.onError('')
                  try {
                    await api.request<{ ok: true }>(props.client, `/admin/users/${u.id}/reset-password`, {
                      method: 'POST',
                      body: { password: pwd },
                    })
                    await refresh(page)
                  } catch (e) {
                    props.onError(formatError(e))
                  }
                }}
              >
                重置密码
              </button>
              <button
                className="btn btn-sm"
                disabled={u.roleCode === 'admin'}
                onClick={async () => {
                  if (u.roleCode === 'admin') {
                    props.onError('系统管理员角色不可修改')
                    return
                  }
                  const roleCode = await dialog.prompt('输入角色(l1/l2/l3)', u.roleCode, '分配角色')
                  if (!roleCode) return
                  if (roleCode.trim() === 'admin') {
                    props.onError('不可将用户提升为系统管理员')
                    return
                  }
                  props.onError('')
                  try {
                    await api.request<{ ok: true }>(props.client, `/admin/users/${u.id}/assign-role`, {
                      method: 'POST',
                      body: { roleCode: roleCode.trim() },
                    })
                    await refresh(page)
                  } catch (e) {
                    props.onError(formatError(e))
                  }
                }}
              >
                分配角色
              </button>
              <button
                className="btn btn-sm"
                onClick={async () => {
                  const dept = await dialog.prompt(
                    `输入部门ID或部门名称（空=清空）\n当前：${
                      u.deptId === null ? '-' : `${u.deptId} / ${deptNameById[String(u.deptId)] ?? '-'}`
                    }`,
                    u.deptId === null ? '' : String(u.deptId),
                    '分配部门',
                  )
                  if (dept === null) return
                  props.onError('')
                  try {
                    const parsed = parseDeptInput(dept)
                    if (!parsed.ok) {
                      props.onError(parsed.message)
                      return
                    }
                    const deptId = parsed.deptId
                    await api.request<{ ok: true }>(props.client, `/admin/users/${u.id}/assign-dept`, {
                      method: 'POST',
                      body: { deptId },
                    })
                    await refresh(page)
                  } catch (e) {
                    props.onError(formatError(e))
                  }
                }}
              >
                分配部门
              </button>
              <button
                className="btn btn-danger btn-sm"
                disabled={u.roleCode === 'admin'}
                onClick={async () => {
                  props.onError('')
                  if (u.roleCode === 'admin') {
                    props.onError('管理员账号不可删除')
                    return
                  }
                  const typed = await dialog.prompt(
                    `确认彻底删除：请输入用户名 "${u.username}"（取消则不删除）`,
                    '',
                    '删除用户',
                  )
                  if (typed === null) return
                  if (typed.trim() !== u.username) {
                    props.onError('用户名不匹配，已取消删除')
                    return
                  }
                  try {
                    await api.request<{ ok: true }>(props.client, `/admin/users/${u.id}`, { method: 'DELETE' })
                    await refresh(page)
                  } catch (e) {
                    props.onError(formatError(e))
                  }
                }}
              >
                删除
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="row">
        <button className="btn" disabled={loading || page <= 1} onClick={() => refresh(page - 1)}>
          上一页
        </button>
        <div className="muted">
          第 {page} 页 / 共 {totalPages} 页 （{total} 条）
        </div>
        <button
          className="btn"
          disabled={loading || page >= totalPages}
          onClick={() => refresh(page + 1)}
        >
          下一页
        </button>
        <div style={{ flex: 1 }} />
        <div className="row" style={{ gap: '0.5rem' }}>
          <div className="muted">每页</div>
          <select
            className="input"
            value={String(limit)}
            onChange={(e) => {
              const next = Number(e.target.value)
              if (!Number.isFinite(next)) return
              setPage(1)
              setLimit(next)
            }}
          >
            <option value="5">5</option>
            <option value="10">10</option>
            <option value="20">20</option>
            <option value="50">50</option>
          </select>
        </div>
      </div>
    </div>
  )
}

function AdminReports(props: { client: ReturnType<typeof createApiClient>; onError: (msg: string) => void }) {
  const { client, onError } = props
  const dialog = useDialog()
  const [loading, setLoading] = useState<boolean>(false)
  const [reports, setReports] = useState<Report[]>([])
  const [total, setTotal] = useState<number>(0)
  const [page, setPage] = useState<number>(1)
  const [limit, setLimit] = useState<number>(20)

  const [weekStart, setWeekStart] = useState<string>('')
  const [deptId, setDeptId] = useState<string>('')
  const [username, setUsername] = useState<string>('')
  const [userId, setUserId] = useState<string>('')
  const [status, setStatus] = useState<string>('')
  
  const [departments, setDepartments] = useState<Department[]>([])
  const [deptNameById, setDeptNameById] = useState<Record<string, string>>({})

  const [creating, setCreating] = useState<boolean>(false)
  const [createUserId, setCreateUserId] = useState<string>('')
  const [createDate, setCreateDate] = useState<string>(() => todayYmd())
  const [createWeekStart, setCreateWeekStart] = useState<string>(() => getCurrentWeekRange().weekStart)
  const [createWeekEnd, setCreateWeekEnd] = useState<string>(() => getCurrentWeekRange().weekEnd)
  const [createThisWeek, setCreateThisWeek] = useState<string>('')
  const [createNextWeek, setCreateNextWeek] = useState<string>('')
  const [createStatus, setCreateStatus] = useState<'draft' | 'submitted'>('draft')
  const [createLoading, setCreateLoading] = useState<boolean>(false)

  const [selected, setSelected] = useState<Report | null>(null)
  const [editing, setEditing] = useState<boolean>(false)
  const [editThisWeek, setEditThisWeek] = useState<string>('')
  const [editNextWeek, setEditNextWeek] = useState<string>('')
  const [modalLoading, setModalLoading] = useState<boolean>(false)

  const loadDepartments = useCallback(async () => {
    try {
      const res = await api.request<{ departments: Department[] }>(client, '/departments')
      setDepartments(res.departments)
      const next: Record<string, string> = {}
      for (const d of res.departments) next[String(d.id)] = d.name
      setDeptNameById(next)
    } catch (e) {
      onError(formatError(e))
    }
  }, [client, onError])

  const refresh = useCallback(async (targetPage: number) => {
    onError('')
    setLoading(true)
    try {
      const sp = new URLSearchParams()
      sp.set('page', String(targetPage))
      sp.set('limit', String(limit))
      if (weekStart.trim()) sp.set('weekStart', weekStart.trim())
      if (username.trim()) sp.set('username', username.trim())
      if (deptId.trim()) sp.set('deptId', deptId.trim())
      if (userId.trim()) sp.set('userId', userId.trim())
      if (status.trim()) sp.set('status', status.trim())

      const res = await api.request<{ page: number; limit: number; total: number; reports: Report[] }>(
        client,
        `/admin/reports?${sp.toString()}`,
      )
      setReports(res.reports)
      setTotal(res.total)
      setPage(res.page)
    } catch (e) {
      onError(formatError(e))
    } finally {
      setLoading(false)
    }
  }, [client, deptId, limit, onError, status, userId, username, weekStart])

  useEffect(() => {
    void refresh(1)
  }, [refresh])

  useEffect(() => {
    void loadDepartments()
  }, [loadDepartments])

  useEffect(() => {
    if (!selected) return
    setEditing(false)
    setEditThisWeek(selected.thisWeek)
    setEditNextWeek(selected.nextWeek)
  }, [selected])

  useEffect(() => {
    const d = parseYmd(createDate.trim())
    if (!d) {
      setCreateWeekStart('')
      setCreateWeekEnd('')
      return
    }
    const wr = getWeekRangeForDate(d)
    setCreateWeekStart(wr.weekStart)
    setCreateWeekEnd(wr.weekEnd)
  }, [createDate])

  return (
    <div className="stack">
      <div className="panel-title">周报查询（管理员）</div>
      <div className="card">
        <div className="card-title">筛选</div>
        <div className="grid4">
          <label className="field">
            <span className="field-label">周一(weekStart)</span>
            <input className="input" value={weekStart} onChange={(e) => setWeekStart(e.target.value)} placeholder="YYYY-MM-DD" />
          </label>
          <label className="field">
            <span className="field-label">用户名</span>
            <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">部门</span>
            <select className="input" value={deptId} onChange={(e) => setDeptId(e.target.value)}>
              <option value="">全部</option>
              {departments.map((d) => (
                <option key={d.id} value={String(d.id)}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">用户ID</span>
            <input className="input" value={userId} onChange={(e) => setUserId(e.target.value)} />
          </label>
        </div>
        <div className="grid4">
          <label className="field">
            <span className="field-label">状态</span>
            <input
              className="input"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              placeholder="draft/submitted（已存档/可编辑）"
            />
          </label>
          <div />
          <div />
          <div className="row row-end">
            <button
              className="btn btn-primary"
              disabled={loading}
              onClick={() => {
                onError('')
                const wr = getCurrentWeekRange()
                setCreateDate(todayYmd())
                setCreateWeekStart(wr.weekStart)
                setCreateWeekEnd(wr.weekEnd)
                setCreateThisWeek('')
                setCreateNextWeek('')
                setCreateStatus('draft')
                setCreateUserId('')
                setCreating(true)
              }}
            >
              新增周报
            </button>
            <button className="btn" disabled={loading} onClick={() => refresh(1)}>
              查询
            </button>
          </div>
        </div>
      </div>

      <div className="table table-scroll">
        <div className="thead">
          <div>ID</div>
          <div>周</div>
          <div>用户</div>
          <div>部门</div>
          <div>状态</div>
          <div>操作</div>
        </div>
        {reports.map((r) => (
          <div className="trow" key={r.id}>
            <div>{r.id}</div>
            <div>
              {r.weekStart} ~ {r.weekEnd}
            </div>
            <div>
              {r.username} ({r.userId})
            </div>
            <div>{r.deptId === null ? '-' : deptNameById[String(r.deptId)] ?? '-'}</div>
            <div>{formatReportStatus(r.status)}</div>
            <div>
              <button className="btn btn-sm" onClick={() => setSelected(r)}>
                查看
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="row">
        <button className="btn" disabled={loading || page <= 1} onClick={() => refresh(page - 1)}>
          上一页
        </button>
        <div className="muted">
          第 {page} 页 / 共 {Math.max(1, Math.ceil(total / limit))} 页 （{total} 条）
        </div>
        <button className="btn" disabled={loading || page >= Math.ceil(total / limit)} onClick={() => refresh(page + 1)}>
          下一页
        </button>
        <div style={{ flex: 1 }} />
        <div className="row" style={{ gap: '0.5rem' }}>
          <div className="muted">每页</div>
          <select
            className="input"
            value={String(limit)}
            onChange={(e) => {
              const next = Number(e.target.value)
              if (!Number.isFinite(next)) return
              setPage(1)
              setLimit(next)
            }}
          >
            <option value="5">5</option>
            <option value="10">10</option>
            <option value="20">20</option>
            <option value="50">50</option>
          </select>
        </div>
      </div>

      {selected ? (
        <div className="modal-backdrop" onClick={() => setSelected(null)}>
          <div className="modal modal-wide modal-scroll" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">
              周报 #{selected.id} - {selected.username} - {selected.weekStart}
            </div>
            <div className="split">
              <div className="split-col">
                <div className="muted">本周</div>
                {editing ? (
                  <textarea className="textarea" value={editThisWeek} onChange={(e) => setEditThisWeek(e.target.value)} />
                ) : (
                  <pre className="pre">{selected.thisWeek}</pre>
                )}
              </div>
              <div className="split-col">
                <div className="muted">下周</div>
                {editing ? (
                  <textarea className="textarea" value={editNextWeek} onChange={(e) => setEditNextWeek(e.target.value)} />
                ) : (
                  <pre className="pre">{selected.nextWeek}</pre>
                )}
              </div>
            </div>
            <div className="row row-end">
              {editing ? (
                <button
                  className="btn btn-primary"
                  disabled={modalLoading}
                  onClick={async () => {
                    onError('')
                    setModalLoading(true)
                    try {
                      await api.request<{ ok: true }>(client, `/admin/reports/${selected.id}`, {
                        method: 'PUT',
                        body: { thisWeek: editThisWeek, nextWeek: editNextWeek },
                      })
                      setReports((prev) =>
                        prev.map((r) =>
                          r.id === selected.id ? { ...r, thisWeek: editThisWeek, nextWeek: editNextWeek } : r,
                        ),
                      )
                      setSelected((prev) => (prev ? { ...prev, thisWeek: editThisWeek, nextWeek: editNextWeek } : prev))
                      setEditing(false)
                    } catch (e) {
                      onError(formatError(e))
                    } finally {
                      setModalLoading(false)
                    }
                  }}
                >
                  保存
                </button>
              ) : (
                <button className="btn" onClick={() => setEditing(true)}>
                  编辑
                </button>
              )}
              <button
                className="btn btn-danger"
                disabled={modalLoading}
                onClick={async () => {
                  onError('')
                  if (!(await dialog.confirm(`删除周报 #${selected.id} ?`, '删除周报'))) return
                  setModalLoading(true)
                  try {
                    await api.request<{ ok: true }>(client, `/admin/reports/${selected.id}`, { method: 'DELETE' })
                    setSelected(null)
                    await refresh(page)
                  } catch (e) {
                    onError(formatError(e))
                  } finally {
                    setModalLoading(false)
                  }
                }}
              >
                删除
              </button>
              <button className="btn" onClick={() => setSelected(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {creating ? (
        <div className="modal-backdrop" onClick={() => setCreating(false)}>
          <div className="modal modal-wide modal-scroll" onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div className="modal-title">新增周报</div>
              <button className="btn" disabled={createLoading} onClick={() => setCreating(false)}>
                关闭
              </button>
            </div>

            <div className="card">
              <div className="grid4">
                <label className="field">
                  <span className="field-label">用户ID</span>
                  <input className="input" value={createUserId} onChange={(e) => setCreateUserId(e.target.value)} />
                </label>
                <label className="field">
                  <span className="field-label">选择日期</span>
                  <input className="input" value={createDate} onChange={(e) => setCreateDate(e.target.value)} placeholder="YYYY-MM-DD" />
                </label>
                <label className="field">
                  <span className="field-label">周一(weekStart)</span>
                  <input className="input" value={createWeekStart} readOnly />
                </label>
                <label className="field">
                  <span className="field-label">周日(weekEnd)</span>
                  <input className="input" value={createWeekEnd} readOnly />
                </label>
              </div>
              <div className="grid4">
                <label className="field">
                  <span className="field-label">状态</span>
                  <select className="input" value={createStatus} onChange={(e) => setCreateStatus(e.target.value as 'draft' | 'submitted')}>
                    <option value="draft">已存档</option>
                    <option value="submitted">可编辑</option>
                  </select>
                </label>
                <div />
                <div />
                <div />
              </div>
            </div>

            <div className="split">
              <div className="split-col">
                <div className="muted">本周</div>
                <textarea className="textarea" value={createThisWeek} onChange={(e) => setCreateThisWeek(e.target.value)} />
              </div>
              <div className="split-col">
                <div className="muted">下周</div>
                <textarea className="textarea" value={createNextWeek} onChange={(e) => setCreateNextWeek(e.target.value)} />
              </div>
            </div>

            <div className="row row-end">
              <button
                className="btn btn-primary"
                disabled={createLoading}
                onClick={async () => {
                  onError('')
                  const uid = Number(createUserId.trim())
                  if (!Number.isInteger(uid) || uid <= 0) {
                    onError('用户ID不合法')
                    return
                  }
                  if (!createWeekStart.trim()) {
                    onError('请选择有效日期')
                    return
                  }
                  if (createStatus === 'submitted') {
                    if (!(await dialog.confirm('创建后状态为 可编辑，确认继续？', '新增周报'))) return
                  }
                  setCreateLoading(true)
                  try {
                    await api.request<unknown>(client, '/admin/reports', {
                      method: 'POST',
                      body: {
                        userId: uid,
                        weekStart: createWeekStart.trim(),
                        thisWeek: createThisWeek,
                        nextWeek: createNextWeek,
                        status: createStatus,
                      },
                    })
                    setCreating(false)
                    await refresh(1)
                  } catch (e) {
                    onError(formatError(e))
                  } finally {
                    setCreateLoading(false)
                  }
                }}
              >
                创建
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function AdminAudit(props: { client: ReturnType<typeof createApiClient>; onError: (msg: string) => void }) {
  const { client, onError } = props
  const [loading, setLoading] = useState<boolean>(false)
  const [logs, setLogs] = useState<AuditLog[]>([])
  const [total, setTotal] = useState<number>(0)
  const [page, setPage] = useState<number>(1)
  const limit = 20

  const [action, setAction] = useState<string>('')
  const [actorUserId, setActorUserId] = useState<string>('')
  const [targetType, setTargetType] = useState<string>('')
  const [targetId, setTargetId] = useState<string>('')
  const [from, setFrom] = useState<string>('')
  const [to, setTo] = useState<string>('')

  const refresh = useCallback(async (targetPage: number) => {
    onError('')
    setLoading(true)
    try {
      const sp = new URLSearchParams()
      sp.set('page', String(targetPage))
      sp.set('limit', String(limit))
      if (action.trim()) sp.set('action', action.trim())
      if (actorUserId.trim()) sp.set('actorUserId', actorUserId.trim())
      if (targetType.trim()) sp.set('targetType', targetType.trim())
      if (targetId.trim()) sp.set('targetId', targetId.trim())
      if (from.trim()) sp.set('from', from.trim())
      if (to.trim()) sp.set('to', to.trim())

      const res = await api.request<{ page: number; limit: number; total: number; auditLogs: AuditLog[] }>(
        client,
        `/admin/audit-logs?${sp.toString()}`,
      )
      setLogs(res.auditLogs)
      setTotal(res.total)
      setPage(res.page)
    } catch (e) {
      onError(formatError(e))
    } finally {
      setLoading(false)
    }
  }, [action, actorUserId, client, from, limit, onError, targetId, targetType, to])

  useEffect(() => {
    void refresh(1)
  }, [refresh])

  return (
    <div className="stack">
      <div className="panel-title">审计日志</div>
      <div className="card">
        <div className="card-title">筛选</div>
        <div className="grid4">
          <label className="field">
            <span className="field-label">action</span>
            <input className="input" value={action} onChange={(e) => setAction(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">actorUserId</span>
            <input className="input" value={actorUserId} onChange={(e) => setActorUserId(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">targetType</span>
            <input className="input" value={targetType} onChange={(e) => setTargetType(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">targetId</span>
            <input className="input" value={targetId} onChange={(e) => setTargetId(e.target.value)} />
          </label>
        </div>
        <div className="grid4">
          <label className="field">
            <span className="field-label">from(YYYY-MM-DD)</span>
            <input className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">to(YYYY-MM-DD)</span>
            <input className="input" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <div />
          <div className="row row-end">
            <button className="btn" disabled={loading} onClick={() => refresh(1)}>
              查询
            </button>
          </div>
        </div>
      </div>

      <div className="table table-audit">
        <div className="thead">
          <div>ID</div>
          <div>时间</div>
          <div>actor</div>
          <div>action</div>
          <div>target</div>
          <div>ip</div>
        </div>
        {logs.map((l) => (
          <div className="trow" key={l.id}>
            <div>{l.id}</div>
            <div>{String(l.createdAt).replace('T', ' ').replace('.000Z', '')}</div>
            <div>
              {l.actorUsername} ({l.actorUserId})
            </div>
            <div>{l.action}</div>
            <div>
              {l.targetType ?? '-'} / {l.targetId ?? '-'}
            </div>
            <div>{l.ip ?? '-'}</div>
          </div>
        ))}
      </div>

      <div className="row">
        <button className="btn" disabled={loading || page <= 1} onClick={() => refresh(page - 1)}>
          上一页
        </button>
        <div className="muted">
          第 {page} 页 / 共 {Math.max(1, Math.ceil(total / limit))} 页 （{total} 条）
        </div>
        <button className="btn" disabled={loading || page >= Math.ceil(total / limit)} onClick={() => refresh(page + 1)}>
          下一页
        </button>
      </div>
    </div>
  )
}

function AdminAiSettings(props: { client: ReturnType<typeof createApiClient>; onError: (msg: string) => void }) {
  const { client, onError } = props
  const dialog = useDialog()
  const [loading, setLoading] = useState<boolean>(false)
  const [baseUrl, setBaseUrl] = useState<string>('')
  const [model, setModel] = useState<string>('')
  const [apiKey, setApiKey] = useState<string>('')
  const [hasApiKey, setHasApiKey] = useState<boolean>(false)

  const refresh = useCallback(async () => {
    onError('')
    setLoading(true)
    try {
      const res = await api.request<{ baseUrl: string; model: string; hasApiKey: boolean }>(client, '/admin/ai-settings')
      setBaseUrl(res.baseUrl ?? '')
      setModel(res.model ?? '')
      setHasApiKey(Boolean(res.hasApiKey))
    } catch (e) {
      onError(formatError(e))
    } finally {
      setLoading(false)
    }
  }, [client, onError])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const save = useCallback(async () => {
    if (loading) return
    onError('')
    setLoading(true)
    try {
      const body: { baseUrl: string; model: string; apiKey?: string } = { baseUrl: baseUrl.trim(), model: model.trim() }
      if (apiKey.trim()) body.apiKey = apiKey.trim()
      await api.request<{ ok: true }>(client, '/admin/ai-settings', { method: 'PUT', body })
      setApiKey('')
      await refresh()
    } catch (e) {
      onError(formatError(e))
    } finally {
      setLoading(false)
    }
  }, [apiKey, baseUrl, client, loading, model, onError, refresh])

  return (
    <div className="stack">
      <div className="panel-title">AI 配置</div>
      <div className="row">
        <button className="btn" onClick={refresh} disabled={loading}>
          刷新
        </button>
        <div className="muted">API Key：{hasApiKey ? '已配置' : '未配置'}</div>
      </div>

      <div className="card">
        <div className="card-title">DeepSeek / DashScope</div>
        <div className="grid2">
          <label className="field">
            <span className="field-label">Base URL</span>
            <input className="input" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1" />
          </label>
          <label className="field">
            <span className="field-label">模型</span>
            <input className="input" value={model} onChange={(e) => setModel(e.target.value)} placeholder="deepseek-v3.2" />
          </label>
        </div>
        <label className="field">
          <span className="field-label">API Key（留空表示不修改）</span>
          <input className="input" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-..." />
        </label>
        <div className="row">
          <button
            className="btn btn-danger"
            disabled={loading || !hasApiKey}
            onClick={async () => {
              const ok = await dialog.confirm('确定清空 API Key？清空后 AI 将不可用。', '清空 API Key')
              if (!ok) return
              onError('')
              setLoading(true)
              try {
                await api.request<{ ok: true }>(client, '/admin/ai-settings', { method: 'PUT', body: { apiKey: '' } })
                setApiKey('')
                await refresh()
              } catch (e) {
                onError(formatError(e))
              } finally {
                setLoading(false)
              }
            }}
          >
            清空Key
          </button>
          <button className="btn btn-primary" disabled={loading} onClick={() => void save()}>
            保存
          </button>
        </div>
      </div>
    </div>
  )
}

function MyReports(props: {
  client: ReturnType<typeof createApiClient>
  user: AuthedUser
  onError: (msg: string) => void
}) {
  const { client, onError, user } = props
  const dialog = useDialog()
  const [loading, setLoading] = useState<boolean>(false)
  const selectedDate = todayYmd()
  const currentWeekRange = getCurrentWeekRange()
  const weekStart = currentWeekRange.weekStart
  const weekEnd = currentWeekRange.weekEnd
  const [thisWeek, setThisWeek] = useState<string>('')
  const [nextWeek, setNextWeek] = useState<string>('')
  const [reports, setReports] = useState<Report[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'unsaved'>('saved')
  const lastSavedRef = useRef({ thisWeek: '', nextWeek: '' })

  const normalizeToYmd = useCallback((value: string): string => {
    const ymd = value.trim()
    if (!ymd) return ''
    if (parseYmd(ymd)) return ymd
    const d = new Date(ymd)
    if (!Number.isFinite(d.getTime())) return ''
    return formatYmd(d)
  }, [])

  const refreshList = useCallback(async () => {
    onError('')
    setLoading(true)
    try {
      const sp = new URLSearchParams()
      sp.set('page', '1')
      sp.set('limit', '20')
      sp.set('userId', String(user.id))
      const res = await api.request<{ reports: Report[] }>(client, `/reports?${sp.toString()}`)
      setReports(
        res.reports.map((r) => ({
          ...r,
          weekStart: normalizeToYmd(r.weekStart),
          weekEnd: normalizeToYmd(r.weekEnd),
        })),
      )
    } catch (e) {
      onError(formatError(e))
    } finally {
      setLoading(false)
    }
  }, [client, normalizeToYmd, onError, user.id])

  useEffect(() => {
    void refreshList()
  }, [refreshList])

  useEffect(() => {
    if (!weekStart) {
      setSelectedId(null)
      setThisWeek('')
      setNextWeek('')
      return
    }
    const existing = reports.find((r) => r.userId === user.id && r.weekStart === weekStart)
    if (existing) {
      setSelectedId(existing.id)
      setThisWeek(existing.thisWeek)
      setNextWeek(existing.nextWeek)
      lastSavedRef.current = { thisWeek: existing.thisWeek, nextWeek: existing.nextWeek }
    } else {
      setSelectedId(null)
      setThisWeek('')
      setNextWeek('')
      lastSavedRef.current = { thisWeek: '', nextWeek: '' }
    }
    setSaveStatus('saved')
  }, [reports, user.id, weekStart])

  const canEdit = Boolean(selectedDate && weekStart && weekEnd)

  const save = useCallback(
    async (silent = false) => {
      props.onError('')
      if (!selectedDate || !weekStart || !weekEnd) return
      
      if (silent) setSaveStatus('saving')
      else setLoading(true)
      try {
        const r = await api.request<{ id: number; status: string }>(props.client, '/reports', {
          method: 'POST',
          body: { weekStart, weekEnd, thisWeek, nextWeek },
        })
        setSelectedId(r.id)
        lastSavedRef.current = { thisWeek, nextWeek }
        setSaveStatus('saved')
        await refreshList()
      } catch (e) {
        setSaveStatus('unsaved')
        if (!silent) props.onError(formatError(e))
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [nextWeek, props, refreshList, selectedDate, thisWeek, weekEnd, weekStart],
  )

  useEffect(() => {
    // Only set save status to saved if content matches ref and we are not in 'unsaved' state due to previous edit
    // Actually, if content matches, it IS saved.
    if (thisWeek === lastSavedRef.current.thisWeek && nextWeek === lastSavedRef.current.nextWeek) {
      if (saveStatus === 'unsaved' || saveStatus === 'saving') setSaveStatus('saved')
      return
    }
    
    // Content changed, and we can edit?
    if (!canEdit) return

    setSaveStatus('unsaved')
    const timer = setTimeout(() => {
      void save(true)
    }, 2000)
    return () => clearTimeout(timer)
  }, [thisWeek, nextWeek, canEdit, save, saveStatus])

  const submit = async (id: number | null) => {
    props.onError('')
    
    if (!(await dialog.confirm('确认提交周报？', '提交周报'))) return
    setLoading(true)
    try {
      let targetId = id
      if (targetId === null) {
        const r = await api.request<{ id: number; status: string }>(props.client, '/reports', {
          method: 'POST',
          body: { weekStart, weekEnd, thisWeek, nextWeek },
        })
        targetId = r.id
        setSelectedId(r.id)
      } else {
        const r = await api.request<{ id: number; status: string }>(props.client, '/reports', {
          method: 'POST',
          body: { id: targetId, weekStart, weekEnd, thisWeek, nextWeek },
        })
        setSelectedId(r.id)
      }

      await api.request<{ ok: true }>(props.client, `/reports/${targetId}/submit`, { method: 'POST', body: {} })
      lastSavedRef.current = { thisWeek, nextWeek }
      setSaveStatus('saved')
      await refreshList()
      await dialog.alert('提交成功！', '提示')
    } catch (e) {
      props.onError(formatError(e))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="stack my-reports-stack">
      <div className="my-reports-header">
        <div className="my-reports-week-info">
          <span className="my-reports-week-range">{weekStart} ~ {weekEnd}</span>
        </div>
      </div>

      <div className="my-reports-card">
        <div className="grid2 my-reports-grid">
          <label className="field my-reports-field">
            <span className="field-label my-reports-label">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M9 11l3 3L22 4" strokeLinecap="round" strokeLinejoin="round"/>
                <path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
              本周工作内容
            </span>
            <textarea
              className="textarea my-reports-textarea"
              disabled={!canEdit}
              value={thisWeek}
              onChange={(e) => setThisWeek(e.target.value)}
              placeholder={canEdit ? "请输入本周完成的工作..." : "当前周报不可编辑"}
            />
          </label>
          <label className="field my-reports-field">
            <span className="field-label my-reports-label">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 5v14M5 12h14" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
              下周工作计划
            </span>
            <textarea
              className="textarea my-reports-textarea"
              disabled={!canEdit}
              value={nextWeek}
              onChange={(e) => setNextWeek(e.target.value)}
              placeholder={canEdit ? "请输入下周的计划..." : "当前周报不可编辑"}
            />
          </label>
        </div>

        <div className="my-reports-actions">
          <button className="btn btn-primary my-reports-submit" onClick={() => submit(selectedId)} disabled={loading}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            提交周报
          </button>
        </div>
      </div>
    </div>
  )
}

function VisibleReports(props: {
  client: ReturnType<typeof createApiClient>
  user: AuthedUser
  onError: (msg: string) => void
}) {
  const { client, onError, user } = props
  const [loading, setLoading] = useState<boolean>(false)
  const [reports, setReports] = useState<Report[]>([])
  const [total, setTotal] = useState<number>(0)
  const [page, setPage] = useState<number>(1)
  const limit = 20

  const [selectedWeek, setSelectedWeek] = useState<string>('')
  const [availableWeeks, setAvailableWeeks] = useState<string[]>([])

  const [deptNameById, setDeptNameById] = useState<Record<string, string>>({})

  const [selected, setSelected] = useState<Report | null>(null)
  const [selectedById, setSelectedById] = useState<Record<number, boolean>>({})
  const [exporting, setExporting] = useState<boolean>(false)

  const isL3 = user.roleCode === 'l3'

  const loadDeptNameById = useCallback(async () => {
    try {
      const res = await api.request<{ departments: Department[] }>(client, '/departments')
      const next: Record<string, string> = {}
      for (const d of res.departments) next[String(d.id)] = d.name
      setDeptNameById(next)
    } catch (e) {
      onError(formatError(e))
    }
  }, [client, onError])

  const loadAvailableWeeks = useCallback(async () => {
    try {
      const sp = new URLSearchParams()
      sp.set('page', '1')
      sp.set('limit', '1000')
      const res = await api.request<{ reports: Report[] }>(client, `/reports?${sp.toString()}`)
      const weeksSet = new Set<string>()
      for (const r of res.reports) {
        weeksSet.add(`${r.weekStart} ~ ${r.weekEnd}`)
      }
      setAvailableWeeks(Array.from(weeksSet).sort((a, b) => a.localeCompare(b)))
    } catch {
      setAvailableWeeks([])
    }
  }, [client])

  const refresh = useCallback(async (targetPage: number) => {
    onError('')
    setLoading(true)
    try {
      const sp = new URLSearchParams()
      sp.set('page', String(targetPage))
      sp.set('limit', String(limit))
      
      if (isL3) {
        sp.set('userId', String(user.id))
      } else {
        if (selectedWeek.trim()) {
          const weekStart = selectedWeek.split(' ~ ')[0]
          sp.set('weekStart', weekStart.trim())
        }
      }

      const res = await api.request<{ page: number; limit: number; total: number; reports: Report[] }>(
        client,
        `/reports?${sp.toString()}`,
      )
      setReports(res.reports)
      setTotal(res.total)
      setPage(res.page)
    } catch (e) {
      onError(formatError(e))
    } finally {
      setLoading(false)
    }
  }, [client, isL3, limit, onError, selectedWeek, user.id])

  const selectedIds = useMemo(() => {
    const ids: number[] = []
    for (const [k, v] of Object.entries(selectedById)) {
      if (v) ids.push(Number(k))
    }
    return ids
  }, [selectedById])

  const allOnPageChecked = useMemo(() => {
    if (reports.length === 0) return false
    return reports.every((r) => selectedById[r.id])
  }, [reports, selectedById])

  const exportSelected = useCallback(async () => {
    onError('')
    const ids = selectedIds
    if (!ids.length) {
      onError('请先勾选要导出的周报')
      return
    }

    setExporting(true)
    try {
      const items = await Promise.all(
        ids.map(async (id) => {
          try {
            return await api.request<Report>(client, `/reports/${id}`)
          } catch {
            const fallback = reports.find((r) => r.id === id)
            if (fallback) return fallback
            throw new Error('导出失败，请刷新后重试')
          }
        }),
      )

      items.sort((a, b) => {
        if (a.weekStart !== b.weekStart) return a.weekStart < b.weekStart ? 1 : -1
        return b.id - a.id
      })

      const lines: string[] = []
      lines.push(`可见周报导出（${todayYmd()}）`)
      lines.push('')
      lines.push(`共 ${items.length} 条`)
      lines.push('')

      for (const r of items) {
        const deptName = r.deptId === null ? '-' : deptNameById[String(r.deptId)] ?? String(r.deptId)
        lines.push(`【#${r.id}】${r.weekStart} ~ ${r.weekEnd}`)
        lines.push('')
        lines.push(`用户：${r.username} (${r.userId})`)
        lines.push(`部门：${deptName}`)
        lines.push(`状态：${formatReportStatus(r.status)}`)
        lines.push('')
        lines.push(`本周：`)
        lines.push('')
        lines.push(r.thisWeek || '')
        lines.push('')
        lines.push(`下周：`)
        lines.push('')
        lines.push(r.nextWeek || '')
        lines.push('')
        lines.push('------------------------------------------------------------')
        lines.push('')
      }

      const content = lines.join('\n')
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `visible_reports_${todayYmd()}_${items.length}.txt`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch (e) {
      onError(formatError(e))
    } finally {
      setExporting(false)
    }
  }, [client, deptNameById, onError, reports, selectedIds])

  useEffect(() => {
    void refresh(1)
  }, [refresh])

  useEffect(() => {
    if (!isL3) void loadDeptNameById()
    void loadAvailableWeeks()
  }, [isL3, loadDeptNameById, loadAvailableWeeks])

  return (
    <div className="stack history-reports-stack">
      {!isL3 ? (
        <>
          <div className="history-reports-actions">
            <div className="history-reports-actions-left">
              <label className="field history-reports-week-select">
                <select className="input" value={selectedWeek} onChange={(e) => {
                  setSelectedWeek(e.target.value)
                  refresh(1)
                }}>
                  <option value="">全部周</option>
                  {availableWeeks.map((week) => (
                    <option key={week} value={week}>
                      {week}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <button className="btn" disabled={loading || exporting || selectedIds.length === 0} onClick={exportSelected}>
              导出选中 ({selectedIds.length})
            </button>
          </div>

          <div className="history-reports-table">
            <div className="history-reports-thead">
              <div className="history-reports-checkbox">
                <input
                  type="checkbox"
                  checked={allOnPageChecked}
                  onChange={(e) => {
                    const nextChecked = e.target.checked
                    setSelectedById((prev) => {
                      const next = { ...prev }
                      for (const r of reports) next[r.id] = nextChecked
                      return next
                    })
                  }}
                />
              </div>
              <div className="history-reports-col-week">周</div>
              <div className="history-reports-col-user">用户</div>
              <div className="history-reports-col-dept">部门</div>
              <div className="history-reports-col-status">状态</div>
              <div className="history-reports-col-action">操作</div>
            </div>
            <div className="history-reports-tbody">
              {reports.map((r) => (
                <div className="history-reports-row" key={r.id}>
                  <div className="history-reports-checkbox">
                    <input
                      type="checkbox"
                      checked={!!selectedById[r.id]}
                      onChange={(e) => {
                        const checked = e.target.checked
                        setSelectedById((prev) => ({ ...prev, [r.id]: checked }))
                      }}
                    />
                  </div>
                  <div className="history-reports-col-week">{r.weekStart} ~ {r.weekEnd}</div>
                  <div className="history-reports-col-user">{r.username}</div>
                  <div className="history-reports-col-dept">{r.deptId === null ? '-' : deptNameById[String(r.deptId)] ?? '-'}</div>
                  <div className="history-reports-col-action">
                    <button className="btn btn-sm history-reports-btn-view" onClick={() => setSelected(r)}>
                      查看
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      ) : (
        <div className="history-reports-table">
          <div className="history-reports-thead">
            <div className="history-reports-col-week">周</div>
            <div className="history-reports-col-status">状态</div>
            <div className="history-reports-col-action">操作</div>
          </div>
          <div className="history-reports-tbody">
            {reports.map((r) => (
              <div className="history-reports-row" key={r.id}>
                <div className="history-reports-col-week">{r.weekStart} ~ {r.weekEnd}</div>
                <div className="history-reports-col-status">
                  <span className={`history-reports-status ${r.status === 'submitted' ? 'submitted' : 'draft'}`}>
                    {formatReportStatus(r.status)}
                  </span>
                </div>
                <div className="history-reports-col-action">
                  <button className="btn btn-sm history-reports-btn-view" onClick={() => setSelected(r)}>
                    查看
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="history-reports-pagination">
        <button className="btn" disabled={loading || page <= 1} onClick={() => refresh(page - 1)}>
          上一页
        </button>
        <div className="history-reports-page-info">
          第 {page} 页 / 共 {Math.max(1, Math.ceil(total / limit))} 页 （{total} 条）
        </div>
        <button className="btn" disabled={loading || page >= Math.ceil(total / limit)} onClick={() => refresh(page + 1)}>
          下一页
        </button>
      </div>

      {selected ? (
        <div className="modal-backdrop" onClick={() => setSelected(null)}>
          <div className="modal history-reports-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title history-reports-modal-title">
              {selected.username} - {selected.weekStart}
            </div>
            <div className="history-reports-modal-content">
              <div className="history-reports-modal-section">
                <div className="history-reports-modal-label">本周工作</div>
                <pre className="pre history-reports-modal-text">{selected.thisWeek}</pre>
              </div>
              <div className="history-reports-modal-section">
                <div className="history-reports-modal-label">下周计划</div>
                <pre className="pre history-reports-modal-text">{selected.nextWeek}</pre>
              </div>
            </div>
            <div className="history-reports-modal-actions">
              <button className="btn" onClick={() => setSelected(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
