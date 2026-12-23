import { ArrowUpRight, Trophy } from 'lucide-react';
import Brand from '../common/Brand';

export default function AuthShell({ children, eyebrow, title, description }) {
  return (
    <main className="auth-background min-h-screen overflow-hidden bg-ink">
      <div className="mx-auto grid min-h-screen max-w-7xl items-center gap-12 px-5 py-8 sm:px-8 lg:grid-cols-[1fr_0.82fr] lg:gap-20 lg:px-12">
        <section className="hidden max-w-xl lg:block">
          <Brand />
          <div className="mt-24">
            <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-line bg-white/[0.03] px-4 py-2 text-xs font-semibold text-muted">
              <Trophy size={15} className="text-lime" /> MADE FOR EVERY CRICKET FAN
            </div>
            <p className="text-6xl font-black leading-[1.05] tracking-tight text-white xl:text-7xl">
              Every moment.<br />
              <span className="text-lime">Every boundary.</span>
            </p>
            <p className="mt-7 max-w-md text-lg leading-8 text-muted">
              Live scores, ball-by-ball updates, predictions and fan chat—all in one place.
            </p>
            <div className="mt-12 flex items-center gap-3 text-sm font-semibold text-white/70">
              <span className="grid h-9 w-9 place-items-center rounded-full border border-line"><ArrowUpRight size={16} /></span>
              Your match centre is ready
            </div>
          </div>
          <p className="mt-20 text-xs text-muted/70">A new home for the game we love.</p>
        </section>

        <section className="mx-auto w-full max-w-[470px]">
          <div className="mb-8 lg:hidden"><Brand /></div>
          <div className="rounded-3xl border border-line bg-panel/90 p-6 shadow-glow sm:p-9">
            <p className="mb-3 text-[11px] font-extrabold tracking-[0.25em] text-lime">{eyebrow}</p>
            <h1 className="text-3xl font-bold tracking-tight text-white">{title}</h1>
            <p className="mt-2 text-sm leading-6 text-muted">{description}</p>
            <div className="mt-8">{children}</div>
          </div>
          <p className="mt-6 text-center text-xs text-muted/70">Krikbuzz Live · For the love of cricket</p>
        </section>
      </div>
    </main>
  );
}
