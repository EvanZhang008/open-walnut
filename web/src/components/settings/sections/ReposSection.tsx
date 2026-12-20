import { useState, useMemo, useCallback } from 'react';
import { SettingsSection } from '../SettingsSection';
import { EmptyState, LoadingState, UnavailableState } from '@/components/common/EmptyState';
import { useRepositories } from '@/hooks/useRepositories';
import { RepoCard } from '@/components/repositories/RepoCard';
import { RepoForm } from '@/components/repositories/RepoForm';
import { RepoDetail } from '@/components/repositories/RepoDetail';
import { useConfirm } from '@/hooks/useConfirm';
import type { RepoSummary } from '@/api/repositories';
import { ICON_PLUS } from '@/components/common/Icons';

const REPOS_DESCRIPTION = 'Repositories Walnut knows about: what each one is, its tech stack, and where it lives on this machine.';

export function ReposSection() {
  const { repos, loading, error, save, remove, refresh } = useRepositories();
  const confirm = useConfirm();
  const [search, setSearch] = useState('');
  // The open repo is held by SLUG, never as a captured RepoSummary: a saved
  // rename updated `repos` but left a stale object here, so the detail heading
  // and description stayed on the pre-edit values while the body refreshed.
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [editingSlug, setEditingSlug] = useState<string | null>(null);

  const selected = useMemo(
    () => (selectedSlug ? repos.find((r) => r.slug === selectedSlug) ?? null : null),
    [repos, selectedSlug],
  );

  const filtered = useMemo(() => {
    if (!search.trim()) return repos;
    const q = search.toLowerCase();
    return repos.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.slug.toLowerCase().includes(q) ||
        r.description.toLowerCase().includes(q) ||
        r.tech_stack.toLowerCase().includes(q),
    );
  }, [repos, search]);

  const handleCreate = useCallback(() => {
    setSelectedSlug(null);
    setEditingSlug(null);
    setShowForm(true);
  }, []);

  const handleEdit = useCallback((slug: string) => {
    setEditingSlug(slug);
    setShowForm(true);
  }, []);

  const handleSave = useCallback(async (slug: string, content: string) => {
    await save(slug, content);
    setShowForm(false);
    setEditingSlug(null);
  }, [save]);

  const handleDelete = useCallback(async (slug: string) => {
    if (!(await confirm({ title: `Delete repository “${slug}”?`, confirmLabel: 'Delete', danger: true }))) return;
    try {
      await remove(slug);
      setSelectedSlug((current) => (current === slug ? null : current));
    } catch {
      // useRepositories.refresh() handles re-fetching; error is transient
    }
  }, [remove, confirm]);

  const handleSelect = useCallback((repo: RepoSummary) => {
    setSelectedSlug(repo.slug);
    setShowForm(false);
  }, []);

  const handleBack = useCallback(() => {
    setShowForm(false);
    setEditingSlug(null);
    setSelectedSlug(null);
  }, []);

  // Every state — loading, error, the add form, one repo's detail, the list —
  // renders in the SAME shell, so switching between them no longer changes the
  // card's width or its header.
  if (loading) {
    return (
      <SettingsSection id="repositories" title="Repositories" description={REPOS_DESCRIPTION}>
        <LoadingState title="Loading repositories..." />
      </SettingsSection>
    );
  }
  if (error) {
    return (
      <SettingsSection id="repositories" title="Repositories" description={REPOS_DESCRIPTION}>
        <UnavailableState title="Couldn't load repositories" detail={error} onRetry={() => { void refresh(); }} />
      </SettingsSection>
    );
  }

  if (showForm) {
    return (
      <SettingsSection id="repositories" title="Repositories" description={REPOS_DESCRIPTION}>
        <RepoForm
          editSlug={editingSlug}
          onSave={handleSave}
          onCancel={handleBack}
        />
      </SettingsSection>
    );
  }

  if (selected) {
    return (
      <SettingsSection id="repositories" title="Repositories" description={REPOS_DESCRIPTION}>
        <RepoDetail
          repo={selected}
          onBack={handleBack}
          onEdit={() => handleEdit(selected.slug)}
          onDelete={() => handleDelete(selected.slug)}
        />
      </SettingsSection>
    );
  }

  return (
    <SettingsSection
      id="repositories"
      title="Repositories"
      description={REPOS_DESCRIPTION}
      actions={(
        <button className="btn btn-primary" onClick={handleCreate}>
          {ICON_PLUS}
          Add repository
        </button>
      )}
    >
      <div className="repos-search-row">
        <input
          data-no-draft="search"
          className="repos-search-input"
          type="text"
          placeholder="Search repositories..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <span className="repos-count">{filtered.length} {filtered.length === 1 ? 'repo' : 'repos'}</span>
      </div>

      {filtered.length === 0 ? (
        repos.length === 0
          ? <EmptyState title="No repositories yet" hint="Add one to tell Walnut what it is and where it lives." action={{ label: 'Add repository', onClick: handleCreate }} />
          : <EmptyState title={`No repositories match “${search.trim()}”`} action={{ label: 'Clear search', onClick: () => setSearch('') }} />
      ) : (
        <div className="repos-grid">
          {filtered.map((repo) => (
            <RepoCard
              key={repo.slug}
              repo={repo}
              onClick={() => handleSelect(repo)}
              onEdit={() => handleEdit(repo.slug)}
              onDelete={() => handleDelete(repo.slug)}
            />
          ))}
        </div>
      )}
    </SettingsSection>
  );
}
