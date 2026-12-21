// FlightsMojo (FM-39): small pure helpers for the Distribute window.

export const FINISHED_STATES = ['done', 'failed'];

// Most tickets per agent: the server accepts 1 to this.
export const MAX_PER_AGENT = 1000;
export const MAX_PER_AGENT_STORAGE_KEY = 'fm.ticketDistribution.maxPerAgent';

// '' = no limit (null); a whole number from 1 to MAX_PER_AGENT; anything else = invalid (undefined).
export const parseMaxPerAgent = value => {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const number = Number(text);
  return Number.isInteger(number) && number >= 1 && number <= MAX_PER_AGENT
    ? number
    : undefined;
};

export const isFinished = status =>
  FINISHED_STATES.includes(status?.state || '');

export const processedCount = status =>
  (status?.moved || 0) + (status?.skipped || 0);

export const agentMatches = (agent, query) => {
  const needle = (query || '').trim().toLowerCase();
  if (!needle) return true;
  return (agent?.name || '').toLowerCase().includes(needle);
};

export const buildPreviewPayload = ({
  agentIds = [],
  inboxIds = [],
  teamId = null,
  includeSnoozed = false,
  maxPerAgent = '',
}) => ({
  agent_ids: [...agentIds],
  inbox_ids: [...inboxIds],
  team_id: teamId || null,
  include_snoozed: !!includeSnoozed,
  max_per_agent: parseMaxPerAgent(maxPerAgent) ?? null,
});

export const inboxNames = (ids = [], inboxes = []) => {
  const byId = new Map(inboxes.map(inbox => [inbox.id, inbox.name]));
  return ids.map(id => byId.get(id)).filter(Boolean);
};

// Rows for the preview table: picked agents first (in the server's order),
// then everyone who loses tickets, "unassigned" (id null) last.
export const previewRows = preview => {
  const picked = (preview?.agents || []).map(row => ({ ...row, picked: true }));
  const others = (preview?.others || [])
    .filter(row => row.before > 0)
    .map(row => ({ ...row, picked: false, incoming: 0 }));
  const sortedOthers = [
    ...others.filter(row => row.id !== null),
    ...others.filter(row => row.id === null),
  ];
  return [...picked, ...sortedOthers];
};
