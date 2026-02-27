# Browser container: Debian 12 (firefox-esr в репозиториях) + Xfce + noVNC
FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y \
    xfce4 xfce4-goodies \
    firefox-esr \
    xvfb x11vnc \
    wget python3-novnc websockify \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /browser/.vnc
# Optional: set VNC password (noVNC can use it)
RUN echo "browser" | vncpasswd -f > /browser/.vnc/passwd 2>/dev/null || true
RUN chmod 700 /browser/.vnc 2>/dev/null || true

COPY startup.sh /browser/startup.sh
RUN chmod +x /browser/startup.sh

ENV DISPLAY=:1
EXPOSE 6080

ENTRYPOINT ["/browser/startup.sh"]
