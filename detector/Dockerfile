FROM ghcr.io/astral-sh/uv:0.12.15-python3.12-trixie-slim
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 PYTHONUNBUFFERED=1 PATH=/app/.venv/bin:$PATH OPENBLAS_NUM_THREADS=2
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY rigdetect rigdetect
RUN useradd -u 10001 rig
USER rig
CMD ["python", "-m", "rigdetect.live"]
