import { Link, useParams } from 'react-router-dom';
import { useGet, useNow, type Block } from '../api';
import { age, int, short, when } from '../format';
import { Cube } from '../icons';
import { CopyButton, Failed, Field, Title, TxRow } from '../ui';

const Hashes = ({ list }: { list: string[] }) => (
  <span className="hashes">{list.map((h) => <Link key={h} className="mono link" to={`/block/${h}`}>{short(h)}</Link>)}</span>
);

export default function BlockPage() {
  const { hash = '' } = useParams();
  const { data: b, error } = useGet<Block>(`/api/block/${hash}`);
  const now = useNow();
  if (error) return <Failed error={error} />;
  return (
    <>
      <Title icon={<Cube />}>Block</Title>
      <p className="id mono">{hash}<CopyButton text={hash} /></p>
      <dl className="fields wide">
        <Field label="Time">{b ? <>{when(b.time)} <span className="unit">{age(b.time, now)}</span></> : ''}</Field>
        <Field label="Blue score"><span className="num">{b ? int(b.blueScore) : ''}</span></Field>
        <Field label="Parents">{b ? <Hashes list={b.parents} /> : ''}</Field>
        <Field label="Children">{b ? <Hashes list={b.children} /> : ''}</Field>
      </dl>
      <div className="head"><h2>Transactions</h2><span className="count num">{b ? int(b.txCount) : ''}</span></div>
      <ul className="list">{(b?.transactions ?? []).map((t) => <TxRow key={t.id} tx={t} now={now} block={hash} />)}</ul>
    </>
  );
}
