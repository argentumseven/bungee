const invalid = "Enter a valid WireGuard public key. Copy all 44 characters, including the final =.";

export function readPairingKey(value: string): { key: string } | { error: string } {
  // Accept pasted line breaks. The key is standard, case-sensitive Base64.
  const key = value.trim().replace(/[\r\n]/g, "");
  if (!/^[A-Za-z0-9+/]{43}=$/.test(key)) return { error: invalid };
  const bytes = atob(key);
  if (btoa(bytes) !== key || !/[^\0]/.test(bytes)) return { error: invalid };
  return { key };
}

export function invitationText(data: unknown, key: string): string {
  const result = data as { wireguard?: { client_public_key?: string } } | null;
  if (result?.wireguard?.client_public_key !== key)
    throw new Error("The server returned a different public key. The invitation was hidden. Check the phone and try again with its current key.");
  return JSON.stringify(data);
}
