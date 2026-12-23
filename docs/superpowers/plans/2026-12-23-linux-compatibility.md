# Linux Compatibility Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the project and its three archive helper utilities usable on Linux while preserving the existing Windows workflow and data-safety behavior.

**Architecture:** Keep the Bun CLI and native `node:path` semantics unchanged, repair its platform-dependent test, and document Linux prerequisites and usage. Add three independent Bash entry points mirroring the `.bat` workflows; test them in temporary fixtures using a mock `7z` command so archive and source changes never touch user data.

**Tech Stack:** Bun, TypeScript, Bash, 7-Zip CLI, Bun test runner.

**Spec:** `docs/superpowers/specs/2026-12-23-linux-compatibility-design.md`

## Global Constraints

- Preserve the existing `.bat` scripts and Windows workflow.
- Add no runtime dependencies; helper scripts require Bash and command-line `7z`.
- Preserve 7z/LZMA2/ultra compression with 512m dictionary, 273 fast bytes, solid mode, type sorting, automatic threads, and 51g memory target; do not add archive testing.
- `zip.sh` may remove a source directory only after the final archive is installed successfully.
- Recompression may replace the source archive only after extraction and new archive creation both succeed.
- Quote all shell paths, including paths containing spaces and non-ASCII characters.
- Preserve the pre-existing user changes in `package.json` (`@types/bun` `^1.5.0`, `typescript` `^7.1.2`).

## Review Focus

- Paths with spaces and non-ASCII characters are passed intact to `7z` and filesystem operations — pin in Task 2 mock-`7z` tests.
- A failed compression never deletes its source directory and restores an old archive after an install failure — pin in Task 2 failure tests.
- An existing `.__backup__.7z` prevents destructive replacement and is preserved — pin in Task 2 backup-conflict test.
- Repack extraction/compression failure leaves the original archive unchanged and cleans only its private work directory — pin in Task 3 failure tests.
- Download helper detects leftover `RJ*` folders and reports a failed author without pretending success — pin in Task 2 integration test.

---

### Task 1: Repair native-path test and document Linux usage

**Files:**
- Modify: `test/index.test.ts:90-110`
- Modify: `config.example.json:3-5`
- Modify: `README.md`

**Interfaces:**
- Consumes: Existing `buildDownloadFilePlan` behavior and current project CLI/package scripts.
- Produces: Tests that assert platform-native relative paths; a portable JSON example using `/path/to/...`; README Linux setup and invocation guidance while retaining Windows guidance.

- [ ] **Step 1: Update path assertions to use `node:path`**

  In the existing “生成安全且不冲突的下载路径” test, construct the expected relative paths with `join("文本_目录", ...)` rather than a literal backslash. Keep the expected sanitized filenames and collision suffix unchanged.

- [ ] **Step 2: Run the focused test and confirm the baseline issue is fixed**

  Run: `bun test test/index.test.ts -t "生成安全且不冲突的下载路径"`
  Expected: the focused test passes on Linux and still expects native separators.

- [ ] **Step 3: Update the portable configuration example and README**

  Replace `D:/path/to/archives`, `D:/path/to/asmr`, and `D:/path/to/downloads` in `config.example.json` with `/path/to/archives`, `/path/to/asmr`, and `/path/to/downloads`. Add Linux prerequisite/setup and shell command examples to `README.md`; explain the three `.sh` tools and preserve/identify the Windows `.bat` equivalents.

- [ ] **Step 4: Validate the documentation and configuration edits**

  Run: `bun run typecheck`
  Expected: exit code 0; `config.example.json` remains valid JSON.

---

### Task 2: Add directory compression and download-folder Bash tools

**Files:**
- Create: `tools/zip.sh`
- Create: `tools/zip-download.sh`
- Create: `test/tools.test.ts`

**Interfaces:**
- Consumes: `7z` through `PATH` or `SEVENZIP` (default `7z`); optional target argument for `zip.sh`; repository-relative `download/` for `zip-download.sh`.
- Produces: Executable Bash scripts. `zip.sh [target-directory]` compresses immediate child directories and exits nonzero if any fails. `zip-download.sh` scans immediate author directories beneath repository `download/` and exits nonzero if any relevant author fails.

- [ ] **Step 1: Add failing tests for `zip.sh` success and safety failures**

  In `test/tools.test.ts`, create all fixtures under a fresh temporary directory and put a mock `7z` executable first in `PATH`. Assert success creates `<source>.7z` and removes the source directory; compression failure preserves the source and any existing final archive; failure installing the new archive restores the previous final archive; a pre-existing backup is left untouched and blocks processing; a path containing spaces/non-ASCII is passed correctly. The mock should inspect arguments, create the requested new archive on `a`, and permit deterministic failures via environment flags.

