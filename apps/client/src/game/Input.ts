import { canon } from './keybinds.ts';
/**
 * Keyboard + mouse state. Mouse-look uses Pointer Lock only (like Fortnite):
 * the cursor is hidden and captured while playing, Esc releases it and opens the menu.
 * Game input is ignored while the mouse isn't captured.
 */
export class Input {
  readonly keys = new Set<string>();
  private mouseDX = 0;
  private mouseDY = 0;
  locked = false;
  /** Dev/testing only: accept keyboard input without pointer lock (automated play-tests). */
  allowUnlocked = false;
  jumpQueued = false;
  crouchToggled = false;
  respawnQueued = false;
  /** Left mouse button held (place / swing). */
  primaryDown = false;
  /** Right clicks since the game last looked (change build material). */
  secondaryClicks = 0;
  /** Key codes pressed since the game last looked (build piece hotkeys etc.). */
  private pressed: string[] = [];
  onLockChange: ((locked: boolean) => void) | null = null;

  private readonly listeners: [EventTarget, string, EventListener][] = [];

  constructor(private readonly el: HTMLElement) {
    this.on(window, 'keydown', (e) => this.keyDown(e as KeyboardEvent));
    this.on(window, 'keyup', (e) => this.keys.delete(canon((e as KeyboardEvent).code)));
    this.on(window, 'blur', () => this.keys.clear());
    this.on(document, 'pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.el;
      if (!this.locked) {
        this.keys.clear();
        this.primaryDown = false;
      }
      this.onLockChange?.(this.locked);
    });
    this.on(document, 'mousemove', (e) => {
      const m = e as MouseEvent;
      if (this.locked) {
        this.mouseDX += m.movementX;
        this.mouseDY += m.movementY;
      }
    });
    this.on(document, 'mousedown', (e) => {
      if (!(this.locked || this.allowUnlocked)) return;
      const b = (e as MouseEvent).button;
      if (b === 0) this.primaryDown = true;
      if (b === 2) {
        this.secondaryClicks++;
        this.secondaryDown = true;
      }
    });
    this.on(window, 'mouseup', (e) => {
      const b = (e as MouseEvent).button;
      if (b === 0) this.primaryDown = false;
      if (b === 2) this.secondaryDown = false;
    });
    this.on(el, 'contextmenu', (e) => e.preventDefault());
  }

  private on(target: EventTarget, type: string, fn: EventListener): void {
    target.addEventListener(type, fn);
    this.listeners.push([target, type, fn]);
  }

  private keyDown(e: KeyboardEvent): void {
    // Only steal keys that would otherwise scroll the page or trigger browser actions.
    if (['Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
    if (e.repeat || !(this.locked || this.allowUnlocked)) return;
    // The player's own key bindings: from here on every code is the action's default key.
    const code = canon(e.code);
    if (!code) return;
    this.keys.add(code);
    if (code === 'Space') this.jumpQueued = true;
    if (code === 'ControlLeft') this.crouchToggled = !this.crouchToggled;
    this.pressed.push(code);
    if (code === 'KeyP') this.respawnQueued = true;
  }

  /**
   * Must be called from a user gesture (click). Browsers refuse a new lock for about a
   * second after the user pressed Esc, so callers should let the player click again.
   */
  async requestLock(): Promise<boolean> {
    if (document.pointerLockElement === this.el) return true;
    // One plain request, made synchronously inside the click. (A second attempt after an
    // awaited failure is refused because the click's user-activation has been used up,
    // which is why the earlier "raw input first, then fallback" approach always failed
    // on browsers that reject the raw-input option.) Settled by the lock events, since
    // some browsers return nothing instead of a promise.
    return new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        document.removeEventListener('pointerlockchange', onChange);
        document.removeEventListener('pointerlockerror', onError);
        clearTimeout(timer);
        resolve(ok);
      };
      const onChange = () => finish(document.pointerLockElement === this.el);
      const onError = () => finish(false);
      const timer = setTimeout(() => finish(document.pointerLockElement === this.el), 1500);
      document.addEventListener('pointerlockchange', onChange);
      document.addEventListener('pointerlockerror', onError);
      try {
        const r = this.el.requestPointerLock() as unknown;
        if (r instanceof Promise) r.then(() => finish(true), () => finish(false));
      } catch {
        finish(false);
      }
    });
  }

  axis(): { forward: number; right: number } {
    const k = this.keys;
    const forward = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const right = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    return { forward, right };
  }

  get sprint(): boolean {
    return this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
  }

  /** Key presses since the last call, oldest first. */
  consumePressed(): string[] {
    const p = this.pressed;
    this.pressed = [];
    return p;
  }

  /** Right mouse held (aim down sights with a weapon). */
  secondaryDown = false;

  consumeSecondary(): number {
    const n = this.secondaryClicks;
    this.secondaryClicks = 0;
    return n;
  }

  consumeMouse(): [number, number] {
    const d: [number, number] = [this.mouseDX, this.mouseDY];
    this.mouseDX = 0;
    this.mouseDY = 0;
    return d;
  }

  dispose(): void {
    for (const [t, type, fn] of this.listeners) t.removeEventListener(type, fn);
    if (document.pointerLockElement === this.el) document.exitPointerLock();
  }
}
