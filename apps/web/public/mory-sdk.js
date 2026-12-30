/**
 * Mory SDK — v0.1
 *
 * Drop into any space.html:
 *   <script src="/mory-sdk.js"></script>
 *   <script>
 *     const memories = await mory.list({ kind: 'note', limit: 20 });
 *     await mory.remember('Today I learned about X');
 *   </script>
 */

(function (global) {
  "use strict";

  let _port = null;
  let _ready = false;
  const _pending = new Map();

  function _genId() {
    return "req_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
  }

  function _send(action, payload) {
    return new Promise(function (resolve, reject) {
      if (!_port) {
        reject(new Error("mory SDK: not connected. Wait for mory.ready()"));
        return;
      }
      var id = _genId();
      _pending.set(id, { resolve: resolve, reject: reject });
      _port.postMessage({ id: id, action: action, payload: payload || {} });
    });
  }

  function _handleMessage(event) {
    var data = event.data;
    if (!data || !data.id) return;
    var pending = _pending.get(data.id);
    if (!pending) return;
    _pending.delete(data.id);
    if (data.error) {
      pending.reject(new Error(data.error));
    } else {
      pending.resolve(data.payload);
    }
  }

  // Initialize: mory shell sends us a MessagePort via postMessage
  function _init() {
    window.addEventListener("message", function (event) {
      // Handshake from mory shell
      if (event.source === window.parent && event.data && event.data.type === "mory:init" && event.ports && event.ports[0]) {
        _port = event.ports[0];
        _port.onmessage = _handleMessage;
        _ready = true;

        // Dispatch a custom event so user code can react
        window.dispatchEvent(new CustomEvent("moryready"));
        return;
      }
    });
  }

  var mory = {
    /**
     * Returns a promise that resolves when the bridge is connected.
     *
     * Usage:
     *   await mory.ready();
     *   const list = await mory.list();
     */
    ready: function () {
      if (_ready) return Promise.resolve();
      return new Promise(function (resolve) {
        window.addEventListener("moryready", function () {
          resolve();
        }, { once: true });
      });
    },

    /**
     * List memories.
     *
     * @param {object} options
     * @param {number} [options.limit=50]
     * @param {number} [options.offset=0]
     * @param {string} [options.q] keyword filter
     * @param {string} [options.kind] note|chat|bill|task|bookmark|file|decision|log
     * @param {string} [options.sortBy] newest|score
     * @returns {Promise<{memories: Array, total: number}>}
     */
    list: function (options) {
      return _send("list", options || {});
    },

    /**
     * Search memories by text.
     *
     * @param {string} query
     * @param {object} [options]
     * @param {number} [options.limit=10]
     * @returns {Promise<{memories: Array}>}
     */
    search: function (query, options) {
      return _send("search", Object.assign({ query: query }, options || {}));
    },

    /**
     * Get a single memory by ID.
     *
     * @param {string} id
     * @returns {Promise<object>}
     */
    get: function (id) {
      return _send("get", { id: id });
    },

    /**
     * Save a new memory.
     *
     * @param {string} text — the memory content
     * @param {object} [options]
     * @param {string} [options.source] manual|clipboard|browser|file|chat
     * @param {string} [options.kind] note|task|bookmark|...
     * @param {object} [options.metadata] arbitrary key/value
     * @returns {Promise<object>}
     */
    remember: function (text, options) {
      return _send("remember", Object.assign({ text: text }, options || {}));
    },

    /**
     * Update an existing memory.
     *
     * @param {string} id
     * @param {object} data — fields to update (title, text, tags, metadata, ...)
     * @returns {Promise<object>}
     */
    update: function (id, data) {
      return _send("update", Object.assign({ id: id }, data || {}));
    },

    /**
     * Delete a memory.
     *
     * @param {string} id
     * @returns {Promise<{success: boolean}>}
     */
    forget: function (id) {
      return _send("forget", { id: id });
    },

    /**
     * Get aggregate stats.
     *
     * @param {object} [options]
     * @param {string} [options.q] keyword filter
     * @returns {Promise<{stats: object}>}
     */
    stats: function (options) {
      return _send("stats", options || {});
    },

    setDirty: function(value) { return _send("dirty", { value: Boolean(value) }); },

    /** Pull the user's space.html from the configured repository. */
    pullSpace: function () {
      return _send("pullSpace", {});
    },


  };

  // Expose globally
  global.mory = mory;

  // Start listening for the init handshake
  _init();

})(typeof window !== "undefined" ? window : this);
