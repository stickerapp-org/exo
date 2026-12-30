#!/bin/sh
# Keep Thunderbolt ports out of bridge0 so a TB mesh between exo nodes can't loop (StickerApp/Gandalf).
# RDMA (rdma_enX) uses the TB ports directly; the bridge is not needed.
# MLX >= 0.32.4 jaccl also needs an IPv4 on each RDMA port (it reads the IPv4-mapped GID),
# so every TB port gets a fixed link-local alias 169.254.<node>.<port>, where <node> is the
# last octet of en0's address and <port> the enX number: unique across the mesh, no DHCP wait.
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  ifconfig bridge0 >/dev/null 2>&1 && break
  sleep 5
done
for m in $(ifconfig bridge0 2>/dev/null | awk '/member:/{print $2}'); do
  ifconfig bridge0 deletem "$m"
done
ifconfig bridge0 down 2>/dev/null
node=""
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  node=$(ipconfig getifaddr en0 2>/dev/null | awk -F. '{print $4}')
  [ -n "$node" ] && break
  sleep 5
done
for p in $(networksetup -listallhardwareports | awk '/Hardware Port: Thunderbolt [0-9]/{getline; print $2}'); do
  ifconfig "$p" up
  if [ -n "$node" ]; then
    n=${p#en}
    ifconfig "$p" | grep -q "inet 169.254.$node.$n " || ifconfig "$p" inet "169.254.$node.$n" netmask 255.255.0.0 alias
  fi
done
exit 0
