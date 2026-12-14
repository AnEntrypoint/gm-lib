export class EventEmitter {
  #handlers = new Map();

  on(name, handler) {
    const list = this.#handlers.get(name) ?? [];
    list.push({ handler, once: false });
    this.#handlers.set(name, list);
    this.onListener?.(name);
    return this;
  }

  addListener(name, handler) {
    return this.on(name, handler);
  }

  once(name, handler) {
    const list = this.#handlers.get(name) ?? [];
    list.push({ handler, once: true });
    this.#handlers.set(name, list);
    this.onListener?.(name);
    return this;
  }

  off(name, handler) {
    const list = this.#handlers.get(name);
    if (!list) return this;
    const at = list.findIndex((entry) => entry.handler === handler);
    if (at >= 0) list.splice(at, 1);
    if (list.length === 0) this.#handlers.delete(name);
    this.offListener?.(name);
    return this;
  }

  removeListener(name, handler) {
    return this.off(name, handler);
  }

  removeAllListeners(name) {
    if (name === undefined) this.#handlers.clear();
    else this.#handlers.delete(name);
    return this;
  }

  listenerCount(name) {
    return this.#handlers.get(name)?.length ?? 0;
  }

  emit(name, ...args) {
    const list = this.#handlers.get(name);
    if (!list || list.length === 0) {
      if (name === 'error') throw args[0];
      return false;
    }
    for (const entry of [...list]) {
      if (entry.once) this.off(name, entry.handler);
      entry.handler.apply(this, args);
    }
    return true;
  }
}

export default EventEmitter;
