import { describe, expect, test } from "bun:test";
import { chmod, copyFile, lstat, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const zipScript = resolve(import.meta.dir, "../tools/zip.sh");
const zipDownloadScript = resolve(import.meta.dir, "../tools/zip-download.sh");
const rezipScript = resolve(import.meta.dir, "../tools/rezip.sh");

type Fixture = {
  root: string;
  bin: string;
  argsFile: string;
  runZip: (target: string, env?: Record<string, string>) => Promise<{ code: number; stdout: string; stderr: string }>;
};

async function makeFixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "asmr-linux-tools-test-"));
  const bin = join(root, "bin");
  await mkdir(bin);
  const argsFile = join(root, "7z-args.txt");
  const mock7z = join(bin, "7z");
  await writeFile(mock7z, `#!/usr/bin/env bash
set -eu
printf '%s\\n' "$@" > "$MOCK_ARGS_FILE"
if [[ "\${MOCK_FAIL_COMPRESS:-0}" == 1 ]]; then
  exit 17
fi
if [[ "\${1:-}" == x ]]; then
  if [[ "\${MOCK_FAIL_EXTRACT:-0}" == 1 ]]; then exit 16; fi
  extract_dir=''
  for arg in "$@"; do
    if [[ "$arg" == -o* ]]; then extract_dir="\${arg#-o}"; fi
  done
  [[ -n "$extract_dir" ]] || exit 19
  mkdir -p -- "$extract_dir"
  printf 'extracted-content' > "$extract_dir/content.txt"
  exit 0
fi
if [[ "\${MOCK_FAIL_REPACK:-0}" == 1 ]]; then
  exit 20
fi
archive=''
for arg in "$@"; do
  if [[ "$arg" == *.__new__.7z ]]; then archive="$arg"; fi
done
[[ -n "$archive" ]] || exit 18
      printf 'new-archive' > "$archive"
if [[ "\${MOCK_OUTPUT_AS_SYMLINK:-0}" == 1 ]]; then
  rm -f -- "$archive"
  ln -s -- "$(dirname -- "$MOCK_ARGS_FILE")" "$archive"
fi
if [[ "\${MOCK_OUTPUT_AS_FILE_SYMLINK:-0}" == 1 ]]; then
  rm -f -- "$archive"
  ln -s -- "$MOCK_ARGS_FILE" "$archive"
fi
if [[ "\${MOCK_OUTPUT_AS_DIRECTORY:-0}" == 1 ]]; then
  rm -f -- "$archive"
  mkdir -- "$archive"
  printf 'preserve unexpected directory content' > "$archive/payload"
fi
if [[ "\${MOCK_OUTPUT_AS_EMPTY_DIRECTORY:-0}" == 1 ]]; then
  rm -f -- "$archive"
  mkdir -- "$archive"
fi
`);
  await chmod(mock7z, 0o755);
  const mockMv = join(bin, "mv");
  await writeFile(mockMv, `#!/usr/bin/env bash
set -eu
source_path=''
destination_path=''
last=''
for arg in "$@"; do
  if [[ "$arg" == *.__new__.7z ]]; then source_path="$arg"; fi
  last="$arg"
done
destination_path="$last"
if [[ "\${MOCK_CREATE_BACKUP:-0}" == 1 && "$destination_path" == *.__backup__.7z && "$source_path" != *.__new__.7z ]]; then
  printf 'concurrent-backup' > "$destination_path"
fi
if [[ "\${MOCK_FAIL_INSTALL:-0}" == 1 && "$source_path" == *.__new__.7z ]]; then
  exit 1
fi
exec /usr/bin/mv "$@"
`);
  await chmod(mockMv, 0o755);
  return {
    root,
    bin,
    argsFile,
    runZip: async (target, env = {}) => {
      const process = Bun.spawn(["bash", zipScript, target], {
        cwd: root,
        env: {
          ...Bun.env,
          PATH: `${bin}:${Bun.env.PATH ?? ""}`,
          MOCK_ARGS_FILE: argsFile,
          ...env,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(process.stdout).text(),
        new Response(process.stderr).text(),
        process.exited,
      ]);
      return { code, stdout, stderr };
    },
  };
}

