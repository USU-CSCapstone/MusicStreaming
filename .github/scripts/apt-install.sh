#!/usr/bin/env bash
# Installs the packages named. `apt-get update` exits 0 on a runner that has come up without its
# Ubuntu sources, or when a mirror fails, and the install then says it cannot locate the package:
# the lists are read again until they offer every package, and the sources are printed if they
# never do, so the log says what was wrong.
set -euo pipefail

# Whether apt has a version to install of every package named.
known() {
  for package in "$@"; do
    # Read whole before it is searched: a search that stops at its match would end the listing
    # early, which `pipefail` counts as a failure.
    policy=$(apt-cache policy "$package")
    grep -q 'Candidate: [^(]' <<<"$policy" || return 1
  done
}

for attempt in 1 2 3 4 5; do
  sudo apt-get update -o Acquire::Retries=3 || true
  if known "$@"; then break; fi
  echo "::warning::apt offers no version of one of: $* (attempt $attempt of 5)"
  sleep $((attempt * 5))
done
if ! known "$@"; then
  echo "::error::no apt source offers one of: $*"
  grep -rsH . /etc/apt/sources.list /etc/apt/sources.list.d/ /etc/apt/apt-mirrors.txt || true
  exit 1
fi
sudo apt-get install --yes --no-install-recommends -o Acquire::Retries=3 "$@"
