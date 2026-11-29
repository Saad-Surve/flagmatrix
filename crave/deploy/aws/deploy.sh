#!/bin/bash
# Redeploys the demo on the EC2 instance from the bundle in S3. Idempotent.
# Run by the release workflow over SSM (see .github/workflows/release.yml):
#   DEPLOY_BUCKET=<bucket> FLAGMATRIX_IMAGE=<user>/flagmatrix:sha-<sha> bash deploy.sh
set -euxo pipefail
exec > >(tee /var/log/flagmatrix-redeploy.log) 2>&1
cd /opt
# Stop the previous (pre-v2) stack if it's still running; keep its data volumes.
if [ -d /opt/flagmatrix ]; then (cd /opt/flagmatrix && docker compose --profile tls down --remove-orphans) || true; fi
rm -rf /opt/fm2.new && mkdir -p /opt/fm2.new
aws s3 cp "s3://${DEPLOY_BUCKET:-flagmatrix-deploy-967427981837}/flagmatrix-main.tgz" /tmp/fm-main.tgz
tar xzf /tmp/fm-main.tgz -C /opt/fm2.new 2>/dev/null
# Keep secrets from a previous v2 deploy, if any (the folder was called demo/ before it became crave/).
if [ -f /opt/fm2/crave/.env ]; then cp /opt/fm2/crave/.env /opt/fm2.new/crave/.env
elif [ -f /opt/fm2/demo/.env ]; then cp /opt/fm2/demo/.env /opt/fm2.new/crave/.env; fi
# Stop the old compose project "demo" (pre-rename) before the new "crave" project starts; its volumes are kept.
docker compose -p demo down --remove-orphans || true
rm -rf /opt/fm2 && mv /opt/fm2.new /opt/fm2
cd /opt/fm2/crave
cp deploy/aws/docker-compose.aws.yml deploy/aws/Caddyfile.aws .
TOKEN=$(curl -sX PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 300')
IP=$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/public-ipv4)
D="${IP//./-}.sslip.io"
if [ ! -f .env ]; then
  (umask 077; {
    echo "SITE_DOMAIN=$D"
    echo "FLAGSMITH_DOMAIN=flagsmith.$D"
    echo "DJANGO_SECRET_KEY=$(openssl rand -hex 32)"
    echo "WAREHOUSE_CREDENTIALS_SECRET=$(openssl rand -hex 32)"
    echo "FLAGMATRIX_STUDIO_TOKEN=$(openssl rand -base64 18 | tr -d '/+=')"
    echo "FLAGSMITH_ADMIN_PASSWORD=$(openssl rand -base64 18 | tr -d '/+=')"
  } > .env)
fi
# Older .env files predate these keys; add any that are missing without touching the rest.
grep -q '^FLAGSMITH_ADMIN_PASSWORD=' .env || (umask 077; echo "FLAGSMITH_ADMIN_PASSWORD=$(openssl rand -base64 18 | tr -d '/+=')" >> .env)
# The domain lives in .env, so a custom one (e.g. flagmatrix.duckdns.org) survives redeploys.
D="$(sed -n 's/^SITE_DOMAIN=//p' .env)"
chmod 644 docker-compose.aws.yml Caddyfile.aws
# Public URLs for the app config.
sed -e "s|publicUrl: http://localhost:3000|publicUrl: https://crave.$D|" \
    -e "s|browserApiUrl: http://localhost:8000/api/v1|browserApiUrl: https://flagsmith.$D/api/v1|" \
    flagmatrix.yml > flagmatrix.aws.yml
grep -E "publicUrl|browserApiUrl" flagmatrix.aws.yml
C="docker compose -f docker-compose.yml -f docker-compose.aws.yml"
# Free disk from the previous stack before building.
docker image prune -af >/dev/null || true
docker builder prune -af >/dev/null || true
df -h / | tail -1
$C build crave-web crave-pricing
$C pull flagmatrix caddy
$C up -d --no-build --remove-orphans
docker image prune -af >/dev/null || true
$C ps --format '{{.Service}} {{.State}}'
echo "FLAGMATRIX DEPLOYED ${FLAGMATRIX_IMAGE:-saadsurve1702/flagmatrix:latest} at https://$D"
