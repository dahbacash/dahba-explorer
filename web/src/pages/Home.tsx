import { useState } from 'react';
import { useLive, useNow } from '../api';
import { compact, grouped, hashrate, int } from '../format';
import { BlockRowView, Field, List, TxRow } from '../ui';

const ROWS = 10;
const PICK = 'dahba.explorer.rewards';
const read = () => { try { return localStorage.getItem(PICK) === '1'; } catch { return false; } };

export default function Home() {
  const live = useLive();
  const now = useNow();
  const [rewards, setRewards] = useState(read);
  const s = live?.summary;
  const txs = (rewards ? live?.rewards : live?.txs) ?? [];
  const toggle = () => {
    const next = !rewards;
    setRewards(next);
    try { localStorage.setItem(PICK, next ? '1' : '0'); } catch { /* private window */ }
  };
  return (
    <>
      <section className="hero">
        <div className="supply">
          <div className="label">Supply</div>
          <div className="figure num">{s ? grouped(s.supply.circulating, 0) : ' '} <span className="unit">DAH</span></div>
          <div className="bar"><i style={{ width: `${s ? Math.min(100, s.supply.percent) : 0}%` }} /></div>
          <div className="barends num"><span>{s ? `${s.supply.percent.toFixed(2)}%` : ' '}</span><span>{s ? grouped(s.supply.max, 0) : ''}</span></div>
        </div>
        <dl className="fields">
          <Field label="Blocks"><span className="num">{s ? int(s.blocks) : ''}</span></Field>
          <Field label="Hashrate"><span className="num">{s ? hashrate(s.hashrate) : ''}</span></Field>
          <Field label="Difficulty"><span className="num">{s ? compact(s.difficulty) : ''}</span></Field>
          <Field label="Reward"><span className="num">{s ? grouped(s.reward.perBlock) : ''} <span className="unit">DAH / block</span></span></Field>
        </dl>
      </section>

      <div className="cols">
        <section>
          <div className="head"><h2>Blocks</h2></div>
          <List rows={ROWS}>{(live?.blocks ?? []).map((b) => <BlockRowView key={b.hash} block={b} now={now} />)}</List>
        </section>
        <section>
          <div className="head">
            <h2>Transactions</h2>
            <label className="switch" title="Show the coins miners earn for each block">
              <span>Mining rewards</span>
              <input type="checkbox" role="switch" checked={rewards} onChange={toggle} />
              <i />
            </label>
          </div>
          <List rows={ROWS} empty={live && !rewards ? 'No payments yet' : undefined}>{txs.map((t) => <TxRow key={t.id} tx={t} now={now} />)}</List>
        </section>
      </div>
    </>
  );
}
