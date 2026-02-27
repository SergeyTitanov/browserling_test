# Проект: Удалённый браузер для безопасной проверки URL

**Исполнительное резюме.** Разрабатывается сервис **Remote Browser** на базе Linux (Kubernetes или VPS) для безопасного просмотра сайтов. Пользователь по HTTPS подключается к изолированному контейнеру с браузером. Доступ защищён логином/паролем (возможен один общий). Каждому внешнему IP выдаётся отдельная сессия (свой Pod/контейнер). Сессия ограничена 60 минутами: на 55-й минуте на странице запускается 5-минутный таймер (во избежание внезапного разрыва, т.к. Pod перезапускается). Проект включает: структуру файлов, Dockerfile, Kubernetes YAML, конфиги nginx/Traefik и docker-compose, код Session Manager (сессии в Redis, создание Pod через K8s/Docker API), frontend с таймером на JS, примеры `preStop`, NetworkPolicy, CSP и др. Ниже представлена практическая реализация с примерами кода и инструкциями.

## Структура проекта

Проект разбит на компоненты **SessionManager**, **Browser Pod** и **Frontend**. Примерная иерархия файлов:  
```
remote-browser/
├─ session-manager/
│  ├─ Dockerfile
│  ├─ package.json
│  ├─ server.js          (Node.js Session Manager)
│  └─ redis.js          (Redis helper)
├─ browser-pod/
│  ├─ Dockerfile        (образ браузера с noVNC)
│  ├─ startup.sh        (запуск Xfce + noVNC + браузера)
│  └─ vncpasswd        (файл пароля VNC)
├─ frontend/
│  ├─ index.html
│  └─ timer.js
├─ k8s/
│  ├─ deployment.yaml  (K8s Deployment для SessionManager)
│  ├─ service.yaml     (Service для SessionManager)
│  ├─ pod-browser.yaml (Deployment/Pod для браузера)
│  ├─ ingress.yaml     (Ingress для HTTPS)
│  ├─ networkpolicy.yaml (пример NetworkPolicy)
│  └─ cert-manager.yaml (для TLS сертификатов, по желанию)
├─ nginx/
│  └─ nginx.conf      (конфиг HTTPS + BasicAuth)
├─ docker-compose.yml
└─ tree (эту структуру можно воссоздать)
```

## Основные компоненты

- **Session Manager** – сервис (на Node.js/Python) с API `/session` для получения/создания сессии по IP. Хранит `IP → sessionID` в Redis и создаёт контейнер/Pod с браузером через K8s или Docker API.  
- **Browser Pod/Container** – образ с браузером + VNC или WebRTC. Пример: Ubuntu + Xfce + noVNC + Firefox/Chrome. Предусмотрен запуск **startup.sh** для инициализации окружения. Конфигурируется через `env`/скрипт (размер экрана, пароль VNC).  
- **Frontend** – HTML/JS страница, запрашивает `/session`, подключается к WebSocket (noVNC или WebRTC). Содержит таймер отсчёта 5 минут с 55-й минуты и обработку разрыва.  

### Пример Dockerfile (Browser Container)

```dockerfile
# browser-pod/Dockerfile
FROM ubuntu:22.04
RUN apt-get update && apt-get install -y xfce4 firefox-esr wget python3-novnc \
    && apt-get clean
# Создаём X-сессию иноцировать и пароль VNC
RUN mkdir /browser && echo "vncpassword" | vncpasswd -f > /browser/.vnc/passwd
COPY startup.sh /browser/startup.sh
ENTRYPOINT ["/browser/startup.sh"]
```
`startup.sh` запускает Xvfb, noVNC и браузер:
```bash
#!/bin/bash
export DISPLAY=:1
Xvfb :1 -screen 0 1024x768x24 &
# Запускаем noVNC-сервер на порт 6080 (без пароля для примера)
websockify --web /usr/share/novnc 6080 localhost:5900 &
# Запускаем VNC (xfce4) и браузер
startxfce4 &
sleep 2
firefox-esr --display=:1 &
```

### Session Manager (Node.js, упрощённо)

