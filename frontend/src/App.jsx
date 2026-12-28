import { useTranslation } from "react-i18next";
import { applyLanguage, languages, locale, serverMessage, t } from "./i18n";
import LanguageSelect from "./components/LanguageSelect";
import DataFileButton from "./DataFileButton";
import { useEffect, useRef, useState } from "react";
import PipelineVersionSelect from "./components/PipelineVersionSelect.jsx";
import { groupProjectFiles } from "./dataFiles.js";
import { createPowerBIReportSession } from "./powerbiSession.js";
import { createAccessMonitor, getPortalPath, sessionAccessKey } from "./authSession.js";
import alpLogo from "./assets/alp-logo.png";
import ifcLogo from "./assets/ifc-logo.svg";

const RESET_PASSWORD_PATH = "/reset-password";
const POWERBI_SCRIPT_URL = "https://cdn.jsdelivr.net/npm/powerbi-client@2.23.9/dist/powerbi.js";
const SETTINGS_TABLE_PAGE_SIZE = 8;
const DASHBOARD_TABLE_PAGE_SIZE = 10;

const emptyDashboard = {
  latest_run: null,
  latest_runs: {},
  latest_pipeline_runs: {},
  surveys: [],
  uploads: [],
};

const settingsSections = [
  { key: "profile", label: "My profile", description: "Update your account details and change your password." },
  { key: "pipeline", label: "Pipeline", description: "Update pipeline code and inspect the latest run logs." },
  { key: "users", label: "Manage users", description: "Create users and send password reset emails." },
  { key: "roles", label: "Manage user roles", description: "Create, update, and delete non-admin roles and access rules." },
  { key: "powerbi", label: "Power BI dashboards", description: "Choose visible dashboards and automatic refresh settings." },
];

const surveyColumns = [
  { key: "survey_name", label: "Surveys", type: "text" },
  { key: "pipeline_version", label: "Version", type: "text" },
  { key: "project_ref", label: "Project", type: "text" },
  { key: "country", label: "Country", type: "text" },
  { key: "client", label: "Client", type: "text" },
  { key: "phase", label: "Phase", type: "text" },
  { key: "submission_count", label: "Submissions", type: "number" },
  { key: "last_submission_at", label: "Latest", type: "date" },
];

const uploadColumns = [
  { key: "file_name", label: "Project / file", type: "text" },
  { key: "web_url", label: "Link", type: "text" },
  { key: "uploaded_at", label: "Uploaded", type: "date" },
];

let powerBIClientPromise;

function isAutomaticRun(run) {
  return !run?.triggered_by_email && ["Automatic schedule", "Automatic update"].includes(run?.triggered_by_name);
}

function pipelineRunUser(run) {
  if (isAutomaticRun(run)) {
    return t("Auto update");
  }
  return run?.triggered_by_name || run?.triggered_by_email || t("N/A");
}

function successfulRefreshTime(latestRefresh, confirmedAt) {
  const savedAt = latestRefresh?.status === "Completed" ? latestRefresh.endTime : null;
  return confirmedAt && (!savedAt || Date.parse(confirmedAt) > Date.parse(savedAt))
    ? confirmedAt : savedAt;
}

