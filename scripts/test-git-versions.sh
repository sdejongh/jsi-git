#!/usr/bin/env bash
# Runs the tests of git-core against chosen versions of git, built from the kernel.org sources.
#
#   scripts/test-git-versions.sh                    # every version in DEFAULT_VERSIONS
#   scripts/test-git-versions.sh minimum latest     # words are resolved, see `resolve`
#   scripts/test-git-versions.sh 2.40.0 -- --test merge
#
# Works in a container, which needs Docker and a toolchain of rustup. With --native, builds and tests
# on this machine, which then needs the packages that `in_container` installs. Builds are kept in
# ~/.cache/jsi-git/git-versions (or JSI_GIT_VERSIONS_DIR): delete it to start over.
set -euo pipefail

# 2.43 is in Ubuntu 24.04, 2.54 is what most of the app was written on, and 2.56 reworded messages.
DEFAULT_VERSIONS=(minimum 2.43.0 2.47.3 2.54.0 2.56.1 latest)
SOURCES=https://www.kernel.org/pub/software/scm/git

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cache=${JSI_GIT_VERSIONS_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/jsi-git/git-versions}

usage() {
  cat <<'USAGE'
Usage: scripts/test-git-versions.sh [option] [version...] [-- arguments of cargo test]

A version is a number such as 2.43.0, `minimum` (the oldest supported) or `latest`.

  --native      build and test on this machine rather than in a container
  --build-only  build git, without running the tests
  --resolve     only print the numbers of the versions
  --path        only print the directory of `git` for the versions, built with --native
USAGE
}

fail() {
  echo "$*" >&2
  exit 1
}

fetch() {
  curl --fail --silent --show-error --location --retry 3 --proto '=https' "$@"
}

# Prints the number of a version.
resolve() {
  local sums
  case $1 in
    minimum)
      sed -nE 's/^pub const MINIMUM_VERSION.* = \(([0-9]+), ([0-9]+)\);$/\1.\2.0/p' \
        "$root/crates/git-core/src/runner/binary.rs" | grep .
      ;;
    latest)
      sums=$(fetch "$SOURCES/sha256sums.asc")
      sed -nE 's/^[0-9a-f]{64}  git-([0-9]+(\.[0-9]+)+)\.tar\.xz$/\1/p' <<<"$sums" | sort -V | tail -n 1 | grep .
      ;;
    *)
      [[ $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] || fail "Not a version of git: $1"
      echo "$1"
      ;;
  esac
}

# Builds a version under $builds, unless it is already there.
build() {
  local version=$1 prefix=$builds/$1 archive=git-$1.tar.xz work sums sum
  [ -f "$prefix/.complete" ] && return
  echo "Building git $version"
  work=$(mktemp -d)
  sums=$(fetch "$SOURCES/sha256sums.asc")
  sum=$(grep -E "^[0-9a-f]{64}  ${archive//./\\.}\$" <<<"$sums") ||
    fail "kernel.org publishes no checksum for $archive"
  fetch --output "$work/$archive" "$SOURCES/$archive"
  (cd "$work" && sha256sum --check --quiet - <<<"$sum") || fail "Wrong checksum: $archive"
  tar -xf "$work/$archive" -C "$work"
  rm -rf "$prefix"
  # Old versions use `bool` and others as names, which C23, the default of recent compilers, forbids.
  local options=(
    prefix="$prefix" CFLAGS="-O2 -std=gnu17"
    NO_GETTEXT=1 NO_TCLTK=1 NO_RUST=1 NO_INSTALL_HARDLINKS=1 INSTALL_SYMLINKS=1
  )
  if ! {
    # `&&`: inside a condition, the shell does not stop at a command that fails.
    make -C "$work/git-$version" -j"$(jobs_count)" "${options[@]}" all install &&
      # `git subtree`, which distributions install.
      make -C "$work/git-$version/contrib/subtree" "${options[@]}" install
  } >"$work/log" 2>&1; then
    tail -n 40 "$work/log" >&2
    fail "git $version does not build"
  fi
  rm -rf "$work"
  [ "$("$prefix/bin/git" version)" = "git version $version" ] || fail "This is not git $version: $prefix"
  touch "$prefix/.complete"
}

jobs_count() {
  echo "${CARGO_BUILD_JOBS:-$(nproc)}"
}

in_container() {
  local image=jsi-git-versions sysroot terminal=()
  command -v docker >/dev/null || fail "Docker is not installed. See --native."
  echo "Preparing the container"
  docker build --quiet --tag "$image" --build-arg "USER_ID=$(id -u)" - >/dev/null <<'IMAGE'
FROM ubuntu:26.04
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl xz-utils procps \
      build-essential libcurl4-openssl-dev libexpat1-dev libssl-dev zlib1g-dev perl \
      git-lfs gnupg openssh-client \
    && rm -rf /var/lib/apt/lists/*
# Not root, for which no file is protected. ssh-keygen needs the user to have a name.
ARG USER_ID
RUN id "$USER_ID" 2>/dev/null || useradd --uid "$USER_ID" --no-create-home tester
IMAGE
  sysroot=$(rustc --print sysroot)
  mkdir -p "$cache/container"
  [ -t 1 ] && terminal=(--tty)
  # SELinux would forbid the mounts, or relabel them for good.
  exec docker run --rm --init --security-opt label=disable "${terminal[@]}" --name "jsi-git-versions-$$" --user "$(id -u):$(id -g)" \
    --volume "$root:/repo:ro" --workdir /repo \
    --volume "$sysroot:/rust:ro" \
    --volume "$cache/container:/cache" \
    --env JSI_GIT_VERSIONS_DIR=/cache --env HOME=/cache --env CARGO_HOME=/cache/cargo \
    --env PATH=/rust/bin:/usr/bin:/bin \
    --env CARGO_BUILD_JOBS="$(jobs_count)" --env TEST_LIMIT_SECONDS \
    "$image" scripts/test-git-versions.sh --native "$@"
}

mode="test"
native=
versions=()
original=("$@")
while [ $# -gt 0 ]; do
  case $1 in
    --native) native=1 ;;
    --build-only | --resolve | --path) mode=${1#--} ;;
    --help | -h) usage && exit ;;
    --) shift && break ;;
    -*) usage >&2 && exit 2 ;;
    *) versions+=("$1") ;;
  esac
  shift
done
[ ${#versions[@]} -gt 0 ] || versions=("${DEFAULT_VERSIONS[@]}")

if [ -z "$native" ] && [[ $mode != resolve && $mode != path ]]; then
  in_container "${original[@]}"
fi

builds=$cache/builds
failed=()
cd "$root"
for name in "${versions[@]}"; do
  version=$(resolve "$name") || fail "Cannot tell which version '$name' is"
  case $mode in
    resolve) echo "$version" && continue ;;
    path) echo "$builds/$version/bin" && continue ;;
  esac
  build "$version"
  [ "$mode" = build-only ] && continue
  echo "Testing with git $version"
  # The types that tests export go nowhere: the repository may be read-only.
  types=$(mktemp -d)
  if ! PATH=$builds/$version/bin:$PATH TS_RS_EXPORT_DIR=$types \
    CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$cache/target} \
    "$root/scripts/ci-rust-tests.sh" --package git-core "$@"; then
    failed+=("$version")
  fi
  rm -rf "$types"
done
[ ${#failed[@]} -eq 0 ] || fail "Tests failed with git ${failed[*]}"
