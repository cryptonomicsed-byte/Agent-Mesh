import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The 60 s no-answer timeout in startCall.
 *
 * These tests drive the real CallManager with fake browser pieces
 * (RTCPeerConnection, microphone, relay) and fake timers. They check which
 * call the timer ends. They do not prove anything about a live relay or a
 * live agent-voice call.
 */

const PEER_A = 'a'.repeat(64);
const PEER_B = 'b'.repeat(64);

class FakePC {
  static all: FakePC[] = [];
  connectionState = 'new';
  closed = false;
  onicecandidate: unknown;
  ontrack: ((e: unknown) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  constructor() { FakePC.all.push(this); }
  addTrack() {}
  async createOffer() { return { type: 'offer', sdp: 'offer-sdp' }; }
  async createAnswer() { return { type: 'answer', sdp: 'answer-sdp' }; }
  async setLocalDescription() {}
  async setRemoteDescription() {}
  async getStats() { return new Map(); }
  close() { this.closed = true; }
}

function contact(name: string, pk: string) {
  return { name, publicKey: pk, addresses: [], relays: [], state: 'online' as const };
}

async function load() {
  vi.resetModules();
  FakePC.all = [];
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); },
  });
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('RTCPeerConnection', FakePC);
  vi.stubGlobal('RTCSessionDescription', class { constructor(d: unknown) { Object.assign(this, d); } });
  vi.stubGlobal('RTCIceCandidate', class {});
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
  vi.stubGlobal('document', {
    getElementById: () => null,
    createElement: () => ({ style: {}, appendChild() {}, remove() {} }),
    body: { appendChild() {} },
  });
  const track = { stop() {}, enabled: true };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => stream) } });

  const audio = await import('../src/services/audioSynthesizer');
  for (const fn of ['startOutgoingRinging', 'startIncomingRinging', 'stopAll', 'playEndChime', 'playConnectChime']) {
    vi.spyOn(audio.audioSynth as any, fn).mockImplementation(() => {});
  }
  const { callManager } = await import('../src/services/callManager');
  const cm = callManager as any;
  const sent: Array<{ to: string; signal: any }> = [];
  cm.relay = {
    isConnected: true,
    sendSignal: vi.fn((to: string, signal: any) => { sent.push({ to, signal }); return true; }),
    disconnect: vi.fn(),
  };
  return { cm, sent };
}

/** Pretend the callee answered: their media arrives on our peer connection. */
function answer(pcIndex: number) {
  FakePC.all[pcIndex].ontrack?.({ streams: [{ id: 'remote', getTracks: () => [] }] });
}

/** endCall shows "ended" for 1.2 s, then goes back to idle. */
async function waitForIdle(cm: any) {
  await vi.advanceTimersByTimeAsync(1_500);
  expect(cm.currentState).toBe('idle');
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('60 s no-answer timeout', () => {
  it('(a) an answered call is not ended at 60 s', async () => {
    const { cm } = await load();
    await cm.startCall(contact('A', PEER_A), false);
    expect(cm.currentState).toBe('ringing');
    answer(0);
    expect(cm.currentState).toBe('connected');
    expect(cm.noAnswerTimer).toBeNull();            // cleared when the call was answered

    await vi.advanceTimersByTimeAsync(120_000);
    expect(cm.currentState).toBe('connected');
  });

  it('(b) a stale timer from call A does not end call B', async () => {
    const { cm } = await load();
    // Call A: answered at 5 s, hung up at 10 s.
    await cm.startCall(contact('A', PEER_A), false);
    await vi.advanceTimersByTimeAsync(5_000);
    answer(0);
    await vi.advanceTimersByTimeAsync(5_000);
    cm.endCall();
    await waitForIdle(cm);                          // t = 11.5 s

    // Call B starts at t = 11.5 s and is still ringing.
    await cm.startCall(contact('B', PEER_B), false);
    const callB = cm.activeCallId;
    expect(cm.currentState).toBe('ringing');

    // t = 60 s: call A's original deadline. Call B must still be ringing.
    await vi.advanceTimersByTimeAsync(48_500);
    expect(cm.currentState).toBe('ringing');
    expect(cm.activeCallId).toBe(callB);
  });

  it('(b2) the call-id check: a timer armed for call A cannot end a different active call', async () => {
    const { cm } = await load();
    await cm.startCall(contact('A', PEER_A), false);
    const callA = cm.activeCallId;
    expect(cm.noAnswerTimer).not.toBeNull();

    // Swap in a different call id WITHOUT going through teardown, so call A's
    // timer is still pending. This isolates the call-id check from the clearing.
    cm.activeCallId = 'different-call-id';
    expect(cm.activeCallId).not.toBe(callA);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cm.currentState).toBe('ringing');
  });

  it('(c) an unanswered call still ends at 60 s as outgoing_missed', async () => {
    const { cm, sent } = await load();
    await cm.startCall(contact('A', PEER_A), false);
    const callA = cm.activeCallId;
    expect(cm.currentState).toBe('ringing');

    await vi.advanceTimersByTimeAsync(59_000);
    expect(cm.currentState).toBe('ringing');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(cm.currentState).toBe('ended');
    expect(sent.some(m => m.signal.type === 'hangup' && m.signal.call_id === callA)).toBe(true);

    const events = JSON.parse(localStorage.getItem('meshenger_events_v1') ?? '[]');
    expect(events[0]?.type).toBe('outgoing_missed');
  });

  it('a remote hangup while ringing cancels the timer (no hangup sent for a later call)', async () => {
    const { cm, sent } = await load();
    await cm.startCall(contact('A', PEER_A), false);
    const callA = cm.activeCallId;
    cm._onIncomingSignal({ type: 'hangup', call_id: callA }, PEER_A);
    expect(cm.currentState).toBe('ended');
    expect(cm.noAnswerTimer).toBeNull();
    await waitForIdle(cm);

    await cm.startCall(contact('B', PEER_B), false);
    const callB = cm.activeCallId;
    sent.length = 0;
    await vi.advanceTimersByTimeAsync(60_000 - 1_500);   // call A's deadline
    expect(cm.currentState).toBe('ringing');
    expect(sent.some(m => m.signal.type === 'hangup' && m.signal.call_id === callB)).toBe(false);
  });

  it('hanging up while startCall is still waiting for the microphone: the timer armed afterwards cannot end the next call', async () => {
    const { cm, sent } = await load();
    // Make getUserMedia hang until we release it (e.g. the mic permission prompt).
    let release!: (s: unknown) => void;
    const track = { stop() {}, enabled: true };
    const stream = { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
    (navigator.mediaDevices.getUserMedia as any).mockImplementationOnce(() => new Promise(r => { release = r; }));

    const starting = cm.startCall(contact('A', PEER_A), false);   // call A, stuck on the mic prompt
    expect(cm.currentState).toBe('calling');
    cm.endCall();                                                 // user gives up
    release(stream);
    await starting;                                               // startCall carries on and arms a timer
    await waitForIdle(cm);

    await cm.startCall(contact('B', PEER_B), false);              // call B, ringing
    const callB = cm.activeCallId;
    expect(cm.currentState).toBe('ringing');
    sent.length = 0;
    // Call A's late timer is due at about 60 s; call B's own timer is due later.
    await vi.advanceTimersByTimeAsync(59_000);
    expect(cm.activeCallId).toBe(callB);
    expect(cm.currentState).toBe('ringing');
    expect(sent.some(m => m.signal.type === 'hangup')).toBe(false);
  });
});
