#!/bin/bash
# 周报AI - 一键部署脚本
# 用法：bash deploy.sh

set -e

cd "$(dirname "$0")/weekly_ai"

echo "========================================"
echo " 周报AI - 一键部署"
echo "========================================"

# 1. 修复权限
echo "[1/4] 修复文件权限..."
chown -R $USER:$USER .
find . -path "*/node_modules/.bin/*" -exec chmod +x {} \; 2>/dev/null || true
echo "      ✓ 完成"

# 2. 安装依赖
echo "[2/4] 安装依赖..."
npm install --silent
npm run install:all --silent
echo "      ✓ 完成"

# 3. 停止旧服务（如果有）
echo "[3/4] 配置 PM2..."
pm2 delete all 2>/dev/null || true
echo "      ✓ 完成"

# 4. 启动服务
echo "[4/4] 启动服务..."
pm2 start ecosystem.config.js
pm2 save
echo "      ✓ 完成"

echo ""
echo "========================================"
echo " ✅ 部署完成！"
echo "========================================"
echo ""
echo "服务地址："
echo "  - 前端: http://localhost:5173"
echo "  - 后端: http://localhost:3004"
echo ""
echo "PM2 命令："
echo "  - 查看状态: pm2 list"
echo "  - 查看日志: pm2 logs"
echo "  - 重启: pm2 restart all"
echo "  - 停止: pm2 stop all"
echo ""
