'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ShieldCheck } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
export default function DeletedAccount() {
  const [receipt, setReceipt] = useState('');
  const cache = useQueryClient();
  useEffect(() => {
    cache.clear();
    try {
      setReceipt(sessionStorage.getItem('lf-deletion-receipt') ?? '');
    } catch {
      /* Receipt is optional. */
    }
  }, [cache]);
  return (
    <main id="main" className="session-loading">
      <ShieldCheck size={42} color="var(--accent)" />
      <h1>Exclusão solicitada.</h1>
      <p>
        Seu acesso foi desativado. Após um período de segurança, o LifeFlow vai excluir seus dados,
        arquivos e histórico em segundo plano.
      </p>
      {receipt && (
        <p style={{ fontSize: '.875rem', overflowWrap: 'anywhere' }}>Referência: {receipt}</p>
      )}
      <p style={{ fontSize: '.875rem' }}>
        Mensagens enviadas e eventos no Google não são apagados. Você também pode revisar as
        permissões nas configurações da sua conta Google.
      </p>
      <Link href="/login" className="button primary">
        Voltar ao login
      </Link>
    </main>
  );
}
