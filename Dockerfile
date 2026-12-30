FROM python:3.12-slim
WORKDIR /app
COPY pyproject.toml ./
COPY finserver ./finserver
RUN pip install --no-cache-dir .
COPY index.html style.css app.js ./
RUN useradd --uid 1000 --create-home app && mkdir /data && chown app /data
USER app
# The page files are served from the folder above the package, so run from the sources.
ENV PYTHONPATH=/app FIN_DB=/data/financial.db FIN_HOST=0.0.0.0 TZ=America/Sao_Paulo
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s CMD ["python", "-c", "import urllib.request as u; u.urlopen('http://127.0.0.1:8000/health', timeout=3)"]
CMD ["python", "-m", "finserver", "serve"]
