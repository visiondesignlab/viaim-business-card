const same = (first, second) => JSON.stringify(first) === JSON.stringify(second);

export function cardDraft(accountKey) {
  const key = accountKey && 'viaim-card-draft-v1:' + accountKey;
  const undo = [];
  const redo = [];
  let current;
  let lastGroup;
  let lastChange = 0;

  return {
    read(base) {
      if (!key) return null;
      try {
        const saved = JSON.parse(localStorage.getItem(key));
        if (!saved?.base || !saved.fields) return null;
        return Object.fromEntries(Object.entries(base).map(([name, value]) => [
          name,
          Object.hasOwn(saved.fields, name) && !same(saved.fields[name], saved.base[name])
            ? saved.fields[name] : value
        ]));
      } catch { return null; }
    },
    persist(base) {
      if (!key) return false;
      try {
        if (same(current, base)) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify({ base, fields: current }));
        return true;
      } catch { return false; }
    },
    replace(fields) {
      current = fields;
      lastGroup = undefined;
    },
    record(fields, group) {
      if (same(fields, current)) return;
      const now = Date.now();
      if (!group || group !== lastGroup || now - lastChange > 700) {
        undo.push(current);
        if (undo.length > 60) undo.shift();
      }
      redo.length = 0;
      current = fields;
      lastGroup = group;
      lastChange = now;
    },
    go(direction) {
      const [from, to] = direction === 'undo' ? [undo, redo] : [redo, undo];
      if (!from.length) return null;
      to.push(current);
      current = from.pop();
      lastGroup = undefined;
      return current;
    },
    get canUndo() { return undo.length > 0; },
    get canRedo() { return redo.length > 0; }
  };
}