- [ ] **Step 2: Run the focused tests and confirm they fail before implementation**

  Run: `bun test test/tools.test.ts -t "zip.sh"`
  Expected: fail because the Bash utility does not yet exist.

- [ ] **Step 3: Implement `tools/zip.sh`**

  Resolve the target to an absolute directory, locate `SEVENZIP`/`7z`, process immediate child directories safely (including names with whitespace/newlines), and use a same-directory new/backup/final sequence. Retain only the specified 7-Zip options. Use quoted paths and trap-safe state per child; delete a source only after confirming final archive installation.

- [ ] **Step 4: Run `zip.sh` tests to green**

  Run: `bun test test/tools.test.ts -t "zip.sh"`
  Expected: every success and safety assertion passes.

- [ ] **Step 5: Add failing `zip-download.sh` tests**

  Build a complete fake repository under the test temporary directory by copying both helper scripts there, then create its `download/` author fixtures. Include one author containing `RJ*` and one without. Verify it invokes the shared `zip.sh`, counts success only when the `RJ*` folders are gone, and exits nonzero/report failure if an `RJ*` folder remains. Do not create fixtures in the real checkout's `download/` directory.

- [ ] **Step 6: Implement `tools/zip-download.sh` and verify the integration test**

  Resolve repository root from the script location; process immediate author directories with an `RJ*` child, invoke `zip.sh` on each eligible author directory, and preserve the existing behavior of compressing every immediate child directory within that author directory.

  Run: `bun test test/tools.test.ts -t "zip-download.sh"`
  Expected: success and leftover-folder cases pass.

- [ ] **Step 7: Verify Bash syntax and executable bits**

  Run: `bash -n tools/zip.sh tools/zip-download.sh && test -x tools/zip.sh && test -x tools/zip-download.sh`
  Expected: exit code 0.

---

### Task 3: Add safe archive recompression Bash tool

**Files:**
- Create: `tools/rezip.sh`
- Modify: `test/tools.test.ts`

**Interfaces:**
- Consumes: `SEVENZIP` (default `7z`), `WORK_ROOT` (default `${TMPDIR:-/tmp}/7z_repack_work`), and eligible `.7z` files in the script directory.
- Produces: Executable `tools/rezip.sh`; skips `*.__new__.7z` and `*.__backup__.7z`, and returns nonzero if any eligible archive fails.

- [ ] **Step 1: Add failing `rezip.sh` tests using the mock `7z`**

  Test successful extraction and recompression replaces the original only after creating the new archive; extraction failure preserves original bytes; compression failure preserves original bytes; failure installing the new archive restores original bytes; temporary and backup archives are skipped. Set `WORK_ROOT` inside each temporary fixture and assert no unrelated paths are removed.

- [ ] **Step 2: Run focused tests and confirm the missing-script failure**

  Run: `bun test test/tools.test.ts -t "rezip.sh"`
  Expected: fail because the script does not yet exist.

- [ ] **Step 3: Implement `tools/rezip.sh`**

  Resolve its own directory, enumerate eligible immediate archives without unsafe word splitting, extract each into a per-archive directory under `WORK_ROOT`, create `.__new__.7z` from extracted contents, then use same-directory backup/install/restore logic. Clean only that archive's private extraction directory, preserve and report backups if restoration/removal fails, and aggregate a nonzero status on any failure.

- [ ] **Step 4: Run recompression tests to green and check syntax**

  Run: `bun test test/tools.test.ts -t "rezip.sh" && bash -n tools/rezip.sh && test -x tools/rezip.sh`
  Expected: exit code 0.

---

### Task 4: Full Linux verification and final review

**Files:**
- Verify: `tools/zip.sh`, `tools/zip-download.sh`, `tools/rezip.sh`, `test/tools.test.ts`, `test/index.test.ts`, `README.md`, `config.example.json`, and existing `tools/*.bat`.

**Interfaces:**
- Consumes: Completed Tasks 1–3.
- Produces: Verified Linux-ready changes with original Windows batch files and the user's `package.json` edits intact.

- [ ] **Step 1: Run the full test suite and typecheck**

  Run: `bun test && bun run typecheck`
  Expected: all tests pass and typecheck exits 0.

- [ ] **Step 2: Run shell checks and inspect the final diff**

  Run: `bash -n tools/zip.sh tools/zip-download.sh tools/rezip.sh; git diff --check; git diff -- package.json tools/*.bat`
  Expected: no syntax/whitespace failures; no changes to `package.json` or `.bat` files.

- [ ] **Step 3: Run ShellCheck if installed**

  Run: `if command -v shellcheck >/dev/null 2>&1; then shellcheck tools/zip.sh tools/zip-download.sh tools/rezip.sh; else printf '%s\n' 'shellcheck not installed; skipped'; fi`
  Expected: no ShellCheck findings when available; do not install dependencies solely for this optional check.
