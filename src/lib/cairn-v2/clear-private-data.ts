type DraftKeys = { ledger: string; holding: string };
const channelName = "cairn:clear-private-data";

export function removeMemberDrafts(storage: Storage, keys: DraftKeys) {
  // Storage can contain drafts for different logins. Do not clear the origin
  // or erase a second person's pending-operation recovery log.
  const prefixes = [
    "cairn:holding-draft:v1:" + keys.holding, "cairn:holding-draft:v2:" + keys.holding,
    "cairn:target-draft:" + keys.holding, "cairn:opening:" + keys.holding, "cairn:trade-entry:v1:" + keys.ledger,
    "cairn:trade-photo:v1:" + keys.ledger, "cairn:pending-trade:v1:" + keys.ledger,
  ];
  for (let index = storage.length - 1; index >= 0; index--) {
    const key = storage.key(index);
    if (key && (key === "cairn:nav-folded" || prefixes.some(prefix => key === prefix || key.startsWith(prefix + ":")))) {
      storage.removeItem(key);
    }
  }
}

export function clearMemberData(keys: DraftKeys, broadcast = true) {
  window.dispatchEvent(new Event(channelName));
  let complete = true;
  for (const name of ["sessionStorage","localStorage"] as const) {
    try { removeMemberDrafts(window[name],keys); } catch { complete = false; }
  }
  if (broadcast && typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(channelName);
      // Opaque draft namespaces only. No session credential or financial data.
      channel.postMessage(keys);
      channel.close();
    } catch { complete = false; }
  }
  return complete;
}

export function watchMemberClosure() {
  if (typeof BroadcastChannel === "undefined") return;
  let channel: BroadcastChannel;
  try { channel = new BroadcastChannel(channelName); } catch { return; }
  channel.onmessage = ({data}) => {
    if (!data || typeof data.ledger !== "string" || typeof data.holding !== "string" ||
        !/^[a-f0-9]{64}$/.test(data.ledger) || !/^[a-f0-9]{64}$/.test(data.holding)) return;
    clearMemberData(data,false);
    window.location.reload();
  };
  return () => channel.close();
}
