/**
 * Web MIDI API Polyfill for Node.js
 *
 * Implements the Web MIDI API using node-midi (RtMidi) so that the 'webmidi' package
 * (used by @strudel/midi) works in Node.js.
 *
 * This polyfill must be initialized BEFORE importing @strudel/midi or the webmidi package.
 *
 * Every RtMidi Input or Output object is its own client of the system's MIDI service (on Linux,
 * an ALSA sequencer client, of which there are only 64 for all programs together). So:
 * - ports are listed by two shared scanner objects,
 * - an output only gets an RtMidi object when something is first sent to it,
 * - an input only gets one when something listens to it (Strudel's midin/midikeys, through
 *   hookWebMidiInputs below); webmidi "opens" every port it is given, which costs nothing here,
 * - a port is opened by name at that moment, so ports appearing or disappearing in the meantime
 *   can't make it open the wrong one,
 * - ports are rescanned every 2 s, and webmidi is told about changes, so a device or program that
 *   appears after the server started (a synth, a bridge app's virtual port) can be used.
 */

import { Input, Output } from 'midi';

const RESCAN_MS = 2000;

// The two shared scanners (created on first use)
let inScanner: any = null;
let outScanner: any = null;
function scanNames(kind: 'input' | 'output'): string[] {
  if (kind === 'input' && !inScanner) inScanner = new Input();
  if (kind === 'output' && !outScanner) outScanner = new Output();
  const s = kind === 'input' ? inScanner : outScanner;
  const names: string[] = [];
  const n = s.getPortCount();
  for (let i = 0; i < n; i++) names.push(s.getPortName(i));
  return names;
}

/** Current index of the port with this name, or -1. */
function indexOf(kind: 'input' | 'output', name: string): number {
  return scanNames(kind).indexOf(name);
}

/**
 * Polyfill for MIDIOutput (Web MIDI API)
 */
class NodeMIDIOutput {
  private output: any = null;
  readonly id: string;
  readonly name: string;
  readonly manufacturer: string = 'node-midi';
  readonly version: string = '1.0.0';
  readonly type: 'output' = 'output';
  state: 'connected' | 'disconnected' = 'connected';
  connection: 'open' | 'closed' | 'pending' = 'closed';
  onstatechange: ((event: any) => void) | null = null;

  constructor(name: string) {
    this.id = `output:${name}`;
    this.name = name;
  }

  /** Webmidi opens every output it lists: only marks it open; the RtMidi object comes on first send. */
  open(): Promise<NodeMIDIOutput> {
    this.connection = 'open';
    return Promise.resolve(this);
  }

  close(): Promise<NodeMIDIOutput> {
    this._release();
    this.connection = 'closed';
    return Promise.resolve(this);
  }

  private ensure(): boolean {
    if (this.output) return true;
    if (this.state !== 'connected') return false;
    const index = indexOf('output', this.name);
    if (index < 0) return false;
    const o = new Output();
    o.openPort(index);
    this.output = o;
    return true;
  }

  send(data: number[] | Uint8Array, timestamp?: number): void {
    if (!this.ensure()) return;
    // Convert Uint8Array to regular array if needed
    const arr = Array.isArray(data) ? data : Array.from(data);
    // Web MIDI semantics: timestamp is a performance.now()-based time to send at.
    // webmidi schedules note-offs (and Strudel's latency offset) this way, so
    // sending immediately makes every note-off follow its note-on at once.
    const delay = timestamp ? timestamp - performance.now() : 0;
    if (delay > 1) {
      setTimeout(() => {
        if (this.output) this.output.sendMessage(arr);
      }, delay);
    } else {
      this.output.sendMessage(arr);
    }
  }

  clear(): void {
    // No-op - node-midi doesn't have a clear method
  }

  _release(): void {
    if (this.output) {
      try {
        this.output.closePort();
      } catch {
        /* already gone */
      }
      this.output = null;
    }
  }

  /**
   * Internal cleanup - close port and release RtMidi resources
   */
  _dispose(): void {
    this._release();
    this.connection = 'closed';
  }
}

/**
 * Polyfill for MIDIInput (Web MIDI API)
 */
