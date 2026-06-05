module.exports = {
  apps: [
    {
      name: 'misuil',
      script: './server/index.js',
      cwd: __dirname,
      interpreter: 'node',
      env: {
        NODE_ENV: 'production',
        SERVER_HOST: '127.0.0.1',
        SERVER_PORT: '8787'
      },
      max_memory_restart: '512M',
      time: true
    }
  ]
};
