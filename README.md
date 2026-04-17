# 周报AI（weekly_ai）

智能周报管理系统，支持多级部门、角色权限管理、AI 辅助生成周报。

## 功能特性

- 📝 周报创建、编辑、提交、审核
- 👥 多级部门与角色管理（admin/l1/l2/l3）
- 🔐 JWT 鉴权 + 管理员账号
- 🤖 AI 辅助生成周报（DeepSeek / DashScope）
- 📊 审计日志

## 技术栈

- **前端：** Vite + React + TypeScript
- **后端：** Express + TypeScript
- **数据库：** MySQL 8.x

## 快速开始

### 1. 环境准备

- Node.js 18+
- MySQL 8.x

### 2. 克隆项目

```bash
git clone https://github.com/your-username/weekly-ai.git
cd weekly-ai
```

### 3. 安装依赖

```bash
npm run install:all
```

### 4. 初始化数据库

```bash
# Linux/macOS
bash scripts/init_db.sh

# Windows PowerShell
.\scripts\init_db.ps1 -DbHost 127.0.0.1 -DbUser root -DbName weekly_ai
```

### 5. 配置环境变量

```bash
cp apps/server/.env.example apps/server/.env
# 编辑 .env 填写数据库密码、JWT密钥、AI API Key 等
```

### 6. 启动

```bash
# 开发模式
npm run dev

# 或使用启动脚本
bash start.sh        # Linux/macOS
.\start.ps1          # Windows
```

### 7. 访问

- 前端: http://localhost:5173
- 后端: http://localhost:3004

## 目录结构

```
weekly_ai/
├── apps/
│   ├── server/        # 后端（Express + TypeScript）
│   ├── forent/        # 前端（Vite + React + TypeScript）
│   └── LLM_ai/        # AI 相关脚本
├── scripts/
│   ├── init_db.sh     # 数据库初始化（Linux/macOS）
│   ├── init_db.ps1    # 数据库初始化（Windows）
│   └── setup.ps1      # 依赖安装脚本（Windows）
├── ecosystem.config.js # PM2 部署配置
├── start.sh            # 一键启动（Linux/macOS）
├── start.ps1           # 一键启动（Windows）
└── deploy.sh           # 部署脚本
```

## 环境变量说明

| 变量 | 说明 | 默认值 |
|------|------|--------|
| HOST | 后端绑定地址 | 0.0.0.0 |
| PORT | 后端端口 | 3004 |
| DB_HOST | 数据库主机 | 127.0.0.1 |
| DB_PORT | 数据库端口 | 3306 |
| DB_USER | 数据库用户 | root |
| DB_PASSWORD | 数据库密码 | - |
| DB_NAME | 数据库名 | weekly_ai |
| JWT_SECRET | JWT 密钥 | - |
| DASHSCOPE_API_KEY | AI API Key | - |
| DEEPSEEK_MODEL | AI 模型 | deepseek-v3.2 |

## 部署

项目支持 PM2 部署：

```bash
pm2 start ecosystem.config.js
```

## License

MIT
