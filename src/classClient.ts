// Pure Node.js REST & OAuth client for class-builder-mcp. No vscode import: unit-testable with node:test.

export type AuthMode = "none" | "oauth" | "local" | "guest" | "connection";

export interface StoredSession {
  serverUrl: string;
  authMode: AuthMode;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: string;
  clientId?: string;
  userName?: string;
  isGuest?: boolean;
}

export interface AuthMe {
  name: string;
  roles: string[];
  permissions: string[];
  isGuest: boolean;
}

export interface CourseSummary {
  id: string;
  slug: string;
  title: string;
  description: string;
  language: string;
  moduleCount: number;
  slideCount: number;
  labCount: number;
  demoCount: number;
  canEdit?: boolean;
  imageUrl?: string | null;
}

/** A module bought without its class. */
export interface BoughtModule {
  id: string;
  title: string;
  courseId: string;
  courseTitle: string;
}

export interface QuizSummary {
  id: string;
  title: string;
  cardCount: number;
  /** Only the runs of others are open, not the quiz. */
  runsOnly?: boolean;
}

export interface InstructionSummary {
  id: string;
  title: string;
  /** Shared on its own, not only through its class. */
  shared?: boolean | null;
}

export interface DownloadLink {
  kind: string;
  name: string;
  url: string;
}

export interface LabSummary {
  id: string;
  sequence: number;
  slug: string;
  title: string;
  downloads?: DownloadLink[];
}

export interface DemoSummary {
  id: string;
  sequence: number;
  slug: string;
  title: string;
  downloads?: DownloadLink[];
}

export interface ModuleSummary {
  id: string;
  sequence: number;
  slug: string;
  title: string;
  slideCount: number;
  labCount: number;
  demoCount: number;
  videoCount?: number;
  instructionCount?: number;
  checkpointQuestionCount?: number;
  finalQuestionCount?: number;
  topics?: Array<{ title: string }>;
  labs: LabSummary[];
  demos: DemoSummary[];
}

export interface SetupRequirement {
  number: number;
  title: string;
  guidePath?: string | null;
}

export interface CourseDetail {
  id: string;
  slug: string;
  title: string;
  description: string;
  language: string;
  modules: ModuleSummary[];
  deployment?: { title: string; guide: string } | null;
  mediaRoot?: string | null;
  setupRequirements?: SetupRequirement[];
  imageUrl?: string | null;
  finalQuiz?: { id: string; title: string; questionCount: number } | null;
  tags?: string[];
  level?: string | null;
  audience?: string[];
  prerequisites?: string[];
  durationDays?: number | null;
  dailyRate?: string | null;
  material?: string | null;
  free?: boolean;
  maxParticipants?: number | null;
}

export interface ModuleDetail {
  id: string;
  sequence: number;
  slug: string;
  title: string;
  knowledgeMarkdown: string;
  courseId: string;
  courseSlug: string;
  labs: LabSummary[];
  demos: DemoSummary[];
  mediaRoot?: string | null;
  assetsUrl?: string | null;
  slides?: Slide[];
  courseTitle?: string;
  /** A module the person has without its class; it brings its own part of the .teach. */
  moduleOnly?: boolean;
  teach?: Teach | null;
}

export interface Slide {
  sequence: number;
  narrationText?: string | null;
}

/** The parts of a .teach file (schema teach/1) the resources read. */
export interface Teach {
  course?: { title?: string };
  modules: Array<{
    id: string;
    number: number;
    title: string;
    transcript: string;
    videos: Array<{
      paragraphs: Array<{ start: number }>;
      slides: Array<{ paragraph: number }>;
      demos?: Array<{ title: string; guide?: string }>;
    }>;
  }>;
}

/** The parts of a class's manifest the resources read: its .teach file and where its texts are written. */
export interface CourseMetadata {
  teach?: string;
  deployment?: { guide?: string };
  modules?: Array<{
    id?: string;
    number?: number;
    knowledge?: string;
    demos?: Array<{ title?: string; guide?: string }>;
    labs?: Array<{ title?: string; guide?: string }>;
  }>;
}

export interface GuideDetail {
  id: string;
  moduleId: string;
  sequence: number;
  slug: string;
  title: string;
  markdownContent: string;
}

export interface SetupGuideDetail {
  number: number;
  title: string;
  guidePath: string;
  markdownContent: string;
  downloads: DownloadLink[];
}

export interface OAuthMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
}

