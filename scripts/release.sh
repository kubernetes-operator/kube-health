#!/usr/bin/env bash
# Build & publish a release. Image → container registry, chart → Git (ArgoCD renders it from the repo).
#   scripts/release.sh 0.5.1                   # build + push image, bump chart/app versions
#   AIRGAP=1 scripts/release.sh 0.5.1          # also write dist/ (image tar + packaged chart) for offline transfer
#   OCI=oci://harbor.example/kube-health scripts/release.sh 0.5.1   # also push the chart as OCI (optional)
set -euo pipefail
cd "$(dirname "$0")/.."
VER=${1:?version required (e.g. 0.5.1)}
REG=${REGISTRY:-registry.local.cloud:5000/playcehealth/kube-health-ui}
sed -i "s/\"version\": \"[^\"]*\"/\"version\": \"$VER\"/" app/package.json
sed -i "s/^version: .*/version: $VER/; s/^appVersion: .*/appVersion: \"$VER\"/" charts/kube-health/Chart.yaml
node --test tests/unit/*.test.mjs tests/integration/*.test.mjs
helm lint charts/kube-health --set cluster.id=ci >/dev/null
docker build -f app/deploy/Dockerfile -t "$REG:$VER" app/
docker push "$REG:$VER"
DIGEST=$(docker inspect --format '{{index .RepoDigests 0}}' "$REG:$VER")
echo "pushed $DIGEST"
if [ -n "${AIRGAP:-}" ]; then
  mkdir -p dist
  docker save "$REG:$VER" | gzip > "dist/kube-health-ui-$VER.tar.gz"
  helm package charts/kube-health -d dist
  (cd dist && sha256sum kube-health-ui-$VER.tar.gz kube-health-$VER.tgz > SHA256SUMS-$VER)
  echo "air-gap bundle in dist/"
fi
if [ -n "${OCI:-}" ]; then helm package charts/kube-health -d dist && helm push "dist/kube-health-$VER.tgz" "$OCI"; fi
echo "Next: set image.tag=$VER in deploy/clusters/*/values.yaml, commit, push → ArgoCD syncs."
