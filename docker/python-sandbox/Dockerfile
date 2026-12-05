FROM python:3.12-slim

# Create unprivileged non-root user for isolated script execution
RUN useradd --create-home --shell /bin/bash sandbox

RUN pip install --no-cache-dir \
    pandas==2.2.3 \
    openpyxl==3.1.5 \
    numpy==2.1.3

USER sandbox
WORKDIR /home/sandbox

ENTRYPOINT ["python3"]
