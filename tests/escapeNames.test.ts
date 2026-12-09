// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

// happy-dom has no canvas 2D context, and the QR image itself is not under test.
vi.mock('qrcode', () => ({ default: { toCanvas: async () => {}, toDataURL: async () => '' } }));
import { createContactList } from '../src/components/ContactList';
import { createCallHistory } from '../src/components/CallHistory';
import { createHeader } from '../src/components/Header';
import { showMyQRModal, showSettingsModal } from '../src/components/Modals';
import { showLoginScreen } from '../src/components/LoginScreen';
import { parseContactPayload } from '../src/services/qr';
import { showToast } from '../src/index';
import { escapeHtml, cleanDisplayName } from '../src/utils/safeText';
import type { AppSettings, CallEvent, Contact } from '../src/types';

const EVIL = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>';
const EVIL_ATTR = '"><img src=x onerror="window.__pwned=3">';

function settings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    userName: 'My Node',
    publicKey: 'a'.repeat(64),
    privateKey: 'b'.repeat(64),
    nostrRelays: ['wss://relay.example'],
    turnCredsUrl: '',
    listenPort: 10008,
    addresses: [],
    activeAddresses: [],
    enableVideoDefault: true,
    theme: 'dark',
    ringtoneVolume: 0.5,
    vibrate: true,
    discoverable: false,
    ...overrides,
  };
}

function contact(overrides: Partial<Contact> = {}): Contact {
  return { name: 'Alice', publicKey: 'c'.repeat(64), addresses: ['10.0.0.5:10008'], state: 'online', ...overrides };
}

/** No element was created from hostile markup, and nothing ran. */
function expectNoInjectedElements(root: ParentNode) {
  expect(root.querySelector('img')).toBeNull();
  expect(root.querySelector('script')).toBeNull();
  expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
}

beforeEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
});

describe('escapeHtml / cleanDisplayName helpers', () => {
  it('escapes the five HTML-significant characters', () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe('&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
    expect(escapeHtml(undefined)).toBe('');
  });

  it('cleans imported names the same way as PR #3 announce names', () => {
    expect(cleanDisplayName('  Bob\u0000 the\t<Builder>  ')).toBe('Bob the Builder');
    expect(cleanDisplayName('<>')).toBeNull();
    expect(cleanDisplayName(42)).toBeNull();
  });
});

describe('ContactList', () => {
  it('shows a hostile contact name and address as plain text', () => {
    const c = contact({ name: EVIL, addresses: [EVIL_ATTR], publicKey: EVIL + 'c'.repeat(64) });
    const el = createContactList([c], {
      onAudioCall: () => {}, onVideoCall: () => {}, onAddContact: () => {}, onShowContactQR: () => {},
      onDeleteContact: () => {}, onToggleBlock: () => {}, onPingContact: () => {},
    });
    document.body.appendChild(el);
    expectNoInjectedElements(document.body);
    expect(el.textContent).toContain(EVIL);       // name shown verbatim, as text
    expect(el.textContent).toContain(EVIL_ATTR);  // address shown verbatim, as text
  });
});

describe('CallHistory', () => {
  it('shows a hostile call-history name and address as plain text', () => {
    const ev: CallEvent = {
      id: 'evt-1', contactPublicKey: 'c'.repeat(64), contactName: EVIL, type: 'incoming_missed',
      timestamp: Date.now(), duration: 0, addressUsed: EVIL_ATTR,
    };
    const el = createCallHistory([ev], [], { onCallBack: () => {}, onClearHistory: () => {} });
    document.body.appendChild(el);
    expectNoInjectedElements(document.body);
    expect(el.textContent).toContain(EVIL);
    expect(el.textContent).toContain(EVIL_ATTR);
  });
});

describe('Header', () => {
  it('shows a hostile own display name as plain text', () => {
    const { element } = createHeader(settings({ userName: EVIL }), {
      onShowMyQR: () => {}, onScanQR: () => {}, onSimulateCall: () => {}, onAddressManagement: () => {},
      onSettings: () => {}, onAbout: () => {}, onLogout: () => {},
    });
    document.body.appendChild(element);
    expectNoInjectedElements(document.body);
    expect(element.querySelector('#header-node-status')!.textContent).toContain(EVIL);
  });
});

describe('Modals', () => {
  it('My QR modal (also used for a contact\'s QR) shows a hostile name and address as plain text', () => {
    showMyQRModal(settings({ userName: EVIL, addresses: [EVIL_ATTR], activeAddresses: [EVIL_ATTR] }), () => {});
    expectNoInjectedElements(document.body);
    expect(document.body.textContent).toContain(EVIL);
    const cb = document.body.querySelector('#qr-address-checkboxes input[type="checkbox"]') as HTMLInputElement;
    expect(cb).not.toBeNull();
    expect(cb.value).toBe(EVIL_ATTR);   // the checkbox still carries the real address
    expect(cb.checked).toBe(true);
  });

  it('Settings modal fills its fields through DOM properties, so hostile values stay text', () => {
    showSettingsModal(
      settings({ userName: EVIL_ATTR, nostrRelays: [`</textarea>${EVIL}`], turnCredsUrl: EVIL_ATTR }),
      () => {},
    );
    expectNoInjectedElements(document.body);
    expect((document.body.querySelector('#settings-name') as HTMLInputElement).value).toBe(EVIL_ATTR);
    expect((document.body.querySelector('#settings-relays') as HTMLTextAreaElement).value).toBe(`</textarea>${EVIL}`);
    expect((document.body.querySelector('#settings-turn-url') as HTMLInputElement).value).toBe(EVIL_ATTR);
  });
});

describe('LoginScreen', () => {
  it('shows a hostile own display name as plain text', () => {
    const el = showLoginScreen(settings({ userName: EVIL }), () => {}, () => {});
    document.body.appendChild(el);
    expectNoInjectedElements(document.body);
    expect(document.body.querySelector('#login-node-name')!.textContent!.trim()).toBe(EVIL);
  });
});

describe('Toast (index.ts showToast)', () => {
  it('shows a hostile contact name in the toast as plain text', () => {
    showToast(`Added contact: ${EVIL}`);
    const toast = document.getElementById('meshenger-toast')!;
    expect(toast).not.toBeNull();
    expectNoInjectedElements(document.body);
    expect(toast.textContent).toContain(`Added contact: ${EVIL}`);
    expect(toast.children.length).toBe(2);   // the green dot and the text span
  });
});

describe('QR / pasted JSON import', () => {
  it('strips markup and control characters from an imported contact name', () => {
    const hostile = '<img src=x onerror=alert(1)>\u0007Bob';
    expect(hostile.length).toBeLessThanOrEqual(64);
    const payload = JSON.stringify({ name: hostile, public_key: 'd'.repeat(64), addresses: [] });
    const res = parseContactPayload(payload);
    expect(res.valid).toBe(true);
    expect(res.contact!.name).not.toMatch(/[<>]/);
    expect(res.contact!.name).toBe('img src=x onerror=alert(1) Bob');
  });

  it('rejects a name that is only markup or control characters', () => {
    const payload = JSON.stringify({ name: '<\u0001>', public_key: 'd'.repeat(64), addresses: [] });
    expect(parseContactPayload(payload).valid).toBe(false);
  });

  it('keeps a normal name unchanged', () => {
    const payload = JSON.stringify({ name: 'Node Alice', public_key: 'd'.repeat(64), addresses: [] });
    expect(parseContactPayload(payload).contact!.name).toBe('Node Alice');
  });
});
