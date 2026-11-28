import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { DiffDatei, Konflikt } from './shared';

const ASSISTENT = ['-c', 'user.name=CodePartner', '-c', 'user.email=codepartner@localhost'];
const BASIS = ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', '-c', 'core.quotepath=false'];

export function git(cwd: string, args: string[], assistent = false): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...BASIS, ...(assistent ? ASSISTENT : []), ...args], { cwd, maxBuffer: 50 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(`git ${args[0]}: ${(stderr || err.message).trim()}`));
      else resolve(stdout);
    });
  });
}

let identitaet: Promise<boolean> | null = null;
/** Eigene Commits laufen unter dem Namen des Nutzers; fehlt der, springt CodePartner ein. */
async function nutzerCommit(cwd: string, args: string[]): Promise<string> {
  identitaet ??= git(cwd, ['config', 'user.email']).then((s) => Boolean(s.trim())).catch(() => false);
  return git(cwd, args, !(await identitaet));
}

export async function gitVorhanden(): Promise<boolean> {
  return new Promise((resolve) => execFile('git', ['--version'], { windowsHide: true }, (err) => resolve(!err)));
}

export function istRepo(dir: string): boolean {
  return fs.existsSync(path.join(dir, '.git'));
}

export async function repoAnlegen(dir: string): Promise<void> {
  if (istRepo(dir)) return;
  await git(dir, ['init', '-q', '-b', 'main']);
  const gi = path.join(dir, '.gitignore');
  if (!fs.existsSync(gi)) fs.writeFileSync(gi, ['__pycache__/', '*.pyc', '.venv/', 'target/', 'build/', '.gradle/', '*.class', '.idea/', ''].join('\n'));
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '--allow-empty', '-m', 'Ausgangsstand (CodePartner)'], true);
}

export async function head(dir: string): Promise<string> {
  return (await git(dir, ['rev-parse', 'HEAD'])).trim();
}

export async function aktuellerBranch(dir: string): Promise<string> {
  return (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
}

export async function hatAenderungen(dir: string): Promise<boolean> {
  return Boolean((await git(dir, ['status', '--porcelain'])).trim());
}

/** Speichert alles als Version. Gibt den Hash zurück oder null, wenn nichts geändert wurde. */
export async function allesSichern(dir: string, nachricht: string, assistent: boolean): Promise<string | null> {
  await git(dir, ['add', '-A']);
  if (!(await hatAenderungen(dir))) return null;
  if (assistent) await git(dir, ['commit', '-q', '-m', nachricht], true);
  else await nutzerCommit(dir, ['commit', '-q', '-m', nachricht]);
  return head(dir);
}

export async function worktreeAnlegen(root: string, ordner: string, branch: string, basis: string): Promise<void> {
  fs.mkdirSync(path.dirname(ordner), { recursive: true });
  if (fs.existsSync(ordner)) return;
  await git(root, ['worktree', 'add', '-q', '-b', branch, ordner, basis]);
}

export async function worktreeEntfernen(root: string, ordner: string, branch?: string): Promise<void> {
  await git(root, ['worktree', 'remove', '--force', ordner]).catch(() => fs.rmSync(ordner, { recursive: true, force: true }));
  await git(root, ['worktree', 'prune']).catch(() => undefined);
  if (branch) await git(root, ['branch', '-D', branch]).catch(() => undefined);
}

async function inhalt(root: string, ref: string, datei: string): Promise<string> {
  return git(root, ['show', `${ref}:${datei}`]).catch(() => '');
}

/** Änderungen eines Branches gegenüber seiner Basis als Vorher/Nachher pro Datei. */
export async function diffDateien(root: string, basis: string, ziel: string): Promise<DiffDatei[]> {
  const out = await git(root, ['diff', '--name-status', '--no-renames', basis, ziel]);
  const res: DiffDatei[] = [];
  for (const line of out.split('\n').filter(Boolean)) {
    const [s, datei] = line.split('\t');
    const status = s.startsWith('A') ? 'neu' : s.startsWith('D') ? 'geloescht' : 'geaendert';
    res.push({ datei, status, alt: status === 'neu' ? '' : await inhalt(root, basis, datei), neu: status === 'geloescht' ? '' : await inhalt(root, ziel, datei) });
  }
  return res;
}

export async function diffText(root: string, basis: string, ziel: string): Promise<string> {
  return git(root, ['diff', basis, ziel]);
}

export interface MergeErgebnis {
  ok: boolean;
  commit?: string;
  konflikte?: Konflikt[];
}

/** Übernimmt einen Branch. Bei Konflikten bleibt der Merge offen, beide Versionen werden zurückgegeben. */
export async function mergen(root: string, branch: string, nachricht: string): Promise<MergeErgebnis> {
  const neu = Number((await git(root, ['rev-list', '--count', `HEAD..${branch}`])).trim());
  if (!neu) throw new Error('Die Aufgabe enthält keine neuen Änderungen – nichts zu übernehmen.');
  try {
    await git(root, ['merge', '--no-ff', '-m', nachricht, branch], true);
    return { ok: true, commit: await head(root) };
  } catch (e) {
    const konflikte = await offeneKonflikte(root);
    if (!konflikte.length) throw e;
    return { ok: false, konflikte };
  }
}

/** Dateien eines offenen Merges, die noch Konflikte haben – mit beiden Versionen. */
export async function offeneKonflikte(root: string): Promise<Konflikt[]> {
  const offen = (await git(root, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean);
  const konflikte: Konflikt[] = [];
  for (const datei of offen) konflikte.push({ datei, meine: await inhalt(root, ':2', datei), assistent: await inhalt(root, ':3', datei) });
  return konflikte;
}

export async function konfliktLoesen(root: string, loesungen: { datei: string; inhalt: string | null }[], nachricht: string): Promise<string> {
  for (const l of loesungen) {
    const abs = path.join(root, l.datei);
    if (l.inhalt === null) {
      await git(root, ['rm', '-q', '--', l.datei]).catch(() => fs.rmSync(abs, { force: true }));
    } else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, l.inhalt);
      await git(root, ['add', '--', l.datei]);
    }
  }
  await git(root, ['commit', '-q', '--no-edit', '-m', nachricht], true);
  return head(root);
}

