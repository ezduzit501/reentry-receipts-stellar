// A tiny stand-in for the browser DOM, just enough to boot web/app.js in
// Node and read back what it rendered. Test helper only.
export class El {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attrs = {};
    this.listeners = {};
    this.className = "";
    this._text = "";
    this.hidden = false;
    this.value = "";
    this.classList = { add() {}, remove() {} };
  }
  append(...nodes) {
    for (let n of nodes) {
      if (typeof n === "string") n = new Text(n);
      n.parent = this;
      this.children.push(n);
    }
  }
  setAttribute(k, v) {
    this.attrs[k] = v;
  }
  addEventListener(e, f) {
    (this.listeners[e] ||= []).push(f);
  }
  get firstChild() {
    return this.children[0];
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this);
  }
  set textContent(t) {
    this.children = [];
    this._text = String(t);
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join("");
  }
}

class Text extends El {
  constructor(t) {
    super("#text");
    this._text = String(t);
  }
}

/** Installs the globals app.js uses. `deployment` is what ./deployment.json returns, or null. */
export function installDom(deployment = null) {
  const els = {};
  globalThis.Node = El;
  globalThis.window = globalThis;
  globalThis.document = {
    querySelector: (s) => (els[s] ||= new El(s)),
    createElement: (t) => new El(t),
    createTextNode: (t) => new Text(t),
    head: new El("head"),
  };
  globalThis.location = { hash: "" };
  globalThis.history = { replaceState() {} };
  globalThis.fetch = async () =>
    deployment ? { ok: true, json: async () => deployment } : { ok: false, json: async () => ({}) };
  return els;
}

export const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));

/** Feeds a file from web/demo-docs/ to the verifier, as a file input change. */
export async function dropDemoFile(els, readFileSync, name, id = "") {
  els["#att-id"].value = id;
  const file = {
    name,
    arrayBuffer: async () => readFileSync(new URL(`../../web/demo-docs/${name}`, import.meta.url)),
  };
  await els["#file"].listeners.change[0]({ target: { files: [file] } });
  await settle(30);
  const box = els["#result"];
  return { cls: box.className, text: box.textContent };
}
