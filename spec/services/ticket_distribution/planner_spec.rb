require 'rails_helper'

RSpec.describe TicketDistribution::Planner do
  let(:now) { Time.zone.parse('2026-11-05 10:00') }

  def ticket(id, inbox: 1, assignee: nil, priority: nil, active: nil)
    created = now - id.minutes
    described_class::Ticket.new(id: id, inbox_id: inbox, assignee_id: assignee, priority: priority,
                                created_at: created, last_activity_at: active || created)
  end

  def plan(tickets, agents, members: { 1 => agents }, admins: [], limits: {})
    described_class.new(tickets: tickets, agent_ids: agents, members_by_inbox: members, admin_ids: admins, limits: limits).perform
  end

  it 'splits unassigned tickets equally' do
    tickets = (1..9).map { |id| ticket(id) }
    result = plan(tickets, [10, 20, 30])

    expect(result.counts).to eq(10 => 3, 20 => 3, 30 => 3)
    expect(result.moves(tickets).size).to eq(9)
    expect(result.unplaceable).to be_empty
  end

  it 'gives the extra tickets of an uneven split to agents who already hold more (fewer moves)' do
    tickets = [ticket(1, assignee: 30), ticket(2, assignee: 30), ticket(3), ticket(4), ticket(5)]
    result = plan(tickets, [10, 20, 30])

    expect(result.counts.values.sort).to eq([1, 2, 2])
    expect(result.counts[30]).to eq(2)
    expect(result.moves(tickets).map(&:first)).to contain_exactly(3, 4, 5)
  end

  it 'keeps tickets with a picked agent up to their share and moves only the surplus' do
    tickets = (1..8).map { |id| ticket(id, assignee: 10, active: now - id.hours) } + (9..12).map { |id| ticket(id) }
    result = plan(tickets, [10, 20])

    expect(result.counts).to eq(10 => 6, 20 => 6)
    moves = result.moves(tickets)
    expect(moves.size).to eq(6)
    # the agent keeps the six with the most recent activity (ids 1..6); 7 and 8 move
    expect(moves.select { |move| move[1] == 10 }.map(&:first)).to contain_exactly(7, 8)
  end

  it 'takes every ticket away from agents who were not picked' do
    tickets = (1..4).map { |id| ticket(id, assignee: 99) }
    result = plan(tickets, [10, 20])

    expect(result.counts).to eq(10 => 2, 20 => 2)
    expect(result.moves(tickets).map { |move| move[1] }.uniq).to eq([99])
  end

  it 'never gives a ticket to an agent who is not in its inbox, and leaves tickets nobody can open alone' do
    tickets = [ticket(1, inbox: 1), ticket(2, inbox: 1), ticket(3, inbox: 2), ticket(4, inbox: 3, assignee: 99)]
    result = plan(tickets, [10, 20], members: { 1 => [10, 20], 2 => [20] })

    expect(result.owners[3]).to eq(20)
    expect(result.unplaceable.map(&:id)).to eq([4])
    expect(result.owners).not_to have_key(4)
    expect(result.counts).to eq(10 => 2, 20 => 1).or eq(10 => 1, 20 => 2)
  end

  it 'lets an administrator receive tickets from any inbox' do
    tickets = [ticket(1, inbox: 5), ticket(2, inbox: 5)]
    result = plan(tickets, [10, 20], members: {}, admins: [20])

    expect(result.counts).to eq(10 => 0, 20 => 2)
    expect(result.unplaceable).to be_empty
  end

  it 'evens out when inbox membership forces an uneven first pass' do
    # inbox 2 only agent 10 can open; the rest can go anywhere
    tickets = (1..4).map { |id| ticket(id, inbox: 2) } + (5..10).map { |id| ticket(id, inbox: 1, assignee: 10) }
    result = plan(tickets, [10, 20], members: { 1 => [10, 20], 2 => [10] })

    expect(result.counts).to eq(10 => 5, 20 => 5)
    expect(tickets.first(4).map { |t| result.owners[t.id] }.uniq).to eq([10])
  end

  it 'spreads urgent tickets across agents instead of giving them to one' do
    tickets = (1..4).map { |id| ticket(id, priority: 'urgent') } + (5..8).map { |id| ticket(id, priority: 'low') }
    result = plan(tickets, [10, 20])

    urgent_owners = tickets.first(4).map { |t| result.owners[t.id] }
    expect(urgent_owners.tally).to eq(10 => 2, 20 => 2)
  end

  # FlightsMojo (FM-39 update): most tickets per agent.
  context 'with a most-tickets-per-agent limit' do
    def owners_of(result, tickets)
      tickets.map { |t| result.owners[t.id] }
    end

    it 'gives nobody more than their limit; urgent then oldest go first and the rest wait unchanged' do
      # created_at = now - id minutes, so a higher id is older
      tickets = [ticket(1, priority: 'urgent'), ticket(2, priority: 'urgent')] + (3..10).map { |id| ticket(id) }
      result = plan(tickets, [10, 20], limits: { 10 => 3, 20 => 3 })

      expect(result.counts).to eq(10 => 3, 20 => 3)
      expect(result.owners.keys).to contain_exactly(1, 2, 7, 8, 9, 10)
      expect(result.waiting.map(&:id)).to contain_exactly(3, 4, 5, 6)
      expect(result.moves(tickets).map(&:first)).to contain_exactly(1, 2, 7, 8, 9, 10)
    end

    it 'uses each agent own room (the limit minus what they hold elsewhere)' do
      tickets = (1..6).map { |id| ticket(id) }
      result = plan(tickets, [10, 20], limits: { 10 => 1, 20 => 3 })

      expect(result.counts).to eq(10 => 1, 20 => 3)
      expect(result.waiting.size).to eq(2)
    end

    it 'gives nothing to an agent with no room and leaves the tickets they hold with them' do
      tickets = [ticket(1, assignee: 10), ticket(2, assignee: 10), ticket(3)]
      result = plan(tickets, [10, 20], limits: { 10 => 0, 20 => 1 })

      expect(result.counts).to eq(10 => 0, 20 => 1)
      expect(result.waiting.size).to eq(2)
      expect(result.moves(tickets).size).to eq(1)
      expect(result.waiting.map(&:id)).to contain_exactly(1, 2)
    end

    it 'passes an agent over the limit their extra tickets to agents with room; what does not fit stays with them' do
      tickets = (1..5).map { |id| ticket(id, assignee: 10, active: now - id.hours) }
      result = plan(tickets, [10, 20], limits: { 10 => 2, 20 => 2 })

      expect(result.counts).to eq(10 => 2, 20 => 2)
      expect(result.owners.values_at(1, 2)).to eq([10, 10]) # keeps the two with the latest activity
      expect(result.moves(tickets).map { |move| move[1..] }).to all(eq([10, 20]))
      expect(result.waiting.map(&:assignee_id)).to eq([10])
    end

    it 'passes a ticket along so a waiting one only a full agent can open still gets placed' do
      # agent 10 opens inboxes 1 and 2, agent 20 only inbox 2. The inbox-2 tickets are urgent, so the
      # one-pass hand-out gives one of them to 10 and leaves an inbox-1 ticket waiting while 20 has room.
      tickets = [ticket(1, inbox: 2, priority: 'urgent'), ticket(2, inbox: 2, priority: 'urgent'),
                 ticket(3, inbox: 1), ticket(4, inbox: 1)]
      result = plan(tickets, [10, 20], members: { 1 => [10], 2 => [10, 20] }, limits: { 10 => 2, 20 => 2 })

      expect(result.waiting).to be_empty
      expect(owners_of(result, tickets)).to eq([20, 20, 10, 10])
    end

    it 'never goes over the limit when evening out' do
      tickets = (1..4).map { |id| ticket(id, inbox: 2) } + (5..10).map { |id| ticket(id, inbox: 1, assignee: 10) }
      result = plan(tickets, [10, 20], members: { 1 => [10, 20], 2 => [10] }, limits: { 10 => 6, 20 => 3 })

      expect(result.counts[10]).to be <= 6
      expect(result.counts[20]).to be <= 3
      expect(result.counts.values.sum + result.waiting.size).to eq(10)
      expect(result.waiting.size).to eq(1)
    end

    it 'plans exactly as without a limit when the limit is never reached' do
      tickets = (1..8).map { |id| ticket(id, assignee: id.even? ? 10 : nil, priority: id == 3 ? 'urgent' : nil) }
      unlimited = plan(tickets, [10, 20, 30])
      roomy = plan(tickets, [10, 20, 30], limits: { 10 => 100, 20 => 100, 30 => 100 })

      expect(roomy.counts).to eq(unlimited.counts)
      expect(roomy.waiting).to be_empty
      expect(roomy.moves(tickets).size).to eq(unlimited.moves(tickets).size)
    end
  end

  it 'returns no moves when nothing can be placed' do
    tickets = [ticket(1, inbox: 7)]
    result = plan(tickets, [10], members: {})

    expect(result.moves(tickets)).to be_empty
    expect(result.unplaceable.size).to eq(1)
  end
end
