export type RoleCode = 'admin' | 'l1' | 'l2' | 'l3'

export type AuthedUser = {
  id: number
  username: string
  roleCode: RoleCode
  deptId: number | null
}

export type LoginResponse = {
  token: string
  user: AuthedUser
}

export type ApiError =
  | { error: 'BAD_REQUEST' }
  | { error: 'UNAUTHORIZED' }
  | { error: 'FORBIDDEN' }
  | { error: 'NOT_FOUND' }
  | { error: 'DUPLICATE' }
  | { error: 'FK_CONSTRAINT' }
  | { error: 'READ_ONLY' }
  | { error: 'WEEK_NOT_MATCH' }
  | { error: 'INVALID_CREDENTIALS' }
  | { error: 'ROLE_NOT_ALLOWED' }
  | { error: 'ROLE_NOT_FOUND' }
  | { error: 'PASSWORD_NOT_ALLOWED' }
  | { error: 'INTERNAL_SERVER_ERROR' }

export type Department = {
  id: number
  name: string
  parentId: number | null
}

export type Role = {
  id: number
  code: RoleCode
  name: string
}

export type User = {
  id: number
  username: string
  status: number
  deptId: number | null
  roleId: number
  roleCode: RoleCode
  roleName: string
  createdAt: string
  updatedAt: string
}

export type Paged<T> = {
  page: number
  limit: number
  total: number
} & T

export type Report = {
  id: number
  userId: number
  deptId: number | null
  username: string
  authorRoleCode: RoleCode
  weekStart: string
  weekEnd: string
  thisWeek: string
  nextWeek: string
  status: string
  submittedAt: string | null
  createdAt: string
  updatedAt: string
}

export type AuditLog = {
  id: number
  actorUserId: number
  actorUsername: string
  action: string
  targetType: string | null
  targetId: number | null
  ip: string | null
  userAgent: string | null
  extra: unknown | null
  createdAt: string
}

