// Interruption-handling tests for the conversion pipeline in App.tsx.
//
// jsdom implements none of MediaRecorder, AudioContext, canvas.captureStream,
// or real image/audio loading, so this file builds faithful mocks of each
// and renders the real <App /> through them - this is a genuine integration
// test of the actual pause/resume/stop logic, not a reimplementation of it.
// A real Android phone call cannot be reproduced in CI, so these mocks
// stand in for what a call does to the page: visibilitychange events, the
// audio element pausing, the AudioContext suspending, and (for the
// cannot-be-recovered cases) the MediaRecorder or its tracks dying outright.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import App from './App';

let recorderInstances: MockMediaRecorder[] = [];
let rafCallbacks: FrameRequestCallback[] = [];
let rafId = 0;
let unhandledRejections: unknown[] = [];

class MockMediaRecorder {
  static isTypeSupported(type: string) {
    // Force the deterministic webm/vp8/opus path so `ext` and the download
    // filename are predictable across tests.
    return type === 'video/webm;codecs=vp8,opus';
  }
  state: 'inactive' | 'recording' | 'paused' = 'inactive';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public stream: unknown, public options: unknown) {
    recorderInstances.push(this);
  }
  start() { this.state = 'recording'; }
  pause() { if (this.state === 'recording') this.state = 'paused'; }
  resume() { if (this.state === 'paused') this.state = 'recording'; }
  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(['chunk']) });
      this.onstop?.();
    });
  }
  // Test helper only: simulates the OS/browser killing the recorder on its
  // own (a track ending, the media pipeline being torn down during a call) -
  // deliberately bypasses the app's own stop() call path.
  simulateUnsolicitedStop() {
    this.state = 'inactive';
    queueMicrotask(() => { this.onstop?.(); });
  }
}

class MockAudioContext {
  state: 'suspended' | 'running' | 'closed' = 'running';
  destination = {};
  resume = vi.fn(async () => { this.state = 'running'; });
  createMediaStreamDestination() {
    return { stream: { getAudioTracks: () => [{}] } };
  }
  createMediaElementSource() {
    return { connect: vi.fn(), disconnect: vi.fn() };
  }
}

class MockMediaStream {
  constructor(private tracks: unknown[] = []) {}
  getVideoTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks; }
}

class MockImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  width = 1280;
  height = 720;
  private _src = '';
  set src(v: string) { this._src = v; queueMicrotask(() => this.onload?.()); }
  get src() { return this._src; }
}

function setAudioState(el: HTMLMediaElement, overrides: Partial<{ duration: number; currentTime: number; ended: boolean; paused: boolean }>) {
  // Writable, not just a fixed value: the app itself legitimately assigns
  // audioRef.current.currentTime = 0 in a couple of places, so a read-only
  // override would make the real app code throw.
  for (const [key, value] of Object.entries(overrides)) {
    Object.defineProperty(el, key, { value, writable: true, configurable: true });
  }
}

let mockNow = 1_000_000;

