import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useGet, useNow, type Tx } from '../api';
import { age, short, when } from '../format';
import { Arrow, Check, Spark } from '../icons';
import { AddressLink, CopyButton, Dah, Failed, Field, KindIcon, Private, Title } from '../ui';
import type { ReactNode } from 'react';

const Side = ({ children }: { children: ReactNode }) => <ul className="side">{children}</ul>;
const Line = ({ who, amount }: { who: ReactNode; amount?: ReactNode }) => <li><span className="who">{who}</span><span className="amt">{amount}</span></li>;

function Flow({ tx }: { tx: Tx }) {
  const vb = tx.shielded ? BigInt(tx.shielded.valueBalance) : 0n;
  const from: ReactNode[] = tx.inputs.map((i, n) => (
    <Line key={n} who={i.address ? <AddressLink address={i.address} /> : <span className="mono">{short(i.tx)}:{i.index}</span>} amount={<Dah sompi={i.amount} />} />
  ));
  const to: ReactNode[] = tx.outputs.map((o, n) => (
    <Line key={n} who={o.address ? <AddressLink address={o.address} /> : <Private />} amount={<Dah sompi={o.amount} />} />
  ));
  if (tx.kind === 'reward') from.push(<Line key="r" who={<span className="private"><Spark /> Reward</span>} />);
  if (tx.kind === 'private') {
    // what leaves the pool is public (vb > 0), what enters it is public (vb < 0); the rest stays private
    if (vb > 0n) from.push(<Line key="p" who={<Private />} amount={tx.outputs.length ? <Dah sompi={vb} /> : undefined} />);
    else if (!tx.inputs.length) from.push(<Line key="p" who={<Private />} />);
    if (vb < 0n) to.push(<Line key="p" who={<Private />} amount={<Dah sompi={-vb} />} />);
    else if (!tx.outputs.length || vb === 0n) to.push(<Line key="p" who={<Private />} />);
  }
  return (
    <div className="flow">
      <Side>{from}</Side>
      <span className="arrow"><Arrow /></span>
      <Side>{to}</Side>
    </div>
  );
}

function Status({ tx }: { tx: Tx }) {
  if (tx.status === 'accepted') return <span className="ok"><Check /> Accepted</span>;
  if (tx.status === 'pending') return <span className="unit">Pending</span>;
  return <span className="unit" title={tx.kind === 'reward' ? 'Its block is not on the main chain' : 'No block on the main chain accepted it'}>Not accepted</span>;
}

export default function TxPage() {
  const { id = '' } = useParams();
  // A link from a block's page names the block: an old reward is read out of it (see TxRow)
  const block = useSearchParams()[0].get('block');
  const { data: tx, error } = useGet<Tx>(`/api/tx/${id}${block && /^[0-9a-f]{64}$/i.test(block) ? `?block=${block}` : ''}`);
  const now = useNow();
  if (error) return <Failed error={error} />;
  return (
    <>
      <Title icon={tx ? <KindIcon kind={tx.kind} /> : null}>Transaction</Title>
      <p className="id mono">{id}<CopyButton text={id} /></p>
      <div className={`flowbox${tx?.status === 'not_accepted' ? ' off' : ''}`}>{tx ? <Flow tx={tx} /> : null}</div>
      <dl className="fields wide">
        <Field label="Status">{tx ? <Status tx={tx} /> : ''}</Field>
        <Field label="Time">{tx ? <>{when(tx.time)} <span className="unit">{age(tx.time, now)}</span></> : ''}</Field>
        <Field label="Fee">{tx ? (tx.kind === 'reward' ? <span className="unit">None</span> : <Dah sompi={tx.fee} />) : ''}</Field>
        <Field label="Block">{tx?.block ? <Link className="mono link" to={`/block/${tx.block}`}>{short(tx.block)}</Link> : ''}</Field>
      </dl>
    </>
  );
}
