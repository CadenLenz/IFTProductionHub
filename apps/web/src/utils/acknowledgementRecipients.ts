import type { Team, TechnicianLoginOption } from "../types/domain";

export function acknowledgementRecipientTeams(technicians: TechnicianLoginOption[]): Team[] {
  const teams = new Map<string, Team>();
  for (const technician of technicians) {
    for (const team of technician.teams ?? []) {
      if (team.active) teams.set(team.id, team);
    }
  }
  return [...teams.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export function addAcknowledgementTeamRecipients(
  selectedTechnicianIds: string[],
  technicians: TechnicianLoginOption[],
  teamId: string
): string[] {
  const selected = new Set(selectedTechnicianIds);
  for (const technician of technicians) {
    if (technician.teams?.some((team) => team.id === teamId)) selected.add(technician.id);
  }
  return [...selected];
}
