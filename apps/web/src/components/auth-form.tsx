'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Eye, EyeOff, Layers3, ShieldCheck, Check } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { Brand } from './brand';
import { Button, Field, IconButton } from './ui';
import { responseError } from '@/lib/api';
const schema = z.object({
  name: z.string().max(100).optional(),
  email: z.email('Informe um e-mail válido.').max(254),
  password: z.string().min(1, 'Informe sua senha.').max(128),
});
type Fields = z.infer<typeof schema>;
export function AuthForm({ register: registering = false }: { register?: boolean }) {
  const router = useRouter();
  const cache = useQueryClient();
  const [visible, setVisible] = useState(false);
  const [failure, setFailure] = useState('');
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
    setError,
  } = useForm<Fields>({ resolver: zodResolver(schema) });
  async function submit(values: Fields) {
    setFailure('');
    if (registering && (!values.name || values.name.trim().length < 2)) {
      setError('name', { message: 'Use pelo menos dois caracteres.' });
      return;
    }
    if (
      registering &&
      (values.password.length < 12 ||
        !/[A-Z]/.test(values.password) ||
        !/[a-z]/.test(values.password) ||
        !/[0-9]/.test(values.password))
    ) {
      setError('password', {
        message: 'Use 12 ou mais caracteres, com maiúscula, minúscula e número.',
      });
      return;
    }
    try {
      if (registering) {
        const registered = await fetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(values),
        });
        if (!registered.ok) throw await responseError(registered);
      }
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: values.email, password: values.password }),
      });
      if (!response.ok) throw await responseError(response);
      cache.clear();
      router.replace(registering ? '/app/onboarding' : '/app');
      router.refresh();
    } catch (error) {
      setFailure((error as Error).message);
    }
  }
  return (
    <div className="auth-layout">
      <aside className="auth-art">
        <Brand />
        <div>
          <span className="eyebrow">SEU PRÓXIMO DIA COMEÇA AQUI</span>
          <h2>
            Uma vida cheia.
            <br />
            <em>Um espaço mais leve.</em>
          </h2>
          <p>Junte o que está espalhado. Encontre o que merece sua atenção.</p>
          <div className="auth-flow">
            <Layers3 size={72} strokeWidth={1} />
            <span className="auth-orbit" />
          </div>
        </div>
        <span className="auth-art-footer">
          <ShieldCheck size={17} /> Você no controle do seu espaço.
        </span>
      </aside>
      <main id="main" className="auth-main">
        <div className="auth-mobile-brand">
          <Brand />
        </div>
        <div className="auth-form">
          <span className="eyebrow">LIFEFLOW AI</span>
          <h1>{registering ? 'Abra espaço para você.' : 'Bom ter você de volta.'}</h1>
          <p>
            {registering
              ? 'Crie sua conta e comece a conectar seu dia.'
              : 'Entre para continuar de onde parou.'}
          </p>
          <form onSubmit={handleSubmit(submit)} noValidate>
            {registering && (
              <Field label="Como podemos chamar você?" error={errors.name?.message}>
                <input
                  {...register('name')}
                  autoComplete="name"
                  maxLength={100}
                  placeholder="Seu nome"
                  aria-invalid={!!errors.name}
                />
              </Field>
            )}
            <Field label="E-mail" error={errors.email?.message}>
              <input
                {...register('email')}
                type="email"
                autoComplete="email"
                maxLength={254}
                placeholder="voce@exemplo.com"
                aria-invalid={!!errors.email}
              />
            </Field>
            <Field
              label="Senha"
              error={errors.password?.message}
              hint={
                registering
                  ? '12 ou mais caracteres, com maiúscula, minúscula e número.'
                  : undefined
              }
            >
              <span className="password-input">
                <input
                  {...register('password')}
                  type={visible ? 'text' : 'password'}
                  autoComplete={registering ? 'new-password' : 'current-password'}
                  maxLength={128}
                  placeholder={registering ? 'Crie uma senha segura' : 'Sua senha'}
                  aria-invalid={!!errors.password}
                />
                <IconButton
                  type="button"
                  icon={visible ? EyeOff : Eye}
                  label={visible ? 'Ocultar senha' : 'Mostrar senha'}
                  onClick={() => setVisible((v) => !v)}
                />
              </span>
            </Field>
            {failure && (
              <p role="alert" className="form-error">
                {failure}
              </p>
            )}
            <Button type="submit" busy={isSubmitting} className="full-width large">
              {registering ? 'Criar minha conta' : 'Entrar no meu espaço'}
            </Button>
          </form>
          <p className="auth-switch">
            {registering ? 'Já tem uma conta?' : 'Ainda não tem uma conta?'}{' '}
            <Link href={registering ? '/login' : '/cadastro'}>
              {registering ? 'Entrar' : 'Criar conta'}
            </Link>
          </p>
          <div className="auth-security">
            <Check size={15} /> Sessão protegida. Sem tokens no armazenamento do navegador.
          </div>
        </div>
        <Link href="/" className="back-home">
          Voltar ao início
        </Link>
      </main>
    </div>
  );
}
