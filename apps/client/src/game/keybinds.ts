/**
 * Rebindable keys. The game logic is written against the default key codes; players' own
 * bindings are applied in one place (the Input class) by translating the key they pressed
 * into the default code of the action it is bound to. Bindings are saved in localStorage.
 */

export interface KeyAction { id: string; label: string; def: string; group: 'Move' | 'Build' | 'Items' | 'Other' }

export const KEY_ACTIONS: KeyAction[] = [
  { id: 'forward', label: 'Move forward', def: 'KeyW', group: 'Move' },
  { id: 'left', label: 'Move left', def: 'KeyA', group: 'Move' },
  { id: 'back', label: 'Move back', def: 'KeyS', group: 'Move' },
  { id: 'right', label: 'Move right', def: 'KeyD', group: 'Move' },
  { id: 'sprint', label: 'Sprint', def: 'ShiftLeft', group: 'Move' },
  { id: 'jump', label: 'Jump', def: 'Space', group: 'Move' },
  { id: 'crouch', label: 'Crouch', def: 'ControlLeft', group: 'Move' },
  { id: 'wall', label: 'Build wall', def: 'KeyQ', group: 'Build' },
  { id: 'floor', label: 'Build floor', def: 'KeyX', group: 'Build' },
  { id: 'ramp', label: 'Build ramp', def: 'KeyC', group: 'Build' },
  { id: 'roof', label: 'Build roof', def: 'KeyV', group: 'Build' },
  { id: 'pickaxe', label: 'Pickaxe', def: 'KeyF', group: 'Items' },
  { id: 'slot1', label: 'Slot 1', def: 'Digit1', group: 'Items' },
  { id: 'slot2', label: 'Slot 2', def: 'Digit2', group: 'Items' },
  { id: 'slot3', label: 'Slot 3', def: 'Digit3', group: 'Items' },
  { id: 'slot4', label: 'Slot 4', def: 'Digit4', group: 'Items' },
  { id: 'slot5', label: 'Slot 5', def: 'Digit5', group: 'Items' },
  { id: 'reload', label: 'Reload / rotate', def: 'KeyR', group: 'Items' },
  { id: 'interact', label: 'Pick up / open / revive', def: 'KeyE', group: 'Items' },
  { id: 'inventory', label: 'Inventory', def: 'Tab', group: 'Other' },
  { id: 'emote', label: 'Emote', def: 'KeyB', group: 'Other' },
];

const STORE = 'stormdrop.keybinds';
let binds: Record<string, string> = load();
/** Physical key code -> default code it stands for ('' = does nothing). */
let remap = build();
const listeners = new Set<() => void>();

function load(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) ?? '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function build(): Map<string, string> {
  const m = new Map<string, string>();
  // A default key that was moved elsewhere no longer does its old action...
  for (const a of KEY_ACTIONS) if (binds[a.id] && binds[a.id] !== a.def) m.set(a.def, '');
  // ...and the key it moved to does.
  for (const a of KEY_ACTIONS) { const k = binds[a.id]; if (k && k !== a.def) m.set(k, a.def); }
  return m;
}

/** The key currently bound to an action. */
export function keyFor(id: string): string {
  const a = KEY_ACTIONS.find((x) => x.id === id);
  return binds[id] ?? a?.def ?? '';
}

/** Translate a pressed key to the default code of its action ('' = unbound key). */
export function canon(code: string): string {
  return remap.has(code) ? remap.get(code)! : code;
}

/**
 * Bind an action to a key. If another action used that key, the two swap, so no action is
 * ever left without a key and no key does two things.
 */
export function setKey(id: string, code: string): void {
  const prev = keyFor(id);
  const other = KEY_ACTIONS.find((a) => a.id !== id && keyFor(a.id) === code);
  binds = { ...binds, [id]: code };
  if (other) binds[other.id] = prev;
  for (const a of KEY_ACTIONS) if (binds[a.id] === a.def) delete binds[a.id];
  save();
}

export function resetKeys(): void {
  binds = {};
  save();
}

function save(): void {
  localStorage.setItem(STORE, JSON.stringify(binds));
  remap = build();
  listeners.forEach((f) => f());
}

export function onKeysChanged(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

/** Short, readable name for a key code: "KeyW" -> "W", "ShiftLeft" -> "L-Shift". */
export function keyLabel(code: string): string {
  if (!code) return '—';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
  const named: Record<string, string> = {
    ShiftLeft: 'L-Shift', ShiftRight: 'R-Shift', ControlLeft: 'L-Ctrl', ControlRight: 'R-Ctrl', AltLeft: 'L-Alt', AltRight: 'R-Alt',
    Space: 'Space', Tab: 'Tab', CapsLock: 'Caps', Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
    Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Enter: 'Enter',
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  };
  return named[code] ?? code;
}
