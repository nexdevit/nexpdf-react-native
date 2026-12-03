// A small XMLHttpRequest over node:http for the tests: what React Native's XMLHttpRequest does
// for the sync client (readyState 2/3/4 with a growing responseText, responseType 'arraybuffer',
// abort, onerror). Not a complete implementation.
import http from 'node:http';

export class NodeXMLHttpRequest {
  constructor() {
    this.readyState = 0;
    this.status = 0;
    this.responseText = '';
    this.response = null;
    this.responseType = '';
    this.onreadystatechange = this.onprogress = this.onerror = null;
    this._headers = {};
    this._res = null;
    this._req = null;
    this._aborted = false;
  }

  open(method, url) {
    this._method = method;
    this._url = url;
    this._set(1);
  }

  setRequestHeader(name, value) { this._headers[name] = value; }

  getResponseHeader(name) {
    const v = this._res?.headers[name.toLowerCase()];
    return v == null ? null : String(v);
  }

  send(body) {
    const chunks = [];
    const decoder = new TextDecoder();
    const req = http.request(this._url, { method: this._method, headers: this._headers }, (res) => {
      this._res = res;
      this.status = res.statusCode;
      this._set(2);
      res.on('data', (d) => {
        if (this._aborted) return;
        chunks.push(d);
        if (this.responseType === '' || this.responseType === 'text') this.responseText += decoder.decode(d, { stream: true });
        this._set(3);
        this.onprogress?.({});
      });
      res.on('end', () => {
        if (this._aborted) return;
        const all = Buffer.concat(chunks);
        this.response = this.responseType === 'arraybuffer' ? all.buffer.slice(all.byteOffset, all.byteOffset + all.length) : this.responseText;
        this._set(4);
      });
      res.on('error', () => this._fail());
    });
    this._req = req;
    req.on('error', () => this._fail());
    req.end(body ?? undefined);
  }

  abort() {
    if (this._aborted) return;
    this._aborted = true;
    this._req?.destroy();
    if (this.readyState > 0 && this.readyState < 4) {
      this.status = 0;
      this._set(4);
    }
  }

  _fail() {
    if (this._aborted || this.readyState === 4) return;
    this.status = 0;
    this._set(4);
    this.onerror?.({});
  }

  _set(state) {
    this.readyState = state;
    this.onreadystatechange?.({});
  }
}
