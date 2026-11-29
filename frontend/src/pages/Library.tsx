import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, Plus } from 'lucide-react';
import Navigation from '@/components/Navigation';
import CatalogSectionTabs from '@/components/CatalogSectionTabs';
import PageHeader from '@/components/PageHeader';
import MovementsView from '@/components/library/MovementsView';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useCreateWorkoutPreset } from '@/hooks/useWorkoutPresets';
import { useCreateProgram, useLibrary } from '@/hooks/useLibrary';
import { emptyBuilder, buildScript } from '@/lib/programBuilder';
import type { LibraryBlock, LibraryProgram } from '@/types/library';

/** "New program", numbered past any you already have. */
const unusedName = (base: string, taken: string[]) => {
  const lower = new Set(taken.map((n) => n.toLowerCase()));
  if (!lower.has(base.toLowerCase())) return base;
  let n = 2;
  while (lower.has(`${base} ${n}`.toLowerCase())) n++;
  return `${base} ${n}`;
};

const Row = ({
  title,
  meta,
  tag,
  onOpen,
}: {
  title: string;
  meta: string;
  tag?: string;
  onOpen: () => void;
}) => (
  <Card className="card-hover">
    <button type="button" className="library-row" onClick={onOpen}>
      <div style={{ minWidth: 0 }}>
        <div className="library-row__title">{title}</div>
        <p className="library-row__meta">{meta}</p>
      </div>
      <div className="flex items-center" style={{ gap: 'var(--space-3)', flexShrink: 0 }}>
        {tag && <span className="library-row__tag">{tag}</span>}
        <ChevronRight style={{ width: '16px', height: '16px', color: 'var(--text-muted)' }} />
      </div>
    </button>
  </Card>
);

export type LibraryView = 'movements' | 'blocks' | 'programs';

const VIEWS: { view: LibraryView; label: string }[] = [
  { view: 'movements', label: 'Movements' },
  { view: 'blocks', label: 'Blocks' },
  { view: 'programs', label: 'Programs' },
];

/**
 * The second-level switch inside Library: movements, blocks, programs. Each
 * is its own route so it can be bookmarked; the Catalog tab above stays on
 * Library throughout.
 */
const LibrarySegments = ({ active }: { active: LibraryView }) => (
  <nav className="segmented animate-in" aria-label="Library">
    {VIEWS.map(({ view, label }) => (
      <Link
        key={view}
        to={`/library/${view}`}
        aria-current={view === active ? 'page' : undefined}
        className={`segmented__item ${view === active ? 'segmented__item--active' : ''}`}
      >
        {label}
      </Link>
    ))}
  </nav>
);

/**
 * The programs list: yours and built-in, and New program opening the builder
 * (plan 0022). A program is days and weeks - Upcoming generates the queue
 * from one. Built-in ones are read-only; duplicate one to edit it.
 */
const ProgramsView = () => {
  const navigate = useNavigate();
  const { data: library, isLoading } = useLibrary();
  const createProgram = useCreateProgram();
  const programs = library?.programs ?? [];

  const newProgram = async () => {
    const builder = emptyBuilder();
    const name = unusedName('New program', programs.filter((p) => p.source === 'mine').map((p) => p.name));
    const program = await createProgram.mutateAsync({ name, script: buildScript(builder), builder });
    navigate(`/library/programs/${program.doc_id}`, { state: { isNew: true } });
  };

  const openProgram = (p: LibraryProgram) =>
    navigate(p.source === 'mine' ? `/library/programs/${p.id}` : `/library/programs/builtin/${p.key}`);

  if (isLoading) return <Loading />;

  return (
    <section className="library-section">
      <div className="library-section__head">
        <p className="library-section__hint">Days and weeks. Generate one on Upcoming.</p>
        <Button size="sm" onClick={newProgram} disabled={createProgram.isPending}>
          <Plus style={{ width: '16px', height: '16px' }} />
          New program
        </Button>
      </div>
      <div className="library-list">
        {programs.map((p) => (
          <Row
            key={`${p.source}-${p.id ?? p.key}`}
            title={p.name}
            meta={
              p.source === 'mine'
                ? p.built
                  ? 'Built with the builder'
                  : 'Script'
                : (p.description ?? '')
            }
            tag={p.source === 'builtin' ? 'Built-in' : undefined}
            onOpen={() => openProgram(p)}
          />
        ))}
      </div>
    </section>
  );
};

/**
 * The blocks list: parts of a day, applied to one or pulled into a program
 * with a `[Block name]` line (plan 0022). Yours open the block editor at
 * /presets/:id; built-in ones are read-only.
 */
const BlocksView = () => {
  const navigate = useNavigate();
  const { data: library, isLoading } = useLibrary();
  const createBlock = useCreateWorkoutPreset();
  const blocks = library?.blocks ?? [];

  const newBlock = async () => {
    const block = await createBlock.mutateAsync(undefined);
    navigate(`/presets/${block.doc_id}`, { state: { isNew: true } });
  };

  const openBlock = (b: LibraryBlock) =>
    navigate(b.source === 'mine' ? `/presets/${b.id}` : `/library/blocks/${b.key}`);

  const sets = (n: number) => `${n} set${n !== 1 ? 's' : ''}`;

  if (isLoading) return <Loading />;

  return (
    <section className="library-section">
      <div className="library-section__head">
        <p className="library-section__hint">Part of a day. Apply one to a day, or add it to a program.</p>
        <Button size="sm" variant="secondary" onClick={newBlock} disabled={createBlock.isPending}>
          <Plus style={{ width: '16px', height: '16px' }} />
          New block
        </Button>
      </div>
      <div className="library-list">
        {blocks.map((b) => (
          <Row
            key={`${b.source}-${b.id ?? b.key}`}
            title={b.name}
            meta={sets(b.set_count)}
            tag={b.source === 'builtin' ? 'Built-in' : undefined}
            onOpen={() => openBlock(b)}
          />
        ))}
      </div>
    </section>
  );
};

const Loading = () => (
  <div className="text-center" style={{ padding: 'var(--space-16) 0' }}>
    <div className="loading-spinner inline-block" />
  </div>
);

/**
 * The library (plan 0022, reshaped by plan 0028): movements, blocks and
 * programs behind one Catalog tab, each a route of its own. Blocks and
 * programs are script, yours and built-in; movements are the exercise catalog.
 */
const Library = ({ view }: { view: LibraryView }) => (
  <>
    <Navigation />
    <div className="page">
      <div className="page__content">
        <PageHeader title="Library" />

        <CatalogSectionTabs />
        <LibrarySegments active={view} />

        {view === 'movements' && <MovementsView />}
        {view === 'blocks' && <BlocksView />}
        {view === 'programs' && <ProgramsView />}
      </div>
    </div>
  </>
);

export default Library;
