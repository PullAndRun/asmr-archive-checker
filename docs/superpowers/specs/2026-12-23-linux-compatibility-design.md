# Linux Compatibility Design

## Goal

Make the project usable on Linux without removing or changing the existing Windows workflow. The main Bun CLI already relies on cross-platform filesystem APIs and an external `7z` executable; the main gaps found during the Linux review are Windows-oriented documentation/configuration, a test expectation that assumes Windows path separators, and three Windows-only batch utilities.

## Scope

1. Keep the existing `.bat` scripts and add equivalent Bash scripts:
   - `tools/zip.sh`
   - `tools/zip-download.sh`
   - `tools/rezip.sh`
2. Fix platform-sensitive path assertions in tests so each platform validates its native filesystem paths.
3. Add Linux installation and usage instructions to `README.md`, retain useful Windows instructions, and replace Windows-only paths in `config.example.json` with portable examples.
4. Add automated tests for the shell scripts using temporary directories and a mock `7z` executable. Do not use real user archives or source folders in tests.
5. Add no runtime dependencies. Require Bash and a command-line `7z` implementation for the helper scripts.

## Bash Utility Behavior

### `tools/zip.sh`

- Accept an optional target directory; default to the directory containing the script.
- Process each immediate child directory separately, adding the directory itself as the archive root.
- Preserve the existing 7-Zip format and compression settings: 7z, LZMA2, ultra level, 512m dictionary, 273 fast bytes, solid mode, type sorting, automatic threads, and 51g memory target. Do not add an archive-test stage.
- Create a sibling `.__new__.7z`, refuse to proceed if a sibling `.__backup__.7z` already exists, and replace an old archive through a same-directory backup/rename sequence.
- On compression or installation failure, remove the incomplete new archive when possible and restore the old archive if it was moved. Never delete the source directory unless the final archive exists after successful installation.
- Report aggregate successes and failures and return nonzero if any source directory fails.

### `tools/zip-download.sh`

- Locate the repository root relative to the script and scan immediate author directories under `download/`.
- For each author directory containing at least one immediate `RJ*` subdirectory, invoke `zip.sh` on the author directory. Preserve the current behavior that the shared compression utility processes every immediate child directory in that author directory.
- Count an author as failed if compression fails or any `RJ*` directory remains afterward. Return nonzero if any author fails.

### `tools/rezip.sh`

- Process eligible immediate `.7z` files in the script directory; skip names ending in `.__new__.7z` or `.__backup__.7z`.
- Extract each archive to a per-archive directory under a configurable work root (default under `${TMPDIR:-/tmp}/7z_repack_work`), then recreate the archive from the extracted contents without adding the temporary root as an archive directory.
- Preserve the compression settings and old/new/backup replacement flow described for `zip.sh`.
- Clean the per-archive extraction directory on success and failure when possible. Keep any backup that cannot safely be restored or removed and report its path.
- Return nonzero if any eligible archive fails.

All shell operations must quote paths, including paths with spaces and non-ASCII characters. Bash scripts must not rely on the caller's current working directory except where an explicit target directory is accepted.

## CLI, Configuration, and Documentation

- Preserve the CLI's use of native `node:path` behavior. Correct test expectations that currently encode Windows `\\` separators; do not force Windows separators in production paths.
- Use portable absolute placeholders such as `/path/to/archives`, `/path/to/asmr`, and `/path/to/downloads` in the JSON example. Do not use `~` in JSON because the application does not expand it.
- Document Bun and 7-Zip as prerequisites, Linux invocation from a shell, executable/helper script usage, and the fact that the `.bat` variants remain for Windows.
- Keep existing CLI behavior and data formats unchanged.

## Error Handling and Safety

- Bash scripts must fail clearly when Bash, `7z`, the requested directory, or a required input is unavailable; errors must identify the affected path or archive.
- New archive creation must complete before an existing archive is moved. If installation fails after the old archive is moved, attempt restoration and preserve/report the backup if restoration fails.
- `zip.sh` and `zip-download.sh` retain their destructive source-directory deletion behavior, but only after successful final archive installation. No extra deletion of arbitrary paths is allowed.
- Recompression must not replace the original archive until extraction and new archive creation both succeed.
- Existing user data and the tracked working tree must remain safe; generated test fixtures are isolated in temporary directories.

## Verification

- Update/add tests for native path expectations and the Bash scripts.
- Exercise script success and failure cases with a mock `7z`, including preservation of source directories, restoration of old archives, handling of pre-existing backups, and per-author residual `RJ*` detection.
- Run `bash -n` on all new scripts, `bun test`, and `bun run typecheck` on Linux. If `shellcheck` is available, run it as an additional check without adding it as a project dependency.
- Confirm the existing Windows `.bat` files are unchanged and preserve any pre-existing user edits, including the current `package.json` dependency-version changes.

## Non-Goals

- Rewriting the main CLI, changing API/download semantics, changing archive compression policy, or introducing a cross-platform scripting framework.
- Removing or rewriting the Windows `.bat` scripts.
- Adding a dry-run mode or changing the existing intentional deletion behavior.
