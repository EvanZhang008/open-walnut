import { useState, useMemo, useCallback } from 'react';
import { usePersistentState, oneOf } from '@/hooks/usePersistentState';
import { useAgents } from '@/hooks/useAgents';
import { AgentCard } from '@/components/agents/AgentCard';
import { AgentForm } from '@/components/agents/AgentForm';
import { EmptyState, LoadingState, UnavailableState } from '@/components/common/EmptyState';
import { NewKey, PageHeader } from '@/components/common/PageHeader';
import { ICON_ROBOT } from '@/components/common/Icons';
import { Chip, ChipGroup } from '@/components/controls';
import type { AgentDefinition, CreateAgentInput, UpdateAgentInput } from '@/api/agents';
import '@/styles/header-fit.css';
import { CardPage } from '@/components/common/CardPage';

type FilterTab = 'all' | 'builtin' | 'config';

// 'config' agents are the ones the user made (kept in their config), so the tab says Custom.
const FILTER_LABEL: Record<FilterTab, string> = { all: 'All', builtin: 'Built-in', config: 'Custom' };

// Home chat (console) agents show in the home chat switcher; everything else runs in the background.
// 'general' is always a console agent regardless of its flag.
const isConsoleAgent = (a: AgentDefinition) => a.id === 'general' || a.console === true;

export function AgentsPage() {
  const { agents, loading, error, refetch, create, update, remove } = useAgents();
  const [filter, setFilter] = usePersistentState<FilterTab>(
    'walnut-agents-page-filter', 'all', oneOf(['all', 'builtin', 'config']),
  );
  const [showForm, setShowForm] = useState(false);
  const [editingAgent, setEditingAgent] = useState<AgentDefinition | undefined>(undefined);
  const [cloningFrom, setCloningFrom] = useState<AgentDefinition | undefined>(undefined);

  const isBuiltinOrOverride = (a: AgentDefinition) => a.source === 'builtin' || !!a.overrides_builtin;
  const isConfigOnly = (a: AgentDefinition) => a.source === 'config' && !a.overrides_builtin;

  const filtered = useMemo(() => {
    if (filter === 'all') return agents;
    if (filter === 'builtin') return agents.filter(isBuiltinOrOverride);
    return agents.filter(isConfigOnly);
  }, [agents, filter]);

  // Split the (already filtered) list into console vs background sections.
  const consoleAgents = useMemo(() => filtered.filter(isConsoleAgent), [filtered]);
  const backgroundAgents = useMemo(() => filtered.filter((a) => !isConsoleAgent(a)), [filtered]);

  const counts = useMemo(() => ({
    all: agents.length,
    builtin: agents.filter(isBuiltinOrOverride).length,
    config: agents.filter(isConfigOnly).length,
  }), [agents]);

  const handleSave = useCallback(async (input: CreateAgentInput | UpdateAgentInput) => {
    if (editingAgent) {
      await update(editingAgent.id, input as UpdateAgentInput);
    } else {
      await create(input as CreateAgentInput);
    }
    setShowForm(false);
    setEditingAgent(undefined);
    setCloningFrom(undefined);
  }, [editingAgent, create, update]);

  const handleEdit = useCallback((agent: AgentDefinition) => {
    setEditingAgent(agent);
    setCloningFrom(undefined);
    setShowForm(true);
  }, []);

  const handleClone = useCallback((agent: AgentDefinition) => {
    setEditingAgent(undefined);
    setCloningFrom(agent);
    setShowForm(true);
  }, []);

  const handleCancel = useCallback(() => {
    setShowForm(false);
    setEditingAgent(undefined);
    setCloningFrom(undefined);
  }, []);

  const handleDelete = useCallback(async (id: string) => {
    await remove(id);
  }, [remove]);

  const handleReset = useCallback(async (id: string) => {
    await remove(id);
  }, [remove]);

  if (loading) return <CardPage><LoadingState size="pane" title="Loading agents…" /></CardPage>;
  if (error) return <CardPage><UnavailableState size="pane" title="Couldn't load agents" detail={error} onRetry={refetch} /></CardPage>;

  return (
    <CardPage>
      <PageHeader
        title="Agents"
        subtitle="Agents you chat with on Home and agents that run in the background: edit their prompts or make your own."
        action={!showForm && (
          <NewKey label="New agent" onClick={() => { setEditingAgent(undefined); setCloningFrom(undefined); setShowForm(true); }} />
        )}
      />

      {showForm && (
        <div className="mb-4">
          <AgentForm
            agent={editingAgent}
            cloneFrom={cloningFrom}
            onSave={handleSave}
            onCancel={handleCancel}
          />
        </div>
      )}

      <ChipGroup className="agent-filter-chips" role="group" aria-label="Show">
        {(['all', 'builtin', 'config'] as const).map((tab) => (
          <Chip
            key={tab}
            pressed={filter === tab}
            count={counts[tab]}
            onClick={() => setFilter(tab)}
          >
            {FILTER_LABEL[tab]}
          </Chip>
        ))}
      </ChipGroup>

      {filtered.length === 0 ? (
        filter === 'all'
          ? <EmptyState size="pane" icon={ICON_ROBOT} title="No agents defined yet" hint="Create an agent to define specialized AI assistants." />
          : <EmptyState size="pane" icon={ICON_ROBOT} title={`No ${FILTER_LABEL[filter].toLowerCase()} agents`} action={{ label: 'Show all agents', onClick: () => setFilter('all') }} />
      ) : (
        <>
          {renderAgentSection('Home chat agents', 'you can pick these in the Home chat', consoleAgents)}
          {renderAgentSection('Background agents', 'run on their own, not in the Home chat', backgroundAgents)}
        </>
      )}
    </CardPage>
  );

  // Render a labeled section of agent cards; hides itself when the group is empty.
  function renderAgentSection(title: string, subtitle: string, group: AgentDefinition[]) {
    if (group.length === 0) return null;
    return (
      <section className="agent-section">
        <div className="agent-section-header">
          <h2 className="section-title agent-section-title">{title}</h2>
          <span className="agent-section-subtitle">{subtitle}</span>
        </div>
        <div className="agent-list">
          {group.map((agent) => (
            <AgentCard
              key={agent.id}
              agent={agent}
              onEdit={handleEdit}
              onClone={handleClone}
              onDelete={handleDelete}
              onReset={handleReset}
            />
          ))}
        </div>
      </section>
    );
  }
}
