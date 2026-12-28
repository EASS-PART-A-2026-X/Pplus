# Lightweight non-root container for Pplus scheduled backups and maintenance.
# BASE_REGISTRY: optional registry prefix ending with a trailing slash (empty = Docker Hub).
ARG BASE_REGISTRY=""

FROM ${BASE_REGISTRY}postgres:16-alpine

LABEL org.opencontainers.image.title="pplus-backups" \
      org.opencontainers.image.description="Encrypted off-host pg_dump backups and scheduled maintenance for Pplus" \
      org.opencontainers.image.licenses="UNLICENSED"

RUN apk add --no-cache \
        age \
        aws-cli \
        bash \
        ca-certificates \
        curl \
        jq \
        supercronic \
        tzdata

RUN addgroup -S -g 10001 backup \
    && adduser -S -u 10001 -G backup -h /var/lib/pplus-backups -s /sbin/nologin backup \
    && mkdir -p /var/lib/pplus-backups /var/lib/pplus-metrics /etc/pplus \
    && chown -R backup:backup /var/lib/pplus-backups /var/lib/pplus-metrics /etc/pplus

COPY backup.sh restore.sh restore-drill.sh maintenance.sh /usr/local/bin/
COPY crontab /etc/pplus/crontab

# Normalise CRLF (Windows checkouts) and enforce script permissions.
RUN sed -i 's/\r$//' \
        /usr/local/bin/backup.sh \
        /usr/local/bin/restore.sh \
        /usr/local/bin/restore-drill.sh \
        /usr/local/bin/maintenance.sh \
        /etc/pplus/crontab \
    && chmod 0755 \
        /usr/local/bin/backup.sh \
        /usr/local/bin/restore.sh \
        /usr/local/bin/restore-drill.sh \
        /usr/local/bin/maintenance.sh \
    && chmod 0644 /etc/pplus/crontab \
    && supercronic -test /etc/pplus/crontab

ENV TZ=UTC \
    BACKUP_RETENTION_DAYS=30 \
    BACKUP_PREFIX=pplus \
    BACKUP_METRICS_FILE=/var/lib/pplus-metrics/pplus_backup.prom \
    LEDGER_METRICS_FILE=/var/lib/pplus-metrics/pplus_ledger.prom

USER backup
WORKDIR /var/lib/pplus-backups

ENTRYPOINT ["supercronic"]
CMD ["/etc/pplus/crontab"]
