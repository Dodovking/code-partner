import fs from 'node:fs';
import path from 'node:path';

export class OutsideWorkspaceError extends Error {}

function istLink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Stellt sicher, dass Dateizugriffe nur innerhalb eines erlaubten Ordners stattfinden. */
export class PathGuard {
  readonly root: string;

  constructor(root: string) {
    fs.mkdirSync(root, { recursive: true });
    this.root = fs.realpathSync(root);
  }

  resolve(rel: string): string {
    if (typeof rel !== 'string' || rel.trim() === '') throw new OutsideWorkspaceError('Leerer Pfad');
    const cleaned = rel.replace(/\\/g, '/').replace(/^\.\//, '');
    const abs = path.resolve(this.root, cleaned);
    this.assertInside(abs);
    let probe = abs;
    while (!fs.existsSync(probe)) {
      if (istLink(probe)) throw new OutsideWorkspaceError(`Verweis ohne gültiges Ziel: ${rel}`);
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    this.assertInside(fs.realpathSync(probe));
    return abs;
  }

  assertInside(abs: string): void {
    const rel = path.relative(this.root, abs);
    if (rel === '') return;
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new OutsideWorkspaceError(`Zugriff außerhalb des Projektordners verweigert: ${abs}`);
    }
  }

  relative(abs: string): string {
    return path.relative(this.root, abs).replace(/\\/g, '/');
  }
}
