#!/bin/bash
set -e

MODE="${1:-dev}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "========================================"
echo "  周报AI - 一键启动脚本"
echo "========================================"
echo ""

cd "$SCRIPT_DIR"

if [ ! -d "apps/server/node_modules" ]; then
    echo "[1/3] 安装后端依赖..."
    cd apps/server
    npm ci
    cd "$SCRIPT_DIR"
fi

if [ ! -d "apps/forent/node_modules" ]; then
    echo "[2/3] 安装前端依赖..."
    cd apps/forent
    npm ci
    cd "$SCRIPT_DIR"
fi

if [ ! -f "apps/server/.env" ]; then
    if [ -f "apps/server/.env.example" ]; then
        echo "[3/3] 复制环境配置文件..."
        cp apps/server/.env.example apps/server/.env
        echo "已创建 .env 文件，请检查配置后重新运行"
        exit 0
    else
        echo "错误: 缺少 .env.example 文件"
        exit 1
    fi
fi

if [ "$MODE" = "dev" ]; then
    echo "[启动] 开发模式 (前后端并行启动)..."
    echo "  - 后端: http://localhost:3004"
    echo "  - 前端: http://localhost:5173"
    echo ""
    npm run dev
elif [ "$MODE" = "start" ]; then
    echo "[构建] 生产模式..."
    echo "  构建后端..."
    npm run build:server
    
    echo "  构建前端..."
    npm run build:forent
    
    echo "[启动] 生产模式..."
    echo "  - 后端: http://localhost:3004"
    echo "  - 前端: http://localhost:4173 (preview)"
    echo ""
    npm run start
else
    echo "用法: ./start.sh [dev|start]"
    echo "  dev   - 开发模式 (默认)"
    echo "  start - 生产模式 (构建后启动)"
fi
