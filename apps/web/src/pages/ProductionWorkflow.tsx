import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, InputLabel, MenuItem, Select, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField } from "@mui/material";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { MultiSelector } from "@astryxdesign/core/MultiSelector";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { InstructionAutocomplete } from "../components/InstructionAutocomplete";
import { SearchableRecordSelect } from "../components/SearchableRecordSelect";
import { AppCard, AppSection, DataTableShell, PageContent, PageHeader, PageLayout, StatusBadge } from "../components/PageLayout";
import { productionStatusTone } from "../components/productionStatus";
import { api } from "../services/api";
import type { AuthSession, Instruction, ProductionAssignedGroup, ProductionJob, ProductionJobStatus, ProductionPriority, QcReviewType, Team, UserAccount } from "../types/domain";
import { formatDate } from "../utils/dateFormat";
import { displayNameInitials } from "../utils/initials";
import { technicianJobActionState, technicianJobHref } from "./technicianJobExecution";

type ProductionView = "dashboard" | "available" | "my" | "assignment" | "priority" | "qc" | "history";
type ProductionFilter = "operational" | "my" | "priority" | "recent" | "in_progress" | "ipqc" | "qc" | "complete" | "unassigned" | "all";
type ProductionSort = "priority" | "updated" | "assembly" | "technician" | "status";

