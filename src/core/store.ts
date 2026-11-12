/** Persistence: race history, ghosts and settings in localStorage. */
import { MAX_GHOSTS, Mode } from './config';
import type { RaceSummary } from '../garden/evolution';
import { GhostData, StoredGhost, loadGhost, storeGhost } from '../sim/ghost';

export type Quality = 'auto' | 'low' | 'medium' | 'high';

export interface Settings {
  quality: Quality;
  bloom: boolean;
  shadows: boolean;
  master: number;
  music: number;
  sfx: number;
  autoThrottle: boolean;
  invertY: boolean;
  showGhosts: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  quality: 'auto', bloom: true, shadows: true, master: 0.8, music: 0.5, sfx: 0.9,
  autoThrottle: false, invertY: false, showGhosts: true,
};

interface SaveFile {
  v: 1;
  settings: Settings;
  /** Echo-mode race history. The garden is recomputed from this on every load. */
  summaries: RaceSummary[];
  ghosts: { echo: StoredGhost[]; pure: StoredGhost[] };
  hidden: string[];
  tutorialDone: boolean;
}

export interface KV {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export class MemoryKV implements KV {
  private m = new Map<string, string>();
  getItem(k: string): string | null { return this.m.get(k) ?? null; }
  setItem(k: string, v: string): void { this.m.set(k, v); }
  removeItem(k: string): void { this.m.delete(k); }
}

export class Store {
  settings: Settings = { ...DEFAULT_SETTINGS };
  summaries: RaceSummary[] = [];
  ghosts: Record<Mode, GhostData[]> = { echo: [], pure: [] };
  hidden = new Set<string>();
  tutorialDone = false;
  lastSaveOk = true;

  constructor(private readonly kv: KV, private readonly key = 'bumblebee-echo-garden/v1') {
    this.load();
  }

  load(): void {
    try {
      const raw = this.kv.getItem(this.key);
      if (!raw) return;
      const f = JSON.parse(raw) as SaveFile;
      if (f.v !== 1) return;
      this.settings = { ...DEFAULT_SETTINGS, ...f.settings };
      this.summaries = f.summaries ?? [];
      this.ghosts = {
        echo: (f.ghosts?.echo ?? []).map(loadGhost),
        pure: (f.ghosts?.pure ?? []).map(loadGhost),
      };
      this.hidden = new Set(f.hidden ?? []);
      this.tutorialDone = !!f.tutorialDone;
    } catch (err) {
      console.warn('[store] could not read save, starting fresh', err);
    }
  }

  save(): boolean {
    const file: SaveFile = {
      v: 1, settings: this.settings, summaries: this.summaries,
      ghosts: { echo: this.ghosts.echo.map(storeGhost), pure: this.ghosts.pure.map(storeGhost) },
      hidden: [...this.hidden], tutorialDone: this.tutorialDone,
    };
    try {
      this.kv.setItem(this.key, JSON.stringify(file));
      this.lastSaveOk = true;
    } catch (err) {
      console.warn('[store] save failed (storage full?)', err);
      this.lastSaveOk = false;
    }
    return this.lastSaveOk;
  }

  best(mode: Mode): GhostData | null {
    let best: GhostData | null = null;
    for (const g of this.ghosts[mode]) if (!best || g.time < best.time) best = g;
    return best;
  }

  /** Keep the fastest run forever, plus the most recent ones, up to MAX_GHOSTS. */
  addGhost(g: GhostData): void {
    const list = this.ghosts[g.mode];
    list.push(g);
    if (list.length > MAX_GHOSTS) {
      const best = this.best(g.mode)!;
      const rest = list.filter((x) => x !== best).sort((a, b) => b.date - a.date).slice(0, MAX_GHOSTS - 1);
      this.ghosts[g.mode] = [best, ...rest].sort((a, b) => a.date - b.date);
    }
    const alive = new Set([...this.ghosts.echo, ...this.ghosts.pure].map((x) => x.id));
    for (const id of [...this.hidden]) if (!alive.has(id)) this.hidden.delete(id);
  }

  removeGhost(id: string): void {
    this.ghosts.echo = this.ghosts.echo.filter((g) => g.id !== id);
    this.ghosts.pure = this.ghosts.pure.filter((g) => g.id !== id);
    this.hidden.delete(id);
    this.save();
  }

  /** Forget the garden's evolution (and the echo ghosts that were flown in it). */
  resetGarden(): void {
    this.summaries = [];
    this.ghosts.echo = [];
    this.save();
  }

  resetAll(): void {
    this.kv.removeItem(this.key);
    this.settings = { ...DEFAULT_SETTINGS };
    this.summaries = [];
    this.ghosts = { echo: [], pure: [] };
    this.hidden.clear();
    this.tutorialDone = false;
  }
}
