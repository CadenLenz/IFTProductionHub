import assert from "node:assert/strict";
import test from "node:test";
import type { Team, TechnicianLoginOption } from "../types/domain";
import { acknowledgementRecipientTeams, addAcknowledgementTeamRecipients } from "./acknowledgementRecipients";

const mechanical: Team = { id: "mech", name: "Mechanical", normalizedName: "mechanical", jobType: "Mechanical", active: true, createdAt: "", updatedAt: "" };
const electrical: Team = { id: "elec", name: "Electrical", normalizedName: "electrical", jobType: "Electrical", active: true, createdAt: "", updatedAt: "" };
const technicians: TechnicianLoginOption[] = [
  { id: "m1", displayLabel: "Mech One", disambiguationLabel: null, teams: [mechanical] },
  { id: "m2", displayLabel: "Mech Two", disambiguationLabel: null, teams: [mechanical] },
  { id: "e1", displayLabel: "Elec One", disambiguationLabel: null, teams: [electrical] },
  { id: "other", displayLabel: "Other", disambiguationLabel: null, teams: [] }
];

test("team selection adds all team members without removing an individually selected technician", () => {
  assert.deepEqual(addAcknowledgementTeamRecipients(["other"], technicians, "mech"), ["other", "m1", "m2"]);
});

test("available acknowledgement teams are unique and sorted", () => {
  assert.deepEqual(acknowledgementRecipientTeams(technicians).map((team) => team.id), ["elec", "mech"]);
});
