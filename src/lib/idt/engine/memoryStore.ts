/* eslint-disable @typescript-eslint/no-explicit-any */
// In-memory workspace used by tests.
import type { DhanSession, SessionStore } from "../data/dhanAuth";
import type { Store } from "./service";
import type { J } from "./util";

export class MemoryStore implements Store, SessionStore {
  state = new Map<string, J>();
  journal: J[] = [];
  session: DhanSession | null = null;

  async loadState(name: string): Promise<J | null> {
    return this.state.has(name) ? structuredClone(this.state.get(name)) : null;
  }
  async saveState(name: string, data: J): Promise<void> {
    this.state.set(name, structuredClone(data));
  }
  async stateNames(): Promise<string[]> {
    return [...this.state.keys()];
  }
  async appendJournal(entry: J): Promise<void> {
    this.journal.push(structuredClone(entry));
  }
  async readJournal(): Promise<J[]> {
    return structuredClone(this.journal);
  }
  async load(): Promise<DhanSession | null> {
    return this.session;
  }
  async save(session: DhanSession | null): Promise<void> {
    this.session = session;
  }
}
