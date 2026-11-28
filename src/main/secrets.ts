import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import type { SecretStore } from '../core/llm/router';

/** API-Schlüssel verschlüsselt ablegen (Windows: DPAPI über Electron safeStorage). */
export class FileSecretStore implements SecretStore {
  private data: Record<string, string> = {};

  constructor(private file: string) {
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      this.data = {};
    }
  }

  get(id: string): string | undefined {
    const enc = this.data[id];
    if (!enc) return undefined;
    try {
      return safeStorage.decryptString(Buffer.from(enc, 'base64'));
    } catch {
      return undefined;
    }
  }

  set(id: string, value: string | null): void {
    if (!value) delete this.data[id];
    else {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Verschlüsselung ist auf diesem System nicht verfügbar.');
      this.data[id] = safeStorage.encryptString(value).toString('base64');
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data));
  }

  has(id: string): boolean {
    return Boolean(this.data[id]);
  }
}
