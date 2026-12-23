#!/usr/bin/env bash

set -u
shopt -s nullglob

script_dir=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P) || exit 1
repo_root=$(CDPATH= cd -- "$script_dir/.." && pwd -P) || exit 1
download_dir="$repo_root/download"
zip_script="$script_dir/zip.sh"

if [[ ! -d "$download_dir" ]]; then
  printf 'ERROR: download directory not found: %s\n' "$download_dir" >&2
  exit 1
fi
if [[ ! -x "$zip_script" ]]; then
  printf 'ERROR: compression script not found or not executable: %s\n' "$zip_script" >&2
  exit 1
fi

authors=0
works_found=0
failed=0

for author_dir in "$download_dir"/*/; do
  [[ -d "$author_dir" ]] || continue
  author_dir=${author_dir%/}
  work_count=0
  for work_dir in "$author_dir"/RJ*/; do
    [[ -d "$work_dir" ]] || continue
    work_count=$((work_count + 1))
  done
  ((work_count > 0)) || continue

  authors=$((authors + 1))
  works_found=$((works_found + work_count))
  printf 'Processing author: %s (%d RJ* folders)\n' "${author_dir##*/}" "$work_count"

  if "$zip_script" "$author_dir"; then
    remaining=0
    for work_dir in "$author_dir"/RJ*/; do
      [[ -d "$work_dir" ]] || continue
      printf 'FAILED: compression reported success but RJ* folder remains: %s\n' "${work_dir%/}" >&2
      remaining=$((remaining + 1))
    done
    if ((remaining > 0)); then
      failed=$((failed + 1))
    else
      printf 'SUCCESS: compressed RJ* folders for %s\n' "${author_dir##*/}"
    fi
  else
    printf 'FAILED: compression failed for author %s; completed folders may already have been removed\n' "${author_dir##*/}" >&2
    failed=$((failed + 1))
  fi
done

printf 'Authors processed: %d; RJ* folders found: %d; failed authors: %d\n' "$authors" "$works_found" "$failed"
((failed == 0))
