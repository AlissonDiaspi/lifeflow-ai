'use client';
import Link from 'next/link';
export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <main id="main" className="session-loading">
      <h1>Algo interrompeu o fluxo.</h1>
      <p>Seus dados continuam no seu espaço. Tente carregar a página novamente.</p>
      <button className="button primary" onClick={reset}>
        Tentar novamente
      </button>
      <Link href="/app">Voltar ao painel</Link>
    </main>
  );
}
