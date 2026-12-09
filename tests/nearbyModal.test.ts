// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { showNearbyDevicesModal } from '../src/components/Modals';
import type { AppSettings, NearbyPeer } from '../src/types';

const EVIL = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>';

describe('Nearby devices modal', () => {
  it('shows a hostile peer name as plain text, with no elements created from it', () => {
    const peer: NearbyPeer = {
      publicKey: 'a'.repeat(64), name: EVIL, addresses: ['10.0.0.9:10008'], relays: [], lastSeen: Date.now(),
    };
    showNearbyDevicesModal(
      { discoverable: true } as AppSettings,
      { getPeers: () => [peer], onPeersChanged: () => () => {} },
      () => {},
    );
    expect(document.body.querySelector('img')).toBeNull();
    expect(document.body.querySelector('script')).toBeNull();
    expect(document.body.textContent).toContain(EVIL);          // visible, verbatim, as text
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    expect(document.body.querySelector('.btn-add-peer')).not.toBeNull();   // the row still has its Add button
  });
});
