import type { HostMessage, WebviewMessage } from '../shared/protocol';

export interface Host {
  postMessage(m: WebviewMessage): void;
  getState(): unknown;
  setState(s: unknown): void;
}

declare function acquireVsCodeApi(): Host;

/** Fixture used by the browser harness (test/harness) when running outside VS Code. */
interface MockFixture {
  init: Extract<HostMessage, { type: 'init' }>;
  /** Keyed by commit sha, "" for all changes. */
  comparisons: Record<string, Extract<HostMessage, { type: 'comparison' }>>;
  /** Keyed by `${rev}:${path}`. */
  contents: Record<string, string>;
}

export function createHost(): Host {
  if (typeof acquireVsCodeApi === 'function') return acquireVsCodeApi();
  return createMockHost((window as unknown as { __MOCK__: MockFixture }).__MOCK__);
}

function createMockHost(fixture: MockFixture): Host {
  let state: unknown;
  try {
    state = JSON.parse(localStorage.getItem('code-reader-state') ?? 'null') ?? undefined;
  } catch {
    state = undefined;
  }
  // Harness only: ?mode=split forces the side-by-side view (used for headless screenshots).
  if (new URLSearchParams(location.search).get('mode') === 'split') {
    state = { ...(state as object | undefined), viewMode: 'side-by-side' };
  }
  const reply = (m: HostMessage) => setTimeout(() => window.postMessage(m, '*'), 10);
  return {
    getState: () => state,
    setState: (s) => {
      state = s;
      localStorage.setItem('code-reader-state', JSON.stringify(s));
    },
    postMessage: (m) => {
      console.log('[mock host] <-', m);
      ((window as unknown as { __posted?: WebviewMessage[] }).__posted ??= []).push(m);
      switch (m.type) {
        case 'ready':
        case 'refresh':
          reply(fixture.init);
          reply(fixture.comparisons[fixture.init.selection.commit] ?? fixture.comparisons['']);
          break;
        case 'select': {
          const c = fixture.comparisons[m.selection.commit];
          if (c) reply(c);
          else reply({ type: 'error', text: `Mock has no data for ${JSON.stringify(m.selection)}` });
          break;
        }
        case 'clearComments':
          reply({ type: 'comments', comments: [] });
          break;
        case 'fileContents':
          reply({
            type: 'fileContents',
            requestId: m.requestId,
            oldText: fixture.contents[`${m.fromRev}:${m.oldPath ?? m.path}`] ?? '',
            newText: fixture.contents[`${m.toRev}:${m.path}`] ?? '',
          });
          break;
      }
    },
  };
}
