import type { ApiError, LoginResponse } from './types'

export type ApiClient = {
  baseUrl: string
  getToken: () => string | null
  setToken: (token: string | null) => void
}

export class HttpError extends Error {
  status: number
  body: unknown

  constructor(status: number, body: unknown) {
    super('HTTP_ERROR')
    this.status = status
    this.body = body
  }
}

export function isApiError(body: unknown): body is ApiError {
  return typeof body === 'object' && body !== null && 'error' in body
}

export function createApiClient(opts: { baseUrl: string; tokenKey?: string }): ApiClient {
  const tokenKey = opts.tokenKey ?? 'weekly_ai_token'
  const legacyToken = window.localStorage.getItem(tokenKey)
  if (legacyToken && !window.sessionStorage.getItem(tokenKey)) {
    window.sessionStorage.setItem(tokenKey, legacyToken)
    window.localStorage.removeItem(tokenKey)
  }
  return {
    baseUrl: opts.baseUrl.replace(/\/+$/, ''),
    getToken: () => window.sessionStorage.getItem(tokenKey),
    setToken: (token) => {
      if (!token) window.sessionStorage.removeItem(tokenKey)
      else window.sessionStorage.setItem(tokenKey, token)
    },
  }
}

async function request<T>(
  client: ApiClient,
  path: string,
  init?: { method?: string; body?: unknown; signal?: AbortSignal },
): Promise<T> {
  const url = `${client.baseUrl}${path}`
  const token = client.getToken()

  const res = await fetch(url, {
    method: init?.method ?? 'GET',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    signal: init?.signal,
  })

  const text = await res.text()
  let body: unknown = null
  if (text) {
    try {
      body = JSON.parse(text) as unknown
    } catch {
      body = text
    }
  }

  if (!res.ok) {
    throw new HttpError(res.status, body)
  }

  return body as T
}

export async function login(client: ApiClient, payload: { username: string; password: string }) {
  const data = await request<LoginResponse>(client, '/auth/login', { method: 'POST', body: payload })
  client.setToken(data.token)
  return data
}

export async function logout(client: ApiClient) {
  return request<{ ok: true }>(client, '/auth/logout', { method: 'POST', body: {} })
}

export async function changePassword(
  client: ApiClient,
  payload: { oldPassword: string; newPassword: string },
) {
  return request<{ ok: true }>(client, '/auth/change-password', { method: 'POST', body: payload })
}

export async function getMe(client: ApiClient) {
  return request<{ user: { userId: number; roleCode: string; deptId: number | null } }>(client, '/me')
}

export const api = {
  request,
}
