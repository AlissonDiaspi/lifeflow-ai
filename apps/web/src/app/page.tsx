import Link from 'next/link';
import {
  CalendarDays,
  Check,
  CheckSquare2,
  FileText,
  Inbox,
  Layers3,
  MessageCircle,
  ShieldCheck,
  Sparkles,
  Workflow,
} from 'lucide-react';
import { Brand } from '@/components/brand';
export default function Landing() {
  return (
    <div className="landing">
      <header className="landing-nav">
        <Brand />
        <nav aria-label="Navegação pública">
          <a href="#possibilidades">O que você pode fazer</a>
          <a href="#controle">Seu controle</a>
          <Link href="/login">Entrar</Link>
          <Link href="/cadastro" className="button primary">
            Criar meu espaço
          </Link>
        </nav>
      </header>
      <main id="main">
        <section className="landing-hero">
          <div className="landing-copy">
            <span className="pill">
              <Sparkles size={15} /> Menos ruído. Mais intenção.
            </span>
            <h1>
              Sua vida tem
              <br />
              muitas abas.
              <br />
              <em>Encontre seu fluxo.</em>
            </h1>
            <p>
              E-mails, tarefas, documentos e agenda em um espaço que conecta o que importa. Para
              você ter mais clareza — e mais tempo para viver.
            </p>
            <div className="hero-actions">
              <Link href="/cadastro" className="button primary large">
                Começar a organizar
              </Link>
              <Link href="/login" className="button secondary large">
                Já tenho uma conta
              </Link>
            </div>
            <div className="hero-note">
              <ShieldCheck size={16} /> Suas ações passam por você. Sempre.
            </div>
          </div>
          <div className="flow-art" aria-label="E-mails, tarefas e agenda conectados em um espaço">
            <div className="art-grid" />
            <div className="orbit orbit-one" />
            <div className="orbit orbit-two" />
            <div className="flow-core">
              <Layers3 size={58} strokeWidth={1.2} />
              <span>seu espaço</span>
            </div>
            <div className="floating-card float-mail">
              <span className="art-icon blue">
                <Inbox size={23} />
              </span>
              <div>
                <strong>O que merece atenção</strong>
                <small>Sua caixa de entrada, com clareza</small>
              </div>
              <Check size={18} />
            </div>
            <div className="floating-card float-task">
              <span className="art-icon green">
                <CheckSquare2 size={23} />
              </span>
              <div>
                <strong>Uma coisa de cada vez</strong>
                <small>Prioridades que fazem sentido</small>
              </div>
            </div>
            <div className="floating-card float-calendar">
              <span className="art-icon amber">
                <CalendarDays size={23} />
              </span>
              <div>
                <strong>Espaço para o que importa</strong>
                <small>Seus compromissos conectados</small>
              </div>
            </div>
            <span className="art-label">TUDO CONECTADO. VOCÊ NO CENTRO.</span>
          </div>
        </section>
        <section id="possibilidades" className="landing-features">
          <div className="section-intro">
            <span className="eyebrow">MENOS FRICÇÃO, MAIS FLUXO</span>
            <h2>
              Um lugar para juntar
              <br />
              as peças do seu dia.
            </h2>
          </div>
          <div className="feature-grid">
            {[
              {
                icon: Inbox,
                title: 'Uma caixa de entrada com foco',
                text: 'Encontre mensagens, acompanhe pendências e revise rascunhos antes de enviar.',
                color: 'blue',
              },
              {
                icon: CheckSquare2,
                title: 'Planos que saem do papel',
                text: 'Tarefas, prazos, subtarefas e rotinas para transformar intenção em ação.',
                color: 'green',
              },
              {
                icon: FileText,
                title: 'Conhecimento que fica perto',
                text: 'Seus documentos e memórias organizados, com busca e referências.',
                color: 'violet',
              },
              {
                icon: CalendarDays,
                title: 'Tempo visto com clareza',
                text: 'Conecte o Google Calendar e revise cada alteração antes de aplicá-la.',
                color: 'amber',
              },
              {
                icon: Workflow,
                title: 'Rotinas com menos esforço',
                text: 'Defina regras, acompanhe execuções e decida o que pode acontecer.',
                color: 'rose',
              },
              {
                icon: MessageCircle,
                title: 'Um assistente com contexto',
                text: 'Converse com seu espaço quando houver uma modalidade de IA compatível com seus dados.',
                color: 'teal',
              },
            ].map(({ icon: Icon, title, text, color }) => (
              <article key={title}>
                <span className={`art-icon ${color}`}>
                  <Icon size={25} strokeWidth={1.6} />
                </span>
                <h3>{title}</h3>
                <p>{text}</p>
              </article>
            ))}
          </div>
        </section>
        <section id="controle" className="control-section">
          <div>
            <ShieldCheck size={36} strokeWidth={1.3} />
            <h2>
              Organização com autonomia.
              <br />
              <em>A decisão continua sua.</em>
            </h2>
          </div>
          <div>
            <p>
              Você escolhe o que conectar, quais memórias guardar e quais ações aprovar. Envio de
              e-mails e alterações na agenda exigem confirmação.
            </p>
            <p>
              Na modalidade gratuita do Gemini, conteúdo privado não é encaminhado à IA. Seu espaço
              local continua disponível.
            </p>
            <Link href="/cadastro" className="button primary">
              Criar meu espaço
            </Link>
          </div>
        </section>
      </main>
      <footer className="landing-footer">
        <Brand />
        <p>Mais clareza para o dia. Mais espaço para você.</p>
        <Link href="/login">Acessar minha conta</Link>
      </footer>
    </div>
  );
}
