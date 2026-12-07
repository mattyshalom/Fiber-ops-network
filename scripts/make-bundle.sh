#!/bin/sh
# Collect the files a customer's server needs to run FiberOps without the source code
# (docs/p14-updates.md, U4). The image build runs this and keeps the result in
# /opt/fiberops-bundle, so every release image carries its own matching files:
# scripts/install.sh takes them out on first install, and scripts/updater.sh on every update.
#
#   sh scripts/make-bundle.sh <output folder>
#
# POSIX sh: it runs in the Alpine build stage.
set -eu
out=${1:?usage: make-bundle.sh <output folder>}
cd "$(dirname "$0")/.."
rm -rf "$out"
mkdir -p "$out/scripts" "$out/docker" "$out/docs"

# The stack, without "build: ." (sites run the released image; they have no source to build).
grep -qx '  build: \.' docker-compose.yml || { echo "make-bundle: docker-compose.yml has no '  build: .' line to remove" >&2; exit 1; }
grep -vx '  build: \.' docker-compose.yml > "$out/docker-compose.yml"

# install.sh carries ThinkNet's public key inside it; it must be the one the updater uses.
key=$(sed -n '2p' scripts/release-signing.pub.pem | tr -d '\r')
grep -qF "$key" scripts/install.sh || { echo "make-bundle: the key in scripts/install.sh differs from scripts/release-signing.pub.pem" >&2; exit 1; }

cp .env.example LICENSE "$out/"
for f in updater.sh install.sh db-backup.sh move-export.sh move-restore.sh release-signing.pub.pem; do
  cp "scripts/$f" "$out/scripts/$f"
done
chmod 755 "$out"/scripts/*.sh
cp -R docker/freeradius docker/grafana "$out/docker/"
cp docs/setup-guide.md docs/p14-updates.md "$out/docs/"

# Marks a folder installed from a bundle: the updater then replaces these files on update.
cat > "$out/.fiberops-bundle" <<'EOF'
This FiberOps server was installed from a release bundle (scripts/install.sh).
The updater replaces the files that came with the bundle on each update; keep your own
changes in .env only.
EOF
echo "make-bundle: $(find "$out" -type f | wc -l | tr -d ' ') files in $out"
