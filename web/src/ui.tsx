import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { get, type BlockRow, type Tx } from './api';
import { age, dah, short, shortAddress, when } from './format';
import { Check, Copy, Cube, Discord, GitHub, Globe, Search, Shield, Spark, XMark } from './icons';

export function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className={`copy${done ? ' done' : ''}`}
      aria-label="Copy"
      onClick={() => {
        navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setDone(false), 1200);
        });
      }}
    >
      {done ? <Check /> : <Copy />}
    </button>
  );
}

export const Private = ({ amount }: { amount?: ReactNode }) => (
  <span className="private"><Shield /> Private{amount ? <span className="amt">{amount}</span> : null}</span>
);

export function AddressLink({ address, full }: { address: string; full?: boolean }) {
  return (
    <span className="withcopy">
      <Link className="mono link" to={`/address/${address}`} title={address}>{full ? address : shortAddress(address)}</Link>
      <CopyButton text={address} />
    </span>
  );
}

export const Dah = ({ sompi, places = 8, sign }: { sompi: string | bigint | null; places?: number; sign?: boolean }) => {
  if (sompi == null) return null;
  const v = BigInt(sompi);
  return <span className="num">{sign && v > 0n ? '+' : ''}{dah(v, places)} <span className="unit">DAH</span></span>;
};

export function KindIcon({ kind }: { kind: Tx['kind'] }) {
  if (kind === 'reward') return <span className="kind reward" title="Reward"><Spark /></span>;
  if (kind === 'private') return <span className="kind priv" title="Private"><Shield /></span>;
  return <span className="kind pub" title="Public"><Globe /></span>;
}

/** What a transaction shows as its amount in a list: the public part, or "Private" */
function listAmount(tx: Tx): ReactNode {
  if (tx.net != null) {
    const v = BigInt(tx.net);
    return <span className={v > 0n ? 'up' : v < 0n ? 'down' : ''}><Dah sompi={v} places={4} sign /></span>;
  }
  return tx.amount == null ? <Private /> : <Dah sompi={tx.amount} places={4} />;
}

/**
 * `block`: the block whose page the row is on. The link carries it, so that a reward the database
 * no longer keeps can still be opened: it is read out of that block.
 */
export function TxRow({ tx, now, block }: { tx: Tx; now: number; block?: string }) {
  // An amount that never moved (its transaction was not accepted) is struck through
  const off = tx.status === 'not_accepted';
  return (
    <li className="row">
      <KindIcon kind={tx.kind} />
      <Link className="mono link" to={`/tx/${tx.id}${block ? `?block=${block}` : ''}`}>{short(tx.id)}</Link>
      <span className={`mid${off ? ' off' : ''}`} title={off ? 'Not accepted' : undefined}>{listAmount(tx)}</span>
      <time className="age" title={when(tx.time)}>{age(tx.time, now)}</time>
    </li>
  );
}

export function BlockRowView({ block, now }: { block: BlockRow; now: number }) {
  return (
    <li className="row">
      <span className="kind"><Cube /></span>
      <Link className="mono link" to={`/block/${block.hash}`}>{short(block.hash)}</Link>
      <span className="mid num">{block.txs} <span className="unit">tx</span></span>
      <time className="age" title={when(block.time)}>{age(block.time, now)}</time>
    </li>
  );
}

/** A list that always has `rows` lines, so nothing below it moves */
export function List({ rows, children, empty }: { rows: number; children: ReactNode[]; empty?: string }) {
  // A list with nothing in it says so on its first line (`empty`), instead of standing blank
  const note = empty && !children.length ? <li className="row none" key="none">{empty}</li> : null;
  const blanks = Math.max(0, rows - children.length - (note ? 1 : 0));
  return (
    <ul className="list">
      {children}
      {note}
      {Array.from({ length: blanks }, (_, i) => <li className="row blank" key={`b${i}`} aria-hidden />)}
    </ul>
  );
}

export function SearchBox() {
  const [text, setText] = useState('');
  const [missed, setMissed] = useState(false);
  const navigate = useNavigate();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const q = text.trim();
    if (!q) return;
    try {
      const hit = await get<{ type: string; value?: string }>(`/api/search?q=${encodeURIComponent(q)}`);
      if (hit.type === 'block') navigate(`/block/${hit.value}`);
      else if (hit.type === 'tx') navigate(`/tx/${hit.value}`);
      else if (hit.type === 'address') navigate(`/address/${hit.value}`);
      else if (hit.type === 'private') navigate(`/address/${q.toLowerCase()}`);
      else { setMissed(true); return; }
      setText('');
    } catch { setMissed(true); }
  };
  return (
    <form className={`search${missed ? ' missed' : ''}`} onSubmit={submit} role="search" onAnimationEnd={() => setMissed(false)}>
      <Search />
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Block, transaction or address"
        aria-label="Search"
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
      />
    </form>
  );
}

export const Title = ({ icon, children }: { icon?: ReactNode; children: ReactNode }) => (
  <h1 className="title">{icon}{children}</h1>
);

export const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="field"><dt>{label}</dt><dd>{children}</dd></div>
);

export const Missing = ({ text = 'Not found' }: { text?: string }) => <p className="missing">{text}</p>;

/** In place of a page that failed to load: not found, or (the node or the database did not answer) not readable at the moment */
export const Failed = ({ error }: { error: { status: number } }) => <Missing text={error.status === 404 || error.status === 400 ? undefined : 'Not available right now'} />;

/** The same foot as dahba.cash: where to find Dahba, its pages, the terms and the privacy policy */
const SITE = 'https://dahba.cash';
const FOOT_LINKS: [string, string][] = [
  ['Website', `${SITE}/`],
  ['Wallets', `${SITE}/#wallets`],
  ['Chart', `${SITE}/chart`],
  ['Nodes', `${SITE}/nodes`],
  ['Download', `${SITE}/download`],
  ['Whitepaper', `${SITE}/whitepaper`],
  ['Faucet', `${SITE}/faucet`],
  ['Terms of Service', `${SITE}/tos`],
  ['Privacy Policy', `${SITE}/privacy`],
];

export const Footer = () => (
  <footer className="foot">
    <a className="foot-brand" href={`${SITE}/`}>
      <img src="/logo.svg" alt="" width="36" height="36" />
      <img className="wordmark" src="/wordmark.svg" alt="Dahba" width="121" height="22" />
    </a>
    <div className="social">
      <a href="https://x.com/dahbacash" target="_blank" rel="noreferrer" aria-label="Dahba on X" title="X"><XMark /></a>
      <a href={`${SITE}/discord`} target="_blank" rel="noreferrer" aria-label="Dahba on Discord" title="Discord"><Discord /></a>
      <a href="https://github.com/dahbacash" target="_blank" rel="noreferrer" aria-label="Dahba on GitHub" title="GitHub"><GitHub /></a>
    </div>
    <nav className="foot-links" aria-label="More">
      {FOOT_LINKS.map(([name, to]) => <a key={name} href={to}>{name}</a>)}
    </nav>
    <a className="foot-mail" href="mailto:contact@dahba.cash">contact@dahba.cash</a>
    <p className="fine">Dahba is open-source software and an independent project. It is not affiliated with Kaspa, Zcash, Monero, Litecoin, Bitcoin or Bitcoin Cash. Nothing on this page is financial advice.</p>
  </footer>
);
