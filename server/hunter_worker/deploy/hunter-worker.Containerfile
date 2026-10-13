# Rootless Podman fallback for Hunter's browser worker (spec R47).
#
# Use this ONLY where the host kernel forbids unprivileged user namespaces, so
# Chromium cannot run its own sandbox under systemd (the spike reports
# `sandbox: false`). The answer is never to switch the sandbox off: it is this container,
# where the sandbox runs inside the container's own user namespace.
#
# NOT TESTED in the environment that wrote it (no Podman there). Before
# enabling the worker this way, run the spike inside the container with
# `--probe-egress` and require it to pass: the container path has no
# `IPAddressDeny`, so the egress block is yours to build and to prove
# (docs/OPERATIONS.md, "Validate Chromium on the host").
#
# Build from the repository root, with the Playwright version the lock pins:
#   podman build -f server/hunter_worker/deploy/hunter-worker.Containerfile \
#     --build-arg PLAYWRIGHT_VERSION=<version in server/requirements.txt> \
#     -t hunter-worker .
# The base image tag moves; pin it by digest once you have chosen one.

ARG PLAYWRIGHT_VERSION
FROM mcr.microsoft.com/playwright/python:v${PLAYWRIGHT_VERSION}-noble

WORKDIR /app
COPY server/requirements.txt /app/server/requirements.txt
RUN pip install --no-cache-dir --require-hashes -r /app/server/requirements.txt
COPY server/ /app/server/
# The worker's image holds no secret, in any layer: `.containerignore` keeps the API's server/.env (and keys and
# virtualenvs) out of the build context, and this fails the build if one got in anyway.
RUN test -z "$(find /app \( -name '.env*' -o -name 'id_rsa*' -o -name 'id_ed25519*' -o -name '.venv' -o -name '*.pem' -o -name '*.key' -o -name '*.p12' \) -print -quit)"

# The image's own unprivileged user. The broker socket is bind-mounted from the
# host (`-v /run/hunter:/run/hunter`) and DATABASE_URL comes from --env-file.
USER pwuser
ENV PYTHONDONTWRITEBYTECODE=1
ENTRYPOINT ["python", "-m", "server.hunter_worker"]
