#!/usr/bin/env bash
# Runs the Rust tests in CI. On failure or when a test hangs, reports what matters as annotations,
# which can be read without downloading the logs.
set -uo pipefail
log=$(mktemp)
limit=${TEST_LIMIT_SECONDS:-600}

cargo test --workspace --no-run || exit 1
cargo test --workspace --no-fail-fast > >(tee "$log") 2>&1 &
tests=$!
hung=
for ((elapsed = 0; elapsed < limit; elapsed += 5)); do
  kill -0 "$tests" 2>/dev/null || break
  sleep 5
done
if kill -0 "$tests" 2>/dev/null; then
  hung=1
  # `git` processes only: other command lines could hold anything.
  if [ "${RUNNER_OS:-}" = Windows ]; then
    processes=$(powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { \$_.Name -match 'git|ssh|sh.exe' } | ForEach-Object { \$_.Name + ' ' + \$_.CommandLine }" | tail -n 25)
  else
    processes=$(ps -eo pid,ppid,etimes,args | grep -E 'git|ssh' | grep -v grep | tail -n 25)
  fi
  printf '%s\n' "$processes"
  annotation=${processes//'%'/'%25'}
  annotation=${annotation//$'\r'/}
  echo "::error title=Tests hung, processes::${annotation//$'\n'/'%0A'}"
  kill "$tests" 2>/dev/null
  status=1
else
  wait "$tests"
  status=$?
fi
[ "$status" -eq 0 ] && exit 0

summary=$(grep -E 'FAILED|panicked at|running for over|^error|^     Running' "$log" | grep -B1 -E 'FAILED|panicked at|running for over|^error' | tail -n 40)
[ -n "$hung" ] && summary+=$'\n'"Last lines:"$'\n'$(tail -n 5 "$log")
summary=${summary//'%'/'%25'}
summary=${summary//$'\r'/}
echo "::error title=Rust tests::${summary//$'\n'/'%0A'}"
exit "$status"