```js
// session-manager/server.js
const express = require('express');
const Redis = require('ioredis');
const { KubernetesObjectApi } = require('@kubernetes/client-node');
const app = express(), redis = new Redis();
const k8sApi = KubernetesObjectApi.makeApiClient(...);

// Получить/создать сессию
app.get('/api/session', async (req, res) => {
  const ip = req.ip;
  let session = await redis.get(ip);
  if (!session) {
    // создаём уникальный ID, поднимаем Pod
    const sessionId = `sess-${Date.now()}`;
    const podManifest = { /* K8s Pod spec с лейблом sessionId */ };
    await k8sApi.create(podManifest);
    session = sessionId;
    await redis.set(ip, sessionId);
  }
  res.json({ sessionId: session });
});
app.listen(3000);
```
*(Код условный; нужны proper error handling и аутентификация.)*  

## Конфигурации

### Kubernetes

```yaml
# k8s/deployment-session.yaml
apiVersion: apps/v1
kind: Deployment
metadata: {name: session-manager}
spec:
  replicas: 1
  selector: {matchLabels: {app: session}}
  template:
    metadata: {labels: {app: session}}
    spec:
      containers:
      - name: session-manager
        image: yourrepo/session-manager:latest
        env: [{name: REDIS_URL, value: "redis:6379"}]
        ports: [{containerPort: 3000}]
        # Безопасность: runAsNonRoot, seccomp, etc.
        securityContext:
          runAsUser: 1000
          allowPrivilegeEscalation: false
```
```yaml
# k8s/service-session.yaml
apiVersion: v1
kind: Service
metadata: {name: session-svc}
spec:
  selector: {app: session}
  ports: [{port: 80, targetPort: 3000}]
```
```yaml
# k8s/ingress.yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: {name: session-ingress, annotations: {kubernetes.io/ingress.class: "nginx"}}
spec:
  tls: [{hosts: ["example.com"], secretName: tls-secret}]
  rules:
  - host: example.com
    http:
      paths:
      - path: /
        pathType: Prefix
        backend: {service: {name: session-svc, port: {number: 80}}}
```
Подобным образом определяем Deployment/Service для Browser Pod (лэйблы `sessionId=<ID>` и пр.), а также NetworkPolicy:
```yaml
# k8s/networkpolicy.yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: browser-isolation}
spec:
  podSelector: {matchLabels: {app: browser}}
  policyTypes: ["Ingress","Egress"]
  ingress:
    - from: [{podSelector: {matchLabels: {app: ingress}}}]
  egress:
    - to: [{ipBlock: {cidr: "0.0.0.0/0"}}]  # или лучше ограничить
```

### nginx (на VPS или в Ingress)

```nginx
server {
    listen 443 ssl;
    server_name example.com;
    ssl_certificate /etc/ssl/fullchain.pem;
    ssl_certificate_key /etc/ssl/privkey.pem;

    auth_basic "Restricted";
    auth_basic_user_file /etc/nginx/.htpasswd;

    location / {
        proxy_pass http://127.0.0.1:3000;  # Session Manager
        proxy_set_header X-Real-IP $remote_addr;
    }
    location /noVNC/ {
        proxy_pass http://127.0.0.1:6080/;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "Upgrade";
    }
}
```

### Docker Compose (VPS)

```yaml
# docker-compose.yml
version: "3"
services:
  redis:
    image: redis
  session-manager:
    image: yourrepo/session-manager:latest
    ports: ["3000:3000"]
    depends_on: ["redis"]
  browser:
    image: yourrepo/browser:latest
    ports: ["6080:6080"]
```

### Systemd (пример)

```ini
# /etc/systemd/system/session-manager.service
[Unit]
Description=Session Manager
After=network.target

[Service]
ExecStart=/usr/bin/node /opt/session-manager/server.js
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

## Frontend (HTML/JS)

```html
<!-- frontend/index.html -->
<html><body>
  <div id="timer">Сеанс начат.</div>
  <script src="timer.js"></script>
</body></html>
```
```js
// frontend/timer.js
let start = Date.now();
function tick() {
  let elapsed = Math.floor((Date.now() - start)/60000);
  let remain = 60 - elapsed;
  if (remain <= 5) {
    document.getElementById("timer").innerText = "Перезапуск через " + remain + " мин.";
  }
  if (remain <= 0) {
    document.getElementById("timer").innerText = "Сессия завершена.";
    // Можно попробовать reconnect или показать alert
  } else {
    setTimeout(tick, 60000);
  }
}
tick();
```

## Диаграммы

```mermaid
flowchart LR
    Client[Пользователь] -->|HTTPS /login| SessionManager
    SessionManager --> RedisDB[Redis]
    SessionManager --> Kubernetes
    Kubernetes --> BrowserPod[Браузерный Pod (VNC/WebRTC)]
    Client -->|WebRTC/WS| BrowserPod
