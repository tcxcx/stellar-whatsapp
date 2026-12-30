import { runInNewContext } from 'node:vm';

type Packet = {
  method?: string;
  params?: { uri?: string; url?: string };
  id?: string;
  result?: object;
};

class ElementStub extends EventTarget {
  dataset: Record<string, string> = {};
  hidden = false;
  disabled = false;
  textContent = '';
  innerHTML = '';
  parentElement?: ElementStub;
  click() {
    const click = new Event('click', { bubbles: true });
    Object.defineProperty(click, 'target', { value: this });
    return (this.parentElement ?? this).dispatchEvent(click);
  }
  querySelector() {
    return null;
  }
  setAttribute() {}
  removeAttribute() {}
  replaceChildren() {
    this.innerHTML = '';
  }
  append() {}
  remove() {}
}

export function mcpAppHost(html: string, capabilities: object, hostContext: object = {}) {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)![1]!;
  const sent: Packet[] = [];
  const parent = {
    postMessage(packet: Packet) {
      sent.push(packet);
    },
  };
  const window = Object.assign(new EventTarget(), { parent });
  const nodes = new Map<string, ElementStub>();
  const element = (selector: string) => {
    if (!nodes.has(selector)) nodes.set(selector, new ElementStub());
    return nodes.get(selector)!;
  };
  const review = element('#pasillo-review');
  review.parentElement = new ElementStub();
  const document = Object.assign(new EventTarget(), {
    querySelector: element,
    documentElement: { lang: 'en' },
    body: {},
    visibilityState: 'visible',
    createElement: () => new ElementStub(),
  });
  let timerId = 0;
  const timers = new Map<number, () => void>();
  const expire = () => {
    for (const callback of timers.values()) callback();
    timers.clear();
  };
  runInNewContext(
    script,
    {
      AbortController,
      setTimeout: (callback: () => void) => {
        timers.set(++timerId, callback);
        return timerId;
      },
      clearTimeout: (id: number) => {
        timers.delete(id);
      },
      window,
      document,
      crypto,
      URLSearchParams,
      URL,
      HTMLButtonElement: ElementStub,
      Element: ElementStub,
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
    },
    { timeout: 1000 }
  );
  const receive = (packet: object) =>
    window.dispatchEvent(
      Object.assign(new Event('message'), {
        source: parent,
        origin: 'https://host.example',
        data: { jsonrpc: '2.0', ...packet },
      })
    );
  const notify = (method: string, params: object) => receive({ method, params });
  const calls = (method: string) => sent.filter((p) => p.method === method);
  const output = (tool: string, args: object, value: object, actions: unknown[] = []) => {
    notify('ui/notifications/tool-input', { arguments: { tool, argsJson: JSON.stringify(args) } });
    notify('ui/notifications/tool-result', {
      structuredContent: value,
      _meta: { 'pasillo.app/actions': actions },
    });
  };
  const result = (call: Packet, data: object) =>
    receive({
      id: call.id,
      result: {
        contents: [
          { uri: call.params!.uri, mimeType: 'application/json', text: JSON.stringify(data) },
        ],
      },
    });
  receive({
    id: sent[0]!.id,
    result: { protocolVersion: '2026-01-26', hostCapabilities: capabilities, hostContext },
  });
  return {
    sent,
    timers,
    expire,
    window,
    document,
    receive,
    notify,
    calls,
    output,
    result,
    element,
    review,
  };
}
