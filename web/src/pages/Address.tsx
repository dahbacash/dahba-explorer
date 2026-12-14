import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { get, useGet, useNow, type AddressPage, type Tx } from '../api';
import { grouped, int } from '../format';
import { Globe, Shield } from '../icons';
import { CopyButton, Failed, Title, TxRow } from '../ui';

export default function AddressView() {
  const { address = '' } = useParams();
  const { data, error } = useGet<AddressPage>(`/api/address/${address}`);
  const now = useNow();
  const [older, setOlder] = useState<Tx[]>([]);
  useEffect(() => setOlder([]), [address]);
  const shown = [...(data?.transactions ?? []), ...older];
  const last = shown[shown.length - 1];
  const more = async () => {
    if (!last?.time) return;
    const next = await get<AddressPage>(`/api/address/${address}?before=${last.time}`).catch(() => null);
    if (next) setOlder((o) => [...o, ...next.transactions]);
  };
  if (error?.message === 'private') {
    return (
      <>
        <Title icon={<Shield />}>Private address</Title>
        <p className="id mono">{address}<CopyButton text={address} /></p>
      </>
    );
  }
  if (error) return <Failed error={error} />;
  return (
    <>
      <Title icon={<Globe />}>Address</Title>
      <p className="id mono">{address}<CopyButton text={address} /></p>
      <div className="balance">
        <div className="label">Balance</div>
        <div className="figure num">{data?.balance != null ? grouped(data.balance) : ' '} <span className="unit">DAH</span></div>
      </div>
      <div className="head"><h2>Transactions</h2><span className="count num">{data ? int(data.txCount) : ''}</span></div>
      <ul className="list">{shown.map((t) => <TxRow key={t.id} tx={t} now={now} />)}</ul>
      {data && shown.length < data.txCount ? <button type="button" className="more" onClick={more}>More</button> : null}
    </>
  );
}
