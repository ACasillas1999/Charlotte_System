module.exports = {
  apps: [
    {
      name: 'frontend',
      cwd: 'C:/xampp/htdocs/pruebaredes/frontend',
      script: 'node_modules/vite/bin/vite.js',
      args: '--host',
      interpreter: 'node',
      env: {
        NODE_ENV: 'development',
      },
    },
  ],
};
