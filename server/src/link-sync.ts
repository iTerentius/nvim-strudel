/**
 * Ableton Link for the Strudel scheduler.
 *
 * With Link on, the scheduler takes its tempo and bar position from the Link
 * session: one cycle = `quantum` Link beats (4 by default, a 4/4 bar), play
 * starts on the next Link bar (quantised start, like other Link apps), and
 * setcps/setcpm change the session tempo for every peer (Maschine, SC's
 * LinkClock, Ableton Live, ...).
 *
 * The add-on is native/link (built by scripts/build-link.mjs); without it
 * Link is reported unavailable and nothing changes.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import createClock from '@strudel/core/zyklus.mjs';

interface NativeLink {
  enable(on: boolean): void;
  isEnabled(): boolean;
  enableStartStopSync(on: boolean): void;
  now(): number;
  peers(): number;
  tempo(): number;
  setTempo(bpm: number, at?: number): void;
  beatAtTime(t: number, quantum: number): number;
  phaseAtTime(t: number, quantum: number): number;
  timeAtBeat(beat: number, quantum: number): number;
  requestBeatAtTime(beat: number, t: number, quantum: number): void;
  isPlaying(): boolean;
  setIsPlaying(playing: boolean, t?: number): void;
}

let native: NativeLink | null | undefined;
let loadError = '';

export function loadLink(): NativeLink | null {
  if (native !== undefined) return native;
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    native = createRequire(import.meta.url)(join(here, '..', 'native', 'link', 'build', 'Release', 'link.node'));
  } catch (err) {
    loadError = err instanceof Error ? err.message.split('\n')[0] : String(err);
    native = null;
  }
  return native ?? null;
}

export interface LinkOptions {
  /** Link beats per Strudel cycle (default 4: one cycle = one 4/4 bar) */
  quantum?: number;
  /** Shift this output in ms: positive plays later, negative earlier */
  offset?: number;
  /** Also share start/stop with peers that support it */
  startStop?: boolean;
}

export interface LinkStatus {
  available: boolean;
  enabled: boolean;
  peers: number;
  tempo: number;
  quantum: number;
  offset: number;
  startStop: boolean;
  error?: string;
}

type Trigger = (hap: any, deadline: number, duration: number, cps: number, t: number) => void;

/** Lead time for a fresh start: the first tick reaches ~0.2 s ahead. */
const START_LEAD = 0.15;

export class LinkSync {
  private link: NativeLink | null;
  private enabled = false;
  private quantum = 4;
  private offset = 0; // seconds
  private startStop = false;
  private off: number | null = null; // Link clock − getTime clock, seconds
  private startBeat = 0; // Link beat where cycle 0 sounds
  private saved: Record<string, any> | null = null;

  constructor(
    private scheduler: any,
    private getTime: () => number,
    private trigger: Trigger,
    private timers: { setInterval: (fn: () => void, ms: number) => any; clearInterval: (id: any) => void },
  ) {
    this.link = loadLink();
  }

  status(): LinkStatus {
    const l = this.link;
    return {
      available: !!l,
      enabled: this.enabled,
      peers: l && this.enabled ? l.peers() : 0,
      tempo: l && this.enabled ? l.tempo() : this.scheduler.cps * 60 * this.quantum,
      quantum: this.quantum,
      offset: Math.round(this.offset * 1000),
      startStop: this.startStop,
      ...(l ? {} : { error: `Ableton Link add-on not built (${loadError || 'missing'}); run: cd server && npm run build:link` }),
    };
  }

  configure(opts: LinkOptions) {
    if (opts.quantum !== undefined && opts.quantum > 0) this.quantum = opts.quantum;
    if (opts.offset !== undefined) this.offset = opts.offset / 1000;
    if (opts.startStop !== undefined) {
      this.startStop = opts.startStop;
      if (this.enabled) this.link!.enableStartStopSync(opts.startStop);
    }
  }

  /** Turn Link on or off. Returns the status (with error when unavailable). */
  setEnabled(on: boolean, opts: LinkOptions = {}): LinkStatus {
    this.configure(opts);
    if (on === this.enabled) return this.status();
    const l = this.link;
    if (on && !l) return this.status();
    const s = this.scheduler;
    const wasStarted = !!s.started;
    if (wasStarted) s.clock.pause();

    if (on) {
      // Joining a session adopts its tempo; alone, Strudel's tempo is kept.
      if (!l!.isEnabled()) l!.setTempo(s.cps * 60 * this.quantum);
      l!.enable(true);
      l!.enableStartStopSync(this.startStop);
      this.saved = { clock: s.clock, now: s.now, start: s.start, stop: s.stop, pause: s.pause, setCps: s.setCps };
      this.install(wasStarted);
      this.enabled = true;
    } else {
      Object.assign(s, this.saved);
      this.saved = null;
      l!.enable(false);
      this.enabled = false;
      if (wasStarted) {
        // Continue on the free-running clock from where Link scheduling ended:
        // a fresh clock (a paused one would replay every tick it missed),
        // started when its first tick lines up with the next unscheduled one.
        s.clock.stop();
        s.num_ticks_since_cps_change = 0;
        const wait = Math.max(0, (s.lastTick + 0.05 - this.getTime() - 0.01) * 1000);
        setTimeout(() => { if (s.started && !this.enabled) s.clock.start(); }, wait);
      }
    }
    return this.status();
  }

