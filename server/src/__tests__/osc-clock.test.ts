import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { audioTimeToUnixTime, setAudioContextStartTime } from '../osc-output.js';

describe('OSC clock mapping', () => {
  let mono = 100; // monotonic clock, seconds
  let wall = 1_000_000; // Unix clock, seconds

  beforeEach(() => {
    mono = 100;
    wall = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => wall * 1000);
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('recovers after the monotonic clock stops during sleep', () => {
    setAudioContextStartTime(wall - mono, () => mono);
    expect(audioTimeToUnixTime(mono + 0.2)).toBeCloseTo(wall + 0.2, 6);
    wall += 41510; // asleep: only the wall clock moves
    expect(audioTimeToUnixTime(mono + 0.2)).toBeCloseTo(wall + 0.2, 6);
  });

  it('ignores millisecond rounding so timing stays steady', () => {
    setAudioContextStartTime(wall - mono, () => mono);
    wall += 0.001;
    expect(audioTimeToUnixTime(100.2)).toBeCloseTo(1_000_000.2, 6);
  });

  it('keeps a fixed mapping when no clock is given', () => {
    setAudioContextStartTime(wall - mono);
    wall += 60;
    expect(audioTimeToUnixTime(100.2)).toBeCloseTo(1_000_000.2, 6);
  });
});
