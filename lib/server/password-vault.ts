// Ciphertext is separate from the login hash. Bind it to the account and exact hash
// so a stale or swapped encrypted value can never reveal another/current password.
const encoder = new TextEncoder();
function bytes(value: string) {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}
function encoded(value: Uint8Array) { return btoa(String.fromCharCode(...value)); }
async function key(secret: string) {
  if (!/^[a-f0-9]{64}$/i.test(secret)) throw new Error('Password vault key is not configured correctly.');
  return crypto.subtle.importKey('raw', Uint8Array.from(secret.match(/../g)!, part => parseInt(part, 16)), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function encryptPassword(password: string, accountId: string, hash: string, secret: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(JSON.stringify([accountId, hash])) }, await key(secret), encoder.encode(password));
  return `v1.${encoded(iv)}.${encoded(new Uint8Array(ciphertext))}`;
}
export async function decryptPassword(value: string, accountId: string, hash: string, secret: string) {
  const [version, iv, ciphertext, extra] = value.split('.');
  if (version !== 'v1' || !iv || !ciphertext || extra) throw new Error('Invalid password vault value.');
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(iv), additionalData: encoder.encode(JSON.stringify([accountId, hash])) }, await key(secret), bytes(ciphertext));
  return new TextDecoder().decode(plaintext);
}