  dispose() {
    if (this.enabled) this.setEnabled(false);
  }

  // ---- scheduler -----------------------------------------------------------

  private cps(): number {
    return this.link!.tempo() / 60 / this.quantum;
  }

  /**
   * Link-clock seconds minus getTime seconds. An AudioContext clock only moves
   * once per audio block, so a sample is too big by however stale it is: keep
   * the smallest recent sample (creeping up slowly to follow drift).
   */
  private offsetNow(): number {
    const sample = this.link!.now() - this.getTime();
    if (this.off === null || sample < this.off || sample - this.off > 0.1) this.off = sample;
    else this.off += 0.00002;
    return this.off;
  }

  /** Cycle that sounds at getTime-clock time t (before the output offset). */
  private cycleAt(t: number): number {
    return (this.link!.beatAtTime(t + this.offsetNow() - this.offset, this.quantum) - this.startBeat) / this.quantum;
  }

  /** getTime-clock time at which cycle c sounds. */
  private timeOf(c: number): number {
    return this.link!.timeAtBeat(this.startBeat + c * this.quantum, this.quantum) - this.offsetNow() + this.offset;
  }

  /** Make cycle c sound at the session's next bar line (quantised start). */
  private launchAt(c: number) {
    const l = this.link!;
    const q = this.quantum;
    const at = l.now() + START_LEAD + this.scheduler.latency;
    const bar = Math.ceil(l.beatAtTime(at, q) / q - 1e-9) * q;
    this.startBeat = bar - c * q;
    if (this.startStop) l.setIsPlaying(true, l.timeAtBeat(bar, q));
  }

  private install(wasStarted: boolean) {
    const s = this.scheduler;
    const self = this;
    const { setInterval: si, clearInterval: ci } = this.timers;

    s.clock = createClock(
      this.getTime,
      (phase: number, duration: number, _tick: number, t: number) => self.tick(phase, duration, t),
      0.05,
      0.1,
      0.1,
      si,
      ci,
    );

    s.now = function () {
      if (!this.started) return 0;
      return Math.max(0, self.cycleAt(self.getTime() + this.latency));
    };

    s.setCps = function (cps = 0.5) {
      this.cps = cps;
      self.link!.setTempo(cps * 60 * self.quantum);
    };

    s.start = async function () {
      await this.beforeStart?.();
      if (!this.pattern) throw new Error('Scheduler: no pattern set! call .setPattern first.');
      // a resume picks up at the next whole cycle
      const from = Math.ceil(this.lastEnd || 0);
      this.lastEnd = from;
      self.launchAt(from);
      this.clock.stop(); // fresh phase: a paused clock would replay missed ticks
      this.clock.start();
      this.setStarted(true);
    };

    s.pause = function () {
      this.clock.pause();
      this.setStarted(false);
    };

    s.stop = function () {
      this.clock.stop();
      this.lastEnd = 0;
      if (self.startStop) self.link!.setIsPlaying(false);
      this.setStarted(false);
    };

    if (wasStarted) {
      // carry on at the next whole cycle, lined up with the session
      s.lastEnd = Math.ceil(s.lastEnd || 0);
      this.launchAt(s.lastEnd);
      s.clock.start();
    }
  }

  private tick(phase: number, duration: number, t: number) {
    const s = this.scheduler;
    try {
      const cps = this.cps();
      s.cps = cps;
      // sound time of the end of this tick's window
      let begin: number = s.lastEnd;
      const end = this.cycleAt(phase + duration + s.latency);
      if (end <= begin) return; // before the launch bar
      // a big jump (tempo or timeline change by a peer): don't replay the gap
      if (end - begin > 0.5) begin = Math.max(begin, end - duration * cps);
      s.lastBegin = begin;
      s.lastEnd = end;
      s.lastTick = phase;
      if (phase < t) return; // too late for this window

      const haps = s.pattern.queryArc(begin, end, { _cps: cps, cyclist: 'cyclist' });
      for (const hap of haps) {
        if (!hap.hasOnset()) continue;
        const targetTime = this.timeOf(hap.whole.begin.valueOf());
        const dur = hap.duration / cps;
        this.trigger(hap, targetTime - phase, dur, cps, targetTime);
        if (hap.value?.cps !== undefined && hap.value.cps !== cps) s.setCps(hap.value.cps);
      }
    } catch (e) {
      console.error('[link] scheduler error:', e);
    }
  }
}
