type Attrs = Record<string, string | number | boolean | undefined | null | EventListener>;
type Child = Node | string | null | undefined | false;

/** Tiny hyperscript helper. Keys starting with "on" become event listeners. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (k === 'class') {
      el.className = String(v);
    } else if (v === true) {
      el.setAttribute(k, '');
    } else {
      el.setAttribute(k, String(v));
    }
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

/** Codicon-free inline SVG icons (the webview cannot load the codicon font without extra setup). */
export const icons = {
  chevron: '<svg viewBox="0 0 16 16" width="16" height="16"><path fill="currentColor" d="M6 4l4 4-4 4" stroke="currentColor" stroke-width="1.2" fill-opacity="0"/></svg>',
  folder: '<svg viewBox="0 0 16 16" width="14" height="14"><path fill="currentColor" d="M1.5 3h4.3l1.5 1.5h7.2v8.5h-13z" opacity=".75"/></svg>',
  file: '<svg viewBox="0 0 16 16" width="14" height="14"><path fill="currentColor" d="M3 1.5h6.5L13 5v9.5H3z M9 1.5V5.5h4" opacity=".75"/></svg>',
  openFile: '<svg viewBox="0 0 16 16" width="14" height="14"><path fill="none" stroke="currentColor" stroke-width="1.2" d="M9 2h5v5M14 2L7.5 8.5M12 9.5V14H2V4h4.5"/></svg>',
  diff: '<svg viewBox="0 0 16 16" width="14" height="14"><path fill="none" stroke="currentColor" stroke-width="1.2" d="M2 2.5h5v11H2zM9 2.5h5v11H9zM3.5 8h2M10.5 8h2M11.5 7v2"/></svg>',
};

export function svg(markup: string): HTMLElement {
  const span = document.createElement('span');
  span.className = 'icon';
  span.innerHTML = markup;
  return span;
}
