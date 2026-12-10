import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Encrypts SMTP passwords at rest (AES-256-GCM). The key comes from SECRET_KEY when set,
 * otherwise from server/.smtp-key, which is created on first use and kept out of git.
 * Losing the key file means the saved SMTP passwords must be entered again.
 */
const KEY_FILE = fileURLToPath(new URL('../../.smtp-key', import.meta.url));

let key: Buffer | null = null;

function getKey(): Buffer {
  if (key) return key;
  const fromEnv = process.env.SECRET_KEY?.trim();
  if (fromEnv) {
    key = createHash('sha256').update(fromEnv).digest();
  } else {
    if (!existsSync(KEY_FILE)) writeFileSync(KEY_FILE, randomBytes(32).toString('base64'), { mode: 0o600 });
    key = Buffer.from(readFileSync(KEY_FILE, 'utf8').trim(), 'base64');
  }
  return key;
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', getKey(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}

export function decryptSecret(stored: string): string {
  const [version, iv, tag, data] = stored.split(':');
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('Unreadable saved password');
  const decipher = createDecipheriv('aes-256-gcm', getKey(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}
