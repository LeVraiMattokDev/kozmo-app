import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSecretStore, type Keychain } from '../../../src/main/secrets';

const dirs: string[] = [];
function keyFile(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'kozmo-secrets-'));
  dirs.push(dir);
  return path.join(dir, 'secrets.key');
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function keychain(available: boolean): Keychain {
  return {
    isAvailable: () => Promise.resolve(available),
    encrypt: (text) => Promise.resolve(new TextEncoder().encode(`v11${text}`)),
    decrypt: (data) => Promise.resolve(new TextDecoder().decode(data).slice(3)),
  };
}

describe('secret storage', () => {
  it('uses the keychain when the desktop has one', async () => {
    const file = keyFile();
    const store = createSecretStore({
      keychain: keychain(true),
      keyFile: file,
      allowKeyFile: true,
    });
    expect(await store.storage()).toBe('keychain');
    const sealed = await store.encrypt('sk-secret');
    expect(new TextDecoder().decode(sealed)).toBe('v11sk-secret');
    expect(await store.decrypt(sealed)).toBe('sk-secret');
    expect(() => statSync(file)).toThrow();
  });

  it('falls back to a key file only the account can read, and never stores the text plainly', async () => {
    const file = keyFile();
    const store = createSecretStore({
      keychain: keychain(false),
      keyFile: file,
      allowKeyFile: true,
    });
    expect(await store.isAvailable()).toBe(true);
    expect(await store.storage()).toBe('file');
    const sealed = await store.encrypt('sk-secret-value');
    expect(Buffer.from(sealed).includes(Buffer.from('sk-secret-value'))).toBe(false);
    expect(await store.decrypt(sealed)).toBe('sk-secret-value');
    expect(readFileSync(file)).toHaveLength(32);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    // Another start of the app reads the same key.
    const again = createSecretStore({
      keychain: keychain(false),
      keyFile: file,
      allowKeyFile: true,
    });
    expect(await again.decrypt(sealed)).toBe('sk-secret-value');
    // Two encryptions of one text differ.
    expect(Buffer.from(await store.encrypt('sk-secret-value')).equals(Buffer.from(sealed))).toBe(
      false,
    );
  });

  it('refuses a secret that was tampered with', async () => {
    const store = createSecretStore({
      keychain: keychain(false),
      keyFile: keyFile(),
      allowKeyFile: true,
    });
    const sealed = Buffer.from(await store.encrypt('value'));
    sealed[sealed.length - 1] = (sealed[sealed.length - 1] ?? 0) ^ 1;
    await expect(store.decrypt(sealed)).rejects.toThrow();
  });

  it('still reads keychain secrets, and says so when the keychain went away', async () => {
    const file = keyFile();
    const withKeychain = createSecretStore({
      keychain: keychain(true),
      keyFile: file,
      allowKeyFile: true,
    });
    const sealed = await withKeychain.encrypt('old');
    const without = createSecretStore({
      keychain: keychain(false),
      keyFile: file,
      allowKeyFile: true,
    });
    await expect(without.decrypt(sealed)).rejects.toMatchObject({
      code: 'SECURE_STORAGE_UNAVAILABLE',
    });
  });

  it('has no key file where a keychain always exists', async () => {
    const store = createSecretStore({
      keychain: keychain(false),
      keyFile: keyFile(),
      allowKeyFile: false,
    });
    expect(await store.isAvailable()).toBe(false);
  });
});