async function prepareFakeRepository(fixture: Fixture): Promise<string> {
  const repo = join(fixture.root, "fake repository");
  const tools = join(repo, "tools");
  await mkdir(tools, { recursive: true });
  await copyFile(zipScript, join(tools, "zip.sh"));
  await copyFile(zipDownloadScript, join(tools, "zip-download.sh"));
  await chmod(join(tools, "zip.sh"), 0o755);
  await chmod(join(tools, "zip-download.sh"), 0o755);
  await mkdir(join(repo, "download"));
  return repo;
}

async function prepareFakeRezipRepository(fixture: Fixture): Promise<string> {
  const repo = join(fixture.root, "fake rezip repository");
  const tools = join(repo, "tools");
  await mkdir(tools, { recursive: true });
  await copyFile(rezipScript, join(tools, "rezip.sh"));
  await chmod(join(tools, "rezip.sh"), 0o755);
  return tools;
}

async function runRezip(fixture: Fixture, tools: string, env: Record<string, string> = {}) {
  const workRoot = join(fixture.root, "work root");
  const process = Bun.spawn(["bash", join(tools, "rezip.sh")], {
    cwd: fixture.root,
    env: {
      ...Bun.env,
      PATH: `${fixture.bin}:${Bun.env.PATH ?? ""}`,
      SEVENZIP: join(fixture.bin, "7z"),
      MOCK_ARGS_FILE: fixture.argsFile,
      WORK_ROOT: workRoot,
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ]);
  return { code, stdout, stderr, workRoot };
}

describe("zip.sh", () => {
  test("compresses a non-ASCII path with spaces and deletes its source only after installation", async () => {
    const fixture = await makeFixture();
    try {
      const target = join(fixture.root, "目标 with space");
      const source = join(target, "作品 作品名 [RJ123456]");
      await mkdir(source, { recursive: true });
      await writeFile(join(source, "track.txt"), "audio metadata");

      const result = await fixture.runZip(target);

      expect(result.code).toBe(0);
      expect(await readdir(target)).toEqual(["作品 作品名 [RJ123456].7z"]);
      expect(await readFile(join(target, "作品 作品名 [RJ123456].7z"), "utf8")).toBe("new-archive");
      const args = await readFile(fixture.argsFile, "utf8");
      expect(args).toContain("-t7z");
      expect(args).toContain("-m0=LZMA2");
      expect(args).toContain("-mx=9");
      expect(args).toContain("-md=512m");
      expect(args).toContain("-mfb=273");
      expect(args).toContain("-ms=on");
      expect(args).toContain("-mqs");
      expect(args).toContain("-mmemuse=51g");
      expect(args).toContain("-bsp1");
      expect(args).toContain("-y");
      expect(args.split("\n")).toContain("./作品 作品名 [RJ123456]");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("preserves the source and existing archive when compression fails", async () => {
    const fixture = await makeFixture();
    try {
      const target = join(fixture.root, "target");
      const source = join(target, "work");
      await mkdir(source, { recursive: true });
      await writeFile(join(source, "keep.txt"), "source");
      await writeFile(join(target, "work.7z"), "old-archive");

      const result = await fixture.runZip(target, { MOCK_FAIL_COMPRESS: "1" });

      expect(result.code).not.toBe(0);
      expect(await Bun.file(fixture.argsFile).exists()).toBe(true);
      expect(await readFile(join(source, "keep.txt"), "utf8")).toBe("source");
      expect(await readFile(join(target, "work.7z"), "utf8")).toBe("old-archive");
      expect(await readdir(target)).not.toContain("work.__new__.7z");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("removes a non-regular temporary archive after 7-Zip reports success", async () => {
    const fixture = await makeFixture();
    try {
      const target = join(fixture.root, "target");
      const source = join(target, "work");
      await mkdir(source, { recursive: true });
      await writeFile(join(source, "keep.txt"), "source");
      await writeFile(join(target, "work.7z"), "old-archive");

      const result = await fixture.runZip(target, { MOCK_OUTPUT_AS_SYMLINK: "1" });

      expect(result.code).not.toBe(0);
      expect(await readFile(join(target, "work.7z"), "utf8")).toBe("old-archive");
      expect(await readFile(join(source, "keep.txt"), "utf8")).toBe("source");
      expect(await readdir(target)).not.toContain("work.__new__.7z");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("rejects a temporary archive that is a symlink to a regular file", async () => {
    const fixture = await makeFixture();
    try {
      const target = join(fixture.root, "target");
      const source = join(target, "work");
      await mkdir(source, { recursive: true });
      await writeFile(join(source, "keep.txt"), "source");
      await writeFile(join(target, "work.7z"), "old-archive");

      const result = await fixture.runZip(target, { MOCK_OUTPUT_AS_FILE_SYMLINK: "1" });

      expect(result.code).not.toBe(0);
      expect(await readFile(join(target, "work.7z"), "utf8")).toBe("old-archive");
      expect(await readFile(join(source, "keep.txt"), "utf8")).toBe("source");
      expect(await readdir(target)).not.toContain("work.__new__.7z");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("preserves an unexpected non-empty temporary directory instead of deleting it recursively", async () => {
    const fixture = await makeFixture();
    try {
      const target = join(fixture.root, "target");
      const source = join(target, "work");
      await mkdir(source, { recursive: true });
      await writeFile(join(source, "keep.txt"), "source");

      const result = await fixture.runZip(target, { MOCK_OUTPUT_AS_DIRECTORY: "1" });

      expect(result.code).not.toBe(0);
      expect(await readFile(join(source, "keep.txt"), "utf8")).toBe("source");
      expect(await readFile(join(target, "work.__new__.7z", "payload"), "utf8")).toBe("preserve unexpected directory content");
      expect(result.stderr).toContain("could not safely remove incomplete archive");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("removes an empty unexpected temporary directory", async () => {
    const fixture = await makeFixture();
    try {
      const target = join(fixture.root, "target");
      const source = join(target, "work");
      await mkdir(source, { recursive: true });
      await writeFile(join(source, "keep.txt"), "source");

      const result = await fixture.runZip(target, { MOCK_OUTPUT_AS_EMPTY_DIRECTORY: "1" });

      expect(result.code).not.toBe(0);
      expect(await readFile(join(source, "keep.txt"), "utf8")).toBe("source");
      expect(await readdir(target)).not.toContain("work.__new__.7z");
      expect(result.stderr).not.toContain("could not safely remove incomplete archive");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("restores the old archive if installing the new archive fails", async () => {
    const fixture = await makeFixture();
    try {
      const target = join(fixture.root, "target");
      const source = join(target, "work");
      await mkdir(source, { recursive: true });
      await writeFile(join(source, "keep.txt"), "source");
      await writeFile(join(target, "work.7z"), "old-archive");

      const result = await fixture.runZip(target, { MOCK_FAIL_INSTALL: "1" });

      expect(result.code).not.toBe(0);
      expect(await Bun.file(fixture.argsFile).exists()).toBe(true);
      expect(await readFile(join(target, "work.7z"), "utf8")).toBe("old-archive");
      expect(await readFile(join(source, "keep.txt"), "utf8")).toBe("source");
      expect(await readdir(target)).not.toContain("work.__new__.7z");
      expect(await readdir(target)).not.toContain("work.__backup__.7z");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("does not proceed or overwrite a pre-existing backup", async () => {
    const fixture = await makeFixture();
    try {
      const target = join(fixture.root, "target");
      const source = join(target, "work");
      await mkdir(source, { recursive: true });
      await writeFile(join(target, "work.__backup__.7z"), "protected-backup");

      const result = await fixture.runZip(target);

      expect(result.code).not.toBe(0);
      expect(result.stderr.toLowerCase()).toContain("backup");
      expect(await readFile(join(target, "work.__backup__.7z"), "utf8")).toBe("protected-backup");
      expect(await readdir(source)).toEqual([]);
      expect(await readdir(target)).not.toContain("work.7z");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("does not overwrite a backup created during archive replacement", async () => {
    const fixture = await makeFixture();
    try {
      const target = join(fixture.root, "target");
      const source = join(target, "work");
      await mkdir(source, { recursive: true });
      await writeFile(join(source, "keep.txt"), "source");
      await writeFile(join(target, "work.7z"), "old-archive");

      const result = await fixture.runZip(target, { MOCK_CREATE_BACKUP: "1" });

      expect(result.code).not.toBe(0);
      expect(await readFile(join(target, "work.7z"), "utf8")).toBe("old-archive");
      expect(await readFile(join(target, "work.__backup__.7z"), "utf8")).toBe("concurrent-backup");
      expect(await readFile(join(source, "keep.txt"), "utf8")).toBe("source");
      expect(await readdir(target)).not.toContain("work.__new__.7z");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

describe("zip-download.sh", () => {
  test("compresses immediate authors containing RJ folders through the shared zip.sh", async () => {
    const fixture = await makeFixture();
    try {
      const repo = await prepareFakeRepository(fixture);
      const download = join(repo, "download");
      const author = join(download, "作者 一");
      const work = join(author, "RJ123456");
      const noWorksAuthor = join(download, "作者二");
      await mkdir(work, { recursive: true });
      await mkdir(join(noWorksAuthor, "cover art"), { recursive: true });
      await writeFile(join(work, "track.txt"), "track");

      const process = Bun.spawn(["bash", join(repo, "tools", "zip-download.sh")], {
        cwd: fixture.root,
        env: { ...Bun.env, PATH: `${fixture.bin}:${Bun.env.PATH ?? ""}`, SEVENZIP: join(fixture.bin, "7z"), MOCK_ARGS_FILE: fixture.argsFile },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(process.stdout).text(),
        new Response(process.stderr).text(),
        process.exited,
      ]);

      expect(code).toBe(0);
      expect(stdout + stderr).toContain("作者 一");
      expect(await readdir(author)).toEqual(["RJ123456.7z"]);
      expect(await Bun.file(fixture.argsFile).exists()).toBe(true);
      expect(await readdir(join(noWorksAuthor, "cover art"))).toEqual([]);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("returns failure when an RJ folder remains after shared compression reports success", async () => {
    const fixture = await makeFixture();
    try {
      const repo = await prepareFakeRepository(fixture);
      const author = join(repo, "download", "author");
      await mkdir(join(author, "RJ999999"), { recursive: true });
      const mockZip = join(repo, "tools", "zip.sh");
      await writeFile(mockZip, `#!/usr/bin/env bash
printf '%s\\n' "$1" > "$MOCK_ZIP_CALLED"
exit 0
`);
      await chmod(mockZip, 0o755);
      const callLog = join(fixture.root, "zip-called.txt");

      const process = Bun.spawn(["bash", join(repo, "tools", "zip-download.sh")], {
        cwd: fixture.root,
        env: { ...Bun.env, MOCK_ZIP_CALLED: callLog },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(process.stdout).text(),
        new Response(process.stderr).text(),
        process.exited,
      ]);

      expect(code).not.toBe(0);
      expect(await readFile(callLog, "utf8")).toContain(author);
      expect(await readdir(author)).toContain("RJ999999");
      expect((stdout + stderr).toLowerCase()).toContain("remain");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

describe("rezip.sh", () => {
  test("extracts and recompresses an archive before replacing its contents", async () => {
    const fixture = await makeFixture();
    try {
      const tools = await prepareFakeRezipRepository(fixture);
      const archive = join(tools, "日本語 archive.7z");
      const sentinel = join(fixture.root, "unrelated sentinel.txt");
      await writeFile(archive, "old-archive");
      await writeFile(sentinel, "must remain untouched");

      const result = await runRezip(fixture, tools);

      expect(result.code).toBe(0);
      expect(await readFile(archive, "utf8")).toBe("new-archive");
      expect(await readFile(sentinel, "utf8")).toBe("must remain untouched");
      expect((await readdir(tools)).sort()).toEqual(["rezip.sh", "日本語 archive.7z"].sort());
      expect(await readdir(result.workRoot)).toEqual([]);
      const args = await readFile(fixture.argsFile, "utf8");
      expect(args).toContain("-mmemuse=51g");
      expect(args).toContain("-md=512m");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("preserves the original archive when extraction fails", async () => {
    const fixture = await makeFixture();
    try {
      const tools = await prepareFakeRezipRepository(fixture);
      const archive = join(tools, "broken extraction.7z");
      await writeFile(archive, "original-bytes");

      const result = await runRezip(fixture, tools, { MOCK_FAIL_EXTRACT: "1" });

      expect(result.code).not.toBe(0);
      expect(await readFile(archive, "utf8")).toBe("original-bytes");
      expect((await readdir(tools)).sort()).toEqual(["broken extraction.7z", "rezip.sh"].sort());
      expect(await readdir(result.workRoot)).toEqual([]);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("preserves the original archive when recompression fails", async () => {
    const fixture = await makeFixture();
    try {
      const tools = await prepareFakeRezipRepository(fixture);
      const archive = join(tools, "failed compression.7z");
      await writeFile(archive, "original-bytes");

      const result = await runRezip(fixture, tools, { MOCK_FAIL_REPACK: "1" });

      expect(result.code).not.toBe(0);
      expect(await readFile(archive, "utf8")).toBe("original-bytes");
      expect((await readdir(tools)).sort()).toEqual(["failed compression.7z", "rezip.sh"].sort());
      expect(await readdir(result.workRoot)).toEqual([]);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("removes a non-regular temporary archive after 7-Zip reports success", async () => {
    const fixture = await makeFixture();
    try {
      const tools = await prepareFakeRezipRepository(fixture);
      const archive = join(tools, "non-regular output.7z");
      await writeFile(archive, "original-bytes");

      const result = await runRezip(fixture, tools, { MOCK_OUTPUT_AS_SYMLINK: "1" });

      expect(result.code).not.toBe(0);
      expect(await readFile(archive, "utf8")).toBe("original-bytes");
      expect((await readdir(tools)).sort()).toEqual(["non-regular output.7z", "rezip.sh"].sort());
      expect(await readdir(result.workRoot)).toEqual([]);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("rejects a temporary archive that is a symlink to a regular file", async () => {
    const fixture = await makeFixture();
    try {
      const tools = await prepareFakeRezipRepository(fixture);
      const archive = join(tools, "symlink output.7z");
      await writeFile(archive, "original-bytes");

      const result = await runRezip(fixture, tools, { MOCK_OUTPUT_AS_FILE_SYMLINK: "1" });

      expect(result.code).not.toBe(0);
      expect(await readFile(archive, "utf8")).toBe("original-bytes");
      expect((await readdir(tools)).sort()).toEqual(["rezip.sh", "symlink output.7z"].sort());
      expect(await readdir(result.workRoot)).toEqual([]);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("preserves an unexpected non-empty temporary directory instead of deleting it recursively", async () => {
    const fixture = await makeFixture();
    try {
      const tools = await prepareFakeRezipRepository(fixture);
      const archive = join(tools, "directory output.7z");
      await writeFile(archive, "original-bytes");

      const result = await runRezip(fixture, tools, { MOCK_OUTPUT_AS_DIRECTORY: "1" });

      expect(result.code).not.toBe(0);
      expect(await readFile(archive, "utf8")).toBe("original-bytes");
      expect(await readFile(join(tools, "directory output.__new__.7z", "payload"), "utf8")).toBe("preserve unexpected directory content");
      expect(result.stderr).toContain("could not safely remove temporary archive");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("removes an empty unexpected temporary directory", async () => {
    const fixture = await makeFixture();
    try {
      const tools = await prepareFakeRezipRepository(fixture);
      const archive = join(tools, "empty directory output.7z");
      await writeFile(archive, "original-bytes");

      const result = await runRezip(fixture, tools, { MOCK_OUTPUT_AS_EMPTY_DIRECTORY: "1" });

      expect(result.code).not.toBe(0);
      expect(await readFile(archive, "utf8")).toBe("original-bytes");
      expect((await readdir(tools)).sort()).toEqual(["empty directory output.7z", "rezip.sh"].sort());
      expect(result.stderr).not.toContain("could not safely remove temporary archive");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("restores the original archive when installing the replacement fails", async () => {
    const fixture = await makeFixture();
    try {
      const tools = await prepareFakeRezipRepository(fixture);
      const archive = join(tools, "failed install.7z");
      await writeFile(archive, "original-bytes");

      const result = await runRezip(fixture, tools, { MOCK_FAIL_INSTALL: "1" });

      expect(result.code).not.toBe(0);
      expect(await readFile(archive, "utf8")).toBe("original-bytes");
      expect((await readdir(tools)).sort()).toEqual(["failed install.7z", "rezip.sh"].sort());
      expect(await readdir(result.workRoot)).toEqual([]);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("skips temporary and backup archives without invoking 7-Zip", async () => {
    const fixture = await makeFixture();
    try {
      const tools = await prepareFakeRezipRepository(fixture);
      await writeFile(join(tools, "already.__new__.7z"), "temporary");
      await writeFile(join(tools, "old.__backup__.7z"), "backup");

      const result = await runRezip(fixture, tools);

      expect(result.code).toBe(0);
      expect(await Bun.file(fixture.argsFile).exists()).toBe(false);
      expect(await readFile(join(tools, "already.__new__.7z"), "utf8")).toBe("temporary");
      expect(await readFile(join(tools, "old.__backup__.7z"), "utf8")).toBe("backup");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("skips symlinks to regular archives", async () => {
    const fixture = await makeFixture();
    try {
      const tools = await prepareFakeRezipRepository(fixture);
      const target = join(fixture.root, "actual archive.7z");
      const link = join(tools, "linked archive.7z");
      await writeFile(target, "original-bytes");
      await symlink(target, link);

      const result = await runRezip(fixture, tools);

      expect(result.code).toBe(0);
      expect(await Bun.file(fixture.argsFile).exists()).toBe(false);
      expect((await lstat(link)).isSymbolicLink()).toBe(true);
      expect(await readFile(target, "utf8")).toBe("original-bytes");
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("preserves an existing backup rather than overwriting it", async () => {
    const fixture = await makeFixture();
    try {
      const tools = await prepareFakeRezipRepository(fixture);
      const archive = join(tools, "protected.7z");
      const backup = join(tools, "protected.__backup__.7z");
      await writeFile(archive, "original-bytes");
      await writeFile(backup, "protected-backup");

      const result = await runRezip(fixture, tools);

      expect(result.code).not.toBe(0);
      expect(await readFile(archive, "utf8")).toBe("original-bytes");
      expect(await readFile(backup, "utf8")).toBe("protected-backup");
      expect(await Bun.file(fixture.argsFile).exists()).toBe(false);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  test("does not overwrite a backup created during archive replacement", async () => {
    const fixture = await makeFixture();
    try {
      const tools = await prepareFakeRezipRepository(fixture);
      const archive = join(tools, "racing backup.7z");
      const backup = join(tools, "racing backup.__backup__.7z");
      await writeFile(archive, "original-bytes");

      const result = await runRezip(fixture, tools, { MOCK_CREATE_BACKUP: "1" });

      expect(result.code).not.toBe(0);
      expect(await readFile(archive, "utf8")).toBe("original-bytes");
      expect(await readFile(backup, "utf8")).toBe("concurrent-backup");
      expect(await readdir(result.workRoot)).toEqual([]);
      expect((await readdir(tools)).sort()).toEqual(["racing backup.7z", "racing backup.__backup__.7z", "rezip.sh"].sort());
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});
