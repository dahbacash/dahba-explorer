import { useEffect, useRef, useState } from 'react';

export type Summary = {
  network: string;
  addressWord: string;
  synced: boolean;
  blocks: number;
  difficulty: number;
  hashrate: number;
  mempool: number;
  supply: { circulating: string; total: string; max: string; percent: number };
  reward: { perBlock: string; perSecond: string; next: { atBlock: number; perBlock: string; blocksLeft: number } };
};
export type BlockRow = { hash: string; blueScore: number; daaScore: number; time: number; txs: number };
export type TxIn = { address: string | null; amount: string | null; tx: string; index: number };
export type TxOut = { address: string | null; private: boolean; amount: string | null };
export type Tx = {
  id: string;
  kind: 'reward' | 'public' | 'private';
  amount: string | null;
  time: number | null;
  mass: number | null;
  block: string | null;
  acceptedBy: string | null;
  accepted: boolean;
  /** not_accepted: the chain went past it (a reward whose block ended up beside the chain, a payment the chain refused) */
  status: 'accepted' | 'pending' | 'not_accepted';
  inputs: TxIn[];
  outputs: TxOut[];
  shielded: { actions: number; valueBalance: string } | null;
  fee: string | null;
  publicIn: string;
  publicOut: string;
  net?: string;
};
export type Block = BlockRow & {
  selectedParent: string | null;
  parents: string[];
  children: string[];
  merged: number;
  chain: boolean;
  transactions: Tx[];
  txCount: number;
};
export type AddressPage = { address: string; balance: string | null; txCount: number; transactions: Tx[] };
export type Live = { summary: Summary; blocks: BlockRow[]; txs: Tx[]; rewards: Tx[] };

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function get<T>(path: string): Promise<T> {
  const res = await fetch(path);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error || 'error');
  return body as T;
}

/** The live feed: the server pushes when something changed. The last value stays on screen while away. */
export function useLive(): Live | null {
  const [live, setLive] = useState<Live | null>(null);
  useEffect(() => {
    const source = new EventSource('/api/live');
    source.onmessage = (m) => { try { setLive(JSON.parse(m.data)); } catch { /* keep the last */ } };
    return () => source.close();
  }, []);
  return live;
}

/** Loads `path`; keeps the last value on screen while the next one loads. */
export function useGet<T>(path: string | null): { data: T | null; error: ApiError | null } {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: ApiError | null }>({ path: null, data: null, error: null });
  const current = useRef(path);
  current.current = path;
  useEffect(() => {
    if (!path) return;
    get<T>(path)
      .then((data) => { if (current.current === path) setState({ path, data, error: null }); })
      .catch((error) => { if (current.current === path) setState({ path, data: null, error: error instanceof ApiError ? error : new ApiError(0, 'offline') }); });
  }, [path]);
  return state.path === path ? { data: state.data, error: state.error } : { data: null, error: null };
}

/** One clock for every age on the page */
export function useNow(): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}
