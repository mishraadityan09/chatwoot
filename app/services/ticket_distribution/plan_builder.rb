# FlightsMojo (FM-39): loads the tickets and agents for a distribution, asks the
# Planner who gets what and turns the answer into the preview the administrator
# sees. Nothing is changed here; ApplyJob carries the moves out after Confirm.
class TicketDistribution::PlanBuilder
  MAX_TICKETS = 5000
  MAX_PER_AGENT = 1000
  INVALID_LIMIT = "Most tickets per agent must be a whole number from 1 to #{MAX_PER_AGENT}".freeze

  class InvalidRequest < StandardError; end

  # filters: { inbox_ids: [], team_id: nil, include_snoozed: false, max_per_agent: nil }
  def initialize(account:, agent_ids:, filters: {})
    @account = account
    @agent_ids = Array(agent_ids).map(&:to_i).uniq
    @inbox_ids = Array(filters[:inbox_ids]).map(&:to_i).uniq
    @team_id = filters[:team_id].presence&.to_i
    @include_snoozed = ActiveModel::Type::Boolean.new.cast(filters[:include_snoozed]) || false
    @max_per_agent_param = filters[:max_per_agent]
  end

  def perform
    validate!
    tickets = load_tickets
    @members = members_by_inbox(tickets)
    result = TicketDistribution::Planner.new(tickets: tickets, agent_ids: picked_ids, members_by_inbox: @members,
                                             admin_ids: admin_ids, limits: limits).perform
    build_preview(tickets, result)
  end

  def statuses
    @include_snoozed ? %w[open snoozed] : %w[open]
  end

  private

  def validate!
    raise InvalidRequest, 'Pick at least one agent' if @agent_ids.empty?
    raise InvalidRequest, 'Some of the picked agents are not in this account' if picked_users.size != @agent_ids.size
    raise InvalidRequest, 'Unknown inbox' if @inbox_ids.any? && @account.inboxes.where(id: @inbox_ids).count != @inbox_ids.size
    raise InvalidRequest, 'Unknown team' if @team_id && !@account.teams.exists?(id: @team_id)

    max_per_agent
  end

  # Most tickets per agent: empty = no limit; otherwise a whole number from 1 to MAX_PER_AGENT.
  def max_per_agent
    return @max_per_agent if defined?(@max_per_agent)

    raw = @max_per_agent_param.to_s.strip
    return @max_per_agent = nil if raw.empty?

    number = Integer(raw, 10, exception: false)
    raise InvalidRequest, INVALID_LIMIT unless number&.between?(1, MAX_PER_AGENT)

    @max_per_agent = number
  end

  # How many tickets of this pool each picked agent may end up with: the limit minus the
  # tickets of the same statuses they already hold elsewhere (other inboxes or teams).
  def limits
    return {} unless max_per_agent

    picked_ids.index_with { |agent_id| [max_per_agent - held_elsewhere.fetch(agent_id, 0), 0].max }
  end

  def held_elsewhere
    @held_elsewhere ||= begin
      everywhere = @account.conversations.where(status: statuses, assignee_id: @agent_ids).group(:assignee_id).count
      in_pool = scope.where(assignee_id: @agent_ids).group(:assignee_id).count
      everywhere.to_h { |agent_id, count| [agent_id, count - in_pool.fetch(agent_id, 0)] }
    end
  end

  def picked_users
    @picked_users ||= @account.account_users.where(user_id: @agent_ids).includes(:user).to_a
  end

  # Keep the order the administrator sees (by the name shown) so ties are stable.
  def picked_ids
    @picked_ids ||= picked_users.sort_by { |account_user| [account_user.user.available_name.to_s.downcase, account_user.user_id] }
                                .map(&:user_id)
  end

  def admin_ids
    picked_users.select(&:administrator?).map(&:user_id)
  end

  def scope
    conversations = @account.conversations.where(status: statuses, assignee_agent_bot_id: nil)
    conversations = conversations.where(inbox_id: @inbox_ids) if @inbox_ids.any?
    conversations = conversations.where(team_id: @team_id) if @team_id
    conversations
  end

  TICKET_COLUMNS = %i[id inbox_id assignee_id priority created_at last_activity_at].freeze

  def load_tickets
    rows = scope.reorder(:id).limit(MAX_TICKETS + 1).pluck(*TICKET_COLUMNS)
    raise InvalidRequest, "More than #{MAX_TICKETS} tickets match. Narrow it down by inbox or team." if rows.size > MAX_TICKETS

    rows.map do |row|
      attributes = TICKET_COLUMNS.zip(row).to_h
      attributes[:last_activity_at] ||= attributes[:created_at]
      TicketDistribution::Planner::Ticket.new(**attributes)
    end
  end

  def members_by_inbox(tickets)
    inbox_ids = tickets.map(&:inbox_id).uniq
    InboxMember.where(inbox_id: inbox_ids, user_id: @agent_ids).pluck(:inbox_id, :user_id)
               .group_by(&:first).transform_values { |pairs| pairs.map(&:last) }
  end

  def build_preview(tickets, result)
    moves = moves_freeing_room_first(result.moves(tickets))
    {
      ticket_count: tickets.size,
      moves: moves,
      max_per_agent: max_per_agent,
      unassigned_before: tickets.count { |ticket| ticket.assignee_id.nil? },
      agents: picked_summary(tickets, result, moves),
      others: others_summary(tickets, moves),
      unplaceable: unplaceable_summary(result.unplaceable),
      waiting: waiting_summary(result.waiting),
      auto_assignment_inbox_ids: auto_assignment_inbox_ids,
      statuses: statuses
    }
  end

  def picked_summary(tickets, result, moves)
    users = picked_users.index_by(&:user_id)
    counts = summary_counts(tickets, result, moves)
    picked_ids.map { |agent_id| picked_row(users[agent_id], tickets, result, counts) }
  end

  # Per agent id: tickets held now, tickets that stay where they are (nobody picked can open
  # them, or nobody has room), and tickets moving in and out.
  def summary_counts(tickets, result, moves)
    { held: tickets.map(&:assignee_id).tally, staying: (result.unplaceable + result.waiting).map(&:assignee_id).tally,
      incoming: moves.map(&:last).tally, outgoing: moves.map(&:second).tally }
  end

  def picked_row(account_user, tickets, result, counts)
    agent_id = account_user.user_id
    {
      id: agent_id,
      name: account_user.user.available_name,
      role: account_user.role,
      before: counts[:held].fetch(agent_id, 0),
      after: result.counts[agent_id] + counts[:staying].fetch(agent_id, 0),
      incoming: counts[:incoming].fetch(agent_id, 0),
      outgoing: counts[:outgoing].fetch(agent_id, 0),
      can_take: can_take(account_user, tickets),
      elsewhere: (held_elsewhere.fetch(agent_id, 0) if max_per_agent)
    }
  end

  # How many of these tickets the agent could open at all (0 = not in any of their inboxes).
  def can_take(account_user, tickets)
    return tickets.size if account_user.administrator?

    tickets.count { |ticket| (@members[ticket.inbox_id] || []).include?(account_user.user_id) }
  end

  # Agents who were not picked but hold tickets in the pool, plus "unassigned".
  def others_summary(tickets, moves)
    holder_ids = tickets.map(&:assignee_id).uniq - picked_ids
    names = User.where(id: holder_ids.compact).pluck(:id, :name).to_h
    rows = holder_ids.map do |holder_id|
      before = tickets.count { |ticket| ticket.assignee_id == holder_id }
      outgoing = moves.count { |move| move[1] == holder_id }
      { id: holder_id, name: holder_id ? names[holder_id] : nil, before: before, after: before - outgoing, outgoing: outgoing }
    end
    rows.sort_by { |row| [-row[:before], row[:name].to_s] }
  end

  # With a limit, an agent can both give tickets away and receive others. Their outgoing moves
  # run first, so the apply job's limit re-check never sees them above it in between.
  def moves_freeing_room_first(moves)
    receivers = moves.to_set { |move| move[2] }
    moves.each_with_index.sort_by { |move, index| [receivers.include?(move[1]) ? 0 : 1, index] }.map(&:first)
  end

  # Tickets left as they are because everyone who could take them is at the limit.
  def waiting_summary(tickets)
    picked = picked_ids.to_set
    {
      count: tickets.size,
      unassigned: tickets.count { |ticket| ticket.assignee_id.nil? },
      with_picked: tickets.count { |ticket| picked.include?(ticket.assignee_id) },
      with_others: tickets.count { |ticket| ticket.assignee_id && picked.exclude?(ticket.assignee_id) }
    }
  end

  def unplaceable_summary(tickets)
    names = @account.inboxes.where(id: tickets.map(&:inbox_id).uniq).pluck(:id, :name).to_h
    rows = tickets.group_by(&:inbox_id).map do |inbox_id, list|
      { inbox_id: inbox_id, inbox_name: names[inbox_id], count: list.size }
    end
    rows.sort_by { |row| -row[:count] }
  end

  # Inboxes this distribution covers (all of them when none was chosen) that still
  # auto-assign new tickets; the administrator may switch that off on Confirm.
  def auto_assignment_inbox_ids
    inboxes = @inbox_ids.any? ? @account.inboxes.where(id: @inbox_ids) : @account.inboxes
    inboxes.where(enable_auto_assignment: true).order(:id).pluck(:id)
  end
end
