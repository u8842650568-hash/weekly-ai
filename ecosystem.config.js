const path = require('path');

module.exports = {
  apps: [
    {
      name: 'weekly-ai-server',
      cwd: __dirname,
      script: 'apps/server/src/index.ts',
      interpreter: 'npx',
      interpreter_args: 'tsx',
      watch: false,
    },
    {
      name: 'weekly-ai-forent',
      cwd: __dirname,
      script: 'apps/forent/node_modules/vite/bin/vite.js',
      watch: false,
    }
  ]
};
