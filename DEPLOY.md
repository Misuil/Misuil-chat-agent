# Deploy

## 1. Prepare Server

Use Ubuntu 22.04/24.04 with Node.js 20+, Git, Nginx, and PM2.

```bash
sudo apt update
sudo apt install -y git curl nginx
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.7/install.sh | bash
source ~/.bashrc
nvm install 20
npm install -g pm2
```

## 2. Configure App

```bash
git clone <your-repo-url>
cd vue-agent-yuan
npm ci
cp .env.example .env.local
nano .env.local
```

Fill `QWEN_API_KEY` in `.env.local`. Keep `SERVER_HOST=127.0.0.1` when using Nginx reverse proxy.

## 3. Build And Run

```bash
npm run build
npm run pm2:start
pm2 save
```

Check the app locally on the server:

```bash
curl http://127.0.0.1:8787/api/health
```

## 4. Configure Nginx

Copy `deploy/nginx.conf.example` to an Nginx site config and replace `example.com`.

```bash
sudo cp deploy/nginx.conf.example /etc/nginx/sites-available/misuil
sudo nano /etc/nginx/sites-available/misuil
sudo ln -s /etc/nginx/sites-available/misuil /etc/nginx/sites-enabled/misuil
sudo nginx -t
sudo systemctl reload nginx
```

The `/api/chat/stream` block disables proxy buffering so SSE token streaming stays incremental.
