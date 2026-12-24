// End-to-end encryption for online uploads. Only the shop's PC can decrypt.
// Blob layout: [65-byte ephemeral P-256 public key][12-byte IV][AES-256-GCM ciphertext + tag]
// Plaintext:   [4-byte little-endian metadata length][metadata JSON][PDF bytes]
// The shop ID is authenticated (AAD), so a blob cannot be moved to another shop.
const subtle = globalThis.crypto.subtle;

export const fromBase64Url = (s) =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export async function encryptJob(shopId, shopPublicKey, meta, pdf) {
  const curve = { name: 'ECDH', namedCurve: 'P-256' };
  const shopKey = await subtle.importKey('raw', fromBase64Url(shopPublicKey), curve, false, []);
  const mine = await subtle.generateKey(curve, false, ['deriveBits']);
  const shared = await subtle.deriveBits({ name: 'ECDH', public: shopKey }, mine.privateKey, 256);
  const key = await subtle.importKey('raw', await subtle.digest('SHA-256', shared), 'AES-GCM', false, ['encrypt']);

  const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
  const plain = new Uint8Array(4 + metaBytes.length + pdf.length);
  new DataView(plain.buffer).setUint32(0, metaBytes.length, true);
  plain.set(metaBytes, 4);
  plain.set(pdf, 4 + metaBytes.length);

  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const additionalData = new TextEncoder().encode(shopId);
  const sealed = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, plain));
  const publicKey = new Uint8Array(await subtle.exportKey('raw', mine.publicKey));

  const blob = new Uint8Array(65 + 12 + sealed.length);
  blob.set(publicKey);
  blob.set(iv, 65);
  blob.set(sealed, 77);
  return blob;
}
