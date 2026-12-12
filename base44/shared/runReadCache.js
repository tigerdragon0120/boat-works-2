// 同一実行内で同じ台帳を二度読まないためのキャッシュ。
// 失敗した読取は保持せず、次の呼び出しで再試行する(空の台帳として扱わない)。
export function createRunReadCache() {
  const pending = new Map();
  return {
    async once(key, load) {
      if (!pending.has(key)) pending.set(key, Promise.resolve().then(load));
      try {
        return await pending.get(key);
      } catch (error) {
        pending.delete(key);
        throw error;
      }
    },
    has(key) { return pending.has(key); },
    clear(key) { if (key == null) pending.clear(); else pending.delete(key); },
    size() { return pending.size; },
  };
}