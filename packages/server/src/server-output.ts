import { constants } from 'node:fs';
import {
  open,
  readdir,
  mkdir,
  lstat,
  realpath,
  link,
  unlink,
  rename,
} from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { resolve, join, dirname, basename } from 'node:path';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import type { SaveResult } from './protocol.js';

const missing = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === 'ENOENT';
const fingerprint = async (path: string): Promise<string | null> => {
  try {
    const s = await lstat(path, { bigint: true });
    if (!s.isFile() || s.nlink !== 1n)
      throw new Error(
        'Destination is a symbolic link, directory, special file, or hard link. Move it aside and retry.',
      );
    return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
};
const explain = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOSPC' || code === 'EDQUOT')
    return 'Destination storage is full. Free space and retry.';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
    return 'Destination is not writable. Grant the application user write/traverse permission or mount it read-write, then retry.';
  if (code)
    return 'Destination is unavailable or changed. Check the mount, directories, and write permissions, then retry.';
  return (error as Error).message;
};

type ReadOperation =
  | { kind: 'list' }
  | { kind: 'probe'; names: string[] }
  | { kind: 'read'; name: string };
type DirectoryResult = {
  device?: string;
  inode?: string;
  names?: string[];
  contents?: Buffer;
  exists?: boolean;
};
type DirectoryOperation =
  | ReadOperation
  | { kind: 'mkdir'; name: string }
  | { kind: 'write'; name: string; size: number; expected: string | null };

// A subprocess's working directory pins the actual directory on POSIX hosts
// without /proc. Validate its inode before doing anything, then use relative
// names exclusively. A parent-path symlink swap cannot redirect those writes.
export async function directoryOperation(
  device: string,
  inode: string,
  operation: DirectoryOperation,
) {
  const directory = await lstat('.', { bigint: true });
  if (String(directory.dev) !== device || String(directory.ino) !== inode)
    throw new Error('Destination directory changed. Retry saving.');
  if (
    operation.kind === 'list' ||
    operation.kind === 'read' ||
    operation.kind === 'probe'
  )
    return inspectDirectory('.', operation);
  if (operation.kind === 'mkdir') {
    await mkdir(operation.name, { recursive: true });
    const child = await open(
      operation.name,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      const stat = await child.stat({ bigint: true });
      return { device: String(stat.dev), inode: String(stat.ino) };
    } finally {
      await child.close();
    }
  }
  await commitFile(
    operation.name,
    process.stdin,
    operation.expected,
    operation.size,
  );
}

async function inDirectory(
  handle: FileHandle,
  path: string,
  operation: DirectoryOperation,
  contents?: Buffer,
) {
  const stat = await handle.stat({ bigint: true });
  // Send only control data as JSON. Wallpaper bytes can exceed the JS string limit.
  const script = `import { directoryOperation } from ${JSON.stringify(import.meta.url)};
    try {
      const {device,inode,operation}=JSON.parse(process.env.WALLSLICE_OPERATION);
      const result=await directoryOperation(device,inode,operation);
      if(result?.contents) process.stdout.write(result.contents);
      else console.log(JSON.stringify(result ?? {}));
    } catch(e) {
      console.log(JSON.stringify({message:e.message,code:e.code}));
      process.exitCode=1;
    }`;
  const command = JSON.stringify({
    device: String(stat.dev),
    inode: String(stat.ino),
    operation,
  });
  return new Promise<DirectoryResult>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', script],
      {
        cwd: path,
        env: { ...process.env, WALLSLICE_OPERATION: command },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', reject);
    child.stdin.on('error', () => {});
    child.on('close', (code) => {
      const data = Buffer.concat(chunks);
      if (code === 0 && operation.kind === 'read')
        return resolve({ contents: data });
      const output = data.toString();
      if (code === 0) resolve(JSON.parse(output) as DirectoryResult);
      else {
        try {
          const error = JSON.parse(output) as {
            message: string;
            code?: string;
          };
          reject(Object.assign(new Error(error.message), { code: error.code }));
        } catch {
          reject(
            new Error(
              'Destination operation failed. Check the directory and retry.',
            ),
          );
        }
      }
    });
    child.stdin.end(contents);
  });
}

