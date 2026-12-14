import { EventEmitter } from './events.js';

class Interface extends EventEmitter {
  #pending = '';
  #closed = false;

  constructor(input) {
    super();
    const decoder = new TextDecoder();
    input.on('data', (chunk) => {
      this.#pending += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
      let at;
      while ((at = this.#pending.indexOf('\n')) >= 0) {
        const line = this.#pending.slice(0, at).replace(/\r$/, '');
        this.#pending = this.#pending.slice(at + 1);
        this.emit('line', line);
      }
    });
    input.on('end', () => {
      if (this.#pending !== '') this.emit('line', this.#pending.replace(/\r$/, ''));
      this.#pending = '';
      this.close();
    });
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.emit('close');
  }
}

export const createInterface = (options) => new Interface(options.input ?? options);

export default { createInterface };
