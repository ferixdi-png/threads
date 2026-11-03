FROM mcr.microsoft.com/playwright/python:v1.64.1-noble

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    FERIXDI_DATA_DIR=/data \
    DISPLAY=:99

RUN apt-get update && apt-get install -y --no-install-recommends \
    tigervnc-standalone-server tigervnc-tools websockify openbox dbus-x11 fonts-liberation curl \
    && mkdir -p /opt/novnc \
    && curl -fsSL https://github.com/novnc/noVNC/archive/refs/tags/v1.3.0.tar.gz | tar -xz --strip-components=1 -C /opt/novnc \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements-server.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY app.py /app/app.py
COPY server /app/server
COPY docker/entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh && mkdir -p /data

EXPOSE 6080
ENTRYPOINT ["/app/entrypoint.sh"]