class NodeMIDIInput {
  private input: any = null;
  private _onmidimessage: ((event: any) => void) | null = null;
  /** Something really listens (see hookWebMidiInputs): only then is there an RtMidi object. */
  private wanted = false;
  readonly id: string;
  readonly name: string;
  readonly manufacturer: string = 'node-midi';
  readonly version: string = '1.0.0';
  readonly type: 'input' = 'input';
  state: 'connected' | 'disconnected' = 'connected';
  connection: 'open' | 'closed' | 'pending' = 'closed';
  onstatechange: ((event: any) => void) | null = null;

  constructor(name: string) {
    this.id = `input:${name}`;
    this.name = name;
  }

  get onmidimessage(): ((event: any) => void) | null {
    return this._onmidimessage;
  }

  set onmidimessage(handler: ((event: any) => void) | null) {
    this._onmidimessage = handler;
    if (handler) this.connection = 'open';
  }

  open(): Promise<NodeMIDIInput> {
    this.connection = 'open';
    if (this.wanted) this._activate();
    return Promise.resolve(this);
  }

  close(): Promise<NodeMIDIInput> {
    this._release();
    this.connection = 'closed';
    return Promise.resolve(this);
  }

  /** Opens the RtMidi input (by name, now). Called when a listener is added. */
  _activate(): void {
    this.wanted = true;
    if (this.input || this.state !== 'connected') return;
    const index = indexOf('input', this.name);
    if (index < 0) return;
    const i = new Input();
    i.on('message', (_deltaTime: number, message: number[]) => {
      if (this._onmidimessage) {
        this._onmidimessage({
          data: new Uint8Array(message),
          timeStamp: performance.now(),
          // Add dataBytes for @strudel/midi compatibility
          dataBytes: message.slice(1),
        });
      }
    });
    i.openPort(index);
    i.ignoreTypes(false, false, false);
    this.input = i;
  }

  _release(): void {
    if (this.input) {
      try {
        this.input.closePort();
        this.input.removeAllListeners('message');
      } catch {
        /* already gone */
      }
      this.input = null;
    }
  }

  /**
   * Internal cleanup - close port, remove listeners, and release RtMidi resources
   */
  _dispose(): void {
    this._onmidimessage = null;
    this.wanted = false;
    this._release();
    this.connection = 'closed';
  }
}

/**
 * Polyfill for MIDIAccess (Web MIDI API). One instance, shared by every requestMIDIAccess().
 */
class NodeMIDIAccess {
  readonly inputs: Map<string, NodeMIDIInput> = new Map();
  readonly outputs: Map<string, NodeMIDIOutput> = new Map();
  readonly sysexEnabled: boolean = false;
  onstatechange: ((event: any) => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.rescan(false);
    console.log(`[midi-polyfill] Found ${this.outputs.size} MIDI outputs, ${this.inputs.size} MIDI inputs`);
    if (this.outputs.size > 0) {
      console.log(`[midi-polyfill] Outputs: ${Array.from(this.outputs.values()).map((o) => o.name).join(', ')}`);
    }
    this.timer = setInterval(() => this.rescan(true), RESCAN_MS);
    (this.timer as any).unref?.();
  }

  /** Brings the port maps up to date; tells webmidi about each change. */
  rescan(notify: boolean): void {
    let outs: string[];
    let ins: string[];
    try {
      outs = scanNames('output');
      ins = scanNames('input');
    } catch (e) {
      console.log('[midi-polyfill] MIDI scan failed:', e instanceof Error ? e.message : e);
      return;
    }
    const changed: any[] = [];
    const sync = <P extends NodeMIDIInput | NodeMIDIOutput>(map: Map<string, P>, names: string[], make: (n: string) => P) => {
      const want = new Set(names);
      for (const [id, port] of map) {
        if (!want.has(port.name)) {
          port._dispose();
          port.state = 'disconnected';
          port.connection = 'pending';
          map.delete(id);
          changed.push(port);
        }
      }
      for (const name of want) {
        const p = make(name);
        if (!map.has(p.id)) {
          map.set(p.id, p);
          changed.push(p);
        }
      }
    };
    sync(this.outputs, outs, (n) => new NodeMIDIOutput(n));
    sync(this.inputs, ins, (n) => new NodeMIDIInput(n));
    if (!notify || !changed.length) return;
    for (const port of changed) {
      if (port.state === 'connected') {
        port.connection = 'open';
        console.log(`[midi-polyfill] ${port.type} appeared: ${port.name}`);
      } else console.log(`[midi-polyfill] ${port.type} gone: ${port.name}`);
      this.onstatechange?.({ port, timeStamp: performance.now() });
    }
  }