async function inspectDirectory(
  path: string,
  operation: ReadOperation,
): Promise<DirectoryResult> {
  if (operation.kind === 'list') return { names: await readdir(path) };
  if (operation.kind === 'probe') {
    for (const name of operation.names) {
      if (await fingerprint(join(path, name))) return { exists: true };
    }
    return { exists: false };
  }
  const file = join(path, operation.name);
  const before = await fingerprint(file);
  if (!before) throw new Error('Source missing');
  const handle = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const s = await handle.stat();
    if (!s.isFile() || s.nlink !== 1 || s.size === 0)
      throw new Error('Unsafe or empty file');
    const data = Buffer.allocUnsafe(s.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(
        data,
        offset,
        data.length - offset,
      );
      if (!bytesRead) throw new Error('Incomplete source');
      offset += bytesRead;
    }
    if ((await fingerprint(file)) !== before) throw new Error('Source changed');
    return { contents: data };
  } finally {
    await handle.close();
  }
}

async function commitFile(
  target: string,
  contents: Buffer | NodeJS.ReadableStream,
  expected: string | null,
  expectedSize?: number,
) {
  let temporary: string | undefined;
  try {
    if ((await fingerprint(target)) !== expected)
      throw new Error(
        'Destination changed after review. Retry saving to review conflicts again.',
      );
    temporary = join(dirname(target), `.wallslice-${randomUUID()}.tmp`);
    const output = await open(temporary, 'wx', 0o644);
    try {
      await output.writeFile(contents);
      if (
        expectedSize !== undefined &&
        (await output.stat()).size !== expectedSize
      )
        throw new Error('Incomplete transfer. Retry saving.');
      await output.sync();
    } finally {
      await output.close();
    }
    if ((await fingerprint(target)) !== expected)
      throw new Error(
        'Destination changed after review. Retry saving to review conflicts again.',
      );
    if (expected === null) await link(temporary, target);
    else await rename(temporary, target);
  } finally {
    if (temporary) await unlink(temporary).catch(() => {});
  }
}

// Linux uses open directory descriptors for every write so renaming a parent or
// replacing it with a symlink cannot redirect a write. Other local Node hosts
// pin the working directory in a subprocess before writing.
export class ServerOutput {
  readonly destination: string;
  private secret = randomUUID();
  constructor(directory: string) {
    this.destination = resolve(directory);
  }
  // Operations use catalog folders and individual filenames discovered by the server.
  async inspect(
    folder: string,
    operation: ReadOperation,
  ): Promise<DirectoryResult> {
    const names =
      operation.kind === 'list'
        ? []
        : operation.kind === 'probe'
          ? operation.names
          : [operation.name];
    if (
      (folder && !/^[a-z0-9-]+$/.test(folder)) ||
      names.some((n) => !n || n.startsWith('.') || basename(n) !== n)
    )
      throw new Error('Unsafe name');
    const flags =
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
    const root = await open(this.destination, flags);
    let child: FileHandle | undefined;
    try {
      const path =
        process.platform === 'linux'
          ? `/proc/self/fd/${root.fd}`
          : this.destination;
      if (folder) {
        try {
          child = await open(join(path, folder), flags);
        } catch (error) {
          if (missing(error) && operation.kind !== 'read')
            return { names: [], exists: false };
          throw error;
        }
      }
      const parent = child ?? root;
      if (process.platform === 'linux')
        return await inspectDirectory(`/proc/self/fd/${parent.fd}`, operation);
      const pinned = await root.stat(),
        current = await lstat(path);
      if (pinned.dev !== current.dev || pinned.ino !== current.ino)
        throw new Error('Output directory changed');
      return await inDirectory(parent, join(path, folder), operation);
    } finally {
      await child?.close();
      await root.close();
    }
  }

  protected async writeOutput(
    parent: FileHandle,
    directory: string,
    target: string,
    contents: Buffer,
    expected: string | null,
  ) {
    if (process.platform !== 'linux')
      await inDirectory(
        parent,
        directory,
        {
          kind: 'write',
          name: basename(target),
          size: contents.length,
          expected,
        },
        contents,
      );
    else await commitFile(target, contents, expected);
  }

