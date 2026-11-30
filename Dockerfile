FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# git + node/npm are for update_skills.sh tooling (submodules, `npx skills`).
RUN apt-get update \
    && apt-get install -y --no-install-recommends git nodejs npm \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .

# Railway sets $PORT; server.py binds 0.0.0.0:$PORT (default 8000).
# MCP_API_KEY must be provided at runtime - never baked into the image.
EXPOSE 8000
CMD ["python", "server.py"]
