import type { ChangedFile } from '../shared/protocol';

export interface FolderNode {
  kind: 'folder';
  name: string;
  /** Full folder path, used as a stable key. */
  path: string;
  children: TreeNode[];
}

export interface FileNode {
  kind: 'file';
  name: string;
  file: ChangedFile;
}

export type TreeNode = FolderNode | FileNode;

/** Build a folder tree from changed files. Folders with a single child folder are merged ("src/a/b"). */
export function buildTree(files: ChangedFile[]): TreeNode[] {
  const root: FolderNode = { kind: 'folder', name: '', path: '', children: [] };
  for (const file of files) {
    const parts = file.path.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const folderPath = parts.slice(0, i + 1).join('/');
      let next = node.children.find((c): c is FolderNode => c.kind === 'folder' && c.path === folderPath);
      if (!next) {
        next = { kind: 'folder', name: parts[i], path: folderPath, children: [] };
        node.children.push(next);
      }
      node = next;
    }
    node.children.push({ kind: 'file', name: parts[parts.length - 1], file });
  }
  const compress = (n: FolderNode): FolderNode => {
    n.children = n.children.map((c) => (c.kind === 'folder' ? compress(c) : c));
    while (n.path !== '' && n.children.length === 1 && n.children[0].kind === 'folder') {
      const only = n.children[0];
      n = { kind: 'folder', name: `${n.name}/${only.name}`, path: only.path, children: only.children };
    }
    return n;
  };
  const sort = (nodes: TreeNode[]): TreeNode[] =>
    nodes
      .map((n) => (n.kind === 'folder' ? { ...n, children: sort(n.children) } : n))
      .sort((a, b) => (a.kind !== b.kind ? (a.kind === 'folder' ? -1 : 1) : a.name.localeCompare(b.name)));
  return sort(compress(root).children);
}

/** Files in the same order as the tree shows them (depth first). */
export function flattenTree(nodes: TreeNode[]): ChangedFile[] {
  const out: ChangedFile[] = [];
  const walk = (ns: TreeNode[]) => {
    for (const n of ns) {
      if (n.kind === 'file') out.push(n.file);
      else walk(n.children);
    }
  };
  walk(nodes);
  return out;
}
