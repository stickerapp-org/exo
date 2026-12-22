#!/bin/sh
# Build this branch and roll it out to the Studios. Run on Gandalf (Xcode + Metal toolchain + cargo macmon).
# Usage: stickerapp/deploy.sh 192.168.135.208 192.168.135.136 192.168.135.135
# All nodes must run the same build (exo refuses mixed builds), so deploy to every node at once.
set -e
cd "$(dirname "$0")/.."
SHA=$(git rev-parse --short HEAD)
uv sync --all-packages --extra mlx
(cd dashboard && npm install --silent && npm run build)
rm -rf build dist
PATH=$HOME/.local/bin:$PATH uv run pyinstaller --noconfirm packaging/pyinstaller/exo.spec
for ip in "$@"; do
  tar -C dist -cf - exo | ssh lobster-1@"$ip" "sudo mkdir -p /opt/exo-stickerapp/$SHA && sudo tar -C /opt/exo-stickerapp/$SHA -xf - && sudo chown -R root:wheel /opt/exo-stickerapp/$SHA"
done
for ip in "$@"; do
  ssh lobster-1@"$ip" "sudo ln -sfn /opt/exo-stickerapp/$SHA/exo /opt/exo-stickerapp/current && sudo launchctl kickstart -k system/io.stickerapp.exo" </dev/null
done
echo "deployed $SHA; a restart unloads every model: re-place them (custom cards survive)."
