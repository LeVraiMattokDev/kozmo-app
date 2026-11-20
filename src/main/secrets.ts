/**
 * Where Kozmo keeps secrets (API keys, sign-in tokens): the system keychain when the desktop has
 * one, otherwise a key file only this account can read.
 *
 * Many Linux desktops have no keychain service (a window manager without GNOME Keyring or
 * KWallet). There the secrets are encrypted with a random key stored beside them, mode 0600:
 * the same protection the agents' own programs give their credential files. The interface says
 * which of the two is in use.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { KozmoError } from '../shared/errors';

export type SecretStorageKind = 'keychain' | 'file';

/** The part of Electron's `safeStorage` used here. */
export interface Keychain {
  /** True when a real keychain backs it (not Electron's fixed-key fallback). */
  isAvailable(): Promise<boolean>;
  encrypt(text: string): Promise<Uint8Array>;
  decrypt(data: Uint8Array): Promise<string>;
}

export interface SecretStore {
  isAvailable(): Promise<boolean>;
  storage(): Promise<SecretStorageKind>;
  encrypt(text: string): Promise<Uint8Array>;
  decrypt(data: Uint8Array): Promise<string>;
}

/** Marks data encrypted with the key file; keychain data never starts with it. */
const FILE_MAGIC = Buffer.from('KZF1');
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

export function createSecretStore(options: {
  keychain: Keychain;
  /** Where the key file lives when there is no keychain. */
  keyFile: string;
  /** False where a keychain always exists (macOS, Windows): then there is no key file. */
  allowKeyFile: boolean;
}): SecretStore {
  const { keychain, keyFile, allowKeyFile } = options;
  let key: Buffer | null = null;

  const fileKey = (create: boolean): Buffer => {
    if (key) return key;
    if (existsSync(keyFile)) {
      const read = readFileSync(keyFile);
      if (read.length !== KEY_BYTES) throw new KozmoError('SECURE_STORAGE_UNAVAILABLE');
      key = read;
      return key;
    }
    if (!create) throw new KozmoError('SECURE_STORAGE_UNAVAILABLE');
    const made = randomBytes(KEY_BYTES);
    // `wx`: never replaces a key another start of the app made in the meantime.
    writeFileSync(keyFile, made, { mode: 0o600, flag: 'wx' });
    chmodSync(keyFile, 0o600);
    key = made;
    return key;
  };

  const storage = async (): Promise<SecretStorageKind> =>
    (await keychain.isAvailable()) || !allowKeyFile ? 'keychain' : 'file';

  return {
    isAvailable: async () => allowKeyFile || (await keychain.isAvailable()),
    storage,
    async encrypt(text) {
      if ((await storage()) === 'keychain') return keychain.encrypt(text);
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', fileKey(true), iv);
      const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return new Uint8Array(Buffer.concat([FILE_MAGIC, iv, cipher.getAuthTag(), body]));
    },
    async decrypt(data) {
      const bytes = Buffer.from(data);
      if (bytes.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC)) {
        const iv = bytes.subarray(FILE_MAGIC.length, FILE_MAGIC.length + IV_BYTES);
        const tagEnd = FILE_MAGIC.length + IV_BYTES + TAG_BYTES;
        const decipher = createDecipheriv('aes-256-gcm', fileKey(false), iv);
        decipher.setAuthTag(bytes.subarray(FILE_MAGIC.length + IV_BYTES, tagEnd));
        return Buffer.concat([decipher.update(bytes.subarray(tagEnd)), decipher.final()]).toString(
          'utf8',
        );
      }
      // Stored with the keychain, which may have gone since (another desktop session).
      if (!(await keychain.isAvailable())) throw new KozmoError('SECURE_STORAGE_UNAVAILABLE');
      return keychain.decrypt(data);
    },
  };
}
