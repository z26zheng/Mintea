// Private operator copy. Authenticate the complete archive before exposing any
// bytes to pg_restore. Use a separate, independently recoverable 32-byte key.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync, fsyncSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const application = fileURLToPath(new URL('../../', import.meta.url));
const magic = Buffer.from('MINTEA-PG17-V1\n');
const nonceSize = 12;
const tagSize = 16;
const maxMetadata = 512 * 1024;
export const maxDump = 128 * 1024 * 1024;
const maxArchive = magic.length + nonceSize + 4 + maxMetadata + maxDump + tagSize;

function privateDirectory(name) {
  if (typeof name !== 'string') throw new Error('A private recovery path is required.');
  const directory = dirname(name);
  if (typeof process.getuid !== 'function' || !isAbsolute(name) || name !== resolve(name)
    || !basename(name) || realpathSync(directory) !== directory) throw new Error('Use a canonical private directory.');
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) {
    throw new Error('The recovery directory must be private to the current operator.');
  }
  // Do not let a worktree, including a detached checkout, acquire the copy.
  for (let parent = directory; ; parent = dirname(parent)) {
    if (parent === resolve(application) || lstatSync(join(parent, '.git'), { throwIfNoEntry: false })) {
      throw new Error('Keep recovery materials outside every repository.');
    }
    if (dirname(parent) === parent) break;
  }
}

function checkedFile(path, maximum, read) {
  privateDirectory(path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.uid !== process.getuid() || (file.mode & 0o077) || file.nlink !== 1
      || file.size < 1 || file.size > maximum) throw new Error('Invalid recovery file permissions, type or size.');
    if (!read) return;
    const content = readFileSync(fd);
    if (content.length !== file.size) {
      content.fill(0);
      throw new Error('A recovery file changed during the read.');
    }
    return content;
  } finally {
    closeSync(fd);
  }
}

export function assertPrivateFile(path, maximum) {
  checkedFile(path, maximum, false);
}

function privateFile(path, maximum) {
  return checkedFile(path, maximum, true);
}

function withKey({ keyPath, file }, use) {
  privateDirectory(file);
  if (typeof keyPath !== 'string') throw new Error('A private recovery key path is required.');
  if (dirname(keyPath) === dirname(file)) throw new Error('Keep the recovery key and archive in separate directories.');
  const key = privateFile(keyPath, 32);
  try {
    if (key.length !== 32) throw new Error('A private 32-byte recovery key is required.');
    return use(key);
  } finally {
    key.fill(0);
  }
}

// Reject invalid keys and existing destinations before making a hosted request.
export function assertCapturePaths(paths) {
  withKey(paths, () => {
    if (lstatSync(paths.file, { throwIfNoEntry: false })) throw new Error('Select an unused archive path.');
  });
}

function writePrivateOutput(file, write) {
  privateDirectory(file);
  const fd = openSync(file, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  let completed = false;
  try {
    write(fd);
    fsyncSync(fd);
    const directory = openSync(dirname(file), constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
    completed = true;
  } finally {
    closeSync(fd);
    if (!completed) unlinkSync(file);
  }
}

export function saveRecoveryPrerequisites(file, inventory) {
  const bytes = Buffer.from(JSON.stringify(inventory, null, 2) + '\n');
  try {
    writePrivateOutput(file, fd => writeFileSync(fd, bytes));
  } finally {
    bytes.fill(0);
  }
}

export function saveRecoveryCopy(paths, metadata, dump) {
  const info = Buffer.from(JSON.stringify(metadata));
  try {
    sealCopy(paths, info, dump);
  } finally {
    info.fill(0);
  }
}

function sealCopy(paths, info, dump) {
  if (!Buffer.isBuffer(dump) || !dump.subarray(0, 5).equals(Buffer.from('PGDMP')) || dump.length > maxDump
    || info.length > maxMetadata) throw new Error('Unsupported recovery archive contents.');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(info.length);
  withKey(paths, key => {
    const nonce = randomBytes(nonceSize);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(magic);
    writePrivateOutput(paths.file, fd => {
      for (const part of [magic, nonce, cipher.update(length), cipher.update(info), cipher.update(dump),
        cipher.final(), cipher.getAuthTag()]) writeFileSync(fd, part);
    });
  });
}

export function openRecoveryCopy(paths) {
  return withKey(paths, key => {
    const bytes = privateFile(paths.file, maxArchive);
    const offset = magic.length + nonceSize;
    if (bytes.length < offset + tagSize + 4 || !bytes.subarray(0, magic.length).equals(magic)) {
      throw new Error('Unrecognized recovery copy.');
    }
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(magic.length, offset));
    decipher.setAAD(magic);
    decipher.setAuthTag(bytes.subarray(-tagSize));
    const clear = decipher.update(bytes.subarray(offset, -tagSize));
    try {
      if (decipher.final().length !== 0) throw new Error();
      const length = clear.readUInt32BE(0);
      const dump = clear.subarray(4 + length);
      if (length > maxMetadata || dump.length > maxDump || !dump.subarray(0, 5).equals(Buffer.from('PGDMP'))) throw new Error();
      const metadata = JSON.parse(clear.subarray(4, 4 + length).toString('utf8'));
      clear.fill(0, 0, 4 + length);
      return { metadata, dump };
    } catch {
      clear.fill(0);
      throw new Error('The operator copy could not be authenticated or decoded.');
    }
  });
}
