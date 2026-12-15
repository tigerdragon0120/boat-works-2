// 研究室など「読み取り専用の重い呼び出し」用の小さなキャッシュ。
//  - 成功した応答だけを保持する(失敗を空配列や0に変換しない)
//  - 同時要求は同じPromiseを共有する(重複呼び出しの集約)
//  - 件数上限を超えたら古い順に捨てる(LRU)
//  - force 時は新しい要求を優先し、古い応答で画面/キャッシュを上書きしない
export const LAB_READ_TTL_MS = 300000; // 5分

export function stableCacheKey(value) {
  const normalize = (item) => Array.isArray(item)
    ? item.map(normalize)
    : item && typeof item === "object"
      ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, normalize(item[key])]))
      : item;
  return JSON.stringify(normalize(value ?? null));
}

export function createReadCache({ ttlMs = LAB_READ_TTL_MS, maxEntries = 24, now = Date.now } = {}) {
  const entries = new Map();
  const pending = new Map();
  const versions = new Map();
  let sequence = 0;

  const touch = (key, entry) => {
    entries.delete(key);
    entries.set(key, entry);
  };

  const store = (key, value, at) => {
    touch(key, { value, at });
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      entries.delete(oldest);
    }
  };

  return {
    async read(key, loader, { force = false } = {}) {
      if (!force) {
        const hit = entries.get(key);
        if (hit && now() - hit.at < ttlMs) {
          touch(key, hit);
          return { value: hit.value, at: hit.at, cached: true };
        }
        const inflight = pending.get(key);
        if (inflight) return inflight;
      }
      const version = ++sequence;
      versions.set(key, version);
      const promise = Promise.resolve()
        .then(loader)
        .then((value) => {
          // 後から始まった要求がある場合は、古い応答で保存値を上書きしない。
          if (versions.get(key) === version) store(key, value, now());
          return { value, at: now(), cached: false };
        })
        .finally(() => {
          if (pending.get(key) === promise) pending.delete(key);
        });
      pending.set(key, promise);
      return promise;
    },
    // 期限切れでも最後に成功した値を返す(失敗時に前回表示を維持するため)。
    stale(key) {
      const hit = entries.get(key);
      return hit ? { value: hit.value, at: hit.at } : null;
    },
    clear() {
      entries.clear();
      pending.clear();
      versions.clear();
    },
    size() {
      return entries.size;
    },
  };
}