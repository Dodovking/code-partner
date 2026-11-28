import { spawn, type ChildProcess } from 'node:child_process';

export interface RunResult {
  code: number | null;
  output: string;
  timedOut: boolean;
  aborted: boolean;
}

export interface RunOptions {
  cwd: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: Record<string, string>;
  onOutput?: (chunk: string) => void;
  maxOutput?: number;
  /** Gibt den gestarteten Prozess heraus, z. B. um Eingaben weiterzuleiten. */
  onSpawn?: (child: ChildProcess) => void;
}

const isWin = process.platform === 'win32';

export function killTree(pid: number): void {
  try {
    if (isWin) spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    else process.kill(-pid, 'SIGKILL');
  } catch {
    /* Prozess schon beendet */
  }
}

/** Führt einen Shell-Befehl aus und sammelt die Ausgabe (gekürzt, falls sehr lang). */
export function runCommand(command: string, opts: RunOptions): Promise<RunResult> {
  const maxOutput = opts.maxOutput ?? 60_000;
  return new Promise((resolve) => {
    const child = isWin
      ? spawn('cmd.exe', ['/d', '/s', '/c', command], { cwd: opts.cwd, env: { ...process.env, ...opts.env }, windowsHide: true, windowsVerbatimArguments: true })
      : spawn('/bin/bash', ['-lc', command], { cwd: opts.cwd, env: { ...process.env, ...opts.env }, detached: true });
    opts.onSpawn?.(child);
    child.stdin?.on('error', () => undefined);
    let output = '';
    let timedOut = false;
    let aborted = false;
    const append = (b: Buffer) => {
      const s = b.toString('utf8');
      opts.onOutput?.(s);
      output += s;
      if (output.length > maxOutput * 2) output = output.slice(0, maxOutput / 2) + '\n…[gekürzt]…\n' + output.slice(-maxOutput);
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) killTree(child.pid);
    }, opts.timeoutMs ?? 600_000);
    const onAbort = () => {
      aborted = true;
      if (child.pid) killTree(child.pid);
    };
    opts.signal?.addEventListener('abort', onAbort);
    const finish = (code: number | null) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      if (output.length > maxOutput) output = output.slice(0, maxOutput / 3) + '\n…[gekürzt]…\n' + output.slice(-(maxOutput * 2) / 3);
      resolve({ code, output, timedOut, aborted });
    };
    child.on('error', (e) => {
      output += `\n${e.message}`;
      finish(-1);
    });
    child.on('close', finish);
  });
}

/** Startet ein Programm losgelöst (für den „Starten“-Knopf). */
export function launchDetached(command: string, cwd: string): number | undefined {
  const child = isWin
    ? spawn('cmd.exe', ['/d', '/s', '/c', command], { cwd, detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: true })
    : spawn('/bin/bash', ['-lc', command], { cwd, detached: true, stdio: 'ignore' });
  child.unref();
  return child.pid;
}
