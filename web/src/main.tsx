import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import './styles.css';
import Home from './pages/Home';
import BlockPage from './pages/Block';
import TxPage from './pages/Tx';
import AddressView from './pages/Address';
import { Footer, Missing, SearchBox } from './ui';
import { useGet, type Summary } from './api';

function Shell() {
  const { data } = useGet<Summary>('/api/summary');
  const net = data && data.network !== 'mainnet' ? data.network : null;
  return (
    <>
      <header className="top">
        <Link to="/" className="brand">
          <img src="/logo.svg" alt="" width="30" height="30" />
          <img className="wordmark" src="/wordmark.svg" alt="Dahba" width="99" height="18" />
          <span className={`net${net ? '' : ' off'}`}>{net ?? ''}</span>
        </Link>
        <SearchBox />
      </header>
      <main>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/block/:hash" element={<BlockPage />} />
          <Route path="/tx/:id" element={<TxPage />} />
          <Route path="/address/:address" element={<AddressView />} />
          <Route path="*" element={<Missing />} />
        </Routes>
      </main>
      <Footer />
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Shell />
    </BrowserRouter>
  </StrictMode>,
);
