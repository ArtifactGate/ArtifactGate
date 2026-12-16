# CI image for test.yaml / mysql.yaml, built on the tower by each run's `ci-image` step (a cache hit while
# nothing here, .nvmrc or the @playwright/test pin changes). Saves the apt, helm and Chromium downloads per run.
ARG NODE=26
FROM node:${NODE}-trixie
ARG PLAYWRIGHT
# helm is required in CI (tests/helm.test.ts)
ARG HELM_VERSION=v4.3.3
ARG HELM_SHA256=6cdf79e68da335e67f615c89c9ff090ff4733dbfef5ee8fd5f93ffbdd7460656
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
# Node >= 25 no longer bundles corepack; the steps run `corepack enable` for package.json's pnpm pin.
RUN npm install -g --silent corepack
# pg_dump (Postgres backup test), mysqldump/mysql (MySQL backup round trip; Debian's is MariaDB's client)
# MariaDB's client verifies server certificates by default; CI's MySQL 9 service has a self-signed one.
RUN mkdir -p /etc/mysql/conf.d && printf '[client]\nssl-verify-server-cert=off\n' > /etc/mysql/conf.d/ci-client.cnf
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends postgresql-client default-mysql-client \
 && rm -rf /var/lib/apt/lists/*
RUN curl -fsSLo /tmp/helm.tgz "https://get.helm.sh/helm-${HELM_VERSION}-linux-amd64.tar.gz" \
 && echo "${HELM_SHA256}  /tmp/helm.tgz" | sha256sum -c - \
 && tar -xzf /tmp/helm.tgz -C /usr/local/bin --strip-components=1 linux-amd64/helm && rm /tmp/helm.tgz
RUN test -n "$PLAYWRIGHT" && npx -y "playwright@${PLAYWRIGHT}" install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/* /root/.npm