export async function mergeAbbrechen(root: string): Promise<void> {
  await git(root, ['merge', '--abort']).catch(() => undefined);
}

/** Läuft gerade ein Merge genau dieses Branches? */
export async function mergeVon(root: string, branch: string): Promise<boolean> {
  const gitDir = (await git(root, ['rev-parse', '--git-dir'])).trim();
  const datei = path.resolve(root, gitDir, 'MERGE_HEAD');
  if (!fs.existsSync(datei)) return false;
  return fs.readFileSync(datei, 'utf8').trim() === (await git(root, ['rev-parse', branch])).trim();
}

/** Offener Merge eines älteren Stands dieses Branches (z. B. vor einer Nachbesserung)? */
export async function mergeVonAelteremStand(root: string, branch: string): Promise<boolean> {
  const gitDir = (await git(root, ['rev-parse', '--git-dir'])).trim();
  const datei = path.resolve(root, gitDir, 'MERGE_HEAD');
  if (!fs.existsSync(datei)) return false;
  const mergeHead = fs.readFileSync(datei, 'utf8').trim();
  return git(root, ['merge-base', '--is-ancestor', mergeHead, branch]).then(
    () => true,
    () => false,
  );
}

export async function mergeLaeuft(root: string): Promise<boolean> {
  const gitDir = (await git(root, ['rev-parse', '--git-dir'])).trim();
  return fs.existsSync(path.resolve(root, gitDir, 'MERGE_HEAD'));
}

/** Übernahme rückgängig machen – als neue Version, damit nichts verloren geht. */
export async function mergeZuruecknehmen(root: string, mergeCommit: string): Promise<string> {
  try {
    await git(root, ['revert', '--no-edit', '-m', '1', mergeCommit], true);
  } catch {
    await git(root, ['revert', '--abort']).catch(() => undefined);
    throw new Error('Zurücknehmen kollidiert mit späteren Änderungen an denselben Stellen. Nichts wurde verändert – bitte die betroffenen Stellen von Hand anpassen.');
  }
  return head(root);
}

export async function verlauf(dir: string, n = 15): Promise<{ hash: string; datum: number; text: string; autor: string }[]> {
  const out = await git(dir, ['log', `-n${n}`, '--format=%h%x1f%ct%x1f%an%x1f%s']).catch(() => '');
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [hash, ct, autor, text] = l.split('\x1f');
      return { hash, datum: Number(ct) * 1000, autor, text };
    });
}

export async function dateiAmStand(root: string, ref: string, datei: string): Promise<string> {
  return inhalt(root, ref, datei);
}
