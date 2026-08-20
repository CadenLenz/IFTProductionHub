import { useEffect, useState } from "react";
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from "@mui/material";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { MultiSelector } from "@astryxdesign/core/MultiSelector";
import { DataTableShell, EmptyState, PageContent, PageHeader, PageLayout, PageToolbar, StatusBadge } from "../components/PageLayout";
import type { Team, UserAccount } from "../types/domain";
import { api } from "../services/api";
import { formatDate, formatDateTime } from "../utils/dateFormat";

function roleLabel(role: UserAccount["role"]) {
  const labels: Record<UserAccount["role"], string> = {
    technician: "Technician",
    core_technician: "CORE Technician",
    engineer: "Engineer",
    qc: "QC",
    production_manager: "Production Manager",
    administrator: "Engineer"
  };
  return labels[role] ?? role;
}

function userSearchText(user: UserAccount) {
  const userTeams = Array.isArray(user.teams) ? user.teams : [];
  return [
    user.displayName,
    user.email ?? "",
    user.disambiguationLabel ?? "",
    roleLabel(user.role),
    ...userTeams.map((team) => team.name),
    "cloudflare access",
    user.active ? "active" : "disabled"
  ].join(" ").toLowerCase();
}

export function ManageUsers() {
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [newUserEmail, setNewUserEmail] = useState("");
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<UserAccount["role"] | "all">("all");
  const [addUserOpen, setAddUserOpen] = useState(false);
  const [newUserRole, setNewUserRole] = useState<Exclude<UserAccount["role"], "administrator">>("technician");
  const [detailTarget, setDetailTarget] = useState<UserAccount | null>(null);
  const [editTarget, setEditTarget] = useState<UserAccount | null>(null);
  const [editDisplayName, setEditDisplayName] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [teamsOpen, setTeamsOpen] = useState(false);
  const [newTeamName, setNewTeamName] = useState("");
  const [deleteTeamTarget, setDeleteTeamTarget] = useState<Team | null>(null);

  async function load() {
    const [nextUsers, nextTeams] = await Promise.all([api.listUsers(), api.listTeams()]);
    setUsers(nextUsers);
    setTeams(nextTeams);
  }

  useEffect(() => {
    void load().catch((err) => setError(err instanceof Error ? err.message : "Unable To Load Users."));
  }, []);

  async function addTechnician() {
    setError("");
    setMessage("");
    try {
      await api.createTechnician({ displayName, email: newUserEmail, role: newUserRole === "core_technician" || newUserRole === "qc" ? newUserRole : "technician" });
      setDisplayName("");
      setNewUserEmail("");
      await load();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable To Add Technician.");
      return false;
    }
  }

  async function addEngineer() {
    setError("");
    setMessage("");
    try {
      await api.addEngineer({ displayName, email: newUserEmail });
      setDisplayName("");
      setNewUserEmail("");
      await load();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable To Add Engineer.");
      return false;
    }
  }

  async function addProductionManager() {
    setError("");
    setMessage("");
    try {
      await api.addProductionManager({ displayName, email: newUserEmail });
      setDisplayName("");
      setNewUserEmail("");
      await load();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable To Add Production Manager.");
      return false;
    }
  }

  async function addUser() {
    if (["technician", "core_technician", "qc"].includes(newUserRole)) {
      if (await addTechnician()) setAddUserOpen(false);
      return;
    }
    const added = newUserRole === "engineer" ? await addEngineer() : await addProductionManager();
    if (added) setAddUserOpen(false);
  }

  async function update(user: UserAccount, input: Parameters<typeof api.updateUser>[1]) {
    if ((input.active === false || input.role) && !window.confirm(`Apply This Account Change For ${user.displayName}?`)) return;
    await api.updateUser(user.id, input);
    await load();
  }

  function openEdit(user: UserAccount) {
    setEditTarget(user);
    setEditDisplayName(user.displayName);
    setEditEmail(user.email ?? "");
  }

  async function saveEdit() {
    if (!editTarget || !editDisplayName.trim() || !editEmail.trim()) return;
    try {
      await api.updateUser(editTarget.id, { displayName: editDisplayName, email: editEmail });
      setEditTarget(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable To Update Account.");
    }
  }

  async function deleteAccount(user: UserAccount) {
    setError("");
    const label = user.email ? `${user.displayName} (${user.email})` : user.displayName;
    if (!window.confirm(`Permanently delete ${label}? The account and its associated time data cannot be restored.`)) return;
    try {
      await api.deleteUser(user.id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable To Delete Account.");
    }
  }

  async function saveUserTeams(user: UserAccount, teamIds: string[]) {
    try {
      await api.setUserTeams(user.id, teamIds);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update teams.");
      await load();
    }
  }

  async function createTeam() {
    if (!newTeamName.trim()) return;
    try {
      await api.createTeam(newTeamName);
      setNewTeamName("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create team.");
    }
  }

  async function updateTeam(team: Team, name: string) {
    try {
      await api.updateTeam(team.id, { name });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update team.");
    }
  }

  async function deleteTeam() {
    if (!deleteTeamTarget) return;
    try {
      await api.deleteTeam(deleteTeamTarget.id);
      setDeleteTeamTarget(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to delete team.");
      setDeleteTeamTarget(null);
    }
  }

  const normalizedSearch = search.trim().toLowerCase();
  const visibleUsers = users
    .filter((user) => roleFilter === "all" || user.role === roleFilter)
    .filter((user) => {
      if (!normalizedSearch) return true;
      return userSearchText(user).includes(normalizedSearch);
    });
  return (
    <PageLayout>
      <PageHeader title="Technicians" />
      <PageContent>
      {message && <Alert severity="success" onClose={() => setMessage("")}>{message}</Alert>}
      {error && <Alert severity="error" onClose={() => setError("")}>{error}</Alert>}
      <PageToolbar>
        <div className="users-toolbar">
        <TextField className="users-search" size="small" label="Search Users" value={search} onChange={(event) => setSearch(event.target.value)} />
        <TextField className="users-role-filter" select size="small" label="Role" value={roleFilter} onChange={(event) => setRoleFilter(event.target.value as UserAccount["role"] | "all")}>
          <MenuItem value="all">All roles</MenuItem>
          <MenuItem value="technician">Technician</MenuItem>
          <MenuItem value="core_technician">CORE Technician</MenuItem>
          <MenuItem value="engineer">Engineer</MenuItem>
          <MenuItem value="qc">QC</MenuItem>
          <MenuItem value="production_manager">Production Manager</MenuItem>
        </TextField>
        {search.trim() && <Button variant="outlined" onClick={() => setSearch("")}>Clear</Button>}
        <Button variant="outlined" onClick={() => setTeamsOpen(true)}>Manage Teams</Button>
        <Button className="users-add-button" onClick={() => setAddUserOpen(true)}>Add User</Button>
        </div>
      </PageToolbar>
      <DataTableShell>
      <TableContainer>
        <Table className="users-table" size="small" aria-label="Technicians">
          <colgroup>
            <col className="users-col-name" />
            <col className="users-col-email" />
            <col className="users-col-role" />
            <col className="users-col-teams" />
            <col className="users-col-status" />
            <col className="users-col-actions" />
          </colgroup>
          <TableHead>
            <TableRow>
              <TableCell>Display Name</TableCell>
              <TableCell>Email</TableCell>
              <TableCell>Role</TableCell>
              <TableCell>Teams</TableCell>
              <TableCell>Status</TableCell>
              <TableCell align="right">Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {visibleUsers.map((user) => (
              <TableRow key={user.id}>
                <TableCell>
                  <div className="users-name-cell">
                    <span className="users-primary-text" title={user.displayName}>{user.displayName}{user.disambiguationLabel ? ` (${user.disambiguationLabel})` : ""}</span>
                    {user.owner && <span className="users-secondary-text">Owner</span>}
                  </div>
                </TableCell>
                <TableCell><span className="users-email" title={user.email ?? ""}>{user.email ?? "-"}</span></TableCell>
                <TableCell className="users-role-cell">
                  <TextField className="users-role-select" select size="small" value={user.role === "administrator" ? "engineer" : user.role} disabled={user.owner} title={roleLabel(user.role)} onChange={(event) => void update(user, { role: event.target.value as UserAccount["role"] })}>
                    <MenuItem value="technician">Technician</MenuItem>
                    <MenuItem value="core_technician">CORE Technician</MenuItem>
                    <MenuItem value="qc">QC</MenuItem>
                    <MenuItem value="engineer">Engineer</MenuItem>
                    <MenuItem value="production_manager">Production Manager</MenuItem>
                  </TextField>
                </TableCell>
                <TableCell className="users-teams-cell">
                  {["technician", "core_technician"].includes(user.role) ? (
                    <MultiSelector
                      label={`Teams for ${user.displayName}`}
                      isLabelHidden
                      size="sm"
                      options={teams.map((team) => ({ value: team.id, label: team.name }))}
                      value={(Array.isArray(user.teams) ? user.teams : []).map((team) => team.id)}
                      onChange={(teamIds) => setUsers((current) => current.map((item) => item.id === user.id ? { ...item, teams: teams.filter((team) => teamIds.includes(team.id)) } : item))}
                      changeAction={(teamIds) => saveUserTeams(user, teamIds)}
                      triggerDisplay="badges"
                      maxBadges={2}
                      placeholder="No teams"
                    />
                  ) : <span className="users-secondary-text">—</span>}
                </TableCell>
                <TableCell><StatusBadge tone={user.active ? "success" : "neutral"}>{user.active ? "Active" : "Disabled"}</StatusBadge></TableCell>
                <TableCell align="right">
                  <MoreMenu
                    size="sm"
                    variant="secondary"
                    label="More actions"
                    isDisabled={user.owner}
                    items={[
                      { label: "View Details", onClick: () => setDetailTarget(user) },
                      { label: "Edit Account", onClick: () => openEdit(user) },
                      { label: user.active ? "Disable Account" : "Reactivate Account", onClick: () => void update(user, { active: !user.active }) },
                      { type: "divider" as const },
                      { label: "Delete", onClick: () => void deleteAccount(user) }
                    ]}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      </DataTableShell>
      {visibleUsers.length === 0 && <EmptyState>No users match the current search.</EmptyState>}
      </PageContent>
      <Dialog open={addUserOpen} onClose={() => setAddUserOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Add User</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 1.5, pt: 2.5, overflow: "visible" }}>
          <TextField select label="Role" value={newUserRole} onChange={(event) => setNewUserRole(event.target.value as typeof newUserRole)}>
            <MenuItem value="technician">Technician</MenuItem>
            <MenuItem value="core_technician">CORE Technician</MenuItem>
            <MenuItem value="qc">QC</MenuItem>
            <MenuItem value="engineer">Engineer</MenuItem>
            <MenuItem value="production_manager">Production Manager</MenuItem>
          </TextField>
          <TextField label="Display Name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} required fullWidth />
          <TextField label="Email" type="email" value={newUserEmail} onChange={(event) => setNewUserEmail(event.target.value)} required fullWidth />
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setAddUserOpen(false)}>Cancel</Button>
          <Button onClick={() => void addUser()} disabled={!displayName.trim() || !newUserEmail.trim()}>Add User</Button>
        </DialogActions>
      </Dialog>
      <Dialog open={teamsOpen} onClose={() => setTeamsOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Manage Teams</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            <Stack direction="row" spacing={1}>
              <TextField size="small" label="New Team" value={newTeamName} onChange={(event) => setNewTeamName(event.target.value)} fullWidth />
              <Button onClick={() => void createTeam()} disabled={!newTeamName.trim()}>Add</Button>
            </Stack>
            {teams.map((team) => (
              <Stack key={team.id} direction="row" spacing={1} alignItems="center">
                <TextField
                  size="small"
                  defaultValue={team.name}
                  fullWidth
                  inputProps={{ "aria-label": `Name for ${team.name}` }}
                  onBlur={(event) => { if (event.target.value.trim() && event.target.value.trim() !== team.name) void updateTeam(team, event.target.value); }}
                />
                <Button color="error" variant="outlined" onClick={() => setDeleteTeamTarget(team)}>Delete</Button>
              </Stack>
            ))}
          </Stack>
        </DialogContent>
        <DialogActions><Button onClick={() => setTeamsOpen(false)}>Close</Button></DialogActions>
      </Dialog>
      <Dialog open={Boolean(deleteTeamTarget)} onClose={() => setDeleteTeamTarget(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Delete team?</DialogTitle>
        <DialogContent>
          <Typography>Are you sure you want to delete &quot;{deleteTeamTarget?.name}&quot;? User memberships will be removed. Completed-job history will be preserved.</Typography>
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setDeleteTeamTarget(null)}>Cancel</Button>
          <Button color="error" variant="contained" onClick={() => void deleteTeam()}>Delete</Button>
        </DialogActions>
      </Dialog>
      <Dialog open={Boolean(detailTarget)} onClose={() => setDetailTarget(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Account Details</DialogTitle>
        <DialogContent>
          <Box className="record-detail-grid">
            <span className="time-detail-label">Name</span>
            <span className="time-detail-value">{detailTarget?.displayName}</span>
            <span className="time-detail-label">Email</span>
            <span className="time-detail-value">{detailTarget?.email ?? "-"}</span>
            <span className="time-detail-label">Last Login</span>
            <span className="time-detail-value">{detailTarget?.lastLoginAt ? formatDateTime(detailTarget.lastLoginAt) : "Never"}</span>
            <span className="time-detail-label">Created</span>
            <span className="time-detail-value">{detailTarget ? formatDate(detailTarget.createdAt) : "-"}</span>
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDetailTarget(null)}>Close</Button>
        </DialogActions>
      </Dialog>
      <Dialog open={Boolean(editTarget)} onClose={() => setEditTarget(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Edit Account</DialogTitle>
        <DialogContent sx={{ display: "grid", gap: 1.5, pt: 2.5 }}>
          <TextField label="Display Name" value={editDisplayName} onChange={(event) => setEditDisplayName(event.target.value)} required fullWidth />
          <TextField label="Email" type="email" value={editEmail} onChange={(event) => setEditEmail(event.target.value)} required helperText={editTarget?.email ? undefined : "Add an email so Cloudflare Access can match this legacy account."} fullWidth />
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setEditTarget(null)}>Cancel</Button>
          <Button onClick={() => void saveEdit()} disabled={!editDisplayName.trim() || !editEmail.trim()}>Save</Button>
        </DialogActions>
      </Dialog>
    </PageLayout>
  );
}
