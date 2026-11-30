import type { CategoryMap } from './page';
import type { Config, FilteredEntry } from './types';
import type { DrawerTab } from './ui/drawer';
import type { Tab } from './ui/settings-render';

export interface AppContext {
  getConfig(): Config;
  save(): void;
  recompile(): void;
  getCatMap(): CategoryMap | null;
  getFiltered(): FilteredEntry[];
  exemptTopic(id: number): void;
  openDrawer(tab?: DrawerTab): void;
  openSettings(tab?: Tab): void;
  toast(msg: string): void;
  refreshCount(): void;
  ruleErrors(): Map<string, string>;
}

let current: AppContext | null = null;

export function setApp(a: AppContext): void {
  current = a;
}

export function app(): AppContext {
  if (!current) throw new Error('app not initialized');
  return current;
}
