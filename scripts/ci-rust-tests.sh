#!/usr/bin/env bash
# Runs the Rust tests. On failure or when a test hangs, repeats what matters at the end. In CI, that
# is as annotations, which can be read without downloading the logs.
# Arguments choose the tests, as for `cargo test`. Without any, all of the workspace.
set -uo pipefail
[ $# -gt 0 ] || set -- --workspace
log=$(mktemp)
limit=${TEST_LIMIT_SECONDS:-600}

# report <title> <text>
report() {
  local text=$2
  if [ "${GITHUB_ACTIONS:-}" = true ]; then
    text=${text//'%'/'%25'}
    text=${text//$'\r'/}
    echo "::error title=$1::${text//$'\n'/'%0A'}"
  else
    printf '\n%s:\n%s\n' "$1" "$text"
  fi
}

cargo test --no-run "$@" || exit 1
cargo test --no-fail-fast "$@" > >(tee "$log") 2>&1 &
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
  report "Tests hung, processes" "$processes"
  kill "$tests" 2>/dev/null
  status=1
else
  wait "$tests"
  status=$?
fi
[ "$status" -eq 0 ] && exit 0

summary=$(grep -E 'FAILED|panicked at|running for over|^error|^     Running' "$log" | grep -B1 -E 'FAILED|panicked at|running for over|^error' | tail -n 40)
[ -n "$hung" ] && summary+=$'\n'"Last lines:"$'\n'$(tail -n 5 "$log")
report "Rust tests (git $(git version | cut -d ' ' -f 3))" "$summary"
exit "$status"
