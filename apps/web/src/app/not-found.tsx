import Link from 'next/link';
export default function NotFound() {
  return (
    <main id="main" className="session-loading">
      <span className="eyebrow">ESSE CAMINHO NÃO EXISTE</span>
      <h1>Vamos encontrar seu fluxo.</h1>
      <p>A página que você procura não está aqui.</p>
      <Link href="/app" className="button primary">
        Voltar ao meu espaço
      </Link>
    </main>
  );
}
