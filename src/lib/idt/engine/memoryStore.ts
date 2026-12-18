/* eslint-disable @typescript-eslint/no-explicit-any */
// In-memory workspace used by tests.
import type { DhanSession, SessionStore } from "../data/dhanAuth";
import type { Store } from "./service";
import type { J } from "./util";

export class MemoryStore implements Store, SessionStore {
  state = new Map<string, J>();
  journal: J[] = [];
  session: DhanSession | null = null;
  runs: J[] = [];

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
  async listRuns(): Promise<J[]> {
    return this.runs.map((r) => ({ id: r.id, name: r.name, created_at: r.created_at, config: r.config, summary: r.summary })).reverse();
  }
  async saveRun(run: { name: string; config: J; summary: J; result: J }): Promise<string> {
    const id = `run-${this.runs.length + 1}`;
    this.runs.push(structuredClone({ ...run, id, created_at: new Date(0).toISOString() }));
    return id;
  }
  async loadRun(id: string): Promise<J | null> {
    const r = this.runs.find((x) => x.id === id);
    return r ? structuredClone({ ...r.result, id: r.id, name: r.name, created_at: r.created_at }) : null;
  }
  async deleteRun(id: string): Promise<void> {
    this.runs = this.runs.filter((r) => r.id !== id);
  }
  async load(): Promise<DhanSession | null> {
    return this.session;
  }
  async save(session: DhanSession | null): Promise<void> {
    this.session = session;
  }
}
