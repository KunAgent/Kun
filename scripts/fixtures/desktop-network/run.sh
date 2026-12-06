#!/usr/bin/env bash
# Run only on a disposable Linux runner. All test interfaces and routing policy
# live in fresh network namespaces. The application never sees a real desktop.
set -eu
test "${1:-}" = --disposable-linux || exit 2
cd "$(dirname "$0")"
export KUN_TEST_HOST="kun-host-$$" KUN_TEST_VIEWER="kun-viewer-$$" KUN_TEST_ROUTER="kun-router-$$"
cleanup() {
  for ns in "$KUN_TEST_HOST" "$KUN_TEST_VIEWER" "$KUN_TEST_ROUTER"; do
    sudo ip netns delete "$ns" || true
  done
}
trap cleanup EXIT
for ns in "$KUN_TEST_HOST" "$KUN_TEST_VIEWER" "$KUN_TEST_ROUTER"; do
  sudo ip netns add "$ns"
  sudo ip -n "$ns" link set lo up
done
for n in 1 2 3; do
  peer="$KUN_TEST_VIEWER"
  if [ "$n" = 1 ]; then peer="$KUN_TEST_HOST"; fi
  sudo ip -n "$KUN_TEST_ROUTER" link add "r$n" type veth peer name "p$n" netns "$peer"
  sudo ip -n "$KUN_TEST_ROUTER" addr add "10.77.$n.1/24" dev "r$n"
  sudo ip -n "$KUN_TEST_ROUTER" link set "r$n" up
  sudo ip -n "$peer" addr add "10.77.$n.2/24" dev "p$n"
  if [ "$n" != 3 ]; then
    sudo ip -n "$peer" link set "p$n" up
    sudo ip -n "$peer" route add default via "10.77.$n.1"
  fi
done
sudo ip netns exec "$KUN_TEST_ROUTER" sysctl -qw net.ipv4.ip_forward=1
node exercise.mjs
