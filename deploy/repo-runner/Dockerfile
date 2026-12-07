# Built only by the operator, never from an agent's worktree.
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium git ca-certificates fonts-liberation && rm -rf /var/lib/apt/lists/*
COPY node /usr/local/bin/node
COPY --chown=1000:1000 pnpm /opt/pnpm
RUN ln -s /opt/pnpm/bin/pnpm.cjs /usr/local/bin/pnpm && printf '#!/bin/sh\nexec chromium --no-sandbox "$@"\n' >/usr/local/bin/test-chrome && chmod 755 /usr/local/bin/test-chrome
COPY --chown=1000:1000 node_modules /deps/node_modules
COPY pnpm-lock.yaml /deps/pnpm-lock.yaml
ENV HOME=/tmp/home CHROME_BIN=/usr/local/bin/test-chrome CI=true
USER 1000:1000
