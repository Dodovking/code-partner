import path from 'node:path';
import { Language, Node, Parser, Tree } from 'web-tree-sitter';
import type { Befund, Sprache } from '../shared';

/** In der gepackten App liegen die .wasm-Dateien neben dem Archiv (asarUnpack). */
export function entpackt(p: string): string {
  return p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

type TsSprache = 'java' | 'python' | 'lua';
let ready: Promise<void> | null = null;
const languages = new Map<TsSprache, Language>();

async function init(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      const coreWasm = entpackt(require.resolve('web-tree-sitter/tree-sitter.wasm'));
      await Parser.init({ locateFile: () => coreWasm } as unknown as Parameters<typeof Parser.init>[0]);
      for (const l of ['java', 'python', 'lua'] as TsSprache[]) {
        languages.set(l, await Language.load(entpackt(require.resolve(`tree-sitter-wasms/out/tree-sitter-${l}.wasm`))));
      }
    })();
  }
  return ready;
}

export async function parse(text: string, sprache: Sprache): Promise<Tree | null> {
  if (sprache !== 'java' && sprache !== 'python' && sprache !== 'lua') return null;
  await init();
  const parser = new Parser();
  parser.setLanguage(languages.get(sprache)!);
  const tree = parser.parse(text);
  parser.delete();
  return tree;
}

function walk(node: Node, fn: (n: Node) => boolean | void): void {
  if (fn(node) === false) return;
  for (const c of node.children) if (c) walk(c, fn);
}

/** Syntaxfehler aus dem Syntaxbaum. */
export async function syntaxFehler(text: string, sprache: Sprache): Promise<Befund[]> {
  const tree = await parse(text, sprache);
  if (!tree) return [];
  const out: Befund[] = [];
  if (tree.rootNode.hasError) {
    walk(tree.rootNode, (n) => {
      if (out.length >= 25) return false;
      if (n.isMissing) {
        out.push(befund(n, `Hier fehlt „${n.type}“.`));
        return false;
      }
      if (n.type === 'ERROR') {
        const snippet = n.text.split('\n')[0].trim().slice(0, 30);
        out.push(befund(n, snippet ? `Syntaxfehler: „${snippet}“ passt hier nicht.` : 'Syntaxfehler.'));
        return false;
      }
      return n.hasError;
    });
  }
  tree.delete();
  return out;
}

function befund(n: Node, nachricht: string): Befund {
  const s = n.startPosition;
  const e = n.endPosition;
  const einzeilig = e.row !== s.row ? { endZeile: s.row + 1, endSpalte: s.column + 2 } : { endZeile: e.row + 1, endSpalte: Math.max(e.column + 1, s.column + 2) };
  return { zeile: s.row + 1, spalte: s.column + 1, ...einzeilig, schwere: 'fehler', nachricht, quelle: 'syntax', wichtig: true };
}

export interface Symbol {
  name: string;
  art: 'funktion' | 'klasse';
  zeile: number;
}

/** Funktionen und Klassen einer Datei (für „gibt es schon in …“-Hinweise und den Projektüberblick). */
export async function symbole(text: string, sprache: Sprache): Promise<Symbol[]> {
  const tree = await parse(text, sprache);
  if (!tree) return [];
  const out: Symbol[] = [];
  walk(tree.rootNode, (n) => {
    const t = n.type;
    const isClass = t === 'class_definition' || t === 'class_declaration' || t === 'interface_declaration' || t === 'enum_declaration';
    const isFn = t === 'function_definition' || t === 'method_declaration' || t === 'function_definition_statement' || t === 'local_function_definition_statement';
    if (isClass || isFn) {
      const nameNode = n.childForFieldName('name');
      if (nameNode) {
        const raw = nameNode.text;
        const name = raw.split(/[.:]/).pop() ?? raw;
        out.push({ name, art: isClass ? 'klasse' : 'funktion', zeile: n.startPosition.row + 1 });
      }
    }
  });
  tree.delete();
  return out;
}

/** Lua: Zuweisungen an Namen, die nirgends als local deklariert sind. */
export async function luaGlobale(text: string): Promise<{ name: string; zeile: number; spalte: number }[]> {
  const tree = await parse(text, 'lua');
  if (!tree) return [];
  const lokal = new Set<string>();
  const zuweisungen: { name: string; zeile: number; spalte: number }[] = [];
  walk(tree.rootNode, (n) => {
    if (n.type === 'local_variable_declaration') {
      for (const v of n.descendantsOfType('variable')) {
        if (v && v.parent?.type === 'variable_list' && v.parent.parent?.id === n.id) {
          const name = v.childForFieldName('name');
          if (name && !v.childForFieldName('table')) lokal.add(name.text);
        }
      }
    }
    if (n.type === 'local_function_definition_statement') {
      const name = n.childForFieldName('name');
      if (name) lokal.add(name.text);
    }
    if (n.type === 'parameter_list' || n.type === 'parameters') {
      for (const c of n.namedChildren) if (c && c.type === 'identifier') lokal.add(c.text);
    }
    if (n.type === 'for_numeric_statement' || n.type === 'for_generic_statement') {
      for (const c of n.namedChildren) if (c && c.type === 'identifier') lokal.add(c.text);
      const vl = n.namedChildren.find((c) => c?.type === 'variable_list');
      if (vl) for (const v of vl.descendantsOfType('identifier')) if (v) lokal.add(v.text);
    }
    if (n.type === 'variable_assignment') {
      const list = n.namedChildren.find((c) => c?.type === 'variable_list');
      for (const v of list?.namedChildren ?? []) {
        if (v && v.type === 'variable' && !v.childForFieldName('table')) {
          const name = v.childForFieldName('name');
          if (name) zuweisungen.push({ name: name.text, zeile: name.startPosition.row + 1, spalte: name.startPosition.column + 1 });
        }
      }
    }
  });
  tree.delete();
  const gesehen = new Set<string>();
  return zuweisungen.filter((z) => !lokal.has(z.name) && !gesehen.has(z.name) && gesehen.add(z.name));
}
