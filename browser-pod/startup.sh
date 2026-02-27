#!/bin/bash
set -e
export DISPLAY=:1

# Virtual framebuffer
Xvfb :1 -screen 0 1024x768x24 &
XVFB_PID=$!
sleep 2

# VNC server on display :1 (port 5900)
x11vnc -display :1 -forever -shared -rfbport 5900 -nopw &
VNC_PID=$!
sleep 1

# noVNC (websockify) on 6080
websockify --web /usr/share/novnc 6080 localhost:5900 &
WS_PID=$!
sleep 1

# Desktop and browser
startxfce4 &
sleep 3
firefox-esr --display=:1 &
FIREFOX_PID=$!

# Keep container running; optional: exit after SESSION_TTL
SESSION_TTL=${SESSION_TTL:-60}
sleep $((SESSION_TTL * 60)) 2>/dev/null || wait $FIREFOX_PID
