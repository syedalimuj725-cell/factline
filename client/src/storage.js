// Private mode or full storage just means no persistence.
export const store = {
  get(k) { try { const v = localStorage.getItem(k); return v == null ? null : { value: v }; } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};
