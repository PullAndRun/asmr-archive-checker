#!/usr/bin/env bash

set -u

script_dir=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P) || exit 1
target_dir=${1:-$script_dir}

if (($# > 1)); then
  printf 'Usage: %s [target-directory]\n' "$0" >&2
  exit 2
fi

if ! target_dir=$(CDPATH= cd -- "$target_dir" 2>/dev/null && pwd -P); then
  printf 'ERROR: target directory does not exist or cannot be opened: %s\n' "$target_dir" >&2
  exit 1
fi

sevenzip=${SEVENZIP:-7z}
if ! command -v -- "$sevenzip" >/dev/null 2>&1; then
  printf 'ERROR: 7-Zip command not found: %s\n' "$sevenzip" >&2
  exit 1
fi

move_without_replacing() {
  local source=$1 destination=$2
  mv -T --no-clobber -- "$source" "$destination" || true
  [[ ! -e "$source" && ! -L "$source" ]] && [[ -e "$destination" || -L "$destination" ]]
}

remove_staged_archive() {
  local path=$1
  if [[ -d "$path" && ! -L "$path" ]]; then
    rmdir -- "$path"
  else
    rm -f -- "$path"
  fi
}

found=0
succeeded=0
failed=0

for source_dir in "$target_dir"/*/; do
  [[ -d "$source_dir" ]] || continue
  source_dir=${source_dir%/}
  folder_name=${source_dir##*/}
  final_archive="${source_dir}.7z"
  new_archive="${source_dir}.__new__.7z"
  backup_archive="${source_dir}.__backup__.7z"
  old_moved=0
  found=$((found + 1))

  printf 'Compressing: %s\n' "$source_dir"

  if [[ -e "$backup_archive" || -L "$backup_archive" ]]; then
    printf 'FAILED: backup archive already exists; inspect it manually: %s\n' "$backup_archive" >&2
    failed=$((failed + 1))
    continue
  fi

  if [[ -e "$new_archive" || -L "$new_archive" ]]; then
    if ! remove_staged_archive "$new_archive" || [[ -e "$new_archive" || -L "$new_archive" ]]; then
      printf 'FAILED: cannot remove stale temporary archive: %s\n' "$new_archive" >&2
      failed=$((failed + 1))
      continue
    fi
  fi

  if ! (cd -- "$target_dir" && "$sevenzip" a -t7z "$new_archive" "./$folder_name" \
      -m0=LZMA2 -mx=9 -md=512m -mfb=273 -ms=on -mqs -mmemuse=51g -bsp1 -y); then
    printf 'FAILED: compression returned a nonzero status for %s\n' "$source_dir" >&2
    remove_staged_archive "$new_archive" || printf 'WARNING: could not safely remove incomplete archive: %s\n' "$new_archive" >&2
    failed=$((failed + 1))
    continue
  fi

  if [[ ! -f "$new_archive" || -L "$new_archive" ]]; then
    printf 'FAILED: 7-Zip did not create the expected archive: %s\n' "$new_archive" >&2
    remove_staged_archive "$new_archive" || printf 'WARNING: could not safely remove incomplete archive: %s\n' "$new_archive" >&2
    failed=$((failed + 1))
    continue
  fi

  if [[ -e "$final_archive" || -L "$final_archive" ]]; then
    if ! move_without_replacing "$final_archive" "$backup_archive"; then
      printf 'FAILED: cannot move existing archive to backup: %s\n' "$final_archive" >&2
      remove_staged_archive "$new_archive" || printf 'WARNING: could not safely remove temporary archive: %s\n' "$new_archive" >&2
      failed=$((failed + 1))
      continue
    fi
    old_moved=1
  fi

  if ! move_without_replacing "$new_archive" "$final_archive" || [[ ! -f "$final_archive" || -L "$final_archive" ]]; then
    printf 'FAILED: cannot install new archive: %s\n' "$final_archive" >&2
    if ((old_moved)); then
      if [[ ! -e "$final_archive" && ! -L "$final_archive" ]] && move_without_replacing "$backup_archive" "$final_archive"; then
        printf 'Previous archive restored: %s\n' "$final_archive" >&2
      else
        printf 'CRITICAL: previous archive remains at backup path: %s\n' "$backup_archive" >&2
      fi
    fi
    remove_staged_archive "$new_archive" || printf 'WARNING: could not safely remove temporary archive: %s\n' "$new_archive" >&2
    failed=$((failed + 1))
    continue
  fi

  if ((old_moved)) && ! rm -f -- "$backup_archive"; then
    printf 'WARNING: new archive is installed but old backup could not be removed: %s\n' "$backup_archive" >&2
  fi

  if ! rm -rf -- "$source_dir" || [[ -e "$source_dir" || -L "$source_dir" ]]; then
    printf 'FAILED: archive is installed, but source directory could not be removed: %s\n' "$source_dir" >&2
    failed=$((failed + 1))
    continue
  fi

  printf 'SUCCESS: %s\n' "$final_archive"
  succeeded=$((succeeded + 1))
done

printf 'Folders found: %d; successful: %d; failed: %d\n' "$found" "$succeeded" "$failed"
if ((found == 0)); then
  printf 'No immediate child directories found in %s\n' "$target_dir"
fi

((failed == 0))
