import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { NEARBY_ANNOUNCE_KIND, cleanDisplayName, parseAnnounceEvent } from '../src/services/discovery';

const now = () => Math.floor(Date.now() / 1000);
const sk = generateSecretKey();
const pk = getPublicKey(sk);

function announce(payload: object, opts: { key?: Uint8Array; created_at?: number } = {}) {
  const ev = finalizeEvent(
    { kind: NEARBY_ANNOUNCE_KIND, content: JSON.stringify(payload), tags: [], created_at: opts.created_at ?? now() },
    opts.key ?? sk,
  );
  // Round-trip through JSON like a real relay message. finalizeEvent tags the object as
  // "already verified" in memory, and spreading would copy that tag and skip the real check.
  return JSON.parse(JSON.stringify(ev)) as Record<string, unknown>;
}
const GOOD = { v: 1, name: 'Kitchen Phone', addresses: ['10.0.0.5:10008'], relays: ['wss://relay.example.test'] };

describe('announce signature check', () => {
  it('accepts a correctly signed announce and returns the signer as the peer key', () => {
    const peer = parseAnnounceEvent(announce(GOOD));
    expect(peer).toMatchObject({ publicKey: pk, name: 'Kitchen Phone', addresses: ['10.0.0.5:10008'] });
  });

  it('rejects an announce with a forged signature', () => {
    const ev = { ...announce(GOOD), sig: '00'.repeat(64) };
    expect(parseAnnounceEvent(ev)).toBeNull();
  });

  it('rejects an announce whose content was edited after signing (name swapped, old signature kept)', () => {
    const ev = announce(GOOD);
    const tampered = { ...ev, content: JSON.stringify({ ...GOOD, name: 'Evil' }) };
    expect(parseAnnounceEvent(tampered)).toBeNull();
  });

  it('rejects an announce claiming to be from someone else (pubkey swapped, signature kept)', () => {
    const other = getPublicKey(generateSecretKey());
    expect(parseAnnounceEvent({ ...announce(GOOD), pubkey: other })).toBeNull();
  });

  it('rejects unsigned / incomplete events and wrong kinds', () => {
    const { sig, ...noSig } = announce(GOOD);
    expect(parseAnnounceEvent(noSig)).toBeNull();
    expect(parseAnnounceEvent({ ...announce(GOOD), kind: 1 })).toBeNull();
    expect(parseAnnounceEvent({} as Record<string, unknown>)).toBeNull();
  });

  it('rejects an announce far outside our clock (stale replay)', () => {
    expect(parseAnnounceEvent(announce(GOOD, { created_at: now() - 3600 }))).toBeNull();
  });
});

describe('announce names', () => {
  it('strips markup characters from a crafted name so no tag survives', () => {
    const peer = parseAnnounceEvent(announce({ ...GOOD, name: '<img src=x onerror=alert(1)>Bob' }));
    expect(peer).not.toBeNull();
    expect(peer!.name).not.toMatch(/[<>]/);
    expect(peer!.name).toContain('Bob');
  });

  it('cleanDisplayName drops control characters and rejects names that are empty afterwards', () => {
    expect(cleanDisplayName('a\u0000b\nc')).toBe('a b c');
    expect(cleanDisplayName('<>')).toBeNull();
    expect(cleanDisplayName('x'.repeat(65))).toBeNull();
    expect(cleanDisplayName(42)).toBeNull();
  });
});
