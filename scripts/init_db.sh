#!/usr/bin/env bash
set -euo pipefail

DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="${DB_PORT:-3306}"
DB_USER="${DB_USER:-root}"
DB_NAME="${DB_NAME:-weekly_ai}"

require_cmd() {
  command -v "$1" >/dev/null 2>&1
}

if ! require_cmd mysql; then
  echo "mysql 客户端未找到，请先安装并确保 mysql 在 PATH 中。" >&2
  exit 127
fi

if [[ -z "${MYSQL_PWD:-}" ]]; then
  read -r -s -p "MySQL password for ${DB_USER}@${DB_HOST}:${DB_PORT}: " MYSQL_PWD
  echo
  export MYSQL_PWD
fi

MYSQL_BASE_ARGS=(
  "--protocol=tcp"
  "-h" "${DB_HOST}"
  "-P" "${DB_PORT}"
  "-u" "${DB_USER}"
  "--default-character-set=utf8mb4"
  "--show-warnings"
)

mysql_exec() {
  local sql="$1"
  mysql "${MYSQL_BASE_ARGS[@]}" -e "$sql"
}

mysql_exec_db() {
  local sql="$1"
  mysql "${MYSQL_BASE_ARGS[@]}" "${DB_NAME}" -e "$sql"
}

expect_fail() {
  local title="$1"
  local sql="$2"
  set +e
  mysql_exec_db "$sql" >/dev/null 2>&1
  local code=$?
  set -e
  if [[ $code -eq 0 ]]; then
    echo "[FAIL] ${title}：预期失败但执行成功" >&2
    exit 1
  fi
  echo "[OK] ${title}"
}

echo "[1/6] 连通性检查"
mysql_exec "SELECT VERSION() AS version;"

echo "[2/6] 创建并切换业务库（如不存在）"
mysql_exec "CREATE DATABASE IF NOT EXISTS ${DB_NAME} DEFAULT CHARACTER SET utf8mb4 DEFAULT COLLATE utf8mb4_0900_ai_ci;"

echo "[3/6] 创建表结构（幂等）"
mysql_exec_db "
CREATE TABLE IF NOT EXISTS roles (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  code VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(64) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS departments (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  name VARCHAR(128) NOT NULL,
  parent_id BIGINT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_departments_name (name),
  KEY idx_departments_parent_id (parent_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS users (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  username VARCHAR(64) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role_id BIGINT NOT NULL,
  dept_id BIGINT NULL,
  status TINYINT NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_users_username (username),
  KEY idx_users_role_id (role_id),
  KEY idx_users_dept_id (dept_id),
  CONSTRAINT fk_users_role_id FOREIGN KEY (role_id) REFERENCES roles(id),
  CONSTRAINT fk_users_dept_id FOREIGN KEY (dept_id) REFERENCES departments(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS weekly_reports (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id BIGINT NOT NULL,
  dept_id BIGINT NULL,
  week_start DATE NOT NULL,
  week_end DATE NOT NULL,
  this_week TEXT NOT NULL,
  next_week TEXT NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'draft',
  submitted_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_weekly_reports_user_week (user_id, week_start),
  KEY idx_weekly_reports_dept_week (dept_id, week_start),
  KEY idx_weekly_reports_user_week (user_id, week_start),
  CONSTRAINT fk_weekly_reports_user_id FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_weekly_reports_dept_id FOREIGN KEY (dept_id) REFERENCES departments(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  actor_user_id BIGINT NOT NULL,
  action VARCHAR(64) NOT NULL,
  target_type VARCHAR(64) NULL,
  target_id BIGINT NULL,
  ip VARCHAR(64) NULL,
  user_agent VARCHAR(255) NULL,
  extra_json JSON NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_audit_logs_actor_time (actor_user_id, created_at),
  KEY idx_audit_logs_action_time (action, created_at),
  CONSTRAINT fk_audit_logs_actor_user_id FOREIGN KEY (actor_user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
"

mysql_exec_db "
INSERT INTO roles (code, name) VALUES
('admin', '系统管理员'),
('l1', '一级用户'),
('l2', '二级用户'),
('l3', '三级用户')
AS new
ON DUPLICATE KEY UPDATE name = new.name;
"

echo "[4/6] 约束验证（外键必须失败）"
expect_fail "外键约束 users.role_id" "
INSERT INTO users (username, password_hash, role_id, dept_id) VALUES
('fk_test_user', 'x', 999999, NULL);
"

echo "[5/6] 样例数据 + 唯一约束验证（user_id + week_start）"
mysql_exec_db "
INSERT INTO departments (name) VALUES
('研发部'), ('产品部')
AS new
ON DUPLICATE KEY UPDATE name = new.name;
"

mysql_exec_db "
INSERT IGNORE INTO users (username, password_hash, role_id, dept_id)
SELECT 'user_l3_1', 'hash_placeholder', r.id, d.id
FROM roles r, departments d
WHERE r.code = 'l3' AND d.name = '研发部'
;

UPDATE users u
JOIN roles r ON r.code = 'l3'
JOIN departments d ON d.name = '研发部'
SET u.role_id = r.id, u.dept_id = d.id
WHERE u.username = 'user_l3_1';

INSERT IGNORE INTO users (username, password_hash, role_id, dept_id)
SELECT 'user_l2_1', 'hash_placeholder', r.id, d.id
FROM roles r, departments d
WHERE r.code = 'l2' AND d.name = '研发部'
;

UPDATE users u
JOIN roles r ON r.code = 'l2'
JOIN departments d ON d.name = '研发部'
SET u.role_id = r.id, u.dept_id = d.id
WHERE u.username = 'user_l2_1';
"

mysql_exec_db "
DELETE r FROM weekly_reports r
JOIN users u ON u.id = r.user_id
WHERE u.username = 'user_l3_1' AND r.week_start = '2026-02-02';
"

mysql_exec_db "
INSERT INTO weekly_reports (
  user_id, dept_id, week_start, week_end, this_week, next_week, status, submitted_at
)
SELECT
  u.id, u.dept_id, '2026-02-02', '2026-02-08',
  '本周完成：A、B；问题：C', '下周计划：D、E', 'submitted', NOW()
FROM users u
WHERE u.username = 'user_l3_1';
"

expect_fail "唯一约束 weekly_reports(user_id, week_start)" "
INSERT INTO weekly_reports (
  user_id, dept_id, week_start, week_end, this_week, next_week, status
)
SELECT
  u.id, u.dept_id, '2026-02-02', '2026-02-08',
  'dup', 'dup', 'draft'
FROM users u
WHERE u.username = 'user_l3_1';
"

echo "[6/6] 查询与审计日志验证"
mysql_exec_db "
SELECT r.id, u.username, r.week_start, r.status, r.submitted_at
FROM weekly_reports r
JOIN users u ON u.id = r.user_id
WHERE u.username = 'user_l3_1'
ORDER BY r.week_start DESC
LIMIT 5;
"

mysql_exec_db "
INSERT INTO audit_logs (actor_user_id, action, target_type, target_id, ip, user_agent, extra_json)
SELECT u.id, 'AUTH_LOGIN', 'users', u.id, '127.0.0.1', 'weekly_ai.sh', JSON_OBJECT('result', 'ok')
FROM users u
WHERE u.username = 'user_l2_1';
"

mysql_exec_db "
SELECT id, actor_user_id, action, created_at
FROM audit_logs
ORDER BY created_at DESC
LIMIT 5;
"

echo "[DONE] 数据库测试验证完成"