function formatStatus(status: string) {
  return status.replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function displayProductionStatus(status: ProductionJobStatus) {
  if (status === "AWAITING_QC") return "QC";
  if (status === "QC_FAILED") return "Returned to Production";
  if (status === "ASSIGNED" || status === "AVAILABLE") return "Picked";
  if (status === "IN_PROGRESS" || status === "PAUSED") return "In Progress";
  if (status === "COMPLETE") return "Complete";
  return formatStatus(status);
}

export function productionStatusLabel(job: ProductionJob) {
  if (job.status === "AWAITING_QC") return job.submittedReviewType ?? "QC";
  return job.statusLabel ?? displayProductionStatus(job.status);
}

export function productionViewHref(view: ProductionView) {
  if (view === "qc") return "/qc";
  return view === "dashboard" ? "/production" : `/production?view=${view}`;
}

export function instructionHref(assemblyNumber: string) {
  return `/instructions/${encodeURIComponent(assemblyNumber)}?from=production`;
}

export function productionJobHref(jobId: string) {
  return technicianJobHref(jobId, "production");
}

export function productionJobTeams(job: ProductionJob) {
  return Array.isArray(job.teams) ? job.teams : [];
}

export function ProductionWorkflow({ session, view }: { session: AuthSession; view: ProductionView }) {
  const role = session.user?.role;
  const isEngineeringManager = role === "engineer" || role === "administrator";
  const canManage = role === "production_manager" || isEngineeringManager;
  const canAssignProduction = isEngineeringManager;
  const canDeleteProduction = isEngineeringManager;
  const canQc = role === "qc";
  const canTechnician = role === "technician" || role === "core_technician";
  const [jobs, setJobs] = useState<ProductionJob[]>([]);
  const [instructions, setInstructions] = useState<Instruction[]>([]);
  const [instructionsLoading, setInstructionsLoading] = useState(canManage);
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [userTeams, setUserTeams] = useState<Team[]>([]);
  const [teamContextLoaded, setTeamContextLoaded] = useState(false);
  const [usersLoading, setUsersLoading] = useState(canAssignProduction);
  const [instructionId, setInstructionId] = useState("");
  const [workOrderNumber, setWorkOrderNumber] = useState("");
  const [assignedTechnicianId, setAssignedTechnicianId] = useState("");
  const assignedGroup: ProductionAssignedGroup = role === "core_technician" ? "core" : "floor";
  const [requiredTeamIds, setRequiredTeamIds] = useState<string[]>([]);
  const [teamFilter, setTeamFilter] = useState<"my" | "all" | "unassigned" | string>(canTechnician ? "my" : "all");
  const [showNoTeamsNotice, setShowNoTeamsNotice] = useState(true);
  const [priority, setPriority] = useState<ProductionPriority>("normal");
  const [filter, setFilter] = useState<ProductionFilter>(() => initialProductionFilter(view, role, canManage));
  const [sort, setSort] = useState<ProductionSort>("priority");
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<ProductionJob | null>(null);

  async function load() {
    setError("");
    try {
      const [nextJobs, teamContext] = await Promise.all([api.productionJobs("all", teamFilter), api.productionTeams()]);
      setJobs(nextJobs);
      setTeams(teamContext.teams);
      setUserTeams(teamContext.userTeams.filter((team) => team.active));
      setTeamContextLoaded(true);
      if (canManage) {
        setInstructionsLoading(true);
        try {
          setInstructions(await api.productionInstructions());
        } finally {
          setInstructionsLoading(false);
        }
      }
      if (canAssignProduction) {
        setUsersLoading(true);
        try {
          const nextUsers = await api.listUsers();
          setUsers(nextUsers.filter((user) => user.active && ["technician", "core_technician"].includes(user.role)));
        } finally {
          setUsersLoading(false);
        }
      }
    } catch (err) {
      setInstructionsLoading(false);
      setUsersLoading(false);
      setError(err instanceof Error ? err.message : "Production workflow failed to load.");
    }
  }

  useEffect(() => {
    void load();
  }, [view, teamFilter]);

  useEffect(() => {
    const revalidate = () => {
      if (!document.hidden) void load();
    };
    const interval = window.setInterval(revalidate, 30_000);
    window.addEventListener("focus", revalidate);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", revalidate);
    };
  }, [view, teamFilter]);

  useEffect(() => {
    setFilter(initialProductionFilter(view, role, canManage));
  }, [view, role, canManage]);

  const filterOptions = useMemo(() => productionFilterOptions({ jobs, canManage, canQc, canTechnician, currentUserId: session.user?.id }), [jobs, canManage, canQc, canTechnician, session.user?.id]);
  const visibleJobs = useMemo(() => sortProductionJobs(searchProductionJobs(filterProductionJobs(jobs, filter, session.user?.id), search), sort), [jobs, filter, search, sort, session.user?.id]);
  const assignableInstructions = useMemo(() => instructions.filter((instruction) => instruction.status === "published"), [instructions]);
  useEffect(() => {
    if (!filterOptions.some((option) => option.value === filter)) setFilter("operational");
  }, [filter, filterOptions]);

  function selectInstruction(nextInstructionId: string) {
    setInstructionId(nextInstructionId);
    const jobType = instructions.find((instruction) => instruction.id === nextInstructionId)?.jobType;
    const jobTypeTeam = teams.find((team) => team.active && team.jobType === jobType);
    setRequiredTeamIds(jobTypeTeam ? [jobTypeTeam.id] : []);
  }

  function selectRequiredTeams(teamIds: string[]) {
    const jobType = instructions.find((instruction) => instruction.id === instructionId)?.jobType;
    const jobTypeTeam = teams.find((team) => team.active && team.jobType === jobType);
    setRequiredTeamIds(jobTypeTeam ? [...new Set([jobTypeTeam.id, ...teamIds])] : teamIds);
  }

  async function createJob() {
    const normalizedWorkOrderNumber = workOrderNumber.trim();
    if (!instructionId || !normalizedWorkOrderNumber) return;
    try {
      await api.createProductionJob({
        instructionId,
        workOrderNumber: normalizedWorkOrderNumber,
        assignedGroup,
        priority,
        assignedTechnicianId: assignedTechnicianId || null,
        requiredTeamIds
      });
      setInstructionId("");
      setWorkOrderNumber("");
      setAssignedTechnicianId("");
      setRequiredTeamIds([]);
      setMessage("Production job created.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create production job.");
    }
  }

  async function action(label: string, callback: () => Promise<unknown>) {
    setError("");
    try {
      await callback();
      setMessage(label);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed.");
    }
  }

  const filterControls = (
    <div className="production-filter-toolbar" aria-label="Production filters">
      <TextField
        className="production-job-search"
        size="small"
        label="Search"
        placeholder="Search by assembly, technician, or work order"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <FormControl className="production-filter-control" size="small">
        <InputLabel>View</InputLabel>
        <Select label="View" value={filter} onChange={(event) => setFilter(event.target.value as ProductionFilter)}>
          {filterOptions.map((option) => <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>)}
        </Select>
      </FormControl>
      <FormControl className="production-filter-control" size="small">
        <InputLabel>Teams</InputLabel>
        <Select label="Teams" value={teamFilter} onChange={(event) => setTeamFilter(event.target.value as typeof teamFilter)}>
          {canTechnician ? <MenuItem value="my">My Teams</MenuItem> : <MenuItem value="all">All Teams</MenuItem>}
          {(canTechnician ? userTeams : teams).map((team) => <MenuItem key={team.id} value={team.id}>{team.name}</MenuItem>)}
          <MenuItem value="unassigned">Unassigned / All Teams</MenuItem>
        </Select>
      </FormControl>
      <FormControl className="production-filter-control" size="small">
        <InputLabel>Sort</InputLabel>
        <Select label="Sort" value={sort} onChange={(event) => setSort(event.target.value as ProductionSort)}>
          <MenuItem value="priority">Priority</MenuItem>
          <MenuItem value="updated">Recently Updated</MenuItem>
          <MenuItem value="assembly">Assembly Number</MenuItem>
          <MenuItem value="technician">Technician</MenuItem>
          <MenuItem value="status">Status</MenuItem>
        </Select>
      </FormControl>
    </div>
  );

  return (
    <PageLayout>
      <PageHeader title="Production" />
      <PageContent>
        {message && <Alert severity="success" onClose={() => setMessage("")}>{message}</Alert>}
        {error && <Alert severity="error" onClose={() => setError("")}>{error}</Alert>}
        {canTechnician && teamContextLoaded && userTeams.length === 0 && showNoTeamsNotice && (
          <Alert severity="info" onClose={() => setShowNoTeamsNotice(false)}>No production teams are assigned to your account. Contact an administrator if you should have team-specific work.</Alert>
        )}

        {canManage && (view === "assignment" || view === "dashboard") && (
          <AppSection className="production-assignment-section" title="Assign Production Job">
            <AppCard className="production-assignment-panel">
              <div className="production-assignment-form">
                <div className={`production-assignment-row ${canAssignProduction ? "production-assignment-row-admin" : "production-assignment-row-manager"}`}>
                  <InstructionAutocomplete
                    className="production-assignment-work"
                    instructions={assignableInstructions}
                    value={instructionId}
                    onChange={selectInstruction}
                    label="Work Instruction"
                    placeholder="Search work instructions"
                    required
                    loading={instructionsLoading}
                    error={!instructionsLoading && error && instructions.length === 0 ? "Unable to load work instructions." : ""}
                    hideResultLimitHelper
                  />
                  <TextField
                    className="production-assignment-work-order"
                    size="small"
                    label="Work Order Number"
                    placeholder="Enter work order number"
                    value={workOrderNumber}
                    onChange={(event) => setWorkOrderNumber(event.target.value)}
                    required
                  />
                  {canAssignProduction && (
                    <SearchableRecordSelect
                      className="production-assignment-technician"
                      records={users}
                      value={assignedTechnicianId}
                      onChange={setAssignedTechnicianId}
                      getOptionLabel={(user) => user.disambiguationLabel ? `${user.displayName} (${user.disambiguationLabel})` : user.displayName}
                      getSearchText={(user) => [user.displayName, user.disambiguationLabel, user.email].filter(Boolean).join(" ")}
                      label="Technician"
                      placeholder="Search technicians"
                      loading={usersLoading}
                      error={!usersLoading && error && users.length === 0 ? "Unable to load technicians." : ""}
                      emptyText="No technicians match your search."
                      hideResultLimitHelper
                    />
                  )}
                  <MultiSelector
                    label="Teams"
                    size="sm"
                    options={teams.map((team) => ({ value: team.id, label: team.name }))}
                    value={requiredTeamIds}
                    onChange={selectRequiredTeams}
                    triggerDisplay="badges"
                    maxBadges={2}
                    placeholder="Additional teams"
                  />
                  <FormControl className="production-assignment-compact" size="small">
                    <InputLabel>Priority</InputLabel>
                    <Select label="Priority" value={priority} onChange={(event) => setPriority(event.target.value as ProductionPriority)}>
                      <MenuItem value="normal">Normal</MenuItem>
                      <MenuItem value="high">High</MenuItem>
                    </Select>
                  </FormControl>
                  <Button className="production-assignment-submit" onClick={() => void createJob()} disabled={!instructionId || !workOrderNumber.trim()}>Assign Production Job</Button>
                </div>
                {filterControls}
              </div>
            </AppCard>
          </AppSection>
        )}
        {(!canManage || (view !== "assignment" && view !== "dashboard")) && <AppCard className="production-filter-panel">{filterControls}</AppCard>}
        <AppSection className="production-jobs-section">
          <ProductionJobsTable jobs={visibleJobs} canManage={canManage} canDeleteProduction={canDeleteProduction} canQc={canQc} canTechnician={canTechnician} currentUserId={session.user?.id} onDelete={setDeleteTarget} onAction={action} />
        </AppSection>
      </PageContent>
      <Dialog open={Boolean(deleteTarget)} onClose={() => setDeleteTarget(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Delete Production Job</DialogTitle>
        <DialogContent>
          Archive work order {deleteTarget?.workOrderNumber ?? "Legacy job"} for {deleteTarget?.assemblyNumber}? It will be removed from active Production views while its audit history is preserved.
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setDeleteTarget(null)}>Cancel</Button>
          <Button color="error" onClick={() => {
            const target = deleteTarget;
            if (!target) return;
            void action("Production job archived.", () => api.deleteProductionJob(target.id)).then(() => setDeleteTarget(null));
          }}>Delete And Archive</Button>
        </DialogActions>
      </Dialog>
    </PageLayout>
  );
}

function initialProductionFilter(view: ProductionView, role: string | undefined, canManage: boolean): ProductionFilter {
  if (view === "my") return "my";
  if (view === "priority") return "priority";
  if (view === "qc") return "qc";
  if (view === "history") return "complete";
  if (view === "available") return canManage ? "unassigned" : "operational";
  if (role === "qc") return "qc";
  return "operational";
}

function productionFilterOptions(input: { jobs: ProductionJob[]; canManage: boolean; canQc: boolean; canTechnician: boolean; currentUserId?: string }) {
  const hasMyJobs = input.jobs.some((job) => isActiveProductionJob(job) && (job.assignedTechnicianId === input.currentUserId || job.startedByTechnicianId === input.currentUserId));
  const hasPriority = input.jobs.some((job) => isActiveProductionJob(job) && job.priority === "high");
  const hasInProgress = input.jobs.some((job) => isActiveProductionJob(job) && ["AVAILABLE", "ASSIGNED", "IN_PROGRESS", "PAUSED"].includes(job.status));
  const hasIpqc = input.jobs.some((job) => job.status === "AWAITING_QC" && job.submittedReviewType === "IPQC");
  const hasQc = input.jobs.some((job) => job.status === "AWAITING_QC" && (job.submittedReviewType ?? "QC") === "QC");
  const hasComplete = input.jobs.some((job) => job.status === "COMPLETE");
  const hasUnassigned = input.jobs.some((job) => isActiveProductionJob(job) && !job.assignedTechnicianId && !job.startedByTechnicianId);
  return [
    { value: "operational", label: "Active Work" },
    ...(input.canTechnician && hasMyJobs ? [{ value: "my", label: "My Jobs" }] : []),
    ...(hasPriority ? [{ value: "priority", label: "Highest Priority" }] : []),
    ...(input.jobs.length > 0 ? [{ value: "recent", label: "Recently Updated" }] : []),
    ...(hasInProgress ? [{ value: "in_progress", label: "In Progress" }] : []),
    ...(hasIpqc ? [{ value: "ipqc", label: "IPQC" }] : []),
    ...(hasQc && (input.canQc || input.canManage) ? [{ value: "qc", label: "QC" }] : []),
    ...(hasComplete ? [{ value: "complete", label: "Complete" }] : []),
    ...(input.canManage && hasUnassigned ? [{ value: "unassigned", label: "Unassigned" }] : []),
    { value: "all", label: "All Active Jobs" }
  ];
}

export function filterProductionJobs(jobs: ProductionJob[], filter: ProductionFilter, currentUserId?: string) {
  switch (filter) {
    case "my":
      return jobs.filter((job) => isActiveProductionJob(job) && (job.assignedTechnicianId === currentUserId || job.startedByTechnicianId === currentUserId));
    case "priority":
      return jobs.filter((job) => isActiveProductionJob(job) && job.priority === "high");
    case "recent":
      return jobs.filter(isActiveProductionJob);
    case "in_progress":
      return jobs.filter((job) => isActiveProductionJob(job) && ["AVAILABLE", "ASSIGNED", "IN_PROGRESS", "PAUSED"].includes(job.status));
    case "ipqc":
      return jobs.filter((job) => job.status === "AWAITING_QC" && job.submittedReviewType === "IPQC");
    case "qc":
      return jobs.filter((job) => job.status === "AWAITING_QC" && (job.submittedReviewType ?? "QC") === "QC");
    case "complete":
      return jobs.filter((job) => job.status === "COMPLETE");
    case "unassigned":
      return jobs.filter((job) => isActiveProductionJob(job) && !job.assignedTechnicianId && !job.startedByTechnicianId);
    case "all":
      return jobs.filter(isActiveProductionJob);
    default:
      return jobs.filter(isActiveProductionJob);
  }
}

function isActiveProductionJob(job: ProductionJob) {
  return !job.archivedAt && !job.deletedAt && !["COMPLETE", "CANCELLED", "ARCHIVED"].includes(job.status);
}

export function searchProductionJobs(jobs: ProductionJob[], search: string) {
  const query = search.trim().toLowerCase();
  if (!query) return jobs;
  return jobs.filter((job) => [job.assemblyNumber, job.instructionName, job.jobType ?? "", job.workOrderNumber ?? "", technicianName(job), ...productionJobTeams(job).map((team) => team.name)].some((value) => value.toLowerCase().includes(query)));
}

export function sortProductionJobs(jobs: ProductionJob[], sort: ProductionSort) {
  return [...jobs].sort((a, b) => {
    if (sort === "priority") {
      const priorityDelta = priorityRank(b.priority) - priorityRank(a.priority);
      if (priorityDelta !== 0) return priorityDelta;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    }
    if (sort === "updated") return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    if (sort === "assembly") return a.assemblyNumber.localeCompare(b.assemblyNumber, undefined, { numeric: true });
    if (sort === "technician") return technicianName(a).localeCompare(technicianName(b));
    return productionStatusLabel(a).localeCompare(productionStatusLabel(b));
  });
}

function priorityRank(priority: ProductionPriority) {
  return priority === "high" ? 2 : 1;
}

function technicianName(job: ProductionJob) {
  return job.startedByTechnicianName ?? job.assignedTechnicianName ?? "";
}

async function runProductionActionAndOpen(jobId: string, action: () => Promise<unknown>) {
  const result = await action();
  window.location.assign(productionJobHref(jobId));
  return result;
}

export function canControlProductionJob(job: ProductionJob, currentUserId?: string) {
  const state = technicianJobActionState(job, currentUserId, "technician");
  return state.canStart || state.canPause || state.canResume || state.reviewTypes.length > 0;
}

export function productionSubmissionReviewTypes(job: ProductionJob, currentUserId?: string): QcReviewType[] {
  return technicianJobActionState(job, currentUserId, "technician").reviewTypes;
}

function primaryProductionAction(job: ProductionJob, canTechnician: boolean, canQc: boolean, currentUserId?: string) {
  const canControl = canTechnician && canControlProductionJob(job, currentUserId);
  if (canControl && ["AVAILABLE", "ASSIGNED"].includes(job.status)) return { label: "Start", run: () => runProductionActionAndOpen(job.id, () => api.startProductionJob(job.id)) };
  if (canControl && ["PAUSED", "QC_FAILED"].includes(job.status)) return { label: "Resume", run: () => runProductionActionAndOpen(job.id, () => api.resumeProductionJob(job.id)) };
  const reviewType = canTechnician ? productionSubmissionReviewTypes(job, currentUserId)[0] : undefined;
  if (reviewType) return { label: `Submit to ${reviewType}`, run: () => api.submitProductionJobToQc(job.id, reviewType) };
  if (canQc && job.status === "AWAITING_QC") return { label: "Pass", run: () => api.reviewQcJob(job.id, { result: "pass" as const }) };
  return null;
}

function ProductionJobsTable({ jobs, canManage, canDeleteProduction, canQc, canTechnician, currentUserId, onDelete, onAction }: {
  jobs: ProductionJob[];
  canManage: boolean;
  canDeleteProduction: boolean;
  canQc: boolean;
  canTechnician: boolean;
  currentUserId?: string;
  onDelete: (job: ProductionJob) => void;
  onAction: (label: string, callback: () => Promise<unknown>) => Promise<void>;
}) {
  return (
    <DataTableShell className="production-jobs-table-panel">
      <TableContainer>
        <Table className="production-jobs-table" size="small" aria-label="Production jobs">
          <TableHead>
            <TableRow>
              <TableCell>Assembly</TableCell>
              <TableCell>Work Order</TableCell>
              <TableCell>Job</TableCell>
              <TableCell>Job Type</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Technician</TableCell>
              <TableCell>Priority</TableCell>
              <TableCell>Updated</TableCell>
              <TableCell align="right">Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {jobs.length === 0 && (
              <TableRow>
                <TableCell className="production-jobs-empty" colSpan={9}>No production jobs found.</TableCell>
              </TableRow>
            )}
            {jobs.map((job) => {
              const jobTeams = productionJobTeams(job);
              const canControl = canTechnician && canControlProductionJob(job, currentUserId);
              const primaryAction = primaryProductionAction(job, canTechnician, canQc, currentUserId);
              const menuItems = [
                ...(canControl && job.status === "IN_PROGRESS" ? [{ label: "Pause", onClick: () => void onAction("Job paused.", () => api.pauseProductionJob(job.id)) }] : []),
                ...(canQc && job.status === "AWAITING_QC" ? [{ label: "Fail and return for rework", onClick: () => void onAction("QC failed.", () => api.reviewQcJob(job.id, { result: "fail", notes: "Returned for rework." })) }] : []),
                ...(canManage && ["AVAILABLE", "ASSIGNED", "QC_FAILED"].includes(job.status) ? [{ label: "Mark High Priority", onClick: () => void onAction("Assigned high priority.", () => api.assignProductionJob(job.id, { assignedGroup: job.assignedGroup, priority: "high", technicianId: job.assignedTechnicianId })) }] : []),
                ...(canDeleteProduction ? [{ label: "Delete Production Job", onClick: () => onDelete(job) }] : [])
              ];
              return (
                <TableRow key={job.id}>
                  <TableCell data-label="Assembly">
                    <a className="data-link" href={productionJobHref(job.id)}>{job.assemblyNumber}</a>
                  </TableCell>
                  <TableCell data-label="Work Order">{job.workOrderNumber ?? "Legacy job"}</TableCell>
                  <TableCell data-label="Job">
                    <span className="production-job-cell">
                      <a className="data-link production-job-title" href={productionJobHref(job.id)}>{job.instructionName}</a>
                      <a className="production-open-mwi-link" href={productionJobHref(job.id)}>Open job viewer</a>
                      <span className="production-team-chips" aria-label={jobTeams.length ? `Required teams: ${jobTeams.map((team) => team.name).join(", ")}` : "Available to all teams"}>
                        {jobTeams.length ? jobTeams.map((team) => <Chip key={team.id} label={team.name} size="small" />) : <Chip label="All Teams" size="small" variant="outlined" />}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell data-label="Job Type">{job.jobType ?? "-"}</TableCell>
                  <TableCell data-label="Status"><StatusBadge tone={productionStatusTone(job.status)}>{productionStatusLabel(job)}</StatusBadge></TableCell>
                  <TableCell data-label="Technician"><TechnicianInitials job={job} /></TableCell>
                  <TableCell data-label="Priority"><StatusBadge tone={job.priority === "high" ? "warning" : "neutral"}>{formatStatus(job.priority)}</StatusBadge></TableCell>
                  <TableCell data-label="Updated">{formatDate(job.updatedAt)}</TableCell>
                  <TableCell data-label="Actions" align="right">
                    <Stack className="production-job-actions" direction="row" spacing={1} justifyContent="flex-end" alignItems="center">
                      {menuItems.length > 0 && <MoreMenu size="sm" variant="secondary" label={`More actions for ${job.assemblyNumber}`} items={menuItems} />}
                      {primaryAction && <Button size="small" onClick={() => void onAction(`${primaryAction.label} complete.`, primaryAction.run)}>{primaryAction.label}</Button>}
                    </Stack>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
    </DataTableShell>
  );
}

function TechnicianInitials({ job }: { job: ProductionJob }) {
  const name = technicianName(job);
  if (!name) return null;
  return (
    <Tooltip content={name} placement="above">
      <span className="technician-initials" aria-label={`Assigned to ${name}`}>{displayNameInitials(name)}</span>
    </Tooltip>
  );
}
