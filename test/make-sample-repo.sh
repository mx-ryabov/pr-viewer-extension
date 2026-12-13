#!/usr/bin/env bash
# Creates a sample git repo for manual and fixture testing.
# Usage: bash test/make-sample-repo.sh <target-dir>
set -euo pipefail
R="$1"
rm -rf "$R"
mkdir -p "$R"
cd "$R"
git init -q -b main
git config user.email tester@example.com
git config user.name Tester
git config core.autocrlf false

mkdir -p src/utils "docs/user guide"
cat > README.md <<'EOF'
---
title: Sample
---
# Sample Project

This project shows how the **reader** works with Markdown diffs.

## Install

1. Clone the repo
2. Run `npm install`
3. Start the app

## Usage

Run the tool with default options. It prints a report.

```js
const r = run({ verbose: false });
console.log(r);
```

| Option | Default |
|--------|---------|
| verbose | false |

## License

MIT
EOF
cat > src/index.ts <<'EOF'
import { add } from './utils/math';

export function main(args: string[]): number {
  const total = args.map(Number).reduce((a, b) => add(a, b), 0);
  console.log('total', total);
  return total;
}
EOF
cat > src/utils/math.ts <<'EOF'
export function add(a: number, b: number) {
  return a + b;
}

export function sub(a: number, b: number) {
  return a - b;
}
EOF
echo "old notes" > notes.txt
echo "to be removed" > obsolete.md
# Long enough for hidden context between and after hunks (expand buttons).
seq -f 'line%g' 1 40 > "docs/user guide/intro.txt"
# A long unchanged tail with one far change (commit 2), for Markdown context gaps.
for i in $(seq 1 15); do printf '\nNote %s.\n' "$i" >> README.md; done
git add -A && git commit -qm "Initial commit"

git checkout -qb feature/reader

# commit 1: code change + rename
cat > src/utils/math.ts <<'EOF'
export function add(a: number, b: number): number {
  return a + b;
}

export function multiply(a: number, b: number): number {
  return a * b;
}
EOF
git mv notes.txt NOTES.txt
git commit -qam "Rename notes, add multiply"

# commit 2: markdown edits
cat > README.md <<'EOF'
---
title: Sample
---
# Sample Project

This project shows how the **code reader** renders Markdown diffs nicely.

## Install

1. Clone the repo
2. Run `npm ci`
3. Copy `.env.example` to `.env`
4. Start the app

## Usage

Run the tool with default options. It prints a report.

```js
const r = run({ verbose: true });
console.log(r);
```

| Option | Default |
|--------|---------|
| verbose | false |
| color | true |

## Contributing

Open a PR. Keep commits small.

## License

MIT
EOF
for i in $(seq 1 15); do
  if [ "$i" = 12 ]; then printf '\nNote twelve.\n' >> README.md; else printf '\nNote %s.\n' "$i" >> README.md; fi
done
git commit -qam "Update README"

# commit 3: delete, binary, path with a space, new markdown file
git rm -q obsolete.md
printf '\x89PNG\r\n\x1a\n\x00\x00\x00binary' > logo.png
seq -f 'line%g' 1 40 | sed -e 's/^line2$/line2 changed/' -e 's/^line25$/line25 changed/' > "docs/user guide/intro.txt"
cat > docs/CHANGELOG.md <<'EOF'
# Changelog

## 0.2.0
- Added `multiply`
- Renamed notes
EOF
cat > src/shapes.ts <<'EOF2'
export interface Shape {
  area(): number;
}

export class Circle implements Shape {
  constructor(private r: number) {}
  area(): number {
    return Math.PI * this.r * this.r;
  }
}

export function totalArea(shapes: Shape[]): number {
  return shapes.reduce((sum, s) => sum + s.area(), 0);
}
EOF2
git add -A && git commit -qm "Docs, logo, cleanup"

# commit 4: many small files, to exercise lazy rendering and scrolling
mkdir -p src/generated
for i in $(seq -w 1 40); do
  printf 'export const value%s = %s;\nexport function f%s(x: number) {\n  return x + %s;\n}\n' "$i" "$i" "$i" "$i" > "src/generated/mod$i.ts"
done
git add -A && git commit -qm "Add generated modules"

# main moves on after the branch split. PR view must NOT show this.
git checkout -q main
echo "main-only change" > main-only.txt
git add -A && git commit -qm "Main only"
git checkout -q feature/reader
git log --oneline --all --graph
