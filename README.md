# Удалённый браузер (Remote Browser)

Сервис для безопасного просмотра сайтов в изолированном браузере: один контейнер с noVNC на внешний IP, сессия 60 минут, таймер с 55-й минуты.

## Локальный запуск (Docker Compose)

1. **Соберите образ браузера** (нужен для создания контейнеров по требованию):
   ```bash
   docker compose build browser-pod
   ```

2. **Запустите сервисы:**
   ```bash
   docker compose up -d
   ```

3. **Откройте в браузере:** [http://localhost:3000](http://localhost:3000)

   Session Manager выдаст сессию и создаст контейнер с браузером (noVNC). Страница покажет таймер и iframe с удалённым рабочим столом.

4. **Остановка:**
   ```bash
   docker compose down
   ```

## Структура проекта

```
browserlink/
├── session-manager/     # Node.js: API сессий, Redis, создание контейнеров через Docker API
├── browser-pod/         # Образ: Ubuntu + Xfce + noVNC + Firefox
├── frontend/            # HTML + таймер (раздаётся через Session Manager)
├── k8s/                 # Манифесты Kubernetes
├── nginx/               # Пример конфига nginx (HTTPS + Basic Auth)
└── docker-compose.yml
```

## Требования

- Docker и Docker Compose
- Для «один контейнер на IP» нужен доступ к сокету Docker (на macOS/Windows — Docker Desktop)

## Запуск без Docker (только проверить фронт и API)

```bash
cd session-manager && npm install && npm start
```

Откройте http://localhost:3000. Сессии будут в «mock»-режиме (без реальных контейнеров браузера), если Docker недоступен.
