#!/usr/bin/env bash

set -u
shopt -s nullglob

script_dir=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P) || exit 1
sevenzip=${SEVENZIP:-7z}
work_root=${WORK_ROOT:-${TMPDIR:-/tmp}/7z_repack_work}
if [[ "$work_root" != /* ]]; then
  work_root="$script_dir/$work_root"
fi

archives=()
for archive in "$script_dir"/*.7z; do
  [[ -f "$archive" && ! -L "$archive" ]] || continue
  case "${archive##*/}" in
    *.__new__.7z|*.__backup__.7z) continue ;;
  esac
  archives+=("$archive")
done

if ((${#archives[@]} == 0)); then
  printf 'No eligible 7z archives found in %s\n' "$script_dir"
  exit 0
fi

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

if ! mkdir -p -- "$work_root"; then
  printf 'ERROR: cannot create work directory: %s\n' "$work_root" >&2
  exit 1
fi
if ! work_root=$(CDPATH= cd -- "$work_root" && pwd -P); then
  printf 'ERROR: cannot open work directory: %s\n' "$work_root" >&2
  exit 1
fi

found=0
succeeded=0
failed=0

for old_archive in "${archives[@]}"; do
  found=$((found + 1))
  archive_file=${old_archive##*/}
  archive_stem=${archive_file%.7z}
  new_archive="${old_archive%.7z}.__new__.7z"
  backup_archive="${old_archive%.7z}.__backup__.7z"
  extract_dir=''
  old_moved=0

  printf 'Recompressing: %s\n' "$old_archive"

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

  if ! extract_dir=$(mktemp -d -- "$work_root/${archive_stem}.__repack__.XXXXXX"); then
    printf 'FAILED: cannot create extraction directory under %s\n' "$work_root" >&2
    failed=$((failed + 1))
    continue
  fi

  if ! "$sevenzip" x "$old_archive" "-o$extract_dir" -aoa -bsp1 -y; then
    printf 'FAILED: extraction failed; original archive preserved: %s\n' "$old_archive" >&2
    rm -rf -- "$extract_dir" || printf 'WARNING: could not remove extraction directory: %s\n' "$extract_dir" >&2
    failed=$((failed + 1))
    continue
  fi

  if ! (
    cd -- "$extract_dir" || exit 1
    shopt -s dotglob nullglob
    contents=(./*)
    ((${#contents[@]} > 0)) || exit 1
    "$sevenzip" a -t7z "$new_archive" "${contents[@]}" \
      -m0=LZMA2 -mx=9 -md=512m -mfb=273 -ms=on -mqs -mmemuse=51g -bsp1 -y
  ); then
    printf 'FAILED: recompression failed; original archive preserved: %s\n' "$old_archive" >&2
    remove_staged_archive "$new_archive" || printf 'WARNING: could not safely remove temporary archive: %s\n' "$new_archive" >&2
    rm -rf -- "$extract_dir" || printf 'WARNING: could not remove extraction directory: %s\n' "$extract_dir" >&2
    failed=$((failed + 1))
    continue
  fi

  if [[ ! -f "$new_archive" || -L "$new_archive" ]]; then
    printf 'FAILED: 7-Zip did not create the expected archive: %s\n' "$new_archive" >&2
    remove_staged_archive "$new_archive" || printf 'WARNING: could not safely remove temporary archive: %s\n' "$new_archive" >&2
    rm -rf -- "$extract_dir" || printf 'WARNING: could not remove extraction directory: %s\n' "$extract_dir" >&2
    failed=$((failed + 1))
    continue
  fi

  if ! rm -rf -- "$extract_dir"; then
    printf 'WARNING: new archive was created but extraction directory could not be removed: %s\n' "$extract_dir" >&2
  fi

  if ! move_without_replacing "$old_archive" "$backup_archive"; then
    printf 'FAILED: cannot move old archive to backup: %s\n' "$old_archive" >&2
    remove_staged_archive "$new_archive" || printf 'WARNING: could not safely remove temporary archive: %s\n' "$new_archive" >&2
    failed=$((failed + 1))
    continue
  fi
  old_moved=1

  if ! move_without_replacing "$new_archive" "$old_archive" || [[ ! -f "$old_archive" || -L "$old_archive" ]]; then
    printf 'FAILED: cannot install replacement archive: %s\n' "$old_archive" >&2
    if ((old_moved)); then
      if [[ ! -e "$old_archive" && ! -L "$old_archive" ]] && move_without_replacing "$backup_archive" "$old_archive"; then
        printf 'Original archive restored: %s\n' "$old_archive" >&2
      else
        printf 'CRITICAL: original archive remains at backup path: %s\n' "$backup_archive" >&2
      fi
    fi
    remove_staged_archive "$new_archive" || printf 'WARNING: could not safely remove temporary archive: %s\n' "$new_archive" >&2
    failed=$((failed + 1))
    continue
  fi

  if ((old_moved)) && ! rm -f -- "$backup_archive"; then
    printf 'WARNING: replacement installed but old backup could not be removed: %s\n' "$backup_archive" >&2
  fi
  printf 'SUCCESS: %s\n' "$old_archive"
  succeeded=$((succeeded + 1))
done

printf 'Archives found: %d; successful: %d; failed: %d\n' "$found" "$succeeded" "$failed"
((failed == 0))
