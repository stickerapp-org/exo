#!/bin/sh
# Build this branch and roll it out to the Studios. Run on Gandalf (Xcode + Metal toolchain + cargo macmon).
# Usage: stickerapp/deploy.sh 192.168.135.208 192.168.135.136 192.168.135.135
# All nodes must run the same build (exo refuses mixed builds), so deploy to every node at once.
set -e
cd "$(dirname "$0")/.."
SHA=$(git rev-parse --short HEAD)
uv sync --all-packages --extra mlx
(cd dashboard && npm install --silent && VITE_BUILD_SHA=$SHA npm run build)
rm -rf build dist
PATH=$HOME/.local/bin:$PATH uv run pyinstaller --noconfirm packaging/pyinstaller/exo.spec
for ip in "$@"; do
  tar -C dist -cf - exo | ssh lobster-1@"$ip" "sudo mkdir -p /opt/exo-stickerapp/$SHA && sudo tar -C /opt/exo-stickerapp/$SHA -xf - && sudo chown -R root:wheel /opt/exo-stickerapp/$SHA"
done
# A restart unloads every model: remember what ran where and put it back afterwards.
python3 stickerapp/placements.py save "$TMPDIR/exo-placements.json" "http://$1:52415" || true
for ip in "$@"; do
  scp -q stickerapp/io.stickerapp.exo.plist stickerapp/tb-nobridge.sh lobster-1@"$ip":/tmp/
  ssh lobster-1@"$ip" "sudo install -o root -g wheel -m 755 /tmp/tb-nobridge.sh /usr/local/sbin/tb-nobridge.sh && sudo install -o root -g wheel -m 644 /tmp/io.stickerapp.exo.plist /Library/LaunchDaemons/io.stickerapp.exo.plist && sudo ln -sfn /opt/exo-stickerapp/$SHA/exo /opt/exo-stickerapp/current && sudo launchctl bootout system/io.stickerapp.exo; sleep 3; sudo launchctl bootstrap system /Library/LaunchDaemons/io.stickerapp.exo.plist || (sleep 5; sudo launchctl bootstrap system /Library/LaunchDaemons/io.stickerapp.exo.plist)" </dev/null
done
echo "deployed $SHA; restoring models"
# Nodes need a moment to report in, or the first model finds no placement.
sleep 45
python3 stickerapp/placements.py restore "$TMPDIR/exo-placements.json" "http://$1:52415"