  async save(
    binding: string,
    files: { path: string; contents: Buffer | (() => Promise<Buffer>) }[],
    confirmation?: string,
  ): Promise<SaveResult> {
    const saved: string[] = [];
    const handles: FileHandle[] = [];
    const parents = new Map<
      string,
      { path: string; canonical: string; handle: FileHandle }
    >();
    try {
      await mkdir(this.destination, { recursive: true });
      const initialRoot = await lstat(this.destination);
      if (initialRoot.isSymbolicLink())
        throw new Error(
          'Output directory must not be a symbolic link. Configure a real directory.',
        );
      const canonicalRoot = await realpath(this.destination);
      const root = await open(
        canonicalRoot,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      handles.push(root);
      const pinnedRoot = await root.stat();
      if (
        initialRoot.ino !== pinnedRoot.ino ||
        initialRoot.dev !== pinnedRoot.dev
      )
        throw new Error('Output directory changed. Retry saving.');
      const anchored = (handle: FileHandle, fallback: string) =>
        process.platform === 'linux' ? `/proc/self/fd/${handle.fd}` : fallback;
      parents.set('', {
        path: anchored(root, canonicalRoot),
        canonical: canonicalRoot,
        handle: root,
      });
      for (const file of files) {
        if (
          !/^(?:[a-z0-9-]+\/)?[^/\\]+\.png$|^originals\/[^/\\]+\.(?:jpg|webp)$/u.test(
            file.path,
          ) ||
          basename(file.path).startsWith('.')
        )
          throw new Error('Unsafe output filename.');
        const folder = dirname(file.path) === '.' ? '' : dirname(file.path);
        if (!parents.has(folder)) {
          const path = join(anchored(root, canonicalRoot), folder);
          let identity: DirectoryResult | undefined;
          if (process.platform === 'linux')
            await mkdir(path, { recursive: true });
          else
            identity = await inDirectory(root, canonicalRoot, {
              kind: 'mkdir',
              name: folder,
            });
          const handle = await open(
            path,
            constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
          );
          handles.push(handle);
          if (identity) {
            const stat = await handle.stat({ bigint: true });
            if (
              String(stat.dev) !== identity.device ||
              String(stat.ino) !== identity.inode
            )
              throw new Error('Destination directory changed. Retry saving.');
          }
          parents.set(folder, {
            path: anchored(handle, path),
            canonical: join(canonicalRoot, folder),
            handle,
          });
        }
      }
      const targets = files.map((file) => {
        const folder = dirname(file.path) === '.' ? '' : dirname(file.path);
        return {
          ...file,
          parent: parents.get(folder)!,
          target: join(parents.get(folder)!.path, basename(file.path)),
        };
      });
      const state = await Promise.all(
        targets.map((file) => fingerprint(file.target)),
      );
      const conflicts = targets
        .filter((_, i) => state[i] !== null)
        .map((file) => file.path);
      const token = createHmac('sha256', this.secret)
        .update(
          JSON.stringify([
            binding,
            canonicalRoot,
            files.map((f) => f.path),
            state,
          ]),
        )
        .digest('hex');
      if (conflicts.length && confirmation !== token)
        return {
          state: 'conflicts',
          destination: this.destination,
          saved,
          conflicts,
          confirmation: token,
          failed: [],
        };
      // Inspect all destinations before any file is written, including replacements.
      for (const [i, file] of targets.entries()) {
        try {
          await this.writeOutput(
            file.parent.handle,
            file.parent.canonical,
            file.target,
            typeof file.contents === 'function'
              ? await file.contents()
              : file.contents,
            state[i]!,
          );
          saved.push(file.path);
        } catch (error) {
          return {
            state: 'failed',
            destination: this.destination,
            saved,
            conflicts: [],
            failed: targets.slice(i).map((f, n) => ({
              path: f.path,
              message:
                n === 0 ? explain(error) : 'Not attempted. Retry saving.',
            })),
          };
        }
      }
      return {
        state: 'saved',
        destination: this.destination,
        saved,
        conflicts: [],
        failed: [],
      };
    } catch (error) {
      return {
        state: 'failed',
        destination: this.destination,
        saved,
        conflicts: [],
        failed: files
          .filter((f) => !saved.includes(f.path))
          .map((f) => ({ path: f.path, message: explain(error) })),
      };
    } finally {
      await Promise.all(handles.map((handle) => handle.close()));
    }
  }
}