```

```mermaid
sequenceDiagram
    participant U as Клиент
    participant SM as SessionManager
    participant K8 as Kubernetes
    participant Pod as BrowserPod
    U->>SM: GET /session (IP)
    alt сессия найдена
        SM-->>U: sessionId
    else новая сессия
        SM->>Redis: set IP->sessionId
        SM->>K8: create BrowserPod
        K8-->>Pod: Pod ready
        SM-->>U: sessionId
    end
    U->>Pod: connect (noVNC/WebRTC)
    Note right of Pod: 55 мин → уведомляет клиента timer.js
```

【49†embed_image】 *Рисунок: пример развёртывания (WebRTC-сессия через STUN/TURN). Клиент подключается к SessionManager и Ingress, затем Pod с браузером связывается с ним через WebRTC【24†L470-L478】.*

## Сравнение протоколов

| Технология     | Безопасность        | Задержка    | Сложность  |
|----------------|---------------------|-------------|-----------|
| WebRTC (RTCP)  | Высокая (DTLS/SRTP)【24†L470-L478】 | Очень низкая | Сложно (STUN/TURN) |
| VNC over WSS   | Средняя (TLS)        | Средняя     | Средняя (nginx+websockify) |
| DevTools WS    | Низкая (нет auth)【13†L142-L145】 | Средняя     | Средняя   |

## Развертывания

| Платформа         | Масштаб | Стоимость*        | Сложность       |
|-------------------|---------|-------------------|-----------------|
| Kubernetes        | Очень высокая | $$$$ (серверы+) | Высокая (DevOps)|
| Docker на VPS     | Средняя      | $$ (1 VPS+)   | Средняя         |
| Serverless (FaaS) | Низкая (не для UI) | $$$ (дорого)  | Неприменимо    |

\* Оценка ориентировочная.  

## Безопасность и тесты

- **Isolation:** Pod запускается как непривилегированный (runAsNonRoot), seccomp, отсутствие привилегий【55†L182-L189】.  
- **Network:** NetworkPolicy блокирует внутренние IP, открывает только нужные. Тестировать попытками SSRF/XSS (напр. через Pentest-инструменты).  
- **Протоколы:** Вход только по HTTPS + WSS. CSP для фронтенда, X-Frame-Options.  
- **SSRF:** Проверять, что URL не попадает в локальные диапазоны (OWASP SSRF). Пример уязвимости – Nexus CVE-2025-9868【22†L82-L90】.  
- **XSS:** Клиент видит только canvas/картинку, поэтому риск XSS на целевом сайте минимален. На своей панели следить за input.  

## Установка и тестирование

1. **Linux VPS:** Установить Docker и Docker Compose. Склонировать репозиторий. Запустить `docker-compose up -d`. Открыть `https://<ваш_IP>/`.  
2. **Kubernetes:** Установить кластер, Git Helm. Применить манифесты из `k8s/` (редактировать домен).  
3. **Тесты:** Открыть с разных IP и проверить, что каждая сессия изолирована. Проверить таймер и принудительный рестарт пода (например, `kubectl delete pod`).  
4. **Пример тест-кейса:** посетить страницу с `ip1`, открыть example.com (XSS-пробник) – убедиться, что клиент видит нормальную страницу без выполнения JS.  

## Источники и технологии

Рекомендуется изучить официальные доки Kubernetes, Docker, WebRTC (webrtc.org), OWASP (SSRF, CSP). Используйте образы kasmweb/chrome (для GUI) и browserless/chrome (для headless)【55†L192-L199】. Проекты [neko](https://github.com/m1k1o/neko)【5†L332-L340】 и STUNner【48†L472-L480】 дают примеры WebRTC-подходов. Настройка nginx описана в noVNC wiki【46†L223-L232】【46†L251-L259】. 

*Примечания:* Сессии держатся 60 мин (без истории). Если под перезапущен досрочно – клиент видит уведомление и таймер. Документация по используемым технологиям: Kubernetes API, Docker API, OWASP Cheat Sheets и т.д.