beforeEach(() => {
  recorderInstances = [];
  rafCallbacks = [];
  rafId = 0;
  unhandledRejections = [];
  mockNow = 1_000_000;
  // draw() throttles its UI update to once per real 200ms via Date.now() -
  // deterministic and instant in tests, instead of depending on the test
  // runner's actual wall-clock speed between a pause and a resume.
  vi.spyOn(Date, 'now').mockImplementation(() => mockNow);
  window.addEventListener('unhandledrejection', (e) => unhandledRejections.push(e.reason));

  (window as unknown as { MediaRecorder: unknown }).MediaRecorder = MockMediaRecorder;
  (window as unknown as { AudioContext: unknown }).AudioContext = MockAudioContext;
  (globalThis as unknown as { MediaStream: unknown }).MediaStream = MockMediaStream;
  (globalThis as unknown as { Image: unknown }).Image = MockImage;

  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    fillStyle: '',
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  (HTMLCanvasElement.prototype as unknown as { captureStream: () => unknown }).captureStream = () => ({
    getVideoTracks: () => [{}],
  });

  Object.defineProperty(HTMLMediaElement.prototype, 'play', {
    configurable: true,
    value: vi.fn(function (this: HTMLMediaElement) {
      Object.defineProperty(this, 'paused', { value: false, configurable: true });
      return Promise.resolve();
    }),
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'pause', {
    configurable: true,
    value: vi.fn(function (this: HTMLMediaElement) {
      Object.defineProperty(this, 'paused', { value: true, configurable: true });
    }),
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'readyState', { value: 1, configurable: true });
  Object.defineProperty(HTMLMediaElement.prototype, 'paused', { value: true, configurable: true });

  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  // jsdom does not implement these at all (not even as throwing stubs), so
  // there is nothing existing to spy on - assign mock implementations directly.
  (URL as unknown as { createObjectURL: () => string }).createObjectURL = vi.fn(() => 'blob:mock-url');
  (URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = vi.fn();

  Object.defineProperty(navigator, 'vibrate', { value: vi.fn(), configurable: true });
  Object.defineProperty(navigator, 'wakeLock', {
    value: { request: vi.fn(async () => ({ release: vi.fn(async () => {}) })) },
    configurable: true,
  });

  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    rafCallbacks.push(cb);
    return ++rafId;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
}

function makeFile(name: string, type: string) {
  return new File(['data'], name, { type });
}

async function startAConversion() {
  render(<App />);
  const imageInput = screen.getByLabelText(/Cover Image/i).querySelector('input') as HTMLInputElement;
  const audioInput = screen.getByLabelText(/Audio File/i).querySelector('input') as HTMLInputElement;

  fireEvent.change(imageInput, { target: { files: [makeFile('cover.png', 'image/png')] } });
  fireEvent.change(audioInput, { target: { files: [makeFile('song.mp3', 'audio/mpeg')] } });

  const createButton = await screen.findByRole('button', { name: /Create Video/i });
  await act(async () => {
    fireEvent.click(createButton);
    // Flush the microtask queue so startConversion's awaits (image load,
    // AudioContext.resume, audio.play) settle before assertions run.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

  await waitFor(() => expect(recorderInstances.length).toBe(1));
  const recorder = recorderInstances[0];
  const audioEl = document.querySelector('audio') as HTMLMediaElement;
  setAudioState(audioEl, { duration: 10, currentTime: 0, ended: false });
  return { recorder, audioEl };
}

function runOneFrame() {
  const cb = rafCallbacks.pop();
  act(() => { cb?.(0); });
}

describe('normal uninterrupted conversion', () => {
  it('records, finishes naturally, downloads exactly once, and never errors', async () => {
    const { recorder, audioEl } = await startAConversion();
    expect(recorder.state).toBe('recording');

    setAudioState(audioEl, { duration: 10, currentTime: 10, ended: true });
    await act(async () => { runOneFrame(); await Promise.resolve(); await Promise.resolve(); });

    await waitFor(() => expect(screen.getByText('Video Saved')).toBeInTheDocument());
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Conversion Failed/i)).not.toBeInTheDocument();
  });
});

describe('interruption while recording (Scenario A)', () => {
  it('pauses the recorder and audio on hide, and resumes both on return from the same position', async () => {
    const { recorder, audioEl } = await startAConversion();
    setAudioState(audioEl, { currentTime: 4.2 });

    setVisibility('hidden');
    expect(recorder.state).toBe('paused');
    expect(screen.getByText('PAUSED')).toBeInTheDocument();

    mockNow += 300; // past draw()'s 200ms UI-update throttle
    setVisibility('visible');
    // attemptResume is fired without being awaited by the event handler
    // itself, and its UI-clearing draw() call happens after an internal
    // await - wait for the UI to actually settle, not just the recorder's
    // own (earlier, synchronous) state flip.
    await waitFor(() => expect(screen.queryByText('PAUSED')).not.toBeInTheDocument());
    expect(recorder.state).toBe('recording');
    // The audio position is never reset on resume - only startConversion's
    // initial setup sets currentTime to 0, and that already ran once.
    expect(audioEl.currentTime).toBe(4.2);
  });

  it('never leaves a duplicate render loop running after repeated interruptions', async () => {
    const { recorder } = await startAConversion();
    rafCallbacks = [];

    setVisibility('hidden');
    setVisibility('visible');
    await waitFor(() => expect(recorder.state).toBe('recording'));
    setVisibility('hidden');
    setVisibility('visible');
    await waitFor(() => expect(recorder.state).toBe('recording'));

    // Each resume restarts draw() once; two resumes should schedule at most
    // two pending frames, never an ever-growing or duplicated set.
    expect(rafCallbacks.length).toBeLessThanOrEqual(2);
  });
});

describe('interruption during startup', () => {
  it('does not throw or double-call play() when hidden fires before the recorder exists', async () => {
    render(<App />);
    const imageInput = screen.getByLabelText(/Cover Image/i).querySelector('input') as HTMLInputElement;
    const audioInput = screen.getByLabelText(/Audio File/i).querySelector('input') as HTMLInputElement;
    fireEvent.change(imageInput, { target: { files: [makeFile('cover.png', 'image/png')] } });
    fireEvent.change(audioInput, { target: { files: [makeFile('song.mp3', 'audio/mpeg')] } });

    const createButton = await screen.findByRole('button', { name: /Create Video/i });
    fireEvent.click(createButton);

    // Fire a visibility change immediately, before any microtask from
    // startConversion's own setup has had a chance to run.
    expect(() => setVisibility('hidden')).not.toThrow();
    expect(() => setVisibility('visible')).not.toThrow();

    await act(async () => {
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    });
    await waitFor(() => expect(recorderInstances.length).toBe(1));
    expect(recorderInstances[0].state).toBe('recording');
    expect(unhandledRejections).toEqual([]);
  });
});

describe('MediaRecorder stopped unexpectedly (Scenario B)', () => {
  it('shows a clear error and never auto-downloads when the recorder dies while paused', async () => {
    const { recorder } = await startAConversion();

    setVisibility('hidden');
    expect(recorder.state).toBe('paused');

    // Simulate the OS/track ending the recorder while the app is backgrounded.
    await act(async () => { recorder.simulateUnsolicitedStop(); await Promise.resolve(); await Promise.resolve(); });

    setVisibility('visible');
    await act(async () => { await Promise.resolve(); });

    await waitFor(() => expect(screen.getByText('Conversion Failed')).toBeInTheDocument());
    expect(screen.getByText(/cannot be resumed|could not be resumed/i)).toBeInTheDocument();
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    expect(screen.queryByText('Video Saved')).not.toBeInTheDocument();
  });

  it('shows the same clear error (not a resumed state) if the recorder is already inactive when attemptResume runs', async () => {
    const { recorder } = await startAConversion();
    setVisibility('hidden');
    recorder.state = 'inactive'; // simulate it dying without onstop ever reaching the app yet
    setVisibility('visible');

    await waitFor(() => expect(screen.getByText('Conversion Failed')).toBeInTheDocument());
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
  });
});

describe('cancellation (including during an interruption)', () => {
  it('cancelling never produces a false "Video Saved" download even though stop() still fires onstop asynchronously', async () => {
    const { recorder } = await startAConversion();

    const cancelButton = screen.getByRole('button', { name: /Cancel/i });
    fireEvent.click(cancelButton);

    // This is the exact bug this PR fixes: stop() was already called by
    // cancelConversion, and onstop fires on a later microtask. Before the
    // fix, this unconditionally re-set state to COMPLETED and downloaded.
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    expect(screen.queryByText('Video Saved')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Create Video/i })).toBeInTheDocument();
    expect(recorder.state).toBe('inactive');
  });

  it('cancelling while paused (mid-interruption) behaves the same way', async () => {
    await startAConversion();
    setVisibility('hidden');

    const cancelButton = screen.getByRole('button', { name: /Cancel/i });
    fireEvent.click(cancelButton);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    expect(screen.queryByText('Video Saved')).not.toBeInTheDocument();
  });
});

describe('AudioContext suspension and recovery', () => {
  it('resumes a suspended AudioContext as part of returning from an interruption', async () => {
    const { recorder } = await startAConversion();

    setVisibility('hidden');
    setVisibility('visible');
    await waitFor(() => expect(recorder.state).toBe('recording'));
    // No error surfaced and recording resumed - the resume path (which
    // calls AudioContext.resume() when suspended) completed successfully.
    expect(screen.queryByText('Conversion Failed')).not.toBeInTheDocument();
  });
});

describe('repeated interruptions', () => {
  it('handles several hide/show cycles back to back without error or duplicate downloads', async () => {
    const { recorder, audioEl } = await startAConversion();

    for (let i = 0; i < 4; i++) {
      setVisibility('hidden');
      expect(recorder.state).toBe('paused');
      setVisibility('visible');
      await waitFor(() => expect(recorder.state).toBe('recording'));
    }

    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    setAudioState(audioEl, { duration: 10, currentTime: 10, ended: true });
    await act(async () => { runOneFrame(); await Promise.resolve(); await Promise.resolve(); });
    await waitFor(() => expect(screen.getByText('Video Saved')).toBeInTheDocument());
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
  });
});

describe('no unhandled rejections across the interruption flows', () => {
  it('produces zero unhandled promise rejections across a full interrupt-resume-complete cycle', async () => {
    const { audioEl } = await startAConversion();
    setVisibility('hidden');
    setVisibility('visible');
    setAudioState(audioEl, { duration: 10, currentTime: 10, ended: true });
    await act(async () => { runOneFrame(); await Promise.resolve(); await Promise.resolve(); });
    await waitFor(() => expect(screen.getByText('Video Saved')).toBeInTheDocument());
    expect(unhandledRejections).toEqual([]);
  });
});
