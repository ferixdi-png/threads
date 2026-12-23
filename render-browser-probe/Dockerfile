FROM caddy:2.10.2-alpine AS proxy
FROM mcr.microsoft.com/playwright/python:v1.64.1-noble
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends xvfb x11vnc novnc websockify openbox && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir playwright==1.64.1
COPY --from=proxy /usr/bin/caddy /usr/bin/caddy
COPY probe.py entrypoint.sh Caddyfile /app/
COPY extension /app/extension
USER pwuser
EXPOSE 10000
CMD ["bash", "/app/entrypoint.sh"]
