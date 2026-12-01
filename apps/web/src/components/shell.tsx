'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useTheme } from 'next-themes';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Bell,
  Brain,
  CalendarDays,
  CheckCheck,
  CheckSquare2,
  ChevronRight,
  CircleHelp,
  Command,
  FileText,
  Home,
  Inbox,
  Layers3,
  LogOut,
  Menu,
  MessageCircle,
  Moon,
  Plug,
  Search,
  Settings2,
  ShieldCheck,
  Sun,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { Brand } from './brand';
import { useUser } from './providers';
import { IconButton, Modal, SearchBox } from './ui';
export const navigation: { title: string; href: string; icon: LucideIcon; group: string }[] = [
  { title: 'Visão geral', href: '/app', icon: Home, group: 'Seu espaço' },
  { title: 'Assistente', href: '/app/chat', icon: MessageCircle, group: 'Seu espaço' },
  { title: 'Caixa de entrada', href: '/app/emails', icon: Inbox, group: 'Seu espaço' },
  { title: 'Tarefas', href: '/app/tarefas', icon: CheckSquare2, group: 'Seu espaço' },
  { title: 'Calendário', href: '/app/calendario', icon: CalendarDays, group: 'Seu espaço' },
  { title: 'Documentos', href: '/app/documentos', icon: FileText, group: 'Conhecimento' },
  { title: 'Memórias', href: '/app/memorias', icon: Brain, group: 'Conhecimento' },
  { title: 'Rotinas', href: '/app/rotinas', icon: Layers3, group: 'Organização' },
  { title: 'Automações', href: '/app/automacoes', icon: Workflow, group: 'Organização' },
  { title: 'Aprovações', href: '/app/aprovacoes', icon: CheckCheck, group: 'Organização' },
  { title: 'Integrações', href: '/app/integracoes', icon: Plug, group: 'Preferências' },
  { title: 'Configurações', href: '/app/configuracoes', icon: Settings2, group: 'Preferências' },
];
export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const user = useUser();
  const cache = useQueryClient();
  const [mobile, setMobile] = useState(false);
  const [command, setCommand] = useState(false);
  const [search, setSearch] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);
  const { resolvedTheme, setTheme } = useTheme();
  const current =
    navigation.find((n) => n.href === pathname) ??
    navigation.find((n) => n.href !== '/app' && pathname.startsWith(n.href));
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommand((v) => !v);
      }
      if (e.key === 'Escape') setMobile(false);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
  useEffect(() => {
    setMobile(false);
  }, [pathname]);
  async function logout() {
    setLoggingOut(true);
    try {
      const r = await fetch('/api/auth/logout', { method: 'POST' });
      if (!r.ok) throw new Error('Não foi possível encerrar a sessão. Tente novamente.');
      cache.clear();
      router.replace('/login');
      router.refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLoggingOut(false);
    }
  }
  const sidebar = (
    <>
      <div className="sidebar-brand">
        <Brand />
        <span className="workspace-label">ESPAÇO PESSOAL</span>
      </div>
      <button className="quick-search" onClick={() => setCommand(true)}>
        <Search size={17} />
        <span>Ir para…</span>
        <kbd>⌘ K</kbd>
      </button>
      <nav aria-label="Navegação principal">
        {['Seu espaço', 'Conhecimento', 'Organização', 'Preferências'].map((group) => (
          <div className="nav-group" key={group}>
            <span className="nav-group-label">{group}</span>
            {navigation
              .filter((n) => n.group === group)
              .map(({ icon: Icon, title, href }) => (
                <Link
                  key={href}
                  href={href}
                  prefetch={false}
                  aria-current={pathname === href ? 'page' : undefined}
                  className={`nav-link ${pathname === href ? 'active' : ''}`}
                >
                  <Icon size={19} strokeWidth={1.7} />
                  <span>{title}</span>
                  {href === '/app/chat' && <span className="nav-tag">AI</span>}
                </Link>
              ))}
          </div>
        ))}
      </nav>
      <div className="sidebar-bottom">
        <Link href="/app/privacidade" className="privacy-link">
          <ShieldCheck size={17} />
          <span>Você está no controle</span>
        </Link>
        <div className="user-card">
          <span className="avatar">{user?.name.slice(0, 1).toUpperCase()}</span>
          <div>
            <strong>{user?.name}</strong>
            <small>Meu espaço pessoal</small>
          </div>
          <IconButton
            icon={LogOut}
            label="Sair da conta"
            disabled={loggingOut}
            onClick={() => void logout()}
          />
        </div>
      </div>
    </>
  );
  return (
    <div className="app-shell">
      <aside className="sidebar">{sidebar}</aside>
      <Modal
        open={mobile}
        onOpenChange={setMobile}
        title="Seu espaço"
        description="Navegue pelas áreas do LifeFlow."
      >
        <div className="mobile-navigation">{sidebar}</div>
      </Modal>
      <div className="app-body">
        <header className="topbar">
          <div className="breadcrumbs">
            <IconButton
              icon={Menu}
              label="Abrir navegação"
              className="mobile-menu"
              onClick={() => setMobile(true)}
            />
            <span className="breadcrumb-home">Meu espaço</span>
            <ChevronRight size={14} />
            <span>
              {current?.title ?? (pathname.endsWith('/onboarding') ? 'Boas-vindas' : 'Privacidade')}
            </span>
          </div>
          <div className="topbar-actions">
            <span className="local-mode">
              <ShieldCheck size={14} /> Espaço privado
            </span>
            <IconButton
              icon={resolvedTheme === 'dark' ? Sun : Moon}
              label="Alternar tema"
              onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
            />
            <Link href="/app/notificacoes" className="icon-button" aria-label="Notificações">
              <Bell size={19} />
            </Link>
            <button
              className="avatar small"
              onClick={() => router.push('/app/configuracoes')}
              aria-label="Minha conta"
            >
              {user?.name.slice(0, 1).toUpperCase()}
            </button>
          </div>
        </header>
        <main id="main" className="main-content" tabIndex={-1}>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={pathname}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
            >
              {children}
            </motion.div>
          </AnimatePresence>
        </main>
        <footer className="app-footer">
          <span>Uma coisa de cada vez. No seu ritmo.</span>
          <Link href="/app/privacidade">
            <CircleHelp size={14} /> Privacidade e controle
          </Link>
        </footer>
      </div>
      <Modal
        open={command}
        onOpenChange={setCommand}
        title="Aonde vamos?"
        description="Encontre uma área do seu espaço."
      >
        <SearchBox value={search} onChange={setSearch} placeholder="Tarefas, documentos, agenda…" />
        <div className="command-results">
          {navigation
            .filter((n) =>
              n.title.toLocaleLowerCase('pt-BR').includes(search.toLocaleLowerCase('pt-BR')),
            )
            .map(({ icon: Icon, title, href }) => (
              <button
                key={href}
                onClick={() => {
                  router.push(href);
                  setCommand(false);
                  setSearch('');
                }}
              >
                <Icon size={19} />
                <span>{title}</span>
                <Command size={13} />
              </button>
            ))}
          {!navigation.some((n) =>
            n.title.toLocaleLowerCase('pt-BR').includes(search.toLocaleLowerCase('pt-BR')),
          ) && <p className="muted">Nenhuma área encontrada.</p>}
        </div>
      </Modal>
    </div>
  );
}