export interface DownloadedFile {
  buffer: Buffer;
  filename: string;
  contentType: string;
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body?: string,
  ) {
    super(message);
    this.name = "HttpError";
  }

  get json(): unknown {
    try {
      return JSON.parse(this.body ?? "");
    } catch {
      return undefined;
    }
  }
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid server URL: ${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Server URL must use http or https: ${raw}`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

export function resolveMediaUrl(serverUrl: string, mediaPath: string): string {
  if (/^https?:\/\//i.test(mediaPath)) return mediaPath;
  const base = normalizeServerUrl(serverUrl);
  if (mediaPath.startsWith("/")) return `${base}${mediaPath}`;
  return `${base}/media/${mediaPath}`;
}

export function parseContentDispositionFilename(header: string | null): string | null {
  if (!header) return null;
  const utf8Match = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
  if (utf8Match) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      return utf8Match[1].trim();
    }
  }
  const plainMatch = /filename\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(header);
  return plainMatch ? (plainMatch[1] ?? plainMatch[2]).trim() : null;
}

function extractErrorMessage(status: number, statusText: string, body: string): string {
  try {
    const parsed = JSON.parse(body);
    const msg = parsed?.error_description ?? parsed?.error ?? parsed?.message ?? parsed?.detail ?? parsed?.title ?? parsed?.reason;
    if (typeof msg === "string" && msg.trim()) return `${status}: ${msg.trim()}`;
  } catch {}
  return `${status} ${statusText || "Request failed"}`.trim();
}

export type FetchLike = typeof globalThis.fetch;

export interface ClassClientOptions {
  session: StoredSession;
  fetchImpl?: FetchLike;
  onSessionUpdated?: (session: StoredSession) => Promise<void> | void;
}

export class ClassBuilderClient {
  private session: StoredSession;
  private readonly fetchImpl: FetchLike;
  private readonly onSessionUpdated?: (session: StoredSession) => Promise<void> | void;
  private oauthMetadataPromise?: Promise<OAuthMetadata | null>;

  constructor(options: ClassClientOptions) {
    this.session = { ...options.session, serverUrl: normalizeServerUrl(options.session.serverUrl) };
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.onSessionUpdated = options.onSessionUpdated;
  }

  get serverUrl(): string {
    return this.session.serverUrl;
  }

  get currentSession(): StoredSession {
    return { ...this.session };
  }

  private isTokenExpiringSoon(): boolean {
    if (!this.session.expiresAt) return false;
    const ms = Date.parse(this.session.expiresAt);
    return Number.isFinite(ms) && ms - Date.now() < 60_000;
  }

  private renewing?: Promise<boolean>;

  /** One renewal for the requests running side by side: the connection route is rate limited and a refresh token may be spent by its use. */
  private tryRefreshToken(): Promise<boolean> {
    const renew = () => (this.session.authMode === "connection" ? this.renewNow() : this.refreshOAuth());
    return (this.renewing ??= renew().finally(() => (this.renewing = undefined)));
  }

  /** False only when the connection is over; any other failure throws, so it does not end the sign-in. */
  private async renewNow(): Promise<boolean> {
    if (!this.session.refreshToken) return false;
    const res = await this.post("/api/connect/renew", { refreshToken: this.session.refreshToken });
    if (res.status === 401) return false;
    if (!res.ok) throw await this.failure(res);
    const data = (await res.json()) as { accessToken: string; expiresAt: string };
    this.session = { ...this.session, accessToken: data.accessToken, expiresAt: data.expiresAt };
    await this.onSessionUpdated?.(this.currentSession);
    return true;
  }

  private post(route: string, body: unknown): Promise<Response> {
    return this.fetchImpl(`${this.session.serverUrl}${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
  }

  private async failure(res: Response): Promise<HttpError> {
    const text = await res.text().catch(() => "");
    return new HttpError(res.status, extractErrorMessage(res.status, res.statusText, text), text);
  }

  async redeemConnectCode(code: string): Promise<{ accessToken: string; refreshToken: string; expiresAt: string; courseId: string; courseTitle: string }> {
    const res = await this.post("/api/connect", { code });
    if (!res.ok) throw await this.failure(res);
    return (await res.json()) as { accessToken: string; refreshToken: string; expiresAt: string; courseId: string; courseTitle: string };
  }

  /** Ends the connection of this session on the server. */
  async endConnection(): Promise<void> {
    const res = await this.post("/api/connect/end", { refreshToken: this.session.refreshToken });
    if (!res.ok) throw await this.failure(res);
  }

  private async refreshOAuth(): Promise<boolean> {
    if (!this.session.refreshToken || !this.session.clientId) return false;
    const meta = await this.discoverOAuth();
    if (!meta?.token_endpoint) return false;
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: this.session.refreshToken,
      client_id: this.session.clientId,
    });
    const res = await this.fetchImpl(meta.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: body.toString(),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!data.access_token) return false;
    this.session = {
      ...this.session,
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? this.session.refreshToken,
      expiresAt: typeof data.expires_in === "number" ? new Date(Date.now() + data.expires_in * 1000).toISOString() : this.session.expiresAt,
    };
    await this.onSessionUpdated?.(this.currentSession);
    return true;
  }

  private async request(pathOrUrl: string, init: RequestInit = {}, retryOn401 = true): Promise<Response> {
    if (this.session.accessToken && this.isTokenExpiringSoon()) {
      await this.tryRefreshToken();
    }
    const url = /^https?:\/\//i.test(pathOrUrl) ? pathOrUrl : `${this.session.serverUrl}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
    const headers = new Headers(init.headers ?? {});
    if (this.session.accessToken && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${this.session.accessToken}`);
    }
    const res = await this.fetchImpl(url, { ...init, headers });
    if (res.status === 401 && retryOn401 && (await this.tryRefreshToken())) {
      return this.request(pathOrUrl, init, false);
    }
    return res;
  }

  private async requestJson<T>(pathOrUrl: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers ?? {});
    if (!headers.has("Accept")) headers.set("Accept", "application/json");
    const res = await this.request(pathOrUrl, { ...init, headers });
    if (!res.ok) throw await this.failure(res);
    return (await res.json()) as T;
  }

  async me(): Promise<AuthMe> {
    return this.requestJson<AuthMe>("/api/auth/me");
  }

  async listCourses(): Promise<CourseSummary[]> {
    return this.requestJson<CourseSummary[]>("/api/courses");
  }

  /** Empty on an older server, which does not know the route. */
  async listBoughtModules(): Promise<BoughtModule[]> {
    return this.requestJson<BoughtModule[]>("/api/modules/bought").catch((err) => {
      if (err instanceof HttpError && err.status === 404) return [];
      throw err;
    });
  }

  async listQuizzes(): Promise<QuizSummary[]> {
    return this.requestJson<QuizSummary[]>("/api/quizzes");
  }

  async listInstructions(): Promise<InstructionSummary[]> {
    return this.requestJson<InstructionSummary[]>("/api/instructions");
  }

  async getCourse(courseId: string): Promise<CourseDetail> {
    return this.requestJson<CourseDetail>(`/api/courses/${encodeURIComponent(courseId)}`);
  }

  /** Names the class's .teach file and its guides, relative to its media folder. */
  async getCourseMetadata(courseId: string): Promise<CourseMetadata> {
    return this.requestJson<CourseMetadata>(`/api/courses/${encodeURIComponent(courseId)}/metadata`);
  }

  async getModule(moduleId: string): Promise<ModuleDetail> {
    return this.requestJson<ModuleDetail>(`/api/modules/${encodeURIComponent(moduleId)}`);
  }

  async getLab(labId: string): Promise<GuideDetail> {
    return this.requestJson<GuideDetail>(`/api/labs/${encodeURIComponent(labId)}`);
  }

  async getDemo(demoId: string): Promise<GuideDetail> {
    return this.requestJson<GuideDetail>(`/api/demos/${encodeURIComponent(demoId)}`);
  }

  async getSetupGuide(courseId: string, num: number): Promise<SetupGuideDetail> {
    return this.requestJson<SetupGuideDetail>(`/api/courses/${encodeURIComponent(courseId)}/setup/${num}`);
  }

  /** Downloads GET /api/courses/{id}/export; returns null on 403 Forbidden (learner/guest account). */
  async downloadCourseExport(courseId: string): Promise<DownloadedFile | null> {
    const res = await this.request(`/api/courses/${encodeURIComponent(courseId)}/export`, { method: "GET" });
    if (res.status === 403) return null;
    if (!res.ok) throw await this.failure(res);
    const arrayBuffer = await res.arrayBuffer();
    const filename = parseContentDispositionFilename(res.headers.get("content-disposition")) ?? `${courseId}.zip`;
    return {
      buffer: Buffer.from(arrayBuffer),
      filename,
      contentType: res.headers.get("content-type") ?? "application/zip",
    };
  }

  /** Downloads a signed /media/... file (or absolute media URL). */
  async downloadMedia(mediaPath: string): Promise<DownloadedFile> {
    const url = resolveMediaUrl(this.session.serverUrl, mediaPath);
    const sameOrigin = url.startsWith(this.session.serverUrl + "/") || url === this.session.serverUrl;
    const isSignedMedia = /\/media\/k\/[^/]+\//.test(url);
    const headers: Record<string, string> = {};
    if (sameOrigin && !isSignedMedia && this.session.accessToken) {
      headers["Authorization"] = `Bearer ${this.session.accessToken}`;
    }
    const res = await this.fetchImpl(url, { method: "GET", headers });
    if (!res.ok) throw await this.failure(res);
    const arrayBuffer = await res.arrayBuffer();
    const headerName = parseContentDispositionFilename(res.headers.get("content-disposition"));
    const urlPath = new URL(url).pathname;
    const fallbackName = decodeURIComponent(urlPath.slice(urlPath.lastIndexOf("/") + 1) || "download");
    return {
      buffer: Buffer.from(arrayBuffer),
      filename: headerName ?? fallbackName,
      contentType: res.headers.get("content-type") ?? "application/octet-stream",
    };
  }

  async discoverOAuth(): Promise<OAuthMetadata | null> {
    if (!this.oauthMetadataPromise) {
      this.oauthMetadataPromise = (async () => {
        const res = await this.fetchImpl(`${this.session.serverUrl}/.well-known/oauth-authorization-server`, {
          headers: { Accept: "application/json" },
        });
        if (!res.ok) return null;
        return (await res.json()) as OAuthMetadata;
      })();
    }
    return this.oauthMetadataPromise;
  }

  async registerOAuthClient(registrationEndpoint: string, redirectUri: string, clientName = "VS Code Teacher"): Promise<{ clientId: string }> {
    const res = await this.fetchImpl(registrationEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_name: clientName,
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    });
    if (!res.ok) throw await this.failure(res);
    const data = (await res.json()) as { client_id: string };
    return { clientId: data.client_id };
  }

  async exchangeOAuthCode(
    tokenEndpoint: string,
    params: { clientId: string; code: string; redirectUri: string; codeVerifier: string },
  ): Promise<{ accessToken: string; refreshToken?: string; expiresAt?: string }> {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: params.clientId,
      code: params.code,
      redirect_uri: params.redirectUri,
      code_verifier: params.codeVerifier,
    });
    const res = await this.fetchImpl(tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: body.toString(),
    });
    if (!res.ok) throw await this.failure(res);
    const data = (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number };
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: typeof data.expires_in === "number" ? new Date(Date.now() + data.expires_in * 1000).toISOString() : undefined,
    };
  }

  async loginLocal(username: string, password: string): Promise<{ challengeId: string; maskedEmail: string }> {
    const res = await this.post("/api/auth/login", { username, password });
    if (!res.ok) throw await this.failure(res);
    return (await res.json()) as { challengeId: string; maskedEmail: string };
  }

  async verifyLocalLogin(challengeId: string, code: string): Promise<{ token: string; expiresAt: string }> {
    const res = await this.post("/api/auth/login/verify", { challengeId, code });
    if (!res.ok) throw await this.failure(res);
    return (await res.json()) as { token: string; expiresAt: string };
  }

  async startGuestSignIn(target: string, invitationCode?: string): Promise<{ challengeId: string; channel: string; target: string }> {
    const payload: { target: string; code?: string } = { target };
    if (invitationCode?.trim()) payload.code = invitationCode.trim();
    const res = await this.post("/api/guest/start", payload);
    if (!res.ok) throw await this.failure(res);
    return (await res.json()) as { challengeId: string; channel: string; target: string };
  }

  async verifyGuestSignIn(challengeId: string, code: string): Promise<{ token: string; expiresAt: string }> {
    return this.guestSession(await this.post("/api/guest/verify", { challengeId, code }));
  }

  async redeemGuestInvitation(code: string): Promise<{ token: string; expiresAt: string }> {
    return this.guestSession(await this.post("/api/guest/redeem", { code }));
  }

  private async guestSession(res: Response): Promise<{ token: string; expiresAt: string }> {
    if (!res.ok) throw await this.failure(res);
    return ((await res.json()) as { session: { token: string; expiresAt: string } }).session;
  }

  /** What an unused invitation code opens: a "mail" code signs in on its own, a "link" code needs an email or phone. */
  async guestInvitation(code: string): Promise<{ channel: "mail" | "link"; itemKind: string; itemTitle: string }> {
    return this.requestJson("/api/guest/invitation", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
  }

  /** Adds what a mail code opens to the guest who is signed in. */
  async claimGuestInvitation(code: string): Promise<void> {
    const res = await this.request("/api/auth/guest/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ code }),
    });
    if (!res.ok) throw await this.failure(res);
  }
}
