import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import { NostrRelay } from '../src/services/nostr';

/** Minimal WebSocket stand-in so we can open and close the "socket" by hand. */
class FakeWebSocket {
  static OPEN = 1;
  static last: FakeWebSocket;
  readyState = 0;
  sent: unknown[][] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) { FakeWebSocket.last = this; }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.onclose?.(); }
  open() { this.readyState = 1; this.onopen?.(); }
}

const peerPk = getPublicKey(generateSecretKey());

describe('NostrRelay outbox', () => {
  beforeEach(() => { vi.stubGlobal('WebSocket', FakeWebSocket); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('reports "sent" when connected and "queued" (not a failure) when the socket is down', () => {
    const relay = new NostrRelay('wss://example.test', generateSecretKey());
    relay.connect();
    expect(relay.sendSignal(peerPk, { type: 'offer', call_id: 'c1', sdp: 'v=0' })).toBe('queued');
    FakeWebSocket.last.open();
    const before = FakeWebSocket.last.sent.filter(m => m[0] === 'EVENT').length;
    expect(before).toBe(1);                       // the queued offer flushed on connect
    expect(relay.sendSignal(peerPk, { type: 'ice', call_id: 'c1' })).toBe('sent');
    expect(FakeWebSocket.last.sent.filter(m => m[0] === 'EVENT').length).toBe(2);
    relay.disconnect();
  });

  it('dropQueuedForCall removes only that call\'s queued signals so a dead call is not delivered late', () => {
    const relay = new NostrRelay('wss://example.test', generateSecretKey());
    relay.connect();                                // socket not open yet: everything queues
    relay.sendSignal(peerPk, { type: 'offer', call_id: 'dead', sdp: 'v=0' });
    relay.sendSignal(peerPk, { type: 'ice', call_id: 'dead' });
    relay.sendSignal(peerPk, { type: 'hangup', call_id: 'other', reason: 'replaced' });
    const dropped = relay.dropQueuedForCall('dead');
    expect(dropped.map(s => s.type)).toEqual(['offer', 'ice']);
    FakeWebSocket.last.open();
    const events = FakeWebSocket.last.sent.filter(m => m[0] === 'EVENT');
    expect(events.length).toBe(1);                  // only the other call's hangup went out
    relay.disconnect();
  });
});