  /**
   * Internal cleanup - dispose all ports
   */
  _dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const input of this.inputs.values()) input._dispose();
    for (const output of this.outputs.values()) output._dispose();
    this.inputs.clear();
    this.outputs.clear();
  }
}

let access: NodeMIDIAccess | null = null;

/**
 * Initialize the Web MIDI API polyfill for Node.js
 * Must be called before importing @strudel/midi or webmidi package
 */
export function initMidiPolyfill(): void {
  // Check if we're in a real browser
  const isRealBrowser = typeof window !== 'undefined' &&
                        typeof document !== 'undefined' &&
                        typeof document.createElement === 'function' &&
                        document.createElement('div')?.tagName === 'DIV';

  if (isRealBrowser) {
    console.log('[midi-polyfill] Browser detected, skipping polyfill');
    return;
  }

  // Check if already polyfilled
  if (typeof navigator !== 'undefined' &&
      typeof (navigator as any).requestMIDIAccess === 'function' &&
      (navigator as any).__midiPolyfilled) {
    console.log('[midi-polyfill] Already initialized');
    return;
  }

  console.log('[midi-polyfill] Initializing Web MIDI API polyfill for Node.js');

  // Create navigator if it doesn't exist
  if (typeof navigator === 'undefined') {
    (globalThis as any).navigator = {};
  }

  // Create performance.now if it doesn't exist
  if (typeof performance === 'undefined') {
    (globalThis as any).performance = {
      now: () => Date.now(),
    };
  }

  // Implement navigator.requestMIDIAccess: one shared access object
  (globalThis as any).navigator.requestMIDIAccess = async (_options?: { sysex?: boolean }): Promise<NodeMIDIAccess> => {
    if (!access) access = new NodeMIDIAccess();
    else access.rescan(true);
    return access;
  };

  // Mark as polyfilled
  (globalThis as any).navigator.__midiPolyfilled = true;
}

/**
 * Call after importing @strudel/midi, with the webmidi module:
 * - webmidi Inputs open their RtMidi port only once something listens to them (Strudel's
 *   midin/midikeys add a 'midimessage' listener);
 * - an error in a WebMidi event listener is logged instead of escaping. @strudel/midi 1.2.6's
 *   'enabled' listener throws "Cannot read properties of undefined (reading 'name')" when
 *   .midi('name') names a port that doesn't exist, which took the server down.
 */
export function hookWebMidi(webmidi: any): void {
  const wm = webmidi?.WebMidi;
  if (wm && !wm.__nodeMidiHooked) {
    const emit = wm.emit;
    wm.emit = function (this: any, ...args: any[]) {
      try {
        return emit.apply(this, args);
      } catch (e) {
        const names = access ? Array.from(access.outputs.values()).map((o) => `'${o.name}'`).join(', ') : '';
        console.log(`[midi] ${e instanceof Error ? e.message : e} (a port named in .midi() that isn't there? available: ${names})`);
        return false;
      }
    };
    wm.__nodeMidiHooked = true;
  }
  const proto = webmidi?.Input?.prototype;
  if (!proto || proto.__nodeMidiHooked) return;
  const add = proto.addListener;
  proto.addListener = function (this: any, ...args: any[]) {
    this._midiInput?._activate?.();
    return add.apply(this, args);
  };
  proto.__nodeMidiHooked = true;
}

/**
 * Clean up MIDI resources
 * Call this when shutting down the server to release all RtMidi ports
 */
export function closeMidi(): void {
  console.log('[midi-polyfill] Closing MIDI ports...');
  access?._dispose();
  access = null;
  for (const s of [inScanner, outScanner]) {
    try {
      s?.closePort();
    } catch {
      /* ignore */
    }
  }
  inScanner = null;
  outScanner = null;
  console.log('[midi-polyfill] All MIDI ports closed');
}
