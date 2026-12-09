import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * These tests drive the real CallManager with fake browser pieces
 * (RTCPeerConnection, media, relay). They check what the app SENDS, which is
 * what agent-voice sees. They do not prove a call works against a live relay.
 */

const PEER = 'b'.repeat(64);

class FakePC {
  static all: FakePC[] = [];
  iceConnectionState = 'new';
  connectionState = 'new';
  tracks: unknown[] = [];
  closed = false;
  remote: { type: string; sdp: string } | null = null;
  onicecandidate: unknown; ontrack: ((e: unknown) => void) | null = null;
  onconnectionstatechange: unknown; oniceconnectionstatechange: (() => void) | null = null;
  constructor() { FakePC.all.push(this); }
  addTrack(t: unknown) { this.tracks.push(t); }
  async createOffer(o?: unknown) { return { type: 'offer', sdp: 'offer-sdp-' + FakePC.all.indexOf(this) + (o ? '-restart' : '') }; }
  async createAnswer() { return { type: 'answer', sdp: 'answer-sdp' }; }
  async setLocalDescription() {}
  async setRemoteDescription(d: { type: string; sdp: string }) { this.remote = d; }
  async getStats() { return new Map(); }
  close() { this.closed = true; }
}

function fakeRelay(overrides: Partial<{ result: 'sent' | 'queued' }> = {}) {
  const sent: Array<{ to: string; signal: any }> = [];
  return {
    sent,
    isConnected: true,
    queued: [] as any[],
    sendSignal: vi.fn((to: string, signal: any) => { sent.push({ to, signal }); return overrides.result ?? 'sent'; }),
    dropQueuedForCall: vi.fn((id: string) => [] as any[]),
    disconnect: vi.fn(),
  };
}

async function load() {
  vi.resetModules();
  FakePC.all = [];
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('RTCPeerConnection', FakePC);
  vi.stubGlobal('RTCSessionDescription', class { constructor(public d: unknown) { Object.assign(this, d); } });
  vi.stubGlobal('RTCIceCandidate', class {});
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
  vi.stubGlobal('document', { getElementById: () => null, createElement: () => ({ style: {}, appendChild() {}, remove() {} }), body: { appendChild() {} } });
  const track = { stop() {}, enabled: true };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => stream) } });
  const audio = await import('../src/services/audioSynthesizer');
  for (const k of Object.keys(audio.audioSynth)) { /* no-op: keep real object */ }
  for (const fn of ['startOutgoingRinging', 'startIncomingRinging', 'stopAll', 'playEndChime', 'playConnectChime']) {
    vi.spyOn(audio.audioSynth as any, fn).mockImplementation(() => {});
  }
  const { callManager } = await import('../src/services/callManager');
  const cm = callManager as any;
  const relay = fakeRelay();
  cm.relay = relay;
  return { cm, relay, stream };
}

