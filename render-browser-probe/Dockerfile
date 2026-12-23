FROM mcr.microsoft.com/playwright/python:v1.64.1-noble
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app
RUN pip install --no-cache-dir playwright==1.64.1
COPY probe.py /app/probe.py
USER pwuser
EXPOSE 10000
CMD ["python", "/app/probe.py"]