function formatDate(value) {
  if (!value) {
    return t("N/A");
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat(locale(), {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function formatDateOnly(value) {
  if (!value) {
    return t("N/A");
  }

  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat(locale(), {
    dateStyle: "medium",
  }).format(date);
}

function formatRelativeSubmissionTime(value) {
  if (!value) {
    return t("N/A");
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  const elapsedMs = Date.now() - date.getTime();
  if (elapsedMs < 60 * 60 * 1000) {
    return t("just now");
  }

  const elapsedHours = Math.floor(elapsedMs / (60 * 60 * 1000));
  if (elapsedHours < 24) {
    return new Intl.RelativeTimeFormat(locale()).format(-elapsedHours, "hour");
  }

  const elapsedDays = Math.floor(elapsedHours / 24);
  return new Intl.RelativeTimeFormat(locale()).format(-elapsedDays, "day");
}

function formatList(items) {
  return items.length > 0 ? items.join(", ") : t("N/A");
}

function surveySourceLabel(survey) {
  return survey.source_survey && survey.source_survey !== survey.survey_name
    ? survey.source_survey
    : survey.preview?.entity_type_label || "";
}

function formatUploadScope(scope) {
  if (scope === "project_files") {
    return t("Project files");
  }
  return scope === "all" ? t("Visible") : t("Hidden");
}

function uploadStatusDetails(item) {
  const status = String(item.status || "unknown").toLowerCase();
  const label = serverMessage(item.status) || t("Unknown");
  if (status === "uploaded") {
    const message = serverMessage(item.message) || t("Successfully uploaded");
    return { icon: "✓", label, message, tone: "uploaded" };
  }
  if (status === "failed") {
    const message = serverMessage(item.message) || t("Upload failed");
    return { icon: "×", label, message, tone: "failed" };
  }
  if (status === "skipped") {
    const message = serverMessage(item.message) || t("Upload skipped");
    return { icon: "!", label, message, tone: "skipped" };
  }
  const message = serverMessage(item.message) || label;
  return { icon: "?", label, message, tone: "unknown" };
}

function accessPreviewQuery(accessPreviewParams) {
  const query = accessPreviewParams?.toString() ?? "";
  return query ? `?${query}` : "";
}

function compareSurveyValues(left, right, type) {
  if (type === "date") {
    const leftTime = left ? new Date(left).getTime() : Number.NEGATIVE_INFINITY;
    const rightTime = right ? new Date(right).getTime() : Number.NEGATIVE_INFINITY;
    return leftTime - rightTime;
  }

  if (type === "number") {
    return Number(left ?? 0) - Number(right ?? 0);
  }

  return String(left ?? "").localeCompare(String(right ?? ""), undefined, { sensitivity: "base" });
}

function getLatestSurveyId(surveys) {
  const latestSurvey = [...surveys].sort((left, right) => {
    const comparison = compareSurveyValues(left.last_submission_at, right.last_submission_at, "date");
    if (comparison !== 0) {
      return -comparison;
    }
    return compareSurveyValues(left.survey_name, right.survey_name, "text");
  })[0];

  return latestSurvey?.id ?? null;
}

function getSharePointFolder(item) {
  const rawPath = item.sharepoint_path || item.local_path || "";
  let normalizedPath = String(rawPath).replaceAll("\\", "/");
  const graphRootMarker = "root:/";
  const graphRootIndex = normalizedPath.toLowerCase().indexOf(graphRootMarker);
  if (graphRootIndex >= 0) {
    normalizedPath = normalizedPath.slice(graphRootIndex + graphRootMarker.length);
  }
  const portalPipelineMarker = "3. Portal Pipeline/";
  const portalPipelineIndex = normalizedPath.toLowerCase().indexOf(portalPipelineMarker.toLowerCase());
  if (portalPipelineIndex >= 0) {
    normalizedPath = normalizedPath.slice(portalPipelineIndex + portalPipelineMarker.length);
  }
  const alpMetricsMarker = "ALP Metrics/";
  const alpMetricsIndex = normalizedPath.toLowerCase().indexOf(alpMetricsMarker.toLowerCase());
  if (alpMetricsIndex >= 0) {
    normalizedPath = normalizedPath.slice(alpMetricsIndex + alpMetricsMarker.length);
  }
  const rootMarker = "alp-metrics-pipeline/";
  const rootIndex = normalizedPath.toLowerCase().indexOf(rootMarker);
  const relativePath =
    rootIndex >= 0 ? normalizedPath.slice(rootIndex + rootMarker.length) : normalizedPath.replace(/^\/+/, "");
  const parts = relativePath.split("/").filter(Boolean);

  if (parts.length <= 1) {
    return ".";
  }

  return parts.slice(0, -1).join("/");
}

function formatFolderPath(folder) {
  if (!folder || folder === ".") {
    return t("Root folder");
  }

  return String(folder).split("/").filter(Boolean).join(" › ");
}

function buildEnabledModules(survey) {
  const modules = [];

  if (survey?.trc) {
    modules.push("TRC");
  }
  if (survey?.fpa) {
    modules.push("FPA");
  }
  if (survey?.blr) {
    modules.push("BLR");
  }

  return modules;
}

function getPowerBIModels() {
  return window["powerbi-client"]?.models ?? window.powerbi?.models ?? null;
}

function loadPowerBIClient() {
  if (window.powerbi && getPowerBIModels()) {
    return Promise.resolve(window.powerbi);
  }

  if (!powerBIClientPromise) {
    powerBIClientPromise = new Promise((resolve, reject) => {
      const existingScript = document.querySelector('script[data-powerbi-client="true"]');
      if (existingScript) {
        existingScript.addEventListener("load", () => resolve(window.powerbi), { once: true });
        existingScript.addEventListener("error", () => reject(new Error(t("Failed to load Power BI client."))), {
          once: true,
        });
        return;
      }

      const script = document.createElement("script");
      script.src = POWERBI_SCRIPT_URL;
      script.async = true;
      script.dataset.powerbiClient = "true";
      script.onload = () => {
        if (window.powerbi && getPowerBIModels()) {
          resolve(window.powerbi);
          return;
        }
        reject(new Error(t("Power BI client loaded, but the SDK is unavailable.")));
      };
      script.onerror = () => reject(new Error(t("Failed to load Power BI client.")));
      document.head.appendChild(script);
    });
  }

  return powerBIClientPromise;
}

function EmbeddedPowerBIReport({ report, renewToken, showLastRefresh = true, isActive = true, isRefreshing = false, refreshedAt }) {
  const cardRef = useRef(null);
  const embedContainerRef = useRef(null);
  const embeddedReportRef = useRef(null);
  const checkTokenRef = useRef(null);
  const renewTokenRef = useRef(renewToken);
  renewTokenRef.current = renewToken;
  const [embedError, setEmbedError] = useState("");
  const [isFullscreen, setIsFullscreen] = useState(false);

  function applyReportFit(fullscreen) {
    const embeddedReport = embeddedReportRef.current;
    const models = getPowerBIModels();
    if (!embeddedReport || !models) {
      return;
    }

    embeddedReport.updateSettings({
      layoutType: models.LayoutType.Custom,
      customLayout: {
        displayOption: fullscreen ? models.DisplayOption.FitToPage : models.DisplayOption.FitToWidth,
      },
    });
  }

  useEffect(() => {
    if (!isActive) return;
    checkTokenRef.current?.();
    const frame = window.requestAnimationFrame(() => {
      applyReportFit(document.fullscreenElement === cardRef.current);
      window.dispatchEvent(new Event("resize"));
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isActive]);

  useEffect(() => {
    function handleFullscreenChange() {
      const fullscreen = document.fullscreenElement === cardRef.current;
      setIsFullscreen(fullscreen);
      applyReportFit(fullscreen);
      window.setTimeout(() => {
        window.dispatchEvent(new Event("resize"));
      }, 100);
    }

    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
    };
  }, []);

  useEffect(() => {
    if (!report || report.error || !embedContainerRef.current) {
      return undefined;
    }

    const container = embedContainerRef.current;
    let session;
    let interval;
    let isCancelled = false;

    function checkToken() {
      if (!document.hidden) session?.check();
    }

    async function embedReport() {
      const powerbi = await loadPowerBIClient();
      const models = getPowerBIModels();
      if (!models) {
        throw new Error(t("Power BI SDK models are unavailable in the browser."));
      }
      if (isCancelled) return;

      session = createPowerBIReportSession({
        report,
        renew: (reportId) => renewTokenRef.current(reportId),
        onError: setEmbedError,
        reset: () => {
          powerbi.reset(container);
          embeddedReportRef.current = null;
        },
        embed: (config) => {
          powerbi.reset(container);
          embeddedReportRef.current = powerbi.embed(container, {
            type: config.type,
            tokenType: models.TokenType.Embed,
            accessToken: config.accessToken,
            embedUrl: config.embedUrl,
            id: config.reportId,
            settings: {
              layoutType: models.LayoutType.Custom,
              customLayout: {
                displayOption: document.fullscreenElement === cardRef.current
                  ? models.DisplayOption.FitToPage : models.DisplayOption.FitToWidth,
              },
              panes: {
                filters: { visible: false },
                pageNavigation: { visible: true },
              },
              background: models.BackgroundType.Transparent,
            },
          });
          return embeddedReportRef.current;
        },
      });
      checkTokenRef.current = checkToken;
      interval = window.setInterval(checkToken, 30000);
      document.addEventListener("visibilitychange", checkToken);
      window.addEventListener("focus", checkToken);
      await session.check();
    }

    embedReport().catch((error) => {
      if (!isCancelled) setEmbedError(error.message);
    });

    return () => {
      isCancelled = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", checkToken);
      window.removeEventListener("focus", checkToken);
      checkTokenRef.current = null;
      session?.dispose();
    };
  }, [report]);

  async function handleFullscreenToggle() {
    if (!cardRef.current || !document.fullscreenEnabled) {
      return;
    }

    if (document.fullscreenElement === cardRef.current) {
      await document.exitFullscreen();
      return;
    }

    await cardRef.current.requestFullscreen();
  }

  const latestRefreshAt = successfulRefreshTime(report.latestRefresh, refreshedAt);

  return (
    <article className="detail-card powerbi-card" ref={cardRef}>
      <div className="section-heading section-heading-inline">
        <div>
          <h2>{report.reportName || t("Power BI dashboard")}</h2>
        </div>
        <div className="powerbi-heading-actions">
          {showLastRefresh ? <span className="powerbi-refresh-meta" role="status">
            {isRefreshing ? t("Refreshing…") : t("Last refresh {{value0}}", { value0: formatDate(latestRefreshAt) })}
          </span> : null}
          <button
            type="button"
            className="secondary-button"
            onClick={handleFullscreenToggle}
            disabled={!document.fullscreenEnabled}
          >
            {isFullscreen ? t("Exit full screen") : t("Switch to full screen")}
          </button>
        </div>
      </div>

      {report.error ? <div className="table-empty">{report.error}</div> : null}
      {embedError ? <div className="table-empty">{embedError}</div> : null}
      {!report.error ? (
        <div className="powerbi-frame-shell">
          <div className="powerbi-frame" ref={embedContainerRef} />
        </div>
      ) : null}
    </article>
  );
}

function AlpMetricsPortalBrand({ large = false }) {
  return (
    <h1 className={`alp-portal-brand${large ? " alp-portal-brand-large" : ""}`} aria-label="ALP Metrics Portal">
      <span className="alp-mark-crop" aria-hidden="true">
        <img className="alp-brand-logo" src={alpLogo} alt="" />
      </span>
      <span className="alp-portal-title" aria-hidden="true">
        <span className="alp-metrics-word">Metrics Portal</span>
      </span>
    </h1>
  );
}

function BrandingFooter() {
  return (
    <footer className="brand-footer" aria-label={t("ALP and IFC footer")}>
      <div className="brand-footer-inner">
        <img className="ifc-logo" src={ifcLogo} alt={t("IFC logo")} />
        <span className="brand-footer-divider" aria-hidden="true">
          /
        </span>
        <img className="alp-logo" src={alpLogo} alt={t("Agribusiness Leadership Program logo")} />
      </div>
    </footer>
  );
}

function toFriendlyLoginError(error) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (!message) {
    return t("Unable to sign in right now.");
  }
  if (message.includes("expected pattern")) {
    return t("Enter a valid email address.");
  }
  if (message === "Failed to fetch") {
    return t("Unable to reach the backend right now.");
  }
  return message;
}

function App() {
  const settingsSectionHeadingRef = useRef(null);
  const dashboardTabShellRef = useRef(null);
  const embedTokenRequestsRef = useRef(new Map());
  const [routePath, setRoutePath] = useState(window.location.pathname);
  const [dashboard, setDashboard] = useState(emptyDashboard);
  const [selectedSurveyId, setSelectedSurveyId] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isBootstrapping, setIsBootstrapping] = useState(true);
  const [isRunning, setIsRunning] = useState(false);
  const runRequestRef = useRef(false);
  const runningPipelineRuns = Object.values(dashboard.latest_runs ?? {}).filter((run) => run?.status === "running");
  const runningPipelineRunIds = runningPipelineRuns.map((run) => run.id).sort().join(",");
  const [autoRefreshJob, setAutoRefreshJob] = useState(null);
  const [observedRefreshJobId, setObservedRefreshJobId] = useState(null);
  const [lastAutoRefreshByDataset, setLastAutoRefreshByDataset] = useState({});
  const [autoRefreshSettings, setAutoRefreshSettings] = useState({ reportIds: [], capacityResourceId: "" });
  const [savedAutoRefreshSettings, setSavedAutoRefreshSettings] = useState({ reportIds: [], capacityResourceId: "" });
  const isUpdating = isRunning || runningPipelineRuns.length > 0 || Boolean(autoRefreshJob?.active);
  // Failure notices belong to the page that observed the job, not future visits.
  const showRefreshStatus = Boolean(autoRefreshJob?.active) || (
    autoRefreshJob?.status === "failed" && autoRefreshJob.id === observedRefreshJobId
  );
  const refreshStatusMessage = autoRefreshJob?.active
    ? t("Refreshing {{value0}}…", { value0: autoRefreshJob.dashboards?.join(", ") || t("dashboards") })
    : t("Dashboard refresh failed.");
  const [pipelineStatus, setPipelineStatus] = useState(null);
  const [pipelineOutput, setPipelineOutput] = useState("");
  const [pipelineError, setPipelineError] = useState("");
  const [pipelineMessage, setPipelineMessage] = useState("");
  const [isPipelineStatusLoading, setIsPipelineStatusLoading] = useState(false);
  const [isPullingPipeline, setIsPullingPipeline] = useState(false);
  const [pipelineVersion, setPipelineVersion] = useState("V3");
  const [error, setError] = useState("");
  const [surveyFilter, setSurveyFilter] = useState("");
  const [surveyPhaseFilter, setSurveyPhaseFilter] = useState("");
  const [surveyPage, setSurveyPage] = useState(1);
  const [uploadFilter, setUploadFilter] = useState("");
  const [uploadFolderFilter, setUploadFolderFilter] = useState("");
  const [uploadPage, setUploadPage] = useState(1);
  const [sortConfig, setSortConfig] = useState({
    key: "last_submission_at",
    direction: "desc",
  });
  const [uploadSortConfig, setUploadSortConfig] = useState({
    key: "file_name",
    direction: "asc",
  });
  const [csrfToken, setCsrfToken] = useState("");
  const [authUser, setAuthUser] = useState(null);
  const { i18n } = useTranslation();
  const [savingLanguage, setSavingLanguage] = useState(false);
  const [languageError, setLanguageError] = useState("");

  useEffect(() => {
    applyLanguage(authUser?.preferredLanguage);
    setLanguageError("");
  }, [authUser?.id, authUser?.preferredLanguage]);

  async function changeLanguage(preferredLanguage) {
    setLanguageError("");
    if (!authUser) {
      applyLanguage(preferredLanguage);
      return;
    }
    setSavingLanguage(true);
    try {
      const { user } = await apiRequest("/api/auth/language", {
        method: "PATCH",
        body: { preferredLanguage },
      });
      setAuthUser((current) => current?.id === user.id ? { ...current, preferredLanguage } : current);
      setUsers((users) => users.map((item) => item.id === user.id ? user : item));
    } catch (error) {
      setLanguageError(error.message);
    } finally {
      setSavingLanguage(false);
    }
  }

  const languagePicker = (
    <>
      <LanguageSelect value={i18n.language} onChange={changeLanguage} disabled={savingLanguage} />
      {languageError && <span role="alert">{languageError}</span>}
    </>
  );
  const [credentials, setCredentials] = useState({
    email: new URLSearchParams(window.location.search).get("email") ?? "",
    password: "",
    remember: false,
  });
  const [loginError, setLoginError] = useState("");
  const [loginMessage, setLoginMessage] = useState(() =>
    new URLSearchParams(window.location.search).get("passwordReset") === "success"
      ? t("Now login with your new password.")
      : ""
  );
  const [isForgotPasswordVisible, setIsForgotPasswordVisible] = useState(false);
  const [forgotPasswordEmail, setForgotPasswordEmail] = useState(
    new URLSearchParams(window.location.search).get("email") ?? ""
  );
  const [isForgotPasswordSending, setIsForgotPasswordSending] = useState(false);
  const [currentView, setCurrentView] = useState("dashboard");
  const [activeSettingsSection, setActiveSettingsSection] = useState("profile");
  const [activeDashboardTab, setActiveDashboardTab] = useState("surveys");
  const [visitedPowerBIReports, setVisitedPowerBIReports] = useState([]);
  const [availableReports, setAvailableReports] = useState([]);
  const [selectedPowerBIReports, setSelectedPowerBIReports] = useState([]);
  const [savedReportIds, setSavedReportIds] = useState([]);
  const [savedPowerBIReportAccess, setSavedPowerBIReportAccess] = useState({});
  const [powerBIReportAccess, setPowerBIReportAccess] = useState({});
  const [embeddedReports, setEmbeddedReports] = useState([]);
  const [individualReport, setIndividualReport] = useState(null);
  const [individualReportError, setIndividualReportError] = useState("");
  const [isIndividualReportLoading, setIsIndividualReportLoading] = useState(false);
  const [isPowerBILoading, setIsPowerBILoading] = useState(false);
  const [isSavingPowerBI, setIsSavingPowerBI] = useState(false);
  const [refreshingPowerBIDatasetId, setRefreshingPowerBIDatasetId] = useState("");
  const [powerBIError, setPowerBIError] = useState("");
  const [powerBIMessage, setPowerBIMessage] = useState("");
  const [profileError, setProfileError] = useState("");
  const [profileMessage, setProfileMessage] = useState("");
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [profileForm, setProfileForm] = useState({
    email: "",
    fullName: "",
  });
  const [passwordChangeForm, setPasswordChangeForm] = useState({
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
  });
  const [roles, setRoles] = useState([]);
  const [rolesError, setRolesError] = useState("");
  const [rolesMessage, setRolesMessage] = useState("");
  const [roleSearch, setRoleSearch] = useState("");
  const [rolePage, setRolePage] = useState(1);
  const [isRoleFormVisible, setIsRoleFormVisible] = useState(false);
  const [isRolesLoading, setIsRolesLoading] = useState(false);
  const [isSavingRole, setIsSavingRole] = useState(false);
  const [deletingRoleId, setDeletingRoleId] = useState(null);
  const [roleForm, setRoleForm] = useState({
    id: null,
    name: "",
    description: "",
    projectScope: "all",
    allowedProjectRefs: [],
    uploadScope: "all",
  });
  const [users, setUsers] = useState([]);
  const [usersError, setUsersError] = useState("");
  const [usersMessage, setUsersMessage] = useState("");
  const [userSearch, setUserSearch] = useState("");
  const [userRoleFilter, setUserRoleFilter] = useState("");
  const [userPage, setUserPage] = useState(1);
  const [isUserFormVisible, setIsUserFormVisible] = useState(false);
  const [isUsersLoading, setIsUsersLoading] = useState(false);
  const [isCreatingUser, setIsCreatingUser] = useState(false);
  const [editingUserId, setEditingUserId] = useState(null);
  const [deletingUserId, setDeletingUserId] = useState(null);
  const [issuingResetUserId, setIssuingResetUserId] = useState(null);
  const [emailingResetUserId, setEmailingResetUserId] = useState(null);
  const [newUserForm, setNewUserForm] = useState({
    email: "",
    preferredLanguage: "",
    fullName: "",
    role: "viewer",
    password: "",
    allowedProjectRefs: [],
  });
  const [issuedResetLink, setIssuedResetLink] = useState(null);
  const [copiedResetLink, setCopiedResetLink] = useState(false);
  const [resetToken, setResetToken] = useState(() => new URLSearchParams(window.location.search).get("token") ?? "");
  const [resetValidationError, setResetValidationError] = useState("");
  const [resetTokenExpiresAt, setResetTokenExpiresAt] = useState("");
  const [resetEmail, setResetEmail] = useState("");
  const [resetForm, setResetForm] = useState({
    password: "",
    confirmPassword: "",
  });
  const [resetFormError, setResetFormError] = useState("");
  const [resetFormMessage, setResetFormMessage] = useState("");
  const [isResetValidating, setIsResetValidating] = useState(false);
  const [isResetSubmitting, setIsResetSubmitting] = useState(false);
  const [isResetComplete, setIsResetComplete] = useState(false);
  const accessPreviewParams = new URLSearchParams(window.location.search);
  const userPreviewId = accessPreviewParams.get("userPreviewId") ?? "";

  const isResetRoute = routePath === RESET_PASSWORD_PATH;
  const isIndividualReportRoute = routePath === "/individual-report";
  const isAuthenticated = Boolean(authUser);
  const authAccessKey = sessionAccessKey(authUser);
  const userRoles = authUser?.roles ?? [];
  const isAdmin = userRoles.includes("admin");
  const previewRoleName = dashboard.accessPreview?.role?.name ?? "";
  const previewUserEmail = dashboard.accessPreview?.user?.email ?? "";
  const isAccessPreview = isAdmin && Boolean(userPreviewId) && Boolean(previewRoleName);
  const previewUploadScope = dashboard.accessPreview?.role?.uploadScope;
  const canManageUsers = isAdmin && !isAccessPreview;
  const canManagePowerBI = isAdmin && !isAccessPreview;
  const canManagePipeline = isAdmin && !isAccessPreview;
  const canRunPipeline = isAuthenticated && !isAccessPreview;
  const canSeeUploads = isAccessPreview ? previewUploadScope !== "none" : canManageUsers || (authUser?.uploadScope ?? "all") !== "none";
  const visibleSettingsSections = settingsSections.filter((section) => {
    if (section.key === "profile") {
      return true;
    }
    if (section.key === "pipeline") {
      return canManagePipeline;
    }
    return canManageUsers;
  });

  function scrollToSettingsSectionHeading() {
    window.requestAnimationFrame(() => {
      settingsSectionHeadingRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  useEffect(() => {
    setProfileForm({
      email: authUser?.email ?? "",
      fullName: authUser?.fullName ?? "",
    });
  }, [authUser?.email, authUser?.fullName]);

  useEffect(() => {
    if (!isAuthenticated || isResetRoute) return;
    const nextPath = getPortalPath(authUser, routePath);
    if (nextPath !== routePath) {
      window.history.replaceState({}, "", nextPath);
      setRoutePath(nextPath);
    }
  }, [authAccessKey, isAuthenticated, isResetRoute, routePath]);

  useEffect(() => {
    if (!isAuthenticated || isResetRoute) return;
    const monitor = createAccessMonitor({
      user: authUser,
      loadSession: async () => {
        const response = await fetch("/api/auth/session", { cache: "no-store" });
        if (!response.ok) throw new Error(t("Unable to check current permissions."));
        return response.json();
      },
      onAccessChange: reloadForAccessChange,
      onLanguageChange: (preferredLanguage) => {
        setAuthUser((current) => current && { ...current, preferredLanguage });
      },
    });
    function checkAccess() {
      if (!document.hidden) monitor.check();
    }
    const timer = window.setInterval(checkAccess, 30000);
    document.addEventListener("visibilitychange", checkAccess);
    window.addEventListener("focus", checkAccess);
    checkAccess();
    return () => {
      monitor.dispose();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", checkAccess);
      window.removeEventListener("focus", checkAccess);
    };
  }, [authAccessKey, isAuthenticated, isResetRoute, authUser?.preferredLanguage]);

  useEffect(() => {
    if (!visibleSettingsSections.some((section) => section.key === activeSettingsSection)) {
      setActiveSettingsSection(visibleSettingsSections[0]?.key ?? "profile");
    }
  }, [activeSettingsSection, visibleSettingsSections]);

  async function refreshSession() {
    const response = await fetch("/api/auth/session", { cache: "no-store" });
    const data = await response.json();
    setCsrfToken(data.csrfToken ?? "");
    setAuthUser(data.authenticated ? data.user ?? null : null);
    return data;
  }

  function reloadForAccessChange(user) {
    const nextPath = getPortalPath(user, window.location.pathname);
    if (nextPath !== window.location.pathname) {
      window.location.replace(nextPath);
    } else {
      window.location.reload();
    }
  }

  async function apiRequest(path, options = {}) {
    const method = options.method ?? "GET";
    const headers = {
      Accept: "application/json",
      ...(options.headers ?? {}),
    };

    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (method !== "GET" && method !== "HEAD" && csrfToken) {
      headers["X-CSRF-Token"] = csrfToken;
    }

    const response = await fetch(path, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    let data = {};
    try {
      data = await response.json();
    } catch (parseError) {
      data = {};
    }

    if (!response.ok) {
      const requestError = new Error(serverMessage(data.error) || t("Request failed with status {{value0}}.", { value0: response.status }));
      requestError.status = response.status;
      if (response.status === 401) {
        setAuthUser(null);
      }
      throw requestError;
    }

    if (data.csrfToken) {
      setCsrfToken(data.csrfToken);
    }

    return data;
  }

  function navigateTo(path) {
    window.history.replaceState({}, "", path);
    const params = new URLSearchParams(window.location.search);
    setRoutePath(window.location.pathname);
    setResetToken(params.get("token") ?? "");
    if (params.get("passwordReset") === "success") {
      setLoginMessage(t("Now login with your new password."));
      setCredentials((current) => ({ ...current, email: params.get("email") ?? "", password: "" }));
    }
  }

  async function loadDashboard(preferredSurveyId) {
    setIsLoading(true);
    setError("");

    try {
      const data = await apiRequest(`/api/dashboard${accessPreviewQuery(accessPreviewParams)}`);
      setDashboard(data);
      const surveys = data.surveys ?? [];
      const preferredSurveyExists = surveys.some((survey) => survey.id === preferredSurveyId);
      if (preferredSurveyId === null) {
        setSelectedSurveyId(null);
      } else {
        setSelectedSurveyId(preferredSurveyExists ? preferredSurveyId : getLatestSurveyId(surveys));
      }
      return data;
    } catch (loadError) {
      setError(loadError.message);
      setDashboard(emptyDashboard);
      setSelectedSurveyId(null);
      return null;
    } finally {
      setIsLoading(false);
    }
  }

  async function loadEmbeddedPowerBIState() {
    setIsPowerBILoading(true);
    setPowerBIError("");

    try {
      const [selectionsData, embedsData] = await Promise.all([
        apiRequest(`/api/powerbi/selections${accessPreviewQuery(accessPreviewParams)}`),
        apiRequest(`/api/powerbi/embed-configs${accessPreviewQuery(accessPreviewParams)}`),
      ]);

      const selectedIds = (selectionsData.reports ?? []).map((report) => report.report_id);
      const savedAccess = {};
      (selectionsData.reports ?? []).forEach((report) => {
        savedAccess[report.report_id] = {
          projectScope: report.project_scope ?? "all",
          allowedProjectRefs: report.allowed_project_refs ?? [],
        };
      });
      setSavedReportIds(selectedIds);
      setSavedPowerBIReportAccess(savedAccess);
      setPowerBIReportAccess((current) => {
        const nextAccess = { ...current };
        Object.entries(savedAccess).forEach(([reportId, access]) => {
          nextAccess[reportId] = access;
        });
        return nextAccess;
      });
      setEmbeddedReports(embedsData.reports ?? []);
    } catch (loadError) {
      setSavedReportIds([]);
      setSavedPowerBIReportAccess({});
      setEmbeddedReports([]);
      setPowerBIError(loadError.message);
    } finally {
      setIsPowerBILoading(false);
    }
  }

  async function renewPowerBIToken(reportId, individual = false) {
    const path = individual
      ? "/api/powerbi/individual-report"
      : `/api/powerbi/embed-configs${accessPreviewQuery(accessPreviewParams)}`;
    // Reports expiring together share one authorized backend request. Keep the
    // existing report objects intact so other mounted iframes are preserved.
    const requests = embedTokenRequestsRef.current;
    let request = requests.get(path);
    if (!request) {
      request = apiRequest(path);
      requests.set(path, request);
    }
    let data;
    try {
      data = await request;
    } finally {
      if (requests.get(path) === request) requests.delete(path);
    }
    const fresh = individual ? data : data.reports?.find((item) => item.reportId === reportId);
    if (!fresh) {
      const error = new Error(t("You no longer have access to this Power BI report."));
      error.status = 403;
      throw error;
    }
    return fresh;
  }

  async function loadIndividualReport() {
    setIsIndividualReportLoading(true);
    setIndividualReportError("");
    setIndividualReport(null);
    try {
      const data = await apiRequest("/api/powerbi/individual-report");
      setIndividualReport(data);
    } catch (loadError) {
      setIndividualReportError(loadError.message);
    } finally {
      setIsIndividualReportLoading(false);
    }
  }

  async function loadPowerBIAdminState() {
    if (!canManagePowerBI) {
      return;
    }

    setIsPowerBILoading(true);
    setPowerBIError("");

    try {
      const [reportsData, refreshSettings] = await Promise.all([
        apiRequest("/api/powerbi/reports"), apiRequest("/api/powerbi/auto-refresh"),
      ]);
      const autoSettings = { reportIds: refreshSettings.reportIds ?? [], capacityResourceId: refreshSettings.capacityResourceId ?? "" };
      setAutoRefreshSettings(autoSettings);
      setSavedAutoRefreshSettings(autoSettings);
      const reports = reportsData.reports ?? [];
      const validReportIds = new Set(reports.map((report) => report.id).filter(Boolean));
      setAvailableReports(reports);
      setPowerBIReportAccess((current) => {
        const nextAccess = {};
        reports.forEach((report) => {
          nextAccess[report.id] = current[report.id] ?? {
            projectScope: "all",
            allowedProjectRefs: [],
          };
        });
        return nextAccess;
      });
      setSelectedPowerBIReports((current) => {
        const sourceIds = current.length > 0 ? current : savedReportIds;
        return sourceIds.filter((reportId) => validReportIds.has(reportId));
      });
    } catch (loadError) {
      setAvailableReports([]);
      setPowerBIError(loadError.message);
    } finally {
      setIsPowerBILoading(false);
    }
  }

  async function loadPipelineStatus() {
    if (!canManagePipeline) {
      return;
    }

    setIsPipelineStatusLoading(true);
    setPipelineError("");

    try {
      const data = await apiRequest("/api/pipeline/status?pipelineVersion=V3");
      setPipelineStatus(data);
    } catch (loadError) {
      setPipelineStatus(null);
      setPipelineError(loadError.message);
    } finally {
      setIsPipelineStatusLoading(false);
    }
  }

  async function refreshPipelineView() {
    await loadDashboard(selectedSurveyId);
    if (canManagePipeline) {
      await loadPipelineStatus();
    }
  }

  async function loadUsers() {
    if (!canManageUsers) {
      return;
    }

    setIsUsersLoading(true);
    setUsersError("");

    try {
      const data = await apiRequest("/api/admin/users");
      setUsers(data.users ?? []);
    } catch (loadError) {
      setUsers([]);
      setUsersError(loadError.message);
    } finally {
      setIsUsersLoading(false);
    }
  }

  async function loadRoles() {
    if (!canManageUsers) {
      return;
    }

    setIsRolesLoading(true);
    setRolesError("");

    try {
      const data = await apiRequest("/api/admin/roles");
      setRoles(data.roles ?? []);
    } catch (loadError) {
      setRoles([]);
      setRolesError(loadError.message);
    } finally {
      setIsRolesLoading(false);
    }
  }

  async function validateResetLink(token) {
    setIsResetValidating(true);
    if (!token) {
      setResetValidationError(t("This reset link is missing a token."));
      setResetTokenExpiresAt("");
      setResetEmail("");
      setIsResetValidating(false);
      return;
    }

    try {
      const data = await apiRequest(`/api/auth/reset-password/validate?token=${encodeURIComponent(token)}`);
      setResetValidationError("");
      setResetTokenExpiresAt(data.expiresAt ?? "");
      setResetEmail(data.email ?? "");
    } catch (validationError) {
      if (validationError.status === 400) {
        navigateTo("/");
        return;
      }
      setResetValidationError(validationError.message);
      setResetTokenExpiresAt("");
      setResetEmail("");
    } finally {
      setIsResetValidating(false);
    }
  }

  useEffect(() => {
    if (!isAuthenticated || isIndividualReportRoute || isResetRoute) {
      setAutoRefreshJob(null);
      setObservedRefreshJobId(null);
      setLastAutoRefreshByDataset({});
      return;
    }
    let cancelled = false;
    let pending = false;
    async function pollRefresh() {
      if (pending) return;
      pending = true;
      try {
        const data = await apiRequest(`/api/powerbi/auto-refresh/status${accessPreviewQuery(accessPreviewParams)}`);
        if (!cancelled) {
          setAutoRefreshJob(data.job ?? null);
          if (data.job?.active) setObservedRefreshJobId(data.job.id);
          const completed = (data.job?.datasets ?? []).filter((item) => item.completedAt);
          if (completed.length) {
            setLastAutoRefreshByDataset((current) => {
              const next = { ...current };
              for (const item of completed) {
                if (!next[item.datasetId] || Date.parse(item.completedAt) > Date.parse(next[item.datasetId])) {
                  next[item.datasetId] = item.completedAt;
                }
              }
              return next;
            });
          }
        }
      } catch {
        // Keep an active job visible during transient connectivity failures.
      } finally {
        pending = false;
      }
    }
    pollRefresh();
    const timer = window.setInterval(pollRefresh, 5000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [isAuthenticated, isIndividualReportRoute, isResetRoute]);

  useEffect(() => {
    let isCancelled = false;

    async function bootstrap() {
      try {
        await refreshSession();
      } catch (sessionError) {
        if (!isCancelled) {
          setLoginError(sessionError.message);
        }
      } finally {
        if (!isCancelled) {
          setIsBootstrapping(false);
        }
      }
    }

    bootstrap();

    return () => {
      isCancelled = true;
    };
  }, []);

  useEffect(() => {
    if (isResetRoute) {
      validateResetLink(resetToken);
      return;
    }

    if (isAuthenticated && getPortalPath(authUser, routePath) !== routePath) return;

    if (isAuthenticated && isIndividualReportRoute) {
      loadIndividualReport();
    } else if (isAuthenticated) {
      loadDashboard();
      loadEmbeddedPowerBIState();
    } else {
      embedTokenRequestsRef.current.clear();
      setDashboard(emptyDashboard);
      setEmbeddedReports([]);
      setVisitedPowerBIReports([]);
      setSavedReportIds([]);
      setSavedPowerBIReportAccess({});
      setPowerBIReportAccess({});
      setAvailableReports([]);
      setSelectedPowerBIReports([]);
      setSelectedSurveyId(null);
    }
  }, [isAuthenticated, isResetRoute, isIndividualReportRoute]);

  useEffect(() => {
    if (!isAuthenticated || !runningPipelineRunIds) return;
    let cancelled = false;
    let timer;
    async function refreshRunningUpdate() {
      try {
        const runs = await Promise.all(runningPipelineRuns.map((run) => apiRequest(`/api/pipeline/runs/${run.id}`)));
        if (cancelled || runs.every((run) => run.status === "running")) return;
        const data = await apiRequest(`/api/dashboard${accessPreviewQuery(accessPreviewParams)}`);
        if (cancelled) return;
        setDashboard(data);
        setSelectedSurveyId((current) => current === null || data.surveys.some((survey) => survey.id === current)
          ? current : getLatestSurveyId(data.surveys));
        const failedRun = runs.find((run) => ["failed", "partial"].includes(run.status));
        if (failedRun) setError(failedRun.message || t("The update failed."));
      } catch (refreshError) {
        if (!cancelled) setError(t("Unable to refresh update status: ") + refreshError.message);
      } finally {
        if (!cancelled) timer = window.setTimeout(refreshRunningUpdate, 5000);
      }
    }
    timer = window.setTimeout(refreshRunningUpdate, 1200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isAuthenticated, runningPipelineRunIds]);

  useEffect(() => {
    const availableTabs = [
      "surveys",
      "uploads",
      ...embeddedReports.map((report) => `powerbi:${report.reportId}`),
    ];
    if (!availableTabs.includes(activeDashboardTab)) {
      setActiveDashboardTab("surveys");
    }
  }, [embeddedReports, activeDashboardTab]);

  useEffect(() => {
    if (!isAuthenticated || currentView !== "settings") {
      return;
    }

    if (activeSettingsSection === "profile") {
      return;
    }

    if (activeSettingsSection === "users") {
      loadUsers();
      loadRoles();
      return;
    }

    if (activeSettingsSection === "roles") {
      loadRoles();
      loadPowerBIAdminState();
      return;
    }

    if (activeSettingsSection === "powerbi") {
      loadPowerBIAdminState();
      return;
    }

    if (activeSettingsSection === "pipeline") {
      loadPipelineStatus();
    }
  }, [
    isAuthenticated,
    currentView,
    activeSettingsSection,
    canManageUsers,
    canManagePowerBI,
    canManagePipeline,
    savedReportIds,
  ]);

  useEffect(() => {
    setUserPage(1);
  }, [userSearch, userRoleFilter]);

  useEffect(() => {
    setRolePage(1);
  }, [roleSearch]);

  useEffect(() => {
    setSurveyPage(1);
  }, [surveyFilter, surveyPhaseFilter, sortConfig.key, sortConfig.direction]);

  useEffect(() => {
    setUploadPage(1);
  }, [uploadFilter, uploadFolderFilter, uploadSortConfig.key, uploadSortConfig.direction]);

  function handleCredentialsChange(field, value) {
    setLoginMessage("");
    setCredentials((current) => ({ ...current, [field]: value }));
    if (field === "email") {
      setForgotPasswordEmail(value);
    }
  }

  async function handleLoginSubmit(event) {
    event.preventDefault();
    setLoginError("");

    const emailValue = credentials.email.trim();
    if (!emailValue) {
      setLoginError(t("Email is required."));
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue)) {
      setLoginError(t("Enter a valid email address."));
      return;
    }

    try {
      const data = await apiRequest("/api/auth/login", {
        method: "POST",
        body: {
          ...credentials,
          email: emailValue,
        },
      });
      setAuthUser(data.user ?? null);
      setLoginMessage("");
      setCredentials({ email: "", password: "", remember: false });
      setCurrentView("dashboard");
      const landingPath = getPortalPath(data.user);
      setRoutePath(landingPath);
      window.history.replaceState({}, "", landingPath);
    } catch (submitError) {
      setLoginError(toFriendlyLoginError(submitError));
    }
  }

  function handleLoginKeyDown(event) {
    if (event.key !== "Enter" || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    event.preventDefault();
    event.currentTarget.requestSubmit();
  }

  function openForgotPassword() {
    setIsForgotPasswordVisible(true);
    setLoginError("");
    setLoginMessage("");
    setForgotPasswordEmail(credentials.email);
  }

  function closeForgotPassword() {
    setIsForgotPasswordVisible(false);
    setLoginError("");
  }

  async function handleForgotPasswordSubmit(event) {
    event.preventDefault();
    setLoginError("");
    setLoginMessage("");

    const emailValue = forgotPasswordEmail.trim().toLowerCase();
    if (!emailValue) {
      setLoginError(t("Email is required."));
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue)) {
      setLoginError(t("Enter a valid email address."));
      return;
    }

    setIsForgotPasswordSending(true);
    try {
      const data = await apiRequest("/api/auth/forgot-password", {
        method: "POST",
        body: { email: emailValue },
      });
      setCredentials((current) => ({ ...current, email: emailValue }));
      setLoginMessage(serverMessage(data.message) || t("If an active account exists for that email, a password reset email has been sent."));
      setIsForgotPasswordVisible(false);
    } catch (forgotError) {
      setLoginError(toFriendlyLoginError(forgotError));
    } finally {
      setIsForgotPasswordSending(false);
    }
  }

  async function handleLogout() {
    try {
      const data = await apiRequest("/api/auth/logout", { method: "POST" });
      setAuthUser(data.user ?? null);
      setProfileMessage("");
      setProfileError("");
      setRolesMessage("");
      setRolesError("");
      setPowerBIMessage("");
      setUsersMessage("");
      setIssuedResetLink(null);
    } catch (logoutError) {
      setLoginError(logoutError.message);
      setAuthUser(null);
    }
  }

  function handleClosePreview() {
    window.close();
  }

  function handleDashboardTabClick(tabKey) {
    if (tabKey.startsWith("powerbi:")) {
      const reportId = tabKey.slice("powerbi:".length);
      setVisitedPowerBIReports((current) => current.includes(reportId) ? current : [...current, reportId]);
    }
    setActiveDashboardTab(tabKey);
    window.requestAnimationFrame(() => {
      const tabShell = dashboardTabShellRef.current;
      if (!tabShell) {
        return;
      }
      const topOffset = 16;
      const targetTop = tabShell.getBoundingClientRect().top + window.scrollY - topOffset;
      window.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
    });
  }

  async function handleRunPipeline(version = pipelineVersion, forceRun = false) {
    if (isUpdating || runRequestRef.current) return;
    runRequestRef.current = true;
    setIsRunning(true);
    setError("");

    try {
      const runData = await apiRequest("/api/pipeline/run", {
        method: "POST",
        body: { pipelineVersion: version, forceRun },
      });
      const run = {id: runData.run_id, status: runData.status || "running", pipeline_version: version,
        message: runData.message, triggered_by_name: authUser.fullName, triggered_by_email: authUser.email};
      setDashboard((current) => ({...current, latest_run: run,
        latest_runs: {...current.latest_runs, [version]: run}}));
    } catch (runError) {
      await refreshPipelineView();
      setError(runError.message);
    } finally {
      runRequestRef.current = false;
      setIsRunning(false);
    }
  }

  async function handleRefreshPipelineStatus() {
    setPipelineError("");
    try {
      await refreshPipelineView();
    } catch (refreshError) {
      setPipelineError(refreshError.message);
    }
  }

  async function handlePullPipeline() {
    setIsPullingPipeline(true);
    setPipelineError("");
    setPipelineMessage("");
    setPipelineOutput("");

    try {
      const data = await apiRequest("/api/pipeline/pull", {
        method: "POST",
        body: { pipelineVersion: "V3" },
      });
      setPipelineStatus(data.after ?? data.before ?? null);
      setPipelineOutput(data.output || t("No output returned."));
      if (data.status === "blocked") {
        setPipelineError(data.output || t("Pipeline pull was blocked."));
      } else {
        setPipelineMessage(t("Pipeline code updated."));
      }
      await refreshPipelineView();
    } catch (pullError) {
      setPipelineError(pullError.message);
      try {
        await refreshPipelineView();
      } catch (statusError) {
        // The visible error above is the pull failure; status refresh is best-effort.
      }
    } finally {
      setIsPullingPipeline(false);
    }
  }

  async function handleSavePowerBIReports(event) {
    event.preventDefault();
    setIsSavingPowerBI(true);
    setPowerBIError("");
    setPowerBIMessage("");

    let autoRefreshSaved = false;
    try {
      const displayChanged = JSON.stringify(selectedPowerBIReports) !== JSON.stringify(savedReportIds) ||
        selectedPowerBIReports.some((reportId) => {
          const current = powerBIReportAccess[reportId] ?? { projectScope: "all", allowedProjectRefs: [] };
          const saved = savedPowerBIReportAccess[reportId] ?? { projectScope: "all", allowedProjectRefs: [] };
          return current.projectScope !== saved.projectScope ||
            JSON.stringify([...current.allowedProjectRefs].sort()) !== JSON.stringify([...saved.allowedProjectRefs].sort());
        });
      const autoRefreshChanged = JSON.stringify([...autoRefreshSettings.reportIds].sort()) !==
        JSON.stringify([...savedAutoRefreshSettings.reportIds].sort());
      if (autoRefreshChanged) {
        const saved = await apiRequest("/api/powerbi/auto-refresh", { method: "PUT", body: autoRefreshSettings });
        const autoSettings = { reportIds: saved.reportIds ?? [], capacityResourceId: saved.capacityResourceId ?? "" };
        setAutoRefreshSettings(autoSettings);
        setSavedAutoRefreshSettings(autoSettings);
        autoRefreshSaved = true;
      }
      if (!displayChanged) {
        setPowerBIMessage(t("Power BI dashboard settings updated."));
        return;
      }
      const data = await apiRequest("/api/powerbi/selections", {
        method: "PUT",
        body: {
          reports: selectedPowerBIReports.map((reportId) => ({
            reportId,
            projectScope: powerBIReportAccess[reportId]?.projectScope ?? "all",
            allowedProjectRefs: powerBIReportAccess[reportId]?.allowedProjectRefs ?? [],
          })),
        },
      });
      const selectedIds = (data.reports ?? []).map((report) => report.report_id);
      const savedAccess = {};
      (data.reports ?? []).forEach((report) => {
        savedAccess[report.report_id] = {
          projectScope: report.project_scope ?? "all",
          allowedProjectRefs: report.allowed_project_refs ?? [],
        };
      });
      setSavedReportIds(selectedIds);
      setSavedPowerBIReportAccess(savedAccess);
      setSelectedPowerBIReports(selectedIds);
      setPowerBIReportAccess((current) => {
        const nextAccess = { ...current };
        Object.entries(savedAccess).forEach(([reportId, access]) => {
          nextAccess[reportId] = access;
        });
        return nextAccess;
      });
      setPowerBIMessage(t("Power BI dashboard settings updated."));
      await loadEmbeddedPowerBIState();
    } catch (saveError) {
      setPowerBIError(autoRefreshSaved ? t("Automatic refresh saved, but dashboard display settings could not be saved. {{value0}}", { value0: saveError.message }) : saveError.message);
    } finally {
      setIsSavingPowerBI(false);
    }
  }

  async function handleRefreshPowerBIReport(report) {
    const datasetId = report.datasetId;
    if (!datasetId) {
      setPowerBIError(t("This report does not expose a semantic model ID."));
      return;
    }

    setRefreshingPowerBIDatasetId(datasetId);
    setPowerBIError("");
    setPowerBIMessage("");

    try {
      const data = await apiRequest("/api/powerbi/refresh", {
        method: "POST",
        body: { datasetId },
      });
      setAutoRefreshJob(data.job);
      setObservedRefreshJobId(data.job?.id ?? null);
      setPowerBIMessage("");
    } catch (refreshError) {
      setPowerBIError(refreshError.message);
    } finally {
      setRefreshingPowerBIDatasetId("");
    }
  }

  function handleSort(columnKey) {
    setSortConfig((current) => {
      if (current.key === columnKey) {
        return {
          key: columnKey,
          direction: current.direction === "asc" ? "desc" : "asc",
        };
      }

      return {
        key: columnKey,
        direction: columnKey === "last_submission_at" ? "desc" : "asc",
      };
    });
  }

  function handleUploadSort(columnKey) {
    setUploadSortConfig((current) => {
      if (current.key === columnKey) {
        return {
          key: columnKey,
          direction: current.direction === "asc" ? "desc" : "asc",
        };
      }

      return {
        key: columnKey,
        direction: columnKey === "uploaded_at" ? "desc" : "asc",
      };
    });
  }

  function togglePowerBIReport(reportId) {
    setSelectedPowerBIReports((current) => {
      if (current.includes(reportId)) {
        return current.filter((item) => item !== reportId);
      }
      return [...current, reportId];
    });
  }

  function handlePowerBIReportAccessChange(reportId, projectScope) {
    setPowerBIReportAccess((current) => ({
      ...current,
      [reportId]: {
        projectScope,
        allowedProjectRefs: current[reportId]?.allowedProjectRefs ?? [],
      },
    }));
  }

  function togglePowerBIReportProject(reportId, projectRef) {
    setPowerBIReportAccess((current) => {
      const currentAccess = current[reportId] ?? { projectScope: "all", allowedProjectRefs: [] };
      const currentRefs = currentAccess.allowedProjectRefs ?? [];
      return {
        ...current,
        [reportId]: {
          ...currentAccess,
          allowedProjectRefs: currentRefs.includes(projectRef)
            ? currentRefs.filter((item) => item !== projectRef)
            : [...currentRefs, projectRef],
        },
      };
    });
  }

  function handleNewUserChange(field, value) {
    setNewUserForm((current) => ({ ...current, [field]: value }));
  }

  function resetUserForm() {
    setEditingUserId(null);
    setIsUserFormVisible(false);
    setNewUserForm({
      email: "",
      preferredLanguage: "",
      fullName: "",
      role: roles[0]?.name ?? "viewer",
      password: "",
      allowedProjectRefs: [],
    });
  }

  function startCreatingUser() {
    setEditingUserId(null);
    setNewUserForm({
      email: "",
      preferredLanguage: "",
      fullName: "",
      role: roles[0]?.name ?? "viewer",
      password: "",
      allowedProjectRefs: [],
    });
    setUsersError("");
    setUsersMessage("");
    setIsUserFormVisible(true);
  }

  function startEditingUser(user) {
    setEditingUserId(user.id);
    setIsUserFormVisible(true);
    setNewUserForm({
      email: user.email,
      preferredLanguage: user.preferredLanguage ?? "",
      fullName: user.fullName || "",
      role: user.primaryRole || user.roles[0] || roles[0]?.name || "viewer",
      password: "",
      allowedProjectRefs: user.allowedProjectRefs ?? [],
    });
    setUsersError("");
    setUsersMessage("");
    scrollToSettingsSectionHeading();
  }

  function handleProfileChange(field, value) {
    setProfileForm((current) => ({ ...current, [field]: value }));
  }

  function handlePasswordChange(field, value) {
    setPasswordChangeForm((current) => ({ ...current, [field]: value }));
  }

  function resetRoleForm() {
    setIsRoleFormVisible(false);
    setRoleForm({
      id: null,
      name: "",
      description: "",
      projectScope: "all",
      allowedProjectRefs: [],
      uploadScope: "all",
    });
  }

  function startCreatingRole() {
    setRoleForm({
      id: null,
      name: "",
      description: "",
      projectScope: "all",
      allowedProjectRefs: [],
      uploadScope: "all",
    });
    setRolesError("");
    setRolesMessage("");
    setIsRoleFormVisible(true);
  }

  function handleRoleFieldChange(field, value) {
    setRoleForm((current) => ({ ...current, [field]: value }));
  }

  function toggleUserProjectAccess(projectRef) {
    setNewUserForm((current) => {
      const currentValues = current.allowedProjectRefs ?? [];
      return {
        ...current,
        allowedProjectRefs: currentValues.includes(projectRef)
          ? currentValues.filter((item) => item !== projectRef)
          : [...currentValues, projectRef],
      };
    });
  }

  function startEditingRole(role) {
    setIsRoleFormVisible(true);
    setRoleForm({
      id: role.id,
      name: role.name,
      description: role.description || "",
      projectScope: role.projectScope,
      allowedProjectRefs: role.allowedProjectRefs ?? [],
      uploadScope: role.uploadScope ?? "all",
    });
    setRolesError("");
    setRolesMessage("");
    scrollToSettingsSectionHeading();
  }

  async function handleSaveProfile(event) {
    event.preventDefault();
    setIsSavingProfile(true);
    setProfileError("");
    setProfileMessage("");

    const emailValue = profileForm.email.trim().toLowerCase();
    if (!emailValue) {
      setProfileError(t("Email is required."));
      setIsSavingProfile(false);
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue)) {
      setProfileError(t("Enter a valid email address."));
      setIsSavingProfile(false);
      return;
    }

    try {
      const data = await apiRequest("/api/auth/profile", {
        method: "PATCH",
        body: {
          email: emailValue,
          fullName: profileForm.fullName.trim(),
        },
      });
      if (sessionAccessKey(data.user) !== authAccessKey) {
        reloadForAccessChange(data.user);
        return;
      }
      setAuthUser(data.user ?? null);
      setProfileMessage(t("Profile updated."));
    } catch (saveError) {
      setProfileError(saveError.message);
    } finally {
      setIsSavingProfile(false);
    }
  }

  async function handleChangePassword(event) {
    event.preventDefault();
    setIsChangingPassword(true);
    setProfileError("");
    setProfileMessage("");

    if (passwordChangeForm.newPassword !== passwordChangeForm.confirmPassword) {
      setProfileError(t("New passwords do not match."));
      setIsChangingPassword(false);
      return;
    }

    try {
      const data = await apiRequest("/api/auth/change-password", {
        method: "POST",
        body: {
          currentPassword: passwordChangeForm.currentPassword,
          newPassword: passwordChangeForm.newPassword,
        },
      });
      setAuthUser(data.user ?? null);
      setPasswordChangeForm({
        currentPassword: "",
        newPassword: "",
        confirmPassword: "",
      });
      setProfileMessage(serverMessage(data.message) || t("Password updated successfully."));
    } catch (changeError) {
      setProfileError(changeError.message);
    } finally {
      setIsChangingPassword(false);
    }
  }

  async function handleSaveRole(event) {
    event.preventDefault();
    setIsSavingRole(true);
    setRolesError("");
    setRolesMessage("");

    try {
      const path = roleForm.id ? `/api/admin/roles/${roleForm.id}` : "/api/admin/roles";
      const method = roleForm.id ? "PATCH" : "POST";
      const data = await apiRequest(path, {
        method,
        body: roleForm,
      });
      const savedRole = data.role;
      setRoles((current) => {
        const nextRoles = roleForm.id
          ? current.map((role) => (role.id === savedRole.id ? savedRole : role))
          : [...current, savedRole];
        return [...nextRoles].sort((left, right) => left.name.localeCompare(right.name));
      });
      setRolesMessage(roleForm.id ? t("Role updated.") : t("Role created."));
      resetRoleForm();
    } catch (saveError) {
      setRolesError(saveError.message);
    } finally {
      setIsSavingRole(false);
    }
  }

  async function handleDeleteRole(role) {
    setDeletingRoleId(role.id);
    setRolesError("");
    setRolesMessage("");

    try {
      await apiRequest(`/api/admin/roles/${role.id}`, {
        method: "DELETE",
      });
      setRoles((current) => current.filter((item) => item.id !== role.id));
      if (roleForm.id === role.id) {
        resetRoleForm();
      }
      setRolesMessage(t("Deleted role {{value0}}.", { value0: role.name }));
    } catch (deleteError) {
      setRolesError(deleteError.message);
    } finally {
      setDeletingRoleId(null);
    }
  }

  function openUserPreview(user) {
    window.open(`/?userPreviewId=${encodeURIComponent(user.id)}`, "_blank", "noopener,noreferrer");
  }

  async function handleCreateUser(event) {
    event.preventDefault();
    setIsCreatingUser(true);
    setUsersError("");
    setUsersMessage("");

    const emailValue = newUserForm.email.trim().toLowerCase();
    const passwordValue = newUserForm.password;
    if (!emailValue) {
      setUsersError(t("Email is required."));
      setIsCreatingUser(false);
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailValue)) {
      setUsersError(t("Enter a valid email address."));
      setIsCreatingUser(false);
      return;
    }
    if (!newUserForm.role) {
      setUsersError(t("Select a role."));
      setIsCreatingUser(false);
      return;
    }
    if (!editingUserId && passwordValue.length < 8) {
      setUsersError(t("Temporary password must be at least 8 characters."));
      setIsCreatingUser(false);
      return;
    }

    try {
      const path = editingUserId ? `/api/admin/users/${editingUserId}` : "/api/admin/users";
      const method = editingUserId ? "PATCH" : "POST";
      const body = editingUserId
        ? {
            email: emailValue,
            fullName: newUserForm.fullName,
            preferredLanguage: newUserForm.preferredLanguage || null,
            role: newUserForm.role,
            allowedProjectRefs: newUserForm.allowedProjectRefs,
          }
        : {
            ...newUserForm,
            preferredLanguage: newUserForm.preferredLanguage || null,
            email: emailValue,
            password: passwordValue,
          };
      const data = await apiRequest(path, {
        method,
        body,
      });
      setUsers((current) => {
        const nextUsers = editingUserId
          ? current.map((user) => (user.id === data.user.id ? data.user : user))
          : [...current, data.user];
        return [...nextUsers].sort((left, right) => left.email.localeCompare(right.email));
      });
      if (data.user.id === authUser?.id && sessionAccessKey(data.user) !== authAccessKey) {
        reloadForAccessChange(data.user);
        return;
      }
      if (data.user.id === authUser?.id) setAuthUser(data.user);
      if (editingUserId) {
        setUsersMessage(data.sessionsReset
          ? t("Updated {{value0}}. Their role changed; they must sign in again.", { value0: data.user.email })
          : t("Updated {{value0}}.", { value0: data.user.email }));
      } else if (data.email?.sent) {
        setUsersMessage(t("Created {{value0}} and sent the password reset email.", { value0: data.user.email }));
      } else if (data.email?.attempted) {
        setUsersMessage(t("Created {{value0}}, but the reset email was not sent: {{value1}}", { value0: data.user.email, value1: data.email.error }));
      } else {
        setUsersMessage(t("Created {{value0}}. Email is not enabled.", { value0: data.user.email }));
      }
      resetUserForm();
    } catch (createError) {
      setUsersError(createError.message);
    } finally {
      setIsCreatingUser(false);
    }
  }

  async function handleDeleteEditingUser() {
    if (!editingUserId) {
      return;
    }
    const userLabel = newUserForm.email || t("this user");
    if (!window.confirm(t("Delete {{value0}}? This cannot be undone.", { value0: userLabel }))) {
      return;
    }

    setDeletingUserId(editingUserId);
    setUsersError("");
    setUsersMessage("");

    try {
      const data = await apiRequest(`/api/admin/users/${editingUserId}`, {
        method: "DELETE",
      });
      setUsers((current) => current.filter((user) => user.id !== data.userId));
      setUsersMessage(t("Deleted {{value0}}.", { value0: userLabel }));
      resetUserForm();
    } catch (deleteError) {
      setUsersError(deleteError.message);
    } finally {
      setDeletingUserId(null);
    }
  }

  async function handleGenerateResetLink(user) {
    setIssuingResetUserId(user.id);
    setUsersError("");
    setUsersMessage("");
    setCopiedResetLink(false);

    try {
      const data = await apiRequest(`/api/admin/users/${user.id}/reset-link`, {
        method: "POST",
      });
      setIssuedResetLink({
        userId: user.id,
        userEmail: user.email,
        resetUrl: data.resetUrl,
        expiresAt: data.expiresAt,
        email: data.email,
      });
      setUsersMessage(t("Created a reset link for {{value0}}. Copy it or send it by email below.", { value0: user.email }));
      scrollToSettingsSectionHeading();
    } catch (issueError) {
      setUsersError(issueError.message);
      setIssuedResetLink(null);
    } finally {
      setIssuingResetUserId(null);
    }
  }

  async function handleSendIssuedResetEmail() {
    if (!issuedResetLink?.userId || !issuedResetLink?.resetUrl) {
      return;
    }

    setEmailingResetUserId(issuedResetLink.userId);
    setUsersError("");
    setUsersMessage("");

    try {
      const data = await apiRequest(`/api/admin/users/${issuedResetLink.userId}/reset-email`, {
        method: "POST",
        body: {
          resetUrl: issuedResetLink.resetUrl,
          expiresAt: issuedResetLink.expiresAt,
        },
      });
      setIssuedResetLink((current) => ({
        ...(current ?? {}),
        email: data.email,
      }));
      if (data.email?.sent) {
        setUsersMessage(t("Sent the reset link to {{value0}}.", { value0: issuedResetLink.userEmail }));
      } else if (data.email?.attempted) {
        setUsersMessage(t("The reset email was not sent: {{value0}}", { value0: data.email.error }));
      } else {
        setUsersMessage(t("Email is not enabled. Copy the reset link instead."));
      }
    } catch (sendError) {
      setUsersError(sendError.message);
    } finally {
      setEmailingResetUserId(null);
    }
  }

  async function handleCopyResetLink() {
    if (!issuedResetLink?.resetUrl) {
      return;
    }

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(issuedResetLink.resetUrl);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = issuedResetLink.resetUrl;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.top = "-1000px";
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand("copy");
        document.body.removeChild(textarea);
      }
      setCopiedResetLink(true);
      window.setTimeout(() => setCopiedResetLink(false), 1800);
    } catch (copyError) {
      setUsersError(t("Unable to copy the reset link."));
    }
  }

  async function handleResetPasswordSubmit(event) {
    event.preventDefault();
    setResetFormError("");
    setResetFormMessage("");

    if (resetForm.password !== resetForm.confirmPassword) {
      setResetFormError(t("Passwords do not match."));
      return;
    }

    setIsResetSubmitting(true);
    try {
      const data = await apiRequest("/api/auth/reset-password", {
        method: "POST",
        body: {
          token: resetToken,
          password: resetForm.password,
        },
      });
      setResetFormMessage(serverMessage(data.message) || t("Password updated."));
      setResetForm({ password: "", confirmPassword: "" });
      setResetValidationError("");
      setResetTokenExpiresAt("");
      setIsResetComplete(true);
      window.setTimeout(() => {
        const params = new URLSearchParams({ passwordReset: "success" });
        if (resetEmail) {
          params.set("email", resetEmail);
        }
        navigateTo(`/?${params.toString()}`);
      }, 1200);
    } catch (submitError) {
      setResetFormError(submitError.message);
    } finally {
      setIsResetSubmitting(false);
    }
  }

  const normalizedFilter = surveyFilter.trim().toLowerCase();
  const surveyPhaseOptions = [...new Set(dashboard.surveys.map((survey) => survey.phase).filter(Boolean))].sort((left, right) =>
    left.localeCompare(right),
  );
  const filteredSurveys = dashboard.surveys.filter((survey) => {
    const matchesPhase = !surveyPhaseFilter || survey.phase === surveyPhaseFilter;
    if (!matchesPhase) {
      return false;
    }
    if (!normalizedFilter) {
      return true;
    }

    return [
      survey.survey_name,
      survey.country,
      survey.client,
      survey.phase,
      survey.project_ref,
      survey.assessor,
      survey.pipeline_version,
      survey.source_survey,
      survey.preview?.entity_type_label,
    ]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(normalizedFilter));
  });
  const sortedSurveys = [...filteredSurveys].sort((left, right) => {
    const column = surveyColumns.find((item) => item.key === sortConfig.key) ?? surveyColumns[0];
    const comparison = compareSurveyValues(left[column.key], right[column.key], column.type);
    return sortConfig.direction === "asc" ? comparison : -comparison;
  });
  const surveyPageCount = Math.max(1, Math.ceil(sortedSurveys.length / DASHBOARD_TABLE_PAGE_SIZE));
  const activeSurveyPage = Math.min(surveyPage, surveyPageCount);
  const paginatedSurveys = sortedSurveys.slice(
    (activeSurveyPage - 1) * DASHBOARD_TABLE_PAGE_SIZE,
    activeSurveyPage * DASHBOARD_TABLE_PAGE_SIZE,
  );
  const normalizedUploadFilter = uploadFilter.trim().toLowerCase();
  const uploadsWithFolders = groupProjectFiles(dashboard.uploads.map((item) => ({
    ...item,
    folder: getSharePointFolder(item),
  })));
  const uploadFolderOptions = [...new Set(uploadsWithFolders.map((item) => item.folder).filter(Boolean))].sort((left, right) =>
    left.localeCompare(right),
  );
  const filteredUploads = uploadsWithFolders.filter((item) => {
    const matchesFolder = !uploadFolderFilter || item.folder === uploadFolderFilter;
    const matchesText =
      !normalizedUploadFilter ||
      [item.file_name, item.folder, item.local_path, item.sharepoint_path, item.status, item.web_url]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(normalizedUploadFilter));

    return matchesFolder && matchesText;
  });
  const sortedUploads = [...filteredUploads].sort((left, right) => {
    const column = uploadColumns.find((item) => item.key === uploadSortConfig.key) ?? uploadColumns[0];
    const leftValue = column.key === "web_url" ? left.web_url || t("N/A") : left[column.key];
    const rightValue = column.key === "web_url" ? right.web_url || t("N/A") : right[column.key];
    const comparison = compareSurveyValues(leftValue, rightValue, column.type);
    return uploadSortConfig.direction === "asc" ? comparison : -comparison;
  });
  const uploadPageCount = Math.max(1, Math.ceil(sortedUploads.length / DASHBOARD_TABLE_PAGE_SIZE));
  const activeUploadPage = Math.min(uploadPage, uploadPageCount);
  const paginatedUploads = sortedUploads.slice(
    (activeUploadPage - 1) * DASHBOARD_TABLE_PAGE_SIZE,
    activeUploadPage * DASHBOARD_TABLE_PAGE_SIZE,
  );
  const userRoleOptions = Array.from(
    new Set([
      ...roles.map((role) => role.name),
      ...users.flatMap((user) => user.roles ?? []),
    ].filter(Boolean)),
  ).sort((left, right) => left.localeCompare(right));
  const normalizedUserFilter = userSearch.trim().toLowerCase();
  const normalizedUserRoleFilter = userRoleFilter.trim().toLowerCase();
  const filteredUsers = users.filter((user) => {
    const matchesText =
      !normalizedUserFilter ||
      [user.email, user.fullName, user.primaryRole, ...(user.roles ?? []), ...(user.allowedProjectRefs ?? [])]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(normalizedUserFilter));
    const matchesRole =
      !normalizedUserRoleFilter ||
      (user.roles ?? [])
        .filter(Boolean)
        .some((value) => String(value).toLowerCase() === normalizedUserRoleFilter);

    return matchesText && matchesRole;
  });
  const userPageCount = Math.max(1, Math.ceil(filteredUsers.length / SETTINGS_TABLE_PAGE_SIZE));
  const activeUserPage = Math.min(userPage, userPageCount);
  const paginatedUsers = filteredUsers.slice(
    (activeUserPage - 1) * SETTINGS_TABLE_PAGE_SIZE,
    activeUserPage * SETTINGS_TABLE_PAGE_SIZE,
  );
  const normalizedRoleFilter = roleSearch.trim().toLowerCase();
  const filteredRoles = roles.filter((role) => {
    if (!normalizedRoleFilter) {
      return true;
    }
    return [
      role.name,
      role.description,
      role.projectScope,
      role.uploadScope,
    ]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(normalizedRoleFilter));
  });
  const rolePageCount = Math.max(1, Math.ceil(filteredRoles.length / SETTINGS_TABLE_PAGE_SIZE));
  const activeRolePage = Math.min(rolePage, rolePageCount);
  const paginatedRoles = filteredRoles.slice(
    (activeRolePage - 1) * SETTINGS_TABLE_PAGE_SIZE,
    activeRolePage * SETTINGS_TABLE_PAGE_SIZE,
  );

  const selectedPipelineRun = dashboard.latest_runs?.[pipelineVersion] ??
    (dashboard.latest_run?.pipeline_version === pipelineVersion ? dashboard.latest_run : null);
  const settingsPipelineRun = dashboard.latest_pipeline_runs?.V3 ??
    (dashboard.latest_run?.pipeline_version === "V3" && dashboard.latest_run?.status !== "skipped"
      ? dashboard.latest_run : null);
  const selectedSurvey = dashboard.surveys.find((survey) => survey.id === selectedSurveyId) ?? null;
  const uniqueProjectCount = new Set(dashboard.surveys.map((survey) => `${survey.pipeline_version}:${survey.project_ref || survey.project_key}`)).size;
  const totalSubmissions = dashboard.surveys.reduce((sum, survey) => sum + survey.submission_count, 0);
  const lastSubmissionAt = dashboard.surveys.reduce((latest, survey) => {
    const candidate = survey.last_submission_at;
    if (!candidate) {
      return latest;
    }
    if (!latest) {
      return candidate;
    }
    return new Date(candidate).getTime() > new Date(latest).getTime() ? candidate : latest;
  }, null);
  const selectedPreview = selectedSurvey?.preview ?? {};
  const dailySubmissionCounts = selectedPreview.daily_submission_counts ?? [];
  const entityDailyCounts = selectedPreview.entity_daily_counts ?? [];
  const enumeratorDailyCounts = selectedPreview.enumerator_daily_counts ?? [];
  const dailySubmissionRows = dailySubmissionCounts.map((item) => {
    const entityTypes = entityDailyCounts
      .filter((entry) => entry.date === item.date)
      .sort(
        (left, right) =>
          Number(right.count ?? 0) - Number(left.count ?? 0) ||
          String(left.entity_type ?? "").localeCompare(String(right.entity_type ?? "")),
      )
      .map((entry) => `${entry.entity_type || t("Unknown entity type")} (${entry.count ?? 0})`);
    const enumerators = enumeratorDailyCounts
      .filter((entry) => entry.date === item.date)
      .sort(
        (left, right) =>
          Number(right.count ?? 0) - Number(left.count ?? 0) ||
          String(left.enumerator ?? "").localeCompare(String(right.enumerator ?? "")),
      )
      .map((entry) => `${entry.enumerator || t("Unknown enumerator")} (${entry.count ?? 0})`);

    return {
      ...item,
      entityTypes,
      enumerators,
    };
  });
  const uniqueEnumerators = selectedPreview.active_enumerator_count ?? 0;
  const entityTypeTotals = formatList(selectedPreview.entity_type_totals ?? selectedPreview.most_entity_types ?? []);
  const mostTargetGroups = formatList(selectedPreview.most_target_groups ?? []);
  const enabledModules = buildEnabledModules(selectedSurvey);
  const projectLabels = Object.fromEntries(dashboard.surveys.map((survey) => [
    survey.project_key || survey.survey_name,
    `${survey.survey_name} (${survey.pipeline_version || "V3"})`,
  ]));
  const projectOptions = Object.keys(projectLabels).sort((left, right) => projectLabels[left].localeCompare(projectLabels[right]));
  const selectedUserRole = roles.find((role) => role.name === newUserForm.role) ?? null;
  const isUserProjectSpecific = selectedUserRole?.projectScope === "restricted";
  const projectSpecificPowerBIReports = availableReports.filter(
    (report) =>
      selectedPowerBIReports.includes(report.id) &&
      (powerBIReportAccess[report.id]?.projectScope ?? "all") === "restricted",
  );
  const activeSettings =
    visibleSettingsSections.find((section) => section.key === activeSettingsSection) ?? visibleSettingsSections[0];
  const dashboardTabs = [
    { key: "surveys", label: t("Survey overview") },
    ...(canSeeUploads ? [{ key: "uploads", label: t("Data files") }] : []),
    ...embeddedReports.map((report) => ({
      key: `powerbi:${report.reportId}`,
      label: report.reportName || t("Power BI dashboard"),
    })),
  ];

  if (isBootstrapping) {
    return (
      <main className="login-shell">
        <section className="login-card">
          <p className="eyebrow">{t("Survey data management")}</p>
          <AlpMetricsPortalBrand />
          <p className="hero-text">{t("Loading workspace…")}</p>
        </section>
      </main>
    );
  }

  if (isResetRoute) {
    return (
      <main className="login-shell">
        <section className="login-card">
          <p className="eyebrow">{t("Password reset")}</p>
          {languagePicker}
          <h1>{t("Set a new password")}</h1>

          {isResetValidating ? <p className="run-note">{t("Checking reset link...")}</p> : null}
          {resetValidationError && !isResetValidating ? <p className="login-error">{resetValidationError}</p> : null}
          {resetEmail && !resetValidationError ? <p className="run-note">{t("Resetting password for")} {resetEmail}.</p> : null}
          {resetTokenExpiresAt ? <p className="run-note">{t("This link expires on")} {formatDate(resetTokenExpiresAt)}.</p> : null}
          {resetFormMessage ? <p className="run-note">{resetFormMessage}</p> : null}

          {!resetValidationError && !isResetValidating && !isResetComplete ? (
            <form className="login-form" onSubmit={handleResetPasswordSubmit} noValidate>
              <label htmlFor="new-password">{t("New password")}</label>
              <input
                id="new-password"
                type="password"
                value={resetForm.password}
                onChange={(event) => setResetForm((current) => ({ ...current, password: event.target.value }))}
                autoComplete="new-password"
              />

              <label htmlFor="confirm-password">{t("Confirm password")}</label>
              <input
                id="confirm-password"
                type="password"
                value={resetForm.confirmPassword}
                onChange={(event) => setResetForm((current) => ({ ...current, confirmPassword: event.target.value }))}
                autoComplete="new-password"
              />

              <button type="submit" disabled={isResetSubmitting}>
                {isResetSubmitting ? t("Updating password...") : t("Update password")}
              </button>
              {resetFormError ? <p className="login-error">{resetFormError}</p> : null}
            </form>
          ) : null}

          <button type="button" className="secondary-button login-secondary-button" onClick={() => navigateTo("/")}>
            {t("Back to sign in")}
          </button>
        </section>
      </main>
    );
  }

  if (!isAuthenticated) {
    return (
      <main className="login-shell">
        <section className="login-card">
          <p className="eyebrow">{t("Survey data management")}</p>
          <AlpMetricsPortalBrand />

          {languagePicker}
          {!isForgotPasswordVisible ? (
            <form className="login-form" onSubmit={handleLoginSubmit} onKeyDown={handleLoginKeyDown} noValidate>
              {loginMessage ? <p className="login-success">{loginMessage}</p> : null}
              <label htmlFor="email">{t("Email")}</label>
              <input
                id="email"
                type="text"
                value={credentials.email}
                onChange={(event) => handleCredentialsChange("email", event.target.value)}
                autoComplete="username"
                inputMode="email"
              />

              <label htmlFor="password">{t("Password")}</label>
              <input
                id="password"
                type="password"
                value={credentials.password}
                onChange={(event) => handleCredentialsChange("password", event.target.value)}
                autoComplete="current-password"
              />

              <label className="login-checkbox-row" htmlFor="remember">
                <input
                  id="remember"
                  type="checkbox"
                  checked={credentials.remember}
                  onChange={(event) => handleCredentialsChange("remember", event.target.checked)}
                />
                <span>{t("Remember me")}</span>
              </label>

              <button type="submit">{t("Sign in")}</button>
              {loginError ? <p className="login-error">{loginError}</p> : null}
            </form>
          ) : (
            <form className="login-form" onSubmit={handleForgotPasswordSubmit} noValidate>
              {loginMessage ? <p className="login-success">{loginMessage}</p> : null}
              <label htmlFor="forgot-password-email">{t("Email")}</label>
              <input
                id="forgot-password-email"
                type="email"
                value={forgotPasswordEmail}
                onChange={(event) => {
                  setLoginMessage("");
                  setForgotPasswordEmail(event.target.value);
                }}
                autoComplete="username"
                inputMode="email"
              />

              <button type="submit" disabled={isForgotPasswordSending}>
                {isForgotPasswordSending ? t("Sending...") : t("Send reset email")}
              </button>
              {loginError ? <p className="login-error">{loginError}</p> : null}
              <button type="button" className="secondary-button login-secondary-button" onClick={closeForgotPassword}>
                {t("Back to sign in")}
              </button>
            </form>
          )}

          {!isForgotPasswordVisible ? (
            <button type="button" className="login-link-button" onClick={openForgotPassword}>
              {t("Forgot your password?")}
            </button>
          ) : null}
        </section>
      </main>
    );
  }

  if (isIndividualReportRoute) {
    return (
      <main className="page-shell dashboard-shell">
        <section className="hero-card">
          <div className="hero-copy">
            <p className="eyebrow">{t("Individual report")}</p>
            <AlpMetricsPortalBrand />
          </div>
          <div className="run-panel">
            {languagePicker}
            <button type="button" className="secondary-button" onClick={handleLogout}>
              {t("Log out")}
            </button>
            <p className="run-note">{t("Signed in as:")} {authUser.email}</p>
          </div>
        </section>

        {isIndividualReportLoading ? <section className="table-empty">{t("Loading your report...")}</section> : null}
        {individualReportError ? <section className="alert-card">{individualReportError}</section> : null}
        {individualReport ? <EmbeddedPowerBIReport report={individualReport} renewToken={(reportId) => renewPowerBIToken(reportId, true)} showLastRefresh={false} /> : null}

        <BrandingFooter />
      </main>
    );
  }

  const settingsView = currentView === "settings" ? (
      <main className="page-shell">
        <section className="hero-card">
          <div className="hero-copy">
            <p className="eyebrow">{t("Workspace configuration")}</p>
            <h1>{t("Settings")}</h1>
            <p className="hero-text">{t("Manage profile info, access, dashboards, and data sources.")}</p>
          </div>

          <div className="run-panel">
            {languagePicker}
            <button type="button" onClick={() => setCurrentView("dashboard")}>
              {t("Back to home")}
            </button>
            <button type="button" className="secondary-button" onClick={handleLogout}>
              {t("Log out")}
            </button>
            <p className="run-note">
              {t("Active section:")} <strong>{t(activeSettings.label)}</strong>
            </p>
          </div>
        </section>

        {(profileError || profileMessage) && activeSettingsSection === "profile" ? (
          <section className={`alert-card${profileMessage && !profileError ? " alert-card-success" : ""}`}>
            {profileError || profileMessage}
          </section>
        ) : null}
        {(powerBIError || powerBIMessage) && activeSettingsSection === "powerbi" ? (
          <section className={`alert-card${powerBIMessage && !powerBIError ? " alert-card-success" : ""}`}>
            {powerBIError || powerBIMessage}
          </section>
        ) : null}
        {showRefreshStatus && autoRefreshJob?.trigger === "manual" && activeSettingsSection === "powerbi" ? (
          <section className="alert-card" role="status">
            {refreshStatusMessage}
            {autoRefreshJob.error ? ` ${autoRefreshJob.error}` : ""}
          </section>
        ) : null}
        {(usersError || usersMessage) && activeSettingsSection === "users" ? (
          <section className={`alert-card${usersMessage && !usersError ? " alert-card-success" : ""}`}>
            {usersError || usersMessage}
          </section>
        ) : null}
        {(rolesError || rolesMessage) && activeSettingsSection === "roles" ? (
          <section className={`alert-card${rolesMessage && !rolesError ? " alert-card-success" : ""}`}>
            {rolesError || rolesMessage}
          </section>
        ) : null}
        {(pipelineError || pipelineMessage) && activeSettingsSection === "pipeline" ? (
          <section className={`alert-card${pipelineMessage && !pipelineError ? " alert-card-success" : ""}`}>
            {pipelineError || pipelineMessage}
          </section>
        ) : null}

        <section className="settings-layout">
          <aside className="settings-sidebar detail-card">
            <div className="section-heading">
              <h2>{t("Settings sections")}</h2>
              <p>{t("Select an area to configure.")}</p>
            </div>

            <div className="settings-nav">
              {visibleSettingsSections.map((section) => (
                <button
                  key={section.key}
                  type="button"
                  className={`settings-nav-button${section.key === activeSettingsSection ? " settings-nav-button-active" : ""}`}
                  onClick={() => setActiveSettingsSection(section.key)}
                >
                  <span>{t(section.label)}</span>
                  <small>{t(section.description)}</small>
                </button>
              ))}
            </div>
          </aside>

          <section className="settings-content detail-card">
            <div className="section-heading" ref={settingsSectionHeadingRef}>
              <h2>{t(activeSettings.label)}</h2>
              <p>{t(activeSettings.description)}</p>
            </div>

            {activeSettingsSection === "profile" ? (
              <div className="settings-stack">
                <form className="powerbi-settings-form" onSubmit={handleSaveProfile} noValidate>
                  <div className="settings-summary">
                    <div className="stat-card compact-stat-card">
                      <span>{t("Current role")}</span>
                      <strong>{userRoles.join(", ")}</strong>
                    </div>
                    <div className="stat-card compact-stat-card">
                      <span>{t("Account email")}</span>
                      <strong>{authUser.email}</strong>
                    </div>
                  </div>

                  <div className="filter-row">
                    <label className="filter-label" htmlFor="profile-full-name">
                      {t("Full name")}
                    </label>
                    <input
                      id="profile-full-name"
                      type="text"
                      value={profileForm.fullName}
                      onChange={(event) => handleProfileChange("fullName", event.target.value)}
                      autoComplete="name"
                    />
                  </div>

                  <div className="filter-row">
                    <label className="filter-label" htmlFor="profile-email">
                      {t("Email")}
                    </label>
                    <input
                      id="profile-email"
                      type="text"
                      value={profileForm.email}
                      onChange={(event) => handleProfileChange("email", event.target.value)}
                      autoComplete="email"
                      inputMode="email"
                    />
                  </div>

                  <div className="settings-actions">
                    <button type="submit" disabled={isSavingProfile}>
                      {isSavingProfile ? t("Saving profile...") : t("Save profile")}
                    </button>
                  </div>
                </form>

                <form className="powerbi-settings-form" onSubmit={handleChangePassword} noValidate>
                  <div className="section-heading">
                    <h2>{t("Change password")}</h2>
                    <p>{t("Confirm your current password before setting a new one.")}</p>
                  </div>

                  <div className="filter-row">
                    <label className="filter-label" htmlFor="current-password">
                      {t("Current password")}
                    </label>
                    <input
                      id="current-password"
                      type="password"
                      value={passwordChangeForm.currentPassword}
                      onChange={(event) => handlePasswordChange("currentPassword", event.target.value)}
                      autoComplete="current-password"
                    />
                  </div>

                  <div className="filter-row">
                    <label className="filter-label" htmlFor="new-account-password">
                      {t("New password")}
                    </label>
                    <input
                      id="new-account-password"
                      type="password"
                      value={passwordChangeForm.newPassword}
                      onChange={(event) => handlePasswordChange("newPassword", event.target.value)}
                      autoComplete="new-password"
                    />
                  </div>

                  <div className="filter-row">
                    <label className="filter-label" htmlFor="confirm-account-password">
                      {t("Confirm new password")}
                    </label>
                    <input
                      id="confirm-account-password"
                      type="password"
                      value={passwordChangeForm.confirmPassword}
                      onChange={(event) => handlePasswordChange("confirmPassword", event.target.value)}
                      autoComplete="new-password"
                    />
                  </div>

                  <div className="settings-actions">
                    <button type="submit" disabled={isChangingPassword}>
                      {isChangingPassword ? t("Updating password...") : t("Update password")}
                    </button>
                  </div>
                </form>
              </div>
            ) : null}

            {activeSettingsSection === "users" ? (
              canManageUsers ? (
                <div className="settings-stack">
                  <div className="settings-summary">
                    <div className="stat-card compact-stat-card">
                      <span>{t("Total users")}</span>
                      <strong>{users.length}</strong>
                    </div>
                      <div className="stat-card compact-stat-card">
                        <span>{t("Reset link lifetime")}</span>
                      <strong>{dashboard.settings?.resetLinkHours ?? 48} h</strong>
                      </div>
                  </div>

                  {!isUserFormVisible ? (
                    <div className="settings-actions">
                      <button type="button" onClick={startCreatingUser}>
                        {t("Create user")}
                      </button>
                    </div>
                  ) : null}

                  {isUserFormVisible ? (
                    <form className="powerbi-settings-form" onSubmit={handleCreateUser} noValidate>
                    {editingUserId ? (
                      <div className="user-form-danger-row">
                        <button
                          type="button"
                          className="secondary-button secondary-button-compact danger-button"
                          onClick={handleDeleteEditingUser}
                          disabled={deletingUserId === editingUserId}
                        >
                          {deletingUserId === editingUserId ? t("Deleting...") : t("Delete user")}
                        </button>
                      </div>
                    ) : null}

                    <div className="filter-row">
                      <label className="filter-label" htmlFor="new-user-email">
                        {t("Email")}
                      </label>
                      <input
                        id="new-user-email"
                        type="email"
                        value={newUserForm.email}
                        onChange={(event) => handleNewUserChange("email", event.target.value)}
                      />
                    </div>

                    <div className="filter-row">
                      <label className="filter-label" htmlFor="new-user-name">
                        {t("Full name")}
                      </label>
                      <input
                        id="new-user-name"
                        type="text"
                        value={newUserForm.fullName}
                        onChange={(event) => handleNewUserChange("fullName", event.target.value)}
                      />
                    </div>

                    <div className="filter-row">
                      <LanguageSelect
                        value={newUserForm.preferredLanguage}
                        onChange={(value) => handleNewUserChange("preferredLanguage", value)}
                        allowDefault
                      />
                    </div>

                    <div className="filter-row">
                      <label className="filter-label" htmlFor="new-user-role">
                        {t("Role")}
                      </label>
                      <select
                        id="new-user-role"
                        value={newUserForm.role}
                        onChange={(event) => handleNewUserChange("role", event.target.value)}
                        disabled={roles.length === 0}
                      >
                        {roles.map((role) => (
                          <option key={role.id} value={role.name}>
                            {role.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    {isUserProjectSpecific ? (
                      <div className="report-picker-list role-project-picker-list">
                        {projectOptions.length === 0 ? <div className="table-empty">{t("No projects are available yet.")}</div> : null}
                        {projectOptions.map((projectRef) => {
                          const isChecked = newUserForm.allowedProjectRefs.includes(projectRef);
                          return (
                            <label
                              key={projectRef}
                              title={projectLabels[projectRef]}
                              className={`report-picker-item role-project-picker-item${
                                isChecked ? " report-picker-item-active" : ""
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => toggleUserProjectAccess(projectRef)}
                              />
                              <div>
                                <strong>{projectLabels[projectRef]}</strong>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    ) : null}

                    <div className="filter-row">
                      <label className="filter-label" htmlFor="new-user-password">
                        {t("Temporary password")}
                      </label>
                      <input
                        id="new-user-password"
                        type="password"
                        value={newUserForm.password}
                        onChange={(event) => handleNewUserChange("password", event.target.value)}
                        autoComplete="new-password"
                      />
                    </div>

                    <div className="settings-actions">
                      <button type="submit" disabled={isCreatingUser || roles.length === 0}>
                        {isCreatingUser ? (editingUserId ? t("Saving user...") : t("Creating user...")) : editingUserId ? t("Save user") : t("Create user")}
                      </button>
                      {editingUserId ? (
                        <button type="button" className="secondary-button" onClick={resetUserForm}>
                          {t("Cancel edit")}
                        </button>
                      ) : (
                        <button type="button" className="secondary-button" onClick={resetUserForm}>
                          {t("Cancel")}
                        </button>
                      )}
                    </div>
                    </form>
                  ) : null}

                  <hr className="settings-section-divider" />

                  {issuedResetLink ? (
                    <div className="detail-section-block">
                      <div className="detail-section-heading">
                        <h3>{t("Latest reset link")}</h3>
                        <p>{t("Copy this link or send it to the user by email.")}</p>
                      </div>
                      <div className="preview-list">
                        <div className="preview-item">
                          <div className="preview-heading">
                            <strong>{issuedResetLink.userEmail}</strong>
                            <span>{t("Expires")} {formatDate(issuedResetLink.expiresAt)}</span>
                          </div>
                          <div className="preview-metadata">
                            <span className="reset-link-url">{issuedResetLink.resetUrl}</span>
                            <button
                              type="button"
                              className="secondary-button secondary-button-compact"
                              onClick={handleCopyResetLink}
                            >
                              {copiedResetLink ? t("Copied") : t("Copy")}
                            </button>
                            <button
                              type="button"
                              className="secondary-button secondary-button-compact"
                              onClick={handleSendIssuedResetEmail}
                              disabled={emailingResetUserId === issuedResetLink.userId}
                            >
                              {emailingResetUserId === issuedResetLink.userId
                                ? t("Sending...")
                                : t("Send reset link via email")}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {isUsersLoading ? <div className="table-empty">{t("Loading users...")}</div> : null}

                  {!isUsersLoading && users.length > 0 ? (
                    <div className="settings-filter-grid">
                      <div className="filter-row">
                        <label className="filter-label" htmlFor="user-filter">
                          {t("Filter users")}
                        </label>
                        <input
                          id="user-filter"
                          type="search"
                          value={userSearch}
                          onChange={(event) => setUserSearch(event.target.value)}
                          placeholder={t("Email, name, or role")}
                        />
                      </div>
                      <div className="filter-row">
                        <label className="filter-label" htmlFor="user-role-filter">
                          {t("Filter by role")}
                        </label>
                        <select
                          id="user-role-filter"
                          value={userRoleFilter}
                          onChange={(event) => setUserRoleFilter(event.target.value)}
                        >
                          <option value="">{t("All roles")}</option>
                          {userRoleOptions.map((roleName) => (
                            <option key={roleName} value={roleName}>
                              {roleName}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ) : null}

                  {!isUsersLoading && filteredUsers.length > 0 ? (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>{t("Name")}</th>
                            <th>{t("Email")}</th>
                            <th>{t("Language")}</th>
                            <th>{t("Role")}</th>
                            <th>{t("Projects")}</th>
                            <th>{t("Action")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {paginatedUsers.map((user) => (
                            <tr key={user.id}>
                              <td data-label={t("Name")}>
                                <strong>{user.fullName || t("N/A")}</strong>
                              </td>
                              <td data-label={t("Email")}>{user.email}</td>
                              <td data-label={t("Language")}>{languages[user.preferredLanguage] ?? t("Browser default")}</td>
                              <td data-label={t("Role")}>{user.roles.join(", ")}</td>
                              <td data-label={t("Projects")}>
                                {roles.find((role) => role.name === user.primaryRole)?.projectScope === "restricted"
                                  ? t("Selected: {{count}}", { count: user.allowedProjectRefs?.length ?? 0 })
                                  : t("All")}
                              </td>
                              <td data-label={t("Action")}>
                                <div className="settings-actions">
                                  <button
                                    type="button"
                                    className="secondary-button secondary-button-compact"
                                    onClick={() => startEditingUser(user)}
                                  >
                                    {t("Edit user")}
                                  </button>
                                  <button
                                    type="button"
                                    className="secondary-button secondary-button-compact"
                                    onClick={() => openUserPreview(user)}
                                    disabled={(user.roles ?? []).includes("admin")}
                                  >
                                    {t("Preview access")}
                                  </button>
                                  <button
                                    type="button"
                                    className="secondary-button secondary-button-compact"
                                    onClick={() => handleGenerateResetLink(user)}
                                    disabled={issuingResetUserId === user.id}
                                  >
                                    {issuingResetUserId === user.id ? t("Creating...") : t("Reset password")}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {filteredUsers.length > SETTINGS_TABLE_PAGE_SIZE ? (
                        <div className="table-pagination">
                          <span>
                            {t("Page")} {activeUserPage} {t("of")} {userPageCount} · {filteredUsers.length} {t("users")}
                          </span>
                          <div className="table-pagination-actions">
                            <button
                              type="button"
                              className="secondary-button secondary-button-compact"
                              onClick={() => setUserPage((page) => Math.max(1, page - 1))}
                              disabled={activeUserPage === 1}
                            >
                              {t("Previous")}
                            </button>
                            <button
                              type="button"
                              className="secondary-button secondary-button-compact"
                              onClick={() => setUserPage((page) => Math.min(userPageCount, page + 1))}
                              disabled={activeUserPage === userPageCount}
                            >
                              {t("Next")}
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {!isUsersLoading && users.length > 0 && filteredUsers.length === 0 ? (
                    <div className="table-empty">{t("No users match this filter.")}</div>
                  ) : null}
                </div>
              ) : (
                <div className="settings-placeholder">
                  <p>{t("User administration is limited to admin accounts.")}</p>
                </div>
              )
            ) : null}

            {activeSettingsSection === "pipeline" ? (
              canManagePipeline ? (
                <div className="settings-stack">
                  <div className="settings-actions">
                    <button type="button" onClick={handlePullPipeline} disabled={isPullingPipeline || isUpdating}>
                      {isPullingPipeline ? t("Pulling pipeline...") : t("Pull latest V3 code")}
                    </button>
                    <button type="button" className="secondary-button" onClick={handleRefreshPipelineStatus} disabled={isPipelineStatusLoading}>
                      {isPipelineStatusLoading ? t("Refreshing...") : t("Refresh status")}
                    </button>
                    <button type="button" className="secondary-button" onClick={() => handleRunPipeline("V3", true)} disabled={isUpdating || isPullingPipeline}>
                      {isUpdating ? t("Update in progress...") : t("Run V3 now")}
                    </button>
                  </div>

                  {pipelineOutput ? (
                    <div className="detail-section-block">
                      <div className="detail-section-heading">
                        <h3>{t("Latest pull output")}</h3>
                        <p>{t("Output from the most recent pipeline code update.")}</p>
                      </div>
                      <pre className="pipeline-log">{pipelineOutput}</pre>
                    </div>
                  ) : null}

                  {settingsPipelineRun ? (
                    <div className="detail-section-block">
                      <div className="settings-summary">
                        <div className="stat-card compact-stat-card">
                          <span>{t("Run commit")}</span>
                          <strong>{settingsPipelineRun.pipeline_commit_after?.slice(0, 7) || t("N/A")}</strong>
                          <p className="commit-card-meta">
                            {t("Branch:")} {settingsPipelineRun.pipeline_branch || pipelineStatus?.branch || t("N/A")}
                          </p>
                          <p className="commit-card-meta">
                            {settingsPipelineRun.pipeline_commit_subject || t("Commit message unavailable.")}
                          </p>
                          <p className="commit-card-meta">
                            {formatDate(settingsPipelineRun.pipeline_commit_at)}
                            {settingsPipelineRun.pipeline_commit_author
                              ? ` ${t("by")} ${settingsPipelineRun.pipeline_commit_author}`
                              : ""}
                          </p>
                        </div>
                        <div className="stat-card compact-stat-card">
                          <span>{t("Last run")}</span>
                          <strong>
                            {settingsPipelineRun.status === "running"
                              ? t("In progress")
                              : formatDate(settingsPipelineRun.completed_at)}
                          </strong>
                          <p className="commit-card-meta">
                            {t("Triggered by:")}{" "}
                            {pipelineRunUser(settingsPipelineRun)}
                          </p>
                        </div>
                      </div>
                      {settingsPipelineRun.run_log ? (
                        <pre className="pipeline-log pipeline-log-spaced">{settingsPipelineRun.run_log}</pre>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="settings-placeholder">
                  <p>{t("Pipeline management is limited to admin accounts.")}</p>
                </div>
              )
            ) : null}

            {activeSettingsSection === "roles" ? (
              canManageUsers ? (
                <div className="settings-stack">
                  <div className="settings-summary">
                    <div className="stat-card compact-stat-card">
                      <span>{t("Available roles")}</span>
                      <strong>{roles.length}</strong>
                    </div>
                    <div className="stat-card compact-stat-card">
                      <span>{t("Projects in data")}</span>
                      <strong>{projectOptions.length}</strong>
                    </div>
                  </div>

                  {!isRoleFormVisible ? (
                    <div className="settings-actions">
                      <button type="button" onClick={startCreatingRole}>
                        {t("Create role")}
                      </button>
                    </div>
                  ) : null}

                  {isRoleFormVisible ? (
                    <form className="powerbi-settings-form" onSubmit={handleSaveRole} noValidate>

                    <div className="filter-row">
                      <label className="filter-label" htmlFor="role-name">
                        {t("Role name")}
                      </label>
                      <input
                        id="role-name"
                        type="text"
                        value={roleForm.name}
                        onChange={(event) => handleRoleFieldChange("name", event.target.value)}
                      />
                    </div>

                    <div className="filter-row">
                      <label className="filter-label" htmlFor="role-description">
                        {t("Description")}
                      </label>
                      <input
                        id="role-description"
                        type="text"
                        value={roleForm.description}
                        onChange={(event) => handleRoleFieldChange("description", event.target.value)}
                      />
                    </div>

                    <div className="filter-row">
                      <label className="filter-label" htmlFor="role-project-scope">
                        {t("Project access")}
                      </label>
                      <select
                        id="role-project-scope"
                        value={roleForm.projectScope}
                        onChange={(event) => handleRoleFieldChange("projectScope", event.target.value)}
                      >
                        <option value="all">{t("All projects")}</option>
                        <option value="restricted">{t("Project specific")}</option>
                      </select>
                    </div>

                    <div className="filter-row">
                      <label className="filter-label" htmlFor="role-upload-scope">
                        {t("SharePoint uploads access")}
                      </label>
                      <select
                        id="role-upload-scope"
                        value={roleForm.uploadScope}
                        onChange={(event) => handleRoleFieldChange("uploadScope", event.target.value)}
                      >
                        <option value="all">{t("Can see uploads")}</option>
                        <option value="project_files">{t("Project files only")}</option>
                        <option value="none">{t("Hide uploads")}</option>
                      </select>
                    </div>

                    <div className="settings-actions">
                      <button type="submit" disabled={isSavingRole}>
                        {isSavingRole ? t("Saving role...") : roleForm.id ? t("Update role") : t("Create role")}
                      </button>
                      <button type="button" className="secondary-button" onClick={resetRoleForm}>
                        {roleForm.id ? t("Cancel edit") : t("Cancel")}
                      </button>
                    </div>
                    </form>
                  ) : null}

                  <hr className="settings-section-divider" />

                  {isRolesLoading ? <div className="table-empty">{t("Loading roles...")}</div> : null}

                  {!isRolesLoading && roles.length > 0 ? (
                    <div className="filter-row">
                      <label className="filter-label" htmlFor="role-filter">
                        {t("Filter roles")}
                      </label>
                      <input
                        id="role-filter"
                        type="search"
                        value={roleSearch}
                        onChange={(event) => setRoleSearch(event.target.value)}
                        placeholder={t("Role, description, or access")}
                      />
                    </div>
                  ) : null}

                  {!isRolesLoading && filteredRoles.length > 0 ? (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>{t("Role")}</th>
                            <th>{t("Projects")}</th>
                            <th>{t("Uploads")}</th>
                            <th>{t("Users")}</th>
                            <th>{t("Action")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {paginatedRoles.map((role) => (
                            <tr key={role.id}>
                              <td data-label={t("Role")}>
                                <strong>{role.name}</strong>
                              </td>
                              <td data-label={t("Projects")}>
                                {role.projectScope === "all" ? t("All") : t("Project specific")}
                              </td>
                              <td data-label={t("Uploads")}>{formatUploadScope(role.uploadScope)}</td>
                              <td data-label={t("Users")}>{role.userCount}</td>
                              <td data-label={t("Action")}>
                                {!role.isSystem ? (
                                  <div className="settings-actions">
                                    <button
                                      type="button"
                                      className="secondary-button secondary-button-compact"
                                      onClick={() => startEditingRole(role)}
                                    >
                                      {t("Edit")}
                                    </button>
                                    <button
                                      type="button"
                                      className="secondary-button secondary-button-compact"
                                      onClick={() => handleDeleteRole(role)}
                                      disabled={deletingRoleId === role.id}
                                    >
                                      {deletingRoleId === role.id ? t("Deleting...") : t("Delete")}
                                    </button>
                                  </div>
                                ) : null}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {filteredRoles.length > SETTINGS_TABLE_PAGE_SIZE ? (
                        <div className="table-pagination">
                          <span>
                            {t("Page")} {activeRolePage} {t("of")} {rolePageCount} · {filteredRoles.length} {t("roles")}
                          </span>
                          <div className="table-pagination-actions">
                            <button
                              type="button"
                              className="secondary-button secondary-button-compact"
                              onClick={() => setRolePage((page) => Math.max(1, page - 1))}
                              disabled={activeRolePage === 1}
                            >
                              {t("Previous")}
                            </button>
                            <button
                              type="button"
                              className="secondary-button secondary-button-compact"
                              onClick={() => setRolePage((page) => Math.min(rolePageCount, page + 1))}
                              disabled={activeRolePage === rolePageCount}
                            >
                              {t("Next")}
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {!isRolesLoading && roles.length > 0 && filteredRoles.length === 0 ? (
                    <div className="table-empty">{t("No roles match this filter.")}</div>
                  ) : null}
                </div>
              ) : (
                <div className="settings-placeholder">
                  <p>{t("Role administration is limited to admin accounts.")}</p>
                </div>
              )
            ) : null}

            {activeSettingsSection === "powerbi" ? (
              canManagePowerBI ? (
                <form className="powerbi-settings-form" onSubmit={handleSavePowerBIReports}>
                  <div className="settings-summary">
                    <div className="stat-card compact-stat-card">
                      <span>{t("Workspace reports")}</span>
                      <strong>{availableReports.length}</strong>
                    </div>
                    <div className="stat-card compact-stat-card">
                      <span>{t("Shown on landing page")}</span>
                      <strong>{savedReportIds.length}</strong>
                    </div>
                  </div>

                  {isPowerBILoading ? <div className="table-empty">{t("Loading Power BI reports...")}</div> : null}

                  {!isPowerBILoading && availableReports.length === 0 ? (
                    <div className="table-empty">{t("No Power BI reports are visible in the configured workspace yet.")}</div>
                  ) : null}

                  {!isPowerBILoading && availableReports.length > 0 ? (
                    <div className="report-picker-list">
                      {availableReports.map((report) => {
                        const isChecked = selectedPowerBIReports.includes(report.id);
                        const refreshedAt = successfulRefreshTime(report.latestRefresh, lastAutoRefreshByDataset[report.datasetId]);
                        const reportAccess = powerBIReportAccess[report.id] ?? { projectScope: "all", allowedProjectRefs: [] };
                        return (
                          <div key={report.id} className={`report-picker-item${isChecked ? " report-picker-item-active" : ""}`}>
                            <input
                              id={`powerbi-visible-${report.id}`}
                              aria-label={t("Show {{value0}} on landing page", { value0: report.name || t("Untitled report") })}
                              type="checkbox"
                              disabled={isSavingPowerBI}
                              checked={isChecked}
                              onChange={() => togglePowerBIReport(report.id)}
                            />
                            <div className="powerbi-report-layout">
                              <div className="powerbi-report-details">
                                <label htmlFor={`powerbi-visible-${report.id}`}><strong>{report.name || t("Untitled report")}</strong></label>
                                <span>{report.id}</span>
                                <small>{report.datasetId || t("No dataset ID")}</small>
                                <small>{t("Last refresh:")} {refreshedAt ? formatDate(refreshedAt) : "unavailable"}</small>
                                {report.isEffectiveIdentityRequired ? (
                                  <small>{t("Requires effective identity (RLS) for embedding.")}</small>
                                ) : null}
                                <button
                                  type="button"
                                  className="powerbi-refresh-button"
                                  onClick={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    handleRefreshPowerBIReport(report);
                                  }}
                                  disabled={!report.datasetId || Boolean(refreshingPowerBIDatasetId) || isUpdating}
                                >
                                  {refreshingPowerBIDatasetId === report.datasetId || (autoRefreshJob?.active && autoRefreshJob.datasets?.some((target) => target.datasetId === report.datasetId)) ? t("Refreshing…") : t("Refresh report")}
                                </button>
                              </div>
                              <div className="powerbi-report-access-column" onClick={(event) => event.stopPropagation()}>
                                <label className="filter-label" htmlFor={`powerbi-access-${report.id}`}>
                                  {t("Access")}
                                </label>
                                <select
                                  id={`powerbi-access-${report.id}`}
                                  disabled={isSavingPowerBI}
                                  value={reportAccess.projectScope}
                                  onChange={(event) => handlePowerBIReportAccessChange(report.id, event.target.value)}
                                >
                                  <option value="all">{t("All projects")}</option>
                                  <option value="restricted">{t("Project specific")}</option>
                                </select>
                                <label className="powerbi-auto-refresh" htmlFor={`powerbi-auto-refresh-${report.id}`}>
                                  <input id={`powerbi-auto-refresh-${report.id}`} type="checkbox"
                                    aria-label={t("Auto refresh {{value0}}", { value0: report.name || t("Untitled report") })}
                                    checked={autoRefreshSettings.reportIds.includes(report.id)}
                                    disabled={!report.datasetId || isSavingPowerBI || Boolean(autoRefreshJob?.active)}
                                    onChange={() => setAutoRefreshSettings((current) => ({ ...current, reportIds:
                                      current.reportIds.includes(report.id) ? current.reportIds.filter((id) => id !== report.id)
                                        : [...current.reportIds, report.id] }))} />
                                  <span>{t("Auto refresh")}</span>
                                </label>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}

                  {projectSpecificPowerBIReports.length > 0 ? (
                    <div className="powerbi-project-access-table-block">
                      <div className="detail-section-heading">
                        <h3>{t("Project specific dashboard access")}</h3>
                      </div>
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th>{t("Dashboard")}</th>
                              <th>{t("Project surveys")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {projectSpecificPowerBIReports.map((report) => {
                              const reportAccess = powerBIReportAccess[report.id] ?? { projectScope: "all", allowedProjectRefs: [] };
                              return (
                                <tr key={report.id}>
                                  <td data-label={t("Dashboard")}>
                                    <strong>{report.name || t("Untitled report")}</strong>
                                    <span className="powerbi-table-report-id">{report.id}</span>
                                  </td>
                                  <td data-label={t("Project surveys")}>
                                    <div className="report-picker-list role-project-picker-list powerbi-project-picker-list">
                                      {projectOptions.length === 0 ? <div className="table-empty">{t("No projects are available yet.")}</div> : null}
                                      {projectOptions.map((projectRef) => {
                                        const isProjectChecked = reportAccess.allowedProjectRefs.includes(projectRef);
                                        return (
                                          <label
                                            key={projectRef}
                                            title={projectLabels[projectRef]}
                                            className={`report-picker-item role-project-picker-item${
                                              isProjectChecked ? " report-picker-item-active" : ""
                                            }`}
                                          >
                                            <input
                                              type="checkbox"
                                              checked={isProjectChecked}
                                              onChange={() => togglePowerBIReportProject(report.id, projectRef)}
                                            />
                                            <div>
                                              <strong>{projectLabels[projectRef]}</strong>
                                            </div>
                                          </label>
                                        );
                                      })}
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ) : null}

                  <div className="settings-actions">
                    <button type="submit" disabled={isSavingPowerBI || isPowerBILoading}>
                      {isSavingPowerBI ? t("Saving changes...") : t("Save changes")}
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => {
                        setSelectedPowerBIReports(savedReportIds);
                        setAutoRefreshSettings(savedAutoRefreshSettings);
                        setPowerBIReportAccess((current) => ({ ...current, ...savedPowerBIReportAccess }));
                      }}
                      disabled={isSavingPowerBI || isPowerBILoading}
                    >
                      {t("Reset to saved selection")}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="settings-placeholder">
                  <p>{t("Power BI dashboard management is limited to admin accounts.")}</p>
                </div>
              )
            ) : null}

            {!["profile", "users", "roles", "pipeline", "powerbi"].includes(activeSettingsSection) ? (
              <div className="settings-placeholder">
                <p>{t(activeSettings.description)}</p>
                <p>{t("This section is a placeholder for the next phase.")}</p>
              </div>
            ) : null}
          </section>
        </section>

        <BrandingFooter />
      </main>
    ) : null;

  return (
    <>
    {settingsView}
    <main className="page-shell dashboard-shell" hidden={currentView === "settings"}>
      <section className="hero-card">
        <div className="hero-copy">
          <p className="eyebrow">{t("Survey data management")}</p>
          <AlpMetricsPortalBrand large />
          <p className="hero-text">
            {t("Run the pipeline, track project activity, and review reporting dashboards all in one place.")}
          </p>

          <div className="hero-copy-meta">
            <p className="run-meta run-meta-user">
              <span>{t("Signed in as:")} </span>
              <strong>{authUser.fullName || authUser.email}</strong>
            </p>
            <p className="run-meta">{t("Role:")} {previewRoleName || userRoles.join(", ")}</p>
            {isAccessPreview ? (
              <p className="run-meta preview-mode-label">
                {t("Preview mode")}{previewUserEmail ? `: ${previewUserEmail}` : ""}
              </p>
            ) : null}
          </div>

          <div className="hero-copy-actions">
            {!isAccessPreview && languagePicker}
            {!isAccessPreview ? (
              <button type="button" className="hero-action-button hero-action-button-muted" onClick={() => setCurrentView("settings")}>
                {t("Open settings")}
              </button>
            ) : null}
            <button
              type="button"
              className="hero-action-button hero-action-button-muted"
              onClick={isAccessPreview ? handleClosePreview : handleLogout}
            >
              {isAccessPreview ? t("Close") : t("Log out")}
            </button>
          </div>
        </div>

        <div className="run-panel">
          <PipelineVersionSelect id="pipeline-version" value={pipelineVersion} onChange={setPipelineVersion}
            disabled={!canRunPipeline || isUpdating || isPullingPipeline} />
          <button type="button" onClick={() => handleRunPipeline()} disabled={isUpdating || isPullingPipeline || !canRunPipeline}>
            {isUpdating ? t("Updating...") : t("Update data")}
          </button>
          <p className="run-meta">
            {isAutomaticRun(selectedPipelineRun)
              ? t("Last updated by: Auto update")
              : <>{t("Last updated by:")} {pipelineRunUser(selectedPipelineRun)}</>}
          </p>
          <p className="run-meta">
            {t("Last checked at:")}{" "}
            {selectedPipelineRun?.status === "running"
              ? t("In progress")
              : formatDate(selectedPipelineRun?.completed_at)}
          </p>
        </div>
      </section>

      {showRefreshStatus ? <section className="alert-card" role="status">
        {refreshStatusMessage}{autoRefreshJob.error ? ` ${autoRefreshJob.error}` : ""}
      </section> : null}
      {error ? <section className="alert-card">{error}</section> : null}
      {powerBIError && !embeddedReports.length ? <section className="alert-card">{powerBIError}</section> : null}
      {powerBIMessage ? <section className="alert-card alert-card-success">{powerBIMessage}</section> : null}

      <section className="stats-grid">
        <article className="stat-card">
          <span>{t("Projects")}</span>
          <strong>{uniqueProjectCount}</strong>
        </article>
        <article className="stat-card">
          <span>{t("Assessments completed")}</span>
          <strong>{totalSubmissions}</strong>
        </article>
        <article className="stat-card">
          <span>{t("Last submission")}</span>
          <strong className="stat-card-relative-time">{formatRelativeSubmissionTime(lastSubmissionAt)}</strong>
        </article>
        <article className="stat-card">
          <span>{t("Reporting dashboards")}</span>
          <strong>{isPowerBILoading && embeddedReports.length === 0 ? t("Loading...") : embeddedReports.length}</strong>
        </article>
      </section>

      <section className="tab-shell" ref={dashboardTabShellRef}>
        <div className="tab-row">
          {dashboardTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={`tab-button${activeDashboardTab === tab.key ? " tab-button-active" : ""}`}
              onClick={() => handleDashboardTabClick(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {activeDashboardTab === "surveys" ? (
          <section className="single-panel-grid">
            <article className="detail-card survey-split-panel">
              <div className={`survey-split-grid${selectedSurvey ? " survey-split-grid-active" : " survey-split-grid-list-only"}`}>
                {selectedSurvey ? (
                  <section
                    key={selectedSurvey.id}
                    className="survey-split-column survey-split-column-preview survey-split-column-preview-enter"
                  >
                    <div className="section-heading section-heading-inline section-heading-inline-top survey-preview-heading">
                      <div>
                        <p className="eyebrow">{t("Selected survey")}</p>
                        <h2>{selectedSurvey.survey_name}</h2>
                        <p className="run-meta">{selectedSurvey.pipeline_version || "V3"}{surveySourceLabel(selectedSurvey) ? ` · ${surveySourceLabel(selectedSurvey)}` : ""}</p>
                      </div>
                      <button
                        type="button"
                        className="secondary-button secondary-button-compact preview-hide-button"
                        onClick={() => setSelectedSurveyId(null)}
                      >
                        {t("Show as list")}
                      </button>
                    </div>

                    <div className="detail-grid detail-grid-primary detail-grid-compact">
                      <div>
                        <span>{t("Total submissions")}</span>
                        <strong>{selectedSurvey.submission_count ?? 0}</strong>
                      </div>
                      <div>
                        <span>{t("Most recent activity")}</span>
                        <strong>{formatDate(selectedSurvey.last_submission_at)}</strong>
                      </div>
                      <div>
                        <span>{t("Active enumerators")}</span>
                        <strong>{uniqueEnumerators || t("N/A")}</strong>
                      </div>
                      <div>
                        <span>{t("Total entity types")}</span>
                        <strong>{entityTypeTotals}</strong>
                      </div>
                    </div>

                    <div className="detail-section-block">
                      <div className="detail-grid detail-grid-secondary detail-grid-compact">
                        <div>
                          <span>{t("Project ref")}</span>
                          <strong>{selectedSurvey.project_ref || t("N/A")}</strong>
                        </div>
                        <div>
                          <span>{t("Assessor")}</span>
                          <strong>{selectedSurvey.assessor || t("N/A")}</strong>
                        </div>
                        <div>
                          <span>{t("Client")}</span>
                          <strong>{selectedSurvey.client || t("N/A")}</strong>
                        </div>
                        <div>
                          <span>{t("Country")}</span>
                          <strong>{selectedSurvey.country || t("N/A")}</strong>
                        </div>
                        <div>
                          <span>{t("Phase")}</span>
                          <strong>{selectedSurvey.phase || t("N/A")}</strong>
                        </div>
                        <div>
                          <span>{t("First submission")}</span>
                          <strong>{formatDate(selectedSurvey.first_submission_at)}</strong>
                        </div>
                      </div>
                    </div>

                    <div className="module-insight-row">
                      {enabledModules.length > 0 ? (
                        <div className="module-strip">
                          <span className="module-label">{t("Add-ons")}</span>
                          <div className="module-chips">
                            {enabledModules.map((moduleName) => (
                              <span key={moduleName} className="module-chip">
                                {moduleName}
                              </span>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      <div className="insight-card">
                        <span>{t("Most target groups")}</span>
                        <strong>{mostTargetGroups}</strong>
                      </div>
                    </div>

                    <details className="activity-disclosure">
                      <summary>
                        <span>{t("Enumerator activities")}</span>
                        {dailySubmissionRows.length > 0 ? (
                          <span className="scroll-hint">{dailySubmissionRows.length} {t("active days")}</span>
                        ) : null}
                      </summary>
                      {dailySubmissionRows.length > 0 ? (
                        <div className="table-wrap aggregate-table-wrap aggregate-table-wrap-scroll">
                          <table className="aggregate-table">
                            <thead>
                              <tr>
                                <th>{t("Date")}</th>
                                <th>{t("Entity types")}</th>
                                <th>{t("Enumerators")}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {dailySubmissionRows.map((item) => (
                                <tr key={item.date}>
                                  <td data-label={t("Date")}>{formatDateOnly(item.date)}</td>
                                  <td data-label={t("Entity types")}>
                                    {item.entityTypes.length > 0 ? item.entityTypes.join(", ") : t("N/A")}
                                  </td>
                                  <td data-label={t("Enumerators")}>
                                    {item.enumerators.length > 0 ? item.enumerators.join(", ") : t("N/A")}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <div className="table-empty">{t("No daily counts available yet.")}</div>
                      )}
                    </details>
                  </section>
                ) : null}

                <section
                  className={`survey-split-column survey-split-column-list${selectedSurvey ? " survey-split-column-list-active" : ""}`}
                >
                  {!selectedSurvey ? (
                    <div className="section-heading section-heading-inline section-heading-inline-top">
                      <div>
                        <h2>{t("Survey list")}</h2>
                        <p>
                          <span className="inline-instruction">{t("Click on a project")}</span> {t("to see more details.")}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="secondary-button secondary-button-compact survey-overview-button"
                        onClick={() => {
                          setSurveyPage(1);
                          setSelectedSurveyId(sortedSurveys[0]?.id ?? null);
                        }}
                        disabled={sortedSurveys.length === 0}
                      >
                        {t("Show details")}
                      </button>
                    </div>
                  ) : null}

                  <div className={`filter-row${selectedSurvey ? " survey-search-row-active" : ""}`}>
                    <div className="filter-heading">
                      <span>{t("Number of surveys:")} {sortedSurveys.length}</span>
                    </div>
                    <input
                      id="survey-filter"
                      type="text"
                      value={surveyFilter}
                      onChange={(event) => {
                        setSurveyFilter(event.target.value);
                        setSelectedSurveyId(null);
                      }}
                      placeholder={t("Search surveys")}
                      aria-label={t("Search surveys")}
                    />
                    {!selectedSurvey ? (
                      <select
                        id="survey-phase-filter"
                        value={surveyPhaseFilter}
                        onChange={(event) => setSurveyPhaseFilter(event.target.value)}
                        aria-label={t("Choose phase")}
                      >
                        <option value="">{t("All phases")}</option>
                        {surveyPhaseOptions.map((phase) => (
                          <option key={phase} value={phase}>
                            {phase}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>

                  {isLoading ? (
                    <div className="table-empty">{t("Loading surveys...")}</div>
                  ) : dashboard.surveys.length === 0 ? (
                    <div className="table-empty">{t("Run the pipeline to populate the survey list.")}</div>
                  ) : filteredSurveys.length === 0 ? (
                    <div className="table-empty">{t("No surveys match your search or phase selection.")}</div>
                  ) : (
                    <div className={`table-wrap${selectedSurvey ? " survey-name-list-wrap" : ""}`}>
                      <table className={selectedSurvey ? "survey-name-list-table" : undefined}>
                        {!selectedSurvey ? (
                          <thead>
                            <tr>
                              {surveyColumns.map((column) => {
                                const isActive = sortConfig.key === column.key;
                                const sortIndicator = isActive ? (sortConfig.direction === "asc" ? "↑" : "↓") : "↕";

                                return (
                                  <th key={column.key}>
                                    <button
                                      type="button"
                                      className={`sort-button${isActive ? " sort-button-active" : ""}`}
                                      onClick={() => handleSort(column.key)}
                                    >
                                      <span>{t(column.label)}</span>
                                      <span className="sort-indicator">{sortIndicator}</span>
                                    </button>
                                  </th>
                                );
                              })}
                            </tr>
                          </thead>
                        ) : null}
                        <tbody>
                          {paginatedSurveys.map((survey) => (
                            <tr
                              key={survey.id}
                              className={`survey-list-row${survey.id === selectedSurveyId ? " selected-row" : ""}`}
                              onClick={() => setSelectedSurveyId(survey.id)}
                              title={t("Click to see the survey overview")}
                            >
                              <td data-label={t("Survey")}>
                                {survey.survey_name}
                                {selectedSurvey && survey.pipeline_version === "V2" ? <span className="pipeline-version-badge" data-version="V2">V2</span> : null}
                                {surveySourceLabel(survey) ? <span className="survey-source-label">{surveySourceLabel(survey)}</span> : null}
                              </td>
                              {!selectedSurvey ? (
                                <>
                                  <td data-label={t("Version")}>{survey.pipeline_version || "V3"}</td>
                                  <td data-label={t("Project")}>{survey.project_ref || t("N/A")}</td>
                                  <td data-label={t("Country")}>{survey.country || t("N/A")}</td>
                                  <td data-label={t("Client")}>{survey.client || t("N/A")}</td>
                                  <td data-label={t("Phase")}>{survey.phase || t("N/A")}</td>
                                  <td data-label={t("Submissions")}>{survey.submission_count}</td>
                                  <td data-label={t("Latest")}>{formatDate(survey.last_submission_at)}</td>
                                </>
                              ) : null}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {sortedSurveys.length > DASHBOARD_TABLE_PAGE_SIZE ? (
                        <div className="table-pagination">
                          <span>
                            {t("Page")} {activeSurveyPage} {t("of")} {surveyPageCount} · {sortedSurveys.length} {t("surveys")}
                          </span>
                          <div className="table-pagination-actions">
                            <button
                              type="button"
                              className="secondary-button secondary-button-compact"
                              onClick={() => setSurveyPage((page) => Math.max(1, page - 1))}
                              disabled={activeSurveyPage === 1}
                            >
                              {t("Previous")}
                            </button>
                            <button
                              type="button"
                              className="secondary-button secondary-button-compact"
                              onClick={() => setSurveyPage((page) => Math.min(surveyPageCount, page + 1))}
                              disabled={activeSurveyPage === surveyPageCount}
                            >
                              {t("Next")}
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  )}
                </section>
              </div>
            </article>
          </section>
        ) : null}

        {activeDashboardTab === "uploads" ? (
          <section className="single-panel-grid">
            <article className="detail-card survey-split-panel">
              <section className="survey-split-column survey-split-column-list">
                <div className="section-heading">
                  <h2>{t("Data files")}</h2>
                </div>

                <div className="filter-row">
                  <div className="filter-heading">
                    <span>{t("Number of entries:")} {sortedUploads.length}</span>
                  </div>
                  <input
                    id="upload-filter"
                    type="text"
                    value={uploadFilter}
                    onChange={(event) => setUploadFilter(event.target.value)}
                    placeholder={t("Search files")}
                    aria-label={t("Search files")}
                  />
                  <select
                    id="upload-folder-filter"
                    value={uploadFolderFilter}
                    onChange={(event) => setUploadFolderFilter(event.target.value)}
                    aria-label={t("Choose folder")}
                  >
                    <option value="">{t("All folders")}</option>
                    {uploadFolderOptions.map((folder) => (
                      <option key={folder} value={folder}>
                        {folder}
                      </option>
                    ))}
                  </select>
                </div>

                {uploadsWithFolders.length === 0 ? (
                  <div className="table-empty">{t("No uploads recorded yet.")}</div>
                ) : filteredUploads.length === 0 ? (
                  <div className="table-empty">{t("No files match your search or folder selection.")}</div>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          {uploadColumns.map((column) => {
                            const isActive = uploadSortConfig.key === column.key;
                            const sortIndicator = isActive ? (uploadSortConfig.direction === "asc" ? "↑" : "↓") : "↕";

                            return (
                              <th key={column.key}>
                                <button
                                  type="button"
                                  className={`sort-button${isActive ? " sort-button-active" : ""}`}
                                  onClick={() => handleUploadSort(column.key)}
                                >
                                  <span>{t(column.label)}</span>
                                  <span className="sort-indicator">{sortIndicator}</span>
                                </button>
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {paginatedUploads.map((item) => {
                          const statusDetails = uploadStatusDetails(item);

                          return (
                            <tr key={item.id} className="data-file-row">
                              <td data-label={t("Project / file")} className="upload-file-cell">
                                <div className="upload-file-row">
                                  <span
                                    className={`upload-status-icon upload-status-icon-${statusDetails.tone}`}
                                    data-tooltip={statusDetails.message}
                                    aria-label={`${statusDetails.label}: ${statusDetails.message}`}
                                  >
                                    {statusDetails.icon}
                                  </span>
                                  <span className="upload-file-copy">
                                    <span className="upload-file-name">{item.file_name} {item.pipeline_version === "V2" ? <span className="pipeline-version-badge" data-version="V2">V2</span> : null}</span>
                                    <span className="upload-file-path">{formatFolderPath(item.folder)}</span>
                                  </span>
                                </div>
                              </td>
                              <td data-label={t("Link")}>
                                {item.web_url ? (
                                  <DataFileButton item={item} />
                                ) : (
                                  t("N/A")
                                )}
                              </td>
                              <td data-label={t("Uploaded")}>{formatDate(item.uploaded_at)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {sortedUploads.length > DASHBOARD_TABLE_PAGE_SIZE ? (
                      <div className="table-pagination">
                        <span>
                          {t("Page")} {activeUploadPage} {t("of")} {uploadPageCount} · {sortedUploads.length} {t("entries")}
                        </span>
                        <div className="table-pagination-actions">
                          <button
                            type="button"
                            className="secondary-button secondary-button-compact"
                            onClick={() => setUploadPage((page) => Math.max(1, page - 1))}
                            disabled={activeUploadPage === 1}
                          >
                            {t("Previous")}
                          </button>
                          <button
                            type="button"
                            className="secondary-button secondary-button-compact"
                            onClick={() => setUploadPage((page) => Math.min(uploadPageCount, page + 1))}
                            disabled={activeUploadPage === uploadPageCount}
                          >
                            {t("Next")}
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                )}
              </section>
            </article>
          </section>
        ) : null}

        {embeddedReports
          .filter((report) => visitedPowerBIReports.includes(report.reportId))
          .map((report) => {
            const isActive = currentView === "dashboard" && `powerbi:${report.reportId}` === activeDashboardTab;
            return (
              <div key={report.reportId} hidden={!isActive}>
                <EmbeddedPowerBIReport report={report} renewToken={renewPowerBIToken} isActive={isActive}
                  isRefreshing={Boolean(autoRefreshJob?.active && autoRefreshJob.datasets?.some((item) => item.datasetId === report.datasetId))}
                  refreshedAt={lastAutoRefreshByDataset[report.datasetId]} />
              </div>
            );
          })}
      </section>

      <BrandingFooter />
    </main>
    </>
  );
}

export default App;