/** Put the manager into an established outgoing call, as if the answer had arrived. */
async function connectedOutgoing(cm: any, relay: any) {
  const contact = { name: 'Agent Voice (AI)', publicKey: PEER, addresses: [], relays: [], state: 'online' };
  await cm.startCall(contact, false);
  const callId = cm.activeCallId as string;
  const pc = FakePC.all[0];
  pc.ontrack?.({ streams: [{ id: 'remote', getTracks: () => [] }] });   // remote media arrives: state -> connected
  expect(cm.currentState).toBe('connected');
  relay.sent.length = 0;
  return { callId, pc };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('caller-side ICE recovery is compatible with agent-voice', () => {
  it('re-calls with a NEW call_id and a NEW peer connection, never re-offers on the old call_id', async () => {
    const { cm, relay } = await load();
    const { callId, pc } = await connectedOutgoing(cm, relay);

    await cm._attemptIceRestart();

    const offers = relay.sent.filter((m: any) => m.signal.type === 'offer');
    expect(offers).toHaveLength(1);
    expect(offers[0].signal.call_id).not.toBe(callId);       // fresh id: agent-voice sees a new call
    expect(offers[0].signal.replaces).toBe(callId);
    expect(FakePC.all).toHaveLength(2);                       // new RTCPeerConnection
    expect(pc.closed).toBe(true);                             // old one is closed
    expect(cm.activeCallId).toBe(offers[0].signal.call_id);
  });

  it('hangs the old call_id up (reason "replaced") AFTER sending the new offer', async () => {
    const { cm, relay } = await load();
    const { callId } = await connectedOutgoing(cm, relay);
    await cm._attemptIceRestart();
    const types = relay.sent.map((m: any) => `${m.signal.type}:${m.signal.call_id === callId ? 'old' : 'new'}`);
    expect(types).toEqual(['offer:new', 'hangup:old']);
    expect(relay.sent[1].signal.reason).toBe('replaced');
  });

  it('reuses the same local media tracks on the new peer connection', async () => {
    const { cm, relay, stream } = await load();
    await connectedOutgoing(cm, relay);
    await cm._attemptIceRestart();
    expect(FakePC.all[1].tracks).toEqual(stream.getTracks());
  });

  it('gives up and ends the call after 3 attempts that never connect', async () => {
    const { cm, relay } = await load();
    await connectedOutgoing(cm, relay);
    await cm._attemptIceRestart();                  // attempt 1
    await vi.advanceTimersByTimeAsync(20_000);      // not connected in time -> attempt 2
    await vi.advanceTimersByTimeAsync(20_000);      // -> attempt 3
    expect(FakePC.all).toHaveLength(4);             // original + 3 re-calls
    expect(cm.currentState).toBe('connected');      // still trying
    await vi.advanceTimersByTimeAsync(20_000);      // -> limit reached
    expect(FakePC.all).toHaveLength(4);             // no 5th attempt
    expect(['ended', 'idle']).toContain(cm.currentState);   // 'ended' flips to 'idle' after 1.2 s
  });
});

describe('callee-side handling of a re-call', () => {
  it('swaps to the new call_id and answers without ringing; ignores the "replaced" hangup', async () => {
    const { cm, relay, stream } = await load();
    cm.localStream = stream; cm.relay = relay;
    cm.currentState = 'connected'; cm.isIncoming = true; cm.activeCallId = 'old1';
    cm.pendingCallerPk = PEER; cm.currentContact = { name: 'x', publicKey: PEER, addresses: [] };
    cm.pc = new FakePC();

    cm._onIncomingSignal({ type: 'offer', call_id: 'new1', sdp: 'sdp', replaces: 'old1' }, PEER);
    await vi.advanceTimersByTimeAsync(10);
    expect(cm.activeCallId).toBe('new1');
    expect(cm.currentState).toBe('connected');                  // never went to 'ringing'
    expect(relay.sent.at(-1).signal).toMatchObject({ type: 'answer', call_id: 'new1' });

    cm._onIncomingSignal({ type: 'hangup', call_id: 'new1', reason: 'replaced' }, PEER);
    expect(cm.currentState).toBe('connected');
  });

  it('does NOT accept a replace offer from someone other than the current peer', async () => {
    const { cm, relay, stream } = await load();
    cm.localStream = stream; cm.relay = relay;
    cm.currentState = 'connected'; cm.isIncoming = true; cm.activeCallId = 'old1';
    cm.pendingCallerPk = PEER; cm.currentContact = { name: 'x', publicKey: PEER, addresses: [] };
    cm.pc = new FakePC();
    cm._onIncomingSignal({ type: 'offer', call_id: 'evil', sdp: 'sdp', replaces: 'old1' }, 'c'.repeat(64));
    await vi.advanceTimersByTimeAsync(10);
    expect(cm.activeCallId).toBe('old1');
    expect(relay.sent).toHaveLength(0);
  });
});

describe('a queued call offer is not a failed call', () => {
  it('startCall keeps ringing when the offer was queued instead of ending the call with an error', async () => {
    const { cm } = await load();
    const relay = fakeRelay({ result: 'queued' });
    cm.relay = relay;
    await cm.startCall({ name: 'A', publicKey: PEER, addresses: [], relays: [], state: 'online' }, false);
    expect(cm.currentState).toBe('ringing');
    expect(relay.sent[0].signal.type).toBe('offer');
  });

  it('ending the call removes a still-queued offer and sends no hangup for a call the peer never saw', async () => {
    const { cm } = await load();
    const relay = fakeRelay({ result: 'queued' });
    relay.dropQueuedForCall.mockImplementation((id: string) => [{ type: 'offer', call_id: id }]);
    cm.relay = relay;
    await cm.startCall({ name: 'A', publicKey: PEER, addresses: [], relays: [], state: 'online' }, false);
    const id = cm.activeCallId;
    relay.sent.length = 0;
    cm.endCall();
    expect(relay.dropQueuedForCall).toHaveBeenCalledWith(id);
    expect(relay.sent.filter((m: any) => m.signal.type === 'hangup')).toHaveLength(0);
  });
});
